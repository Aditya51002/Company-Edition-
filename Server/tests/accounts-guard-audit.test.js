import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';

import { assertJwtSecret } from '../src/config/jwt.js';
import { getAllowedOrigins } from '../src/config/socket.js';
import AuditLog from '../src/models/AuditLog.js';
import Document from '../src/models/Document.js';
import User from '../src/models/User.js';
import { startTemporaryPasswordClock } from '../src/services/auth.service.js';
import { registerConnectionHandlers } from '../src/socket/index.js';
import { AuthorizationError } from '../src/utils/AppError.js';
import { SOCKET_EVENTS } from '../src/utils/socket.utils.js';
import storageProvider from '../src/providers/storage/storage.provider.js';

const SERVER = fileURLToPath(new URL('..', import.meta.url));
const PASSWORD = 'correct-horse-1';
const DAY = 24 * 60 * 60 * 1000;
const EXPIRED = 'Your temporary password has expired. Ask an admin for a new one';
const COMMON = /too common/;
const A = {};
let app;

before(async () => {
	app = await startTestEnv();
	const res = await request(app).post('/api/v1/auth/signup-company').send({ companyName: 'acc', slug: 'acc-co', ownerName: 'Owner', loginId: 'owner', password: PASSWORD });
	A.token = res.body.data.token;
	A.userId = res.body.data.user.id;
	A.orgId = res.body.data.organization.id;
});
after(stopTestEnv);

const auth = (token = A.token) => ({ Authorization: `Bearer ${token}` });
const login = (loginId, password, orgSlug = 'acc-co') => request(app).post('/api/v1/auth/login').send({ orgSlug, loginId, password });
const newUser = async (loginId, fields = {}) => {
	const res = await request(app).post('/api/v1/org/users').set(auth()).send({ name: loginId, loginId, ...fields });
	assert.equal(res.status, 201, res.text);
	return { id: res.body.data.user.id, temporaryPassword: res.body.data.temporaryPassword };
};
const change = (token, currentPassword, newPassword) => request(app).post('/api/v1/auth/change-password').set(auth(token)).send({ currentPassword, newPassword });
const stored = (id) => User.findOne({ _id: id, orgId: A.orgId }).select('+passwordHash').lean();
const setUser = (id, fields) => User.updateOne({ _id: id, orgId: A.orgId }, { $set: fields });
// A user who has already chosen their own password.
const member = async (loginId) => {
	const user = await newUser(loginId);
	const first = await login(loginId, user.temporaryPassword);
	const changed = await change(first.body.data.token, user.temporaryPassword, `${loginId}-own-pass-1`);
	return { id: user.id, token: changed.body.data.token };
};

// Audit writes do not hold up the request, so wait for them.
const audited = async (action, count = 1) => {
	for (let i = 0; i < 100; i += 1) {
		const entries = await AuditLog.find({ orgId: A.orgId, action }).sort({ createdAt: 1, _id: 1 }).lean();
		if (entries.length >= count) return entries;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	return assert.fail(`no ${action} audit entry`);
};

test('queries without a company are refused, including aggregate, distinct and bulkWrite', async () => {
	const orgId = new mongoose.Types.ObjectId(A.orgId);
	const refused = /without orgId/;
	await assert.rejects(User.find({}), refused);
	await assert.rejects(User.find({ orgId: undefined }), refused);
	await assert.rejects(User.find({ _id: { $in: [A.userId] } }), refused);
	for (const loose of [{ $ne: null }, { $exists: true }, { $nin: [] }]) await assert.rejects(User.find({ orgId: loose }), refused);
	assert.ok((await User.find({ orgId: { $in: [orgId] } })).length);
	await assert.rejects(User.estimatedDocumentCount(), refused);
	await assert.rejects(User.distinct('loginId'), refused);
	await assert.rejects(User.aggregate([{ $count: 'n' }]), refused);
	await assert.rejects(User.aggregate([{ $sort: { name: 1 } }, { $match: { orgId } }]), refused);
	await assert.rejects(User.aggregate([{ $match: { orgId } }, { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'x' } }]), /\$lookup/);
	const nested = { from: 'users', localField: '_id', foreignField: '_id', as: 'x' };
	await assert.rejects(User.aggregate([{ $match: { orgId } }, { $facet: { all: [{ $lookup: nested }] } }]), /\$lookup/);
	await assert.rejects(User.aggregate([{ $match: { orgId } }, { $out: 'copy' }]), /\$out/);
	await assert.rejects(User.bulkWrite([{ updateOne: { filter: { _id: A.userId }, update: { bio: 'x' } } }]), refused);
	await assert.rejects(User.bulkWrite([{ deleteMany: { filter: {} } }]), refused);
	await assert.rejects(User.bulkWrite([{ insertOne: { document: { loginId: 'nobody' } } }]), refused);

	assert.ok((await User.distinct('loginId', { orgId })).includes('owner'));
	assert.equal((await User.aggregate([{ $match: { orgId } }, { $count: 'n' }]))[0].n >= 1, true);
	assert.equal((await User.bulkWrite([{ updateOne: { filter: { orgId, _id: A.userId }, update: { bio: 'x' } } }])).matchedCount, 1);
});

test('the company guard is on in production', () => {
	const code = `const { default: User } = await import('./src/models/User.js');
		await User.find({}).then(() => 'ran', (e) => e.message).then(console.log); process.exit(0);`;
	const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: SERVER, env: { ...process.env, NODE_ENV: 'production' }, encoding: 'utf8', timeout: 8000 });
	assert.match(run.stdout, /without orgId/);
});

function connect(user, groups) {
	const handlers = {};
	const rooms = new Set();
	const events = [];
	let connected = true;
	const socket = {
		id: 's', user, rooms, join: (names) => [names].flat().forEach((name) => rooms.add(name)), leave: (name) => rooms.delete(name),
		emit: (event, data) => events.push({ event, data }), on: (event, fn) => { handlers[event] = fn; }, to: () => ({ emit() {} }),
		disconnect: () => { connected = false; },
	};
	let onConnection;
	const quiet = { info() {}, warn() {}, error() {}, debug() {} };
	registerConnectionHandlers(
		{ on: (_event, fn) => { onConnection = fn; }, to: () => ({ emit() {} }) },
		{ groups, messages: {}, presence: { markConnected: () => ({}), markDisconnected: () => ({}) }, logger: quiet },
	);
	onConnection(socket);
	return { handlers, rooms, events, isConnected: () => connected };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test('a join is undone when access ends while joining', async () => {
	let checks = 0;
	const groups = { verifyMemberAccess: async () => { checks += 1; if (checks > 1) throw new AuthorizationError('removed'); return { role: 'member' }; } };
	const tab = connect(await User.findOne({ _id: A.userId, orgId: A.orgId }), groups);
	const groupId = new mongoose.Types.ObjectId().toString();
	let reply;
	await tab.handlers[SOCKET_EVENTS.GROUP_JOIN]({ groupId }, (value) => { reply = value; });
	assert.equal(reply.success, false);
	assert.equal(tab.rooms.has(`group:${groupId}`), false);
});

test('a connection is dropped when access ended just before it joined its rooms', async () => {
	const live = await member('leaving');
	const load = () => User.findOne({ _id: live.id, orgId: A.orgId });
	const before = await load();
	await setUser(live.id, { tokenVersion: before.tokenVersion + 1 });
	const stale = connect(before, {});
	await settle();
	assert.equal(stale.isConnected(), false);
	assert.ok(stale.events.some((e) => e.event === 'session:revoked'));
	const fresh = connect(await load(), {});
	await settle();
	assert.equal(fresh.isConnected(), true);
});

test('common passwords are refused, and older weak ones still sign in', async () => {
	const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: 'w', slug: 'weak-co', ownerName: 'O', loginId: 'owner', password: 'Password123' });
	assert.equal(signup.status, 400);
	assert.match(signup.body.message, COMMON);
	const provisioned = await request(app).post('/api/v1/org/users').set(auth()).send({ name: 'n', loginId: 'common', tempPassword: 'qwerty123' });
	assert.match(provisioned.body.message, COMMON);
	const who = await member('chooser');
	assert.match((await change(who.token, 'chooser-own-pass-1', 'iloveyou1')).body.message, COMMON);
	await setUser(who.id, { passwordHash: await bcrypt.hash('password123', 10) });
	assert.equal((await login('chooser', 'password123')).status, 200);
});

test('a temporary password stops working after 7 days', async () => {
	const user = await newUser('temp');
	const left = (await stored(user.id)).tempPasswordExpiresAt - Date.now();
	assert.ok(left > 7 * DAY - 60_000 && left <= 7 * DAY, 'set for 7 days');
	const session = (await login('temp', user.temporaryPassword)).body.data.token;

	await setUser(user.id, { tempPasswordExpiresAt: new Date(Date.now() - 1000) });
	const expired = await login('temp', user.temporaryPassword);
	assert.equal(expired.status, 401);
	assert.equal(expired.body.message, EXPIRED);
	assert.equal((await login('temp', 'wrong-guess-1')).body.message, 'Invalid workspace, login ID or password');
	assert.equal((await change(session, user.temporaryPassword, 'brand-new-pass-1')).body.message, EXPIRED);

	const reset = await request(app).post(`/api/v1/org/users/${user.id}/reset-password`).set(auth());
	const again = await login('temp', reset.body.data.temporaryPassword);
	assert.equal(again.status, 200);
	await change(again.body.data.token, reset.body.data.temporaryPassword, 'brand-new-pass-1');
	assert.equal((await stored(user.id)).tempPasswordExpiresAt, null);
});

test('temporary passwords from before this change get 7 days from the first start', async () => {
	const user = await newUser('older');
	await setUser(user.id, { tempPasswordExpiresAt: null });
	assert.equal((await login('older', user.temporaryPassword)).status, 200);
	await startTemporaryPasswordClock();
	const expiry = (await stored(user.id)).tempPasswordExpiresAt;
	assert.ok(expiry - Date.now() > 6 * DAY);
	await startTemporaryPasswordClock();
	assert.equal(+(await stored(user.id)).tempPasswordExpiresAt, +expiry, 'a second start does not extend it');

	// Nobody can reset an owner, so an owner's password never gets a deadline.
	await setUser(A.userId, { mustChangePassword: true });
	await startTemporaryPasswordClock();
	const owner = await stored(A.userId);
	await setUser(A.userId, { mustChangePassword: false });
	assert.equal(owner.tempPasswordExpiresAt, null);
});

test('ownership cannot pass to someone still on a temporary password', async () => {
	const user = await newUser('heir');
	const res = await request(app).post('/api/v1/org/transfer-ownership').set(auth()).send({ userId: user.id });
	assert.equal(res.status, 400);
	assert.match(res.body.message, /own password/);
});

test('sign-ins, failed sign-ins, password changes and sign-outs are audited', async () => {
	const who = await member('audited');
	const signedIn = (await audited('auth.login')).find((e) => String(e.actorId) === who.id);
	assert.ok(signedIn && signedIn.ip);
	assert.ok((await audited('auth.password_changed')).some((e) => String(e.actorId) === who.id));

	const count = () => AuditLog.countDocuments({ orgId: A.orgId, action: 'auth.login_failed' });
	const earlier = await count();
	const known = await login('audited', 'SecretGuess-42');
	const unknown = await login('TypedPasswordHere-9', 'SecretGuess-43');
	const nowhere = await login('audited', 'SecretGuess-44', 'no-such-company');
	for (const res of [unknown, nowhere]) assert.deepEqual([res.status, res.body], [known.status, known.body]);
	const failed = (await audited('auth.login_failed', earlier + 2)).slice(-2);
	assert.deepEqual(failed.map((e) => [String(e.targetId), e.meta.reason]), [[who.id, 'wrong_password'], ['null', 'unknown_account']]);
	const everything = JSON.stringify(await AuditLog.find({ orgId: A.orgId }).lean());
	assert.doesNotMatch(everything, /SecretGuess|typedpasswordhere|own-pass|correct-horse/i);
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal(await count(), earlier + 2, 'nothing for a company that does not exist');

	await request(app).post('/api/v1/auth/logout').set(auth((await login('audited', 'audited-own-pass-1')).body.data.token));
	assert.ok((await audited('auth.logout')).some((e) => String(e.actorId) === who.id));
});

test('adding members, group ownership transfer and document deletion are audited', async () => {
	const originalDeleteFile = storageProvider.deleteFile;
	storageProvider.deleteFile = async () => {};
	try {
	const added = await member('added');
	const joiner = await member('joiner');
	const groupId = (await request(app).post('/api/v1/groups').set(auth()).send({ name: 'Open', visibility: 'org' })).body.data.group.id;
	await request(app).post(`/api/v1/groups/${groupId}/members`).set(auth()).send({ userId: added.id });
	await request(app).post(`/api/v1/groups/${groupId}/join`).set(auth(joiner.token));
	const doc = await Document.create({
		orgId: A.orgId, group: groupId, uploadedBy: A.userId, name: 'plan.md', originalName: 'plan.md', mimeType: 'text/markdown', size: 1,
		storage: { provider: 'imagekit', key: 'k', url: 'https://ik.imagekit.io/x/plan.md' },
	});
	assert.equal((await request(app).delete(`/api/v1/documents/${doc._id}`).set(auth())).status, 200);
	assert.equal((await request(app).post(`/api/v1/groups/${groupId}/transfer-ownership`).set(auth()).send({ userId: added.id })).status, 200);

	const one = async (action) => (await audited(action)).find((e) => e.targetId === (action === 'document.deleted' ? String(doc._id) : groupId));
	assert.equal((await one('group.member_added')).meta.userId, added.id);
	assert.equal(String((await one('group.member_joined')).actorId), joiner.id);
	assert.deepEqual((await one('document.deleted')).meta, { name: 'plan.md', groupId });
	assert.equal((await one('group.ownership_transferred')).meta.to, added.id);
	} finally {
		storageProvider.deleteFile = originalDeleteFile;
	}
});

test('the server refuses a short or example JWT_SECRET', () => {
	for (const value of [undefined, '', 'x'.repeat(31), 'your-super-secret-jwt-key', 'replace-with-at-least-32-random-characters']) assert.throws(() => assertJwtSecret(value), /JWT_SECRET/);
	assert.doesNotThrow(() => assertJwtSecret('x'.repeat(32)));
	const run = spawnSync(process.execPath, ['server.js'], {
		cwd: SERVER, encoding: 'utf8', timeout: 8000,
		env: { ...process.env, JWT_SECRET: 'short-secret-value', AI_SERVICE_TOKEN: 't', MONGODB_URI: 'mongodb://127.0.0.1:1/x?serverSelectionTimeoutMS=500' },
	});
	assert.equal(run.status, 1);
	assert.match(run.stderr, /JWT_SECRET must be at least 32 characters/);
	assert.doesNotMatch(run.stdout + run.stderr, /short-secret-value/);
});

test('tokens signed with another algorithm are refused', async () => {
	const claims = jwt.decode(A.token);
	const other = jwt.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS384' });
	assert.equal((await request(app).get('/api/v1/auth/me').set(auth(other))).status, 401);
	assert.equal((await request(app).get('/api/v1/auth/me').set(auth())).status, 200);
});

test('localhost is allowed only outside production', () => {
	const before = process.env.NODE_ENV;
	try {
		process.env.NODE_ENV = 'production';
		assert.deepEqual(getAllowedOrigins('https://app.example.com/'), ['https://app.example.com']);
		assert.deepEqual(getAllowedOrigins(''), []);
		process.env.NODE_ENV = 'development';
		assert.ok(getAllowedOrigins('https://app.example.com').includes('http://localhost:5173'));
	} finally {
		process.env.NODE_ENV = before;
	}
});
