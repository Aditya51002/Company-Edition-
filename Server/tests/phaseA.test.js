import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Group from '../src/models/Group.js';
import Organization from '../src/models/Organization.js';
import User from '../src/models/User.js';
import { createAiOrchestrator } from '../src/services/rag/aiOrchestrator.service.js';
import { initializeSocketServer } from '../src/socket/index.js';
import { registerChatSocketHandlers } from '../src/socket/chat.socket.js';
import { validateAiAskBody } from '../src/validators/ai.validator.js';
import { SOCKET_EVENTS } from '../src/utils/socket.utils.js';

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
const auth = (token) => ({ Authorization: `Bearer ${token}` });
let app;

before(async () => {
	app = await startTestEnv();
});
after(stopTestEnv);

describe('socket ai:ask', () => {
	test('without CODE_REVIEW: stream is forced off (no ai:delta) and exactly one new-message is emitted', async (t) => {
		const orgId = new mongoose.Types.ObjectId().toString();
		const groupId = new mongoose.Types.ObjectId().toString();
		const userId = new mongoose.Types.ObjectId().toString();

		// A real Server so the orchestrator's getIO() and the handler's io are the same object.
		const io = initializeSocketServer(undefined, { logger: silentLogger });
		const emits = [];
		io.to = (room) => ({ emit: (event, data) => emits.push({ room, event, data }) });

		const originalFindOne = Group.findOne;
		Group.findOne = () => ({ select: () => ({ populate: () => ({ lean: async () => ({ orgId, name: 'G', aiConfiguration: { capabilities: {} } }) }) }) });
		t.after(() => { Group.findOne = originalFindOne; });
		// The account and company checks on the socket event; nobody in this test is stored.
		const [originalUser, originalOrg] = [User.findOne, Organization.findById];
		User.findOne = () => ({ select: () => ({ lean: async () => ({ accountStatus: 'active' }) }) });
		Organization.findById = () => ({ select: () => ({ lean: async () => ({ status: 'active' }) }) });
		t.after(() => { User.findOne = originalUser; Organization.findById = originalOrg; });

		let sentBody;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async (_url, init) => {
			sentBody = JSON.parse(init.body);
			if (sentBody.stream) {
				const sse = 'event: delta\ndata: {"text":"leak"}\n\nevent: complete\ndata: {"answer":"done"}\n\n';
				return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
			}
			return new Response(JSON.stringify({ answer: 'done' }), { status: 200 });
		};
		t.after(() => { globalThis.fetch = originalFetch; });

		const orchestrator = createAiOrchestrator({
			decisions: { listDecisions: async () => ({ items: [], total: 0 }) },
			messages: {
				requireMembership: async () => {},
				memberNames: async () => [],
				createUserMessage: async (args) => ({ _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...args }),
				getRecentConversation: async () => [],
				createSystemMessage: async (args) => ({ _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...args }),
			},
			detector: { detectIntent: () => ({}) },
			policyEngine: { authorizeRequest: () => ({ allowed: true }) },
			logger: silentLogger,
		});
		let askPromise;
		const handlers = {};
		registerChatSocketHandlers({
			io,
			socket: { id: 's', user: { _id: userId, orgId }, on: (event, fn) => { handlers[event] = fn; }, emit() {} },
			groupService: { verifyMemberAccess: async () => ({ role: 'member' }) },
			messageService: {},
			presenceService: {},
			aiOrchestratorService: { ask: (args) => (askPromise = orchestrator.ask(args)) },
			logger: silentLogger,
		});

		await handlers[SOCKET_EVENTS.AI_ASK]({ groupId, question: 'summarise the plan', stream: true }, () => {});
		await askPromise;

		assert.equal(sentBody.stream, false);
		assert.equal(emits.filter((e) => e.event === SOCKET_EVENTS.AI_DELTA).length, 0);
		// The question, then the answer.
		assert.equal(emits.filter((e) => e.event === SOCKET_EVENTS.MESSAGE_NEW).length, 2);
	});
});

describe('upload hardening', () => {
	let ownerToken;
	let outsiderToken;
	let groupId;

	before(async () => {
		const signup = await request(app).post('/api/v1/auth/signup-company').send({ companyName: 'up-a', slug: 'up-a', ownerName: 'Owner', loginId: 'owner', password: 'owner-password-1' });
		ownerToken = signup.body.data.token;
		const group = await request(app).post('/api/v1/groups').set(auth(ownerToken)).send({ name: 'Uploads', visibility: 'private' });
		groupId = group.body.data.group.id;
		const res = await request(app).post('/api/v1/org/users').set(auth(ownerToken)).send({ name: 'Outsider', loginId: 'outsider' });
		const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: 'up-a', loginId: 'outsider', password: res.body.data.temporaryPassword });
		const changed = await request(app).post('/api/v1/auth/change-password').set(auth(login.body.data.token)).send({ currentPassword: res.body.data.temporaryPassword, newPassword: 'outsider-pass-1' });
		outsiderToken = changed.body.data.token;
	});

	test('an oversized file gets 413, not 500', async () => {
		const big = Buffer.alloc(10 * 1024 * 1024 + 1, 'a');
		const res = await request(app).post(`/api/v1/groups/${groupId}/documents`).set(auth(ownerToken)).attach('documents', big, 'big.pdf');
		assert.equal(res.status, 413, JSON.stringify(res.body));
		assert.equal(res.body.message, '"big.pdf": File is too large (max 10 MB)');
	});

	test('a non-member upload gets 404', async () => {
		const res = await request(app).post(`/api/v1/groups/${groupId}/documents`).set(auth(outsiderToken)).attach('documents', Buffer.from('%PDF-1.4'), 'a.pdf');
		assert.equal(res.status, 404);
	});

	test('helmet headers are set', async () => {
		const res = await request(app).get('/api/v1/health');
		assert.equal(res.headers['x-content-type-options'], 'nosniff');
	});
});

test('question must be 1-4000 characters after trimming', () => {
	const groupId = new mongoose.Types.ObjectId().toString();
	assert.throws(() => validateAiAskBody({ groupId, question: '   ' }), (error) => error.statusCode === 400);
	assert.throws(() => validateAiAskBody({ groupId, question: 'x'.repeat(4001) }), (error) => error.statusCode === 400);
	assert.equal(validateAiAskBody({ groupId, question: ` ${'x'.repeat(4000)} ` }).groupId, groupId);
});
