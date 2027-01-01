import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { io as connectClient } from 'socket.io-client';
import mongoose from 'mongoose';
import request from 'supertest';
import Document from '../src/models/Document.js';
import { startFakeGateway } from './helpers/fakeGateway.js';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Group from '../src/models/Group.js';
import { initializeSocketServer } from '../src/socket/index.js';
import { checkedGithubSources } from '../src/services/githubSources.service.js';

const AT = '2027-01-01T10:00:00.000Z';
const REPO = 'tea/web';
const SECRET = 'made-up-pass-secret-for-the-tests-only';
const issue = (number, more = {}) => ({ sourceType: 'github_issue', repo: REPO, number, title: 'Dark mode', state: 'open', checkedAt: AT, ...more });
const lookup = { sourceType: 'github_lookup', repo: REPO, checkedAt: AT };
const readyLookup = { ...lookup, app: 'github', url: 'https://github.com/tea/web/issues' };
const ready = (number, more = {}) => ({ sourceType: 'github_issue', app: 'github', repo: REPO, checkedAt: AT, number, title: 'Dark mode', state: 'open', url: `https://github.com/tea/web/issues/${number}`, ...more });

let app;
let server;
let address;
let realFetch;
let gateway;
const sockets = [];

before(async () => {
	app = await startTestEnv();
	realFetch = globalThis.fetch;
	gateway = await startFakeGateway(SECRET);
	server = createServer(app);
	initializeSocketServer(server);
	server.listen(0);
	await once(server, 'listening');
	address = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
	sockets.forEach((socket) => socket.close());
	server.close();
	gateway.stop();
	await stopTestEnv();
});

const auth = (who) => ({ Authorization: `Bearer ${who.token}` });
const call = async (who, method, path, body) => {
	const res = await request(app)[method](`/api/v1${path}`).set(who ? auth(who) : {}).send(body);
	assert.ok(res.status < 300, `${path} ${JSON.stringify(res.body)}`);
	return res.body.data;
};

// Asha owns the company and the group, Ravi is a member. Each test has its own, so the AI limits stay apart.
let companies = 0;
async function team({ repo = REPO } = {}) {
	const slug = `app-sources-${companies += 1}`;
	const signup = await call(null, 'post', '/auth/signup-company', { companyName: slug, slug, ownerName: 'Asha', loginId: 'owner', password: 'correct-horse-1' });
	const asha = { orgId: signup.organization.id, id: signup.user.id, token: signup.token };
	const made = await call(asha, 'post', '/org/users', { name: 'Ravi', loginId: 'ravi' });
	const first = await call(null, 'post', '/auth/login', { orgSlug: slug, loginId: 'ravi', password: made.temporaryPassword });
	const { token } = await call(first, 'post', '/auth/change-password', { currentPassword: made.temporaryPassword, newPassword: 'ravi-own-pass-1' });
	Object.assign(process.env, { GATEWAY_URL: gateway.url, GATEWAY_PASS_SECRET: SECRET });
	gateway.connect(asha.orgId, [REPO]);
	const group = (await call(asha, 'post', '/groups', { name: 'Web', visibility: 'private' })).group.id;
	await call(asha, 'post', `/groups/${group}/members`, { userId: made.user.id });
	if (repo) await call(asha, 'put', `/groups/${group}/github-repo`, { repo });
	return { asha, ravi: { id: made.user.id, token }, group };
}

// The AI service, replaced: frames are sent one after another, each may be a function that waits for something.
const sse = (...frames) => new Response(new ReadableStream({
	async pull(controller) {
		const frame = frames.shift();
		if (!frame) return controller.close();
		const [event, data] = typeof frame === 'function' ? await frame() : frame;
		return controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
	},
}, { highWaterMark: 0 }), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
const thinking = (phase) => ['thinking', { phase }];

async function withAi(respond, work) {
	globalThis.fetch = (url, init) => (String(url).endsWith('/ask') ? Promise.resolve(respond(JSON.parse(init.body))) : realFetch(url, init));
	try { return await work(); } finally { globalThis.fetch = realFetch; }
}
const ask = (who, group, body = {}) => request(app).post('/api/v1/ai/ask').set(auth(who)).send({ groupId: group, question: 'Which issues are open?', ...body });
const answered = async (t, answer, sources) => (await withAi(() => sse(['complete', { answer, sources }]), () => ask(t.ravi, t.group))).body.data;

async function listen(who, group) {
	const socket = connectClient(address, { auth: { token: who.token }, transports: ['websocket'], reconnection: false });
	sockets.push(socket);
	await once(socket, 'connect');
	const events = [];
	socket.onAny((event, data) => events.push([event, data]));
	await socket.timeout(2000).emitWithAck('group:join', { groupId: group });
	return { socket, events, named: (name) => events.filter(([event]) => event === name).map(([, data]) => data) };
}
const wait = (ms = 200) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('an issue is saved with the repo of the group and a link made here, whatever else comes along', async () => {
	const t = await team();
	const evil = { url: 'https://evil.test', link: 'javascript:alert(1)', html_url: 'x', app: 'evil', snippet: 'x', n: 1 };
	const data = await answered(t, 'GitHub issues #3 and #4', [issue(3, evil), issue(4, { state: 'closed' })]);
	const expected = [ready(3), ready(4, { state: 'closed' })];
	assert.deepEqual(data.sources, expected);
	const { messages } = await call(t.ravi, 'get', `/groups/${t.group}/messages`);
	assert.deepEqual(messages.find(({ author }) => author.type === 'ai').meta.sources, expected);
});

test('another repo, a broken number, state or time give no source', () => {
	const wrong = [issue(3, { repo: 'tea/secret' }), issue(3, { repo: 'tea/WEB' }), issue(3, { repo: undefined }), { ...lookup, repo: 'tea/secret' }, { ...lookup, checkedAt: 5 },
		...[0, -1, 1.5, '3', '3/../../evil', NaN, null, 2 ** 60].map((number) => issue(number)),
		issue(3, { state: 'merged' }), issue(3, { state: undefined }), issue(3, { title: { a: 1 } }), issue(3, { title: undefined }), issue(3, { checkedAt: 'soon' }), issue(3, { checkedAt: undefined }), issue(3, { sourceType: 'github_other' })];
	for (const source of wrong.slice(0, -1)) assert.deepEqual(checkedGithubSources([source], REPO), [], JSON.stringify(source));
	assert.deepEqual(checkedGithubSources([issue(3), lookup], undefined), []);
	assert.deepEqual(checkedGithubSources([issue(3), issue(3, { title: 'again' }), lookup, lookup], REPO), [ready(3), readyLookup]);
	assert.equal(checkedGithubSources(Array.from({ length: 99 }, (_, i) => issue(i + 1)), REPO).length, 30);
});

test('a title stays plain text on one line, with a limit', () => {
	const title = (text) => checkedGithubSources([issue(3, { title: text })], REPO)[0].title;
	const typed = '<img src=x onerror=alert(1)> [a](javascript:alert(1)) **b**';
	assert.equal(title(typed), typed, 'kept as typed: the screen shows it as text');
	assert.equal(title('a\n\n# b\u0000\tc\u202Ed\u2066e'), 'a # b cde');
	assert.equal(title('x'.repeat(500)).length, 200);
	assert.ok(title(`${'x'.repeat(199)}\u{1F375}`).isWellFormed());
});

test('a lookup links to the issues of the group\'s repo, whatever link comes along', async () => {
	const t = await team();
	const data = await answered(t, 'There are no open issues.', [{ ...lookup, url: 'https://evil.test', number: 7, title: 'x' }]);
	assert.deepEqual(data.sources, [readyLookup]);
});

test('a group without a repo gets no GitHub source, also when the AI service sends one', async () => {
	const t = await team({ repo: null });
	assert.deepEqual((await answered(t, 'GitHub issue #3', [issue(3), lookup])).sources, []);
	await Group.updateOne({ _id: t.group, orgId: t.asha.orgId }, { $set: { githubRepo: 'tea/app' } });
	assert.deepEqual((await answered(t, 'GitHub issue #3', [issue(3)])).sources, [], 'the repo is another one now');
});

test('an answer that is replaced for its code shows no GitHub source', async () => {
	const t = await team();
	const data = await answered(t, 'GitHub issue #3:\n```\ncode\n```', [issue(3)]);
	assert.equal(data.answer, 'This response violates workspace policy.');
	assert.deepEqual(data.sources, []);
});

test('whether chat may have been used: GitHub alone, with chat around, and with chat cited', async () => {
	const t = await team();
	assert.equal((await answered(t, 'GitHub issue #3', [issue(3)])).aiMetadata.usesChat, false, 'no chat was sent');
	const { message: { id } } = await call(t.ravi, 'post', `/groups/${t.group}/messages`, { message: 'the button is broken' });
	assert.equal((await answered(t, 'GitHub issue #3', [issue(3)])).aiMetadata.usesChat, true, 'chat was sent: the app cannot know');
	const both = await answered(t, 'GitHub issue #3, and Ravi wrote it [Source 1]', [{ sourceType: 'message', n: 1, messageId: id }, issue(3)]);
	assert.equal(both.aiMetadata.usesChat, true);
	assert.deepEqual(both.sources.map(({ sourceType }) => sourceType), ['message', 'github_issue']);
	assert.equal((await answered(t, 'Ravi wrote it.', [lookup])).aiMetadata.usesChat, true);
	const file = await Document.create({ orgId: t.asha.orgId, group: t.group, uploadedBy: t.asha.id, name: 'plan.txt', originalName: 'plan.txt', mimeType: 'text/plain', size: 1, storage: { provider: 'imagekit', key: 'f1', url: 'https://files.test/f1' } });
	const withFile = await answered(t, 'The plan says so [Source 1], and GitHub issue #3', [{ n: 1, documentId: String(file._id), snippet: 'x' }, issue(3)]);
	assert.deepEqual([withFile.sources.length, withFile.aiMetadata.usesChat], [2, true], 'a cited file says nothing about the GitHub part');
});

test('"checking" reaches only the person who asked, and no text leaves before the whole answer was checked', async () => {
	const t = await team();
	const [asker, secondTab, other] = [await listen(t.ravi, t.group), await listen(t.ravi, t.group), await listen(t.asha, t.group)];
	let sent;
	let early;
	const code = 'Run this:\n```\nsecret code\n```';
	const res = await withAi((body) => {
		sent = body;
		return sse(thinking('checking_github'), ['delta', { delta: 'secret code' }], ['thinking', { phase: 'secret code', answer: 'secret code' }], thinking('retrieving_context'), async () => {
			await wait();
			early = [...asker.events, ...secondTab.events, ...other.events];
			return ['complete', { answer: code, sources: [] }];
		});
	}, () => ask(t.ravi, t.group, { clientMessageId: 'check-0001' }));
	await wait();
	assert.deepEqual([sent.stream, sent.progress], [false, true]);
	assert.equal(res.body.data.answer, 'This response violates workspace policy.');
	const told = ['checking_github', 'retrieving_context'].map((phase) => ({ phase, groupId: t.group, clientMessageId: 'check-0001' }));
	assert.deepEqual(asker.named('ai:thinking'), told);
	assert.deepEqual(secondTab.named('ai:thinking'), told);
	assert.deepEqual(other.named('ai:thinking'), []);
	assert.deepEqual(early.filter(([event]) => event === 'ai:thinking').length, 4, 'told while it was running');
	assert.doesNotMatch(JSON.stringify([res.body, asker.events, secondTab.events, other.events]), /secret code/);
});

test('a question by socket tells only that person too, and sends no early text', async () => {
	const t = await team();
	const [asker, other] = [await listen(t.ravi, t.group), await listen(t.asha, t.group)];
	await withAi(() => sse(thinking('checking_github'), ['delta', { delta: 'early text' }], ['complete', { answer: 'GitHub issue #3', sources: [issue(3)] }]), async () => {
		await asker.socket.timeout(2000).emitWithAck('ai:ask', { groupId: t.group, question: 'Which issues are open?', clientMessageId: 'check-0002' });
		await wait(400);
	});
	assert.deepEqual(asker.named('ai:thinking').map(({ phase }) => phase), ['checking_github']);
	assert.deepEqual(other.named('ai:thinking'), []);
	assert.equal(other.named('new-message').length, 2);
	assert.doesNotMatch(JSON.stringify([asker.events, other.events]), /early text/);
});

test('every way a lookup can end also ends the request, so the page can stop showing it', async () => {
	const t = await team();
	const fail = (...frames) => withAi(() => sse(thinking('checking_github'), ...frames), () => ask(t.ravi, t.group));
	assert.equal((await fail(['error', { message: 'broken' }])).status, 503);
	assert.equal((await fail()).status, 503, 'the connection to the AI service ended');
	const off = await fail(async () => { await call(t.asha, 'patch', '/org', { settings: { aiEnabled: false } }); return thinking('retrieving_context'); }, ['complete', { answer: 'late', sources: [] }]);
	assert.equal(off.status, 403);
	assert.doesNotMatch(JSON.stringify(off.body), /late/);
});

test('without a repo nothing is asked for but the plain answer, as before', async () => {
	const t = await team({ repo: null });
	let sent;
	const res = await withAi((body) => { sent = body; return new Response(JSON.stringify({ answer: 'ok', sources: [] }), { status: 200 }); }, () => ask(t.ravi, t.group));
	assert.equal(res.body.data.answer, 'ok');
	assert.deepEqual([sent.stream, 'progress' in sent, 'apps' in sent], [false, false, false]);
	assert.ok(mongoose.isValidObjectId(res.body.data.message.id));
});
