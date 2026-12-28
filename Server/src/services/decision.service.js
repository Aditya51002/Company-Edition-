import mongoose from 'mongoose';
import Decision from '../models/Decision.js';
import Message from '../models/Message.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';
import { toDecisionDto } from '../mappers/decision.mapper.js';
import { getIO } from '../socket/index.js';
import { ConflictError, NotFoundError, ValidationError } from '../utils/AppError.js';
import { SOCKET_EVENTS } from '../utils/socket.utils.js';
import audit from './audit.service.js';
import groupService from './group.service.js';

const PEOPLE = ['decidedBy', 'confirmedBy', 'withdrawnBy'].map((path) => fromParent(path, 'name username avatar accountStatus'));
const isDuplicate = (error) => error?.code === 11000;

async function read(filter) {
	const decision = await Decision.findOne(filter).populate(PEOPLE).lean();
	return decision && toDecisionDto(decision);
}

// The part of a record that comes from the saved message, never from the client.
async function fromMessage({ orgId, groupId, messageId }) {
	const message = await Message.findOne({ _id: messageId, orgId, group: groupId, deleted: false }).select('type askedAi sender createdAt').lean();
	if (!message) throw new NotFoundError('Message');
	if (message.type !== 'text' || message.askedAi || !message.sender) {
		throw new ValidationError('Only a text message that a person wrote to the group can become a decision');
	}
	return { orgId, group: groupId, message: message._id, decidedBy: message.sender, decidedAt: message.createdAt };
}

// After the change is stored: the group's live room and the audit log, which never gets the text.
function announce({ orgId, groupId, actor, ip }, action, decisions) {
	const [decision] = decisions;
	getIO()?.to(`group:${groupId}`).emit(SOCKET_EVENTS.DECISION_CHANGED, { groupId, decisions });
	audit.record({
		orgId, actorId: actor._id, action, targetType: 'decision', targetId: decision.id, ip,
		meta: { groupId, messageId: decision.messageId, ...(decision.replaces && { replaces: decision.replaces }) },
	});
}

export async function listDecisions({ orgId, groupId, userId, status, page, limit }) {
	await groupService.verifyMemberAccess({ orgId, groupId, userId });
	const filter = { orgId, group: groupId, ...(status && { status: status === 'active' ? 'active' : { $ne: 'active' } }) };
	const [items, total] = await Promise.all([
		Decision.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate(PEOPLE).lean(),
		Decision.countDocuments(filter),
	]);
	return { items: items.map(toDecisionDto), page, limit, total, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total };
}

// Confirming a message that already is an active decision gives that decision, unchanged.
export async function confirmDecision(request) {
	const { orgId, groupId, actor, messageId, statement } = request;
	await groupService.requirePermission(orgId, groupId, actor._id, 'MANAGE_GROUP');
	const source = await fromMessage(request);
	try {
		const { _id } = await Decision.create({ ...source, statement, confirmedBy: actor._id });
		const decision = await read({ _id, orgId });
		announce(request, 'decision.created', [decision]);
		return { decision, isNew: true };
	} catch (error) {
		if (!isDuplicate(error)) throw error;
		const decision = await read({ orgId, group: groupId, message: messageId, status: 'active' });
		if (!decision) throw new ConflictError('This decision was changed at the same moment. Please try again');
		return { decision, isNew: false };
	}
}

// Tells apart a decision that is not there (or not in this group) from one that is no longer active.
async function notActive({ orgId, groupId, decisionId }, session = null) {
	const decision = await Decision.findOne({ _id: decisionId, orgId, group: groupId }).select('status').session(session).lean();
	return decision ? new ConflictError(`This decision was already ${decision.status}`) : new NotFoundError('Decision');
}

export async function replaceDecision(request) {
	const { orgId, groupId, actor, decisionId, statement } = request;
	await groupService.requirePermission(orgId, groupId, actor._id, 'MANAGE_GROUP');
	const source = await fromMessage(request);
	const _id = new mongoose.Types.ObjectId();
	try {
		// Both changes or neither. When two people replace at once, the second attempt is repeated and finds the first one's result.
		await mongoose.connection.transaction(async (session) => {
			const old = await Decision.findOneAndUpdate({ _id: decisionId, orgId, group: groupId, status: 'active' }, { $set: { status: 'replaced' } }, { session });
			if (!old) throw await notActive(request, session);
			await Decision.create([{ ...source, _id, statement, confirmedBy: actor._id, replaces: old._id }], { session });
		});
	} catch (error) {
		if (isDuplicate(error)) throw new ConflictError('This message is already another active decision');
		throw error;
	}
	const [decision, replaced] = await Promise.all([read({ _id, orgId }), read({ _id: decisionId, orgId })]);
	announce(request, 'decision.replaced', [decision, replaced]);
	return { decision, replaced };
}

export async function withdrawDecision(request) {
	const { orgId, groupId, actor, decisionId, reason } = request;
	await groupService.requirePermission(orgId, groupId, actor._id, 'MANAGE_GROUP');
	const { matchedCount } = await Decision.updateOne(
		{ _id: decisionId, orgId, group: groupId, status: 'active' },
		{ $set: { status: 'withdrawn', withdrawnBy: actor._id, withdrawnAt: new Date(), ...(reason && { withdrawReason: reason }) } },
	);
	if (!matchedCount) throw await notActive(request);
	const decision = await read({ _id: decisionId, orgId });
	announce(request, 'decision.withdrawn', [decision]);
	return decision;
}
