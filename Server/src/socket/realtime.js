import { getIO } from './index.js';

// Server-initiated socket actions. No-ops when the socket server is not running (tests, scripts).

export function revokeUserSessions(userId, reason = 'revoked') {
	const io = getIO();
	if (!io) return;
	const room = `user:${userId}`;
	io.to(room).emit('session:revoked', { reason });
	io.in(room).disconnectSockets(true);
}

export function removeUserFromGroupRoom(userId, groupId) {
	const io = getIO();
	if (!io) return;
	io.in(`user:${userId}`).socketsLeave(`group:${groupId}`);
	io.to(`user:${userId}`).emit('group:removed', { groupId: String(groupId) });
}

export function closeGroupRoom(groupId) {
	const io = getIO();
	if (!io) return;
	io.to(`group:${groupId}`).emit('group:removed', { groupId: String(groupId) });
	io.in(`group:${groupId}`).socketsLeave(`group:${groupId}`);
}
