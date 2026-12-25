// One-off, idempotent migration of a pre-company Collix database into a single default company.
//   node scripts/migrate-to-orgs.js [--dry-run] [--mapping-out=./org-backfill-map.json]
// Then run ai-service/scripts/backfill_org_id.py with the mapping file it writes.
// Uses raw collections on purpose: legacy documents do not satisfy the new schemas or the orgId guard.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
// Registered so syncIndexes() builds every company-scoped index.
import '../src/models/AuditLog.js';
import '../src/models/Department.js';
import { buildDepartmentDocs, GENERAL_DEPARTMENT_NAME, slugifyDepartmentName } from '../src/services/department.service.js';
import '../src/models/Document.js';
import '../src/models/Group.js';
import '../src/models/GroupMember.js';
import '../src/models/Message.js';
import '../src/models/Notification.js';
import '../src/models/Organization.js';
import '../src/models/PromptTemplate.js';
import '../src/models/User.js';

const TENANT_COLLECTIONS = ['groups', 'groupmembers', 'messages', 'documents', 'notifications', 'prompttemplates'];
const LEGACY_INDEXES = { users: ['email_1', 'username_1'], prompttemplates: ['fingerprint_1'] };
const missingOrg = { orgId: { $exists: false } };

function toLoginId(username, taken) {
	let base = String(username || 'user').toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 36);
	if (base.length < 3) base = base.padEnd(3, '0');
	let candidate = base;
	for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`;
	taken.add(candidate);
	return candidate;
}

export async function migrate({ db = mongoose.connection.db, dryRun = false, env = process.env, log = console.log } = {}) {
	const summary = { dryRun, organization: null, created: false, users: 0, loginIdsChanged: [], collections: {}, indexesDropped: [] };
	const orgs = db.collection('organizations');
	const users = db.collection('users');
	const slug = (env.LEGACY_ORG_SLUG || 'default').toLowerCase();
	const name = env.LEGACY_ORG_NAME || 'Default Company';

	// 1-2. Default company and its owner.
	let organization = await orgs.findOne({ slug });
	const ownerQuery = env.LEGACY_OWNER_EMAIL ? { email: env.LEGACY_OWNER_EMAIL.toLowerCase() } : {};
	const owner = organization?.ownerId
		? await users.findOne({ _id: organization.ownerId })
		: await users.find(ownerQuery).sort({ createdAt: 1, _id: 1 }).limit(1).next();
	if (env.LEGACY_OWNER_EMAIL && !owner) throw new Error(`No user with LEGACY_OWNER_EMAIL=${env.LEGACY_OWNER_EMAIL}`);

	if (!organization) {
		organization = { _id: new mongoose.Types.ObjectId(), name, slug, status: 'active', ownerId: owner?._id || null, settings: { allowEmployeeGroupCreation: true }, createdAt: new Date(), updatedAt: new Date() };
		summary.created = true;
		if (!dryRun) await orgs.insertOne(organization);
	}
	const orgId = organization._id;
	summary.organization = { id: orgId.toString(), slug, owner: owner?._id?.toString() || null };

	// 3. Users: company fields, loginId from username, status -> presence.
	const taken = new Set((await users.find({ orgId }).project({ loginId: 1 }).toArray()).map((u) => u.loginId));
	const legacyUsers = await users.find(missingOrg).sort({ createdAt: 1, _id: 1 }).toArray();
	for (const user of legacyUsers) {
		const loginId = toLoginId(user.username, taken);
		if (loginId !== String(user.username).toLowerCase()) summary.loginIdsChanged.push({ username: user.username, loginId });
		const update = {
			$set: {
				orgId,
				loginId,
				orgRole: owner && user._id.equals(owner._id) ? 'org_owner' : 'employee',
				departmentIds: [],
				accountStatus: 'active',
				tokenVersion: 0,
				mustChangePassword: false,
			},
		};
		if (user.status !== undefined) update.$rename = { status: 'presence' };
		if (!dryRun) await users.updateOne({ _id: user._id }, update);
	}
	summary.users = legacyUsers.length;

	// 3b. "General" department with a company-wide #General group; every migrated user joins both.
	const departments = db.collection('departments');
	let general = await departments.findOne({ orgId, slug: slugifyDepartmentName(GENERAL_DEPARTMENT_NAME) });
	if (!general && owner) {
		const docs = buildDepartmentDocs({ orgId, ownerId: owner._id, name: GENERAL_DEPARTMENT_NAME, groupVisibility: 'org' });
		const now = new Date();
		general = docs.department;
		summary.generalDepartmentCreated = true;
		if (!dryRun) {
			await departments.insertOne({ ...docs.department, archived: false, createdAt: now, updatedAt: now });
			await db.collection('groups').insertOne({ ...docs.group, archived: false, image: null, aiConfiguration: {}, promptTemplate: null, createdAt: now, updatedAt: now });
			await db.collection('groupmembers').insertOne({ ...docs.membership, joinedAt: now, muted: false, banned: false, nickname: null, lastReadMessage: null, createdAt: now, updatedAt: now });
		}
	}
	if (general && legacyUsers.length && !dryRun) {
		const userIds = legacyUsers.map((u) => u._id);
		await users.updateMany({ _id: { $in: userIds } }, { $addToSet: { departmentIds: general._id } });
		await db.collection('groupmembers').bulkWrite(userIds.map((user) => ({
			updateOne: {
				filter: { group: general.defaultGroupId, user },
				update: { $setOnInsert: { orgId, group: general.defaultGroupId, user, role: 'member', joinedAt: new Date(), muted: false, banned: false } },
				upsert: true,
			},
		})));
	}

	// 4. Tenant collections; public groups become company-wide.
	for (const name of TENANT_COLLECTIONS) {
		const collection = db.collection(name);
		summary.collections[name] = await collection.countDocuments(missingOrg);
		if (!dryRun) await collection.updateMany(missingOrg, { $set: { orgId } });
	}
	summary.collections.publicGroupsToOrg = await db.collection('groups').countDocuments({ visibility: 'public' });
	if (!dryRun) await db.collection('groups').updateMany({ visibility: 'public' }, { $set: { visibility: 'org' } });

	// 5. Drop the old global unique indexes, then build the new ones from the schemas.
	for (const [collectionName, indexNames] of Object.entries(LEGACY_INDEXES)) {
		const existing = await db.collection(collectionName).indexes().catch(() => []);
		for (const indexName of indexNames) {
			if (!existing.some((index) => index.name === indexName)) continue;
			summary.indexesDropped.push(`${collectionName}.${indexName}`);
			if (!dryRun) await db.collection(collectionName).dropIndex(indexName);
		}
	}
	if (!dryRun) await mongoose.connection.syncIndexes();

	// 6. groupId -> orgId mapping for the Qdrant backfill.
	const groupIds = await db.collection('documents').distinct('group');
	summary.mapping = Object.fromEntries(groupIds.map((groupId) => [groupId.toString(), orgId.toString()]));

	log(JSON.stringify(summary, null, 2));
	return summary;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const dryRun = process.argv.includes('--dry-run');
	const mappingOut = (process.argv.find((arg) => arg.startsWith('--mapping-out=')) || '--mapping-out=./org-backfill-map.json').split('=')[1];
	if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not defined');
	// New unique indexes cannot build on legacy data; syncIndexes() builds them after the data is migrated.
	mongoose.set('autoIndex', false);
	await mongoose.connect(process.env.MONGODB_URI);
	try {
		const summary = await migrate({ dryRun });
		if (!dryRun) {
			fs.writeFileSync(mappingOut, JSON.stringify(summary.mapping, null, 2));
			console.log(`Wrote Qdrant mapping for ${Object.keys(summary.mapping).length} group(s) to ${mappingOut}`);
		}
		console.log(dryRun ? 'Dry run: nothing was written.' : 'Migration complete. Every user must log in again.');
	} finally {
		await mongoose.disconnect();
	}
}
