import Decision from '../models/Decision.js';
import GroupMember from '../models/GroupMember.js';
import Message from '../models/Message.js';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE } from '../constants/pagination.js';
import { canBeDecision, SYSTEM_MESSAGE_TYPE_VALUES } from '../constants/messageTypes.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/AppError.js';
import { GROUP_PERMISSIONS } from '../constants/permissions.js';
import { announceDecisionOffer } from '../socket/realtime.js';
import { soundsLikeDecision } from '../utils/decisionWording.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { validateMessageInput, validatePagination } from '../validators/message.validator.js';
import eventBus from './eventBus.service.js';
import messageIndexer from './messageIndexer.service.js';
import { requireOrgGroup } from './orgScope.service.js';
import User from '../models/User.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';

const mayConfirm = (role) => GROUP_PERMISSIONS.MANAGE_GROUP.includes(role);

export function createMessageService({ indexer, logger = defaultLogger } = {}) {
	assertLogger(logger);

	// Company first (404 for another company's group), then membership (403).
	async function requireMembership(orgId, groupId, userId) {
		if (!userId) throw new AuthorizationError('User context is required');
		await requireOrgGroup(orgId, groupId);
		const membership = await GroupMember.exists({ orgId, group: groupId, user: userId, banned: false });
		if (!membership) throw new AuthorizationError('You are not an active member of this group');
	}

	// Anyone who is not an active member of this group is dropped silently, so a sender learns nothing about them.
	async function groupMentions(orgId, groupId, mentions) {
		if (!mentions.length) return [];
		const ids = [...new Set(mentions.map((mention) => mention.user.toLowerCase()))];
		const members = await GroupMember.find({ orgId, group: groupId, user: { $in: ids }, banned: false }).select('user').lean();
		const active = await User.find({ orgId, _id: { $in: members.map((member) => member.user) }, accountStatus: 'active' }).select('_id').lean();
		return active.map((user) => ({ user: user._id }));
	}

	async function persistMessage({ orgId, groupId, senderId = null, message = '', type, attachments = [], replyTo, mentions = [], aiMetadata, clientMessageId, senderRole, askedAi, decisionOffered }) {
		if (replyTo) {
			const parent = await Message.exists({ _id: replyTo, orgId, group: groupId, deleted: false });
			if (!parent) throw new NotFoundError('Reply target message');
		}
		const savedMessage = await Message.create({ orgId, group: groupId, sender: senderId, message: message.trim(), type, attachments, replyTo, mentions, aiMetadata, clientMessageId, senderRole, askedAi, decisionOffered,
			// Only what people tell each other: AI answers would be quoted back to the AI.
			indexPending: type === 'text' && !askedAi ? true : undefined });
		if (indexer?.indexMessage) {
			void Promise.resolve(indexer.indexMessage(savedMessage)).catch((error) => {
				logger.error('Message indexing dispatch failed', { error, messageId: savedMessage._id.toString() });
			});
		}
		return savedMessage;
	}

	// The message this sender already stored under this id, marked so callers tell nobody a second time.
	async function findRepeat({ orgId, groupId, senderId, clientMessageId }) {
		if (!clientMessageId) return null;
		const first = await Message.findOne({ orgId, group: groupId, sender: senderId, clientMessageId });
		if (first) first.$locals.repeat = true;
		return first;
	}

	// What this person already asked under this id, and the answer if there is one.
	async function findAskedQuestion({ orgId, groupId, userId, clientMessageId }) {
		const question = await findRepeat({ orgId, groupId, senderId: userId, clientMessageId });
		if (!question) return null;
		if (!question.askedAi) throw new ValidationError('clientMessageId was already used for another message');
		// lean: fields outside the aiMetadata schema are readable only on the plain object.
		const answer = await Message.findOne({ orgId, group: groupId, type: 'ai', replyTo: question._id }).lean();
		return { question, answer };
	}

	// Only a hint for the owners and admins, so a problem here never stops the message.
	function isOffered({ message, senderRole, ...rest }) {
		try {
			return mayConfirm(senderRole) && canBeDecision(rest) && soundsLikeDecision(message);
		} catch (error) {
			logger.error('Checking a message for a decision failed', { error });
			return false;
		}
	}

	// Client-facing: always membership-checked, never carries aiMetadata. askedAi is set only by the server.
	async function createUserMessage({ orgId, groupId, senderId, message = '', type = 'text', attachments = [], replyTo, mentions = [], clientMessageId, askedAi }) {
		await requireMembership(orgId, groupId, senderId);
		validateMessageInput({ message, type, attachments, mentions, replyTo, clientMessageId });
		const id = { orgId, groupId, senderId, clientMessageId };
		// Looked up first, so a retry still works after the message it replied to is gone.
		const earlier = await findRepeat(id);
		if (earlier) return earlier;
		let savedMessage;
		// Kept with the message for the search index: the role may change before it is indexed.
		const senderRole = type === 'text' ? (await GroupMember.findOne({ orgId, group: groupId, user: senderId }).select('role').lean())?.role : undefined;
		const decisionOffered = isOffered({ message, senderRole, type, askedAi, sender: senderId }) || undefined;
		try {
			savedMessage = await persistMessage({ orgId, groupId, senderId, message, type, attachments, replyTo, mentions: await groupMentions(orgId, groupId, mentions), clientMessageId: clientMessageId ?? undefined, senderRole, askedAi, decisionOffered });
		} catch (error) {
			// The same send arrived twice at once and the unique index let only one in.
			const first = error.code === 11000 && await findRepeat(id);
			if (first) return first;
			throw error;
		}
		if (decisionOffered) {
			void announceDecisionOffer({ orgId, groupId, messageId: savedMessage._id, offered: true }).catch((error) => logger.error('Announcing a decision offer failed', { error, messageId: savedMessage._id.toString() }));
		}
		const sender = await User.findOne({ _id: senderId, orgId }).select('name username').lean();
		const payload = { orgId: orgId.toString(), groupId: groupId.toString(), senderId: senderId.toString(), senderName: sender?.name || sender?.username, messageId: savedMessage._id.toString() };
		eventBus.publish('MESSAGE_SENT', payload);
		for (const mention of savedMessage.mentions || []) {
			const mentionedUserId = mention.user?.toString();
			if (mentionedUserId && mentionedUserId !== senderId.toString()) eventBus.publish('MENTION_CREATED', { ...payload, mentionedUserId });
		}
		return savedMessage;
	}

	// Server-only (aiOrchestrator): ai/system messages, never reachable from client input.
	async function createSystemMessage({ orgId, groupId, message = '', type = 'ai', aiMetadata, replyTo }) {
		validateMessageInput({ message, type }, SYSTEM_MESSAGE_TYPE_VALUES);
		return persistMessage({ orgId, groupId, message, type, aiMetadata, replyTo });
	}

	async function getRecentConversation({ orgId, groupId, limit = 15, excludeId }) {
		if (!orgId || !groupId) return [];
		const safeLimit = Math.min(Math.max(1, Number(limit) || 15), 50);
		const items = await Message.find({ orgId, group: groupId, ...(excludeId && { _id: { $ne: excludeId } }) })
			.sort({ createdAt: -1, _id: -1 })
			.limit(safeLimit)
			.populate(fromParent('sender', 'name username avatar'))
			.lean();
		await addCurrentRoles(orgId, groupId, items);
		return items.reverse();
	}

	// How the AI service knows a member's name typed inside somebody else's message.
	async function memberNames(orgId, groupId) {
		const members = await GroupMember.find({ orgId, group: groupId, banned: false }).select('user').lean();
		const users = await User.find({ orgId, _id: { $in: members.map((member) => member.user) } }).select('name username').lean();
		return users.map((user) => user.name || user.username);
	}

	// Messages that did not record a role when sent get the sender's role of today.
	async function addCurrentRoles(orgId, groupId, items) {
		const unknown = items.filter((item) => item.sender && !item.senderRole);
		if (!unknown.length) return;
		const members = await GroupMember.find({ orgId, group: groupId, user: { $in: unknown.map((item) => item.sender._id) } }).select('user role').lean();
		const roles = new Map(members.map((member) => [String(member.user), member.role]));
		for (const item of unknown) item.senderRole = roles.get(String(item.sender._id));
	}

	// Who really sent these, what they typed and when. Ids that name no message of this group are simply absent.
	async function findSources({ orgId, groupId, messageIds }) {
		const ids = messageIds.filter((id) => /^[a-f0-9]{24}$/i.test(id));
		const items = await Message.find({ orgId, group: groupId, _id: { $in: ids }, type: 'text', deleted: false, askedAi: { $ne: true } })
			.populate(fromParent('sender', 'name username')).lean();
		await addCurrentRoles(orgId, groupId, items);
		return new Map(items.map((item) => [String(item._id), item]));
	}

	// Marks the messages that are an active decision now, with one query for the whole page.
	async function addDecisions(orgId, groupId, items) {
		const decisions = await Decision.find({ orgId, group: groupId, status: 'active', message: { $in: items.map((item) => item._id) } }).select('message').lean();
		const ids = new Map(decisions.map((decision) => [String(decision.message), decision._id]));
		for (const item of items) item.decisionId = ids.get(String(item._id));
	}

	// Members must not learn that a message is offered, so the mark is passed on only to those who may answer it.
	async function addOffers(orgId, groupId, requesterId, items) {
		const offered = items.filter((item) => item.decisionOffered && !item.decisionId && !item.deleted);
		if (!offered.length) return;
		const requester = await GroupMember.findOne({ orgId, group: groupId, user: requesterId, banned: false }).select('role').lean();
		if (mayConfirm(requester?.role)) for (const item of offered) item.showDecisionOffer = true;
	}

	async function listMessages({ orgId, groupId, requesterId, page = DEFAULT_PAGE, limit = DEFAULT_PAGE_SIZE }) {
		await requireMembership(orgId, groupId, requesterId);
		const pagination = validatePagination({ page, limit });
		const filter = { orgId, group: groupId };
		const [items, total] = await Promise.all([
			Message.find(filter).sort({ createdAt: -1, _id: -1 }).skip((pagination.page - 1) * pagination.limit).limit(pagination.limit)
				.populate(fromParent('sender', 'name username loginId avatar presence accountStatus')).populate(fromParent('readBy.user', 'name username avatar')).lean(),
			Message.countDocuments(filter),
		]);
		await addDecisions(orgId, groupId, items);
		await addOffers(orgId, groupId, requesterId, items);
		return { items: items.reverse(), ...pagination, total, totalPages: Math.ceil(total / pagination.limit), hasNextPage: pagination.page * pagination.limit < total };
	}

	// One message with a few on each side, so an old one can be opened without loading everything since.
	async function getMessageContext({ orgId, groupId, messageId, requesterId, around = 5 }) {
		await requireMembership(orgId, groupId, requesterId);
		const target = await Message.findOne({ _id: messageId, orgId, group: groupId, deleted: false }).select('createdAt').lean();
		if (!target) throw new NotFoundError('Message');
		const { createdAt, _id } = target;
		// By time and then id: many messages can share one time.
		const load = (side, idSide, order, limit) => Message.find({ orgId, group: groupId, deleted: false, $or: [{ createdAt: { [side]: createdAt } }, { createdAt, _id: { [idSide]: _id } }] })
			.sort({ createdAt: order, _id: order }).limit(limit)
			.populate(fromParent('sender', 'name username loginId avatar presence accountStatus')).lean();
		const [earlier, later] = await Promise.all([load('$lt', '$lt', -1, around), load('$gt', '$gte', 1, around + 1)]);
		return [...earlier.reverse(), ...later];
	}

	async function markMessageRead({ orgId, groupId, messageId, userId }) {
		await requireMembership(orgId, groupId, userId);
		const message = await Message.findOne({ _id: messageId, orgId, group: groupId });
		if (!message) throw new NotFoundError('Message');
		const receipt = message.readBy.find((entry) => entry.user.toString() === userId.toString());
		if (receipt) receipt.readAt = new Date();
		else message.readBy.push({ user: userId, readAt: new Date() });
		await Promise.all([
			message.save(),
			// The conditional update is atomic: concurrent tabs can only replace the
			// cursor with a greater message id. Receipts above still record older reads.
			GroupMember.updateOne({
				orgId,
				group: groupId,
				user: userId,
				$or: [{ lastReadMessage: null }, { lastReadMessage: { $lt: message._id } }],
			}, { $set: { lastReadMessage: message._id } }),
		]);
		return message;
	}

	return { addCurrentRoles, createSystemMessage, createUserMessage, findAskedQuestion, findSources, getMessageContext, getRecentConversation, listMessages, markMessageRead, memberNames, requireMembership };
}

const messageService = createMessageService({ indexer: messageIndexer });
export default messageService;
