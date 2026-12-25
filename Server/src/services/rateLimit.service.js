// Limits shared by HTTP routes and socket events, so switching between them does not reset a budget.
import { MemoryStore } from 'express-rate-limit';
import { LIMITS } from '../config/limits.js';
import { RateLimitError } from '../utils/AppError.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export function retryMessage(what, resetTime) {
	const seconds = Math.max(1, Math.ceil((resetTime - Date.now()) / 1000));
	const wait = seconds < 120 ? `${seconds} second${seconds === 1 ? '' : 's'}` : `${Math.ceil(seconds / 60)} minutes`;
	return `${what}. Try again in ${wait}.`;
}

// shortcut: in-memory counters, single instance only; use a shared store (e.g. Redis) before scaling out
function createLimit(limit, windowMs, what) {
	const store = new MemoryStore();
	store.init({ windowMs });
	return async (key) => {
		const { totalHits, resetTime } = await store.increment(String(key));
		if (totalHits > limit) throw new RateLimitError(retryMessage(what, resetTime));
	};
}

export const limitMessages = createLimit(LIMITS.messagesPerMinute, MINUTE, 'You are sending messages too quickly');
export const limitUploads = createLimit(LIMITS.uploadsPerHour, HOUR, 'Too many uploads');
export const limitGroupCreation = createLimit(LIMITS.groupsPerHour, HOUR, 'Too many new groups');

const limitAiUser = createLimit(LIMITS.aiPerUserPerMinute, MINUTE, 'Too many AI questions');
const limitAiCompany = createLimit(LIMITS.aiPerCompanyPerMinute, MINUTE, 'Your company has asked too many AI questions');
let aiRunning = 0;

// Returns the function that frees the running place; call it when the question is finished.
export async function startAiQuestion({ orgId, userId }) {
	if (aiRunning >= LIMITS.aiConcurrent) throw new RateLimitError('Collix AI is busy. Try again in a few seconds.');
	// Taken before any await, so questions arriving together cannot all pass the check.
	aiRunning += 1;
	try {
		await limitAiUser(userId);
		await limitAiCompany(orgId);
	} catch (error) {
		aiRunning -= 1;
		throw error;
	}
	return () => {
		aiRunning -= 1;
	};
}
