import mongoose from 'mongoose';
import Document from '../models/Document.js';
import Group from '../models/Group.js';
import GroupMember from '../models/GroupMember.js';
import presenceService from './presence.services.js';
import { connectionStatus, isListed, repoStatus } from './gateway.service.js';
import workspacePromptService from './rag/workspacePrompt.service.js';
import { GROUP_PERMISSIONS, hasOrgPermission } from '../constants/permissions.js';
import { GROUP_ROLES, isOrgAdmin, ORG_ROLES } from '../constants/roles.js';
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from '../utils/AppError.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { validateAiConfiguration, validateGroupRole, validateNewGroup } from '../validators/group.validator.js';
import eventBus from './eventBus.service.js';
import User from '../models/User.js';
import { requireOrgGroup, requireOrgUser } from './orgScope.service.js';
import Department from '../models/Department.js';
import audit from './audit.service.js';
import { closeGroupRoom, removeUserFromGroupRoom } from '../socket/realtime.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';

function idString(value) {
	return value?.toString();
}

// Groups a user may find and join without an invitation.
export function discoverableGroupFilter(user) {
	return {
		$or: [
			{ visibility: 'org' },
			{ visibility: 'department', departmentId: { $in: user.departmentIds || [] } },
		],
	};
}

export function isDiscoverableBy(group, user) {
	if (group.visibility === 'org') return true;
	if (group.visibility !== 'department' || !group.departmentId) return false;
	return (user.departmentIds || []).some((id) => idString(id) === idString(group.departmentId));
}

export function createGroupService({ logger = defaultLogger } = {}) {
	assertLogger(logger);

	async function userName(orgId, userId) {
		return (await User.findOne({ _id: userId, orgId }).select('name username').lean())?.name;
	}

	async function requireActiveMembership(orgId, groupId, userId) {
		const membership = await GroupMember.findOne({ orgId, group: groupId, user: userId, banned: false });
		if (!membership) throw new AuthorizationError('You are not an active member of this group');
		return membership;
	}

	async function verifyMemberAccess({ orgId, groupId, userId }) {
		await requireOrgGroup(orgId, groupId);
		return requireActiveMembership(orgId, groupId, userId);
	}

	async function requirePermission(orgId, groupId, userId, permission) {
		const membership = await verifyMemberAccess({ orgId, groupId, userId });
		if (!GROUP_PERMISSIONS[permission]?.includes(membership.role)) {
			throw new AuthorizationError('You do not have permission to perform this action');
		}
		return membership;
	}

	// shortcut: two countDocuments per group (fine for <=100 groups/page); switch to one $group aggregate if lists grow
	async function withCounts(orgId, groups) {
		return Promise.all(groups.map(async (group) => {
			const [memberCount, documentCount] = await Promise.all([
				GroupMember.countDocuments({ orgId, group: group._id, banned: false }),
				Document.countDocuments({ orgId, group: group._id }),
			]);
			return { group, memberCount, documentCount };
		}));
	}

	async function createGroup({ orgId, actor, organization, name, description = '', image, visibility = 'private', departmentId = null, aiConfiguration }) {
		validateNewGroup({ name, visibility, departmentId });
		if (!hasOrgPermission({ orgRole: actor.orgRole, organization }, 'CREATE_GROUP')) {
			throw new AuthorizationError('Your company does not allow you to create groups');
		}
		if (visibility === 'department') {
			if (!departmentId) throw new ValidationError('A department is required for department visibility');
			const department = mongoose.isValidObjectId(departmentId)
				? await Department.findOne({ _id: departmentId, orgId, archived: false }).lean()
				: null;
			if (!department) throw new ValidationError('Unknown department');
			// org_admin+: any department; dept_manager: departments they manage; employee: departments they belong to.
			const manages = department.managerIds.some((id) => idString(id) === idString(actor._id));
			const belongs = (actor.departmentIds || []).some((id) => idString(id) === idString(departmentId));
			const allowed = isOrgAdmin(actor.orgRole) || (actor.orgRole === ORG_ROLES.DEPT_MANAGER ? manages : belongs);
			if (!allowed) {
				throw new AuthorizationError(actor.orgRole === ORG_ROLES.DEPT_MANAGER
					? 'You can only create department groups for departments you manage'
					: 'You can only create groups for your own departments');
			}
		}

		aiConfiguration = validateAiConfiguration(aiConfiguration ?? undefined);
		let promptTemplateId = null;
		if (aiConfiguration) {
			try {
				const template = await workspacePromptService.getOrCreateWorkspacePrompt(orgId, aiConfiguration, logger);
				promptTemplateId = template?._id || null;
			} catch (err) {
				logger.error('Failed to resolve PromptTemplate during group creation:', err);
			}
		}

		const group = await Group.create({
			orgId,
			name: name.trim(),
			description: description.trim(),
			image: image?.trim() || null,
			visibility,
			departmentId: visibility === 'department' ? departmentId : null,
			owner: actor._id,
			createdBy: actor._id,
			...(aiConfiguration ? { aiConfiguration } : {}),
			...(promptTemplateId ? { promptTemplate: promptTemplateId } : {}),
		});

		try {
			await GroupMember.create({ orgId, group: group._id, user: actor._id, role: GROUP_ROLES.OWNER });
			return group;
		} catch (error) {
			try {
				await Group.deleteOne({ _id: group._id, orgId });
			} catch (cleanupError) {
				logger.error('Failed to clean up partially created group', { error: cleanupError, groupId: group._id.toString() });
			}
			throw error;
		}
	}

	async function getAIConfiguration({ orgId, groupId, requesterId }) {
		await verifyMemberAccess({ orgId, groupId, userId: requesterId });
		const group = await Group.findOne({ _id: groupId, orgId }).populate(fromParent('promptTemplate')).lean();
		return {
			aiConfiguration: group.aiConfiguration || {},
			promptTemplate: group.promptTemplate || null,
		};
	}

	async function configureAI({ orgId, groupId, actorId, aiConfiguration }) {
		await requirePermission(orgId, groupId, actorId, 'MANAGE_GROUP');
		aiConfiguration = validateAiConfiguration(aiConfiguration);
		// The prompt is built from these two; without them the database would refuse the save.
		if (!aiConfiguration?.workspaceDomain || !aiConfiguration?.persona) {
			throw new ValidationError('Choose a domain and a persona before saving the AI settings');
		}
		const template = await workspacePromptService.getOrCreateWorkspacePrompt(orgId, aiConfiguration, logger);
		const group = await Group.findOneAndUpdate(
			{ _id: groupId, orgId },
			{ $set: { aiConfiguration, promptTemplate: template?._id ?? null } },
			{ returnDocument: 'after' },
		).populate(fromParent('promptTemplate'));
		eventBus.publish('AI_CONFIGURATION_UPDATED', { orgId: idString(orgId), groupId: idString(groupId), actorId: idString(actorId) });
		return { group, promptTemplate: template };
	}

	async function joinGroup({ orgId, user, groupId, ip }) {
		const group = await requireOrgGroup(orgId, groupId);
		if (!isDiscoverableBy(group, user)) throw new AuthorizationError('This group requires an invitation');
		const existing = await GroupMember.findOne({ orgId, group: groupId, user: user._id });
		if (existing?.banned) throw new AuthorizationError('You are banned from this group');
		if (existing) return existing;
		try {
			const membership = await GroupMember.create({ orgId, group: groupId, user: user._id });
			audit.record({ orgId, actorId: user._id, action: 'group.member_joined', targetType: 'group', targetId: groupId, meta: { userId: idString(user._id) }, ip });
			eventBus.publish('MEMBER_JOINED', { orgId: idString(orgId), groupId: idString(groupId), userId: idString(user._id), userName: user.name });
			return membership;
		} catch (error) {
			if (error?.code === 11000) return GroupMember.findOne({ orgId, group: groupId, user: user._id });
			throw error;
		}
	}

	async function addMember({ orgId, groupId, actorId, userId, role = GROUP_ROLES.MEMBER, ip }) {
		validateGroupRole(role);
		if (role === GROUP_ROLES.OWNER) throw new ValidationError('Ownership cannot be assigned by adding a member');
		const actorMembership = await requirePermission(orgId, groupId, actorId, 'MANAGE_MEMBERS');
		if (role === GROUP_ROLES.ADMIN && actorMembership.role !== GROUP_ROLES.OWNER) {
			throw new AuthorizationError('Only the group owner can assign the admin role');
		}
		const target = await requireOrgUser(orgId, userId);
		const existing = await GroupMember.findOne({ orgId, group: groupId, user: userId });
		if (existing && !existing.banned) throw new ConflictError('User is already a group member');
		let membership;
		if (existing) {
			existing.banned = false;
			existing.role = role;
			existing.joinedAt = new Date();
			membership = await existing.save();
		} else {
			membership = await GroupMember.create({ orgId, group: groupId, user: userId, role });
		}
		eventBus.publish('MEMBER_JOINED', { orgId: idString(orgId), groupId: idString(groupId), userId: idString(userId), userName: target.name });
		audit.record({ orgId, actorId, action: 'group.member_added', targetType: 'group', targetId: groupId, meta: { userId: idString(userId), role }, ip });
		return membership;
	}

	async function leaveGroup({ orgId, groupId, userId }) {
		const membership = await verifyMemberAccess({ orgId, groupId, userId });
		if (membership.role === GROUP_ROLES.OWNER) throw new ConflictError('Transfer group ownership before leaving');
		await GroupMember.deleteOne({ _id: membership._id, orgId });
		removeUserFromGroupRoom(userId, groupId, 'left');
		eventBus.publish('MEMBER_LEFT', { orgId: idString(orgId), groupId: idString(groupId), userId: idString(userId), userName: await userName(orgId, userId) });
	}

	async function listMembers({ orgId, groupId, requesterId, orgRole }) {
		await verifyMemberAccess({ orgId, groupId, userId: requesterId });
		const members = await GroupMember.find({ orgId, group: groupId, banned: false })
			.populate(fromParent('user', 'name username loginId email presence accountStatus'))
			.sort({ joinedAt: 1 })
			.lean();

		return members.map((m) => {
			const uId = m.user?._id?.toString?.() || m.user?.toString?.();
			const liveStatus = uId ? presenceService.getPresence({ orgId, userId: uId }).status : 'offline';
			return {
				id: m._id.toString(),
				role: m.role,
				joinedAt: m.joinedAt,
				status: liveStatus,
				user: m.user ? {
					id: uId,
					_id: uId,
					name: m.user.accountStatus === 'deactivated' ? `${m.user.name} (deactivated)` : m.user.name,
					username: m.user.username,
					loginId: m.user.loginId,
					active: m.user.accountStatus !== 'deactivated',
					...((isOrgAdmin(orgRole) || uId === idString(requesterId)) && m.user.email ? { email: m.user.email } : {}),
					presence: liveStatus,
				} : null,
			};
		});
	}

	async function getGroupSummary({ orgId, groupId, requesterId, orgRole }) {
		const group = await requireOrgGroup(orgId, groupId);
		const members = await listMembers({ orgId, groupId, requesterId, orgRole });
		const [{ memberCount, documentCount }] = await withCounts(orgId, [group]);
		return { group, memberCount, documentCount, members, githubStatus: await repoStatus(orgId, group.githubRepo) };
	}

	async function listMyGroups({ orgId, userId, page = 1, limit = 30 }) {
		const memberships = await GroupMember.find({ orgId, user: userId, banned: false })
			.select('group role joinedAt')
			.sort({ joinedAt: -1 })
			.skip((page - 1) * limit)
			.limit(limit)
			.populate({ path: 'group', match: { orgId, archived: false } })
			.lean();
		return withCounts(orgId, memberships.map(({ group }) => group).filter(Boolean));
	}

	async function listMyGroupIds(orgId, userId) {
		const memberships = await GroupMember.find({ orgId, user: userId, banned: false }).select('group').lean();
		return memberships.map((m) => m.group.toString());
	}

	async function listDiscoverableGroups({ orgId, user, page = 1, limit = 30 }) {
		const pageNum = Math.max(1, parseInt(page, 10) || 1);
		const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 30));
		const joinedGroupIds = (await listMyGroupIds(orgId, user._id)).map((id) => new mongoose.Types.ObjectId(id));

		const query = {
			orgId,
			archived: false,
			_id: { $nin: joinedGroupIds },
			...discoverableGroupFilter(user),
		};

		const [groups, total] = await Promise.all([
			Group.find(query).sort({ createdAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum).lean(),
			Group.countDocuments(query),
		]);
		const totalPages = Math.ceil(total / limitNum) || 1;
		return {
			groups: await withCounts(orgId, groups),
			page: pageNum,
			limit: limitNum,
			total,
			totalPages,
			hasNextPage: pageNum < totalPages,
		};
	}

	// Group owner, group admin (owner only for archive/transfer) or a company admin. Company admins need no membership.
	async function requireGroupManager({ orgId, groupId, actor, allowGroupAdmin }) {
		const group = await requireOrgGroup(orgId, groupId);
		const membership = await GroupMember.findOne({ orgId, group: groupId, user: actor._id, banned: false });
		const allowedRoles = allowGroupAdmin ? [GROUP_ROLES.OWNER, GROUP_ROLES.ADMIN] : [GROUP_ROLES.OWNER];
		if (!isOrgAdmin(actor.orgRole) && !allowedRoles.includes(membership?.role)) {
			throw new AuthorizationError('You do not have permission to perform this action');
		}
		return { group, membership };
	}

	async function removeMember({ orgId, groupId, actor, userId, ip }) {
		const { membership: actorMembership } = await requireGroupManager({ orgId, groupId, actor, allowGroupAdmin: true });
		if (!mongoose.isValidObjectId(userId)) throw new NotFoundError('Member');
		const target = await GroupMember.findOne({ orgId, group: groupId, user: userId });
		if (!target) throw new NotFoundError('Member');
		if (target.role === GROUP_ROLES.OWNER) throw new ConflictError('Transfer group ownership before removing the owner');
		const actingAsGroupAdmin = !isOrgAdmin(actor.orgRole) && actorMembership?.role === GROUP_ROLES.ADMIN;
		if (actingAsGroupAdmin && target.role === GROUP_ROLES.ADMIN) {
			throw new AuthorizationError('Group admins cannot remove other admins');
		}
		await GroupMember.deleteOne({ _id: target._id, orgId });
		removeUserFromGroupRoom(userId, groupId);
		audit.record({ orgId, actorId: actor._id, action: 'group.member_removed', targetType: 'group', targetId: groupId, meta: { userId: idString(userId) }, ip });
		eventBus.publish('MEMBER_LEFT', { orgId: idString(orgId), groupId: idString(groupId), userId: idString(userId), userName: await userName(orgId, userId) });
	}

	async function archiveGroup({ orgId, groupId, actor, ip }) {
		const { group } = await requireGroupManager({ orgId, groupId, actor, allowGroupAdmin: false });
		group.archived = true;
		await group.save();
		closeGroupRoom(groupId);
		audit.record({ orgId, actorId: actor._id, action: 'group.archived', targetType: 'group', targetId: groupId, ip });
		return group;
	}

	// repo null removes it. A group role is not enough: employees can create groups, and would reach any repo of the company.
	async function setGithubRepo({ orgId, groupId, actor, repo, ip }) {
		await requireOrgGroup(orgId, groupId);
		if (!isOrgAdmin(actor.orgRole)) throw new AuthorizationError('Only a company owner or admin can choose the GitHub repo of a group');
		if (repo) {
			const connection = await connectionStatus(orgId);
			if (connection.status !== 'connected') throw new ConflictError('GitHub is not connected. Connect it in the admin console, under Integrations.');
			if (!isListed(connection, repo)) throw new ValidationError('This repo is not in the list of your company. Add it in the admin console, under Integrations.');
		}
		const before = await Group.findOneAndUpdate({ _id: groupId, orgId, archived: false }, { $set: { githubRepo: repo } }, { returnDocument: 'before' });
		if (!before) throw new NotFoundError('Group');
		const previous = before.githubRepo || null;
		if (previous !== repo) {
			audit.record({ orgId, actorId: actor._id, action: repo ? 'group.github_repo_set' : 'group.github_repo_removed', targetType: 'group', targetId: groupId, meta: { ...(repo && { repo }), previous }, ip });
		}
		return repo;
	}

	// Makes newOwnerId the owner (joining them if needed); the previous owner stays as an admin.
	async function assignGroupOwner({ orgId, group, newOwnerId }) {
		await GroupMember.updateMany({ orgId, group: group._id, role: GROUP_ROLES.OWNER }, { $set: { role: GROUP_ROLES.ADMIN } });
		await GroupMember.findOneAndUpdate(
			{ orgId, group: group._id, user: newOwnerId },
			{ $set: { role: GROUP_ROLES.OWNER, banned: false }, $setOnInsert: { orgId, group: group._id, user: newOwnerId, joinedAt: new Date() } },
			{ upsert: true },
		);
		await Group.updateOne({ _id: group._id, orgId }, { $set: { owner: newOwnerId } });
	}

	async function transferGroupOwnership({ orgId, groupId, actor, userId, ip }) {
		const { group } = await requireGroupManager({ orgId, groupId, actor, allowGroupAdmin: false });
		await requireOrgUser(orgId, userId);
		const targetMembership = await GroupMember.findOne({ orgId, group: groupId, user: userId, banned: false });
		if (!targetMembership) throw new ValidationError('The new owner must be a member of the group');
		await assignGroupOwner({ orgId, group, newOwnerId: userId });
		audit.record({ orgId, actorId: actor._id, action: 'group.ownership_transferred', targetType: 'group', targetId: groupId, meta: { to: idString(userId) }, ip });
		return requireOrgGroup(orgId, groupId);
	}

	// For deactivation: each group the user owns goes to its earliest active admin, else to fallbackOwnerId.
	async function reassignOwnedGroups({ orgId, ownerId, fallbackOwnerId }) {
		const owned = await GroupMember.find({ orgId, user: ownerId, role: GROUP_ROLES.OWNER }).select('group').lean();
		let transferred = 0;
		for (const { group: groupId } of owned) {
			const group = await Group.findOne({ _id: groupId, orgId });
			if (!group) continue;
			const admins = await GroupMember.find({ orgId, group: groupId, role: GROUP_ROLES.ADMIN, banned: false, user: { $ne: ownerId } })
				.sort({ joinedAt: 1 })
				.populate({ path: 'user', match: { orgId, accountStatus: 'active' }, select: '_id' })
				.lean();
			const heir = admins.find((admin) => admin.user)?.user._id || fallbackOwnerId;
			await assignGroupOwner({ orgId, group, newOwnerId: heir });
			transferred += 1;
		}
		return transferred;
	}

	return {
		addMember,
		archiveGroup,
		reassignOwnedGroups,
		removeMember,
		transferGroupOwnership,
		configureAI,
		createGroup,
		getAIConfiguration,
		getGroupSummary,
		joinGroup,
		leaveGroup,
		listDiscoverableGroups,
		listMembers,
		listMyGroupIds,
		listMyGroups,
		requirePermission,
		setGithubRepo,
		verifyMemberAccess,
	};
}

const groupService = createGroupService();
export default groupService;
