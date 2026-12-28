import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Message from '../src/models/Message.js';
import GroupMember from '../src/models/GroupMember.js';
import messageService from '../src/services/message.services.js';
import messageIndexer, { createMessageIndexer } from '../src/services/messageIndexer.service.js';

const PASSWORD = 'correct-horse-1';
let app;
let A;
let B;

before(async () => {
	app = await startTestEnv();
	A = await company('index-a');
	B = await company('index-b');
});
after(stopTestEnv);
beforeEach(async () => {
	await Message.deleteMany({}).setOptions({ skipOrgFilter: true });
	aiCalls.length = 0;
});

async function company(slug) {
	const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Asha', loginId: 'owner', password: PASSWORD });
	const who = { orgId: signup.body.data.organization.id, userId: signup.body.data.user.id, token: signup.body.data.token };
	const newGroup = async (name) => (await request(app).post('/api/v1/groups').set({ Authorization: `Bearer ${who.token}` }).send({ name, visibility: 'private' })).body.data.group.id;
	return { ...who, groupId: await newGroup('one'), otherGroupId: await newGroup('two') };
}

const say = (who, message, extra = {}) => messageService.createUserMessage({ orgId: who.orgId, groupId: who.groupId, senderId: who.userId, message, ...extra });
const indexCalls = () => aiCalls.filter((call) => call.path === '/index-messages').map((call) => call.body);
const sentIds = () => indexCalls().flatMap((body) => body.messages.map((m) => m.messageId));
const pending = () => Message.countDocuments({ indexPending: true }).setOptions({ skipOrgFilter: true });
const until = async (check) => {
	for (let i = 0; i < 100 && !(await check()); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
	assert.ok(await check(), 'timed out');
};

// Replaces the AI service for one test.
async function aiReplies(status, work) {
	const stub = globalThis.fetch;
	const calls = [];
	globalThis.fetch = async (url, init) => {
		calls.push(JSON.parse(init.body));
		const code = typeof status === 'function' ? status(calls.at(-1)) : status;
		if (code === 0) throw new Error('connect ECONNREFUSED');
		return new Response('{}', { status: code });
	};
	try { await work(calls); } finally { globalThis.fetch = stub; }
}

test('a text message is saved as not indexed, with the sender role of that moment', async () => {
	const saved = await say(A, 'the release is Friday');
	const stored = await Message.findOne({ _id: saved._id, orgId: A.orgId }).lean();
	assert.equal(stored.indexPending, true);
	assert.equal(stored.senderRole, 'owner');
	assert.equal(stored.indexedAt, undefined);
	await messageService.createSystemMessage({ orgId: A.orgId, groupId: A.groupId, message: 'ai answer', type: 'ai' });
	await messageService.createSystemMessage({ orgId: A.orgId, groupId: A.groupId, message: 'joined', type: 'system' });
	assert.equal(await pending(), 1, 'AI answers and system messages are never queued');
});

test('pending messages are sent with their neighbours and then marked', async () => {
	const texts = ['one', 'two', 'three', 'four'];
	const saved = [];
	for (const text of texts) saved.push(await say(A, text));
	await messageService.createSystemMessage({ orgId: A.orgId, groupId: A.groupId, message: 'an AI answer', type: 'ai' });
	await GroupMember.updateOne({ orgId: A.orgId, group: A.groupId, user: A.userId }, { $set: { role: 'member' } });
	try {
		await messageIndexer.run();
	} finally {
		await GroupMember.updateOne({ orgId: A.orgId, group: A.groupId, user: A.userId }, { $set: { role: 'owner' } });
	}
	const [body] = indexCalls();
	assert.equal(body.orgId, A.orgId);
	assert.equal(body.groupId, A.groupId);
	const third = body.messages.find((m) => m.text === 'three');
	assert.deepEqual(third, {
		messageId: saved[2]._id.toString(), senderName: 'Asha', senderRole: 'owner', sentAt: saved[2].createdAt.toISOString(), text: 'three',
		before: [{ messageId: String(saved[0]._id), senderName: 'Asha', text: 'one' }, { messageId: String(saved[1]._id), senderName: 'Asha', text: 'two' }],
		after: [{ messageId: String(saved[3]._id), senderName: 'Asha', text: 'four' }],
	});
	assert.equal(JSON.stringify(body).includes('an AI answer'), false);
	assert.equal(await pending(), 0);
	assert.equal(await Message.countDocuments({ orgId: A.orgId, indexedAt: { $ne: null } }), 4);

	// A later message also refreshes the two before it, so their context includes it.
	aiCalls.length = 0;
	await say(A, 'five');
	await messageIndexer.run();
	assert.deepEqual(indexCalls()[0].messages.map((m) => m.text), ['three', 'four', 'five']);
	assert.deepEqual(indexCalls()[0].messages[1].after.map(({ senderName, text }) => [senderName, text]), [['Asha', 'five']]);
});

test('each request holds one group of one company, in small batches', async () => {
	for (let i = 0; i < 7; i += 1) await say(A, `a${i}`);
	await say(A, 'second group', { groupId: A.otherGroupId });
	await say(B, 'company b');
	await createMessageIndexer({ batchSize: 3 }).run();
	for (const body of indexCalls()) {
		const ids = body.messages.map((m) => m.messageId);
		assert.equal(await Message.countDocuments({ _id: { $in: ids }, orgId: body.orgId, group: body.groupId }), ids.length);
		assert.ok(ids.length <= 5, 'the batch and the two before it');
	}
	assert.equal(new Set(sentIds()).size, 9);
	assert.equal(await pending(), 0);
});

test('while the AI service is down chat works, and a restart loses nothing', async () => {
	await aiReplies(0, async (calls) => {
		const saved = await say(A, 'written during the outage');
		assert.ok(saved._id);
		await messageIndexer.run();
		assert.equal(calls.length, 1, 'one try per pass, not one per group');
		assert.equal(await pending(), 1);
	});
	await aiReplies(503, async () => {
		await messageIndexer.run();
		assert.equal(await pending(), 1);
	});
	const restarted = createMessageIndexer({ delayMs: 10, sweepMs: 20 });
	const timer = restarted.start(); // nothing tells it about the message: it reads MongoDB
	try {
		await until(async () => (await pending()) === 0);
	} finally {
		clearInterval(timer);
	}
	assert.equal(sentIds().length, 1);
});

test('a group the AI service rejects does not hold back the others', async () => {
	await say(A, 'rejected');
	await say(A, 'accepted', { groupId: A.otherGroupId });
	for (const status of [422, 500]) {
		await Message.updateMany({ orgId: A.orgId }, { $set: { indexPending: true }, $unset: { indexedAt: 1 } });
		await aiReplies((body) => (body.groupId === A.groupId ? status : 200), async () => { await messageIndexer.run(); });
		assert.equal(await pending(), 1, String(status));
		assert.equal(await Message.countDocuments({ orgId: A.orgId, group: A.otherGroupId, indexedAt: { $ne: null } }), 1, String(status));
	}
});

test('a started indexer picks new messages up by itself and never sends a repeat twice', async () => {
	const indexer = createMessageIndexer({ delayMs: 20, sweepMs: 60_000 });
	const timer = indexer.start();
	const { createMessageService } = await import('../src/services/message.services.js');
	const service = createMessageService({ indexer });
	const send = () => service.createUserMessage({ orgId: A.orgId, groupId: A.groupId, senderId: A.userId, message: 'once', clientMessageId: 'abcdef-9001' });
	try {
		await new Promise((resolve) => setTimeout(resolve, 100));
		await send();
		await until(async () => indexCalls().length === 1 && (await pending()) === 0);
		await send();
		await new Promise((resolve) => setTimeout(resolve, 150));
	} finally {
		clearInterval(timer);
	}
	assert.equal(sentIds().length, 1);
});

test('the client cannot choose the company, group or indexing state', async () => {
	const reply = await request(app).post(`/api/v1/groups/${A.groupId}/messages`).set({ Authorization: `Bearer ${A.token}` })
		.send({ message: 'mine', orgId: B.orgId, groupId: B.groupId, indexPending: false, senderRole: 'root', indexedAt: new Date() });
	assert.equal(reply.status, 201);
	const stored = await Message.findOne({ _id: reply.body.data.message.id, orgId: A.orgId }).lean();
	assert.deepEqual([String(stored.group), stored.indexPending, stored.senderRole, stored.indexedAt], [A.groupId, true, 'owner', undefined]);
});

test('many messages with the same time are all indexed', { timeout: 10_000 }, async () => {
	const createdAt = new Date();
	await Message.insertMany(Array.from({ length: 30 }, (_, i) => ({ orgId: A.orgId, group: A.groupId, sender: A.userId, message: `same ${i}`, indexPending: true, createdAt })), { timestamps: false });
	await createMessageIndexer({ batchSize: 3 }).run();
	assert.equal(await pending(), 0);
	assert.equal(new Set(sentIds()).size, 30);
});

test('a batch reads about a batch from MongoDB, not the whole group', async () => {
	const rows = Array.from({ length: 600 }, (_, i) => ({ orgId: A.orgId, group: A.groupId, sender: A.userId, message: `m${i}`, createdAt: new Date(2025, 0, 1, 0, i) }));
	await Message.insertMany(rows, { timestamps: false });
	await Message.updateMany({ orgId: A.orgId, message: 'm300' }, { $set: { indexPending: true } });
	const db = Message.db.db;
	await db.command({ profile: 2 });
	try {
		await messageIndexer.run();
	} finally {
		await db.command({ profile: 0 });
	}
	const reads = await db.collection('system.profile').find({ op: 'query', ns: `${db.databaseName}.messages` }).toArray();
	assert.ok(reads.length >= 3);
	for (const read of reads) assert.ok(read.docsExamined <= 40, `read ${read.docsExamined} messages`);
	assert.equal(await pending(), 0);
});
