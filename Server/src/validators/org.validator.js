import mongoose from 'mongoose';
import { ORG_ROLE_VALUES } from '../constants/roles.js';
import { ValidationError } from '../utils/AppError.js';
import { validateLoginId, validateOptionalEmail, validatePasswordStrength } from './auth.validator.js';

const MAX_PAGE_SIZE = 100;

function validateName(value) {
	if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) {
		throw new ValidationError('Name must contain between 1 and 100 characters');
	}
	return value.trim();
}

function validateOrgRole(value) {
	if (!ORG_ROLE_VALUES.includes(value)) throw new ValidationError('Invalid company role');
	return value;
}

function validateDepartmentIds(value) {
	if (!Array.isArray(value) || value.some((id) => !mongoose.isValidObjectId(id))) {
		throw new ValidationError('departmentIds must be an array of IDs');
	}
	return [...new Set(value.map(String))];
}

function validatePage(value, fallback, max = Number.MAX_SAFE_INTEGER) {
	if (value === undefined || value === '') return fallback;
	const number = Number(value);
	if (!Number.isInteger(number) || number < 1 || number > max) throw new ValidationError('Invalid pagination');
	return number;
}

export function validateIdParam(params = {}) {
	if (!mongoose.isValidObjectId(params.id)) throw new ValidationError('Invalid ID');
	return { id: params.id };
}

export function validateOrgUpdate(body = {}) {
	const result = {};
	if (body.name !== undefined) result.name = validateName(body.name);
	if (body.settings !== undefined) {
		if (!body.settings || typeof body.settings !== 'object') throw new ValidationError('settings must be an object');
		const { allowEmployeeGroupCreation, aiEnabled } = body.settings;
		if (allowEmployeeGroupCreation !== undefined && typeof allowEmployeeGroupCreation !== 'boolean') {
			throw new ValidationError('allowEmployeeGroupCreation must be a boolean');
		}
		if (aiEnabled !== undefined && typeof aiEnabled !== 'boolean') throw new ValidationError('aiEnabled must be a boolean');
		result.settings = { allowEmployeeGroupCreation, aiEnabled };
	}
	return result;
}

export function validateUserListQuery(query = {}) {
	if (query.role !== undefined && query.role !== '') validateOrgRole(query.role);
	if (query.status && !['active', 'deactivated'].includes(query.status)) throw new ValidationError('Invalid status');
	if (query.departmentId && !mongoose.isValidObjectId(query.departmentId)) throw new ValidationError('Invalid department ID');
	return {
		q: typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '',
		role: query.role || undefined,
		status: query.status || undefined,
		departmentId: query.departmentId || undefined,
		page: validatePage(query.page, 1),
		limit: validatePage(query.limit, 20, MAX_PAGE_SIZE),
	};
}

export function validatePageQuery(query = {}) {
	return { page: validatePage(query.page, 1), limit: validatePage(query.limit, 50, MAX_PAGE_SIZE) };
}

export function validateCreateUser(body = {}) {
	return {
		name: validateName(body.name),
		loginId: validateLoginId(body.loginId),
		email: validateOptionalEmail(body.email),
		orgRole: body.orgRole === undefined ? 'employee' : validateOrgRole(body.orgRole),
		departmentIds: body.departmentIds === undefined ? [] : validateDepartmentIds(body.departmentIds),
		tempPassword: body.tempPassword === undefined || body.tempPassword === '' ? undefined : validatePasswordStrength(body.tempPassword, 'Temporary password'),
	};
}

export function validateUpdateUser(body = {}) {
	const changes = {};
	if (body.name !== undefined) changes.name = validateName(body.name);
	if (body.email !== undefined) changes.email = validateOptionalEmail(body.email) ?? null;
	if (body.loginId !== undefined) changes.loginId = validateLoginId(body.loginId);
	if (body.orgRole !== undefined) changes.orgRole = validateOrgRole(body.orgRole);
	if (body.departmentIds !== undefined) changes.departmentIds = validateDepartmentIds(body.departmentIds);
	if (!Object.keys(changes).length) throw new ValidationError('Nothing to update');
	return changes;
}

export const MAX_BULK_ROWS = 500;

// Shape only; each row is validated individually by the service so one bad row does not fail the import.
export function validateBulkUsers(body = {}) {
	const { users } = body;
	if (!Array.isArray(users) || users.length === 0 || users.length > MAX_BULK_ROWS) {
		throw new ValidationError(`users must be an array of 1 to ${MAX_BULK_ROWS} rows`);
	}
	return {
		rows: users.map((row) => {
			const departments = typeof row?.departments === 'string' ? row.departments.split(';') : row?.departments;
			return { ...(row && typeof row === 'object' ? row : {}), departments: Array.isArray(departments) ? departments.slice(0, 20) : [] };
		}),
	};
}

export function validateTransferOwnership(body = {}) {
	if (!mongoose.isValidObjectId(body.userId)) throw new ValidationError('A valid userId is required');
	return { userId: body.userId };
}
