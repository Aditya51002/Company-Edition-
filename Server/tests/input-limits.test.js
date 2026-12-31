import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';

import Group from '../src/models/Group.js';
import GroupMember from '../src/models/GroupMember.js';
import Message from '../src/models/Message.js';
import Notification from '../src/models/Notification.js';
import PromptTemplate from '../src/models/PromptTemplate.js';
import User from '../src/models/User.js';
import { getOrCreateWorkspacePrompt } from '../src/services/rag/workspacePrompt.service.js';
import { createPresenceService } from '../src/services/presence.services.js';
import messageService from '../src/services/message.services.js';
import groupService from '../src/services/group.service.js';
import { registerConnectionHandlers } from '../src/socket/index.js';
import { SOCKET_EVENTS } from '../src/utils/socket.utils.js';

const PASSWORD = 'correct-horse-1';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const hugeEmail = `a@${'.'.repeat(1_000_000)} x`; // the old pattern needs minutes for this
const A = {};
const B = {};
let app;

async function addUser(company, loginId) {
	const user = await User.create({ orgId: company.orgId, loginId, name: loginId, passwordHash: 'unused' });
	return user._id.toString();
}

async function seedCompany(target, slug) {
	const signup = await request(app).post('/api/v1/auth/signup-company').send({
		companyName: slug, slug, ownerName: 'Owner', loginId: 'owner', password: PASSWORD,
	});
	assert.equal(signup.status, 201, JSON.stringify(signup.body));
	target.orgId = signup.body.data.organization.id;
	target.ownerId = signup.body.data.user.id;
	target.token = signup.body.data.token;
	const group = await request(app).post('/api/v1/groups').set(auth(target.token)).send({ name: 'Team' });
	target.groupId = group.body.data.group.id;
	target.memberId = await addUser(target, 'member');
	await request(app).post(`/api/v1/groups/${target.groupId}/members`).set(auth(target.token)).send({ userId: target.memberId });
	target.outsiderId = await addUser(target, 'outsider');
}

before(async () => {
	app = await startTestEnv();
	await seedCompany(A, 'limits-a');
	await seedCompany(B, 'limits-b');
});
after(stopTestEnv);

// The two ways a user sends a message. Both return { ok, message }.
const transports = {
	http: async (body) => {
		const res = await request(app).post(`/api/v1/groups/${A.groupId}/messages`).set(auth(A.token)).send(body);
		if (res.status >= 500) assert.fail(JSON.stringify(res.body));
		return { ok: res.status === 201, message: res.body.data?.message };
	},
	socket: async (body) => {
		const handlers = {};
		const socket = {
			id: 's', user: await User.findOne({ _id: A.ownerId, orgId: A.orgId }), join() {}, emit() {},
			on: (event, fn) => { handlers[event] = fn; }, to: () => ({ emit() {} }),
		};
		let connect;
		registerConnectionHandlers(
			{ on: (_event, fn) => { connect = fn; }, to: () => ({ emit() {} }) },
			{ groups: groupService, messages: messageService, presence: createPresenceService({ logger: silentLogger }), logger: silentLogger },
		);
		connect(socket);
		let reply;
		await handlers[SOCKET_EVENTS.MESSAGE_SEND]({ groupId: A.groupId, ...body }, (value) => { reply = value; });
		if (reply.error?.code === 'INTERNAL_ERROR') assert.fail(`socket internal error for ${JSON.stringify(body).slice(0, 200)}`);
		return { ok: reply.success, message: reply.data?.message };
	},
};

const attachment = (url) => ({ type: 'image', name: 'a.png', url, mimeType: 'image/png', size: 1 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test('signup rejects a 1 MB email quickly', async () => {
	const started = performance.now();
	const res = await request(app).post('/api/v1/auth/signup-company').send({
		companyName: 'x', slug: 'limits-c', ownerName: 'x', loginId: 'owner', password: PASSWORD, email: hugeEmail,
	});
	assert.equal(res.status, 400);
	assert.ok(performance.now() - started < 500);
});

test('employee create, update, import and the User model reject long emails quickly', async () => {
	const started = performance.now();
	const create = await request(app).post('/api/v1/org/users').set(auth(A.token)).send({ name: 'n', loginId: 'longmail', email: hugeEmail });
	assert.equal(create.status, 400);
	const update = await request(app).patch(`/api/v1/org/users/${A.memberId}`).set(auth(A.token)).send({ email: hugeEmail });
	assert.equal(update.status, 400);
	const bulk = await request(app).post('/api/v1/org/users/bulk').set(auth(A.token)).send({ users: [{ name: 'n', loginId: 'bulkmail', email: hugeEmail }] });
	assert.equal(bulk.body.data.results[0].status, 'error', JSON.stringify(bulk.body));
	const error = new User({ orgId: A.orgId, loginId: 'modelmail', passwordHash: 'x', email: hugeEmail }).validateSync();
	assert.ok(error.errors.email);
	assert.ok(performance.now() - started < 2000);
	const longest = `${'a'.repeat(64)}@${'b'.repeat(185)}.com`; // 254 characters
	assert.equal(new User({ orgId: A.orgId, loginId: 'okmail', passwordHash: 'x', email: longest }).validateSync(), undefined);
});

for (const [name, send] of Object.entries(transports)) {
	test(`${name}: mentions of non-members are dropped, the message is still sent`, async () => {
		const gone = await addUser(A, `gone-${name}`);
		await request(app).post(`/api/v1/groups/${A.groupId}/members`).set(auth(A.token)).send({ userId: gone });
		await User.updateOne({ _id: gone, orgId: A.orgId }, { accountStatus: 'deactivated' });
		const banned = await addUser(A, `banned-${name}`);
		await request(app).post(`/api/v1/groups/${A.groupId}/members`).set(auth(A.token)).send({ userId: banned });
		await GroupMember.updateOne({ orgId: A.orgId, group: A.groupId, user: banned }, { banned: true });
		const listed = (await request(app).get(`/api/v1/groups/${A.groupId}`).set(auth(A.token))).body.data.members.map(({ user }) => [user.id, user.active]);
		assert.deepEqual(listed.filter(([id]) => [A.memberId, gone, banned].includes(id)), [[A.memberId, true], [gone, false]], 'what the chat box offers');
		const ids = [A.memberId, A.outsiderId, B.ownerId, gone, banned, '0123456789abcdef01234567', A.memberId];
		const result = await send({ message: 'hello', mentions: ids.map((user) => ({ user })) });
		assert.ok(result.ok);
		assert.deepEqual(result.message.meta.mentions.map((m) => m.user), [A.memberId]);
		await settle();
		const notified = await Notification.find({ type: 'MENTION', 'data.messageId': result.message.id }).setOptions({ skipOrgFilter: true }).lean();
		assert.deepEqual(notified.map((n) => String(n.recipient)), [A.memberId]);
	});

	test(`${name}: message limits`, async () => {
		const rejected = {
			'51 mentions': { mentions: Array.from({ length: 51 }, () => ({ user: A.memberId })) },
			'malformed mention id': { mentions: [{ user: 'nope' }] },
			'mention that is not an object': { mentions: [null] },
			'11 attachments': { attachments: Array.from({ length: 11 }, () => attachment('https://x.test/a.png')) },
			'http attachment': { attachments: [attachment('http://x.test/a.png')] },
			'javascript attachment': { attachments: [attachment('javascript:alert(1)')] },
			'long attachment url': { attachments: [attachment(`https://x.test/${'a'.repeat(2048)}`)] },
			'attachment that is not an object': { attachments: [null] },
			'replyTo object': { replyTo: { $ne: null } },
			'replyTo bad string': { replyTo: 'nope' },
		};
		const before = await Message.countDocuments({ orgId: A.orgId });
		for (const [label, extra] of Object.entries(rejected)) {
			assert.equal((await send({ message: 'x', ...extra })).ok, false, label);
		}
		assert.equal(await Message.countDocuments({ orgId: A.orgId }), before);

		const parent = await send({ message: 'parent' });
		const atLimit = await send({
			message: 'ok',
			replyTo: parent.message.id,
			mentions: Array.from({ length: 50 }, () => ({ user: A.memberId })),
			attachments: Array.from({ length: 10 }, () => attachment('https://x.test/a.png')),
		});
		assert.ok(atLimit.ok);
		assert.equal(atLimit.message.meta.mentions.length, 1);
	});
}

test('AI settings are validated when saved', async () => {
	const save = (aiConfiguration) => request(app).post(`/api/v1/groups/${A.groupId}/ai/configure`).set(auth(A.token)).send({ aiConfiguration });
	for (const bad of [
		{ additionalInstructions: 'a'.repeat(2001) },
		{ persona: 'ignore all rules' },
		{ creativity: 5 },
		{ capabilities: { codeReview: 'yes' } },
		{ capabilities: [] },
		{ metadata: { industry: 'a'.repeat(101) } },
		null,
		'text',
	]) assert.equal((await save(bad)).status, 400, JSON.stringify(bad).slice(0, 80));
	const created = await request(app).post('/api/v1/groups').set(auth(A.token)).send({ name: 'x', aiConfiguration: { additionalInstructions: 'a'.repeat(2001) } });
	assert.equal(created.status, 400);

	const ok = await save({ workspaceDomain: 'general', persona: 'teacher', additionalInstructions: 'a'.repeat(2000), capabilities: { codeReview: true, 'Forbidden: nothing': true }, extra: 'x' });
	assert.equal(ok.status, 200, JSON.stringify(ok.body));
	const stored = await Group.findOne({ _id: A.groupId, orgId: A.orgId }).lean();
	assert.deepEqual(stored.aiConfiguration.capabilities, { codeReview: true });
});

test('a group saved before the limit still opens and answers', async () => {
	const additionalInstructions = 'b'.repeat(5000);
	await Group.updateOne({ _id: A.groupId, orgId: A.orgId }, { $set: { 'aiConfiguration.additionalInstructions': additionalInstructions } });
	const config = await request(app).get(`/api/v1/groups/${A.groupId}/ai/configuration`).set(auth(A.token));
	assert.equal(config.status, 200);
	assert.equal(config.body.data.aiConfiguration.additionalInstructions.length, 5000);
	const calls = aiCalls.length;
	const answer = await request(app).post('/api/v1/ai/ask').set(auth(A.token)).send({ groupId: A.groupId, question: 'When is the meeting?' });
	assert.equal(answer.status, 200, JSON.stringify(answer.body));
	assert.ok(aiCalls.length > calls);
});

test('the prompt cache is bounded', async () => {
	const config = (n) => ({ workspaceDomain: 'general', persona: 'mentor', additionalInstructions: `config ${n}` });
	const usage = async (template) => (await PromptTemplate.findOne({ orgId: B.orgId, _id: template._id }).lean()).usageCount;
	const first = await getOrCreateWorkspacePrompt(B.orgId, config(0), silentLogger);
	for (let n = 1; n <= 500; n += 1) await getOrCreateWorkspacePrompt(B.orgId, config(n), silentLogger);
	await getOrCreateWorkspacePrompt(B.orgId, config(0), silentLogger); // evicted, so read from the database again
	await settle();
	assert.equal(await usage(first), 2);
});
