import mongoose from 'mongoose';
import { ValidationError } from '../utils/AppError.js';

export function validateDepartmentName(body = {}) {
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	if (!name || name.length > 80) throw new ValidationError('Department name must contain between 1 and 80 characters');
	return { name };
}

export function validateUserIds(body = {}) {
	const { userIds } = body;
	if (!Array.isArray(userIds) || userIds.length > 500 || userIds.some((id) => !mongoose.isValidObjectId(id))) {
		throw new ValidationError('userIds must be an array of up to 500 user IDs');
	}
	return { userIds: [...new Set(userIds.map(String))] };
}
