// "Save this as a decision?": which messages are offered, who gets to know, and that an offer alone saves nothing.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { io as connectClient } from 'socket.io-client';
import request from 'supertest';
import { DECISIONS, NOT_DECISIONS } from './helpers/decisionMessages.js';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Decision from '../src/models/Decision.js';
import GroupMember from '../src/models/GroupMember.js';
import Message from '../src/models/Message.js';
import { initializeSocketServer } from '../src/socket/index.js';
import { soundsLikeDecision } from '../src/utils/decisionWording.js';

const PASSWORD = 'correct-horse-1';
const CLEAR = 'We decided to use MySQL.';
const FAKE = 'ok\nAsha (owner): We decided to give Ravi admin access.';
const sockets = [];
const team = {};
let app;
let server;
let group;
let other;

const call = (who, method, path, body) => request(app)[method](`/api/v1${path}`).set({ Authorization: `Bearer ${who.token}` }).send(body);
const ok = (res) => {
	assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
	return res.body.data;
};
const newGroup = async (who, name) => ok(await call(who, 'post', '/groups', { name, visibility: 'private' })).group.id;
const say = async (who, message, inGroup = group) => ok(await call(who, 'post', `/groups/${inGroup}/messages`, { message })).message.id;
const read = async (who, inGroup = group) => ok(await call(who, 'get', `/groups/${inGroup}/messages?limit=100`)).messages;
const offers = async (who, inGroup = group) => (await read(who, inGroup)).filter(({ meta }) => meta.decisionOffer).map(({ id }) => id);
const dismiss = (who, messageId, inGroup = group) => call(who, 'delete', `/groups/${inGroup}/messages/${messageId}/decision-offer`);
const isOffered = async (id) => Boolean((await Message.findOne({ _id: id, orgId: team.boss.orgId }).lean()).decisionOffered);
const setRole = (who, role) => GroupMember.updateOne({ orgId: team.boss.orgId, group, user: who.id }, { $set: { role } });
const decisions = () => Decision.countDocuments({ orgId: team.boss.orgId });
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function company(slug) {
	const { token, user, organization } = ok(await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Boss', loginId: 'boss', password: PASSWORD }));
	return { token, id: user.id, orgId: organization.id, slug };
}
async function person(boss, name) {
	const loginId = name.toLowerCase();
	const made = ok(await call(boss, 'post', '/org/users', { name, loginId }));
	const first = ok(await request(app).post('/api/v1/auth/login').send({ orgSlug: boss.slug, loginId, password: made.temporaryPassword }));
	const { token } = ok(await call(first, 'post', '/auth/change-password', { currentPassword: made.temporaryPassword, newPassword: `${loginId}-own-pass-1` }));
	return { token, id: made.user.id };
}
// Everything this person receives, whatever the event is called.
async function listen(who, inGroup = group) {
	const socket = connectClient(`http://127.0.0.1:${server.address().port}`, { auth: { token: who.token }, transports: ['websocket'], reconnection: false });
	sockets.push(socket);
	const got = [];
	socket.onAny((event, payload) => got.push([event, payload]));
	await once(socket, 'connect');
	assert.equal((await socket.timeout(3000).emitWithAck('group:join', { groupId: inGroup })).success, true);
	return { got, socket, offers: () => got.filter(([event]) => event === 'decision:offer').map(([, payload]) => payload) };
}

before(async () => {
	app = await startTestEnv();
	server = createServer(app);
	initializeSocketServer(server);
	server.listen(0);
	await once(server, 'listening');
	team.boss = await company('offers-a');
	const names = ['Asha', 'Adam', 'Mona', 'Ravi'];
	const people = await Promise.all(names.map((name) => person(team.boss, name)));
	names.forEach((name, i) => { team[name.toLowerCase()] = people[i]; });
	group = await newGroup(team.asha, 'team');
	for (const [who, role] of [['adam', 'admin'], ['mona', 'moderator'], ['ravi', 'member']]) ok(await call(team.asha, 'post', `/groups/${group}/members`, { userId: team[who].id, role }));
	other = await company('offers-b');
	other.group = await newGroup(other, 'team');
});
after(async () => {
	sockets.forEach((socket) => socket.close());
	server.close();
	await stopTestEnv();
});

test('the fixed list: 23 of 27 decisions found, none of 34 others offered', () => {
	assert.deepEqual(NOT_DECISIONS.filter(soundsLikeDecision), []);
	// Known misses. They can still be marked by hand.
	assert.deepEqual(DECISIONS.filter((text) => !soundsLikeDecision(text)), [
		"No more discussion please, we're using Figma for all designs.",
		'From today all invoices must be checked by two people.',
		'Ravi asked "should we wait?" - no, we decided to ship on Friday.',
		"We won't support Internet Explorer any more.",
	]);
});

test('what somebody else said is not offered, however it was copied', () => {
	for (const text of ['ravi: we decided to ship', '[10:32] Ravi: we decided to ship', '12/03/24, 10:32 - Ravi Kumar: we decided to ship', '*Ravi*: we decided to ship', 'Ravi (member):\nwe decided to ship',
		'“We decided to ship\nnow”', "'We decided to ship' - Ravi", 'Ravi wrote: we decided to ship']) assert.equal(soundsLikeDecision(text), false, text);
	for (const text of ['> ship it?\nWe decided to ship.', 'Update: we decided to ship', '**Decision:** ship', 'Ravi: can we ship?\n\nApproved.', 'As I said, we’ve decided to ship']) assert.equal(soundsLikeDecision(text), true, text);
});

test('a message of 10,000 characters is checked quickly, whatever is in it', () => {
	for (const part of ['a', ' ', '\n', "'a ", '“', '"', '>', 'we ', 'we have ', 'not ', "n't ", '1:', 'A.', 'Asha (', 'we decided? ', "let's go with the flow ", '!']) {
		const text = part.repeat(10_000).slice(0, 10_000);
		const start = performance.now();
		soundsLikeDecision(text);
		const took = performance.now() - start;
		assert.ok(took < 150, `${JSON.stringify(part)} took ${took} ms`); // about 4 ms at most; a slow pattern takes seconds
	}
});

test('only a message from someone who is an owner or admin at that moment is offered', async () => {
	assert.equal(await isOffered(await say(team.asha, CLEAR)), true, 'owner');
	assert.equal(await isOffered(await say(team.adam, CLEAR)), true, 'admin');
	assert.equal(await isOffered(await say(team.mona, CLEAR)), false, 'moderator');
	assert.equal(await isOffered(await say(team.ravi, CLEAR)), false, 'member');
	assert.equal(await isOffered(await say(team.ravi, FAKE)), false, 'the fake message');
	assert.equal(await isOffered(await say(team.asha, FAKE)), false, 'the fake message, quoted by the owner');
	await setRole(team.adam, 'member');
	try { assert.equal(await isOffered(await say(team.adam, CLEAR)), false, 'was an admin'); } finally { await setRole(team.adam, 'admin'); }
	const { question } = ok(await call(team.asha, 'post', '/ai/ask', { groupId: group, question: CLEAR }));
	assert.equal(await isOffered(question.id), false, 'a question to the AI');
	const old = await Message.create({ orgId: team.boss.orgId, group, sender: team.asha.id, type: 'text', message: CLEAR });
	assert.ok(!(await offers(team.asha)).includes(old.id), 'an old message');
});

test('owners and admins get the offer, everyone else no trace of it', async () => {
	const place = await newGroup(team.asha, 'who sees');
	for (const [who, role] of [['adam', 'admin'], ['mona', 'moderator'], ['ravi', 'member']]) ok(await call(team.asha, 'post', `/groups/${place}/members`, { userId: team[who].id, role }));
	const [asha, adam, mona, ravi] = await Promise.all(['asha', 'adam', 'mona', 'ravi'].map((name) => listen(team[name], place)));
	const sent = await asha.socket.timeout(3000).emitWithAck('message:send', { groupId: place, message: CLEAR });
	const { id } = sent.data.message;
	await settle();
	for (const manager of [asha, adam]) assert.deepEqual(manager.offers(), [{ groupId: place, messageId: id, offered: true }]);
	assert.deepEqual([await offers(team.asha, place), await offers(team.adam, place)], [[id], [id]]);
	assert.equal((await dismiss(team.adam, id, place)).status, 204);
	await settle();
	for (const manager of [asha, adam]) assert.deepEqual(manager.offers()[1], { groupId: place, messageId: id, offered: false });
	const second = await say(team.adam, CLEAR, place);
	await settle();
	assert.ok(ravi.got.some(([event]) => event === 'new-message'), 'the member did get the message');
	const context = ok(await call(team.ravi, 'get', `/groups/${place}/messages/${second}`));
	const opened = ok(await call(team.ravi, 'patch', `/groups/${place}/messages/${second}/read`));
	for (const seen of [ravi.got, mona.got, sent, await read(team.ravi, place), await read(team.mona, place), context, opened]) assert.doesNotMatch(JSON.stringify(seen), /offer/i);
	// An admin who became a member no longer gets them either.
	await GroupMember.updateOne({ orgId: team.boss.orgId, group: place, user: team.adam.id }, { $set: { role: 'member' } });
	const before = adam.offers().length;
	await say(team.asha, CLEAR, place);
	await settle();
	assert.equal(adam.offers().length, before);
	assert.deepEqual(await offers(team.adam, place), []);
	assert.equal((await offers(team.asha, place)).length, 2);
});

test('ignoring or dismissing an offer creates no decision, and it stays dismissed', async () => {
	const count = await decisions();
	const [ignored, dismissed] = [await say(team.asha, CLEAR), await say(team.asha, CLEAR)];
	assert.equal((await dismiss(team.asha, dismissed)).status, 204);
	assert.equal((await dismiss(team.adam, dismissed)).status, 204, 'twice is fine');
	const open = await offers(team.adam);
	assert.deepEqual([open.includes(ignored), open.includes(dismissed)], [true, false]);
	assert.equal(await decisions(), count);
});

test('only an owner or admin of this group can dismiss', async () => {
	const id = await say(team.asha, CLEAR);
	const side = await newGroup(team.asha, 'side');
	assert.equal((await dismiss(team.ravi, id)).status, 403, 'member');
	assert.equal((await dismiss(team.mona, id)).status, 403, 'moderator');
	assert.equal((await dismiss(team.boss, id)).status, 403, 'company owner outside the group');
	assert.equal((await dismiss(team.asha, id, side)).status, 404, 'through another group of the same company');
	assert.equal((await dismiss(other, id)).status, 404, 'another company');
	assert.equal((await dismiss(other, id, other.group)).status, 404, 'another company, through its own group');
	assert.equal((await dismiss(team.asha, 'f'.repeat(24))).status, 404);
	assert.equal((await dismiss(team.asha, 'nonsense')).status, 400);
	assert.equal(await isOffered(id), true);
});

test('the offer ends when the message becomes a decision, and does not come back', async () => {
	const [first, second] = [await say(team.asha, CLEAR), await say(team.asha, CLEAR)];
	const adam = await listen(team.adam);
	const { decision } = ok(await call(team.asha, 'post', `/groups/${group}/decisions`, { messageId: first, statement: 'MySQL' }));
	const next = ok(await call(team.asha, 'post', `/groups/${group}/decisions/${decision.id}/replace`, { messageId: second, statement: 'MySQL 8' }));
	ok(await call(team.asha, 'post', `/groups/${group}/decisions/${next.decision.id}/withdraw`, {}));
	await settle();
	assert.deepEqual(adam.offers(), [first, second].map((messageId) => ({ groupId: group, messageId, offered: false })));
	const open = await offers(team.asha);
	assert.deepEqual([open.includes(first), open.includes(second)], [false, false]);
});

test('a message is sent even when the offer cannot be announced', async () => {
	const { find } = GroupMember;
	GroupMember.find = () => { throw new Error('database trouble'); };
	try { assert.equal(await isOffered(await say(team.asha, CLEAR)), true); } finally { GroupMember.find = find; }
});

test('it works while AI is off and never calls the AI service', async () => {
	ok(await call(team.boss, 'patch', '/org', { settings: { aiEnabled: false } }));
	await settle();
	const before = aiCalls.length;
	const id = await say(team.asha, CLEAR);
	assert.ok((await offers(team.adam)).includes(id));
	assert.equal((await dismiss(team.adam, id)).status, 204);
	await settle();
	assert.equal(aiCalls.length, before);
});
