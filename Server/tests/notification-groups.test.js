// What people who are not, or no longer, in a group learn about it: from notifications, the browse list and replies to company admins.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import request from 'supertest';
import { io as connectClient } from 'socket.io-client';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Group from '../src/models/Group.js';
import GroupMember from '../src/models/GroupMember.js';
import { initializeSocketServer } from '../src/socket/index.js';
import notificationService from '../src/services/notification.service.js';

const PASSWORD = 'correct-horse-1';
const AI = { workspaceDomain: 'general', persona: 'mentor', additionalInstructions: 'SECRET-INSTRUCTIONS' };
const auth = (user) => ({ Authorization: `Bearer ${user.token}` });
const api = (method, path, user, body) => request(app)[method](`/api/v1${path}`).set(auth(user)).send(body);
let app;
let server;
let io;
let owner;
let count = 0;
const clients = [];

before(async () => {
	app = await startTestEnv();
	server = createServer(app);
	io = await initializeSocketServer(server);
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const res = await request(app).post('/api/v1/auth/signup-company').send({ companyName: 'acme', slug: 'acme', ownerName: 'Owner', loginId: 'owner', password: PASSWORD });
	owner = { id: res.body.data.user.id, token: res.body.data.token, orgId: res.body.data.organization.id };
});

after(async () => {
	clients.forEach((socket) => socket.disconnect());
	await io.close();
	await stopTestEnv();
});

async function employee(orgRole) {
	const loginId = `person${++count}`;
	const made = await api('post', '/org/users', owner, { name: loginId, loginId, ...(orgRole && { orgRole }) });
	assert.equal(made.status, 201, JSON.stringify(made.body));
	const first = await request(app).post('/api/v1/auth/login').send({ orgSlug: 'acme', loginId, password: made.body.data.temporaryPassword });
	const changed = await api('post', '/auth/change-password', first.body.data, { currentPassword: made.body.data.temporaryPassword, newPassword: PASSWORD });
	return { id: made.body.data.user.id, token: changed.body.data.token };
}

async function newGroup(...members) {
	const res = await api('post', '/groups', owner, { name: 'Old name', description: 'Old description', visibility: 'org', aiConfiguration: AI });
	assert.equal(res.status, 201, JSON.stringify(res.body));
	const { id } = res.body.data.group;
	for (const { id: userId } of members) assert.equal((await api('post', `/groups/${id}/members`, owner, { userId })).status, 201);
	return id;
}

async function listen(user) {
	const socket = connectClient(`http://127.0.0.1:${server.address().port}`, { auth: { token: user.token }, transports: ['websocket'], reconnection: false, forceNew: true });
	clients.push(socket);
	await once(socket, 'connect');
	return socket;
}

const notify = (user, groupId, extra) => notificationService.createNotification({
	orgId: owner.orgId, recipientId: user.id, groupId, category: 'chat', type: 'MENTION', title: 'You were mentioned', message: 'Owner mentioned you.',
	target: { type: 'message', tab: 'chat', groupId }, ...extra,
});
const newSettings = (groupId) => Group.updateOne({ _id: groupId, orgId: owner.orgId }, { $set: { name: 'SECRET-NAME', description: 'SECRET-DESCRIPTION', 'aiConfiguration.additionalInstructions': 'SECRET-NEW' } });

// Each way a notification can reach a person, as [name, what was sent].
async function everyRoute(user, groupId) {
	const socket = await listen(user);
	const live = (event) => once(socket, event, { signal: AbortSignal.timeout(5000) }).then(([payload]) => payload);
	const [fresh] = await Promise.all([live('notification:new'), notify(user, groupId, { deduplicationKey: `again-${user.id}` })]);
	const [updated] = await Promise.all([live('notification:updated'), notify(user, groupId, { deduplicationKey: `again-${user.id}` })]);
	const list = await api('get', '/notifications', user);
	const [{ id }] = list.body.data.notifications;
	const read = await api('patch', `/notifications/${id}/read`, user);
	const shown = [['live, new', fresh], ['live, updated', updated], ...list.body.data.notifications.map((item) => ['list', item]), ['read', read.body.data.notification]];
	const others = [];
	for (const [method, path, body] of [['get', '/notifications/unread-count'], ['get', '/notifications/preferences'], ['patch', '/notifications/preferences', { browser: true }],
		['patch', '/notifications/read-all'], ['delete', `/notifications/${id}`]]) {
		const res = await api(method, path, user, body);
		assert.ok(res.status < 300, `${method} ${path}: ${res.status}`);
		others.push([`${method} ${path}`, res.body]);
	}
	return { shown, others };
}

test('a removed or banned member gets no group details from any notification route', async () => {
	const [removed, banned] = [await employee(), await employee()];
	const groupId = await newGroup(removed, banned);
	for (const user of [removed, banned]) await notify(user, groupId); // from the time they were members
	assert.equal((await api('delete', `/groups/${groupId}/members/${removed.id}`, owner)).status, 204);
	await GroupMember.updateOne({ orgId: owner.orgId, group: groupId, user: banned.id }, { $set: { banned: true } });
	await newSettings(groupId);

	for (const user of [removed, banned]) {
		const { shown, others } = await everyRoute(user, groupId);
		assert.ok(shown.length >= 5);
		for (const [route, notification] of shown) {
			assert.equal(notification.group, null, route);
			assert.equal(notification.target.groupId, null, route);
		}
		for (const [route, sent] of [...shown, ...others]) assert.doesNotMatch(JSON.stringify(sent), /SECRET/, route);
	}
});

test('a member gets the group\'s id and current name, and nothing else of it', async () => {
	const member = await employee();
	const [groupId, otherId] = [await newGroup(member), await newGroup(member)];
	await api('delete', `/groups/${otherId}/members/${member.id}`, owner);
	await notify(member, otherId); // being in one group says nothing about another
	await newSettings(groupId);
	const { shown } = await everyRoute(member, groupId);
	const own = shown.filter(([, { group }]) => group);
	assert.ok(own.length >= 4);
	for (const [route, notification] of own) {
		assert.deepEqual(notification.group, { id: groupId, name: 'SECRET-NAME' }, route);
		assert.equal(notification.target.groupId, groupId, route);
	}
	assert.ok(shown.some(([route, { group }]) => route === 'list' && group === null));
});

test('the browse list and replies to a company admin outside the group hold no AI settings', async () => {
	const admin = await employee('org_admin');
	const member = await employee();
	const groupId = await newGroup(member);
	const browse = await api('get', '/groups/browse', admin);
	const found = browse.body.data.groups.find(({ id }) => id === groupId);
	assert.equal(found.description, 'Old description'); // the client shows it before joining
	assert.doesNotMatch(JSON.stringify(browse.body), /aiConfiguration|SECRET-INSTRUCTIONS/);

	await newSettings(groupId);
	const transfer = await api('post', `/groups/${groupId}/transfer-ownership`, admin, { userId: member.id });
	const archive = await api('post', `/groups/${groupId}/archive`, admin);
	assert.deepEqual(transfer.body.data.group, { id: groupId, ownerId: member.id, archived: false });
	assert.deepEqual(archive.body.data.group, { id: groupId, ownerId: member.id, archived: true });
});

test('a member still gets the AI settings with the group itself', async () => {
	const member = await employee();
	const groupId = await newGroup(member);
	const res = await api('get', `/groups/${groupId}`, member);
	assert.equal(res.body.data.group.aiConfiguration.additionalInstructions, 'SECRET-INSTRUCTIONS');
});
