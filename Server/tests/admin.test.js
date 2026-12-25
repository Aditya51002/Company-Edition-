import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import AuditLog from '../src/models/AuditLog.js';
import Group from '../src/models/Group.js';
import GroupMember from '../src/models/GroupMember.js';
import User from '../src/models/User.js';
import groupService from '../src/services/group.service.js';
import messageService from '../src/services/message.services.js';
import { registerChatSocketHandlers } from '../src/socket/chat.socket.js';
import { SOCKET_EVENTS } from '../src/utils/socket.utils.js';

// The guard refuses a query without a company, so lookups by id alone say so.
const ANY_COMPANY = { skipOrgFilter: true };

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
const SLUG = 'acme';
const PASSWORD = 'owner-password-1';
const auth = (token) => ({ Authorization: `Bearer ${token}` });

let app;
const tokens = {};
const ids = {};
const issuedPasswords = [];
const consoleLines = [];
const originalConsole = {};

// Creates a user through the admin API, signs in with the temporary password and sets a real one.
async function provision(creatorToken, { loginId, orgRole = 'employee', name = loginId }) {
	const createdRes = await request(app).post('/api/v1/org/users').set(auth(creatorToken)).send({ name, loginId, orgRole });
	assert.equal(createdRes.status, 201, JSON.stringify(createdRes.body));
	const { user, temporaryPassword } = createdRes.body.data;
	issuedPasswords.push(temporaryPassword);
	assert.equal(temporaryPassword.length, 12);
	assert.equal(user.mustChangePassword, true);

	const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: SLUG, loginId, password: temporaryPassword });
	assert.equal(login.status, 200);
	const changed = await request(app)
		.post('/api/v1/auth/change-password')
		.set(auth(login.body.data.token))
		.send({ currentPassword: temporaryPassword, newPassword: `${loginId}-final-pass` });
	assert.equal(changed.status, 200, JSON.stringify(changed.body));
	return { id: user.id, token: changed.body.data.token };
}

const signIn = async (loginId, password = `${loginId}-final-pass`) =>
	request(app).post('/api/v1/auth/login').send({ orgSlug: SLUG, loginId, password });

before(async () => {
	app = await startTestEnv();
	for (const level of ['info', 'warn', 'error', 'log']) {
		originalConsole[level] = console[level];
		console[level] = (...args) => consoleLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
	}

	const signup = await request(app).post('/api/v1/auth/signup-company').send({
		companyName: 'Acme', slug: SLUG, ownerName: 'Olivia Owner', loginId: 'olivia', password: PASSWORD,
	});
	assert.equal(signup.status, 201);
	tokens.org_owner = signup.body.data.token;
	ids.org_owner = signup.body.data.user.id;

	for (const [role, loginId] of [['org_admin', 'adam'], ['dept_manager', 'mona'], ['employee', 'eve']]) {
		const { id, token } = await provision(tokens.org_owner, { loginId, orgRole: role });
		tokens[role] = token;
		ids[role] = id;
	}
});

after(async () => {
	Object.assign(console, originalConsole);
	await stopTestEnv();
});

describe('permission matrix on /org endpoints', () => {
	const ROLES = ['org_owner', 'org_admin', 'dept_manager', 'employee'];
	let counter = 0;
	const fresh = async () => (await provision(tokens.org_owner, { loginId: `target${(counter += 1)}` })).id;

	const endpoints = [
		{ name: 'GET /org', allowed: ROLES, call: (t) => request(app).get('/api/v1/org').set(auth(t)) },
		{ name: 'PATCH /org', allowed: ['org_owner', 'org_admin'], call: (t) => request(app).patch('/api/v1/org').set(auth(t)).send({ name: 'Acme' }) },
		{ name: 'GET /org/users', allowed: ['org_owner', 'org_admin'], call: (t) => request(app).get('/api/v1/org/users').set(auth(t)) },
		{ name: 'POST /org/users', allowed: ['org_owner', 'org_admin'], call: (t) => request(app).post('/api/v1/org/users').set(auth(t)).send({ name: 'N', loginId: `new${(counter += 1)}` }) },
		{ name: 'GET /org/users/:id', allowed: ['org_owner', 'org_admin'], call: (t) => request(app).get(`/api/v1/org/users/${ids.employee}`).set(auth(t)) },
		{ name: 'PATCH /org/users/:id', allowed: ['org_owner', 'org_admin'], call: (t) => request(app).patch(`/api/v1/org/users/${ids.employee}`).set(auth(t)).send({ name: 'Eve' }) },
		{ name: 'POST reset-password', allowed: ['org_owner', 'org_admin'], call: async (t) => request(app).post(`/api/v1/org/users/${await fresh()}/reset-password`).set(auth(t)) },
		{ name: 'POST deactivate', allowed: ['org_owner', 'org_admin'], call: async (t) => request(app).post(`/api/v1/org/users/${await fresh()}/deactivate`).set(auth(t)) },
		{ name: 'POST reactivate', allowed: ['org_owner', 'org_admin'], call: async (t) => request(app).post(`/api/v1/org/users/${await fresh()}/reactivate`).set(auth(t)) },
		// A random id: owners get past the permission check (404), everyone else is stopped by it (403).
		{ name: 'POST /org/transfer-ownership', allowed: ['org_owner'], call: (t) => request(app).post('/api/v1/org/transfer-ownership').set(auth(t)).send({ userId: new mongoose.Types.ObjectId().toString() }) },
		{ name: 'GET /org/audit-log', allowed: ['org_owner', 'org_admin'], call: (t) => request(app).get('/api/v1/org/audit-log').set(auth(t)) },
	];

	for (const endpoint of endpoints) {
		test(endpoint.name, async () => {
			for (const role of ROLES) {
				const res = await endpoint.call(tokens[role]);
				if (endpoint.allowed.includes(role)) {
					assert.ok(res.status < 500 && res.status !== 403 && res.status !== 401, `${role}: ${res.status} ${JSON.stringify(res.body)}`);
				} else {
					assert.equal(res.status, 403, `${role} should be denied`);
				}
			}
		});
	}
});

describe('rank rule', () => {
	test('an org_admin cannot edit, reset or deactivate the owner or another admin', async () => {
		const { id: otherAdmin } = await provision(tokens.org_owner, { loginId: 'adele', orgRole: 'org_admin' });
		for (const target of [ids.org_owner, otherAdmin, ids.org_admin]) {
			const calls = [
				request(app).patch(`/api/v1/org/users/${target}`).set(auth(tokens.org_admin)).send({ name: 'x' }),
				request(app).post(`/api/v1/org/users/${target}/reset-password`).set(auth(tokens.org_admin)),
				request(app).post(`/api/v1/org/users/${target}/deactivate`).set(auth(tokens.org_admin)),
			];
			for (const res of await Promise.all(calls)) assert.equal(res.status, 403, JSON.stringify(res.body));
		}
	});

	test('nobody can assign org_owner through PATCH or create, and admins cannot mint admins', async () => {
		const promote = await request(app).patch(`/api/v1/org/users/${ids.employee}`).set(auth(tokens.org_owner)).send({ orgRole: 'org_owner' });
		assert.equal(promote.status, 403);
		const mintOwner = await request(app).post('/api/v1/org/users').set(auth(tokens.org_owner)).send({ name: 'X', loginId: 'x-owner', orgRole: 'org_owner' });
		assert.equal(mintOwner.status, 403);
		const mintAdmin = await request(app).post('/api/v1/org/users').set(auth(tokens.org_admin)).send({ name: 'X', loginId: 'x-admin', orgRole: 'org_admin' });
		assert.equal(mintAdmin.status, 403);
		const selfPromote = await request(app).patch(`/api/v1/org/users/${ids.org_admin}`).set(auth(tokens.org_admin)).send({ orgRole: 'org_owner' });
		assert.equal(selfPromote.status, 403);
	});

	test('the owner cannot be deactivated, not even by themselves', async () => {
		const res = await request(app).post(`/api/v1/org/users/${ids.org_owner}/deactivate`).set(auth(tokens.org_owner));
		assert.equal(res.status, 403);
	});
});

describe('session revocation', () => {
	test('after a password reset the old token gets 401 and the temporary password forces a change', async () => {
		const { id, token } = await provision(tokens.org_owner, { loginId: 'reset-me' });
		const reset = await request(app).post(`/api/v1/org/users/${id}/reset-password`).set(auth(tokens.org_admin));
		assert.equal(reset.status, 200);
		issuedPasswords.push(reset.body.data.temporaryPassword);
		assert.equal((await request(app).get('/api/v1/auth/me').set(auth(token))).status, 401);

		const login = await signIn('reset-me', reset.body.data.temporaryPassword);
		const blocked = await request(app).get('/api/v1/groups').set(auth(login.body.data.token));
		assert.equal(blocked.status, 403);
		assert.equal(blocked.body.error.code, 'PASSWORD_CHANGE_REQUIRED');
	});

	test('after deactivation the old token gets 401 and sign-in fails with the generic message', async () => {
		const { id, token } = await provision(tokens.org_owner, { loginId: 'leaver' });
		assert.equal((await request(app).post(`/api/v1/org/users/${id}/deactivate`).set(auth(tokens.org_admin))).status, 200);
		assert.equal((await request(app).get('/api/v1/auth/me').set(auth(token))).status, 401);
		const login = await signIn('leaver');
		assert.equal(login.status, 401);
		assert.equal(login.body.message, 'Invalid workspace, login ID or password');

		assert.equal((await request(app).post(`/api/v1/org/users/${id}/reactivate`).set(auth(tokens.org_admin))).status, 200);
		assert.equal((await signIn('leaver')).status, 200);
	});

	test('a role change ends the user’s current token', async () => {
		const { id, token } = await provision(tokens.org_owner, { loginId: 'promoted' });
		const res = await request(app).patch(`/api/v1/org/users/${id}`).set(auth(tokens.org_owner)).send({ orgRole: 'dept_manager' });
		assert.equal(res.status, 200);
		assert.equal(res.body.data.user.orgRole, 'dept_manager');
		assert.equal((await request(app).get('/api/v1/auth/me').set(auth(token))).status, 401);
		assert.equal((await AuditLog.countDocuments({ orgId: (await User.findOne({ _id: id }).setOptions(ANY_COMPANY)).orgId, action: 'user.role_changed', targetId: id })), 1);
	});

	test('a deactivated user is refused on socket events', async () => {
		const { id } = await provision(tokens.org_owner, { loginId: 'socket-user' });
		const user = await User.findOne({ _id: id }).setOptions(ANY_COMPANY);
		const handlers = {};
		registerChatSocketHandlers({
			io: { to: () => ({ emit() {} }) },
			socket: { id: 's', user, on: (event, fn) => { handlers[event] = fn; }, emit() {}, join() {}, leave() {} },
			groupService,
			messageService,
			presenceService: {},
			logger: silentLogger,
		});
		await request(app).post(`/api/v1/org/users/${id}/deactivate`).set(auth(tokens.org_owner));
		const ack = await new Promise((resolve) => handlers[SOCKET_EVENTS.GROUP_JOIN]({ groupId: new mongoose.Types.ObjectId().toString() }, resolve));
		assert.equal(ack.success, false);
		assert.equal(ack.error.code, 'UNAUTHORIZED');
	});
});

describe('temporary passwords', () => {
	test('returned once, never readable afterwards, never in the audit log or logs', async () => {
		const res = await request(app).post('/api/v1/org/users').set(auth(tokens.org_owner)).send({ name: 'Set', loginId: 'set-pass', tempPassword: 'chosen-by-admin-1' });
		assert.equal(res.status, 201);
		assert.equal(res.body.data.temporaryPassword, 'chosen-by-admin-1');
		issuedPasswords.push('chosen-by-admin-1');

		const fetched = await request(app).get(`/api/v1/org/users/${res.body.data.user.id}`).set(auth(tokens.org_owner));
		assert.equal(JSON.stringify(fetched.body).includes('chosen-by-admin-1'), false);
		assert.equal(fetched.body.data.user.passwordHash, undefined);

	});

	test('audit log lists entries newest first', async () => {
		const res = await request(app).get('/api/v1/org/audit-log').set(auth(tokens.org_admin));
		const times = res.body.data.entries.map((entry) => new Date(entry.createdAt).getTime());
		assert.deepEqual(times, [...times].sort((a, b) => b - a));
		assert.ok(res.body.data.entries.some((entry) => entry.action === 'user.created'));
	});
});

describe('groups and deactivation', () => {
	const createGroup = async (token, name) => (await request(app).post('/api/v1/groups').set(auth(token)).send({ name, visibility: 'org' })).body.data.group.id;
	const addMember = (token, groupId, userId, role) => request(app).post(`/api/v1/groups/${groupId}/members`).set(auth(token)).send({ userId, role });
	const ownerOf = async (groupId) => (await GroupMember.findOne({ group: groupId, role: 'owner' }).setOptions(ANY_COMPANY)).user.toString();

	test('deactivation hands groups to the earliest group admin, else to the acting admin', async () => {
		const leaver = await provision(tokens.org_owner, { loginId: 'group-owner' });
		const withAdmin = await createGroup(leaver.token, 'Has admin');
		const lonely = await createGroup(leaver.token, 'No admin');
		assert.equal((await addMember(leaver.token, withAdmin, ids.employee, 'admin')).status, 201);

		assert.equal((await request(app).post(`/api/v1/org/users/${leaver.id}/deactivate`).set(auth(tokens.org_admin))).status, 200);
		assert.equal(await ownerOf(withAdmin), ids.employee);
		assert.equal(await ownerOf(lonely), ids.org_admin);
		assert.equal((await Group.findOne({ _id: lonely }).setOptions(ANY_COMPANY)).owner.toString(), ids.org_admin);

		const members = await request(app).get(`/api/v1/groups/${withAdmin}/members`).set(auth(tokens.employee));
		assert.ok(members.body.data.members.some((m) => m.user.name === 'group-owner (deactivated)'));
	});

	test('remove member, archive and transfer follow group and company roles', async () => {
		const groupId = await createGroup(tokens.employee, 'Team');
		const { id: helper } = await provision(tokens.org_owner, { loginId: 'helper' });
		const helperToken = (await signIn('helper')).body.data.token;
		await addMember(tokens.employee, groupId, helper, 'admin');
		await addMember(tokens.employee, groupId, ids.dept_manager, 'admin');
		await addMember(tokens.employee, groupId, ids.org_owner, 'member');

		const removeAs = (token, userId) => request(app).delete(`/api/v1/groups/${groupId}/members/${userId}`).set(auth(token));
		assert.equal((await removeAs(helperToken, ids.dept_manager)).status, 403, 'group admins cannot remove admins');
		assert.equal((await removeAs(helperToken, ids.employee)).status, 409, 'nobody removes the owner');
		assert.equal((await removeAs(helperToken, ids.org_owner)).status, 204);
		assert.equal((await removeAs(tokens.org_admin, ids.dept_manager)).status, 204, 'company admins need no membership');
		assert.equal(await GroupMember.exists({ group: groupId, user: ids.dept_manager }).setOptions(ANY_COMPANY), null);

		const transferToOutsider = await request(app).post(`/api/v1/groups/${groupId}/transfer-ownership`).set(auth(tokens.employee)).send({ userId: ids.org_admin });
		assert.equal(transferToOutsider.status, 400);
		const transfer = await request(app).post(`/api/v1/groups/${groupId}/transfer-ownership`).set(auth(tokens.employee)).send({ userId: helper });
		assert.equal(transfer.status, 200);
		assert.equal(await ownerOf(groupId), helper);

		assert.equal((await request(app).post(`/api/v1/groups/${groupId}/archive`).set(auth(tokens.employee))).status, 403, 'former owner is only an admin now');
		assert.equal((await request(app).post(`/api/v1/groups/${groupId}/archive`).set(auth(tokens.org_admin))).status, 200);
		assert.equal((await request(app).get(`/api/v1/groups/${groupId}`).set(auth(helperToken))).status, 404);
	});
});

test('ownership transfer swaps owner and admin and ends both sessions', async () => {
	const res = await request(app).post('/api/v1/org/transfer-ownership').set(auth(tokens.org_owner)).send({ userId: ids.org_admin });
	assert.equal(res.status, 200, JSON.stringify(res.body));
	assert.equal((await request(app).get('/api/v1/auth/me').set(auth(tokens.org_owner))).status, 401);
	const newOwner = await signIn('adam');
	assert.equal(newOwner.body.data.user.orgRole, 'org_owner');
	const oldOwner = await signIn('olivia', PASSWORD);
	assert.equal(oldOwner.body.data.user.orgRole, 'org_admin');
	const org = await request(app).get('/api/v1/org').set(auth(newOwner.body.data.token));
	assert.equal(org.status, 200);
});

// Last, so it covers every temporary password issued and every log line written by this file.
test('no temporary password ever reaches the audit log or the logger', async () => {
	const auditDump = JSON.stringify(await AuditLog.find({ }).setOptions(ANY_COMPANY).lean());
	const logDump = consoleLines.join('\n');
	assert.ok(issuedPasswords.length > 5);
	assert.ok(consoleLines.length > 0, 'the console spy must have captured log output');
	for (const password of issuedPasswords) {
		assert.equal(auditDump.includes(password), false, 'audit log leaks a temporary password');
		assert.equal(logDump.includes(password), false, 'logger leaks a temporary password');
	}
});
