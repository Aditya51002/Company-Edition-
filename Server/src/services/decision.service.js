import mongoose from 'mongoose';
import Decision from '../models/Decision.js';
import Message from '../models/Message.js';
import { canBeDecision } from '../constants/messageTypes.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';
import { toDecisionDto } from '../mappers/decision.mapper.js';
import { getIO } from '../socket/io.js';
import { announceDecisionOffer } from '../socket/realtime.js';
import { ConflictError, NotFoundError, ValidationError } from '../utils/AppError.js';
import logger from '../utils/logger.js';
import { SOCKET_EVENTS } from '../utils/socket.utils.js';
import audit from './audit.service.js';
import groupService from './group.service.js';

const PEOPLE = ['decidedBy', 'confirmedBy', 'withdrawnBy'].map((path) => fromParent(path, 'name username avatar accountStatus'));
const isDuplicate = (error) => error?.code === 11000;

// Each with the wording of the one it replaced and the one that replaced it: in a paged list those may be on another page.
async function toDtos({ orgId, groupId }, decisions) {
	const related = await Decision.find({
		orgId, group: groupId,
		$or: [{ _id: { $in: decisions.map(({ replaces }) => replaces).filter(Boolean) } }, { replaces: { $in: decisions.map(({ _id }) => _id) } }],
	}).select('statement replaces').lean();
	return decisions.map((decision) => toDecisionDto(decision, {
		replaces: related.find(({ _id }) => String(_id) === String(decision.replaces)),
		replacedBy: related.find(({ replaces }) => String(replaces) === String(decision._id)),
	}));
}

async function read(request, filter) {
	const decision = await Decision.findOne({ orgId: request.orgId, group: request.groupId, ...filter }).populate(PEOPLE).lean();
	return decision && (await toDtos(request, [decision]))[0];
}

// The part of a record that comes from the saved message, never from the client.
async function fromMessage({ orgId, groupId, messageId }) {
	const message = await Message.findOne({ _id: messageId, orgId, group: groupId, deleted: false }).select('type askedAi deleted sender createdAt').lean();
	if (!message) throw new NotFoundError('Message');
	if (!canBeDecision(message)) {
		throw new ValidationError('Only a text message that a person wrote to the group can become a decision');
	}
	return { orgId, group: groupId, message: message._id, decidedBy: message.sender, decidedAt: message.createdAt };
}

// Ends the question "Save this as a decision?" for every owner and admin. A message that was not offered stays as it is.
async function endOffer({ orgId, groupId, messageId }) {
	const before = await Message.findOneAndUpdate({ _id: messageId, orgId, group: groupId, deleted: false }, { $unset: { decisionOffered: 1 } }).select('decisionOffered').lean();
	if (!before) throw new NotFoundError('Message');
	if (before.decisionOffered) {
		void announceDecisionOffer({ orgId, groupId, messageId, offered: false }).catch((error) => logger.error('Announcing a decision offer failed', { error, messageId }));
	}
}

export async function dismissOffer({ orgId, groupId, messageId, actor }) {
	await groupService.requirePermission(orgId, groupId, actor._id, 'MANAGE_GROUP');
	await endOffer({ orgId, groupId, messageId });
}

// The decision is saved by now, so a problem with the offer must not look like a failed save.
const endAnsweredOffer = (request) => endOffer(request).catch((error) => logger.error('Ending a decision offer failed', { error, messageId: request.messageId }));

// After the change is stored: the group's live room and the audit log, which never gets the text.
function announce({ orgId, groupId, actor, ip }, action, decisions) {
	const [decision] = decisions;
	getIO()?.to(`group:${groupId}`).emit(SOCKET_EVENTS.DECISION_CHANGED, { groupId, decisions });
	audit.record({
		orgId, actorId: actor._id, action, targetType: 'decision', targetId: decision.id, ip,
		meta: { groupId, messageId: decision.messageId, ...(decision.replaces && { replaces: decision.replaces.id }) },
	});
}

export async function listDecisions({ orgId, groupId, userId, status, page, limit }) {
	await groupService.verifyMemberAccess({ orgId, groupId, userId });
	const filter = { orgId, group: groupId, ...(status && { status: status === 'active' ? 'active' : { $ne: 'active' } }) };
	// The past ones by when they were replaced or withdrawn, so the latest change is on top.
	const newest = status === 'past' ? { updatedAt: -1, _id: -1 } : { createdAt: -1, _id: -1 };
	const [items, total] = await Promise.all([
		Decision.find(filter).sort(newest).skip((page - 1) * limit).limit(limit).populate(PEOPLE).lean(),
		Decision.countDocuments(filter),
	]);
	return { items: await toDtos({ orgId, groupId }, items), page, limit, total, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total };
}

// What was made, replaced or withdrawn since then, the latest change first. since: a date, or null for everything.
// A replaced one is not listed itself: the decision that replaced it is newer, so it is in the list and names it.
export async function listDecisionChanges({ orgId, groupId, userId, since, limit }) {
	await groupService.verifyMemberAccess({ orgId, groupId, userId });
	const filter = { orgId, group: groupId, status: { $ne: 'replaced' }, ...(since && { $or: [{ createdAt: { $gt: since } }, { withdrawnAt: { $gt: since } }] }) };
	const [items, total] = await Promise.all([
		Decision.find(filter).sort({ updatedAt: -1, _id: -1 }).limit(limit).populate(PEOPLE).lean(),
		Decision.countDocuments(filter),
	]);
	const changes = (await toDtos({ orgId, groupId }, items)).map((decision) => ({
		...decision,
		change: decision.status === 'withdrawn' ? 'withdrawn' : decision.replaces ? 'replaced' : 'made',
	}));
	return { changes, total };
}

// The ids of the messages that are, or once were, a decision. For a caller that has checked the membership.
export async function findRecordedMessages({ orgId, groupId, messageIds }) {
	const records = await Decision.find({ orgId, group: groupId, message: { $in: messageIds } }).select('message').lean();
	return new Set(records.map(({ message }) => String(message)));
}

// These records as they are now. Ids that name no decision of this group are simply absent.
export async function findDecisions({ orgId, groupId, ids }) {
	const valid = ids.filter((id) => /^[a-f0-9]{24}$/i.test(id));
	const items = await Decision.find({ orgId, group: groupId, _id: { $in: valid } }).populate(PEOPLE).lean();
	return new Map((await toDtos({ orgId, groupId }, items)).map((decision) => [decision.id, decision]));
}

// Confirming a message that already is an active decision gives that decision, unchanged.
export async function confirmDecision(request) {
	const { orgId, groupId, actor, messageId, statement } = request;
	await groupService.requirePermission(orgId, groupId, actor._id, 'MANAGE_GROUP');
	const source = await fromMessage(request);
	try {
		const { _id } = await Decision.create({ ...source, statement, confirmedBy: actor._id });
		await endAnsweredOffer(request);
		const decision = await read(request, { _id });
		announce(request, 'decision.created', [decision]);
		return { decision, isNew: true };
	} catch (error) {
		if (!isDuplicate(error)) throw error;
		const decision = await read(request, { message: messageId, status: 'active' });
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
	await endAnsweredOffer(request);
	const [decision, replaced] = await Promise.all([read(request, { _id }), read(request, { _id: decisionId })]);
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
	const decision = await read(request, { _id: decisionId });
	announce(request, 'decision.withdrawn', [decision]);
	return decision;
}
