import { GROUP_ROLES, ORG_ROLES } from './roles.js';

export const GROUP_PERMISSIONS = Object.freeze({
	MANAGE_GROUP: [GROUP_ROLES.OWNER, GROUP_ROLES.ADMIN],
	MANAGE_MEMBERS: [GROUP_ROLES.OWNER, GROUP_ROLES.ADMIN],
	MODERATE_MEMBERS: [GROUP_ROLES.OWNER, GROUP_ROLES.ADMIN, GROUP_ROLES.MODERATOR],
});

const { OWNER, ADMIN, DEPT_MANAGER, EMPLOYEE } = ORG_ROLES;

// CREATE_GROUP for employees is further gated by organization.settings.allowEmployeeGroupCreation,
// and for dept_managers by their own departments (see hasOrgPermission / group.service).
// MANAGE_ORG_SETTINGS for org_admin excludes ownership transfer, which is TRANSFER_OWNERSHIP.
export const ORG_PERMISSIONS = Object.freeze({
	MANAGE_USERS: [OWNER, ADMIN],
	MANAGE_DEPARTMENTS: [OWNER, ADMIN],
	VIEW_AUDIT_LOG: [OWNER, ADMIN],
	MANAGE_ORG_SETTINGS: [OWNER, ADMIN],
	TRANSFER_OWNERSHIP: [OWNER],
	CREATE_GROUP: [OWNER, ADMIN, DEPT_MANAGER, EMPLOYEE],
});

export function hasOrgPermission({ orgRole, organization }, permission) {
	if (!ORG_PERMISSIONS[permission]?.includes(orgRole)) return false;
	if (permission === 'CREATE_GROUP' && orgRole === EMPLOYEE) {
		return organization?.settings?.allowEmployeeGroupCreation !== false;
	}
	return true;
}
