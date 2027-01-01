// Limits shared by HTTP routes and socket events, so switching between them does not reset a budget.
import { MemoryStore } from 'express-rate-limit';
import { LIMITS } from '../config/limits.js';
import { RateLimitError } from '../utils/AppError.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export function retryMessage(what, resetTime) {
	const seconds = Math.max(1, Math.ceil((resetTime - Date.now()) / 1000));
	let wait = `${seconds} second${seconds === 1 ? '' : 's'}`;
	if (seconds >= 2 * 60 * 60) wait = `${Math.ceil(seconds / 3600)} hours`;
	else if (seconds >= 120) wait = `${Math.ceil(seconds / 60)} minutes`;
	return `${what}. Try again in ${wait}.`;
}

// shortcut: in-memory counters, single instance only; use a shared store (e.g. Redis) before scaling out
function createLimit(limit, windowMs, what) {
	const store = new MemoryStore();
	store.init({ windowMs });
	const take = async (key) => {
		const { totalHits, resetTime } = await store.increment(String(key));
		if (totalHits > limit) throw new RateLimitError(retryMessage(what, resetTime));
	};
	take.refund = (key) => store.decrement(String(key));
	return take;
}

export const limitMessages = createLimit(LIMITS.messagesPerMinute, MINUTE, 'You are sending messages too quickly');
export const limitUploads = createLimit(LIMITS.uploadsPerHour, HOUR, 'Too many uploads');
export const limitGroupCreation = createLimit(LIMITS.groupsPerHour, HOUR, 'Too many new groups');
export const limitAiSettings = createLimit(LIMITS.aiSettingsPerHour, HOUR, 'You are saving AI settings too often');
export const limitIntegrations = createLimit(LIMITS.integrationsPerMinute, MINUTE, 'Too many requests');

const limitAiUser = createLimit(LIMITS.aiPerUserPerMinute, MINUTE, 'Too many AI questions');
const limitAiCompany = createLimit(LIMITS.aiPerCompanyPerMinute, MINUTE, 'Your company has asked too many AI questions');
// The 24 hours start with the user's first question.
const limitAiDay = createLimit(LIMITS.aiPerUserPerDay, 24 * HOUR, 'You have used all your AI questions for today');

// Questions running now. A key is removed when its count returns to zero.
const runningByUser = new Map();
const runningByCompany = new Map();
let running = 0;

export const aiRunningCounts = () => ({ total: running, users: runningByUser.size, companies: runningByCompany.size });

function count(map, key, change) {
	const next = (map.get(key) || 0) + change;
	if (next > 0) map.set(key, next);
	else map.delete(key);
}

// Returns the function that frees the running place; call it when the question is finished.
export async function startAiQuestion({ orgId, userId }) {
	const user = String(userId);
	const company = String(orgId);
	const busy = (message) => new RateLimitError(`${message} Try again when one has finished.`);
	if ((runningByUser.get(user) || 0) >= LIMITS.aiConcurrentPerUser) throw busy('You already have AI questions running.');
	if ((runningByCompany.get(company) || 0) >= LIMITS.aiConcurrentPerCompany) throw busy('Your company has too many AI questions running.');
	if (running >= LIMITS.aiConcurrent) throw busy('Collix AI is busy with other questions.');

	const occupy = (change) => {
		running += change;
		count(runningByUser, user, change);
		count(runningByCompany, company, change);
	};
	// Taken before any await, so questions arriving together cannot all pass the checks.
	occupy(1);
	try {
		await limitAiUser(user);
		await limitAiCompany(company);
		// Last, so a question refused by another limit does not use up the day.
		await limitAiDay(user).catch(async (error) => {
			await limitAiCompany.refund(company);
			throw error;
		});
	} catch (error) {
		occupy(-1);
		throw error;
	}
	return () => occupy(-1);
}
