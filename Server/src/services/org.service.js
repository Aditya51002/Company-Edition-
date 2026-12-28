import crypto from 'node:crypto';
import mongoose from 'mongoose';
import AuditLog from '../models/AuditLog.js';
import Organization from '../models/Organization.js';
import User from '../models/User.js';
import { isOrgAdmin, ORG_ROLES, outranks } from '../constants/roles.js';
import { validateCreateUser } from '../validators/org.validator.js';
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from '../utils/AppError.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { TEMP_PASSWORD_TTL_MS, escapeRegex, hashPassword, invalidateOrganizationCache } from './auth.service.js';
import audit from './audit.service.js';
import { setAiEnabled } from './aiSwitch.service.js';
import { resumeCompany } from './searchData.service.js';
import { invalidateAccountStatus } from './accountStatus.service.js';
import groupService from './group.service.js';
import departmentService, { GENERAL_DEPARTMENT_NAME, slugifyDepartmentName } from './department.service.js';
import Department from '../models/Department.js';
import { requireOrgUser } from './orgScope.service.js';
import { announceAiSetting, revokeUserSessions } from '../socket/realtime.js';
import { isPublicError, toPublicError } from '../utils/publicError.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';

// 12 URL-safe characters from 9 random bytes. Returned to the admin once; only the hash is stored.
// Starts with a letter or digit so spreadsheets never read the credentials CSV cell as a formula.
export function generateTemporaryPassword() {
	let password;
	do password = crypto.randomBytes(9).toString('base64url');
	while (!/^[A-Za-z0-9]/.test(password));
	return password;
}

function sameId(a, b) {
	return String(a) === String(b);
}

// Rank rule: actors manage only users ranked strictly below them.
function assertOutranks(actor, target) {
	if (sameId(actor._id, target._id) || !outranks(actor.orgRole, target.orgRole)) {
		throw new AuthorizationError('You can only manage users with a lower role than yours');
	}
}

// Nobody assigns org_owner (only ownership transfer does), and only roles below your own.
function assertCanAssignRole(actor, orgRole) {
	if (orgRole === ORG_ROLES.OWNER || !outranks(actor.orgRole, orgRole)) {
		throw new AuthorizationError('You cannot assign this role');
	}
}

function duplicateAccountError(error) {
	if (error?.code !== 11000) return error;
	return new ConflictError(error.keyPattern?.email ? 'Email is already used in this company' : 'Login ID is already used in this company');
}

export function createOrgService({ logger = defaultLogger, groups = groupService, departments = departmentService } = {}) {
	assertLogger(logger);

	async function getOrganization(orgId) {
		const organization = await Organization.findById(orgId).lean();
		if (!organization) throw new NotFoundError('Organization');
		return organization;
	}

	async function updateOrganization({ orgId, actor, name, settings = {}, ip }) {
		const $set = {};
		if (name !== undefined) $set.name = name;
		if (settings.allowEmployeeGroupCreation !== undefined) $set['settings.allowEmployeeGroupCreation'] = settings.allowEmployeeGroupCreation;
		const { aiEnabled } = settings;
		if (aiEnabled !== undefined && await setAiEnabled(orgId, aiEnabled)) {
			audit.record({ orgId, actorId: actor._id, action: aiEnabled ? 'ai.turned_on' : 'ai.turned_off', targetType: 'organization', targetId: orgId, ip });
			// Not waited for: a company can have many messages. The sweep repeats it if it fails.
			if (aiEnabled) void resumeCompany(orgId).catch((error) => logger.error('Could not pick up waiting AI work', { error, orgId: String(orgId) }));
		}
		const organization = await Organization.findByIdAndUpdate(orgId, { $set }, { returnDocument: 'after', runValidators: true }).lean();
		invalidateOrganizationCache(orgId);
		if (aiEnabled !== undefined) announceAiSetting(orgId, organization.settings.aiEnabled !== false);
		if (Object.keys($set).length) audit.record({ orgId, actorId: actor._id, action: 'org.updated', targetType: 'organization', targetId: orgId, meta: { fields: Object.keys($set) }, ip });
		return organization;
	}

	async function listUsers({ orgId, q, role, status, departmentId, page = 1, limit = 20 }) {
		const filter = { orgId };
		if (role) filter.orgRole = role;
		if (status) filter.accountStatus = status;
		if (departmentId) filter.departmentIds = departmentId;
		if (q) {
			const pattern = { $regex: escapeRegex(q), $options: 'i' };
			filter.$or = [{ name: pattern }, { loginId: pattern }, { email: pattern }];
		}
		const [users, total] = await Promise.all([
			User.find(filter).sort({ name: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
			User.countDocuments(filter),
		]);
		const totalPages = Math.ceil(total / limit) || 1;
		return { users, page, limit, total, totalPages, hasNextPage: page < totalPages };
	}

	async function getUser({ orgId, userId }) {
		return requireOrgUser(orgId, userId, { activeOnly: false });
	}

	async function createUser({ orgId, actor, name, loginId, email, orgRole = ORG_ROLES.EMPLOYEE, departmentIds = [], tempPassword, ip, recordAudit = true }) {
		assertCanAssignRole(actor, orgRole);
		const userId = new mongoose.Types.ObjectId();
		// Every new employee also joins the company's "General" department (and so #General).
		const general = await Department.findOne({ orgId, slug: slugifyDepartmentName(GENERAL_DEPARTMENT_NAME), archived: false }).select('_id').lean();
		const wanted = general ? [...departmentIds, String(general._id)] : departmentIds;
		const departmentChange = await departments.applyUserDepartments({ orgId, userId, before: [], after: wanted });
		const temporaryPassword = tempPassword || generateTemporaryPassword();
		let user;
		try {
			user = await User.create({
				_id: userId,
				orgId,
				name,
				loginId,
				email,
				orgRole,
				departmentIds: departmentChange.departmentIds,
				passwordHash: await hashPassword(temporaryPassword),
				mustChangePassword: true,
				tempPasswordExpiresAt: new Date(Date.now() + TEMP_PASSWORD_TTL_MS),
				createdBy: actor._id,
			});
		} catch (error) {
			throw duplicateAccountError(error);
		}
		await departmentChange.sync();
		if (recordAudit) audit.record({ orgId, actorId: actor._id, action: 'user.created', targetType: 'user', targetId: user._id, meta: { loginId, orgRole }, ip });
		return { user, temporaryPassword };
	}

	async function updateUser({ orgId, actor, userId, changes, ip }) {
		const target = await requireOrgUser(orgId, userId, { activeOnly: false });
		assertOutranks(actor, target);

		const previousRole = target.orgRole;
		const roleChanged = changes.orgRole !== undefined && changes.orgRole !== previousRole;
		if (roleChanged) assertCanAssignRole(actor, changes.orgRole);

		const departmentChange = changes.departmentIds === undefined
			? null
			: await departments.applyUserDepartments({ orgId, userId: target._id, before: target.departmentIds, after: changes.departmentIds });
		const fields = ['name', 'email', 'loginId', 'orgRole', 'departmentIds'].filter((field) => changes[field] !== undefined);
		for (const field of fields) target[field] = field === 'departmentIds' ? departmentChange.departmentIds : changes[field];
		if (changes.email === null) target.email = undefined;
		if (roleChanged) target.tokenVersion += 1; // the new role takes effect on the next sign-in

		try {
			await target.save();
		} catch (error) {
			throw duplicateAccountError(error);
		}
		await departmentChange?.sync();
		if (roleChanged) {
			revokeUserSessions(target._id, 'role_changed');
			audit.record({ orgId, actorId: actor._id, action: 'user.role_changed', targetType: 'user', targetId: target._id, meta: { from: previousRole, to: target.orgRole }, ip });
		}
		audit.record({ orgId, actorId: actor._id, action: 'user.updated', targetType: 'user', targetId: target._id, meta: { fields }, ip });
		return target;
	}

	async function resetPassword({ orgId, actor, userId, ip }) {
		const target = await requireOrgUser(orgId, userId, { activeOnly: false });
		assertOutranks(actor, target);
		const temporaryPassword = generateTemporaryPassword();
		target.passwordHash = await hashPassword(temporaryPassword);
		target.mustChangePassword = true;
		target.tempPasswordExpiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_MS);
		target.tokenVersion += 1;
		await target.save();
		revokeUserSessions(target._id, 'password_reset');
		audit.record({ orgId, actorId: actor._id, action: 'user.password_reset', targetType: 'user', targetId: target._id, ip });
		return { user: target, temporaryPassword };
	}

	async function deactivateUser({ orgId, actor, userId, ip }) {
		const target = await requireOrgUser(orgId, userId, { activeOnly: false });
		if (sameId(actor._id, target._id)) throw new AuthorizationError('You cannot deactivate yourself');
		if (target.orgRole === ORG_ROLES.OWNER) throw new AuthorizationError('The company owner cannot be deactivated');
		assertOutranks(actor, target);
		if (target.accountStatus === 'deactivated') return target;

		target.accountStatus = 'deactivated';
		target.tokenVersion += 1;
		await target.save();
		invalidateAccountStatus(target._id);
		revokeUserSessions(target._id, 'deactivated');
		const transferredGroups = await groups.reassignOwnedGroups({ orgId, ownerId: target._id, fallbackOwnerId: actor._id });
		audit.record({ orgId, actorId: actor._id, action: 'user.deactivated', targetType: 'user', targetId: target._id, meta: { transferredGroups }, ip });
		return target;
	}

	async function reactivateUser({ orgId, actor, userId, ip }) {
		const target = await requireOrgUser(orgId, userId, { activeOnly: false });
		assertOutranks(actor, target);
		target.accountStatus = 'active';
		await target.save();
		invalidateAccountStatus(target._id);
		audit.record({ orgId, actorId: actor._id, action: 'user.reactivated', targetType: 'user', targetId: target._id, ip });
		return target;
	}

	async function transferOwnership({ orgId, actor, userId, ip }) {
		if (sameId(actor._id, userId)) throw new ValidationError('You already own this company');
		const target = await requireOrgUser(orgId, userId);
		const owner = await requireOrgUser(orgId, actor._id);
		if (owner.orgRole !== ORG_ROLES.OWNER) throw new AuthorizationError('Only the company owner can transfer ownership');

		// Nobody can reset the owner's password, so an owner must not be on one that expires.
		if (target.mustChangePassword) throw new ValidationError('This person must sign in and choose their own password first');
		target.orgRole = ORG_ROLES.OWNER;
		owner.orgRole = ORG_ROLES.ADMIN;
		target.tokenVersion += 1;
		owner.tokenVersion += 1;
		// shortcut: three sequential writes without a transaction; wrap in a session if partial transfers become a concern
		await target.save();
		await owner.save();
		await Organization.updateOne({ _id: orgId }, { $set: { ownerId: target._id } });
		invalidateOrganizationCache(orgId);
		revokeUserSessions(target._id, 'role_changed');
		revokeUserSessions(owner._id, 'role_changed');
		audit.record({ orgId, actorId: actor._id, action: 'org.ownership_transferred', targetType: 'user', targetId: target._id, meta: { from: String(owner._id) }, ip });
		return { owner: target, previousOwner: owner };
	}

	// rows: [{ name, loginId, email?, orgRole?, departments?: string[] }], at most 500 (validated by the route).
	// Each row is created or rejected on its own; one counts-only audit entry for the whole import.
	async function bulkCreateUsers({ orgId, actor, rows, ip }) {
		const results = rows.map((_, index) => ({ row: index + 1, status: 'error', message: '', loginId: null }));
		const valid = [];
		const seenLoginIds = new Set();
		const seenEmails = new Set();

		rows.forEach((raw, index) => {
			const result = results[index];
			try {
				const input = validateCreateUser({ name: raw?.name, loginId: raw?.loginId, email: raw?.email, orgRole: raw?.orgRole || undefined });
				result.loginId = input.loginId;
				assertCanAssignRole(actor, input.orgRole);
				if (seenLoginIds.has(input.loginId)) throw new ValidationError('Duplicate login ID in this file');
				if (input.email && seenEmails.has(input.email)) throw new ValidationError('Duplicate email in this file');
				seenLoginIds.add(input.loginId);
				if (input.email) seenEmails.add(input.email);
				const departments = (Array.isArray(raw?.departments) ? raw.departments : [])
					.map((name) => String(name).trim())
					.filter(Boolean);
				valid.push({ index, input, departments });
			} catch (error) {
				result.loginId ||= typeof raw?.loginId === 'string' ? raw.loginId : null;
				result.message = error.message;
			}
		});

		// Clashes with existing accounts in this company.
		const existing = await User.find({
			orgId,
			$or: [{ loginId: { $in: [...seenLoginIds] } }, { email: { $in: [...seenEmails] } }],
		}).select('loginId email').lean();
		const takenLoginIds = new Set(existing.map((u) => u.loginId));
		const takenEmails = new Set(existing.map((u) => u.email).filter(Boolean));

		// Departments by name (case-insensitive); missing ones are created for company admins only.
		const departmentsBySlug = new Map((await Department.find({ orgId, archived: false }).lean()).map((d) => [d.slug, d]));
		async function resolveDepartment(name) {
			const slug = slugifyDepartmentName(name);
			if (departmentsBySlug.has(slug)) return departmentsBySlug.get(slug);
			if (!isOrgAdmin(actor.orgRole)) throw new ValidationError(`Unknown department "${name}"`);
			const created = await departments.createDepartment({ orgId, actor, name: name.slice(0, 80), ip });
			departmentsBySlug.set(slug, created);
			return created;
		}

		let createdCount = 0;
		for (const { index, input, departments: names } of valid) {
			const result = results[index];
			try {
				if (takenLoginIds.has(input.loginId)) throw new ConflictError('Login ID is already used in this company');
				if (input.email && takenEmails.has(input.email)) throw new ConflictError('Email is already used in this company');
				const departmentIds = [];
				for (const name of names) departmentIds.push(String((await resolveDepartment(name))._id));
				const { temporaryPassword } = await createUser({ orgId, actor, ...input, departmentIds, ip, recordAudit: false });
				Object.assign(result, { status: 'created', message: 'Created', temporaryPassword });
				createdCount += 1;
			} catch (error) {
				result.message = isPublicError(error) ? error.message : toPublicError(error, { what: 'This row could not be created' }).message;
			}
		}

		audit.record({ orgId, actorId: actor._id, action: 'user.bulk_created', targetType: 'user', meta: { rows: rows.length, created: createdCount, failed: rows.length - createdCount }, ip });
		return results;
	}

	async function listAuditLog({ orgId, page = 1, limit = 50 }) {
		const [entries, total] = await Promise.all([
			AuditLog.find({ orgId })
				.sort({ createdAt: -1, _id: -1 })
				.skip((page - 1) * limit)
				.limit(limit)
				.populate(fromParent('actorId', 'name loginId'))
				.lean(),
			AuditLog.countDocuments({ orgId }),
		]);
		const totalPages = Math.ceil(total / limit) || 1;
		return { entries, page, limit, total, totalPages, hasNextPage: page < totalPages };
	}

	return {
		bulkCreateUsers,
		createUser,
		deactivateUser,
		getOrganization,
		getUser,
		listAuditLog,
		listUsers,
		reactivateUser,
		resetPassword,
		transferOwnership,
		updateOrganization,
		updateUser,
	};
}

const orgService = createOrgService();
export default orgService;
