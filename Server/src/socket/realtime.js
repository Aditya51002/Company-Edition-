import GroupMember from '../models/GroupMember.js';
import { GROUP_PERMISSIONS } from '../constants/permissions.js';
import { SOCKET_EVENTS } from '../utils/socket.utils.js';
import { getIO } from './io.js';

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

// To the person who asked, in all their tabs. Each tab knows its own question by clientMessageId.
export function announceAiThinking(userId, data) {
	getIO()?.to(`user:${userId}`).emit(SOCKET_EVENTS.AI_THINKING, data);
}

// To the people who may confirm decisions now, each by their own room: the group's room has members in it.
export async function announceDecisionOffer({ orgId, groupId, messageId, offered }) {
	const io = getIO();
	if (!io) return;
	const managers = await GroupMember.find({ orgId, group: groupId, role: { $in: GROUP_PERMISSIONS.MANAGE_GROUP }, banned: false }).select('user').lean();
	if (!managers.length) return; // to() with no room would reach everyone
	io.to(managers.map(({ user }) => `user:${user}`)).emit(SOCKET_EVENTS.DECISION_OFFER, { groupId: String(groupId), messageId: String(messageId), offered });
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
