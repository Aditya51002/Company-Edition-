import { isOrgAdmin } from '../constants/roles.js';
import departmentService from '../services/department.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import { created, success } from '../utils/response.js';

function toDepartmentDto(department) {
	return {
		id: department._id.toString(),
		name: department.name,
		slug: department.slug,
		defaultGroupId: department.defaultGroupId?.toString() || null,
		managers: (department.managerIds || []).map((manager) => (manager?.name
			? { id: manager._id.toString(), name: manager.name, loginId: manager.loginId }
			: { id: manager.toString() })),
		...(department.memberCount !== undefined ? { memberCount: department.memberCount } : {}),
	};
}

const context = (req) => ({ orgId: req.auth.orgId, actor: req.user, requesterId: req.user._id, orgRole: req.auth.orgRole, ip: req.ip });

const list = asyncHandler(async (req, res) => {
	const departments = await departmentService.listDepartments({ orgId: req.auth.orgId });
	return success(res, { message: 'Departments fetched successfully', data: { departments: departments.map(toDepartmentDto) } });
});

const create = asyncHandler(async (req, res) => {
	const department = await departmentService.createDepartment({ ...context(req), name: req.body.name });
	return created(res, { message: 'Department created', data: { department: toDepartmentDto(department) } });
});

const rename = asyncHandler(async (req, res) => {
	const department = await departmentService.renameDepartment({ ...context(req), departmentId: req.params.id, name: req.body.name });
	return success(res, { message: 'Department updated', data: { department: toDepartmentDto(department) } });
});

const archive = asyncHandler(async (req, res) => {
	await departmentService.archiveDepartment({ ...context(req), departmentId: req.params.id });
	return success(res, { message: 'Department archived', data: {} });
});

const listMembers = asyncHandler(async (req, res) => {
	const members = await departmentService.listMembers({ ...context(req), departmentId: req.params.id });
	return success(res, {
		message: 'Department members fetched successfully',
		data: { members: members.map((m) => ({ id: m._id.toString(), name: m.name, loginId: m.loginId, ...((isOrgAdmin(req.auth.orgRole) || m._id.equals(req.user._id)) && m.email ? { email: m.email } : {}), orgRole: m.orgRole, accountStatus: m.accountStatus })) },
	});
});

const addMembers = asyncHandler(async (req, res) => {
	const department = await departmentService.addMembers({ ...context(req), departmentId: req.params.id, userIds: req.body.userIds });
	return success(res, { message: 'Members added', data: { department: toDepartmentDto(department) } });
});

const removeMembers = asyncHandler(async (req, res) => {
	const department = await departmentService.removeMembers({ ...context(req), departmentId: req.params.id, userIds: req.body.userIds });
	return success(res, { message: 'Members removed', data: { department: toDepartmentDto(department) } });
});

const setManagers = asyncHandler(async (req, res) => {
	const department = await departmentService.setManagers({ ...context(req), departmentId: req.params.id, userIds: req.body.userIds });
	return success(res, { message: 'Managers updated', data: { department: toDepartmentDto(department) } });
});

export { addMembers, archive, create, list, listMembers, removeMembers, rename, setManagers };
