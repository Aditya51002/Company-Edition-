import { MAX_REASON_LENGTH, MAX_STATEMENT_LENGTH } from '../models/Decision.js';
import { ValidationError } from '../utils/AppError.js';
import { validateGroupMessageParams, validatePagination } from './message.validator.js';
import { validateSocketObjectId } from './socket.validator.js';

export function validateDecisionParams(params = {}) {
	return { ...validateGroupMessageParams(params), decisionId: validateSocketObjectId(params.decisionId, 'Decision ID') };
}

// Anything else in the body (an author, a date, a company) is dropped here.
export function validateDecisionBody(body) {
	const statement = typeof body?.statement === 'string' ? body.statement.trim() : '';
	if (!statement || statement.length > MAX_STATEMENT_LENGTH) throw new ValidationError(`The statement must be 1 to ${MAX_STATEMENT_LENGTH} characters`);
	return { messageId: validateSocketObjectId(body.messageId, 'Message ID'), statement };
}

export function validateWithdrawBody(body) {
	const reason = body?.reason ?? '';
	if (typeof reason !== 'string' || reason.trim().length > MAX_REASON_LENGTH) throw new ValidationError(`The reason must be text of at most ${MAX_REASON_LENGTH} characters`);
	return { reason: reason.trim() };
}

export function validateDecisionQuery(query = {}) {
	const { status } = query;
	if (status !== undefined && !['active', 'past'].includes(status)) throw new ValidationError('status must be active or past');
	return { ...validatePagination(query), status };
}
