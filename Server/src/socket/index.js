import { Server } from 'socket.io';
import { createSocketConfig } from '../config/socket.js';
import createSocketAuthMiddleware from '../middleware/socketAuth.middleware.js';
import { isSessionCurrent } from '../services/auth.service.js';
import { toRealtimeUserDto } from '../mappers/user.mapper.js';
import { limitMessages } from '../services/rateLimit.service.js';
import groupService from '../services/group.service.js';
import messageService from '../services/message.services.js';
import presenceService from '../services/presence.services.js';
import aiOrchestrator from '../services/rag/aiOrchestrator.service.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { SOCKET_EVENTS } from '../utils/socket.utils.js';
import { registerChatSocketHandlers } from './chat.socket.js';

let ioInstance = null;

export function getIO() {
	return ioInstance;
}

export function initializeSocketServer(httpServer, {
	config = createSocketConfig(),
	groupService: groups = groupService,
	messageService: messages = messageService,
	presenceService: presence = presenceService,
	aiOrchestratorService: ai = aiOrchestrator,
	rateLimitGuard,
	logger = defaultLogger,
} = {}) {
	assertLogger(logger);
	const io = new Server(httpServer, config);
	ioInstance = io;
	io.use(createSocketAuthMiddleware({ logger }));

	registerConnectionHandlers(io, { groups, messages, presence, ai, rateLimitGuard, logger });
	return io;
}

// Split from initializeSocketServer so tests can drive it with a fake io.
// Same budget as the HTTP message route. AI questions are limited inside the orchestrator.
async function limitSocketEvents({ event, socket }) {
	if (event === SOCKET_EVENTS.MESSAGE_SEND) await limitMessages(socket.user._id);
}

// The longest delay a timer can hold (about 24.8 days); a longer one would fire at once.
const MAX_TIMER_MS = 2 ** 31 - 1;

function disconnectAtTokenExpiry(socket) {
	const expiresAt = socket.auth?.expiresAt;
	if (!expiresAt) return;
	let timer;
	const check = () => {
		const left = expiresAt - Date.now();
		if (left > 0) {
			timer = setTimeout(check, Math.min(left, MAX_TIMER_MS));
			return;
		}
		socket.emit('session:revoked', { reason: 'expired' });
		socket.disconnect(true);
	};
	socket.on('disconnect', () => clearTimeout(timer));
	check();
}

export function registerConnectionHandlers(io, {
	groups, messages, presence, ai, rateLimitGuard = limitSocketEvents, stillAllowed = isSessionCurrent, logger,
}) {
	// Presence only ever reaches the user's own company room.
	function broadcastPresence(user, status) {
		io.to(`org:${user.orgId}`).emit(SOCKET_EVENTS.PRESENCE_UPDATE, { user: toRealtimeUserDto(user), status });
	}

	io.on('connection', (socket) => {
		const orgId = socket.user.orgId.toString();
		disconnectAtTokenExpiry(socket);
		socket.join([`org:${orgId}`, `user:${socket.user._id.toString()}`]);
		const presenceState = presence.markConnected({ orgId, userId: socket.user._id, socketId: socket.id });
		socket.emit(SOCKET_EVENTS.AI_SETTING, { enabled: socket.organization?.settings?.aiEnabled !== false }); // changes follow from realtime.js
		if (presenceState.becameOnline) broadcastPresence(socket.user, presenceState.status);
		logger.info('Socket connected', { socketId: socket.id, userId: socket.user._id.toString() });
		// Access may have ended while connecting, before this socket was in the room that gets disconnected.
		void stillAllowed(socket.user).then((allowed) => {
			if (allowed) return;
			socket.emit('session:revoked', { reason: 'revoked' });
			socket.disconnect(true);
		}).catch((error) => logger.error('Could not re-check a new connection', { error, socketId: socket.id }));

		registerChatSocketHandlers({
			io,
			socket,
			groupService: groups,
			messageService: messages,
			presenceService: presence,
			aiOrchestratorService: ai,
			rateLimitGuard,
			logger,
		});

		socket.on('disconnect', (reason) => {
			const state = presence.markDisconnected({ orgId, userId: socket.user._id, socketId: socket.id });
			if (state.becameOffline) broadcastPresence(socket.user, state.status);
			logger.info('Socket disconnected', { socketId: socket.id, userId: socket.user._id.toString(), reason });
		});
	});
}
