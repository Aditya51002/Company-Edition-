import { ValidationError } from '../utils/AppError.js';
import { validateClientMessageId } from './message.validator.js';

// The client may only choose streaming and its own ids; model and limits are server-side.
export function validateAiClientOptions({ stream, requestId, clientMessageId } = {}) {
	validateClientMessageId(clientMessageId);
	if (stream !== undefined && typeof stream !== 'boolean') throw new ValidationError('stream must be a boolean');
	if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length > 64)) {
		throw new ValidationError('requestId must be a string of at most 64 characters');
	}
	return { stream, requestId, clientMessageId };
}

export const MAX_QUESTION_LENGTH = 4000;

export function validateAiQuestion(question) {
	const length = typeof question === 'string' ? question.trim().length : 0;
	if (length < 1 || length > MAX_QUESTION_LENGTH) {
		throw new ValidationError(`question must be 1-${MAX_QUESTION_LENGTH} characters`);
	}
	return question;
}

export function validateAiAskBody(body) {
	if (!body || typeof body !== 'object') throw new ValidationError('Request body must be an object');
	if (!body.groupId) throw new ValidationError('groupId is required');
	validateAiQuestion(body.question);
	return { groupId: body.groupId, question: body.question, ...validateAiClientOptions(body) };
}
