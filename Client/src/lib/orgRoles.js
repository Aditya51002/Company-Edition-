export const ORG_ROLE_LABELS = {
  org_owner: 'Owner',
  org_admin: 'Admin',
  dept_manager: 'Department manager',
  employee: 'Employee',
};

export const ORG_ROLE_RANK = { employee: 0, dept_manager: 1, org_admin: 2, org_owner: 3 };

export const ADMIN_ROLES = ['org_owner', 'org_admin'];

// Mirrors the server's rank rule: manage only users ranked strictly below you (never yourself).
export function canManage(actor, target) {
  if (!actor || !target || actor.id === target.id) return false;
  return ORG_ROLE_RANK[actor.orgRole] > ORG_ROLE_RANK[target.orgRole];
}

// Roles an actor may hand out: strictly below their own; org_owner only via ownership transfer.
export function assignableRoles(actorRole) {
  return Object.keys(ORG_ROLE_RANK).filter((role) => role !== 'org_owner' && ORG_ROLE_RANK[role] < ORG_ROLE_RANK[actorRole]);
}
