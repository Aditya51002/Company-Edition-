function getId(value) {
	// A raw ObjectId's .id is its 12-byte Buffer, so convert ObjectIds before trying .id.
	if (typeof value?.toHexString === 'function') return value.toHexString();
	return value?.id || value?._id?.toString?.() || value?._id || value?.toString?.();
}

export function toGroupDto(group, { memberCount, documentCount } = {}) {
	if (!group) return null;
	return {
		id: getId(group),
		name: group.name,
		description: group.description || undefined,
		image: group.image || undefined,
		visibility: group.visibility,
		departmentId: group.departmentId ? getId(group.departmentId) : null,
		aiConfiguration: group.aiConfiguration || undefined,
		ownerId: getId(group.owner),
		createdAt: group.createdAt,
		archived: Boolean(group.archived),
		...(memberCount !== undefined ? { memberCount } : {}),
		...(documentCount !== undefined ? { documentCount } : {}),
	};
}

export function toGroupSummaryDto(summary) {
	return toGroupDto(summary.group, summary);
}
