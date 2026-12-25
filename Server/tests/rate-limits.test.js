// Low limits for this file only (each test file runs in its own process). Set before any app code loads.
Object.assign(process.env, {
	RATE_LIMITS_IN_TEST: 'true',
	AI_USER_LIMIT_PER_MINUTE: '3',
	AI_COMPANY_LIMIT_PER_MINUTE: '5',
	AI_MAX_CONCURRENT: '2',
	MESSAGE_LIMIT_PER_MINUTE: '4',
	UPLOAD_LIMIT_PER_HOUR: '2',
	GROUP_CREATE_LIMIT_PER_HOUR: '3',
	LOGIN_IP_LIMIT: '1000',
	LOGIN_ACCOUNT_LIMIT: '14',
});

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const { startTestEnv, stopTestEnv, aiCalls } = await import('./helpers/testEnv.js');
const { default: User } = await import('../src/models/User.js');
const { default: GroupMember } = await import('../src/models/GroupMember.js');
const { default: messageService } = await import('../src/services/message.services.js');
const { default: groupService } = await import('../src/services/group.service.js');
const { createPresenceService } = await import('../src/services/presence.services.js');
const { registerConnectionHandlers } = await import('../src/socket/index.js');
const { SOCKET_EVENTS } = await import('../src/utils/socket.utils.js');

const PASSWORD = 'correct-horse-1';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
const auth = (user) => ({ Authorization: `Bearer ${user.token}` });
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
const C = {};
let app;
let count = 0;

async function seedCompany(slug) {
	const res = await request(app).post('/api/v1/auth/signup-company').send({
		companyName: slug, slug, ownerName: 'Owner', loginId: 'owner', password: PASSWORD,
	});
	assert.equal(res.status, 201, JSON.stringify(res.body));
	const company = { slug, orgId: res.body.data.organization.id, token: res.body.data.token };
	const group = await request(app).post('/api/v1/groups').set(auth(company)).send({ name: 'Team' });
	company.groupId = group.body.data.group.id;
	return company;
}

// A fresh member for every use, so no test shares another's budget.
async function member(company) {
	const loginId = `member${++count}`;
	const user = await User.create({ orgId: company.orgId, loginId, name: loginId, passwordHash: 'unused' });
	await GroupMember.create({ orgId: company.orgId, group: company.groupId, user: user._id });
	const token = jwt.sign({ sub: user._id.toString(), orgId: company.orgId, orgRole: user.orgRole, tv: 0, mcp: false }, process.env.JWT_SECRET);
	return { id: user._id.toString(), loginId, orgId: company.orgId, groupId: company.groupId, token };
}

async function connect(who) {
	const handlers = {};
	const emitted = [];
	const socket = {
		id: who.id, user: await User.findOne({ _id: who.id, orgId: who.orgId }), join() {},
		emit: (event, data) => emitted.push({ event, data }),
		on: (event, fn) => { handlers[event] = fn; }, to: () => ({ emit() {} }),
	};
	let onConnection;
	registerConnectionHandlers(
		{ on: (_event, fn) => { onConnection = fn; }, to: () => ({ emit() {} }) },
		{ groups: groupService, messages: messageService, presence: createPresenceService({ logger: silentLogger }), logger: silentLogger },
	);
	onConnection(socket);
	const send = async (event, payload) => {
		let reply;
		await handlers[event]({ groupId: who.groupId, ...payload }, (value) => { reply = value; });
		return reply;
	};
	return { send, emitted };
}

const ask = (who) => request(app).post('/api/v1/ai/ask').set(auth(who)).send({ groupId: who.groupId, question: 'What is in the plan document?' });
const post = (who) => request(app).post(`/api/v1/groups/${who.groupId}/messages`).set(auth(who)).send({ message: 'hi' });
const asked = () => aiCalls.filter((call) => call.path === '/ask').length;

function assertLimited(res) {
	assert.equal(res.status, 429, JSON.stringify(res.body));
	assert.match(res.body.message, /try again in \d+ (second|minute)/i);
}

before(async () => {
	app = await startTestEnv();
	C.ai = await seedCompany('rate-ai');
	C.busy = await seedCompany('rate-busy');
	C.other = await seedCompany('rate-other');
});
after(stopTestEnv);

test('AI questions are limited per user across HTTP and socket, and per company', async () => {
	const [first, second] = [await member(C.ai), await member(C.ai)];
	const socket = await connect(first);
	const before = asked();
	assert.equal((await ask(first)).status, 200);
	assert.equal((await ask(first)).status, 200);
	assert.equal((await socket.send(SOCKET_EVENTS.AI_ASK, { question: 'What is in the plan?' })).success, true);
	await settle();
	assertLimited(await ask(first));
	await socket.send(SOCKET_EVENTS.AI_ASK, { question: 'What is in the plan?', requestId: 'r1' });
	await settle();
	const refusal = socket.emitted.find((e) => e.event === SOCKET_EVENTS.AI_ERROR);
	assert.equal(refusal?.data.error.code, 'RATE_LIMIT_EXCEEDED');
	assert.match(refusal.data.message, /try again in/i);
	assert.equal(asked() - before, 3);
	// Another user is not blocked until the company's budget of 5 is used.
	assert.equal((await ask(second)).status, 200);
	assert.equal((await ask(second)).status, 200);
	assertLimited(await ask(second));
	assert.equal((await ask(await member(C.other))).status, 200);
});

test('only a set number of AI questions run at once', { timeout: 20_000 }, async () => {
	const [first, second, third] = [await member(C.busy), await member(C.busy), await member(C.busy)];
	const fetchStub = globalThis.fetch;
	const waiting = [];
	globalThis.fetch = (url, init) => (String(url).endsWith('/ask')
		? new Promise((resolve) => waiting.push(() => resolve(fetchStub(url, init))))
		: fetchStub(url, init));
	try {
		const running = [ask(first).then((r) => r), ask(second).then((r) => r)];
		while (waiting.length < 2) await settle();
		const refused = await ask(third).timeout(3000).catch(() => ({ status: 'still waiting', body: {} }));
		assert.equal(refused.status, 429, JSON.stringify(refused.body));
		assert.match(refused.body.message, /busy/i);
		waiting.forEach((release) => release());
		for (const res of await Promise.all(running)) assert.equal(res.status, 200);
	} finally {
		globalThis.fetch = fetchStub;
		waiting.forEach((release) => release());
	}
	assert.equal((await ask(third)).status, 200, 'a finished question frees its place');
});

test('messages share one limit across socket and HTTP, per user', async () => {
	const [sender, other] = [await member(C.other), await member(C.other)];
	const socket = await connect(sender);
	for (let i = 0; i < 2; i += 1) {
		assert.equal((await socket.send(SOCKET_EVENTS.MESSAGE_SEND, { message: 'hi' })).success, true);
		assert.equal((await post(sender)).status, 201);
	}
	assertLimited(await post(sender));
	const reply = await socket.send(SOCKET_EVENTS.MESSAGE_SEND, { message: 'hi' });
	assert.equal(reply.error.code, 'RATE_LIMIT_EXCEEDED');
	assert.match(reply.error.message, /try again in/i);
	assert.equal((await post(other)).status, 201);
});

test('uploads and reprocessing are limited per user', async () => {
	const [uploader, other] = [await member(C.other), await member(C.other)];
	const upload = (who) => request(app).post(`/api/v1/groups/${who.groupId}/documents`).set(auth(who));
	// No file is attached: the request is refused further on, which still counts as an attempt.
	assert.notEqual((await upload(uploader)).status, 429);
	assert.notEqual((await upload(uploader)).status, 429);
	assertLimited(await upload(uploader));
	assertLimited(await request(app).post('/api/v1/documents/0123456789abcdef01234567/reprocess').set(auth(uploader)));
	assert.notEqual((await upload(other)).status, 429);
});

test('group creation is limited per user', async () => {
	const create = (who) => request(app).post('/api/v1/groups').set(auth(who)).send({ name: `G${++count}` });
	// The owner used one of 3 when the company was set up.
	assert.equal((await create(C.ai)).status, 201);
	assert.equal((await create(C.ai)).status, 201);
	assertLimited(await create(C.ai));
	assert.equal((await create(C.busy)).status, 201);
});

test('login counts failures per account and address, with a higher limit per account', async () => {
	const login = (loginId, password) => request(app).post('/api/v1/auth/login').send({ orgSlug: C.other.slug, loginId, password });
	// Successful logins are not counted.
	for (let i = 0; i < 12; i += 1) assert.equal((await login('owner', PASSWORD)).status, 200);
	for (let i = 0; i < 10; i += 1) assert.equal((await login('owner', 'wrong-password')).status, 401);
	assertLimited(await login(' OWNER ', 'wrong-password'));
	assert.equal((await login('member1', 'wrong-password')).status, 401, 'other accounts are not blocked');

	// Other addresses may still try, until the account's own limit of 14 failures.
	app.set('trust proxy', 1);
	try {
		const from = (ip) => login('owner', 'wrong-password').set('X-Forwarded-For', ip);
		for (let i = 0; i < 4; i += 1) assert.equal((await from('203.0.113.2')).status, 401);
		assertLimited(await from('203.0.113.3'));
	} finally {
		app.set('trust proxy', false);
	}
});

test('X-Forwarded-For is ignored unless proxy hops are configured', async () => {
	const { trustProxyHops } = await import('../src/config/limits.js');
	assert.equal(app.get('trust proxy fn')('10.0.0.1', 0), false);
	assert.deepEqual(['2', undefined, 'true', '-1', '1.5'].map((value) => trustProxyHops(value)), [2, 0, 0, 0, 0]);
});
