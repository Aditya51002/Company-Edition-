import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { io as connectClient } from 'socket.io-client';
import request from 'supertest';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Message from '../src/models/Message.js';
import messageIndexer from '../src/services/messageIndexer.service.js';
import { backfillMessageIndex } from '../scripts/backfill-message-index.js';
import { initializeSocketServer } from '../src/socket/index.js';

const PASSWORD = 'correct-horse-1';
const QUESTION = 'When is the client meeting?';
let app;
let server;
let url;
const sockets = [];

before(async () => {
	app = await startTestEnv();
	server = createServer(app);
	initializeSocketServer(server);
	server.listen(0);
	await once(server, 'listening');
	url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
	sockets.forEach((socket) => socket.close());
	server.close();
	await stopTestEnv();
});
beforeEach(() => { aiCalls.length = 0; });

const auth = (who) => ({ Authorization: `Bearer ${who.token}` });
const wait = () => new Promise((resolve) => setTimeout(resolve, 300));

// A new company each time, so one test's AI limits do not reach the next.
let companies = 0;
async function company() {
	const slug = `ask-co-${companies += 1}`;
	const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Asha', loginId: 'owner', password: PASSWORD });
	const who = { orgId: signup.body.data.organization.id, id: signup.body.data.user.id, token: signup.body.data.token };
	const group = await request(app).post('/api/v1/groups').set(auth(who)).send({ name: 'team', visibility: 'private' });
	return { ...who, group: group.body.data.group.id };
}

const ask = (who, body = {}, group = who.group) => request(app).post('/api/v1/ai/ask').set(auth(who)).send({ groupId: group, question: QUESTION, ...body });
const stored = (who) => Message.find({ orgId: who.orgId, group: who.group }).sort({ createdAt: 1, _id: 1 }).lean();
const asks = () => aiCalls.filter((call) => call.path === '/ask').map((call) => call.body);

async function socketFor(who) {
	const socket = connectClient(url, { auth: { token: who.token }, transports: ['websocket'], reconnection: false });
	sockets.push(socket);
	await once(socket, 'connect');
	const messages = [];
	const completed = [];
	socket.on('new-message', (message) => messages.push(message));
	socket.on('ai:complete', (data) => completed.push(data));
	await socket.timeout(2000).emitWithAck('group:join', { groupId: who.group });
	return { socket, messages, completed };
}

// Replaces the AI service for one piece of work.
async function aiService(handler, work) {
	const stub = globalThis.fetch;
	globalThis.fetch = (address, init) => (String(address).endsWith('/ask') ? handler(address, init, stub) : stub(address, init));
	try { return await work(); } finally { globalThis.fetch = stub; }
}

test('the question is stored as the asker\'s message, shown to the group, and the answer replies to it', async () => {
	const c = await company();
	const watcher = await socketFor(c);
	const res = await ask(c);
	await wait();

	assert.equal(res.status, 200, JSON.stringify(res.body));
	const [question, answer, ...rest] = await stored(c);
	assert.equal(rest.length, 0);
	assert.deepEqual([question.type, question.message, String(question.sender)], ['text', QUESTION, c.id]);
	assert.equal(answer.type, 'ai');
	assert.equal(String(answer.replyTo), String(question._id));
	assert.equal(res.body.data.question.id, String(question._id));
	assert.equal(res.body.data.message.meta.replyTo, String(question._id));
	assert.deepEqual(watcher.messages.map((m) => m.id), [String(question._id), String(answer._id)]);
	assert.equal(watcher.messages[0].author.name, 'Asha');
	// The page drops a message whose group is not the one it shows.
	assert.deepEqual(watcher.messages.map((m) => m.groupId), [c.group, c.group]);
});

test('a socket question is stored the same way', async () => {
	const c = await company();
	const me = await socketFor(c);
	await me.socket.timeout(2000).emitWithAck('ai:ask', { groupId: c.group, question: QUESTION, clientMessageId: 'socket-q-001' });
	await wait();
	const [question, answer] = await stored(c);
	assert.equal(question.clientMessageId, 'socket-q-001');
	assert.equal(String(answer.replyTo), String(question._id));
});

test('the current question is not sent twice, and earlier messages are', async () => {
	const c = await company();
	await request(app).post(`/api/v1/groups/${c.group}/messages`).set(auth(c)).send({ message: 'the meeting moved to Monday' });
	await ask(c);
	const [sent] = asks();
	assert.equal(sent.question, QUESTION);
	assert.deepEqual(sent.recentMessages.map((m) => m.message), ['the meeting moved to Monday']);
});

test('a repeat gives the same answer without asking again or telling the group', async () => {
	const c = await company();
	const first = await ask(c, { clientMessageId: 'repeat-0001' });
	const me = await socketFor(c);
	const again = await ask(c, { clientMessageId: 'repeat-0001' });
	await me.socket.timeout(2000).emitWithAck('ai:ask', { groupId: c.group, question: QUESTION, clientMessageId: 'repeat-0001' });
	await wait();

	assert.equal(again.status, 200);
	assert.equal(again.body.data.question.id, first.body.data.question.id);
	assert.equal(again.body.data.message.id, first.body.data.message.id);
	assert.equal(asks().length, 1);
	assert.equal((await stored(c)).length, 2);
	// The socket repeat gets the stored pair back.
	assert.equal(me.completed[0]?.message.id, first.body.data.message.id);
});

test('a repeat after a failed try uses the question already there', async () => {
	const c = await company();
	const failed = await aiService(async () => new Response('down', { status: 500 }), () => ask(c, { clientMessageId: 'retry-00001' }));
	assert.equal(failed.status, 503);
	assert.equal((await stored(c)).length, 1);

	const res = await ask(c, { clientMessageId: 'retry-00001', question: 'different words, same id' });
	const [question, answer, ...rest] = await stored(c);
	assert.equal(res.status, 200);
	assert.equal(rest.length, 0);
	assert.equal(asks()[0].question, QUESTION);
	assert.deepEqual(asks()[0].recentMessages, []);
	assert.equal(String(answer.replyTo), String(question._id));
});

test('a repeat while the first is still being answered starts no second answer', async () => {
	const c = await company();
	let release;
	const held = new Promise((resolve) => { release = resolve; });
	await aiService(async (address, init, stub) => { await held; return stub(address, init); }, async () => {
		const first = ask(c, { clientMessageId: 'slow-000001' }).then((res) => res);
		for (let i = 0; i < 50 && !(await stored(c)).length; i += 1) await wait();
		const second = await ask(c, { clientMessageId: 'slow-000001' });
		assert.equal(second.status, 409, JSON.stringify(second.body));
		assert.match(second.body.message, /still being answered/);
		release();
		assert.equal((await first).status, 200);
	});
	assert.equal(asks().length, 1);
	assert.equal((await stored(c)).length, 2);
});

test('a refused question is stored nowhere and shown to nobody', async () => {
	const c = await company();
	const watcher = await socketFor(c);
	assert.equal((await ask(c, { question: 'Write a Python function to sort a list' })).status, 403);

	const other = await company();
	assert.equal((await ask(other, {}, c.group)).status, 404, 'another company');

	const made = await request(app).post('/api/v1/org/users').set(auth(c)).send({ name: 'Out', loginId: 'out' });
	const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: `ask-co-${companies - 1}`, loginId: 'out', password: made.body.data.temporaryPassword });
	const changed = await request(app).post('/api/v1/auth/change-password').set({ Authorization: `Bearer ${login.body.data.token}` }).send({ currentPassword: made.body.data.temporaryPassword, newPassword: 'out-own-pass-1' });
	assert.equal((await ask({ token: changed.body.data.token }, {}, c.group)).status, 403, 'not a member');

	// Third question of the same person past the limit of running questions is refused too.
	let release;
	const held = new Promise((resolve) => { release = resolve; });
	await aiService(async (address, init, stub) => { await held; return stub(address, init); }, async () => {
		const running = [ask(c).then((res) => res), ask(c).then((res) => res)];
		for (let i = 0; i < 50 && (await stored(c)).length < 2; i += 1) await wait();
		assert.equal((await ask(c, { question: 'one too many?' })).status, 429);
		release();
		await Promise.all(running);
	});

	assert.equal((await stored(c)).filter((m) => m.type === 'text').length, 2);
	assert.equal(watcher.messages.some((m) => /Python|one too many/.test(m.message)), false);
});

test('a bad or reused clientMessageId is rejected', async () => {
	const c = await company();
	assert.equal((await ask(c, { clientMessageId: 'short' })).status, 400);
	await request(app).post(`/api/v1/groups/${c.group}/messages`).set(auth(c)).send({ message: 'hello', clientMessageId: 'used-000001' });
	assert.equal((await ask(c, { clientMessageId: 'used-000001' })).status, 400);
	assert.equal(asks().length, 0);
});

test('a client cannot mark its own message as a question, and questions never reach the search index', async () => {
	const c = await company();
	await Message.deleteMany({}).setOptions({ skipOrgFilter: true });
	await request(app).post(`/api/v1/groups/${c.group}/messages`).set(auth(c)).send({ message: 'normal one', askedAi: true });
	await ask(c);
	await request(app).post(`/api/v1/groups/${c.group}/messages`).set(auth(c)).send({ message: 'normal two' });
	await messageIndexer.run();
	await backfillMessageIndex({ log: () => {}, waitMs: 5 });

	const indexed = aiCalls.filter((call) => call.path === '/index-messages').flatMap((call) => call.body.messages);
	assert.deepEqual([...new Set(indexed.map((m) => m.text))].sort(), ['normal one', 'normal two']);
	assert.equal(indexed.some((m) => [...m.before, ...m.after].some((n) => n.text === QUESTION)), false);
	const question = await Message.findOne({ orgId: c.orgId, message: QUESTION }).lean();
	assert.equal(question.indexPending, undefined);
	assert.equal(question.indexedAt, undefined);
});

test('recent messages are sent with id, role and date, and the reader\'s time zone', async () => {
	const c = await company();
	await request(app).post(`/api/v1/groups/${c.group}/messages`).set(auth(c)).send({ message: 'the meeting moved to Monday' });
	const res = await ask(c, { timeZone: 'Asia/Kolkata' });
	assert.equal(res.status, 200);
	const [sent] = asks();
	const [first] = await stored(c);
	assert.equal(sent.timeZone, 'Asia/Kolkata');
	assert.equal(sent.orgId, c.orgId);
	assert.deepEqual(sent.recentMessages, [{ messageId: String(first._id), senderName: 'Asha', senderRole: 'owner', sentAt: first.createdAt.toISOString(), type: 'text', message: 'the meeting moved to Monday' }]);
	// A message from before roles were recorded gets the current role.
	await Message.updateOne({ _id: first._id, orgId: c.orgId }, { $unset: { senderRole: 1 } });
	aiCalls.length = 0;
	await ask(c, { question: 'And who decided that?' });
	assert.equal(asks()[0].recentMessages[0].senderRole, 'owner');
	assert.equal((await ask(c, { timeZone: 'nowhere at all!' })).status, 400);
});
