import mongoose from 'mongoose';
import { GROUP_ROLES, GROUP_ROLE_VALUES } from '../constants/roles.js';

export const GROUP_VISIBILITY_VALUES = Object.freeze(['private', 'department', 'org']);
import { ValidationError } from '../utils/AppError.js';
import { validateSocketObjectId } from './socket.validator.js';

export function validateNewGroup({ name, visibility, departmentId } = {}) {
	if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
		throw new ValidationError('Group name must contain between 1 and 120 characters');
	}
	if (visibility !== undefined && !GROUP_VISIBILITY_VALUES.includes(visibility)) {
		throw new ValidationError('Group visibility must be private, department or org');
	}
	if (departmentId !== undefined && departmentId !== null && !mongoose.isValidObjectId(departmentId)) {
		throw new ValidationError('Invalid department ID');
	}
}

export function validateGroupRole(role) {
	if (role !== undefined && !GROUP_ROLE_VALUES.includes(role)) {
		throw new ValidationError('Invalid group role');
	}
}

export function validateGroupQuery(query = {}) {
	if (query && typeof query !== 'object') {
		throw new ValidationError('Query must be an object');
	}
}

export function validateGroupParams(params = {}) {
	if (!params || typeof params !== 'object') {
		throw new ValidationError('Request parameters must be an object');
	}

	return { groupId: validateSocketObjectId(params.groupId, 'Group ID') };
}

export function validateGroupMemberParams(params = {}) {
	return { ...validateGroupParams(params), userId: validateSocketObjectId(params.userId, 'User ID') };
}

export function validateUserIdBody(body = {}) {
	return { userId: validateSocketObjectId(body?.userId, 'User ID') };
}

export function validateAddMemberInput({ userId, role } = {}) {
	validateGroupRole(role);
	if (role === GROUP_ROLES.OWNER) throw new ValidationError('Ownership cannot be assigned by adding a member');
	return {
		userId: validateSocketObjectId(userId, 'User ID'),
		role,
	};
}
