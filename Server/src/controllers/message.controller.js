import messageService from '../services/message.services.js';
import { toMessageDto } from '../mappers/message.mapper.js';
import asyncHandler from '../utils/asyncHandler.js';
import { created, paginated, success } from '../utils/response.js';

const create = asyncHandler(async (req, res) => {
	const { message, type, attachments, replyTo, mentions, clientMessageId } = req.body || {};
	const savedMessage = await messageService.createUserMessage({
		orgId: req.auth.orgId, groupId: req.params.groupId, senderId: req.user._id, message, type, attachments, replyTo, mentions, clientMessageId,
	});
	const respond = savedMessage.$locals.repeat ? success : created;
	return respond(res, { message: 'Message created successfully', data: { message: toMessageDto(savedMessage, { author: req.user }) } });
});

const list = asyncHandler(async (req, res) => {
	const { page, limit } = req.query;
	const { items, ...pagination } = await messageService.listMessages({ orgId: req.auth.orgId, groupId: req.params.groupId, requesterId: req.user._id, page, limit });
	return paginated(res, { message: 'Messages fetched successfully', items: items.map(toMessageDto), ...pagination, key: 'messages' });
});

const context = asyncHandler(async (req, res) => {
	const items = await messageService.getMessageContext({ orgId: req.auth.orgId, groupId: req.params.groupId, messageId: req.params.messageId, requesterId: req.user._id });
	return success(res, { message: 'Message fetched successfully', data: { messages: items.map((item) => toMessageDto(item)) } });
});

const markRead = asyncHandler(async (req, res) => {
	const message = await messageService.markMessageRead({ orgId: req.auth.orgId, groupId: req.params.groupId, messageId: req.params.messageId, userId: req.user._id });
	return success(res, { message: 'Read receipt recorded', data: { message: toMessageDto(message) } });
});

export { context, create, list, markRead };
