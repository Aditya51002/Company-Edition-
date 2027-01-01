import { appSettings } from '../config/apps.js';

function getId(value) {
	// A raw ObjectId's .id is its 12-byte Buffer, so convert ObjectIds before trying .id.
	if (typeof value?.toHexString === 'function') return value.toHexString();
	return value?.id || value?._id?.toString?.() || value?._id || value?.toString?.();
}

export function toGroupDto(group, { memberCount, documentCount, githubStatus } = {}) {
	if (!group) return null;
	return {
		id: getId(group),
		name: group.name,
		description: group.description || undefined,
		image: group.image || undefined,
		visibility: group.visibility,
		departmentId: group.departmentId ? getId(group.departmentId) : null,
		aiConfiguration: group.aiConfiguration || undefined,
		// Left out where apps are off.
		...(appSettings() ? { githubRepo: group.githubRepo || null } : {}),
		...(githubStatus ? { githubStatus } : {}),
		ownerId: getId(group.owner),
		createdAt: group.createdAt,
		archived: Boolean(group.archived),
		...(memberCount !== undefined ? { memberCount } : {}),
		...(documentCount !== undefined ? { documentCount } : {}),
	};
}

// For people outside the group who may join it. AI settings hold free text written for its members, and the repo is theirs to know.
export function toDiscoverableGroupDto({ group, ...counts }) {
	const { aiConfiguration: _members, githubRepo: _repo, ...dto } = toGroupDto(group, counts);
	return dto;
}

// The reply to a manager's action. Company admins manage groups they are not in, so it holds no details.
export const toManagedGroupDto = (group) => ({ id: getId(group), ownerId: getId(group.owner), archived: Boolean(group.archived) });

export function toGroupSummaryDto(summary) {
	return toGroupDto(summary.group, summary);
}
