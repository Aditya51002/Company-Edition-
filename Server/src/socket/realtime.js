import { SOCKET_EVENTS } from '../utils/socket.utils.js';
import { getIO } from './index.js';

// Server-initiated socket actions. No-ops when the socket server is not running (tests, scripts).

export function revokeUserSessions(userId, reason = 'revoked') {
	const io = getIO();
	if (!io) return;
	const room = `user:${userId}`;
	io.to(room).emit('session:revoked', { reason });
	io.in(room).disconnectSockets(true);
}

export function announceAiSetting(orgId, enabled) {
	getIO()?.to(`org:${orgId}`).emit(SOCKET_EVENTS.AI_SETTING, { enabled });
}

// Every tab of the person. reason 'left' means they did it themselves.
export function removeUserFromGroupRoom(userId, groupId, reason = 'removed') {
	const io = getIO();
	if (!io) return;
	io.in(`user:${userId}`).socketsLeave(`group:${groupId}`);
	io.to(`user:${userId}`).emit('group:removed', { groupId: String(groupId), reason });
}

export function closeGroupRoom(groupId) {
	const io = getIO();
	if (!io) return;
	io.to(`group:${groupId}`).emit('group:removed', { groupId: String(groupId) });
	io.in(`group:${groupId}`).socketsLeave(`group:${groupId}`);
}
