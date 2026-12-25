import sendErrorResponse from '../utils/errorResponse.js';
import { loadAuthContext } from '../services/auth.service.js';
import { AppError } from '../utils/AppError.js';

// The only routes a user with a temporary password may call.
const PASSWORD_CHANGE_ALLOWED = new Set([
	'POST /api/v1/auth/change-password',
	'GET /api/v1/auth/me',
	'POST /api/v1/auth/logout',
]);

async function authenticate(req, res, next) {
	const authHeader = req.headers.authorization;
	const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
	if (!token) return sendErrorResponse(res, 401, 'Unauthorized');

	let context;
	try {
		context = await loadAuthContext(token);
	} catch {
		return sendErrorResponse(res, 401, 'Unauthorized');
	}

	req.user = context.user;
	req.organization = context.organization;
	req.auth = context.auth;

	const route = `${req.method} ${req.baseUrl}${req.path}`.replace(/\/+$/, '');
	if (context.user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(route)) {
		return next(new AppError('You must change your password before continuing', { statusCode: 403, code: 'PASSWORD_CHANGE_REQUIRED' }));
	}
	return next();
}

export default authenticate;
