export const GROUP_ROLES = Object.freeze({
	OWNER: 'owner',
	ADMIN: 'admin',
	MODERATOR: 'moderator',
	MEMBER: 'member',
});

export const GROUP_ROLE_VALUES = Object.freeze(Object.values(GROUP_ROLES));

export const ORG_ROLES = Object.freeze({
	OWNER: 'org_owner',
	ADMIN: 'org_admin',
	DEPT_MANAGER: 'dept_manager',
	EMPLOYEE: 'employee',
});

export const ORG_ROLE_VALUES = Object.freeze(Object.values(ORG_ROLES));
export const ORG_ROLE_RANK = Object.freeze({ employee: 0, dept_manager: 1, org_admin: 2, org_owner: 3 });

export function isOrgAdmin(orgRole) {
	return ORG_ROLE_RANK[orgRole] >= ORG_ROLE_RANK.org_admin;
}

// Rank rule: an actor may only manage users ranked strictly below them.
export function outranks(actorRole, targetRole) {
	return ORG_ROLE_RANK[actorRole] > ORG_ROLE_RANK[targetRole];
}
