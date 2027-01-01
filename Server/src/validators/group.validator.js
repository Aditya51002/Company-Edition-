import mongoose from 'mongoose';
import { GROUP_ROLES, GROUP_ROLE_VALUES } from '../constants/roles.js';

export const GROUP_VISIBILITY_VALUES = Object.freeze(['private', 'department', 'org']);
import { ValidationError } from '../utils/AppError.js';
import { validateSocketObjectId } from './socket.validator.js';
import intentPatterns from '../config/intentPatterns.json' with { type: 'json' };

// The choices offered in Client/src/components/groups/AIConfigStep.jsx.
const AI_CONFIG_VALUES = {
	workspaceDomain: ['software-development', 'placement-preparation', 'college-studies', 'research', 'business', 'hr-recruitment', 'marketing', 'legal', 'customer-support', 'general'],
	persona: ['senior-software-engineer', 'technical-architect', 'recruiter', 'mentor', 'teacher', 'research-assistant', 'product-manager', 'business-consultant'],
	responseStyle: ['concise', 'balanced', 'detailed'],
	defaultMode: ['hybrid', 'document-first', 'general-assistant'],
	creativity: ['low', 'medium', 'high'],
};
const CAPABILITY_KEYS = Object.values(intentPatterns.capabilities).flatMap((capability) => capability.aliases);
const METADATA_KEYS = ['industry', 'experienceLevel', 'preferredLanguage', 'timezone'];
export const MAX_INSTRUCTIONS_LENGTH = 2000;
const MAX_METADATA_LENGTH = 100;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function pick(source, keys, isValid, label) {
	if (!isObject(source)) throw new ValidationError(`${label} must be an object`);
	return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => {
		if (!isValid(source[key])) throw new ValidationError(`Invalid ${label} value for ${key}`);
		return [key, source[key]];
	}));
}

// For saving only: groups stored before these limits are still read as they are.
// Unknown keys are dropped, because capability names end up in the AI prompt.
export function validateAiConfiguration(config) {
	if (config === undefined) return undefined;
	if (!isObject(config)) throw new ValidationError('AI configuration must be an object');
	const result = {};
	for (const [field, values] of Object.entries(AI_CONFIG_VALUES)) {
		if (config[field] === undefined) continue;
		if (!values.includes(config[field])) throw new ValidationError(`Invalid AI setting: ${field}`);
		result[field] = config[field];
	}
	const { additionalInstructions, capabilities, metadata } = config;
	if (additionalInstructions !== undefined) {
		if (typeof additionalInstructions !== 'string' || additionalInstructions.length > MAX_INSTRUCTIONS_LENGTH) {
			throw new ValidationError(`Additional instructions must be at most ${MAX_INSTRUCTIONS_LENGTH} characters`);
		}
		result.additionalInstructions = additionalInstructions;
	}
	if (capabilities !== undefined) result.capabilities = pick(capabilities, CAPABILITY_KEYS, (value) => typeof value === 'boolean', 'capabilities');
	if (metadata !== undefined) {
		result.metadata = pick(metadata, METADATA_KEYS, (value) => typeof value === 'string' && value.length <= MAX_METADATA_LENGTH, 'metadata');
	}
	return result;
}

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

// The same form the gateway accepts.
export const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/\.{0,2}[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;

export function validateGithubRepoBody(body = {}) {
	const repo = typeof body?.repo === 'string' ? body.repo.trim() : '';
	if (!GITHUB_REPO.test(repo)) throw new ValidationError('Write the GitHub repo as owner/name, for example acme/website');
	return { repo };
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
