import { toMessageDto } from '../mappers/message.mapper.js';
import { toRealtimeUserDto } from '../mappers/user.mapper.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { registerSocketHandler, SOCKET_EVENTS } from '../utils/socket.utils.js';
import { validateAiClientOptions, validateAiQuestion } from '../validators/ai.validator.js';
import { assertAccountActive } from '../services/accountStatus.service.js';
import { validateSocketObjectId } from '../validators/socket.validator.js';
import aiOrchestrator from '../services/rag/aiOrchestrator.service.js';

export function registerChatSocketHandlers({
	io,
	socket,
	groupService,
	messageService,
	presenceService,
	aiOrchestratorService = aiOrchestrator,
	rateLimitGuard,
	logger = defaultLogger,
}) {
	assertLogger(logger);
	const userId = socket.user._id;
	// Company always comes from the authenticated socket, never from the payload.
	const orgId = socket.user.orgId;
	const groupRoom = (groupId) => `group:${groupId}`;
	const register = (event, handler) => registerSocketHandler(socket, event, handler, {
		logger,
		beforeHandle: rateLimitGuard
			? (payload) => rateLimitGuard({ event, socket, payload })
			: undefined,
	});

	register(SOCKET_EVENTS.GROUP_JOIN, async ({ groupId }) => {
		const roomId = validateSocketObjectId(groupId, 'Group ID');
		await assertAccountActive(orgId, userId);
		const membership = await groupService.verifyMemberAccess({ orgId, groupId: roomId, userId });
		await socket.join(groupRoom(roomId));
		// Access may have ended between the check and the join, after the removal had already emptied the room.
		try {
			await assertAccountActive(orgId, userId);
			await groupService.verifyMemberAccess({ orgId, groupId: roomId, userId });
		} catch (error) {
			await socket.leave(groupRoom(roomId));
			throw error;
		}
		return { groupId: roomId, role: membership.role };
	});

	register(SOCKET_EVENTS.GROUP_LEAVE, async ({ groupId }) => {
		const roomId = validateSocketObjectId(groupId, 'Group ID');
		await socket.leave(groupRoom(roomId));
		return { groupId: roomId };
	});

	register(SOCKET_EVENTS.MESSAGE_SEND, async ({ groupId, message, type, attachments, replyTo, mentions, clientMessageId }) => {
		const roomId = validateSocketObjectId(groupId, 'Group ID');
		await assertAccountActive(orgId, userId);
		const savedMessage = await messageService.createUserMessage({ orgId, groupId: roomId, senderId: userId, message, type, attachments, replyTo, mentions, clientMessageId });
		const payload = toMessageDto(savedMessage, { author: socket.user });
		// A repeat goes back to the sender only: the group has already had it.
		(savedMessage.$locals.repeat ? socket : io.to(groupRoom(roomId))).emit(SOCKET_EVENTS.MESSAGE_NEW, payload);
		return { message: payload };
	});

	register(SOCKET_EVENTS.MESSAGE_READ, async ({ groupId, messageId }) => {
		const roomId = validateSocketObjectId(groupId, 'Group ID');
		const normalizedMessageId = validateSocketObjectId(messageId, 'Message ID');
		await assertAccountActive(orgId, userId);
		const message = await messageService.markMessageRead({ orgId, groupId: roomId, messageId: normalizedMessageId, userId });
		const payload = { messageId: message._id.toString(), readBy: [toRealtimeUserDto(socket.user)] };
		io.to(groupRoom(roomId)).emit(SOCKET_EVENTS.MESSAGE_READ, payload);
		return payload;
	});

	register(SOCKET_EVENTS.AI_ASK, async ({ groupId, question, stream = true, requestId, clientMessageId, timeZone }) => {
		const roomId = validateSocketObjectId(groupId, 'Group ID');
		validateAiQuestion(question);
		validateAiClientOptions({ stream, requestId, clientMessageId, timeZone });
		await assertAccountActive(orgId, userId);
		await groupService.verifyMemberAccess({ orgId, groupId: roomId, userId });
		const room = groupRoom(roomId);

		void Promise.resolve(
			aiOrchestratorService.ask({
				orgId,
				groupId: roomId,
				question,
				userId,
				stream,
				requestId,
				clientMessageId,
				timeZone,
				author: socket.user,
				onEvent: ({ event, data }) => {
					if (event === SOCKET_EVENTS.AI_THINKING || event === 'ai:thinking') {
						socket.emit(SOCKET_EVENTS.AI_THINKING, data); // like errors, only for the person who asked
					} else if (event === SOCKET_EVENTS.AI_DELTA || event === 'ai:delta') {
						io.to(room).emit(SOCKET_EVENTS.AI_DELTA, data);
					} else if (event === SOCKET_EVENTS.AI_COMPLETE || event === 'ai:complete') {
						io.to(room).emit(SOCKET_EVENTS.AI_COMPLETE, data);
					} else if (event === SOCKET_EVENTS.AI_ERROR || event === 'ai:error') {
						// Errors and refusals are for the person who asked, not the group.
						socket.emit(SOCKET_EVENTS.AI_ERROR, { ...data, requestId });
					}
				},
			})
		).then((result) => {
			// The group already has a repeated answer, so it goes to this person only.
			if (!result?.repeat) return;
			socket.emit(SOCKET_EVENTS.MESSAGE_NEW, result.question);
			socket.emit(SOCKET_EVENTS.MESSAGE_NEW, result.message);
			socket.emit(SOCKET_EVENTS.AI_COMPLETE, { ...result, groupId: roomId, requestId });
		}).catch((error) => {
			logger.error('Async AI ask failed in socket handler', { error, groupId: roomId, userId });
		});

		return { status: 'accepted', groupId: roomId };
	});

	for (const [event, isTyping] of [[SOCKET_EVENTS.TYPING_START, true], [SOCKET_EVENTS.TYPING_STOP, false]]) {
		register(event, async ({ groupId }) => {
			const roomId = validateSocketObjectId(groupId, 'Group ID');
			await groupService.verifyMemberAccess({ orgId, groupId: roomId, userId });
			const payload = { groupId: roomId, users: isTyping ? [toRealtimeUserDto(socket.user)] : [] };
			socket.to(groupRoom(roomId)).emit(SOCKET_EVENTS.TYPING, payload);
			return payload;
		});
	}

	register(SOCKET_EVENTS.PRESENCE_UPDATE, async () => {
		return presenceService.getPresence({ orgId, userId });
	});
}
