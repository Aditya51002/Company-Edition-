import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { startFakeGateway } from './helpers/fakeGateway.js';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import AuditLog from '../src/models/AuditLog.js';
import { redact } from '../src/utils/redact.js';

const PASSWORD = 'correct-horse-1';
const SECRET = 'made-up-pass-secret-for-the-tests-only';
const TOKEN = 'github_pat_MADE0UP0TOKEN0FOR0TESTS';
const PATH = '/org/integrations/github';
const ROUTES = [['get', PATH], ['put', PATH], ['patch', PATH], ['post', `${PATH}/test`], ['delete', PATH]];
const LIMIT = 100;
process.env.INTEGRATION_LIMIT_PER_MINUTE = String(LIMIT); // the tests share two admins; read when the app is loaded
let app;
let gateway;
let off; // the address of a gateway that is not running
let A;
let B;

const api = (who, method, path, body) => request(app)[method](`/api/v1${path}`).set(who ? { Authorization: `Bearer ${who.token}` } : {}).send(body);
const ok = async (...args) => {
	const res = await api(...args);
	assert.ok(res.status < 300, `${args[2]} ${JSON.stringify(res.body)}`);
	return res.body.data;
};
const login = async (orgSlug, loginId, password) => (await request(app).post('/api/v1/auth/login').send({ orgSlug, loginId, password })).body.data;

async function company(slug) {
	const { body: { data } } = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Asha', loginId: 'owner', password: PASSWORD });
	const owner = { id: data.user.id, token: data.token };
	const person = async (loginId, orgRole) => {
		const made = await ok(owner, 'post', '/org/users', { name: loginId, loginId, orgRole });
		const first = await login(slug, loginId, made.temporaryPassword);
		const { token } = await ok(first, 'post', '/auth/change-password', { currentPassword: made.temporaryPassword, newPassword: `${loginId}-own-pass-1` });
		return { token, id: made.user.id };
	};
	return { owner, orgId: data.organization.id, person, admin: await person('admin', 'org_admin'), manager: await person('manager', 'dept_manager'), ravi: await person('ravi') };
}

const newGroup = async (who, name, visibility = 'private') => (await ok(who, 'post', '/groups', { name, visibility })).group.id;
const connection = async (who) => (await ok(who, 'get', PATH)).connection;
const connect = async (who, repos = ['tea/web', 'tea/app'], token = TOKEN) => ok(who, 'put', PATH, { token, repos, version: (await connection(who)).version });
const audited = async (orgId) => {
	await new Promise((resolve) => { setTimeout(resolve, 100); }); // written beside the reply
	return (await AuditLog.find({ orgId, action: /^integration/ }).sort({ createdAt: 1 }).lean()).map(({ action, actorId, meta }) => [action, String(actorId), meta]);
};
async function everythingStored() {
	const stored = [];
	for (const { name } of await mongoose.connection.db.listCollections().toArray()) stored.push(...await mongoose.connection.db.collection(name).find().toArray());
	return JSON.stringify(stored);
}
// Keeps what is logged while work runs.
async function logged(work) {
	const lines = [];
	const real = { error: console.error, warn: console.warn, info: console.info, log: console.log };
	for (const name of Object.keys(real)) console[name] = (...args) => lines.push(args.map(String).join(' '));
	try { await work(); } finally { Object.assign(console, real); }
	return lines.join('\n');
}

before(async () => {
	app = await startTestEnv();
	gateway = await startFakeGateway(SECRET);
	const stopped = await startFakeGateway(SECRET);
	stopped.stop();
	off = stopped.url;
	A = await company('int-a');
	B = await company('int-b');
});
beforeEach(async () => {
	Object.assign(process.env, { GATEWAY_URL: gateway.url, GATEWAY_PASS_SECRET: SECRET });
	Object.assign(gateway, { calls: [], reply: null });
	gateway.stored.clear();
	await AuditLog.deleteMany({ orgId: { $in: [A.orgId, B.orgId] } });
});
after(async () => {
	gateway.stop();
	await stopTestEnv();
});

test('employees, group owners, managers, and admins who lost the role or the account reach no route', async () => {
	await newGroup(A.ravi, 'Owned by Ravi');
	const removed = await A.person('removed', 'org_admin');
	const gone = await A.person('gone', 'org_admin');
	assert.equal((await api(removed, 'get', PATH)).status, 200);
	assert.equal((await api(gone, 'get', PATH)).status, 200);
	await ok(A.owner, 'patch', `/org/users/${removed.id}`, { orgRole: 'employee' });
	await ok(A.owner, 'post', `/org/users/${gone.id}/deactivate`);
	const removedAgain = await login('int-a', 'removed', 'removed-own-pass-1');
	gateway.calls.length = 0;

	const body = { token: TOKEN, repos: ['tea/web'], version: null, orgRole: 'org_owner', orgId: A.orgId };
	for (const [method, path] of ROUTES) {
		for (const [name, who, status] of [['employee', A.ravi, 403], ['manager', A.manager, 403], ['old login of a removed admin', removed, 401], ['removed admin', removedAgain, 403], ['deactivated admin', gone, 401], ['nobody', null, 401]]) {
			assert.equal((await api(who, method, path, method === 'get' ? undefined : body)).status, status, `${name} ${method}`);
		}
	}
	assert.deepEqual(gateway.calls, []);
	assert.deepEqual(await audited(A.orgId), []);
});

test('an admin connects, changes the repos, tests and disconnects, each with a pass for that action of their own company', async () => {
	gateway.connect(B.orgId, ['coffee/web']);
	assert.deepEqual(await ok(A.admin, 'get', PATH), { available: true, connection: { status: 'not_connected', repos: [], updatedAt: null, version: null }, usage: [] });
	const made = (await ok(A.admin, 'put', PATH, { token: ` ${TOKEN} `, repos: ['Tea/Web', 'tea/app', 'tea/web'], version: null, orgId: B.orgId })).connection;
	assert.deepEqual([made.status, made.repos], ['connected', ['tea/web', 'tea/app']]);
	assert.equal(gateway.stored.get(A.orgId).token, TOKEN);

	const fewer = (await ok(A.owner, 'patch', `${PATH}?orgId=${B.orgId}`, { repos: ['tea/web'], version: made.version, token: 'ghp_ANOTHER0ONE', orgId: B.orgId })).connection;
	assert.deepEqual(fewer.repos, ['tea/web']);
	assert.equal(gateway.stored.get(A.orgId).token, TOKEN); // not asked for again, and not taken
	assert.deepEqual((await ok(A.admin, 'post', `${PATH}/test`)).results, [{ repo: 'tea/web', result: 'works' }]);
	assert.equal((await ok(A.admin, 'delete', PATH, { orgId: B.orgId })).connection.status, 'not_connected');
	await ok(A.admin, 'delete', PATH); // nothing left to remove, so nothing to record
	assert.deepEqual(gateway.stored.get(B.orgId).repos, ['coffee/web']);

	for (const { pass, body } of gateway.calls) {
		const claims = jwt.decode(pass);
		assert.deepEqual(Object.keys(claims).sort(), ['action', 'aud', 'exp', 'iat', 'iss', 'nbf', 'orgId']);
		assert.deepEqual([claims.orgId, claims.aud, claims.exp - claims.iat <= 60], [A.orgId, 'mcp-gateway-connections', true]);
		assert.equal(body?.orgId, undefined);
	}
	assert.deepEqual(await audited(A.orgId), [
		['integration.github_connected', A.admin.id, { repos: ['tea/web', 'tea/app'], previous: [] }],
		['integration.github_repos_changed', A.owner.id, { repos: ['tea/web'], previous: ['tea/web', 'tea/app'] }],
		['integration.github_disconnected', A.admin.id, { repos: ['tea/web'] }],
	]);
	assert.deepEqual(await audited(B.orgId), []);
});

test('wrong input is refused here and never repeated', async () => {
	const good = { token: TOKEN, repos: ['tea/web'], version: null };
	const wrong = [
		{ token: undefined }, { token: '' }, { token: 'my password' }, { token: 'ghp_' }, { token: `ghp_${'x'.repeat(300)}` }, { token: [TOKEN] }, { token: `${TOKEN}\nx` },
		{ repos: undefined }, { repos: [] }, { repos: 'tea/web' }, { repos: [TOKEN] }, { repos: ['https://github.com/tea/web'] }, { repos: ['tea/..'] }, { repos: [null] },
		{ repos: Array.from({ length: 51 }, (_, n) => `tea/r${n}`) }, { version: 'x' }, { version: { $ne: null } },
	];
	for (const change of wrong) {
		const res = await api(A.admin, 'put', PATH, { ...good, ...change });
		assert.equal(res.status, 400, JSON.stringify(change));
		assert.doesNotMatch(res.text, /MADE0UP|my password/);
	}
	assert.deepEqual(gateway.calls, []);
	let res;
	const lines = await logged(async () => {
		res = await request(app).put(`/api/v1${PATH}`).set({ Authorization: `Bearer ${A.admin.token}`, 'Content-Type': 'application/json' }).send(`{"token":"${TOKEN}" oops`);
	});
	assert.equal(res.status, 400);
	assert.doesNotMatch(res.text + lines, /MADE0UP|TOKEN0|oops/);
});

test('the token is in no reply, log, audit entry or database record, also when the gateway sends it back or fails', async () => {
	const replies = [];
	const bad = [
		({ send, body }) => send(400, { error: { code: 'INVALID_INPUT', message: `bad token ${body.token}` } }),
		({ send, body }) => send(500, { error: { code: body.token, message: body.token } }),
		({ send, body }) => send(500, `<html>${body.token}`),
		({ send, body }) => send(200, { status: body.token, repos: [body.token], version: body.token, updatedAt: body.token }),
		({ send, body }) => send(200, { status: 'connected', token: body.token, repos: [body.token, 'tea/web'], version: body.token, updatedAt: body.token, previous: [body.token] }),
		({ send, body }) => send(200, `{"token":"${body.token}"`),
	];
	const lines = await logged(async () => {
		for (const reply of bad) {
			gateway.reply = reply;
			replies.push(await api(A.admin, 'put', PATH, { token: TOKEN, repos: ['tea/web'], version: null }));
		}
		gateway.reply = null;
		replies.push(await api(A.admin, 'put', PATH, { token: TOKEN, repos: ['tea/web'], version: null }), await api(A.admin, 'get', PATH), await api(A.admin, 'get', '/org/audit-log'), await api(A.admin, 'delete', PATH));
	});
	assert.deepEqual(replies.map(({ status }) => status), [400, 503, 503, 503, 200, 503, 200, 200, 200, 200]);
	await audited(A.orgId);
	const everything = JSON.stringify(replies.map(({ body, headers }) => [body, headers])) + lines + await everythingStored();
	assert.doesNotMatch(everything, /MADE0UP0TOKEN/);
	for (const { pass } of gateway.calls) assert.ok(!everything.includes(pass.split('.')[2]));
	for (const token of ['github_pat_11ABC_def', 'ghp_abc123', 'gho_abc123', 'ghu_abc123', 'ghs_abc123', 'ghr_abc123']) assert.equal(redact(`x"${token}" y`), 'x"[redacted]" y');
});

test('a gateway that is off, slow, redirects or answers too much is given up, and a change that may have been made is recorded', async () => {
	const change = { token: TOKEN, repos: ['tea/web'], version: null };
	const fails = async (method, body) => {
		const started = Date.now();
		const res = await api(A.admin, method, PATH, body);
		assert.deepEqual([res.status, res.body.error.code], [503, 'GATEWAY_UNAVAILABLE']);
		assert.ok(Date.now() - started < 13_000);
	};
	let elsewhere = 0;
	gateway.reply = ({ send, route }) => {
		if (route.includes('elsewhere')) elsewhere += 1;
		send(307, '', { Location: '/elsewhere' });
	};
	await fails('put', change);
	assert.equal(elsewhere, 0);
	assert.equal(gateway.calls.length, 1);
	gateway.reply = ({ send }) => send(200, { status: 'connected', repos: ['x'.repeat(70_000)] });
	await fails('get');
	gateway.reply = () => {}; // never answers
	await fails('put', change);
	process.env.GATEWAY_PASS_SECRET = 'another-secret-than-the-one-in-the-gateway';
	await fails('put', change); // refused, so surely not made
	process.env.GATEWAY_PASS_SECRET = SECRET;
	process.env.GATEWAY_URL = off;
	await fails('put', change); // off, so surely not made
	assert.deepEqual(await audited(A.orgId), Array(2).fill(['integration.github_connected', A.admin.id, { repos: ['tea/web'], confirmed: false }]));

	process.env.GATEWAY_URL = '';
	assert.deepEqual(await ok(A.admin, 'get', PATH), { available: false });
	for (const [method, path] of ROUTES.slice(1)) assert.equal((await api(A.admin, method, path, change)).status, 403);
});

test('of two admins who change the connection at the same time, one is told', async () => {
	const { version } = (await connect(A.admin)).connection;
	const both = await Promise.all([api(A.admin, 'patch', PATH, { repos: ['tea/web'], version }), api(A.owner, 'patch', PATH, { repos: ['tea/app'], version })]);
	assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
	const won = both.find(({ status }) => status === 200).body.data.connection;
	assert.deepEqual((await connection(A.owner)).repos, won.repos);
	// A page from before must not bring a connection back.
	await ok(A.admin, 'delete', PATH);
	assert.equal((await api(A.owner, 'put', PATH, { token: TOKEN, repos: ['tea/web'], version: won.version })).status, 409);
	assert.equal((await connection(A.owner)).status, 'not_connected');
	assert.deepEqual((await audited(A.orgId)).map(([action]) => action.split('github_')[1]), ['connected', 'repos_changed', 'disconnected']);
});

test('a group gets only a listed repo, and shows at once when it can no longer be read', async () => {
	const group = await newGroup(A.owner, 'Release');
	const set = (repo) => api(A.owner, 'put', `/groups/${group}/github-repo`, { repo });
	const seen = async () => { const { group: g } = await ok(A.owner, 'get', `/groups/${group}`); return [g.githubRepo, g.githubStatus]; };
	assert.match((await set('tea/web')).body.message, /not connected/);
	await connect(A.admin);
	gateway.connect(B.orgId, ['coffee/web']);
	for (const repo of ['tea/other', 'coffee/web']) assert.equal((await set(repo)).status, 400);
	assert.equal((await set('Tea/Web')).status, 200);
	assert.deepEqual(await seen(), ['Tea/Web', 'active']);
	await ok(A.admin, 'patch', PATH, { repos: ['tea/app'], version: (await connection(A.admin)).version });
	assert.deepEqual(await seen(), ['Tea/Web', 'not_listed']);
	await ok(A.admin, 'delete', PATH);
	assert.deepEqual(await seen(), ['Tea/Web', 'not_connected']);
	await connect(A.admin);
	assert.deepEqual(await seen(), ['Tea/Web', 'active']);

	process.env.GATEWAY_URL = off;
	assert.equal((await set('tea/app')).status, 503);
	assert.equal((await api(A.owner, 'delete', `/groups/${group}/github-repo`)).status, 204); // removing needs no gateway
});

test('a question in a group whose repo cannot be read gets no pass, and the AI service is told', async () => {
	const group = await newGroup(A.owner, 'Questions');
	await connect(A.admin);
	await ok(A.owner, 'put', `/groups/${group}/github-repo`, { repo: 'tea/web' });
	const real = globalThis.fetch;
	const ask = async () => {
		let sent;
		globalThis.fetch = (url, init) => {
			if (String(url).startsWith('http://127.0.0.1')) return real(url, init);
			if (String(url).endsWith('/ask')) sent = { pass: init.headers['X-Gateway-Pass'], ...JSON.parse(init.body) };
			return real(url, init);
		};
		try { await ok(A.owner, 'post', '/ai/ask', { groupId: group, question: 'Which issues are open?', githubNotConnected: true }); } finally { globalThis.fetch = real; }
		return [Boolean(sent.pass), Boolean(sent.apps), sent.githubNotConnected];
	};
	assert.deepEqual(await ask(), [true, true, undefined]);
	await ok(A.admin, 'patch', PATH, { repos: ['tea/app'], version: (await connection(A.admin)).version });
	assert.deepEqual(await ask(), [false, false, true]);
	await ok(A.admin, 'delete', PATH);
	assert.deepEqual(await ask(), [false, false, true]);
	await connect(A.admin);
	// The gateway does not say: the lookup is tried as before, and "could not be reached" is then the truth.
	gateway.reply = ({ send }) => send(500, {});
	await api(A.admin, 'patch', PATH, { repos: ['tea/app'], version: null });
	assert.deepEqual(await ask(), [true, true, undefined]);
});

test('a private group the admin is not in is only counted', async () => {
	const C = await company('int-c');
	gateway.connect(C.orgId, ['tea/web']);
	gateway.connect(A.orgId, ['tea/web']);
	const groups = { open: await newGroup(C.ravi, 'Open for all', 'org'), secret: await newGroup(C.ravi, 'Secret merger'), joined: await newGroup(C.ravi, 'With the owner'), old: await newGroup(C.ravi, 'Archived one') };
	await ok(C.ravi, 'post', `/groups/${groups.joined}/members`, { userId: C.owner.id });
	for (const id of Object.values(groups)) await ok(C.owner, 'put', `/groups/${id}/github-repo`, { repo: 'tea/web' });
	await ok(C.owner, 'post', `/groups/${groups.old}/archive`);
	const usage = async (who) => (await ok(who, 'get', PATH)).usage;
	assert.deepEqual(await usage(C.owner), [{ repo: 'tea/web', groups: [{ id: groups.open, name: 'Open for all' }, { id: groups.joined, name: 'With the owner' }], hiddenGroups: 1 }]);
	assert.deepEqual(await usage(C.admin), [{ repo: 'tea/web', groups: [{ id: groups.open, name: 'Open for all' }], hiddenGroups: 2 }]);
	assert.ok(!JSON.stringify(await usage(A.admin)).includes(groups.open));
});

test('one admin cannot send endless requests, and another is not held up', async () => {
	const C = await company('int-d');
	const statuses = [];
	for (let i = 0; i <= LIMIT; i += 1) statuses.push((await api(C.admin, 'get', PATH)).status);
	assert.deepEqual([statuses.filter((status) => status === 200).length, statuses.at(-1)], [LIMIT, 429]);
	assert.equal((await api(C.owner, 'get', PATH)).status, 200);
});
