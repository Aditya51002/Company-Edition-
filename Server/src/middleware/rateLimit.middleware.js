import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { LIMITS } from '../config/limits.js';
import { limitAiSettings, limitGroupCreation, limitIntegrations, limitMessages, limitUploads, retryMessage } from '../services/rateLimit.service.js';
import asyncHandler from '../utils/asyncHandler.js';

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const message = (req) => ({ success: false, message: retryMessage('Too many attempts', req.rateLimit.resetTime) });
// Off in tests, which log in and sign up far more often than a person; a test of the limits turns them on.
const skip = () => process.env.NODE_ENV === 'test' && process.env.RATE_LIMITS_IN_TEST !== 'true';

// shortcut: in-memory rate-limit store, single instance only; use a shared store (e.g. Redis) before scaling out
const common = { standardHeaders: 'draft-7', legacyHeaders: false, message, skip };

export const loginIpLimiter = rateLimit({ ...common, windowMs: FIFTEEN_MINUTES, limit: LIMITS.loginPerIp });

// Normalised like validateLoginInput, so spaces or capitals cannot start a new count.
const account = (req) => [req.body?.orgSlug, req.body?.loginId].map((value) => String(value || '').trim().toLowerCase()).join(':');
const failedLogins = { ...common, windowMs: FIFTEEN_MINUTES, skipSuccessfulRequests: true };

// Strict for one address, so a stranger cannot easily lock someone else out.
export const loginAccountIpLimiter = rateLimit({ ...failedLogins, limit: 10, keyGenerator: (req) => `${account(req)}:${ipKeyGenerator(req.ip)}` });
export const loginAccountLimiter = rateLimit({ ...failedLogins, limit: LIMITS.loginPerAccount, keyGenerator: account });

export const signupLimiter = rateLimit({ ...common, windowMs: 60 * 60 * 1000, limit: 5 });

// Runs after authenticate, so the key is the user rather than the IP.
export const changePasswordLimiter = rateLimit({
	...common,
	windowMs: FIFTEEN_MINUTES,
	limit: 10,
	keyGenerator: (req) => req.auth.userId,
});

const perUser = (take) => asyncHandler(async (req, res, next) => {
	await take(req.auth.userId);
	next();
});

export const messageLimiter = perUser(limitMessages);
export const uploadLimiter = perUser(limitUploads);
export const groupCreationLimiter = perUser(limitGroupCreation);
export const aiSettingsLimiter = perUser(limitAiSettings);
export const integrationLimiter = perUser(limitIntegrations);
