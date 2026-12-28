import orgService from '../services/org.service.js';
import { requestSearchDataDeletion } from '../services/searchData.service.js';
import { toAccountDto } from '../mappers/user.mapper.js';
import asyncHandler from '../utils/asyncHandler.js';
import { created, success } from '../utils/response.js';

function toOrganizationDto(organization) {
	return {
		id: organization._id.toString(),
		name: organization.name,
		slug: organization.slug,
		settings: {
			allowEmployeeGroupCreation: organization.settings?.allowEmployeeGroupCreation !== false,
			aiEnabled: organization.settings?.aiEnabled !== false,
		},
		searchData: { deletionPending: Boolean(organization.searchDeletionAskedAt), deletedAt: organization.searchDeletedAt || null },
	};
}

function toAuditEntryDto(entry) {
	return {
		id: entry._id.toString(),
		action: entry.action,
		actor: entry.actorId ? { id: entry.actorId._id?.toString() || String(entry.actorId), name: entry.actorId.name, loginId: entry.actorId.loginId } : null,
		targetType: entry.targetType,
		targetId: entry.targetId,
		meta: entry.meta || {},
		ip: entry.ip,
		createdAt: entry.createdAt,
	};
}

const context = (req) => ({ orgId: req.auth.orgId, actor: req.user, ip: req.ip });

const getOrganization = asyncHandler(async (req, res) => {
	const organization = await orgService.getOrganization(req.auth.orgId);
	return success(res, { message: 'Company fetched successfully', data: { organization: toOrganizationDto(organization) } });
});

const updateOrganization = asyncHandler(async (req, res) => {
	const organization = await orgService.updateOrganization({ ...context(req), ...req.body });
	return success(res, { message: 'Company updated', data: { organization: toOrganizationDto(organization) } });
});

const deleteSearchData = asyncHandler(async (req, res) => {
	const organization = toOrganizationDto(await requestSearchDataDeletion(context(req)));
	return success(res, { message: organization.searchData.deletionPending ? 'The deletion is not finished yet. It is tried again until it is done.' : 'Search data deleted', data: { organization } });
});

const listUsers = asyncHandler(async (req, res) => {
	const { users, ...pagination } = await orgService.listUsers({ orgId: req.auth.orgId, ...req.query });
	return success(res, { message: 'Users fetched successfully', data: { users: users.map(toAccountDto), pagination } });
});

const getUser = asyncHandler(async (req, res) => {
	const user = await orgService.getUser({ orgId: req.auth.orgId, userId: req.params.id });
	return success(res, { message: 'User fetched successfully', data: { user: toAccountDto(user) } });
});

// The temporary password is in this response only; it is never stored or logged in plain text.
const createUser = asyncHandler(async (req, res) => {
	const { user, temporaryPassword } = await orgService.createUser({ ...context(req), ...req.body });
	return created(res, { message: 'User created', data: { user: toAccountDto(user), temporaryPassword } });
});

// Temporary passwords appear in this response only, for the one-time credentials download.
const bulkCreateUsers = asyncHandler(async (req, res) => {
	const results = await orgService.bulkCreateUsers({ ...context(req), rows: req.body.rows });
	const created = results.filter((r) => r.status === 'created').length;
	return success(res, { message: `${created} of ${results.length} users created`, data: { results } });
});

const updateUser = asyncHandler(async (req, res) => {
	const user = await orgService.updateUser({ ...context(req), userId: req.params.id, changes: req.body });
	return success(res, { message: 'User updated', data: { user: toAccountDto(user) } });
});

const resetPassword = asyncHandler(async (req, res) => {
	const { user, temporaryPassword } = await orgService.resetPassword({ ...context(req), userId: req.params.id });
	return success(res, { message: 'Password reset', data: { user: toAccountDto(user), temporaryPassword } });
});

const deactivateUser = asyncHandler(async (req, res) => {
	const user = await orgService.deactivateUser({ ...context(req), userId: req.params.id });
	return success(res, { message: 'User deactivated', data: { user: toAccountDto(user) } });
});

const reactivateUser = asyncHandler(async (req, res) => {
	const user = await orgService.reactivateUser({ ...context(req), userId: req.params.id });
	return success(res, { message: 'User reactivated', data: { user: toAccountDto(user) } });
});

const transferOwnership = asyncHandler(async (req, res) => {
	const { owner } = await orgService.transferOwnership({ ...context(req), userId: req.body.userId });
	return success(res, { message: 'Ownership transferred. Sign in again to continue.', data: { owner: toAccountDto(owner) } });
});

const listAuditLog = asyncHandler(async (req, res) => {
	const { entries, ...pagination } = await orgService.listAuditLog({ orgId: req.auth.orgId, ...req.query });
	return success(res, { message: 'Audit log fetched successfully', data: { entries: entries.map(toAuditEntryDto), pagination } });
});

export {
	bulkCreateUsers,
	createUser,
	deactivateUser,
	deleteSearchData,
	getOrganization,
	getUser,
	listAuditLog,
	listUsers,
	reactivateUser,
	resetPassword,
	transferOwnership,
	updateOrganization,
	updateUser,
};
