import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import AuditLog from '../src/models/AuditLog.js';
import Document from '../src/models/Document.js';
import User from '../src/models/User.js';
import { migratePrivateFiles } from '../scripts/migrate-private-files.js';

// ImageKit signs URLs locally; no network call is made.
process.env.IMAGEKIT_PUBLIC_KEY = 'public_test';
process.env.IMAGEKIT_PRIVATE_KEY = 'private_test';
process.env.IMAGEKIT_URL_ENDPOINT = 'https://ik.imagekit.io/collix-test';

const auth = (token) => ({ Authorization: `Bearer ${token}` });
let app;
const A = {};
const B = {};

async function company(target, slug) {
	const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Owner', loginId: 'owner', password: 'owner-password-1' });
	target.orgId = signup.body.data.organization.id;
	target.ownerId = signup.body.data.user.id;
	target.ownerToken = signup.body.data.token;
	const group = await request(app).post('/api/v1/groups').set(auth(target.ownerToken)).send({ name: 'Files', visibility: 'private' });
	target.groupId = group.body.data.group.id;
	const doc = await Document.create({
		orgId: target.orgId,
		group: target.groupId,
		uploadedBy: target.ownerId,
		name: 'plan.pdf',
		originalName: 'plan.pdf',
		mimeType: 'application/pdf',
		size: 3,
		storage: { provider: 'imagekit', key: 'file-1', fileId: 'file-1', filePath: `/collix/${target.orgId}/${target.groupId}/plan.pdf`, url: 'https://ik.imagekit.io/collix-test/private.pdf' },
		processingStatus: 'failed',
	});
	target.documentId = doc._id.toString();
}

before(async () => {
	app = await startTestEnv();
	await company(A, 'files-a');
	await company(B, 'files-b');
	const res = await request(app).post('/api/v1/org/users').set(auth(A.ownerToken)).send({ name: 'Outsider', loginId: 'outsider' });
	const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: 'files-a', loginId: 'outsider', password: res.body.data.temporaryPassword });
	const changed = await request(app).post('/api/v1/auth/change-password').set(auth(login.body.data.token)).send({ currentPassword: res.body.data.temporaryPassword, newPassword: 'outsider-pass-1' });
	A.outsiderToken = changed.body.data.token;
});

after(stopTestEnv);

describe('private files', () => {
	const downloadPath = (target) => `/api/v1/groups/${target.groupId}/documents/${target.documentId}/download`;

	test('a member gets a signed URL valid for about 300 s', async () => {
		const res = await request(app).get(downloadPath(A)).set(auth(A.ownerToken));
		assert.equal(res.status, 200, JSON.stringify(res.body));
		const url = new URL(res.body.data.url);
		assert.equal(url.hostname, 'ik.imagekit.io');
		assert.ok(url.pathname.endsWith(`/collix/${A.orgId}/${A.groupId}/plan.pdf`));
		assert.ok(url.searchParams.get('ik-s'));
		const ttl = Number(url.searchParams.get('ik-t')) - Date.now() / 1000;
		assert.ok(ttl > 250 && ttl <= 301, `ttl ${ttl}`);
	});

	test('a non-member of the same company and a member of another company get 404', async () => {
		assert.equal((await request(app).get(downloadPath(A)).set(auth(A.outsiderToken))).status, 404);
		assert.equal((await request(app).get(downloadPath(A)).set(auth(B.ownerToken))).status, 404);
		// B's document through A's group id (and vice versa) is not found either.
		const crossed = `/api/v1/groups/${A.groupId}/documents/${B.documentId}/download`;
		assert.equal((await request(app).get(crossed).set(auth(A.ownerToken))).status, 404);
	});

	test('document DTOs no longer expose storage', async () => {
		const res = await request(app).get(`/api/v1/groups/${A.groupId}/documents`).set(auth(A.ownerToken));
		assert.equal(res.status, 200);
		assert.equal(res.body.data.documents[0].storage, undefined);
		assert.equal(JSON.stringify(res.body).includes('file-1'), false);
	});

	test('ingestion receives a URL signed for about 600 s', async () => {
		aiCalls.length = 0;
		assert.equal((await request(app).post(`/api/v1/documents/${A.documentId}/reprocess`).set(auth(A.ownerToken))).status, 200);
		let ingest;
		for (let i = 0; i < 100 && !ingest; i += 1) {
			ingest = aiCalls.find((call) => call.path === '/ingest' && call.body.documentId === A.documentId);
			if (!ingest) await new Promise((resolve) => setTimeout(resolve, 20));
		}
		assert.ok(ingest, 'ingest was called');
		const url = new URL(ingest.body.storageUrl);
		const ttl = Number(url.searchParams.get('ik-t')) - Date.now() / 1000;
		assert.ok(ttl > 550 && ttl <= 601, `ttl ${ttl}`);
		assert.equal(ingest.body.orgId, A.orgId);
	});
});

describe('migrate-private-files', () => {
	test('re-uploads legacy public files privately, deletes the public copy, and resumes', async () => {
		const db = mongoose.connection.db;
		const legacy = await db.collection('documents').insertOne({
			orgId: new mongoose.Types.ObjectId(A.orgId),
			group: new mongoose.Types.ObjectId(A.groupId),
			name: 'old.pdf',
			originalName: 'old.pdf',
			mimeType: 'application/pdf',
			storage: { provider: 'imagekit', key: 'public-1', url: 'https://ik.imagekit.io/collix-test/old.pdf' },
		});
		const resumed = await db.collection('documents').insertOne({
			orgId: new mongoose.Types.ObjectId(A.orgId),
			group: new mongoose.Types.ObjectId(A.groupId),
			name: 'half.pdf',
			storage: { provider: 'imagekit', key: 'private-9', filePath: '/collix/x/half.pdf', url: 'u', legacyFileId: 'public-9' },
		});
		const deleted = [];
		const uploads = [];
		const provider = {
			uploadFile: async (file, { folder }) => {
				uploads.push({ folder, size: file.size });
				return { provider: 'imagekit', key: 'private-1', fileId: 'private-1', filePath: `${folder}old.pdf`, url: 'https://ik.imagekit.io/private/old.pdf' };
			},
			deleteFile: async ({ key }) => { deleted.push(key); },
		};
		const fetchFile = async () => new Response('PDF', { status: 200 });

		const summary = await migratePrivateFiles({ provider, fetchFile, log: () => {} });
		assert.equal(summary.migrated, 1);
		assert.equal(summary.cleanedUp, 1);
		assert.deepEqual(uploads, [{ folder: `/collix/${A.orgId}/${A.groupId}/`, size: 3 }]);
		assert.deepEqual(deleted.sort(), ['public-1', 'public-9']);
		const migrated = await db.collection('documents').findOne({ _id: legacy.insertedId });
		assert.equal(migrated.storage.filePath, `/collix/${A.orgId}/${A.groupId}/old.pdf`);
		assert.equal(migrated.storage.legacyFileId, undefined);
		assert.equal((await db.collection('documents').findOne({ _id: resumed.insertedId })).storage.legacyFileId, undefined);

		const again = await migratePrivateFiles({ provider, fetchFile, log: () => {} });
		assert.equal(again.migrated, 0);
		assert.equal(again.cleanedUp, 0);
	});
});

describe('bulk employee import', () => {
	test('mixed valid and invalid rows give per-row results; duplicates in the file are rejected', async () => {
		await request(app).post('/api/v1/org/departments').set(auth(A.ownerToken)).send({ name: 'Engineering' });
		const users = [
			{ name: 'Ann', loginId: 'ann', email: 'ann@a.test', orgRole: 'employee', departments: ['engineering', 'Ops'] },
			{ name: 'Bad', loginId: 'NO SPACES ALLOWED' },
			{ name: 'Ann again', loginId: 'ann' },
			{ name: 'Same mail', loginId: 'same-mail', email: 'ann@a.test' },
			{ name: 'Clash', loginId: 'outsider' },
			{ name: 'Boss', loginId: 'boss', orgRole: 'org_owner' },
			{ name: 'Manager', loginId: 'manager', orgRole: 'dept_manager', departments: 'Ops' },
			{ name: '', loginId: 'nameless' },
		];
		const res = await request(app).post('/api/v1/org/users/bulk').set(auth(A.ownerToken)).send({ users });
		assert.equal(res.status, 200, JSON.stringify(res.body));
		const results = res.body.data.results;
		assert.deepEqual(results.map((r) => r.status), ['created', 'error', 'error', 'error', 'error', 'error', 'created', 'error']);
		assert.deepEqual(results.map((r) => r.row), [1, 2, 3, 4, 5, 6, 7, 8]);
		assert.match(results[2].message, /Duplicate login ID/);
		assert.match(results[3].message, /Duplicate email/);
		assert.match(results[4].message, /already used/);
		assert.match(results[5].message, /cannot assign/);
		assert.equal(results[0].temporaryPassword.length, 12);
		assert.equal(results[1].temporaryPassword, undefined);

		const ann = await User.findOne({ orgId: A.orgId, loginId: 'ann' });
		assert.equal(ann.mustChangePassword, true);
		assert.equal(ann.departmentIds.length, 3); // Engineering, Ops (created), General
		const departments = await request(app).get('/api/v1/org/departments').set(auth(A.ownerToken));
		assert.ok(departments.body.data.departments.some((d) => d.name === 'Ops'));

		const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: 'files-a', loginId: 'ann', password: results[0].temporaryPassword });
		assert.equal(login.status, 200);

		const bulkAudit = await AuditLog.find({ orgId: A.orgId, action: 'user.bulk_created' }).lean();
		assert.equal(bulkAudit.length, 1);
		assert.deepEqual(bulkAudit[0].meta, { rows: 8, created: 2, failed: 6 });
		assert.equal(await AuditLog.countDocuments({ orgId: A.orgId, action: 'user.created', targetId: ann._id.toString() }), 0);
		const auditDump = JSON.stringify(await AuditLog.find({ orgId: A.orgId }).lean());
		assert.equal(auditDump.includes(results[0].temporaryPassword), false);
	});

	test('more than 500 rows is rejected', async () => {
		const users = Array.from({ length: 501 }, (_, i) => ({ name: `U${i}`, loginId: `u${i}` }));
		assert.equal((await request(app).post('/api/v1/org/users/bulk').set(auth(A.ownerToken)).send({ users })).status, 400);
	});
});
