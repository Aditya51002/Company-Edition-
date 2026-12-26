import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Organization from '../models/Organization.js';
import User from '../models/User.js';
import Department from '../models/Department.js';
import Group from '../models/Group.js';
import GroupMember from '../models/GroupMember.js';
import { isOrgAdmin, ORG_ROLES } from '../constants/roles.js';
import { AuthenticationError, AuthorizationError, ConflictError, ValidationError } from '../utils/AppError.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import audit from './audit.service.js';
import { JWT_ALGORITHM } from '../config/jwt.js';
import { requireOrgGroup } from './orgScope.service.js';
import { buildDepartmentDocs, GENERAL_DEPARTMENT_NAME } from './department.service.js';
import { revokeUserSessions } from '../socket/realtime.js';

const SALT_ROUNDS = 10;
const ORG_CACHE_TTL_MS = 60_000;
const GENERIC_LOGIN_ERROR = 'Invalid workspace, login ID or password';
export const TEMP_PASSWORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TEMP_PASSWORD_EXPIRED = 'Your temporary password has expired. Ask an admin for a new one';

const isExpiredTemporary = (user) => Boolean(user.mustChangePassword && user.tempPasswordExpiresAt && user.tempPasswordExpiresAt <= new Date());

// Temporary passwords issued before they could expire get 7 days, counted from the first start.
export async function startTemporaryPasswordClock() {
	const { modifiedCount } = await User.updateMany(
		// Not owners: nobody can reset an owner's password, so theirs must not run out.
		{ mustChangePassword: true, tempPasswordExpiresAt: null, orgRole: { $ne: ORG_ROLES.OWNER } },
		{ $set: { tempPasswordExpiresAt: new Date(Date.now() + TEMP_PASSWORD_TTL_MS) } },
	).setOptions({ skipOrgFilter: true }); // every company's users
	if (modifiedCount) defaultLogger.info('Old temporary passwords now expire in 7 days', { count: modifiedCount });
}

// For a new socket: has access ended since its token was checked? Reads the database, not the caches.
export async function isSessionCurrent(user) {
	const [current, organization] = await Promise.all([
		User.findOne({ _id: user._id, orgId: user.orgId }).select('accountStatus tokenVersion').lean(),
		Organization.findById(user.orgId).select('status').lean(),
	]);
	return current?.accountStatus === 'active' && current.tokenVersion === user.tokenVersion && organization?.status === 'active';
}
// Compared against when the user does not exist, so response time does not reveal which part was wrong.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('collix-timing-equalizer', SALT_ROUNDS);

function getJwtSecret() {
	if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not defined');
	return process.env.JWT_SECRET;
}

function escapeRegex(text) {
	return text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
}

function sanitizeUser(user) {
	if (!user) return null;
	const plainUser = typeof user.toObject === 'function' ? user.toObject() : { ...user };
	delete plainUser.password;
	delete plainUser.passwordHash;
	delete plainUser.refreshToken;
	delete plainUser.__v;
	return plainUser;
}

function toOrganizationSummary(organization) {
	if (!organization) return null;
	return { id: organization._id.toString(), name: organization.name, slug: organization.slug };
}

async function hashPassword(password) {
	return bcrypt.hash(password, SALT_ROUNDS);
}

async function comparePassword(password, passwordHash) {
	return bcrypt.compare(password, passwordHash);
}

function generateToken(user) {
	return jwt.sign(
		{
			sub: user._id.toString(),
			orgId: user.orgId.toString(),
			orgRole: user.orgRole,
			tv: user.tokenVersion || 0,
			mcp: Boolean(user.mustChangePassword),
		},
		getJwtSecret(),
		{ expiresIn: process.env.JWT_EXPIRES_IN || '12h', algorithm: JWT_ALGORITHM },
	);
}

function verifyToken(token) {
	return jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
}

// shortcut: in-process cache, single instance only; move to Redis before scaling out
const organizationCache = new Map();

async function getOrganization(orgId) {
	const key = String(orgId);
	const cached = organizationCache.get(key);
	if (cached && cached.expiresAt > Date.now()) return cached.organization;
	const organization = await Organization.findById(orgId).lean();
	organizationCache.set(key, { organization, expiresAt: Date.now() + ORG_CACHE_TTL_MS });
	return organization;
}

function invalidateOrganizationCache(orgId) {
	if (orgId) organizationCache.delete(String(orgId));
	else organizationCache.clear();
}

// Shared by HTTP and socket auth: every rejection is a plain 401 so nothing about the account leaks.
async function loadAuthContext(token) {
	let decoded;
	try {
		decoded = verifyToken(token);
	} catch {
		throw new AuthenticationError();
	}
	const { sub, orgId, tv, exp } = decoded || {};
	if (!mongoose.isValidObjectId(sub) || !mongoose.isValidObjectId(orgId)) throw new AuthenticationError();

	const user = await User.findOne({ _id: sub, orgId });
	if (!user || user.accountStatus !== 'active' || user.tokenVersion !== tv || String(user.orgId) !== orgId) {
		throw new AuthenticationError();
	}
	const organization = await getOrganization(orgId);
	if (!organization || organization.status !== 'active') throw new AuthenticationError();

	return { user, organization, auth: { userId: user._id.toString(), orgId, orgRole: user.orgRole, expiresAt: exp ? exp * 1000 : null } };
}

function isTransactionUnsupported(error) {
	return error?.code === 20 || /Transaction numbers are only allowed/i.test(error?.message || '');
}

export function createAuthService({ logger = defaultLogger } = {}) {
	assertLogger(logger);

	// Company, owner, and the "General" department with its company-wide #General group, all or nothing.
	async function createOrganizationWithOwner(organizationDoc, ownerDoc, general) {
		const session = await mongoose.startSession();
		try {
			await session.withTransaction(async () => {
				await Organization.create([organizationDoc], { session });
				await User.create([ownerDoc], { session });
				await Department.create([general.department], { session });
				await Group.create([general.group], { session });
				await GroupMember.create([general.membership], { session });
			});
			return;
		} catch (error) {
			if (!isTransactionUnsupported(error)) throw error;
			logger.warn('MongoDB transactions unsupported; creating company without a transaction');
		} finally {
			await session.endSession();
		}
		// Standalone mongod: create-then-compensate, as group.service.createGroup does.
		const orgId = organizationDoc._id;
		await Organization.create(organizationDoc);
		try {
			await User.create(ownerDoc);
			await Department.create(general.department);
			await Group.create(general.group);
			await GroupMember.create(general.membership);
		} catch (error) {
			const cleanup = await Promise.allSettled([
				Organization.deleteOne({ _id: orgId }),
				User.deleteMany({ orgId }),
				Department.deleteMany({ orgId }),
				Group.deleteMany({ orgId }),
				GroupMember.deleteMany({ orgId }),
			]);
			for (const result of cleanup.filter((r) => r.status === 'rejected')) {
				logger.error('Failed to clean up partially created company', { error: result.reason, orgId: orgId.toString() });
			}
			throw error;
		}
	}

	async function signupCompany({ companyName, slug, ownerName, loginId, email, password }, { ip } = {}) {
		if (await Organization.exists({ slug })) throw new ConflictError('Workspace URL is taken');

		const orgId = new mongoose.Types.ObjectId();
		const ownerId = new mongoose.Types.ObjectId();
		const now = new Date();
		const general = buildDepartmentDocs({ orgId, ownerId, name: GENERAL_DEPARTMENT_NAME, groupVisibility: 'org' });
		try {
			await createOrganizationWithOwner(
				{ _id: orgId, name: companyName, slug, ownerId },
				{
					_id: ownerId,
					orgId,
					loginId,
					name: ownerName,
					email: email || undefined,
					passwordHash: await hashPassword(password),
					orgRole: ORG_ROLES.OWNER,
					departmentIds: [general.department._id],
					passwordChangedAt: now,
					lastLoginAt: now,
				},
				general,
			);
		} catch (error) {
			if (error?.code === 11000) {
				if (error.keyPattern?.slug) throw new ConflictError('Workspace URL is taken');
				logger.error('Company signup hit a duplicate key', { keyPattern: error.keyPattern });
				throw new ConflictError('An account with these details already exists');
			}
			throw error;
		}

		const [user, organization] = await Promise.all([User.findOne({ _id: ownerId, orgId }), Organization.findById(orgId).lean()]);
		audit.record({ orgId, actorId: ownerId, action: 'org.created', targetType: 'organization', targetId: orgId, meta: { slug }, ip });
		return { token: generateToken(user), user: sanitizeUser(user), organization: toOrganizationSummary(organization) };
	}

	async function loginUser({ orgSlug, loginId, password }, { ip } = {}) {
		const organization = await Organization.findOne({ slug: orgSlug, status: 'active' }).lean();
		const user = organization
			? await User.findOne({ orgId: organization._id, loginId }).select('+passwordHash')
			: null;
		const passwordMatches = await comparePassword(password, user?.passwordHash || DUMMY_PASSWORD_HASH);
		let failure = null;
		if (!user) failure = 'unknown_account';
		else if (!passwordMatches) failure = 'wrong_password';
		else if (user.accountStatus !== 'active') failure = 'deactivated';
		else if (isExpiredTemporary(user)) failure = 'temporary_password_expired';
		if (failure) {
			// Only for a real company, and without anything that was typed: a password can be typed into the wrong box.
			if (organization) {
				audit.record({ orgId: organization._id, action: 'auth.login_failed', targetType: 'user', targetId: user?._id, meta: { reason: failure }, ip });
			}
			// Saying it expired is safe: only someone who knows the password gets this far.
			throw new AuthenticationError(failure === 'temporary_password_expired' ? TEMP_PASSWORD_EXPIRED : GENERIC_LOGIN_ERROR);
		}
		user.lastLoginAt = new Date();
		await user.save();
		audit.record({ orgId: organization._id, actorId: user._id, action: 'auth.login', targetType: 'user', targetId: user._id, ip });
		return { token: generateToken(user), user: sanitizeUser(user), organization: toOrganizationSummary(organization) };
	}

	async function changePassword({ user, currentPassword, newPassword, ip }) {
		const account = await User.findOne({ _id: user._id, orgId: user.orgId }).select('+passwordHash');
		// 400, not 401: a wrong current password must not log the user out on the client.
		if (!account || !(await comparePassword(currentPassword, account.passwordHash))) {
			throw new ValidationError('Current password is incorrect');
		}
		if (isExpiredTemporary(account)) throw new ValidationError(TEMP_PASSWORD_EXPIRED);
		if (currentPassword === newPassword) throw new ValidationError('New password must be different from the current password');
		account.passwordHash = await hashPassword(newPassword);
		account.mustChangePassword = false;
		account.tempPasswordExpiresAt = null;
		account.passwordChangedAt = new Date();
		account.tokenVersion += 1;
		await account.save();
		revokeUserSessions(account._id, 'password_changed');
		audit.record({ orgId: account.orgId, actorId: account._id, action: 'auth.password_changed', targetType: 'user', targetId: account._id, ip });
		return { token: generateToken(account), user: sanitizeUser(account) };
	}

	// shortcut: bumping tokenVersion ends every session of this user, not just this one; add per-session ids if needed
	async function logoutUser({ user, ip }) {
		await User.updateOne({ _id: user._id, orgId: user.orgId }, { $inc: { tokenVersion: 1 } });
		revokeUserSessions(user._id, 'logged_out');
		audit.record({ orgId: user.orgId, actorId: user._id, action: 'auth.logout', targetType: 'user', targetId: user._id, ip });
	}

	async function searchUsers({ orgId, query, currentUserId, groupId, orgRole, limit = 10 }) {
		if (!query || typeof query !== 'string' || query.trim().length < 2) return [];

		const safeQuery = escapeRegex(query.trim());
		const excludeUserIds = [currentUserId];
		if (groupId) {
			await requireOrgGroup(orgId, groupId);
			if (!isOrgAdmin(orgRole) && !await GroupMember.exists({ orgId, group: groupId, user: currentUserId, banned: false })) {
				throw new AuthorizationError('You must be an active member of this group to search its members');
			}
			const existingMembers = await GroupMember.find({ orgId, group: groupId }).select('user').lean();
			existingMembers.forEach((member) => member.user && excludeUserIds.push(member.user));
		}

		return User.find({
			orgId,
			accountStatus: 'active',
			_id: { $nin: excludeUserIds },
			$or: [
				{ name: { $regex: safeQuery, $options: 'i' } },
				{ loginId: { $regex: safeQuery, $options: 'i' } },
			],
		})
			.select('_id name username loginId avatar')
			.limit(limit)
			.lean();
	}

	return { changePassword, loginUser, logoutUser, searchUsers, signupCompany };
}

const authService = createAuthService();

export const { changePassword, loginUser, logoutUser, searchUsers, signupCompany } = authService;
export {
	comparePassword,
	escapeRegex,
	generateToken,
	hashPassword,
	invalidateOrganizationCache,
	loadAuthContext,
	sanitizeUser,
	toOrganizationSummary,
	verifyToken,
};
