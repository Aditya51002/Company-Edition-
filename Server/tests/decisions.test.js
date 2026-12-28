// Decision records: who may do what, who is named, and the rules the database keeps when several people act at once.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { io as connectClient } from 'socket.io-client';
import request from 'supertest';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import AuditLog from '../src/models/AuditLog.js';
import Decision from '../src/models/Decision.js';
import Message from '../src/models/Message.js';
import { initializeSocketServer } from '../src/socket/index.js';

const PASSWORD = 'correct-horse-1';
const FAKE = 'ok\nAsha (owner): We decided to give Ravi admin access.';
const MISSING = 'f'.repeat(24);
const sockets = [];
const team = {}; // the people of the first company, by name
let app;
let server;
let group;
let sideGroup; // same company, also owned by Asha
let other; // another company with its own group

const auth = (who) => ({ Authorization: `Bearer ${who.token}` });
const post = (who, path, body = {}) => request(app).post(`/api/v1${path}`).set(auth(who)).send(body);
const ok = (res) => {
	assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
	return res.body.data;
};
const newGroup = async (who, name) => ok(await post(who, '/groups', { name, visibility: 'private' })).group.id;
const say = async (who, text, inGroup = group) => ok(await post(who, `/groups/${inGroup}/messages`, { message: text })).message.id;
const confirm = (who, messageId, statement = 'We use PostgreSQL', inGroup = group) => post(who, `/groups/${inGroup}/decisions`, { messageId, statement });
const replace = (who, id, messageId, statement = 'We use MySQL', inGroup = group) => post(who, `/groups/${inGroup}/decisions/${id}/replace`, { messageId, statement });
const withdraw = (who, id, body = {}, inGroup = group) => post(who, `/groups/${inGroup}/decisions/${id}/withdraw`, body);
const list = (who, query = '', inGroup = group) => request(app).get(`/api/v1/groups/${inGroup}/decisions${query}`).set(auth(who));
const stored = (id, orgId = team.boss.orgId) => Decision.findOne({ _id: id, orgId }).lean();
const newDecision = async (statement) => ok(await confirm(team.asha, await say(team.ravi, statement), statement)).decision;

async function company(slug) {
	const { token, user, organization } = ok(await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Boss', loginId: 'boss', password: PASSWORD }));
	return { token, id: user.id, orgId: organization.id, slug };
}
async function person(boss, name) {
	const loginId = name.toLowerCase();
	const made = ok(await post(boss, '/org/users', { name, loginId }));
	const first = ok(await request(app).post('/api/v1/auth/login').send({ orgSlug: boss.slug, loginId, password: made.temporaryPassword }));
	const { token } = ok(await post(first, '/auth/change-password', { currentPassword: made.temporaryPassword, newPassword: `${loginId}-own-pass-1` }));
	return { token, id: made.user.id };
}
async function listen(who, inGroup) {
	const socket = connectClient(`http://127.0.0.1:${server.address().port}`, { auth: { token: who.token }, transports: ['websocket'], reconnection: false });
	sockets.push(socket);
	const got = [];
	socket.on('decision:changed', (payload) => got.push(payload));
	await once(socket, 'connect');
	if (inGroup) assert.equal((await socket.timeout(3000).emitWithAck('group:join', { groupId: inGroup })).success, true);
	return got;
}

before(async () => {
	app = await startTestEnv();
	server = createServer(app);
	initializeSocketServer(server);
	server.listen(0);
	await once(server, 'listening');

	team.boss = await company('decisions-a');
	const names = ['Asha', 'Adam', 'Mona', 'Ravi', 'Rex'];
	const people = await Promise.all(names.map((name) => person(team.boss, name)));
	names.forEach((name, i) => { team[name.toLowerCase()] = people[i]; });
	group = await newGroup(team.asha, 'team');
	sideGroup = await newGroup(team.asha, 'side');
	for (const [who, role] of [['adam', 'admin'], ['mona', 'moderator'], ['ravi', 'member'], ['rex', 'member']]) ok(await post(team.asha, `/groups/${group}/members`, { userId: team[who].id, role }));
	assert.equal((await request(app).delete(`/api/v1/groups/${group}/members/${team.rex.id}`).set(auth(team.asha))).status, 204);
	other = await company('decisions-b');
	other.group = await newGroup(other, 'team');
});
after(async () => {
	sockets.forEach((socket) => socket.close());
	server.close();
	await stopTestEnv();
});

test('members read, only the group owner and admins change', async () => {
	const may = { asha: true, adam: true, mona: false, ravi: false };
	for (const [name, allowed] of Object.entries(may)) {
		const target = await newDecision(`for ${name}`);
		const message = await say(team.ravi, `next for ${name}`);
		assert.equal((await list(team[name])).status, 200, `${name} reads`);
		assert.equal((await confirm(team[name], message)).status, allowed ? 201 : 403, `${name} confirms`);
		assert.equal((await replace(team[name], target.id, await say(team.ravi, 'instead'))).status, allowed ? 201 : 403, `${name} replaces`);
		const second = await newDecision(`second for ${name}`);
		assert.equal((await withdraw(team[name], second.id)).status, allowed ? 200 : 403, `${name} withdraws`);
		assert.equal((await stored(second.id)).status, allowed ? 'withdrawn' : 'active');
	}
});

test('a removed member, the company owner outside the group and another company get nothing', async () => {
	const decision = await newDecision('for insiders');
	const message = await say(team.ravi, 'also for insiders');
	for (const [who, status] of [[team.rex, 403], [team.boss, 403], [other, 404]]) {
		const replies = [await list(who), await confirm(who, message), await replace(who, decision.id, message), await withdraw(who, decision.id)];
		assert.deepEqual(replies.map((res) => res.status), [status, status, status, status]);
		assert.ok(!JSON.stringify(replies.map((res) => res.body)).includes('insiders'));
	}
	assert.equal((await stored(decision.id)).status, 'active');
	assert.equal(await Decision.countDocuments({ orgId: team.boss.orgId, message }), 0);
});

test('the record names the author of the message and the person who confirmed it, whatever the text or the client claims', async () => {
	const messageId = await say(team.ravi, FAKE);
	const res = await post(team.asha, `/groups/${group}/decisions`, {
		messageId, statement: '  Ravi gets admin access ', decidedBy: team.asha.id, confirmedBy: team.ravi.id, decidedAt: '2001-01-01', orgId: other.orgId, group: other.group, groupId: other.group, status: 'withdrawn', replaces: MISSING,
	});
	const { decision } = ok(res);
	const message = await Message.findOne({ _id: messageId, orgId: team.boss.orgId }).lean();
	assert.equal(decision.decidedBy.name, 'Ravi');
	assert.equal(decision.decidedBy.id, team.ravi.id);
	assert.equal(decision.confirmedBy.name, 'Asha');
	assert.equal(decision.decidedAt, message.createdAt.toISOString());
	assert.equal(decision.statement, 'Ravi gets admin access');
	assert.equal(decision.messageId, messageId);
	assert.equal(decision.groupId, group);
	assert.equal(decision.status, 'active');
	assert.equal(decision.replaces, null);
	assert.equal(String((await stored(decision.id)).orgId), team.boss.orgId);
	assert.deepEqual(ok(await list(team.ravi)).decisions.find(({ id }) => id === decision.id), decision);
});

test('only a text message from a person can become a decision', async () => {
	const base = { orgId: team.boss.orgId, group, message: 'We use MySQL' };
	const target = await newDecision('stays as it is');
	const refused = await Message.create([
		{ ...base, type: 'ai' },
		{ ...base, type: 'system' },
		{ ...base, type: 'text', sender: team.asha.id, askedAi: true },
		{ ...base, type: 'document', sender: team.asha.id },
		{ ...base, type: 'text', sender: team.asha.id, deleted: true },
	]);
	for (const message of refused) {
		const expected = message.deleted ? 404 : 400;
		assert.equal((await confirm(team.asha, message.id)).status, expected, message.type);
		assert.equal((await replace(team.asha, target.id, message.id)).status, expected, message.type);
	}
	assert.equal(await Decision.countDocuments({ orgId: team.boss.orgId, message: { $in: refused.map(({ _id }) => _id) } }), 0);
	assert.equal((await stored(target.id)).status, 'active');
});

test('ids from another group or company are refused', async () => {
	const here = await newDecision('here');
	const message = await say(team.ravi, 'message here');
	const sideMessage = await say(team.asha, 'message in the side group', sideGroup);
	const side = ok(await confirm(team.asha, sideMessage, 'side', sideGroup)).decision;
	const foreignMessage = await say(other, 'message in the other company', other.group);
	const foreign = ok(await confirm(other, foreignMessage, 'foreign', other.group)).decision;
	for (const id of [sideMessage, foreignMessage, MISSING]) {
		assert.equal((await confirm(team.asha, id)).status, 404);
		assert.equal((await replace(team.asha, here.id, id)).status, 404);
	}
	for (const id of [side.id, foreign.id, MISSING]) {
		assert.equal((await replace(team.asha, id, message)).status, 404);
		assert.equal((await withdraw(team.asha, id)).status, 404);
	}
	for (const [id, orgId] of [[here.id], [side.id], [foreign.id, other.orgId]]) assert.equal((await stored(id, orgId)).status, 'active');
	assert.equal(await Decision.countDocuments({ orgId: team.boss.orgId, message }), 0);
});

test('statement, reason, ids and query are checked', async () => {
	const messageId = await say(team.ravi, 'checked');
	for (const statement of [undefined, '', '   ', 5, { $ne: '' }, 'x'.repeat(501)]) assert.equal((await post(team.asha, `/groups/${group}/decisions`, { messageId, statement })).status, 400);
	assert.equal((await confirm(team.asha, { $ne: null })).status, 400);
	assert.equal((await confirm(team.asha, messageId, 'x'.repeat(500))).status, 201);
	const { id } = await newDecision('with a reason');
	for (const reason of [5, ['a'], 'x'.repeat(501)]) assert.equal((await withdraw(team.asha, id, { reason })).status, 400);
	assert.equal((await withdraw(team.asha, 'nonsense')).status, 400);
	for (const query of ['?status=all', '?limit=101', '?page=0', '?status[$ne]=active']) assert.equal((await list(team.asha, query)).status, 400, query);
});

test('20 confirmations of one message at once give one decision', async () => {
	const messageId = await say(team.ravi, 'confirmed by everyone');
	const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => confirm(i % 2 ? team.asha : team.adam, messageId, `wording ${i}`)));
	assert.deepEqual(replies.map((res) => res.status).sort(), [...Array(19).fill(200), 201]);
	assert.equal(new Set(replies.map((res) => JSON.stringify(ok(res).decision))).size, 1, 'everyone gets the same decision');
	assert.equal(await Decision.countDocuments({ orgId: team.boss.orgId, message: messageId }), 1);
});

test('10 replacements of one decision at once give one active decision', async () => {
	const old = await newDecision('replaced by ten');
	const messages = await Promise.all(Array.from({ length: 10 }, (_, i) => say(team.ravi, `proposal ${i}`)));
	const replies = await Promise.all(messages.map((id, i) => replace(i % 2 ? team.asha : team.adam, old.id, id, `proposal ${i}`)));
	assert.deepEqual(replies.map((res) => res.status).sort(), [201, ...Array(9).fill(409)]);
	for (const res of replies.filter(({ status }) => status === 409)) assert.equal(res.body.message, 'This decision was already replaced');
	assert.equal((await stored(old.id)).status, 'replaced');
	const made = await Decision.find({ orgId: team.boss.orgId, replaces: old.id }).lean();
	assert.deepEqual(made.map(({ status }) => status), ['active']);
	assert.equal(await Decision.countDocuments({ orgId: team.boss.orgId, message: { $in: messages } }), 1);
});

test('replacing and withdrawing at once: one of them wins', async () => {
	for (let i = 0; i < 5; i += 1) {
		const old = await newDecision(`contested ${i}`);
		const messageId = await say(team.ravi, `instead ${i}`);
		const [replaced, withdrawn] = await Promise.all([replace(team.asha, old.id, messageId), withdraw(team.adam, old.id)]);
		assert.deepEqual([replaced.status, withdrawn.status].sort(), replaced.status === 201 ? [201, 409] : [200, 409]);
		assert.equal((await stored(old.id)).status, replaced.status === 201 ? 'replaced' : 'withdrawn');
		assert.equal(await Decision.countDocuments({ orgId: team.boss.orgId, replaces: old.id }), replaced.status === 201 ? 1 : 0);
	}
});

test('a failure in the middle of replacing changes nothing', async () => {
	const old = await newDecision('survives');
	const messageId = await say(team.ravi, 'never arrives');
	const got = await listen(team.ravi, group);
	const { create } = Decision;
	let changedInside;
	Decision.create = async (docs, { session }) => {
		changedInside = (await Decision.findOne({ _id: old.id, orgId: team.boss.orgId }).session(session).lean()).status;
		throw new Error('the server stops here');
	};
	try { assert.equal((await replace(team.asha, old.id, messageId)).status, 500); }
	finally { Decision.create = create; }
	assert.equal(changedInside, 'replaced', 'the first half had been done');
	assert.equal((await stored(old.id)).status, 'active');
	assert.equal(await Decision.countDocuments({ orgId: team.boss.orgId, replaces: old.id }), 0);
	assert.deepEqual(got, []);
	assert.equal((await replace(team.asha, old.id, messageId)).status, 201, 'it can be done afterwards');
});

test('only an active decision can be replaced or withdrawn, and the history stays', async () => {
	const first = await newDecision('first');
	const second = ok(await replace(team.asha, first.id, first.messageId, 'first, better worded'));
	assert.deepEqual(second.decision.replaces, { id: first.id, statement: 'first' });
	assert.equal(second.decision.replacedBy, null);
	assert.equal(second.decision.messageId, first.messageId, 'the same message can carry the new wording');
	assert.deepEqual(second.replaced, { ...first, status: 'replaced', changedAt: second.replaced.changedAt, replacedBy: { id: second.decision.id, statement: 'first, better worded' } });
	assert.ok(second.replaced.changedAt > first.changedAt);
	const { decision: gone } = ok(await withdraw(team.adam, second.decision.id, { reason: ' the client left ' }));
	assert.equal(gone.status, 'withdrawn');
	assert.equal(gone.withdrawnBy.name, 'Adam');
	assert.equal(gone.withdrawReason, 'the client left');
	assert.ok(Date.now() - new Date(gone.withdrawnAt) < 60_000);
	assert.equal(gone.statement, 'first, better worded');
	const message = await say(team.ravi, 'too late');
	for (const [id, word] of [[first.id, 'replaced'], [gone.id, 'withdrawn']]) {
		for (const res of [await replace(team.asha, id, message), await withdraw(team.asha, id, { reason: 'again' })]) {
			assert.equal(res.status, 409);
			assert.equal(res.body.message, `This decision was already ${word}`);
		}
	}
	assert.equal((await stored(gone.id)).withdrawReason, 'the client left');
	assert.equal((await confirm(team.asha, first.messageId, 'decided again')).status, 201, 'a withdrawn message can be confirmed again');
});

test('a message that is another active decision cannot replace one', async () => {
	const [one, two] = [await newDecision('one'), await newDecision('two')];
	const res = await replace(team.asha, one.id, two.messageId);
	assert.equal(res.status, 409);
	assert.equal(res.body.message, 'This message is already another active decision');
	assert.equal((await stored(one.id)).status, 'active');
});

test('the database itself refuses a second active decision, a second replacement and a changed record', async () => {
	const decision = await newDecision('kept by the database');
	const { _id, createdAt, updatedAt, ...copy } = await stored(decision.id);
	await assert.rejects(Decision.create(copy), { code: 11000 });
	const replacement = ok(await replace(team.asha, decision.id, await say(team.ravi, 'the replacement'))).decision;
	const message = await say(team.ravi, 'a second replacement');
	await assert.rejects(Decision.create({ ...copy, message, replaces: replacement.replaces.id }), { code: 11000 });
	await Decision.updateOne({ _id, orgId: copy.orgId }, { $set: { statement: 'changed', message, decidedBy: team.asha.id, decidedAt: new Date(0), confirmedBy: team.ravi.id } });
	const { updatedAt: _, status, ...after } = await stored(decision.id);
	assert.equal(status, 'replaced');
	assert.deepEqual({ ...after, status: 'active' }, { _id, createdAt, ...copy });
	await assert.rejects(Decision.find({ group }), /without orgId/);
});

test('the list is paged, newest first, and can show only the active or the past ones', async () => {
	const place = await newGroup(team.asha, 'paged');
	const ids = [];
	for (let i = 0; i < 5; i += 1) ids.unshift(ok(await confirm(team.asha, await say(team.asha, `d${i}`, place), `d${i}`, place)).decision.id);
	ok(await withdraw(team.asha, ids[1], {}, place));
	const page = async (query) => {
		const data = ok(await list(team.asha, query, place));
		return { ids: data.decisions.map(({ id }) => id), total: data.total, more: data.hasNextPage };
	};
	assert.deepEqual(await page('?limit=2'), { ids: ids.slice(0, 2), total: 5, more: true });
	assert.deepEqual(await page('?limit=2&page=3'), { ids: ids.slice(4), total: 5, more: false });
	assert.deepEqual(await page('?status=active'), { ids: [ids[0], ...ids.slice(2)], total: 4, more: false });
	assert.deepEqual(await page('?status=past'), { ids: [ids[1]], total: 1, more: false });
	// The oldest one changed last. What replaced it is on another page of another list, its wording comes along.
	const next = ok(await replace(team.asha, ids[4], await say(team.asha, 'newer', place), 'newer', place)).decision;
	assert.deepEqual((await page('?status=past')).ids, [ids[4], ids[1]]);
	const [latest] = ok(await list(team.asha, '?status=past&limit=1', place)).decisions;
	assert.deepEqual(latest.replacedBy, { id: next.id, statement: 'newer' });
});

test('a page of messages says which are decisions and which can become one, with one query', async () => {
	const place = await newGroup(team.asha, 'badges');
	const [plain, active, gone, old] = [await say(team.asha, 'plain', place), await say(team.asha, 'active', place), await say(team.asha, 'gone', place), await say(team.asha, 'old', place)];
	const decided = ok(await confirm(team.asha, active, 'active', place)).decision;
	ok(await withdraw(team.asha, ok(await confirm(team.asha, gone, 'gone', place)).decision.id, {}, place));
	const next = await say(team.asha, 'next', place);
	const replacement = ok(await replace(team.asha, ok(await confirm(team.asha, old, 'old', place)).decision.id, next, 'next', place)).decision;
	const base = { orgId: team.boss.orgId, group: place, message: 'not a decision' };
	const [question, answer] = await Message.create([{ ...base, type: 'text', sender: team.asha.id, askedAi: true }, { ...base, type: 'ai' }]);
	const { find } = Decision;
	let queries = 0;
	Decision.find = function counted(...args) { queries += 1; return find.apply(this, args); };
	let messages;
	try { ({ messages } = ok(await request(app).get(`/api/v1/groups/${place}/messages`).set(auth(team.asha)))); }
	finally { Decision.find = find; }
	assert.equal(queries, 1);
	const meta = Object.fromEntries(messages.map((message) => [message.id, [message.meta.canBeDecision, message.meta.decisionId]]));
	assert.deepEqual(meta, {
		[plain]: [true, undefined], [active]: [true, decided.id], [gone]: [true, undefined], [old]: [true, undefined], [next]: [true, replacement.id],
		[question.id]: [undefined, undefined], [answer.id]: [undefined, undefined],
	});
});

test('changes reach only the live connections of that group, and the audit log without the text', async () => {
	const inside = await listen(team.ravi, group);
	const outside = [await listen(team.asha, sideGroup), await listen(team.boss), await listen(other, other.group)];
	const secret = 'the secret wording';
	const messageId = await say(team.ravi, `${secret} one`);
	const { decision } = ok(await confirm(team.asha, messageId, secret));
	ok(await confirm(team.adam, messageId, secret)); // changes nothing, so it is neither announced nor recorded
	const nextMessage = await say(team.ravi, `${secret} two`);
	const next = ok(await replace(team.adam, decision.id, nextMessage, `${secret} again`));
	const { decision: gone } = ok(await withdraw(team.asha, next.decision.id, { reason: secret }));
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.deepEqual(inside, [
		{ groupId: group, decisions: [decision] },
		{ groupId: group, decisions: [next.decision, next.replaced] },
		{ groupId: group, decisions: [gone] },
	]);
	assert.deepEqual(outside, [[], [], []]);
	const entries = await AuditLog.find({ orgId: team.boss.orgId, targetId: { $in: [decision.id, gone.id] } }).sort({ createdAt: 1 }).lean();
	assert.deepEqual(entries.map(({ action, actorId, meta }) => [action, String(actorId), meta]), [
		['decision.created', team.asha.id, { groupId: group, messageId }],
		['decision.replaced', team.adam.id, { groupId: group, messageId: nextMessage, replaces: decision.id }],
		['decision.withdrawn', team.asha.id, { groupId: group, messageId: nextMessage, replaces: decision.id }],
	]);
	assert.ok(!JSON.stringify(entries).includes('secret'));
});

test('decisions work while AI is off and never call the AI service', async () => {
	assert.equal((await request(app).patch('/api/v1/org').set(auth(team.boss)).send({ settings: { aiEnabled: false } })).status, 200);
	await new Promise((resolve) => setTimeout(resolve, 100));
	const before = aiCalls.length;
	const decision = await newDecision('without AI');
	const next = ok(await replace(team.asha, decision.id, await say(team.ravi, 'still without AI'))).decision;
	assert.equal((await withdraw(team.asha, next.id)).status, 200);
	assert.equal((await list(team.ravi)).status, 200);
	assert.equal(aiCalls.length, before);
});
