import User from '../models/User.js';
import { AuthenticationError } from '../utils/AppError.js';

const TTL_MS = 30_000;
// shortcut: in-process accountStatus cache, single instance only; move to Redis before scaling out
const cache = new Map();

// Long-lived sockets re-check the account on sensitive events; a deactivation is seen within TTL_MS (immediately on this instance).
export async function assertAccountActive(orgId, userId) {
	const key = String(userId);
	const cached = cache.get(key);
	let status = cached && cached.expiresAt > Date.now() ? cached.status : null;
	if (!status) {
		status = (await User.findOne({ _id: userId, orgId }).select('accountStatus').lean())?.accountStatus || 'missing';
		cache.set(key, { status, expiresAt: Date.now() + TTL_MS });
	}
	if (status !== 'active') throw new AuthenticationError();
}

export function invalidateAccountStatus(userId) {
	cache.delete(String(userId));
}
