// "What did I miss?": the right messages, only for the person who asks, and records that need no AI.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import GroupMember from '../src/models/GroupMember.js';
import Message from '../src/models/Message.js';

const PASSWORD = 'correct-horse-1';
const HOUR = 60 * 60 * 1000;
const team = {};
let app;
let other;

const call = (who, method, path, body) => request(app)[method](`/api/v1${path}`).set({ Authorization: `Bearer ${who.token}` }).send(body);
const ok = (res) => {
	assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
	return res.body.data;
};
async function company(slug) {
	const { token, user, organization } = ok(await request(app).post('/api/v1/auth/signup-company').send({ companyName: slug, slug, ownerName: 'Asha', loginId: 'asha', password: PASSWORD }));
	return { token, id: user.id, orgId: organization.id, slug };
}
async function person(boss, name) {
	const loginId = name.toLowerCase();
	const made = ok(await call(boss, 'post', '/org/users', { name, loginId }));
	const first = ok(await request(app).post('/api/v1/auth/login').send({ orgSlug: boss.slug, loginId, password: made.temporaryPassword }));
	const { token } = ok(await call(first, 'post', '/auth/change-password', { currentPassword: made.temporaryPassword, newPassword: `${loginId}-own-pass-1` }));
	return { token, id: made.user.id };
}
const newGroup = async (who, name, members = []) => {
	const { id } = ok(await call(who, 'post', '/groups', { name, visibility: 'private' })).group;
	for (const member of members) ok(await call(who, 'post', `/groups/${id}/members`, { userId: member.id }));
	return id;
};
const say = async (who, group, message, more = {}) => ok(await call(who, 'post', `/groups/${group}/messages`, { message, ...more })).message.id;
const read = (who, group, id) => call(who, 'patch', `/groups/${group}/messages/${id}/read`);
const state = async (who, group) => ok(await call(who, 'get', `/groups/${group}/read-state`));
const catchUp = (who, group, body) => call(who, 'post', `/groups/${group}/catch-up`, body);
const counts = async (who, group, body) => { const { messages, nothingNew } = ok(await catchUp(who, group, body)); return [messages.total, messages.fromOthers, nothingNew]; };
const decide = async (group, statement) => ok(await call(team.asha, 'post', `/groups/${group}/decisions`, { messageId: await say(team.meera, group, statement), statement })).decision;

before(async () => {
	app = await startTestEnv();
	team.asha = await company('catch-a');
	[team.ravi, team.meera] = await Promise.all(['Ravi', 'Meera'].map((name) => person(team.asha, name)));
	other = await company('catch-b');
	other.group = await newGroup(other, 'team');
});
after(stopTestEnv);

test('the read state gives the last-read message and counts only what others wrote', async () => {
	const group = await newGroup(team.asha, 'read state', [team.ravi, team.meera]);
	assert.deepEqual(await state(team.ravi, group), { lastReadMessageId: null, unreadCount: 0 });
	const first = await say(team.meera, group, 'one');
	await say(team.ravi, group, 'my own');
	await say(team.asha, group, 'two');
	await Message.create([{ orgId: team.asha.orgId, group, sender: team.meera.id, type: 'text', askedAi: true, message: 'a question to the AI' }, { orgId: team.asha.orgId, group, type: 'ai', message: 'its answer' }]);
	assert.deepEqual(await state(team.ravi, group), { lastReadMessageId: null, unreadCount: 2 }, 'a new member');
	ok(await read(team.ravi, group, first));
	assert.deepEqual(await state(team.ravi, group), { lastReadMessageId: first, unreadCount: 1 });
	assert.equal((await state(team.meera, group)).lastReadMessageId, null, 'each member has their own');
});

test('the range starts after the given message, whatever another tab has read since', async () => {
	const group = await newGroup(team.asha, 'tabs', [team.ravi, team.meera]);
	const first = await say(team.meera, group, 'one');
	ok(await read(team.ravi, group, first));
	const { lastReadMessageId } = await state(team.ravi, group); // the first tab
	await say(team.meera, group, 'two');
	await say(team.ravi, group, 'my own');
	const last = await say(team.asha, group, 'three');
	ok(await read(team.ravi, group, last)); // the second tab shows everything
	assert.equal((await state(team.ravi, group)).unreadCount, 0);
	assert.deepEqual(await counts(team.ravi, group, { after: lastReadMessageId }), [3, 2, false]);
	assert.deepEqual(await counts(team.ravi, group, { after: last }), [0, 0, true]);
	assert.deepEqual(await counts(team.ravi, group, { period: 'all' }), [4, 3, false], 'a new member');
});

test('messages of one moment are neither lost nor repeated, and periods go by time', async () => {
	const group = await newGroup(team.asha, 'times', [team.ravi]);
	const at = (hours) => new Date(Date.now() - hours * HOUR);
	const same = at(1);
	const made = await Message.insertMany([at(24 * 8), at(30), same, same, same].map((createdAt, i) => ({ orgId: team.asha.orgId, group, sender: team.asha.id, type: 'text', message: `m${i}`, createdAt })));
	assert.deepEqual(await counts(team.ravi, group, { after: made[3].id }), [1, 1, false]);
	assert.deepEqual(await counts(team.ravi, group, { period: '24h' }), [3, 3, false]);
	assert.deepEqual(await counts(team.ravi, group, { period: '7d' }), [4, 4, false]);
	assert.deepEqual(await counts(team.ravi, group, { period: 'all' }), [5, 5, false]);
});

test('nothing new, and only own messages new', async () => {
	const group = await newGroup(team.asha, 'quiet', [team.ravi]);
	assert.deepEqual(await counts(team.ravi, group, { period: 'all' }), [0, 0, true]);
	const mine = await say(team.ravi, group, 'hello');
	await say(team.ravi, group, 'anyone?');
	assert.deepEqual(await counts(team.ravi, group, { after: mine }), [1, 0, true]);
	assert.deepEqual(await counts(team.ravi, group, { period: 'all' }), [2, 0, true]);
});

test('decisions made, replaced and withdrawn in the period come from the records', async () => {
	const group = await newGroup(team.asha, 'decisions', [team.ravi, team.meera]);
	const [old, gone, kept] = [await decide(group, 'We use PostgreSQL'), await decide(group, 'Lunch is at noon'), await decide(group, 'The logo is blue')];
	const start = await say(team.meera, group, 'We decided to paint the office');
	ok(await read(team.ravi, group, start));
	const made = await decide(group, 'We launch in March');
	const next = ok(await call(team.asha, 'post', `/groups/${group}/decisions/${old.id}/replace`, { messageId: await say(team.meera, group, 'MySQL it is'), statement: 'We use MySQL' })).decision;
	ok(await call(team.asha, 'post', `/groups/${group}/decisions/${gone.id}/withdraw`, { reason: 'too early' }));
	const data = ok(await catchUp(team.ravi, group, { after: start }));
	assert.deepEqual(data.decisions.map((d) => [d.change, d.statement, d.replaces?.statement, d.confirmedBy.name, d.decidedBy.name]), [
		['withdrawn', 'Lunch is at noon', undefined, 'Asha', 'Meera'],
		['replaced', 'We use MySQL', 'We use PostgreSQL', 'Asha', 'Meera'],
		['made', 'We launch in March', undefined, 'Asha', 'Meera'],
	]);
	assert.deepEqual([data.decisions[1].source.senderName, data.decisions[1].source.snippet], ['Meera', 'MySQL it is'], 'the original words');
	assert.deepEqual([data.decisions[1].id, data.decisions[2].id, data.decisionsNotShown], [next.id, made.id, 0]);
	const all = ok(await catchUp(team.ravi, group, { period: 'all' })).decisions.map(({ id }) => id);
	assert.deepEqual([all.includes(kept.id), all.includes(old.id)], [true, false], 'a replaced one is named by the one that replaced it');
	// Confirmed without any new message: still news.
	const last = await say(team.meera, group, 'We decided on Fridays off');
	ok(await call(team.asha, 'post', `/groups/${group}/decisions`, { messageId: last, statement: 'Fridays off' }));
	const news = ok(await catchUp(team.ravi, group, { after: last }));
	assert.deepEqual([news.messages.total, news.nothingNew, news.decisions[0].statement], [0, false, 'Fridays off']);
});

test('mentions of the person who asks, from the saved mentions only', async () => {
	const group = await newGroup(team.asha, 'mentions', [team.ravi, team.meera]);
	const before = await say(team.meera, group, 'early, @Ravi', { mentions: [{ user: team.ravi.id }] });
	const id = await say(team.meera, group, 'Please look, @Ravi', { mentions: [{ user: team.ravi.id }] });
	await say(team.meera, group, 'Please look, @Asha', { mentions: [{ user: team.asha.id }] });
	await say(team.asha, group, 'Ravi and @Ravi are only typed here');
	await say(team.ravi, group, 'me, @Ravi', { mentions: [{ user: team.ravi.id }] });
	const { mentions, mentionsNotShown } = ok(await catchUp(team.ravi, group, { after: before }));
	assert.deepEqual(mentions.map((m) => [m.messageId, m.senderName, m.senderRole, m.snippet]), [[id, 'Meera', 'member', 'Please look, @Ravi']]);
	assert.equal(mentionsNotShown, 0);
});

test('only members, and only with a message of this group', async () => {
	const group = await newGroup(team.asha, 'closed', [team.ravi]);
	const elsewhere = await newGroup(team.asha, 'elsewhere', [team.ravi]);
	const [here, there, foreign] = [await say(team.asha, group, 'here'), await say(team.asha, elsewhere, 'there'), await say(other, other.group, 'foreign')];
	for (const [who, status] of [[team.meera, 403], [other, 404]]) {
		assert.equal((await catchUp(who, group, { period: 'all' })).status, status);
		assert.equal((await call(who, 'get', `/groups/${group}/read-state`)).status, status);
	}
	for (const id of [there, foreign, 'f'.repeat(24)]) assert.equal((await catchUp(team.ravi, group, { after: id })).status, 404);
	for (const body of [{}, { after: here, period: 'all' }, { after: 'x' }, { after: { $gt: '' } }, { after: null }, { period: '1y' }, { period: 'toString' }, { period: ['all'] }, { period: 'all', timeZone: '<b>' }]) {
		assert.equal((await catchUp(team.ravi, group, body)).status, 400, JSON.stringify(body));
	}
	assert.equal((await catchUp(team.ravi, group, { period: 'all' })).headers['cache-control'], 'no-store');
	await GroupMember.updateOne({ orgId: team.asha.orgId, group, user: team.ravi.id }, { $set: { banned: true } });
	assert.equal((await catchUp(team.ravi, group, { period: 'all' })).status, 403);
});
