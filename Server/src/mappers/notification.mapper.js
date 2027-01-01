import { toUserDto } from './user.mapper.js';

function getId(value) {
	// A raw ObjectId's .id is its 12-byte Buffer, so convert ObjectIds before trying .id.
	if (typeof value?.toHexString === 'function') return value.toHexString();
	return value?.id || value?._id?.toString?.() || value?._id || value?.toString?.();
}

// Failure notices stored by older versions carry raw error text. It is never sent out.
function visibleText({ type, message, data }) {
	if (type !== 'DOCUMENT_FAILED' || data?.errorShown) return { message, data: data || {} };
	const { error: _raw, ...rest } = data || {};
	return { message: 'A file could not be processed. Open Documents to try it again.', data: rest };
}

// inGroup: whether the recipient is an active member of the group now. Without that, nothing about the group goes out.
export function toNotificationDto(notification, { inGroup = false } = {}) {
	if (!notification) return null;
	const { message, data } = visibleText(notification);
	const target = notification.target?.toObject?.() ?? notification.target ?? { type: 'chat', tab: 'chat', id: null };

	const id = getId(notification);
	return {
		id,
		recipientId: getId(notification.recipient),
		actor: notification.actor ? toUserDto(notification.actor) || { id: getId(notification.actor) } : null,
		group: inGroup && notification.group ? { id: getId(notification.group), name: notification.group.name } : null,
		category: notification.category,
		type: notification.type,
		title: notification.title,
		message,
		icon: notification.icon || 'bell',
		color: notification.color || 'blue',
		priority: notification.priority || 'normal',
		status: notification.status || 'UNREAD',
		isRead: notification.status === 'READ',
		deduplicationKey: notification.deduplicationKey || null,
		target: { ...target, groupId: inGroup ? target.groupId ?? getId(notification.group) ?? null : null },
		data,
		createdAt: notification.createdAt,
		updatedAt: notification.updatedAt,
	};
}

export default toNotificationDto;
