import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { changePasswordLimiter, loginAccountIpLimiter, loginAccountLimiter, loginIpLimiter, signupLimiter } from '../middleware/rateLimit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { changePassword, login, logout, me, search, signupCompany } from '../controllers/auth.controller.js';
import { validateChangePasswordInput, validateLoginInput, validateSignupCompanyInput } from '../validators/auth.validator.js';

const router = Router();

/**
 * POST /api/v1/auth/signup-company
 * Create a company and its owner account.
 */
router.post('/signup-company', signupLimiter, validate({ body: validateSignupCompanyInput }), signupCompany);

/**
 * POST /api/v1/auth/login
 * Authenticate with workspace slug + login ID + password.
 */
router.post('/login', loginIpLimiter, loginAccountIpLimiter, loginAccountLimiter, validate({ body: validateLoginInput }), login);

/**
 * POST /api/v1/auth/change-password
 * Change the current user's password; returns a new token.
 */
router.post('/change-password', authenticate, changePasswordLimiter, validate({ body: validateChangePasswordInput }), changePassword);

/**
 * POST /api/v1/auth/logout
 * Revoke all of the current user's tokens.
 */
router.post('/logout', authenticate, logout);

/**
 * GET /api/v1/auth/me
 * Fetch the current user and their company.
 */
router.get('/me', authenticate, me);

/**
 * GET /api/v1/auth/users/search
 * Search active users in the caller's company (excluding self and, optionally, a group's members).
 */
router.get('/users/search', authenticate, search);

export default router;
