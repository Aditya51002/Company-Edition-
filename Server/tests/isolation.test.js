import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';

// Imported after the env is configured by the helper (static imports of models are env-independent).
import Document from '../src/models/Document.js';
import Group from '../src/models/Group.js';
import Notification from '../src/models/Notification.js';
import Organization from '../src/models/Organization.js';
import User from '../src/models/User.js';
import { hashPassword, invalidateOrganizationCache } from '../src/services/auth.service.js';
import groupService from '../src/services/group.service.js';
import messageService from '../src/services/message.services.js';
import { createPresenceService } from '../src/services/presence.services.js';
import { registerConnectionHandlers } from '../src/socket/index.js';
import { SOCKET_EVENTS } from '../src/utils/socket.utils.js';

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
const PASSWORD = 'correct-horse-1';
const GENERIC_LOGIN_ERROR = 'Invalid workspace, login ID or password';

let app;
const A = {};
const B = {};

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function seedCompany(target, slug) {
	const signup = await request(app).post('/api/v1/auth/signup-company').send({
		companyName: `Company ${slug}`,
		slug,
		ownerName: `Person ${slug} owner`,
		loginId: 'owner',
		email: `owner@${slug}.test`,
		password: PASSWORD,
	});
	assert.equal(signup.status, 201, JSON.stringify(signup.body));
	target.slug = slug;
	target.orgId = signup.body.data.organization.id;
	target.ownerId = signup.body.data.user.id;
	target.ownerToken = signup.body.data.token;

	const employee = await User.create({
		orgId: target.orgId,
		loginId: 'employee',
		name: `Person ${slug} employee`,
		passwordHash: await hashPassword(PASSWORD),
	});
	target.employeeId = employee._id.toString();
	const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: slug, loginId: 'employee', password: PASSWORD });
	assert.equal(login.status, 200, JSON.stringify(login.body));
	target.employeeToken = login.body.data.token;

	const group = await request(app).post('/api/v1/groups').set(auth(target.ownerToken)).send({ name: `${slug} group`, visibility: 'org' });
	assert.equal(group.status, 201, JSON.stringify(group.body));
	target.groupId = group.body.data.group.id;

	const added = await request(app)
		.post(`/api/v1/groups/${target.groupId}/members`)
		.set(auth(target.ownerToken))
		.send({ userId: target.employeeId });
	assert.equal(added.status, 201, JSON.stringify(added.body));

	const document = await Document.create({
		orgId: target.orgId,
		group: target.groupId,
		uploadedBy: target.ownerId,
		name: 'secret.pdf',
		originalName: 'secret.pdf',
		mimeType: 'application/pdf',
		size: 10,
		storage: { provider: 'imagekit', key: `key-${slug}`, url: `https://ik.imagekit.io/x/${slug}.pdf` },
		processingStatus: 'ready',
	});
	target.documentId = document._id.toString();

	const notification = await Notification.create({
		orgId: target.orgId,
		recipient: target.ownerId,
		type: 'SYSTEM',
		title: 'Hello',
		message: `For ${slug} only`,
	});
	target.notificationId = notification._id.toString();
}

before(async () => {
	app = await startTestEnv();
	await seedCompany(A, 'company-a');
	await seedCompany(B, 'company-b');
});

after(stopTestEnv);

describe('1. company A cannot reach company B resources (404, never 403)', () => {
	const cases = () => [
		['GET', `/api/v1/groups/${B.groupId}`],
		['GET', `/api/v1/groups/${B.groupId}/members`],
		['GET', `/api/v1/groups/${B.groupId}/messages`],
		['POST', `/api/v1/groups/${B.groupId}/messages`, { message: 'hi' }],
		['GET', `/api/v1/groups/${B.groupId}/documents`],
		['GET', `/api/v1/documents/${B.documentId}`],
		['GET', `/api/v1/groups/${B.groupId}/ai/configuration`],
		['POST', `/api/v1/groups/${B.groupId}/ai/configure`, { aiConfiguration: { persona: 'x' } }],
		['POST', `/api/v1/groups/${B.groupId}/join`],
		['POST', `/api/v1/groups/${B.groupId}/members`, { userId: A.employeeId }],
		['POST', '/api/v1/ai/ask', { groupId: B.groupId, question: 'what is secret?' }],
		['DELETE', `/api/v1/documents/${B.documentId}`],
		['POST', `/api/v1/documents/${B.documentId}/reprocess`],
	];

	for (const role of ['employeeToken', 'ownerToken']) {
		test(`as A ${role.replace('Token', '')}`, async () => {
			for (const [method, path, body] of cases()) {
				const res = await request(app)[method.toLowerCase()](path).set(auth(A[role])).send(body);
				assert.equal(res.status, 404, `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
			}
			assert.ok(await Document.exists({ orgId: B.orgId, _id: B.documentId }), 'B document must survive');
			assert.equal(aiCalls.some((call) => call.body.groupId === B.groupId), false, 'no ai-service call for B');
		});
	}
});

test('2. adding a user from company B to a company A group returns 404', async () => {
	const res = await request(app).post(`/api/v1/groups/${A.groupId}/members`).set(auth(A.ownerToken)).send({ userId: B.employeeId });
	assert.equal(res.status, 404);
});

test('3. user search never returns company B users', async () => {
	const res = await request(app).get('/api/v1/auth/users/search').query({ q: 'Person' }).set(auth(A.ownerToken));
	assert.equal(res.status, 200);
	const ids = res.body.data.users.map((user) => user.id);
	assert.deepEqual(ids, [A.employeeId]);
	assert.equal(res.body.data.users[0].loginId, 'employee');

	const withForeignGroup = await request(app).get('/api/v1/auth/users/search').query({ q: 'Person', groupId: B.groupId }).set(auth(A.ownerToken));
	assert.equal(withForeignGroup.status, 404);
});

describe('4. sockets', () => {
	function fakeIo() {
		const emits = [];
		let onConnection;
		return {
			emits,
			on: (event, fn) => { if (event === 'connection') onConnection = fn; },
			to: (room) => ({ emit: (event, data) => emits.push({ room, event, data }) }),
			connect: (socket) => onConnection(socket),
		};
	}

	function fakeSocket(user) {
		const handlers = {};
		const rooms = new Set();
		return {
			id: `socket-${user._id}`,
			user,
			rooms,
			handlers,
			join: (room) => [].concat(room).forEach((r) => rooms.add(r)),
			leave: (room) => rooms.delete(room),
			on: (event, fn) => { handlers[event] = fn; },
			emit() {},
			to: () => ({ emit() {} }),
		};
	}

	const emitWithAck = (socket, event, payload) => new Promise((resolve) => socket.handlers[event](payload, resolve));

	test('group:join on a foreign group is refused and presence never crosses companies', async () => {
		const io = fakeIo();
		registerConnectionHandlers(io, {
			groups: groupService,
			messages: messageService,
			presence: createPresenceService({ logger: silentLogger }),
			ai: { ask: async () => {} },
			logger: silentLogger,
		});
		const socketA = fakeSocket(await User.findOne({ _id: A.employeeId, orgId: A.orgId }));
		const socketB = fakeSocket(await User.findOne({ _id: B.employeeId, orgId: B.orgId }));
		io.connect(socketA);
		io.connect(socketB);

		assert.ok(socketA.rooms.has(`org:${A.orgId}`));
		assert.ok(socketA.rooms.has(`user:${A.employeeId}`));

		const refused = await emitWithAck(socketA, SOCKET_EVENTS.GROUP_JOIN, { groupId: B.groupId });
		assert.equal(refused.success, false);
		assert.equal(refused.error.code, 'NOT_FOUND');
		assert.equal(socketA.rooms.has(`group:${B.groupId}`), false);

		const accepted = await emitWithAck(socketA, SOCKET_EVENTS.GROUP_JOIN, { groupId: A.groupId });
		assert.equal(accepted.success, true);
		assert.ok(socketA.rooms.has(`group:${A.groupId}`));

		const presence = io.emits.filter((e) => e.event === SOCKET_EVENTS.PRESENCE_UPDATE);
		assert.ok(presence.length >= 2);
		for (const emit of presence) {
			assert.ok(emit.room.startsWith('org:'), `presence must target a company room, got ${emit.room}`);
			const userOrg = emit.data.user.id === B.employeeId ? B.orgId : A.orgId;
			assert.equal(emit.room, `org:${userOrg}`);
		}
		const reachingA = presence.filter((e) => socketA.rooms.has(e.room));
		assert.equal(reachingA.some((e) => e.data.user.id === B.employeeId), false);

		const foreignSend = await emitWithAck(socketA, SOCKET_EVENTS.MESSAGE_SEND, { groupId: B.groupId, message: 'leak' });
		assert.equal(foreignSend.success, false);
		assert.equal(foreignSend.error.code, 'NOT_FOUND');
	});
});

test('5. notifications of company B cannot be listed, read or deleted from A', async () => {
	const list = await request(app).get('/api/v1/notifications').set(auth(A.ownerToken));
	assert.equal(list.status, 200);
	assert.equal(list.body.data.notifications.some((n) => n.id === B.notificationId), false);

	const read = await request(app).patch(`/api/v1/notifications/${B.notificationId}/read`).set(auth(A.ownerToken));
	assert.equal(read.status, 404);
	const del = await request(app).delete(`/api/v1/notifications/${B.notificationId}`).set(auth(A.ownerToken));
	assert.equal(del.status, 404);
	assert.equal((await Notification.findOne({ orgId: B.orgId, _id: B.notificationId })).status, 'UNREAD');
});

test('6. identical AI configurations in two companies produce different PromptTemplates', async () => {
	const aiConfiguration = { workspaceDomain: 'legal', persona: 'analyst', additionalInstructions: 'same everywhere' };
	for (const company of [A, B]) {
		const res = await request(app).post(`/api/v1/groups/${company.groupId}/ai/configure`).set(auth(company.ownerToken)).send({ aiConfiguration });
		assert.equal(res.status, 200, JSON.stringify(res.body));
	}
	const [groupA, groupB] = await Promise.all([
		Group.findOne({ orgId: A.orgId, _id: A.groupId }),
		Group.findOne({ orgId: B.orgId, _id: B.groupId }),
	]);
	assert.ok(groupA.promptTemplate && groupB.promptTemplate);
	assert.notEqual(groupA.promptTemplate.toString(), groupB.promptTemplate.toString());
});

test('7. logging in with A slug and a B-only login ID gives the generic 401', async () => {
	await User.create({ orgId: B.orgId, loginId: 'only-in-b', name: 'B only', passwordHash: await hashPassword(PASSWORD) });
	const attempts = [
		{ orgSlug: A.slug, loginId: 'only-in-b', password: PASSWORD },
		{ orgSlug: A.slug, loginId: 'employee', password: 'wrong-password' },
		{ orgSlug: 'no-such-company', loginId: 'employee', password: PASSWORD },
	];
	for (const body of attempts) {
		const res = await request(app).post('/api/v1/auth/login').send(body);
		assert.equal(res.status, 401, JSON.stringify(body));
		assert.equal(res.body.message, GENERIC_LOGIN_ERROR);
	}
});

test('8. tokens of a suspended company get 401', async () => {
	await Organization.updateOne({ _id: B.orgId }, { status: 'suspended' });
	invalidateOrganizationCache(B.orgId);
	try {
		const res = await request(app).get('/api/v1/auth/me').set(auth(B.ownerToken));
		assert.equal(res.status, 401);
		const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: B.slug, loginId: 'owner', password: PASSWORD });
		assert.equal(login.status, 401);
	} finally {
		await Organization.updateOne({ _id: B.orgId }, { status: 'active' });
		invalidateOrganizationCache(B.orgId);
	}
	assert.equal((await request(app).get('/api/v1/auth/me').set(auth(B.ownerToken))).status, 200);
});

test('9. a tenant-model query without orgId throws', async () => {
	await assert.rejects(Group.find({}), /Tenant query without orgId/);
	await assert.rejects(User.findById(A.ownerId), /Tenant query without orgId/);
	await assert.rejects(Document.countDocuments({ group: A.groupId }), /Tenant query without orgId/);
	assert.equal(await Group.countDocuments({ orgId: A.orgId }), 2); // A's group + #General
});

describe('company happy paths', () => {
	test('employees see their company groups and can chat and ask AI; orgId goes to the ai-service', async () => {
		const groups = await request(app).get('/api/v1/groups').set(auth(A.employeeToken));
		assert.equal(groups.status, 200);
		assert.deepEqual(groups.body.data.groups.map((g) => g.id), [A.groupId]);
		assert.equal(groups.body.data.groups[0].memberCount, 2);
		assert.equal(groups.body.data.groups[0].documentCount, 1);

		const sent = await request(app).post(`/api/v1/groups/${A.groupId}/messages`).set(auth(A.employeeToken)).send({ message: 'hello team' });
		assert.equal(sent.status, 201, JSON.stringify(sent.body));

		// The event bus carries orgId, so the async notification lands in the sender's company.
		let delivered = null;
		for (let i = 0; i < 50 && !delivered; i += 1) {
			delivered = await Notification.findOne({ orgId: A.orgId, recipient: A.ownerId, 'data.messageId': sent.body.data.message.id });
			if (!delivered) await new Promise((resolve) => setTimeout(resolve, 20));
		}
		assert.ok(delivered, 'message notification should be created in company A');

		aiCalls.length = 0;
		const ask = await request(app).post('/api/v1/ai/ask').set(auth(A.employeeToken)).send({ groupId: A.groupId, question: 'summary?' });
		assert.equal(ask.status, 200, JSON.stringify(ask.body));
		const askCall = aiCalls.find((call) => call.path === '/ask');
		assert.equal(askCall.body.orgId, A.orgId);
		assert.equal(askCall.body.groupId, A.groupId);
	});

	test('discover lists only org-visible groups of the same company', async () => {
		const extra = await request(app).post('/api/v1/groups').set(auth(A.ownerToken)).send({ name: 'Company-wide', visibility: 'org' });
		const priv = await request(app).post('/api/v1/groups').set(auth(A.ownerToken)).send({ name: 'Secret', visibility: 'private' });
		const browse = await request(app).get('/api/v1/groups/browse').set(auth(A.employeeToken));
		const discovered = browse.body.data.groups;
		assert.ok(discovered.some((g) => g.id === extra.body.data.group.id));
		assert.equal(discovered.some((g) => g.id === priv.body.data.group.id), false);
		assert.ok(discovered.every((g) => g.visibility === 'org'));
		assert.equal(discovered.some((g) => g.id === B.groupId), false);
		assert.equal((await request(app).post(`/api/v1/groups/${priv.body.data.group.id}/join`).set(auth(A.employeeToken))).status, 403);
		assert.equal((await request(app).post(`/api/v1/groups/${extra.body.data.group.id}/join`).set(auth(A.employeeToken))).status, 201);
	});

	test('employees cannot create groups when the company disables it', async () => {
		await Organization.updateOne({ _id: A.orgId }, { 'settings.allowEmployeeGroupCreation': false });
		invalidateOrganizationCache(A.orgId);
		try {
			const res = await request(app).post('/api/v1/groups').set(auth(A.employeeToken)).send({ name: 'Nope', visibility: 'private' });
			assert.equal(res.status, 403);
		} finally {
			await Organization.updateOne({ _id: A.orgId }, { 'settings.allowEmployeeGroupCreation': true });
			invalidateOrganizationCache(A.orgId);
		}
	});
});

describe('signup, password change and logout', () => {
	test('signup rejects taken and reserved workspace URLs', async () => {
		const base = { companyName: 'X', ownerName: 'X', loginId: 'boss', password: PASSWORD };
		assert.equal((await request(app).post('/api/v1/auth/signup-company').send({ ...base, slug: A.slug })).status, 409);
		assert.equal((await request(app).post('/api/v1/auth/signup-company').send({ ...base, slug: 'admin' })).status, 400);
		assert.equal((await request(app).post('/api/v1/auth/signup-company').send({ ...base, slug: 'ok-slug', password: 'short' })).status, 400);
		assert.equal((await request(app).post('/api/v1/auth/register').send(base)).status, 404);
	});

	test('a temporary password blocks everything but change-password, me and logout', async () => {
		await User.create({ orgId: A.orgId, loginId: 'newbie', name: 'Newbie', passwordHash: await hashPassword(PASSWORD), mustChangePassword: true });
		const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: A.slug, loginId: 'newbie', password: PASSWORD });
		const oldToken = login.body.data.token;
		assert.equal(login.body.data.user.mustChangePassword, true);

		const blocked = await request(app).get('/api/v1/groups').set(auth(oldToken));
		assert.equal(blocked.status, 403);
		assert.equal(blocked.body.error.code, 'PASSWORD_CHANGE_REQUIRED');
		assert.equal((await request(app).get('/api/v1/auth/me').set(auth(oldToken))).status, 200);

		const wrong = await request(app).post('/api/v1/auth/change-password').set(auth(oldToken)).send({ currentPassword: 'nope-nope', newPassword: 'brand-new-pass' });
		assert.equal(wrong.status, 400);
		const changed = await request(app).post('/api/v1/auth/change-password').set(auth(oldToken)).send({ currentPassword: PASSWORD, newPassword: 'brand-new-pass' });
		assert.equal(changed.status, 200, JSON.stringify(changed.body));

		assert.equal((await request(app).get('/api/v1/auth/me').set(auth(oldToken))).status, 401);
		assert.equal((await request(app).get('/api/v1/groups').set(auth(changed.body.data.token))).status, 200);
	});

	test('logout revokes the token', async () => {
		const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: A.slug, loginId: 'employee', password: PASSWORD });
		const token = login.body.data.token;
		assert.equal((await request(app).post('/api/v1/auth/logout').set(auth(token))).status, 200);
		assert.equal((await request(app).get('/api/v1/auth/me').set(auth(token))).status, 401);
		const relogin = await request(app).post('/api/v1/auth/login').send({ orgSlug: A.slug, loginId: 'employee', password: PASSWORD });
		A.employeeToken = relogin.body.data.token;
	});
});

test('group DTO ids are hex strings, never serialized Buffers', async () => {
	const res = await request(app).get('/api/v1/groups').set(auth(A.ownerToken));
	for (const group of res.body.data.groups) {
		for (const key of ['id', 'ownerId', 'departmentId']) {
			if (group[key] !== null) assert.match(String(group[key]), /^[0-9a-f]{24}$/, `${key}: ${JSON.stringify(group[key])}`);
		}
	}
	assert.ok(res.body.data.groups.some((g) => g.departmentId), 'at least one department group (#General) is checked');
});
