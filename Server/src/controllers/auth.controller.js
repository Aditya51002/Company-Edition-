import {
	changePassword as changeUserPassword,
	loginUser,
	logoutUser,
	sanitizeUser,
	searchUsers,
	signupCompany as createCompany,
	toOrganizationSummary,
} from '../services/auth.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import { created, success } from '../utils/response.js';
import { toAccountDto, toRealtimeUserDto } from '../mappers/user.mapper.js';

const signupCompany = asyncHandler(async (req, res) => {
	const result = await createCompany(req.body, { ip: req.ip });
	return created(res, {
		message: 'Company created successfully',
		data: { token: result.token, user: toAccountDto(result.user), organization: result.organization },
	});
});

const login = asyncHandler(async (req, res) => {
	const result = await loginUser(req.body, { ip: req.ip });
	return success(res, {
		message: 'Login successful',
		data: { token: result.token, user: toAccountDto(result.user), organization: result.organization },
	});
});

const me = asyncHandler(async (req, res) => {
	return success(res, {
		message: 'Authenticated user fetched successfully',
		data: { user: toAccountDto(sanitizeUser(req.user)), organization: toOrganizationSummary(req.organization) },
	});
});

const changePassword = asyncHandler(async (req, res) => {
	const result = await changeUserPassword({ user: req.user, ...req.body, ip: req.ip });
	return success(res, { message: 'Password changed successfully', data: { token: result.token, user: toAccountDto(result.user) } });
});

const logout = asyncHandler(async (req, res) => {
	await logoutUser({ user: req.user, ip: req.ip });
	return success(res, { message: 'Logged out successfully', data: {} });
});

const search = asyncHandler(async (req, res) => {
	const { q, groupId } = req.query;
	const users = await searchUsers({ orgId: req.auth.orgId, query: q, currentUserId: req.user._id, orgRole: req.auth.orgRole, groupId });
	return success(res, { message: 'Users fetched successfully', data: { users: users.map(toRealtimeUserDto) } });
});

export { changePassword, login, logout, me, search, signupCompany };
