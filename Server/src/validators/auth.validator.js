import { COMMON_PASSWORDS } from '../constants/commonPasswords.js';
import { RESERVED_SLUGS, SLUG_PATTERN } from '../constants/reservedSlugs.js';
import { ValidationError } from '../utils/AppError.js';

const LOGIN_ID_PATTERN = /^[a-z0-9._-]{3,40}$/;
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;
export const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 8;

function requireString(value, message) {
	if (typeof value !== 'string' || !value.trim()) throw new ValidationError(message);
	return value.trim();
}

export function validatePasswordStrength(password, label = 'Password') {
	if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
		throw new ValidationError(`${label} must be at least ${MIN_PASSWORD_LENGTH} characters long`);
	}
	if (COMMON_PASSWORDS.has(password.toLowerCase())) {
		throw new ValidationError(`${label} is too common. Choose one that is harder to guess`);
	}
	return password;
}

export function validateSlug(value) {
	const slug = requireString(value, 'Workspace URL is required').toLowerCase();
	if (!SLUG_PATTERN.test(slug)) throw new ValidationError('Workspace URL must be 3-40 lowercase letters, numbers or dashes');
	if (RESERVED_SLUGS.includes(slug)) throw new ValidationError('This workspace URL is reserved');
	return slug;
}

export function validateLoginId(value) {
	const loginId = requireString(value, 'Login ID is required').toLowerCase();
	if (!LOGIN_ID_PATTERN.test(loginId)) {
		throw new ValidationError('Login ID must be 3-40 lowercase letters, numbers, dots, dashes or underscores');
	}
	return loginId;
}

// The pattern is quadratic on long input, so the length check must come first.
export function isValidEmail(value) {
	return typeof value === 'string' && value.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(value);
}

export function validateOptionalEmail(value) {
	if (value === undefined || value === null || value === '') return undefined;
	if (typeof value !== 'string' || !isValidEmail(value.trim())) throw new ValidationError('A valid email address is required');
	return value.trim().toLowerCase();
}

export function validateSignupCompanyInput(body = {}) {
	const companyName = requireString(body.companyName, 'Company name is required');
	if (companyName.length > 100) throw new ValidationError('Company name cannot exceed 100 characters');
	const ownerName = requireString(body.ownerName, 'Your name is required');
	if (ownerName.length > 100) throw new ValidationError('Name cannot exceed 100 characters');
	return {
		companyName,
		slug: validateSlug(body.slug),
		ownerName,
		loginId: validateLoginId(body.loginId),
		email: validateOptionalEmail(body.email),
		password: validatePasswordStrength(body.password),
	};
}

export function validateLoginInput(body = {}) {
	if (typeof body.password !== 'string' || !body.password) throw new ValidationError('Password is required');
	return {
		orgSlug: requireString(body.orgSlug, 'Workspace is required').toLowerCase(),
		loginId: requireString(body.loginId, 'Login ID is required').toLowerCase(),
		password: body.password,
	};
}

export function validateChangePasswordInput(body = {}) {
	if (typeof body.currentPassword !== 'string' || !body.currentPassword) throw new ValidationError('Current password is required');
	return { currentPassword: body.currentPassword, newPassword: validatePasswordStrength(body.newPassword, 'New password') };
}
