import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import AuditLog from '../src/models/AuditLog.js';
import Document from '../src/models/Document.js';
import Group from '../src/models/Group.js';
import Message from '../src/models/Message.js';
import storageProvider from '../src/providers/storage/storage.provider.js';
import aiOrchestrator from '../src/services/rag/aiOrchestrator.service.js';
import messageIndexer from '../src/services/messageIndexer.service.js';
import { sweep } from '../src/services/searchData.service.js';
import { backfillMessageIndex } from '../scripts/backfill-message-index.js';

const PASSWORD = 'correct-horse-1';
const CONFIG = { workspaceDomain: 'legal', persona: 'business-consultant' };
const AI = process.env.AI_SERVICE_URL;
let app;
let calls = [];
let replies = {}; // path -> function that answers instead of the default

const auth = (who) => ({ Authorization: `Bearer ${who.token}` });
const answers = { '/ask': { answer: 'stubbed answer', sources: [] }, '/ingest': { chunkCount: 1, vectorIds: ['v'] }, '/workspace-prompt': { compiledPrompt: 'be a lawyer' } };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const paths = (who) => calls.filter((call) => !who || call.body.orgId === who.orgId).map((call) => call.path);
const until = async (check) => {
	for (let i = 0; i < 200 && !(await check()); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
	assert.ok(await check(), 'timed out');
};

let count = 0;
async function company() {
	const slug = `switch-${count += 1}`;
	const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Asha', loginId: 'owner', password: PASSWORD });
	const who = { slug, orgId: signup.body.data.organization.id, id: signup.body.data.user.id, token: signup.body.data.token };
	who.group = (await request(app).post('/api/v1/groups').set(auth(who)).send({ name: 'team', visibility: 'private' })).body.data.group.id;
	return who;
}
async function person(who, loginId, orgRole) {
	const made = (await request(app).post('/api/v1/org/users').set(auth(who)).send({ name: loginId, loginId, orgRole })).body.data;
	const first = await request(app).post('/api/v1/auth/login').send({ orgSlug: who.slug, loginId, password: made.temporaryPassword });
	const changed = await request(app).post('/api/v1/auth/change-password').set({ Authorization: `Bearer ${first.body.data.token}` }).send({ currentPassword: made.temporaryPassword, newPassword: `${loginId}-own-pass-1` });
	return { token: changed.body.data.token };
}
const turn = async (who, aiEnabled) => {
	const res = await request(app).patch('/api/v1/org').set(auth(who)).send({ settings: { aiEnabled } });
	assert.equal(res.status, 200, JSON.stringify(res.body));
	assert.equal(res.body.data.organization.settings.aiEnabled, aiEnabled);
};
const say = (who, message) => request(app).post(`/api/v1/groups/${who.group}/messages`).set(auth(who)).send({ message });
const ask = (who, body = {}) => request(app).post('/api/v1/ai/ask').set(auth(who)).send({ groupId: who.group, question: 'When is the launch?', ...body });
const upload = async (who, name = 'plan.txt') => {
	const res = await request(app).post(`/api/v1/groups/${who.group}/documents`).set(auth(who)).attach('documents', Buffer.from('the plan'), { filename: name, contentType: 'text/plain' });
	assert.ok(res.status < 300, JSON.stringify(res.body));
	return (await Document.findOne({ orgId: who.orgId, name }).lean())._id;
};
const status = async (who, id) => (await Document.findOne({ _id: id, orgId: who.orgId }).lean()).processingStatus;
const unindexed = (who) => Message.countDocuments({ orgId: who.orgId, type: 'text', askedAi: { $ne: true }, indexedAt: null });

before(async () => {
	app = await startTestEnv();
	storageProvider.uploadFile = async (file) => ({ provider: 'imagekit', key: 'k', url: `https://ik.imagekit.io/x/${file.originalname}` });
	storageProvider.deleteFile = async () => {};
	globalThis.fetch = async (url, init) => {
		const path = String(url).replace(AI, '');
		const body = JSON.parse(init.body);
		calls.push({ path, body });
		return replies[path] ? replies[path](body) : json(answers[path] ?? {});
	};
});
after(stopTestEnv);
beforeEach(() => { calls = []; replies = {}; });

test('only an owner or admin can change the switch, and each change is recorded', async () => {
	const a = await company();
	const other = await company();
	const admin = await person(a, 'admin', 'org_admin');
	for (const role of ['employee', 'dept_manager']) {
		const res = await request(app).patch('/api/v1/org').set(auth(await person(a, role, role))).send({ settings: { aiEnabled: false } });
		assert.equal(res.status, 403, role);
	}
	assert.equal((await request(app).patch('/api/v1/org').set(auth(a)).send({ settings: { aiEnabled: 'no' } })).status, 400);
	const get = async (who) => (await request(app).get('/api/v1/org').set(auth(who))).body.data.organization.settings.aiEnabled;
	assert.equal(await get(a), true, 'on by default');
	await turn({ ...a, token: admin.token }, false);
	await turn(a, false); // already off: nothing to record
	assert.deepEqual([await get(a), await get(other)], [false, true]);
	await turn(a, true);
	const actions = async () => (await AuditLog.find({ orgId: a.orgId, action: /^ai\./ }).sort({ createdAt: 1, _id: 1 }).lean()).map((entry) => entry.action);
	await until(async () => (await actions()).length === 2);
	assert.deepEqual(await actions(), ['ai.turned_off', 'ai.turned_on']);
});

test('with AI off nothing but deletions reaches the AI service, and chat and uploads keep working', async () => {
	const a = await company();
	const kept = await upload(a, 'old.txt');
	await until(async () => await status(a, kept) === 'ready');
	await turn(a, false);
	calls = [];

	assert.equal((await say(a, 'the launch is in May')).status, 201);
	const refused = await ask(a, { clientMessageId: 'question-1' });
	assert.equal(refused.status, 403);
	assert.match(refused.body.message, /turned AI off/);
	const events = [];
	await assert.rejects(aiOrchestrator.ask({ orgId: a.orgId, groupId: a.group, userId: a.id, question: 'By socket?', stream: true, onEvent: (event) => events.push(event) }), { code: 'AI_OFF' });
	assert.deepEqual(events.map(({ event, data }) => [event, data.error.code]), [['ai:error', 'AI_OFF']]);
	assert.equal(await Message.countDocuments({ orgId: a.orgId, askedAi: true }), 0, 'the question is not posted');

	const file = await upload(a);
	const again = await request(app).post(`/api/v1/documents/${file}/reprocess`).set(auth(a));
	assert.ok(again.status < 300, String(again.status));
	assert.equal((await request(app).post('/api/v1/groups').set(auth(a)).send({ name: 'made while off', visibility: 'private', aiConfiguration: CONFIG })).status, 201);
	assert.equal((await request(app).patch(`/api/v1/groups/${a.group}/ai/configuration`).set(auth(a)).send({ aiConfiguration: CONFIG })).status, 200);
	await messageIndexer.run();
	const backfill = await backfillMessageIndex({ log() {}, waitMs: 1, tries: 1 });
	assert.ok(!backfill.groups.some((group) => group.orgId === a.orgId));
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(await unindexed(a), 1);
	assert.notEqual(await status(a, file), 'failed');

	assert.ok((await request(app).delete(`/api/v1/documents/${kept}`).set(auth(a))).status < 300);
	assert.equal((await request(app).delete('/api/v1/org/search-data').set(auth(a))).status, 200);
	assert.deepEqual([...new Set(calls.map((call) => call.path))], ['/delete-document', '/delete-company']);
});

test('what waited is processed when AI is turned on again', async () => {
	const a = await company();
	await turn(a, false);
	await say(a, 'said while off');
	const file = await upload(a);
	await request(app).patch(`/api/v1/groups/${a.group}/ai/configuration`).set(auth(a)).send({ aiConfiguration: CONFIG });
	await messageIndexer.run();
	assert.equal(await Message.countDocuments({ orgId: a.orgId, indexPending: true }), 0, 'not on the list the other companies are served from');

	await turn(a, true);
	await until(async () => await status(a, file) === 'ready' && await unindexed(a) === 0);
	assert.equal((await ask(a)).status, 200);
	assert.equal(calls.find((call) => call.path === '/ask').body.workspacePrompt, 'be a lawyer', 'the prompt left out while off');
	assert.ok((await Group.findOne({ _id: a.group, orgId: a.orgId }).lean()).promptTemplate);
	await ask(a);
	assert.equal(paths().filter((path) => path === '/workspace-prompt').length, 1);
});

test('a company with AI off does not hold up another', async () => {
	const a = await company();
	const b = await company();
	await turn(a, false);
	for (let i = 0; i < 5; i += 1) await say(a, `older ${i}`);
	await say(b, 'newer');
	const files = await Promise.all([upload(a, 'a1.txt'), upload(a, 'a2.txt'), upload(b, 'b.txt')]);
	await messageIndexer.run();
	await until(async () => await status(b, files[2]) === 'ready');
	assert.equal(await unindexed(b), 0);
	assert.equal((await ask(b)).status, 200);
	assert.deepEqual(paths(a), []);
});

test('turned off during an answer: the answer is neither saved nor shown', async () => {
	const a = await company();
	replies['/ask'] = async () => { await turn(a, false); return json(answers['/ask']); };
	const res = await ask(a);
	assert.equal(res.status, 403);
	assert.doesNotMatch(JSON.stringify(res.body), /stubbed answer/);
	// Off and on again: still an answer from before.
	await turn(a, true);
	replies['/ask'] = async () => { await turn(a, false); await turn(a, true); return json(answers['/ask']); };
	assert.equal((await ask(a)).status, 403);
	assert.equal(await Message.countDocuments({ orgId: a.orgId, type: 'ai' }), 0);
});

test('turned off during a streamed answer: no more words are sent', async () => {
	const a = await company();
	await Group.updateOne({ _id: a.group, orgId: a.orgId }, { $set: { 'aiConfiguration.capabilities': { CODE_REVIEW: true } } });
	const frame = (event, data) => new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	let step = 0;
	replies['/ask'] = () => new Response(new ReadableStream({
		async pull(controller) {
			step += 1;
			if (step === 1) return controller.enqueue(frame('delta', { text: 'first' }));
			if (step === 2) { await turn(a, false); return controller.enqueue(frame('delta', { text: 'second' })); }
			controller.enqueue(frame('complete', { answer: 'first second', sources: [] }));
			return controller.close();
		},
	}, { highWaterMark: 0 }), { status: 200 });
	const events = [];
	await assert.rejects(aiOrchestrator.ask({ orgId: a.orgId, groupId: a.group, userId: a.id, question: 'review my function', stream: true, onEvent: (event) => events.push(event) }), { code: 'AI_OFF' });
	assert.deepEqual(events.map(({ event }) => event), ['ai:delta', 'ai:error']);
	assert.equal(events[0].data.text, 'first');
});

test('turned off while messages and a file are being processed: both wait, then are done again', async () => {
	const a = await company();
	await say(a, 'on its way');
	replies['/index-messages'] = async () => { await turn(a, false); return json({}); };
	await messageIndexer.run();
	assert.equal(await unindexed(a), 1);

	replies = {};
	await turn(a, true);
	await until(async () => await unindexed(a) === 0);
	for (const reply of [json(answers['/ingest']), json({}, 500)]) {
		replies['/ingest'] = async () => { await turn(a, false); return reply; };
		const file = await upload(a, `${reply.status}.txt`);
		await until(async () => paths(a).includes('/ingest') && await status(a, file) === 'uploaded');
		replies = {};
		await turn(a, true);
		// The queue may still hold the first try; the sweep picks the file up in that case.
		await until(async () => {
			if (await status(a, file) === 'ready') return true;
			const { default: documentProcessor } = await import('../src/services/rag/documentProcessor.service.js');
			await documentProcessor.resumePending(a.orgId);
			return false;
		});
		calls = [];
	}
});

const erase = (who) => request(app).delete('/api/v1/org/search-data').set(auth(who));
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const indexed = async (who, file) => await status(who, file) === 'ready' && await unindexed(who) === 0;

test('only an owner or admin can delete the search data, and only while AI is off', async () => {
	const a = await company();
	const admin = await person(a, 'admin', 'org_admin');
	assert.equal((await erase(a)).status, 409);
	await turn(a, false);
	for (const role of ['employee', 'dept_manager']) assert.equal((await erase(await person(a, role, role))).status, 403, role);
	assert.equal((await request(app).delete('/api/v1/org/search-data')).status, 401);
	assert.deepEqual(paths(), []);
	assert.equal((await erase(admin)).status, 200);
	assert.deepEqual(calls.map(({ path, body }) => [path, body.orgId, body.aiRun]), [['/delete-company', a.orgId, 2]]);
	const actions = async () => (await AuditLog.find({ orgId: a.orgId, action: /^search_data/ }).lean()).map((entry) => [entry.action, Boolean(entry.actorId)]);
	await until(async () => (await actions()).length === 2);
	assert.deepEqual((await actions()).sort(), [['search_data.deleted', false], ['search_data.deletion_requested', true]]);
});

test('off, delete, on: everything is indexed again, and the other company never notices', async () => {
	const [a, b] = [await company(), await company()];
	const files = [];
	for (const who of [a, b]) { await say(who, 'the old message'); files.push(await upload(who)); }
	await messageIndexer.run();
	await until(async () => await indexed(a, files[0]) && await indexed(b, files[1]));
	const text = (await Message.findOne({ orgId: a.orgId, type: 'text' }).lean())._id.toString();

	await turn(a, false);
	const res = await erase(a);
	assert.equal(res.body.data.organization.searchData.deletionPending, false);
	assert.ok(res.body.data.organization.searchData.deletedAt);
	assert.equal(await unindexed(a), 1);
	assert.equal(await status(a, files[0]), 'uploaded');
	assert.equal(await Message.countDocuments({ orgId: a.orgId }), 1, 'the message itself stays');
	assert.ok(await indexed(b, files[1]));
	assert.equal((await ask(b)).status, 200);

	calls = [];
	await turn(a, true);
	await until(() => indexed(a, files[0]));
	const sent = calls.filter((call) => call.path === '/index-messages').flatMap((call) => call.body.messages.map((message) => message.messageId));
	assert.deepEqual(sent, [text]);
	assert.ok(calls.every((call) => call.body.orgId === a.orgId));
	assert.ok(calls.every((call) => call.body.aiRun === 2), 'newer than the deletion');
});

test('while Qdrant is down the deletion waits, is shown as not finished, and is tried again', async () => {
	const a = await company();
	await turn(a, false);
	replies['/delete-company'] = () => json({}, 503);
	const res = await erase(a);
	assert.equal(res.status, 200);
	assert.equal(res.body.data.organization.searchData.deletionPending, true);
	assert.match(res.body.message, /not finished/);
	const on = await request(app).patch('/api/v1/org').set(auth(a)).send({ settings: { aiEnabled: true } });
	assert.equal(on.status, 409);
	replies['/delete-company'] = () => { throw new Error('connect ECONNREFUSED'); };
	await sweep(quiet);
	const pending = async () => (await request(app).get('/api/v1/org').set(auth(a))).body.data.organization.searchData.deletionPending;
	assert.equal(await pending(), true);
	replies = {};
	await sweep(quiet);
	assert.equal(await pending(), false);
	await turn(a, true);
});

test('work still running when the data is deleted does not count as indexed', async () => {
	const a = await company();
	await say(a, 'caught in between');
	// The switch, the deletion and the new marks all happen between the AI service's answer and the backend's own mark.
	const updateMany = Message.updateMany;
	let once = true;
	Message.updateMany = function patched(filter, update, ...rest) {
		if (!once || !update.$set?.indexedAt) return updateMany.call(this, filter, update, ...rest);
		once = false;
		return (async () => {
			await turn(a, false);
			await erase(a);
			return updateMany.call(this, filter, update, ...rest);
		})();
	};
	try { await messageIndexer.run(); } finally { Message.updateMany = updateMany; }
	assert.equal(once, false);
	assert.equal(await unindexed(a), 1);

	await turn(a, true);
	replies['/ingest'] = async () => { await turn(a, false); await erase(a); return json(answers['/ingest']); };
	const file = await upload(a);
	await until(async () => paths(a).includes('/delete-company') && await status(a, file) === 'uploaded');
	replies = {};
	await turn(a, true);
	await until(async () => { await sweep(quiet); return indexed(a, file); });
});
