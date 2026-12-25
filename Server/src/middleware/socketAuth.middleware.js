import { AuthenticationError } from '../utils/AppError.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { loadAuthContext } from '../services/auth.service.js';

function extractToken(socket) {
	const authToken = socket.handshake.auth?.token;
	if (typeof authToken === 'string' && authToken.trim()) return authToken.trim();
	const authorization = socket.handshake.headers?.authorization;
	if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) return authorization.slice(7).trim();
	return null;
}

export function createSocketAuthMiddleware({ logger = defaultLogger } = {}) {
	assertLogger(logger);
	return async function socketAuth(socket, next) {
		try {
			const token = extractToken(socket);
			if (!token) throw new AuthenticationError();
			const { user, organization, auth } = await loadAuthContext(token);
			// Temporary-password users get no realtime access; not an auth failure, so the client does not log out.
			if (user.mustChangePassword) return next(new Error('PASSWORD_CHANGE_REQUIRED'));
			socket.user = user;
			socket.organization = organization;
			socket.auth = auth;
			return next();
		} catch (error) {
			logger.warn('Socket authentication failed', { error, socketId: socket.id });
			return next(new AuthenticationError());
		}
	};
}

export default createSocketAuthMiddleware;
