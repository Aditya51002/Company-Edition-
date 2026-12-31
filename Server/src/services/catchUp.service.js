import GroupMember from '../models/GroupMember.js';
import Message from '../models/Message.js';
import { USER_MESSAGE_TYPE_VALUES } from '../constants/messageTypes.js';
import { toMessageSource } from '../mappers/message.mapper.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';
import { AiOffError, NotFoundError, RateLimitError } from '../utils/AppError.js';
import { PERIODS } from '../validators/catchUp.validator.js';
import { assertAccountActive } from './accountStatus.service.js';
import { findRecordedMessages, listDecisionChanges } from './decision.service.js';
import { summarize } from './catchUpSummary.service.js';
import logger from '../utils/logger.js';
import messageService from './message.services.js';

const DECISIONS_SHOWN = 100;
const MENTIONS_SHOWN = 50;
const MESSAGES_READ = 1000; // the newest; the AI service takes from these what fits its limits
const NEWEST_FIRST = { createdAt: -1, _id: -1 };

// What people wrote to each other. Questions to the AI and its answers are neither unread messages nor part of a catch-up.
const written = ({ orgId, groupId }) => ({ orgId, group: groupId, deleted: false, type: { $in: USER_MESSAGE_TYPE_VALUES }, askedAi: { $ne: true }, sender: { $ne: null } });
const byOthers = (userId) => ({ sender: { $nin: [null, userId] } });
// By time and then id, as the chat is sorted: many messages can share one time.
const later = ({ createdAt, _id }) => ({ $or: [{ createdAt: { $gt: createdAt } }, { createdAt, _id: { $gt: _id } }] });
const notLater = ({ createdAt, _id }) => ({ $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lte: _id } }] });

const findPosition = ({ orgId, groupId }, _id) => Message.findOne({ _id, orgId, group: groupId }).select('createdAt').lean();

export async function getReadState(request) {
	const { orgId, groupId, userId } = request;
	await messageService.requireMembership(orgId, groupId, userId);
	const { lastReadMessage } = (await GroupMember.findOne({ orgId, group: groupId, user: userId }).select('lastReadMessage').lean()) ?? {};
	const last = lastReadMessage && await findPosition(request, lastReadMessage);
	const unreadCount = await Message.countDocuments({ ...written(request), ...byOthers(userId), ...(last && later(last)) });
	return { lastReadMessageId: last ? String(last._id) : null, unreadCount };
}

// The messages of the period. The end is fixed here, so what is written while the request runs belongs to the next catch-up.
async function readRange(request, startedAt) {
	const { after, period } = request;
	const start = after && await findPosition(request, after);
	if (after && !start) throw new NotFoundError('Message');
	const since = start ? start.createdAt : PERIODS[period] && new Date(startedAt - PERIODS[period]);
	const from = start ? later(start) : since && { createdAt: { $gt: since } };
	const end = await Message.findOne(written(request)).sort(NEWEST_FIRST).select('createdAt').lean();
	return { since, filter: end && { ...written(request), $and: [notLater(end), ...(from ? [from] : [])] } };
}

async function findMentions({ orgId, groupId, userId }, filter) {
	const mine = { ...filter, ...byOthers(userId), 'mentions.user': userId };
	const [items, total] = await Promise.all([
		Message.find(mine).sort(NEWEST_FIRST).limit(MENTIONS_SHOWN).populate(fromParent('sender', 'name username')).lean(),
		Message.countDocuments(mine),
	]);
	await messageService.addCurrentRoles(orgId, groupId, items);
	return { items: items.map(toMessageSource), total };
}

// The summary, or why there is none. What comes from the records is shown in any case.
async function readSummary(request, filter, total) {
	const { orgId, groupId } = request;
	const messages = (await Message.find(filter).sort(NEWEST_FIRST).limit(MESSAGES_READ).populate(fromParent('sender', 'name username')).lean()).reverse();
	const [recorded, memberNames] = await Promise.all([
		findRecordedMessages({ orgId, groupId, messageIds: messages.map(({ _id }) => _id) }),
		messageService.memberNames(orgId, groupId),
		messageService.addCurrentRoles(orgId, groupId, messages),
	]);
	try {
		return { status: 'ready', ...(await summarize({ ...request, messages, memberNames, recorded, total })) };
	} catch (error) {
		if (error instanceof AiOffError || error instanceof RateLimitError) return { status: 'missing', reason: error.code, message: error.message };
		const busy = error.code === 'AI_BUSY';
		// The kind of error only: its text could quote the chat.
		logger.error('Catch-up summary failed', { groupId, reason: error.name, status: error.status });
		return { status: 'missing', reason: busy ? 'AI_BUSY' : 'AI_FAILED', message: busy ? 'Collix AI is busy just now. Try again in a minute.' : 'The summary could not be made just now. Try again later.' };
	}
}

export async function catchUp(request) {
	const { orgId, groupId, userId, after = null, period = null } = request;
	const startedAt = new Date();
	await messageService.requireMembership(orgId, groupId, userId);
	const { since, filter } = await readRange(request, startedAt);
	const [total, fromOthers, mentions, decisions] = await Promise.all([
		filter ? Message.countDocuments(filter) : 0,
		filter ? Message.countDocuments({ ...filter, ...byOthers(userId) }) : 0,
		filter ? findMentions(request, filter) : { items: [], total: 0 },
		listDecisionChanges({ orgId, groupId, userId, since, limit: DECISIONS_SHOWN }),
	]);
	// The original words of each decision: its statement may be worded differently.
	const sources = await messageService.findSources({ orgId, groupId, messageIds: decisions.changes.map(({ messageId }) => messageId) });
	const summary = fromOthers ? await readSummary(request, filter, total) : { status: 'nothing_new' };
	// The AI took a while: someone who was removed or deactivated meanwhile gets nothing.
	await assertAccountActive(orgId, userId);
	await messageService.requireMembership(orgId, groupId, userId);
	return {
		range: { after, period, from: since || null, to: startedAt },
		messages: { total, fromOthers },
		nothingNew: fromOthers === 0 && decisions.total === 0,
		decisions: decisions.changes.map((decision) => ({ ...decision, source: sources.has(decision.messageId) ? toMessageSource(sources.get(decision.messageId)) : null })),
		decisionsNotShown: decisions.total - decisions.changes.length,
		mentions: mentions.items,
		mentionsNotShown: mentions.total - mentions.items.length,
		summary,
	};
}
