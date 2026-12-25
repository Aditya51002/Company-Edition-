import { randomUUID } from 'node:crypto';
import { AppError, DependencyError } from './AppError.js';
import defaultLogger from './logger.js';

// Errors written for the person to read: their own mistakes, and messages already made safe.
export const isPublicError = (error) => error instanceof AppError && (error.statusCode < 500 || Boolean(error.isPublic));

// Logs what really happened and returns what the person may see. The request ID links the two.
export function toPublicError(error, { what = 'Something went wrong on our side', context = {}, log = defaultLogger } = {}) {
	const requestId = randomUUID();
	log.error('Request failed', { requestId, ...context, error });
	const safe = new DependencyError(`${what}. Try again. (Request ID: ${requestId})`);
	if (!(error instanceof DependencyError)) Object.assign(safe, { statusCode: 500, code: 'INTERNAL_ERROR' });
	safe.isPublic = true;
	return safe;
}
