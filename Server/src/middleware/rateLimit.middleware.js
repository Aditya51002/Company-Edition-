import { rateLimit } from 'express-rate-limit';

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const message = { success: false, message: 'Too many attempts, please try again later' };
const skip = () => process.env.NODE_ENV === 'test';

// shortcut: in-memory rate-limit store, single instance only; use a shared store (e.g. Redis) before scaling out
const common = { standardHeaders: 'draft-7', legacyHeaders: false, message, skip };

export const loginIpLimiter = rateLimit({ ...common, windowMs: FIFTEEN_MINUTES, limit: 10 });

export const loginAccountLimiter = rateLimit({
	...common,
	windowMs: FIFTEEN_MINUTES,
	limit: 10,
	keyGenerator: (req) => `${String(req.body?.orgSlug || '').toLowerCase()}:${String(req.body?.loginId || '').toLowerCase()}`,
});

export const signupLimiter = rateLimit({ ...common, windowMs: 60 * 60 * 1000, limit: 5 });

// Runs after authenticate, so the key is the user rather than the IP.
export const changePasswordLimiter = rateLimit({
	...common,
	windowMs: FIFTEEN_MINUTES,
	limit: 10,
	keyGenerator: (req) => req.auth.userId,
});
