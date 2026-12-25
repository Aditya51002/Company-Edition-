import Organization from '../models/Organization.js';
import User from '../models/User.js';
import { AuthenticationError } from '../utils/AppError.js';

const TTL_MS = 30_000;
// shortcut: in-process accountStatus cache, single instance only; move to Redis before scaling out
const cache = new Map();

// Long-lived sockets re-check the account and company on sensitive events.
// A change is seen within TTL_MS (a deactivation immediately on this instance).
export async function assertAccountActive(orgId, userId) {
	const key = String(userId);
	const cached = cache.get(key);
	let status = cached && cached.expiresAt > Date.now() ? cached.status : null;
	if (!status) {
		const [user, organization] = await Promise.all([
			User.findOne({ _id: userId, orgId }).select('accountStatus').lean(),
			Organization.findById(orgId).select('status').lean(),
		]);
		status = organization?.status === 'active' ? user?.accountStatus || 'missing' : 'company_inactive';
		cache.set(key, { status, expiresAt: Date.now() + TTL_MS });
	}
	if (status !== 'active') throw new AuthenticationError();
}

export function invalidateAccountStatus(userId) {
	cache.delete(String(userId));
}
