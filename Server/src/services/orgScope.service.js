import mongoose from 'mongoose';
import Group from '../models/Group.js';
import User from '../models/User.js';
import { NotFoundError } from '../utils/AppError.js';

function requireOrgId(orgId) {
	if (!orgId) throw new Error('orgId is required for tenant-scoped access');
}

// Another company's group (or a malformed id) is indistinguishable from a missing one: always 404.
export async function requireOrgGroup(orgId, groupId) {
	requireOrgId(orgId);
	if (!mongoose.isValidObjectId(groupId)) throw new NotFoundError('Group');
	const group = await Group.findOne({ _id: groupId, orgId, archived: false });
	if (!group) throw new NotFoundError('Group');
	return group;
}

export async function requireOrgUser(orgId, userId, { activeOnly = true } = {}) {
	requireOrgId(orgId);
	if (!mongoose.isValidObjectId(userId)) throw new NotFoundError('User');
	const user = await User.findOne({ _id: userId, orgId, ...(activeOnly ? { accountStatus: 'active' } : {}) });
	if (!user) throw new NotFoundError('User');
	return user;
}

export default { requireOrgGroup, requireOrgUser };
