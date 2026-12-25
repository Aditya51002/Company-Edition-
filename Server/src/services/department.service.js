import mongoose from 'mongoose';
import Department from '../models/Department.js';
import Group from '../models/Group.js';
import GroupMember from '../models/GroupMember.js';
import User from '../models/User.js';
import { GROUP_ROLES, isOrgAdmin, ORG_ROLES } from '../constants/roles.js';
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from '../utils/AppError.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import audit from './audit.service.js';
import { closeGroupRoom, removeUserFromGroupRoom } from '../socket/realtime.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';

export const GENERAL_DEPARTMENT_NAME = 'General';

export function slugifyDepartmentName(name) {
	return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'department';
}

const sameId = (a, b) => String(a) === String(b);

/**
 * Plain documents for a department, its default "#name" group and the owner's membership,
 * with ids assigned up front so callers can insert them inside a transaction.
 */
export function buildDepartmentDocs({ orgId, ownerId, name, groupVisibility = 'department' }) {
	const departmentId = new mongoose.Types.ObjectId();
	const groupId = new mongoose.Types.ObjectId();
	return {
		department: { _id: departmentId, orgId, name, slug: slugifyDepartmentName(name), managerIds: [], defaultGroupId: groupId },
		group: {
			_id: groupId,
			orgId,
			name: `#${name}`,
			description: `Default group of the ${name} department`,
			visibility: groupVisibility,
			departmentId,
			owner: ownerId,
			createdBy: ownerId,
		},
		membership: { orgId, group: groupId, user: ownerId, role: GROUP_ROLES.OWNER },
	};
}

export function createDepartmentService({ logger = defaultLogger } = {}) {
	assertLogger(logger);

	async function requireDepartment(orgId, departmentId) {
		if (!mongoose.isValidObjectId(departmentId)) throw new NotFoundError('Department');
		const department = await Department.findOne({ _id: departmentId, orgId, archived: false });
		if (!department) throw new NotFoundError('Department');
		return department;
	}

	const isManager = (department, userId) => department.managerIds.some((id) => sameId(id, userId));

	function assertCanManageMembers(department, actor) {
		if (!isOrgAdmin(actor.orgRole) && !isManager(department, actor._id)) {
			throw new AuthorizationError('Only company admins or this department’s managers can change its members');
		}
	}

	// Active users of this company only; anything else is indistinguishable from missing.
	async function requireActiveUsers(orgId, userIds) {
		const ids = [...new Set(userIds.map(String))];
		const users = await User.find({ orgId, _id: { $in: ids }, accountStatus: 'active' }).select('_id orgRole departmentIds').lean();
		if (users.length !== ids.length) throw new NotFoundError('User');
		return users;
	}

	// managers <-> dept_manager role: promote employees who manage something, demote dept_managers who manage nothing.
	async function syncManagerRoles(orgId, userIds) {
		for (const userId of userIds) {
			const managesSomething = await Department.exists({ orgId, managerIds: userId, archived: false });
			const user = await User.findOne({ _id: userId, orgId }).select('orgRole');
			if (!user) continue;
			if (managesSomething && user.orgRole === ORG_ROLES.EMPLOYEE) user.orgRole = ORG_ROLES.DEPT_MANAGER;
			else if (!managesSomething && user.orgRole === ORG_ROLES.DEPT_MANAGER) user.orgRole = ORG_ROLES.EMPLOYEE;
			else continue; // never touches org_admin / org_owner
			await user.save();
		}
	}

	async function joinDefaultGroups(orgId, departments, userIds) {
		const groupIds = departments.map((d) => d.defaultGroupId).filter(Boolean);
		if (!groupIds.length || !userIds.length) return;
		await GroupMember.bulkWrite(groupIds.flatMap((group) => userIds.map((user) => ({
			updateOne: {
				filter: { orgId, group, user },
				update: { $setOnInsert: { orgId, group, user, role: GROUP_ROLES.MEMBER, joinedAt: new Date() } },
				upsert: true,
			},
		}))));
	}

	async function leaveDefaultGroups(orgId, departments, userIds) {
		const groupIds = departments.map((d) => d.defaultGroupId).filter(Boolean);
		if (!groupIds.length || !userIds.length) return;
		// The default group's owner stays; ownership must be transferred first.
		const leaving = await GroupMember.find({ orgId, group: { $in: groupIds }, user: { $in: userIds }, role: { $ne: GROUP_ROLES.OWNER } }).select('user group').lean();
		await GroupMember.deleteMany({ orgId, _id: { $in: leaving.map((membership) => membership._id) } });
		for (const membership of leaving) removeUserFromGroupRoom(membership.user, membership.group);
	}

	async function listDepartments({ orgId }) {
		const departments = await Department.find({ orgId, archived: false })
			.sort({ name: 1 })
			.populate(fromParent('managerIds', 'name loginId'))
			.lean();
		// shortcut: one count per department; switch to an aggregate if companies have hundreds of departments
		return Promise.all(departments.map(async (department) => ({
			...department,
			memberCount: await User.countDocuments({ orgId, departmentIds: department._id, accountStatus: 'active' }),
		})));
	}

	async function createDepartment({ orgId, actor, name, ip }) {
		const docs = buildDepartmentDocs({ orgId, ownerId: actor._id, name });
		if (await Department.exists({ orgId, slug: docs.department.slug })) throw new ConflictError('A department with this name already exists');
		const department = await Department.create(docs.department);
		try {
			await Group.create(docs.group);
			await GroupMember.create(docs.membership);
		} catch (error) {
			// Same create-then-compensate pattern as group creation.
			await Promise.allSettled([
				Department.deleteOne({ _id: department._id, orgId }),
				Group.deleteOne({ _id: docs.group._id, orgId }),
			]);
			throw error;
		}
		audit.record({ orgId, actorId: actor._id, action: 'department.created', targetType: 'department', targetId: department._id, meta: { name }, ip });
		return department;
	}

	async function renameDepartment({ orgId, actor, departmentId, name, ip }) {
		const department = await requireDepartment(orgId, departmentId);
		const previous = department.name;
		department.name = name;
		department.slug = slugifyDepartmentName(name);
		try {
			await department.save();
		} catch (error) {
			if (error?.code === 11000) throw new ConflictError('A department with this name already exists');
			throw error;
		}
		await Group.updateOne({ _id: department.defaultGroupId, orgId }, { $set: { name: `#${name}` } });
		audit.record({ orgId, actorId: actor._id, action: 'department.updated', targetType: 'department', targetId: department._id, meta: { from: previous, to: name }, ip });
		return department;
	}

	async function archiveDepartment({ orgId, actor, departmentId, ip }) {
		const department = await requireDepartment(orgId, departmentId);
		department.archived = true;
		await department.save();
		await Group.updateOne({ _id: department.defaultGroupId, orgId }, { $set: { archived: true } });
		closeGroupRoom(department.defaultGroupId);
		await syncManagerRoles(orgId, department.managerIds);
		audit.record({ orgId, actorId: actor._id, action: 'department.archived', targetType: 'department', targetId: department._id, ip });
		return department;
	}

	async function listMembers({ orgId, actor, departmentId }) {
		const department = await requireDepartment(orgId, departmentId);
		const belongs = (actor.departmentIds || []).some((id) => sameId(id, department._id));
		if (!belongs && !isManager(department, actor._id) && !isOrgAdmin(actor.orgRole)) {
			throw new AuthorizationError('You are not a member of this department');
		}
		return User.find({ orgId, departmentIds: department._id }).sort({ name: 1 }).select('name loginId email orgRole accountStatus').lean();
	}

	async function addMembers({ orgId, actor, departmentId, userIds, ip }) {
		const department = await requireDepartment(orgId, departmentId);
		assertCanManageMembers(department, actor);
		const users = await requireActiveUsers(orgId, userIds);
		const ids = users.map((u) => u._id);
		await User.updateMany({ orgId, _id: { $in: ids } }, { $addToSet: { departmentIds: department._id } });
		await joinDefaultGroups(orgId, [department], ids);
		audit.record({ orgId, actorId: actor._id, action: 'department.members_changed', targetType: 'department', targetId: department._id, meta: { added: ids.map(String) }, ip });
		return department;
	}

	async function removeMembers({ orgId, actor, departmentId, userIds, ip }) {
		const department = await requireDepartment(orgId, departmentId);
		assertCanManageMembers(department, actor);
		const ids = userIds.filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(id));
		await User.updateMany({ orgId, _id: { $in: ids } }, { $pull: { departmentIds: department._id } });
		await leaveDefaultGroups(orgId, [department], ids);
		// Managers must be members, so a removed member stops managing this department.
		const removedManagers = department.managerIds.filter((managerId) => ids.some((id) => sameId(id, managerId)));
		if (removedManagers.length) {
			department.managerIds = department.managerIds.filter((managerId) => !removedManagers.some((id) => sameId(id, managerId)));
			await department.save();
			await syncManagerRoles(orgId, removedManagers);
		}
		audit.record({ orgId, actorId: actor._id, action: 'department.members_changed', targetType: 'department', targetId: department._id, meta: { removed: ids.map(String) }, ip });
		return department;
	}

	async function setManagers({ orgId, actor, departmentId, userIds, ip }) {
		const department = await requireDepartment(orgId, departmentId);
		const users = await requireActiveUsers(orgId, userIds);
		if (users.some((user) => !(user.departmentIds || []).some((id) => sameId(id, department._id)))) {
			throw new ValidationError('Managers must be members of the department');
		}
		const previous = department.managerIds.map(String);
		department.managerIds = users.map((u) => u._id);
		await department.save();
		const affected = [...new Set([...previous, ...users.map((u) => String(u._id))])];
		await syncManagerRoles(orgId, affected);
		audit.record({ orgId, actorId: actor._id, action: 'department.managers_changed', targetType: 'department', targetId: department._id, meta: { from: previous, to: department.managerIds.map(String) }, ip });
		return department;
	}

	/**
	 * Called when an admin edits a user's departmentIds directly (employee form): validates the ids
	 * and keeps default-group membership in step. Returns the normalized ids.
	 */
	async function applyUserDepartments({ orgId, userId, before = [], after = [] }) {
		const wanted = [...new Set(after.map(String))];
		const departments = await Department.find({ orgId, _id: { $in: wanted }, archived: false }).lean();
		if (departments.length !== wanted.length) throw new ValidationError('Unknown department');
		const added = departments.filter((d) => !before.some((id) => sameId(id, d._id)));
		const removedIds = before.filter((id) => !wanted.includes(String(id)));
		const removed = removedIds.length ? await Department.find({ orgId, _id: { $in: removedIds } }).lean() : [];
		return {
			departmentIds: departments.map((d) => d._id),
			async sync() {
				await joinDefaultGroups(orgId, added, [userId]);
				await leaveDefaultGroups(orgId, removed, [userId]);
				const managed = removed.filter((d) => d.managerIds.some((id) => sameId(id, userId)));
				if (managed.length) {
					await Department.updateMany({ orgId, _id: { $in: managed.map((d) => d._id) } }, { $pull: { managerIds: userId } });
					await syncManagerRoles(orgId, [userId]);
				}
			},
		};
	}

	return {
		addMembers,
		applyUserDepartments,
		archiveDepartment,
		createDepartment,
		listDepartments,
		listMembers,
		removeMembers,
		renameDepartment,
		requireDepartment,
		setManagers,
	};
}

const departmentService = createDepartmentService();
export default departmentService;
