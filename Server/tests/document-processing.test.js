import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';

import AI_CONFIG from '../src/config/ai.config.js';
import Document from '../src/models/Document.js';
import Notification from '../src/models/Notification.js';
import eventBus from '../src/services/eventBus.service.js';
import { createDocumentService } from '../src/services/document.service.js';
import { createDocumentProcessor, INGEST_TIMEOUT_MS } from '../src/services/rag/documentProcessor.service.js';
import { createInMemoryQueueProvider } from '../src/services/rag/providers/queue.provider.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const A = {};
let app;

before(async () => {
	app = await startTestEnv();
	const res = await request(app).post('/api/v1/auth/signup-company').send({ companyName: 'files', slug: 'files-co', ownerName: 'Owner', loginId: 'owner', password: 'correct-horse-1' });
	A.token = res.body.data.token;
	A.userId = res.body.data.user.id;
	A.orgId = res.body.data.organization.id;
	const group = await request(app).post('/api/v1/groups').set('Authorization', `Bearer ${A.token}`).send({ name: 'Team' });
	A.groupId = group.body.data.group.id;
});
after(stopTestEnv);

const until = async (check) => {
	for (let i = 0; i < 300; i += 1) {
		if (await check()) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.fail('timed out waiting');
};

const newDocument = (fields = {}) => Document.create({
	orgId: A.orgId, group: A.groupId, uploadedBy: A.userId, name: 'a.pdf', originalName: 'a.pdf', mimeType: 'application/pdf', size: 10,
	storage: { provider: 'imagekit', key: 'k', url: 'https://ik.imagekit.io/x/a.pdf' }, ...fields,
});
const find = (id) => Document.findOne({ _id: id, orgId: A.orgId }).lean();

// Runs `run` with the ai-service answering as `answer(path, attempt)` says.
async function withAiService(answer, run) {
	const stub = globalThis.fetch;
	const calls = [];
	globalThis.fetch = async (url, init) => {
		const path = new URL(url).pathname;
		calls.push({ path, signal: init?.signal, body: init?.body && JSON.parse(init.body) });
		const [status, body] = await answer(path, calls.filter((call) => call.path === path).length);
		return new Response(JSON.stringify(body), { status });
	};
	try {
		await run(calls);
	} finally {
		globalThis.fetch = stub;
	}
}
const OK = [200, { chunkCount: 1, vectorIds: ['v'] }];
const ingests = (calls) => calls.filter((call) => call.path === '/ingest').length;
const removals = (calls) => calls.filter((call) => call.path === '/delete-document').length;
const processor = () => createDocumentProcessor({ logger: quiet, queue: createInMemoryQueueProvider({ retryDelayMs: 0, busyDelayMs: 0, logger: quiet }) });
let notices = 0;
eventBus.on('DOCUMENT_FAILED', () => { notices += 1; });

test('AI answers get 2500 tokens by default', () => {
	assert.equal(AI_CONFIG.maxTokens, 2500);
});

test('the queue takes turns between companies, two files at a time', async () => {
	const queue = createInMemoryQueueProvider({ logger: quiet });
	const order = [];
	let running = 0;
	let most = 0;
	const job = (key, name) => ({
		key, name, run: async () => {
			running += 1;
			most = Math.max(most, running);
			order.push(name);
			await new Promise((resolve) => setTimeout(resolve, 2));
			running -= 1;
		},
	});
	for (let i = 0; i < 50; i += 1) queue.enqueue(job('big', `big-${i}`));
	queue.enqueue(job('small', 'small'));
	await until(() => order.length === 51);
	assert.equal(most, 2);
	assert.ok(order.indexOf('small') <= 3, `small ran at place ${order.indexOf('small')}`);
});

test('the queue retries temporary failures only, waits when busy, and holds one job per file', async () => {
	const queue = createInMemoryQueueProvider({ retryDelayMs: 0, busyDelayMs: 0, logger: quiet });
	const seen = { temporary: [], permanent: 0, busy: 0, twice: 0 };
	const fail = (extra) => Object.assign(new Error('x'), extra);
	queue.enqueue({ name: 'temporary', run: async ({ lastTry }) => { seen.temporary.push(lastTry); throw fail(); } });
	queue.enqueue({ name: 'permanent', run: async () => { seen.permanent += 1; throw fail({ permanent: true }); } });
	queue.enqueue({ name: 'busy', run: async () => { seen.busy += 1; if (seen.busy < 6) throw fail({ busy: true }); } });
	const once = { name: 'twice', run: async () => { seen.twice += 1; await new Promise((resolve) => setTimeout(resolve, 20)); } };
	queue.enqueue(once);
	queue.enqueue(once);
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.deepEqual(seen, { temporary: [false, false, true], permanent: 1, busy: 6, twice: 1 });
});

test('a temporary failure is tried three times, notifies once and leaves no search data', async () => {
	const doc = await newDocument();
	notices = 0;
	await withAiService((path) => (path === '/ingest' ? [503, { detail: 'down' }] : [200, {}]), async (calls) => {
		processor().enqueueDocument(doc._id, A.orgId);
		await until(async () => (await find(doc._id)).processingStatus === 'failed');
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(ingests(calls), 3);
		assert.equal(removals(calls), 1);
		assert.ok(calls[0].signal, 'the ingest call has a time limit');
	});
	assert.equal(notices, 1);
	assert.match((await find(doc._id)).metadata.processingError, /Request ID: /);
});

test('a file that can never work is tried once and says why', async () => {
	const doc = await newDocument();
	const reason = 'This PDF has more than 500 pages';
	notices = 0;
	await withAiService((path) => (path === '/ingest' ? [422, { detail: { code: 'FILE_REJECTED', message: reason } }] : [200, {}]), async (calls) => {
		processor().enqueueDocument(doc._id, A.orgId);
		await until(async () => (await find(doc._id)).processingStatus === 'failed');
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(ingests(calls), 1);
	});
	assert.equal(notices, 1);
	assert.equal((await find(doc._id)).metadata.processingError, reason);
	const listed = await request(app).get(`/api/v1/documents/${doc._id}`).set('Authorization', `Bearer ${A.token}`);
	assert.equal(listed.body.data.document.metadata.processingError, reason);
});

test('a busy ai-service is waited for, not counted as a failure', async () => {
	const doc = await newDocument();
	await withAiService((path, attempt) => (path === '/ingest' && attempt <= 5 ? [503, { detail: { code: 'BUSY' } }] : OK), async (calls) => {
		processor().enqueueDocument(doc._id, A.orgId);
		await until(async () => (await find(doc._id)).processingStatus === 'ready');
		assert.equal(ingests(calls), 6);
	});
});

test('a file deleted while it was processed leaves no search data', async () => {
	const doc = await newDocument();
	await withAiService(async (path) => {
		if (path === '/ingest') await Document.deleteOne({ _id: doc._id, orgId: A.orgId });
		return OK;
	}, async (calls) => {
		await processor().processDocument(doc._id, A.orgId);
		assert.equal(removals(calls), 1);
	});
});

test('a file deleted while its processing fails is not retried and leaves no search data', async () => {
	const doc = await newDocument();
	await withAiService(async (path) => {
		if (path === '/ingest') await Document.deleteOne({ _id: doc._id, orgId: A.orgId });
		return path === '/ingest' ? [503, { detail: 'down' }] : OK;
	}, async (calls) => {
		assert.equal(await processor().processDocument(doc._id, A.orgId, { lastTry: false }), null);
		assert.equal(removals(calls), 1);
	});
});

test('later tries wait longer, so a restarting ai-service is given time', async () => {
	const queue = createInMemoryQueueProvider({ retryDelayMs: 40, logger: quiet });
	const times = [];
	queue.enqueue({ name: 'slow', run: async () => { times.push(Date.now()); throw new Error('down'); } });
	await until(() => times.length === 3);
	assert.ok(times[1] - times[0] >= 35, 'first wait');
	assert.ok(times[2] - times[1] >= 150, 'second wait is four times as long');
});

test('files left waiting or half done by a restart are processed again', async () => {
	const docs = await Promise.all(['uploaded', 'queued', 'processing'].map((processingStatus) => newDocument({ processingStatus })));
	const failed = await newDocument({ processingStatus: 'failed' });
	await withAiService(() => OK, async () => {
		await processor().resumePending();
		await until(async () => (await Promise.all(docs.map((d) => find(d._id)))).every((d) => d.processingStatus === 'ready'));
	});
	assert.equal((await find(failed._id)).processingStatus, 'failed');
});

test('the backend waits longer than the ai-service may work', () => {
	assert.equal(INGEST_TIMEOUT_MS, 280_000);
});

test('raw error text stored by older versions is not shown', async () => {
	const raw = 'AI ingest failed (500): Traceback https://ik.imagekit.io/x?ik-s=SECRETSIG';
	const doc = await newDocument({ processingStatus: 'failed', metadata: { processingError: raw, chunkCount: 0 } });
	await Notification.create({
		orgId: A.orgId, recipient: A.userId, group: A.groupId, category: 'documents', type: 'DOCUMENT_FAILED', title: 'Document Processing Failed',
		message: `Could not extract text from "a.pdf": ${raw}`, data: { documentId: doc._id.toString(), error: raw },
	});
	const auth = { Authorization: `Bearer ${A.token}` };
	for (const url of [`/api/v1/documents/${doc._id}`, `/api/v1/groups/${A.groupId}/documents`, '/api/v1/notifications']) {
		const res = await request(app).get(url).set(auth);
		assert.equal(res.status, 200, url);
		assert.doesNotMatch(JSON.stringify(res.body), /Traceback|SECRETSIG/, url);
	}
});

test('one bad file refuses the whole upload, names it, and saves nothing', async () => {
	const stored = [];
	const service = createDocumentService({ logger: quiet, provider: { uploadFile: async (file) => { stored.push(file.originalname); throw new Error('stop here'); } } });
	const file = (originalname, mimetype, content) => ({ originalname, mimetype, buffer: Buffer.from(content), size: content.length });
	const before = await Document.countDocuments({ orgId: A.orgId });
	for (const [bad, reason] of [
		[file('fake.pdf', 'application/pdf', 'MZ program'), /"fake\.pdf": This file is not a real PDF/],
		[file('old.doc', 'application/msword', 'x'), /"old\.doc": DOC files are no longer accepted/],
		[file('run.exe', 'application/pdf', 'x'), /"run\.exe": Unsupported file extension/],
		[file('empty.md', 'text/markdown', ''), /"empty\.md": The file is empty/],
	]) {
		const files = [file('good.pdf', 'application/pdf', '%PDF-1.7'), bad];
		await assert.rejects(service.uploadDocument({ orgId: A.orgId, userId: A.userId, groupId: A.groupId, files }), reason);
	}
	assert.deepEqual(stored, []);

	// The same through the API, including what the upload parser itself refuses.
	for (const [name, content, type, status, message] of [
		['old.doc', Buffer.from('x'), 'application/msword', 400, /"old\.doc": DOC files/],
		['photo.png', Buffer.from('x'), 'image/png', 400, /"photo\.png": Unsupported file/],
		['huge.pdf', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), 'application/pdf', 413, /"huge\.pdf": File is too large \(max 10 MB\)/],
		['fake.pdf', Buffer.from('MZ'), 'application/pdf', 400, /"fake\.pdf": This file is not a real PDF/],
	]) {
		const res = await request(app).post(`/api/v1/groups/${A.groupId}/documents`).set('Authorization', `Bearer ${A.token}`)
			.attach('documents', Buffer.from('%PDF-1.7'), { filename: 'good.pdf', contentType: 'application/pdf' })
			.attach('documents', content, { filename: name, contentType: type });
		assert.equal(res.status, status, name);
		assert.match(res.body.message, message);
	}
	assert.equal(await Document.countDocuments({ orgId: A.orgId }), before);
});

test('new uploads must be what their name says, and .doc is refused', async () => {
	const stored = [];
	const service = createDocumentService({ logger: quiet, provider: { uploadFile: async (file) => { stored.push(file.originalname); throw new Error('stop here'); } } });
	const upload = (originalname, mimetype, buffer) => service.uploadDocument({
		orgId: A.orgId, userId: A.userId, groupId: A.groupId, files: [{ originalname, mimetype, buffer, size: buffer.length }],
	});
	await assert.rejects(upload('old.doc', 'application/msword', Buffer.from('x')), /DOC files are no longer accepted/);
	await assert.rejects(upload('fake.pdf', 'application/pdf', Buffer.from('MZ program')), /not a real PDF/);
	await assert.rejects(upload('fake.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('%PDF-1.4')), /not a real DOCX/);
	await assert.rejects(upload('binary.txt', 'text/plain', Buffer.from([65, 0, 66])), /not a text file/);
	await assert.rejects(upload('empty.md', 'text/markdown', Buffer.alloc(0)), /empty/);
	assert.deepEqual(stored, []);
	await assert.rejects(upload('real.pdf', 'application/pdf', Buffer.from('%PDF-1.7 ...')), /stop here/);

	const res = await request(app).post(`/api/v1/groups/${A.groupId}/documents`).set('Authorization', `Bearer ${A.token}`)
		.attach('documents', Buffer.from('x'), { filename: 'old.doc', contentType: 'application/msword' });
	assert.equal(res.status, 400);
	assert.match(res.body.message, /DOC files are no longer accepted/);
});
