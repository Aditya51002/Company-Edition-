import { ValidationError } from '../utils/AppError.js';
import { validateAiClientOptions } from './ai.validator.js';
import { validateSocketObjectId } from './socket.validator.js';

const HOUR = 60 * 60 * 1000;
export const PERIODS = { '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, all: null };

export function validateCatchUpBody(body) {
	const { after, period, timeZone } = body && typeof body === 'object' ? body : {};
	if ((after === undefined) === (period === undefined)) throw new ValidationError('Send either after (a message ID) or period');
	if (after !== undefined) validateSocketObjectId(after, 'after');
	else if (typeof period !== 'string' || !Object.hasOwn(PERIODS, period)) throw new ValidationError(`period must be one of ${Object.keys(PERIODS).join(', ')}`);
	validateAiClientOptions({ timeZone });
	return { after, period, timeZone };
}
