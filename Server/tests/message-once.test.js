import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { io as connectClient } from 'socket.io-client';
import request from 'supertest';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Message from '../src/models/Message.js';
import Notification from '../src/models/Notification.js';
import eventBus from '../src/services/eventBus.service.js';
import { createMessageService } from '../src/services/message.services.js';
import { initializeSocketServer } from '../src/socket/index.js';

const PASSWORD = 'correct-horse-1';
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

const auth = (who) => ({ Authorization: `Bearer ${who.token}` });
const wait = () => new Promise((resolve) => setTimeout(resolve, 300));

// An owner and one colleague in a group, both signed in.
async function company(slug) {
	const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Owner', loginId: 'owner', password: PASSWORD });
	const owner = { token: signup.body.data.token, id: signup.body.data.user.id };
	const made = await request(app).post('/api/v1/org/users').set(auth(owner)).send({ name: 'Mate', loginId: 'mate' });
	const first = await request(app).post('/api/v1/auth/login').send({ orgSlug: slug, loginId: 'mate', password: made.body.data.temporaryPassword });
	const changed = await request(app).post('/api/v1/auth/change-password').set({ Authorization: `Bearer ${first.body.data.token}` }).send({ currentPassword: made.body.data.temporaryPassword, newPassword: 'mate-own-pass-1' });
	const mate = { token: changed.body.data.token, id: made.body.data.user.id };
	const group = await newGroup(owner, mate, 'team');
	return { orgId: signup.body.data.organization.id, owner, mate, group };
}

async function newGroup(owner, mate, name) {
	const group = (await request(app).post('/api/v1/groups').set(auth(owner)).send({ name, visibility: 'private' })).body.data.group.id;
	await request(app).post(`/api/v1/groups/${group}/members`).set(auth(owner)).send({ userId: mate.id });
	return group;
}

async function socketFor(who, group) {
	const socket = connectClient(url, { auth: { token: who.token }, transports: ['websocket'], reconnection: false });
	sockets.push(socket);
	await once(socket, 'connect');
	const got = [];
	socket.on('new-message', (message) => got.push(message));
	await socket.timeout(2000).emitWithAck('group:join', { groupId: group });
	return { socket, got, send: (body) => socket.timeout(5000).emitWithAck('message:send', { groupId: group, ...body }) };
}

const post = (who, group, body) => request(app).post(`/api/v1/groups/${group}/messages`).set(auth(who)).send(body);
const count = (c, text) => Message.countDocuments({ orgId: c.orgId, message: text });

test('a repeat returns the first message and tells nobody again', async () => {
	const c = await company('once-co');
	const watcher = await socketFor(c.mate, c.group);
	const me = await socketFor(c.owner, c.group);
	const published = [];
	const listen = (payload) => published.push(payload.messageId);
	eventBus.on('MESSAGE_SENT', listen);
	eventBus.on('MENTION_CREATED', listen);
	const body = { message: 'ship it on friday', clientMessageId: 'abcdef-0001', mentions: [{ user: c.mate.id }] };

	const first = await me.send(body);
	const again = await me.send(body);
	const overHttp = await post(c.owner, c.group, { ...body, message: 'edited text, same id' });
	await wait();
	eventBus.off('MESSAGE_SENT', listen);
	eventBus.off('MENTION_CREATED', listen);

	assert.equal(first.success, true, JSON.stringify(first));
	assert.equal(again.data.message.id, first.data.message.id);
	assert.equal(overHttp.status, 200);
	assert.equal(overHttp.body.data.message.id, first.data.message.id);
	assert.equal(overHttp.body.data.message.message, 'ship it on friday');
	assert.equal(await count(c, 'ship it on friday'), 1);
	assert.equal(published.length, 2, 'one sent and one mention event');
	assert.equal(watcher.got.length, 1, 'the group hears it once');
	const told = await Notification.find({ orgId: c.orgId, 'data.messageId': first.data.message.id }).lean();
	assert.equal(told.length, new Set(told.map((n) => `${n.recipient} ${n.type}`)).size, 'nobody is told twice');
	assert.equal(told.length, 2, 'the new message and the mention');
	assert.equal(aiCalls.length, 0);
});

test('two identical sends at the same moment make one message', async () => {
	const c = await company('same-time-co');
	const watcher = await socketFor(c.mate, c.group);
	const me = await socketFor(c.owner, c.group);
	const overSocket = { message: 'twice by socket', clientMessageId: 'abcdef-0002' };
	const bySocket = await Promise.all([me.send(overSocket), me.send(overSocket)]);
	const overHttp = { message: 'twice by http', clientMessageId: 'abcdef-0003' };
	const byHttp = await Promise.all([post(c.owner, c.group, overHttp), post(c.owner, c.group, overHttp)]);
	const mixed = { message: 'once by each', clientMessageId: 'abcdef-0004' };
	const [a, b] = await Promise.all([me.send(mixed), post(c.owner, c.group, mixed)]);
	await wait();

	assert.equal(bySocket[0].data.message.id, bySocket[1].data.message.id);
	assert.equal(byHttp[0].body.data.message.id, byHttp[1].body.data.message.id);
	assert.deepEqual(byHttp.map((r) => r.status).sort(), [200, 201]);
	assert.equal(a.data.message.id, b.body.data.message.id);
	for (const text of ['twice by socket', 'twice by http', 'once by each']) {
		assert.equal(await count(c, text), 1, text);
	}
	assert.equal(watcher.got.filter((m) => m.message === 'twice by socket').length, 1);
	assert.ok(watcher.got.filter((m) => m.message === 'once by each').length <= 1); // HTTP posts are not broadcast
});

test('the same id from another person, group or company is another message', async () => {
	const c = await company('scope-co');
	const other = await company('scope-other-co');
	const second = await newGroup(c.owner, c.mate, 'second');
	const body = { message: 'same words', clientMessageId: 'abcdef-0005' };
	const results = [await post(c.owner, c.group, body), await post(c.mate, c.group, body), await post(c.owner, second, body), await post(other.owner, other.group, body)];
	assert.deepEqual(results.map((r) => r.status), [201, 201, 201, 201]);
	assert.equal(new Set(results.map((r) => r.body.data.message.id)).size, 4);
});

test('messages without an id still repeat, and a bad id is refused', async () => {
	const c = await company('noid-co');
	await post(c.owner, c.group, { message: 'no id' });
	await post(c.owner, c.group, { message: 'no id' });
	assert.equal(await count(c, 'no id'), 2);
	for (const clientMessageId of ['', 'short', 'x'.repeat(65), { $ne: null }, 'has space in it', 12345678]) {
		assert.equal((await post(c.owner, c.group, { message: 'bad id', clientMessageId })).status, 400, String(clientMessageId));
	}
	const index = (await Message.collection.indexes()).find((i) => i.key.clientMessageId);
	assert.equal(index.unique, true);
	assert.deepEqual(Object.keys(index.key), ['orgId', 'group', 'sender', 'clientMessageId']);
	// Even code that skips the lookup cannot store a second copy.
	const service = createMessageService();
	const send = () => service.createUserMessage({ orgId: c.orgId, groupId: c.group, senderId: c.owner.id, message: 'db decides', clientMessageId: 'abcdef-0006' });
	await Promise.all([send(), send(), send(), send(), send()]);
	assert.equal(await count(c, 'db decides'), 1);
	await wait(); // let the notification handlers finish before the database closes
});
