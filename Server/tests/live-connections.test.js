// Real Socket.IO connections: after each change, the old connection must receive no new group message.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { io as connectClient } from 'socket.io-client';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';

import Organization from '../src/models/Organization.js';
import { initializeSocketServer } from '../src/socket/index.js';

const PASSWORD = 'correct-horse-1';
const NEW_PASSWORD = 'correct-horse-2';
const auth = (user) => ({ Authorization: `Bearer ${user.token}` });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clients = [];
let app;
let server;
let io;
let url;
let owner;
let count = 0;

async function signup(slug) {
	const res = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Owner', loginId: 'owner', password: PASSWORD });
	assert.equal(res.status, 201, JSON.stringify(res.body));
	return { token: res.body.data.token, id: res.body.data.user.id, orgId: res.body.data.organization.id, slug };
}

async function login(company, loginId, password) {
	const res = await request(app).post('/api/v1/auth/login').send({ orgSlug: company.slug, loginId, password });
	assert.equal(res.status, 200, JSON.stringify(res.body));
	return res.body.data.token;
}

// A new employee who has already replaced the temporary password.
async function employee(company = owner) {
	const loginId = `person${++count}`;
	const created = await request(app).post('/api/v1/org/users').set(auth(company)).send({ name: loginId, loginId });
	assert.equal(created.status, 201, JSON.stringify(created.body));
	const temporary = await login(company, loginId, created.body.data.temporaryPassword);
	const changed = await request(app).post('/api/v1/auth/change-password').set(auth({ token: temporary }))
		.send({ currentPassword: created.body.data.temporaryPassword, newPassword: PASSWORD });
	return { id: created.body.data.user.id, loginId, token: changed.body.data.token };
}

async function newGroup(...members) {
	const res = await request(app).post('/api/v1/groups').set(auth(owner)).send({ name: `G${++count}` });
	const groupId = res.body.data.group.id;
	for (const member of members) {
		await request(app).post(`/api/v1/groups/${groupId}/members`).set(auth(owner)).send({ userId: member.id });
	}
	return groupId;
}

// One browser tab: a connection that records what it receives.
async function connect(user, ...groupIds) {
	const socket = connectClient(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false, forceNew: true });
	clients.push(socket);
	const tab = { socket, messages: [], revoked: [], removed: [], ai: [], emit: (event, data) => socket.timeout(3000).emitWithAck(event, data) };
	socket.on('new-message', (message) => tab.messages.push(message.message));
	socket.on('session:revoked', (payload) => tab.revoked.push(payload.reason));
	socket.on('ai:setting', (payload) => tab.ai.push(payload.enabled));
	socket.on('group:removed', (payload) => tab.removed.push(payload));
	await new Promise((resolve, reject) => {
		socket.once('connect', resolve);
		socket.once('connect_error', reject);
	});
	for (const groupId of groupIds) assert.equal((await tab.emit('group:join', { groupId })).success, true);
	return tab;
}

// The watcher sends a message and gets it back; the tabs under test get the time to receive it too.
async function post(watcher, groupId) {
	const text = `message ${++count}`;
	assert.equal((await watcher.emit('message:send', { groupId, message: text })).success, true);
	await sleep(150);
	assert.ok(watcher.messages.includes(text), 'the control connection received nothing');
	return text;
}

before(async () => {
	app = await startTestEnv();
	server = createServer(app);
	io = initializeSocketServer(server);
	await new Promise((resolve) => server.listen(0, resolve));
	url = `http://localhost:${server.address().port}`;
	owner = await signup('live-a');
});
after(async () => {
	clients.forEach((socket) => socket.disconnect());
	await new Promise((resolve) => io.close(resolve));
	await stopTestEnv();
});

test('leaving a group removes every tab of that person', { timeout: 30_000 }, async () => {
	const person = await employee();
	const groupId = await newGroup(person);
	const [watcher, first, second] = [await connect(owner, groupId), await connect(person, groupId), await connect(person, groupId)];
	const earlier = await post(watcher, groupId);
	assert.ok(first.messages.includes(earlier), 'the tab received before leaving');
	assert.equal((await request(app).post(`/api/v1/groups/${groupId}/leave`).set(auth(person))).status, 204);
	const text = await post(watcher, groupId);
	for (const tab of [first, second]) {
		assert.ok(!tab.messages.includes(text));
		assert.deepEqual(tab.removed, [{ groupId, reason: 'left' }]);
	}
});

test('removal from a department removes its members from the group, but not the group owner', { timeout: 30_000 }, async () => {
	const person = await employee();
	const created = await request(app).post('/api/v1/org/departments').set(auth(owner)).send({ name: 'Sales' });
	const department = created.body.data.department;
	const members = `/api/v1/org/departments/${department._id || department.id}/members`;
	assert.equal((await request(app).post(members).set(auth(owner)).send({ userIds: [person.id, owner.id] })).status, 200);
	const groupId = department.defaultGroupId;
	const [ownerTab, tab, other] = [await connect(owner, groupId), await connect(person, groupId), await connect(person, groupId)];
	assert.equal((await request(app).delete(members).set(auth(owner)).send({ userIds: [person.id, owner.id] })).status, 200);
	const text = await post(ownerTab, groupId); // the owner is still a member and still connected
	assert.ok(!tab.messages.includes(text));
	assert.ok(!other.messages.includes(text));
	assert.equal(tab.removed.length, 1);
	assert.equal(ownerTab.removed.length, 0);
});

test('moving an employee to another department removes them from the old group', { timeout: 30_000 }, async () => {
	const person = await employee();
	const make = async (name) => (await request(app).post('/api/v1/org/departments').set(auth(owner)).send({ name })).body.data.department;
	const [from, to] = [await make('Design'), await make('Support')];
	const move = (department) => request(app).patch(`/api/v1/org/users/${person.id}`).set(auth(owner)).send({ departmentIds: [department._id || department.id] });
	assert.equal((await move(from)).status, 200);
	const [watcher, tab] = [await connect(owner, from.defaultGroupId), await connect(person, from.defaultGroupId)];
	assert.equal((await move(to)).status, 200);
	const text = await post(watcher, from.defaultGroupId);
	assert.ok(!tab.messages.includes(text));
});

test('archiving a department closes its group for everyone connected', { timeout: 30_000 }, async () => {
	const created = await request(app).post('/api/v1/org/departments').set(auth(owner)).send({ name: 'Old' });
	const department = created.body.data.department;
	const tab = await connect(owner, department.defaultGroupId);
	assert.equal((await request(app).delete(`/api/v1/org/departments/${department._id || department.id}`).set(auth(owner))).status, 200);
	await sleep(150);
	assert.equal((await io.in(`group:${department.defaultGroupId}`).fetchSockets()).length, 0);
	assert.equal(tab.removed.length, 1);
});

for (const [action, reason, change] of [
	['logging out', 'logged_out', (person) => request(app).post('/api/v1/auth/logout').set(auth(person))],
	['changing the password', 'password_changed', (person) => request(app).post('/api/v1/auth/change-password').set(auth(person)).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })],
]) {
	test(`${action} closes every live connection of that person`, { timeout: 30_000 }, async () => {
		const person = await employee();
		const groupId = await newGroup(person);
		const [watcher, first, second] = [await connect(owner, groupId), await connect(person, groupId), await connect(person, groupId)];
		const res = await change(person);
		assert.equal(res.status, 200);
		const text = await post(watcher, groupId);
		for (const tab of [first, second]) {
			assert.ok(!tab.messages.includes(text));
			assert.equal(tab.socket.connected, false);
			assert.deepEqual(tab.revoked, [reason]);
		}
		assert.deepEqual(watcher.revoked, [], 'other people stay connected');
		if (reason === 'password_changed') {
			const again = await connect({ token: res.body.data.token }, groupId);
			assert.ok(again.socket.connected);
			const next = await post(watcher, groupId);
			assert.ok(again.messages.includes(next), 'the new token receives');
		}
	});
}

const tokenExpiringIn = (person, seconds) => {
	const claims = jwt.decode(person.token);
	return jwt.sign({ ...claims, exp: Math.floor(Date.now() / 1000) + seconds }, process.env.JWT_SECRET);
};

test('a connection is closed when its login token expires', { timeout: 30_000 }, async () => {
	const person = await employee();
	const groupId = await newGroup(person);
	const watcher = await connect(owner, groupId);
	const tab = await connect({ token: tokenExpiringIn(person, 2) }, groupId);
	// Far longer than the biggest delay a JavaScript timer can hold.
	const longLived = await connect({ token: tokenExpiringIn(person, 60 * 24 * 60 * 60) }, groupId);
	await sleep(2500);
	const text = await post(watcher, groupId);
	assert.equal(tab.socket.connected, false);
	assert.deepEqual(tab.revoked, ['expired']);
	assert.ok(!tab.messages.includes(text));
	assert.ok(longLived.socket.connected && longLived.messages.includes(text));
});

test('everyone in the company sees the AI setting, on connecting and when it changes', { timeout: 30_000 }, async () => {
	const [company, other] = [await signup('live-ai'), await signup('live-ai-other')];
	const [first, outsider] = [await connect(company), await connect(other)];
	const turn = (aiEnabled) => request(app).patch('/api/v1/org').set(auth(company)).send({ settings: { aiEnabled } });
	assert.equal((await turn(false)).status, 200);
	const later = await connect(company);
	assert.equal((await turn(true)).status, 200);
	await sleep(150);
	assert.deepEqual(first.ai, [true, false, true]);
	assert.deepEqual(later.ai, [false, true]);
	assert.deepEqual(outsider.ai, [true]);
});

test('a suspended company cannot use an open connection', { timeout: 30_000 }, async () => {
	const company = await signup('live-suspended');
	const created = await request(app).post('/api/v1/groups').set(auth(company)).send({ name: 'Team' });
	const groupId = created.body.data.group.id;
	const tab = await connect(company);
	await Organization.updateOne({ _id: company.orgId }, { status: 'suspended' });
	for (const [event, data] of [
		['group:join', { groupId }],
		['message:send', { groupId, message: 'hi' }],
		['ai:ask', { groupId, question: 'What is in the plan?' }],
	]) {
		const reply = await tab.emit(event, data);
		assert.equal(reply.error?.code, 'UNAUTHORIZED', event);
	}
});
