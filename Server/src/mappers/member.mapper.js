function getId(value) {
	// A raw ObjectId's .id is its 12-byte Buffer, so convert ObjectIds before trying .id.
	if (typeof value?.toHexString === 'function') return value.toHexString();
	return value?.id || value?._id?.toString?.() || value?._id || value?.toString?.();
}

export function toMemberDto(member) {
	if (!member) return null;

	return {
		id: getId(member),
		name: member.name || member.username || 'Member',
		role: member.role || 'member',
		status: member.status || 'offline',
	};
}
