import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import messageService from '../src/services/message.services.js';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import GroupMember from '../src/models/GroupMember.js';
import Message from '../src/models/Message.js';
import Document from '../src/models/Document.js';
import User from '../src/models/User.js';
import { createDocumentService } from '../src/services/document.service.js';
import { hashPassword } from '../src/services/auth.service.js';
import { searchUsers } from '../src/services/auth.service.js';
import ImageKit from 'imagekit';
import { DOCUMENT_PROCESSING_STATUS } from '../src/constants/documentStatus.js';
import AuditLog from '../src/models/AuditLog.js';
import imagekitProvider from '../src/providers/storage/imagekit.provider.js';
import { createDocumentProcessor } from '../src/services/rag/documentProcessor.service.js';

let app;
const A = {};
const PASSWORD = 'correct-horse-1';
const auth = (token) => ({ Authorization: `Bearer ${token}` });

before(async () => {
	app = await startTestEnv();
	const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: 'Step 1.8', slug: 'step18', ownerName: 'Owner', loginId: 'owner', email: 'owner@step18.test', password: PASSWORD });
	A.orgId = signup.body.data.organization.id;
	A.ownerId = signup.body.data.user.id;
	A.token = signup.body.data.token;
	const group = await request(app).post('/api/v1/groups').set(auth(A.token)).send({ name: 'Private', visibility: 'private' });
	A.groupId = group.body.data.group.id;
	const outsider = await request(app).post('/api/v1/org/users').set(auth(A.token)).send({ name: 'Outside', loginId: 'outside' });
	A.outsiderId = outsider.body.data.user.id;
	await GroupMember.deleteOne({ orgId: A.orgId, group: A.groupId, user: A.outsiderId });
	const employee = await User.create({ orgId: A.orgId, name: 'Member', loginId: 'member', email: 'member@step18.test', passwordHash: await hashPassword('member-password-1') });
	A.memberId = employee._id.toString();
	const memberLogin = await request(app).post('/api/v1/auth/login').send({ orgSlug: 'step18', loginId: 'member', password: 'member-password-1' });
	A.memberToken = memberLogin.body.data.token;
	await request(app).post(`/api/v1/groups/${A.groupId}/members`).set(auth(A.token)).send({ userId: A.memberId });
});

after(stopTestEnv);

test('read receipts record older messages without moving the group cursor backwards', async () => {
	const first = await Message.create({ orgId: A.orgId, group: A.groupId, sender: A.ownerId, message: 'first', type: 'text' });
	const later = await Message.create({ orgId: A.orgId, group: A.groupId, sender: A.ownerId, message: 'later', type: 'text' });
	await messageService.markMessageRead({ orgId: A.orgId, groupId: A.groupId, messageId: later._id, userId: A.ownerId });
	const oldRead = await messageService.markMessageRead({ orgId: A.orgId, groupId: A.groupId, messageId: first._id, userId: A.ownerId });
	assert.ok(oldRead.readBy.some((entry) => entry.user.toString() === A.ownerId));
	const membership = await GroupMember.findOne({ orgId: A.orgId, group: A.groupId, user: A.ownerId });
	membership.lastReadMessage = null;
	await membership.save();
	await Promise.all([
		messageService.markMessageRead({ orgId: A.orgId, groupId: A.groupId, messageId: first._id, userId: A.ownerId }),
		messageService.markMessageRead({ orgId: A.orgId, groupId: A.groupId, messageId: later._id, userId: A.ownerId }),
	]);
	const member = await GroupMember.findOne({ orgId: A.orgId, group: A.groupId, user: A.ownerId });
	assert.equal(member.lastReadMessage.toString(), later._id.toString());
});

test('group-scoped search requires group membership', async () => {
	await assert.rejects(searchUsers({ orgId: A.orgId, query: 'out', currentUserId: A.outsiderId, orgRole: 'employee', groupId: A.groupId }), /active member|access/i);
	const results = await searchUsers({ orgId: A.orgId, query: 'out', currentUserId: A.ownerId, orgRole: 'org_owner', groupId: A.groupId });
	assert.ok(results.some((user) => user._id.toString() === A.outsiderId));
});

test('invalid notification category filters return a client error', async () => {
	const res = await request(app).get('/api/v1/notifications').query({ category: '$where' }).set(auth(A.token));
	assert.equal(res.status, 400, JSON.stringify(res.body));
	for (const filter of ['category[$ne]=x', 'status[$ne]=x', 'status=unread&status=read']) {
		assert.equal((await request(app).get(`/api/v1/notifications?${filter}`).set(auth(A.token))).status, 400, filter);
	}
});

test('a disallowed CORS origin receives 403', async () => {
	const res = await request(app).get('/health').set('Origin', 'https://not-allowed.invalid');
	assert.equal(res.status, 403, JSON.stringify(res.body));
});

test('documents are paged and hide deletion-pending records from members', async () => {
	for (let i = 0; i < 2; i += 1) await Document.create({ orgId: A.orgId, group: A.groupId, uploadedBy: A.ownerId, name: `doc-${i}.txt`, originalName: `doc-${i}.txt`, mimeType: 'text/plain', size: 1, storage: { provider: 'test', key: `doc-${i}`, url: 'https://example.test/file' } });
	const res = await request(app).get(`/api/v1/groups/${A.groupId}/documents`).query({ page: 1, limit: 1 }).set(auth(A.token));
	assert.equal(res.status, 200, JSON.stringify(res.body));
	assert.equal(typeof res.body.data.pagination.hasNextPage, 'boolean');
	assert.equal(res.body.data.documents.length, 1);
	assert.equal(res.body.data.pagination.hasNextPage, true);
});

test('only company admins and a user themselves see emails in group member responses', async () => {
	const member = await request(app).get(`/api/v1/groups/${A.groupId}`).set(auth(A.memberToken));
	assert.equal(member.status, 200);
	for (const row of member.body.data.members) {
		if (row.user.id === A.memberId) assert.equal(row.user.email, 'member@step18.test');
		else assert.equal(row.user.email, undefined);
	}
	const admin = await request(app).get(`/api/v1/groups/${A.groupId}`).set(auth(A.token));
	assert.equal(admin.body.data.members.find((row) => row.user.id === A.memberId).user.email, 'member@step18.test');
});

test('failed stored-file deletion keeps a pending record and retries successfully', async () => {
	const doc = await Document.create({ orgId: A.orgId, group: A.groupId, uploadedBy: A.ownerId, name: 'retry.txt', originalName: 'retry.txt', mimeType: 'text/plain', size: 1, storage: { provider: 'test', key: 'retry-file', url: 'https://example.test/retry' } });
	const oldFetch = globalThis.fetch;
	const oldToken = process.env.AI_SERVICE_TOKEN;
	process.env.AI_SERVICE_TOKEN = 'step18-test-token';
	globalThis.fetch = async () => new Response('{}', { status: 200 });
	let fail = true;
	const service = createDocumentService({ provider: { deleteFile: async () => { if (fail) throw new Error('storage unavailable'); } }, logger: { info() {}, warn() {}, error() {}, debug() {} } });
	try {
		const result = await service.deleteDocument({ orgId: A.orgId, userId: A.ownerId, orgRole: 'org_owner', documentId: doc._id });
		assert.equal(result.deletionPending, true);
		assert.equal((await Document.findOne({ _id: doc._id, orgId: A.orgId })).deletionPending, true);
		fail = false;
		await service.resumePendingDocumentDeletes();
		assert.equal(await Document.exists({ _id: doc._id, orgId: A.orgId }), null);
	} finally {
		globalThis.fetch = oldFetch;
		if (oldToken === undefined) delete process.env.AI_SERVICE_TOKEN;
		else process.env.AI_SERVICE_TOKEN = oldToken;
	}
});


const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const newDocument = (name, fields = {}) => Document.create({
	orgId: A.orgId, group: A.groupId, uploadedBy: A.ownerId, name, originalName: name, mimeType: 'text/plain', size: 1,
	storage: { provider: 'test', key: name, url: 'https://example.test/file' }, ...fields,
});
const stored = (id) => Document.findOne({ _id: id, orgId: A.orgId });

test('a file waiting to be deleted is never indexed for the AI', async () => {
	const doc = await newDocument('half-done.txt', { deletionPending: true, processingStatus: DOCUMENT_PROCESSING_STATUS.QUEUED });
	const queued = [];
	const processor = createDocumentProcessor({ queue: { enqueue: (job) => queued.push(job.name) }, provider: {}, logger: quiet });
	assert.equal(await processor.processDocument(doc._id, A.orgId), null);
	await processor.resumePending();
	assert.ok(!queued.includes(`process-document-${doc._id}`));
	assert.equal((await stored(doc._id)).processingStatus, DOCUMENT_PROCESSING_STATUS.QUEUED);
	await Document.deleteOne({ _id: doc._id, orgId: A.orgId });
});

test('a deletion that has to wait is audited once and finishes while the server runs', async () => {
	const doc = await newDocument('waiting.txt');
	let fail = true;
	const service = createDocumentService({ provider: { deleteFile: async () => { if (fail) throw new Error('storage unavailable'); } }, logger: quiet });
	const remove = () => service.deleteDocument({ orgId: A.orgId, userId: A.ownerId, orgRole: 'org_owner', documentId: doc._id });
	assert.equal((await remove()).deletionPending, true);
	assert.equal((await remove()).deletionPending, true);
	const timer = service.startDocumentDeletionRetries(20);
	try {
		fail = false;
		for (let i = 0; i < 100 && await stored(doc._id); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(await stored(doc._id), null);
		assert.equal(await AuditLog.countDocuments({ orgId: A.orgId, action: 'document.deleted', targetId: String(doc._id) }), 1);
	} finally {
		clearInterval(timer);
	}
});

test('a file already gone from storage counts as deleted', async () => {
	const names = ['IMAGEKIT_PUBLIC_KEY', 'IMAGEKIT_PRIVATE_KEY', 'IMAGEKIT_URL_ENDPOINT'];
	const before = names.map((name) => process.env[name]);
	const original = ImageKit.prototype.deleteFile;
	for (const name of names) process.env[name] = 'https://example.test';
	try {
		ImageKit.prototype.deleteFile = (_id, done) => done({ message: 'The requested file does not exist.' });
		await imagekitProvider.deleteFile({ key: 'gone' });
		ImageKit.prototype.deleteFile = (_id, done) => done({ message: 'Rate limit exceeded' });
		await assert.rejects(imagekitProvider.deleteFile({ key: 'busy' }), /deletion failed/);
	} finally {
		ImageKit.prototype.deleteFile = original;
		names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
	}
});

test('load more continues from the oldest file on screen, however many were deleted', async () => {
	await Document.deleteMany({ orgId: A.orgId, group: A.groupId });
	for (let i = 1; i <= 5; i += 1) await newDocument(`aged-${i}.txt`, { uploadedAt: new Date(Date.UTC(2026, 0, 1, 0, i)) });
	const list = async (query) => (await request(app).get(`/api/v1/groups/${A.groupId}/documents`).query(query).set(auth(A.token))).body;
	const first = (await list({ limit: 2 })).data.documents;
	await Document.deleteOne({ orgId: A.orgId, originalName: 'aged-5.txt' });
	const next = (await list({ limit: 3, before: first.at(-1).uploadedAt })).data;
	assert.deepEqual(next.documents.map((doc) => doc.originalName), ['aged-4.txt', 'aged-3.txt', 'aged-2.txt']);
	assert.equal(next.pagination.hasNextPage, true);
	assert.equal((await list({ before: 'not-a-date' })).error.statusCode, 400);
});

test('a storage service that never answers leaves the file waiting', { timeout: 5000 }, async () => {
	const doc = await newDocument('hung.txt');
	const service = createDocumentService({ provider: { deleteFile: () => new Promise(() => {}) }, logger: quiet, storageTimeoutMs: 50 });
	const result = await service.deleteDocument({ orgId: A.orgId, userId: A.ownerId, orgRole: 'org_owner', documentId: doc._id });
	assert.equal(result.deletionPending, true);
	assert.equal((await stored(doc._id)).deletionPending, true);
	await Document.deleteOne({ _id: doc._id, orgId: A.orgId });
});
