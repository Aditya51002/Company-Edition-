import GroupMember from '../models/GroupMember.js';
import Message from '../models/Message.js';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE } from '../constants/pagination.js';
import { SYSTEM_MESSAGE_TYPE_VALUES } from '../constants/messageTypes.js';
import { AuthorizationError, NotFoundError } from '../utils/AppError.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { validateMessageInput, validatePagination } from '../validators/message.validator.js';
import eventBus from './eventBus.service.js';
import messageIndexer from './messageIndexer.service.js';
import { requireOrgGroup } from './orgScope.service.js';
import User from '../models/User.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';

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

	async function persistMessage({ orgId, groupId, senderId = null, message = '', type, attachments = [], replyTo, mentions = [], aiMetadata, clientMessageId, senderRole }) {
		if (replyTo) {
			const parent = await Message.exists({ _id: replyTo, orgId, group: groupId, deleted: false });
			if (!parent) throw new NotFoundError('Reply target message');
		}
		const savedMessage = await Message.create({ orgId, group: groupId, sender: senderId, message: message.trim(), type, attachments, replyTo, mentions, aiMetadata, clientMessageId, senderRole,
			// Only what people type: AI answers would be quoted back to the AI.
			indexPending: type === 'text' ? true : undefined });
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

	// Client-facing: always membership-checked, never carries aiMetadata.
	async function createUserMessage({ orgId, groupId, senderId, message = '', type = 'text', attachments = [], replyTo, mentions = [], clientMessageId }) {
		await requireMembership(orgId, groupId, senderId);
		validateMessageInput({ message, type, attachments, mentions, replyTo, clientMessageId });
		const id = { orgId, groupId, senderId, clientMessageId };
		// Looked up first, so a retry still works after the message it replied to is gone.
		const earlier = await findRepeat(id);
		if (earlier) return earlier;
		let savedMessage;
		// Kept with the message for the search index: the role may change before it is indexed.
		const senderRole = type === 'text' ? (await GroupMember.findOne({ orgId, group: groupId, user: senderId }).select('role').lean())?.role : undefined;
		try {
			savedMessage = await persistMessage({ orgId, groupId, senderId, message, type, attachments, replyTo, mentions: await groupMentions(orgId, groupId, mentions), clientMessageId: clientMessageId ?? undefined, senderRole });
		} catch (error) {
			// The same send arrived twice at once and the unique index let only one in.
			const first = error.code === 11000 && await findRepeat(id);
			if (first) return first;
			throw error;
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
	async function createSystemMessage({ orgId, groupId, message = '', type = 'ai', aiMetadata }) {
		validateMessageInput({ message, type }, SYSTEM_MESSAGE_TYPE_VALUES);
		return persistMessage({ orgId, groupId, message, type, aiMetadata });
	}

	async function getRecentConversation({ orgId, groupId, limit = 15 }) {
		if (!orgId || !groupId) return [];
		const safeLimit = Math.min(Math.max(1, Number(limit) || 15), 50);
		const items = await Message.find({ orgId, group: groupId })
			.sort({ createdAt: -1, _id: -1 })
			.limit(safeLimit)
			.populate(fromParent('sender', 'name username avatar'))
			.lean();
		return items.reverse();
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
		return { items: items.reverse(), ...pagination, total, totalPages: Math.ceil(total / pagination.limit), hasNextPage: pagination.page * pagination.limit < total };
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

	return { createSystemMessage, createUserMessage, getRecentConversation, listMessages, markMessageRead, requireMembership };
}

const messageService = createMessageService({ indexer: messageIndexer });
export default messageService;
