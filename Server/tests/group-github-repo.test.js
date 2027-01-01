import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { startFakeGateway } from './helpers/fakeGateway.js';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import { assertAppSettings } from '../src/config/apps.js';
import AuditLog from '../src/models/AuditLog.js';
import Group from '../src/models/Group.js';
import { redact } from '../src/utils/redact.js';

const PASSWORD = 'correct-horse-1';
const SECRET = 'made-up-pass-secret-for-the-tests-only';
const LISTED = ['tea/web', 'tea/app'];
let app;
let gateway;
let A;
let B;
let realFetch;

const api = (who, method, path, body) => request(app)[method](`/api/v1${path}`).set({ Authorization: `Bearer ${who.token}` }).send(body);
const ok = async (...args) => {
	const res = await api(...args);
	assert.ok(res.status < 300, `${args[2]} ${JSON.stringify(res.body)}`);
	return res.body.data;
};
const setRepo = (who, group, repo = 'tea/web') => api(who, 'put', `/groups/${group}/github-repo`, { repo });
const repoOf = async (id) => (await Group.collection.findOne({ _id: new mongoose.Types.ObjectId(id) })).githubRepo ?? null;

async function company(slug) {
	const { body: { data } } = await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Asha', loginId: 'owner', password: PASSWORD });
	const owner = { orgId: data.organization.id, id: data.user.id, token: data.token };
	const person = async (loginId, orgRole) => {
		const made = await ok(owner, 'post', '/org/users', { name: loginId, loginId, orgRole });
		const first = (await request(app).post('/api/v1/auth/login').send({ orgSlug: slug, loginId, password: made.temporaryPassword })).body.data;
		const { token } = await ok(first, 'post', '/auth/change-password', { currentPassword: made.temporaryPassword, newPassword: `${loginId}-own-pass-1` });
		return { token, id: made.user.id };
	};
	const [admin, ravi, mia] = [await person('admin', 'org_admin'), await person('ravi'), await person('mia')];
	return { owner, orgId: owner.orgId, admin, ravi, mia };
}

// Ravi, an employee, owns the group. The company owner and Mia are members, the company admin is not.
async function newGroup(c, body = {}) {
	const { id } = (await ok(c.ravi, 'post', '/groups', { name: 'Release', visibility: 'private', ...body })).group;
	for (const { id: userId } of [c.owner, c.mia]) await ok(c.ravi, 'post', `/groups/${id}/members`, { userId });
	return id;
}

// Asks with the AI service replaced by a stand-in, and returns everything that was sent to it.
async function ask(who, group, { respond, body = {} } = {}) {
	const calls = [];
	globalThis.fetch = async (url, init) => {
		if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, init);
		calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
		return respond?.(init) ?? new Response(JSON.stringify({ answer: 'ok', sources: [] }), { status: 200 });
	};
	try {
		const res = await api(who, 'post', '/ai/ask', { groupId: group, question: 'Which issues are open?', ...body });
		const [sent] = calls.filter(({ url }) => url.endsWith('/ask'));
		return { res, calls, pass: sent?.headers['X-Gateway-Pass'], apps: sent?.body.apps, sent };
	} finally {
		globalThis.fetch = realFetch;
	}
}

before(async () => {
	app = await startTestEnv();
	realFetch = globalThis.fetch;
	A = await company('apps-a');
	B = await company('apps-b');
	gateway = await startFakeGateway(SECRET);
	gateway.connect(A.orgId, LISTED);
});
beforeEach(() => Object.assign(process.env, { GATEWAY_URL: gateway.url, GATEWAY_PASS_SECRET: SECRET }));
after(async () => {
	gateway.stop();
	await stopTestEnv();
});

test('only a company owner or admin sets or removes the repo, and members see it', async () => {
	const group = await newGroup(A);
	for (const who of [A.ravi, A.mia]) {
		assert.equal((await setRepo(who, group)).status, 403);
		assert.equal((await api(who, 'delete', `/groups/${group}/github-repo`)).status, 403);
	}
	assert.equal((await setRepo(B.owner, group)).status, 404);
	assert.equal((await api(B.owner, 'delete', `/groups/${group}/github-repo`)).status, 404);
	assert.equal((await request(app).put(`/api/v1/groups/${group}/github-repo`).send({ repo: 'tea/web' })).status, 401);
	assert.equal(await repoOf(group), null);

	assert.deepEqual((await setRepo(A.admin, group, ' tea/web ')).body.data, { githubRepo: 'tea/web' });
	assert.equal((await setRepo(A.owner, group, 'tea/app')).status, 200);
	assert.equal((await ok(A.mia, 'get', `/groups/${group}`)).group.githubRepo, 'tea/app');
	for (const who of [A.ravi, A.mia]) assert.equal((await api(who, 'delete', `/groups/${group}/github-repo`)).status, 403);
	assert.equal(await repoOf(group), 'tea/app');
	assert.equal((await api(A.admin, 'delete', `/groups/${group}/github-repo`)).status, 204);
	assert.equal((await ok(A.mia, 'get', `/groups/${group}`)).group.githubRepo, null);

	await new Promise((resolve) => { setTimeout(resolve, 100); }); // the audit log is written beside the reply
	const entries = await AuditLog.find({ orgId: A.orgId, targetId: group, action: /github_repo/ }).sort({ createdAt: 1 }).lean();
	assert.deepEqual(entries.map(({ action, actorId, meta }) => [action, String(actorId), meta]), [
		['group.github_repo_set', A.admin.id, { repo: 'tea/web', previous: null }],
		['group.github_repo_set', A.owner.id, { repo: 'tea/app', previous: 'tea/web' }],
		['group.github_repo_removed', A.admin.id, { previous: 'tea/app' }],
	]);
});

test('a repo cannot come in through another door, and people outside the group do not see it', async () => {
	const group = await newGroup(A, { visibility: 'org', githubRepo: 'tea/secret', aiConfiguration: { workspaceDomain: 'general', persona: 'mentor', githubRepo: 'tea/secret' } });
	await api(A.ravi, 'patch', `/groups/${group}/ai/configuration`, { githubRepo: 'tea/secret', aiConfiguration: { workspaceDomain: 'general', persona: 'mentor', githubRepo: 'tea/secret' } });
	assert.doesNotMatch(JSON.stringify(await Group.collection.findOne({ _id: new mongoose.Types.ObjectId(group) })), /secret/);
	await setRepo(A.owner, group);
	const { groups } = await ok(A.admin, 'get', '/groups/browse');
	assert.ok(groups.some(({ id }) => id === group));
	assert.doesNotMatch(JSON.stringify(groups), /githubRepo|tea\/web/);
});

test('only a plain owner/name is accepted', async () => {
	const group = await newGroup(A);
	for (const repo of [undefined, null, '', 'web', 'tea/web/issues', 'https://github.com/tea/web', 'tea/..', '-tea/web', 'tea/web\nx', 'tea web/x', `tea/${'x'.repeat(101)}`, ['tea/web'], { $ne: null }]) {
		assert.equal((await api(A.owner, 'put', `/groups/${group}/github-repo`, { repo })).status, 400, JSON.stringify(repo));
	}
	assert.equal(await repoOf(group), null);
});

test('a question carries a pass of 2 minutes for this group, this person and this repo only', async () => {
	const group = await newGroup(A);
	await setRepo(A.owner, group);
	const forged = { apps: { repo: 'tea/secret', gatewayUrl: 'http://evil.test' }, repo: 'tea/secret', githubRepo: 'tea/secret' };
	const { pass, apps, res, sent } = await ask(A.mia, group, { body: forged });
	assert.equal(res.status, 200);
	const claims = jwt.verify(pass, SECRET, { algorithms: ['HS256'], issuer: 'collix-backend', audience: 'mcp-gateway' });
	const actions = ['github.list_issues', 'github.get_issue'];
	assert.deepEqual(claims, {
		iss: 'collix-backend', aud: 'mcp-gateway', iat: claims.iat, nbf: claims.iat, exp: claims.iat + 120,
		orgId: A.orgId, groupId: group, userId: A.mia.id, actions, repos: ['tea/web'],
	});
	assert.deepEqual(apps, { gatewayUrl: gateway.url, repo: 'tea/web', actions });
	assert.doesNotMatch(JSON.stringify(sent.body), /eyJ|made-up-pass|secret|evil/);
});

test('no pass without a repo, and none after it was removed', async () => {
	const group = await newGroup(A);
	const none = async () => {
		const { res, pass, apps, sent } = await ask(A.owner, group);
		assert.deepEqual([res.status, pass, apps, 'X-Gateway-Pass' in sent.headers], [200, undefined, undefined, false]);
	};
	await none();
	await setRepo(A.owner, group);
	assert.ok((await ask(A.owner, group)).pass);
	await api(A.owner, 'delete', `/groups/${group}/github-repo`);
	await none();
});

test('another company, a person who is not in the group, and a question over the limit get no pass', async () => {
	const group = await newGroup(A);
	await setRepo(A.owner, group);
	for (const who of [B.owner, A.admin]) {
		const { res, calls } = await ask(who, group);
		assert.ok([403, 404].includes(res.status));
		assert.deepEqual(calls, []);
	}
	// A company without a connection of its own cannot set one, and one that is stored anyway stays unused.
	const theirs = await newGroup(B);
	assert.equal((await setRepo(B.owner, theirs)).status, 409);
	await Group.updateOne({ _id: theirs, orgId: B.orgId }, { $set: { githubRepo: 'tea/web' } });
	const { res, pass, apps, sent } = await ask(B.owner, theirs);
	assert.deepEqual([res.status, pass, apps, sent.body.githubNotConnected], [200, undefined, undefined, true]);
	assert.equal((await ok(B.owner, 'get', `/groups/${theirs}`)).group.githubStatus, 'not_connected');

	let last;
	for (let i = 0; i < 11; i += 1) last = await ask(A.mia, group);
	assert.equal(last.res.status, 429);
	assert.deepEqual(last.calls, []);
});

test('AI off: no pass is made and nothing is called', async () => {
	const group = await newGroup(A);
	await setRepo(A.owner, group);
	await ok(A.owner, 'patch', '/org', { settings: { aiEnabled: false } });
	try {
		const { res, calls } = await ask(A.ravi, group);
		assert.match(JSON.stringify(res.body), /AI_OFF/);
		assert.deepEqual(calls, []);
	} finally {
		await ok(A.owner, 'patch', '/org', { settings: { aiEnabled: true } });
	}
});

test('the pass is in no reply, log or database record, also when the AI service sends it back', async () => {
	const group = await newGroup(A);
	await setRepo(A.owner, group);
	const logged = [];
	const real = { error: console.error, warn: console.warn, info: console.info, log: console.log };
	for (const name of Object.keys(real)) console[name] = (...args) => logged.push(args.map(String).join(' '));
	let good;
	let bad;
	try {
		good = await ask(A.ravi, group);
		bad = await ask(A.ravi, group, { respond: (init) => new Response(`broken ${init.headers['X-Gateway-Pass']} ${SECRET}`, { status: 500 }) });
	} finally {
		Object.assign(console, real);
	}
	assert.ok(good.pass && bad.pass);
	assert.equal(bad.res.status, 503);
	assert.ok(logged.some((line) => line.includes('AI service error')));
	const stored = [];
	for (const { name } of await mongoose.connection.db.listCollections().toArray()) stored.push(...await mongoose.connection.db.collection(name).find().toArray());
	const everything = JSON.stringify([good.res.body, good.res.headers, bad.res.body, logged, stored]);
	for (const secret of [good.pass, bad.pass, good.pass.split('.')[2], SECRET]) assert.ok(!everything.includes(secret));
});

test('without both settings apps are off and everything works as before', async () => {
	const group = await newGroup(A);
	await setRepo(A.owner, group);
	for (const name of ['GATEWAY_URL', 'GATEWAY_PASS_SECRET']) {
		const value = process.env[name];
		process.env[name] = ' ';
		assert.doesNotThrow(assertAppSettings);
		const { res, pass, apps, sent } = await ask(A.owner, group);
		assert.deepEqual([res.status, pass, apps, sent.body.githubNotConnected], [200, undefined, undefined, undefined], name);
		assert.equal('githubRepo' in (await ok(A.owner, 'get', `/groups/${group}`)).group, false);
		assert.equal((await setRepo(A.owner, group)).status, 403);
		process.env[name] = value;
	}
});

test('the server refuses a weak or shared pass secret, and never uses or names one', async () => {
	assert.doesNotThrow(assertAppSettings);
	const group = await newGroup(A);
	await setRepo(A.owner, group);
	const login = process.env.JWT_SECRET;
	const wrong = [['GATEWAY_PASS_SECRET', 'x'.repeat(31)], ['GATEWAY_URL', 'gateway:8200'], ['GATEWAY_URL', 'file:///etc/passwd'], ['GATEWAY_URL', 'https://name:pass@gateway.example.com/mcp'], ['JWT_SECRET', SECRET]];
	for (const [name, value] of wrong) {
		const before = process.env[name];
		process.env[name] = value;
		assert.throws(assertAppSettings, (error) => !error.message.includes(value) && /GATEWAY_/.test(error.message), name);
		if (name === 'GATEWAY_PASS_SECRET') assert.equal((await ask(A.owner, group)).pass, undefined);
		process.env[name] = before;
	}
	assert.equal(process.env.JWT_SECRET, login);
	assert.equal(redact(`x ${SECRET} y`), 'x [redacted] y');
});

test('plain http is refused unless the gateway is on this computer or a private network', () => {
	const allowed = (url) => {
		process.env.GATEWAY_URL = url;
		try {
			assertAppSettings();
			return true;
		} catch (error) {
			assert.match(error.message, /must start with https/);
			return false;
		}
	};
	for (const host of ['127.0.0.1:8200', 'localhost:8200', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.5', '[::1]:8200', '[fd00::5]', 'gateway:8200', 'gateway.internal']) assert.equal(allowed(`http://${host}/mcp`), true, host);
	for (const host of ['gateway.example.com', '8.8.8.8', '172.32.0.1', '11.0.0.1', '[2001:db8::1]', '[::ffff:8.8.8.8]', 'localhost.example.com', '127.0.0.1.example.com', '10.0.0.1.nip.io', '134744072']) assert.equal(allowed(`http://${host}/mcp`), false, host);
	assert.equal(allowed('https://gateway.example.com/mcp'), true);
});
