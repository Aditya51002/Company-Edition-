import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';

import Document from '../src/models/Document.js';
import User from '../src/models/User.js';
import detector from '../src/services/ai/capabilityDetector.service.js';
import policy from '../src/services/ai/workspacePolicyEngine.service.js';
import responsePolicy from '../src/services/ai/responsePolicy.service.js';
import groupService from '../src/services/group.service.js';
import messageService from '../src/services/message.services.js';
import { createPresenceService } from '../src/services/presence.services.js';
import { createDocumentProcessor } from '../src/services/rag/documentProcessor.service.js';
import { registerConnectionHandlers } from '../src/socket/index.js';
import logger from '../src/utils/logger.js';
import { SOCKET_EVENTS } from '../src/utils/socket.utils.js';

const PASSWORD = 'correct-horse-1';
const SECRET_URL = 'https://ik.imagekit.io/x/plan.pdf?ik-t=999&ik-s=SIGNATURESECRET';
const INTERNAL = `Traceback: QdrantError at ${SECRET_URL} Authorization: Bearer abc.def.ghi`;
const LEAK = /traceback|qdrant|imagekit|SIGNATURESECRET|abc\.def/i;
const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
const DEFAULT_GROUP = { capabilities: { documentQA: true, brainstorming: true } };
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
const A = {};
let app;
const logged = [];
const realConsole = { error: console.error, warn: console.warn };

before(async () => {
	app = await startTestEnv();
	const res = await request(app).post('/api/v1/auth/signup-company').send({ companyName: 'safe', slug: 'safe-ai', ownerName: 'Owner', loginId: 'owner', password: PASSWORD });
	A.token = res.body.data.token;
	A.userId = res.body.data.user.id;
	A.orgId = res.body.data.organization.id;
	const group = await request(app).post('/api/v1/groups').set('Authorization', `Bearer ${A.token}`).send({ name: 'Team' });
	A.groupId = group.body.data.group.id;
	console.error = (line) => logged.push(String(line));
	console.warn = (line) => logged.push(String(line));
});
after(async () => {
	Object.assign(console, realConsole);
	await stopTestEnv();
});

const allowed = (question, aiConfiguration) => policy.authorizeRequest({
	question, aiConfiguration, detectedResult: detector.detectIntent(question),
}).allowed;

test('normal questions pass with default settings', () => {
	const questions = [
		'What did we decide about the database?', 'Summarize what I missed today', 'Why is the release delayed?',
		'Which framework did the head choose for Project X?', 'Who is fixing the payment bug?', 'What is the status of the API task?',
		'When is the client meeting?', 'Did we agree to use Python or Java?', 'What was decided about the login code?',
		'Write a summary of the code review', 'When does the code freeze start?', 'Give me the status of the build script task',
		'Can you write an email about the new component?', 'Who will implement the plan we agreed?',
	];
	for (const question of questions) {
		assert.ok(allowed(question, DEFAULT_GROUP), question);
		assert.ok(allowed(question, {}), question);
	}
});

test('requests to write code stay blocked when code help is off', () => {
	const requests = [
		'Write a Python function to sort a list', 'write me a script that renames files', 'Can you implement binary search?',
		'Please generate SQL for the monthly totals', 'Debug this function for me', 'Fix my React component bug',
		'Show me an implementation of quicksort', 'I need a regex that matches phone numbers', 'How do I implement a linked list?',
		'Summarize this PDF and write a Python script for it', 'write a quicksort in javascript', 'What is wrong here?\n```js\nfoo(\n```',
	];
	for (const question of requests) {
		assert.equal(allowed(question, DEFAULT_GROUP), false, question);
		assert.ok(allowed(question, { capabilities: { codeReview: true, documentQA: true, brainstorming: true } }), question);
	}
});

test('politer wordings are still requests to write code', () => {
	for (const question of [
		'Can you also write a Python function to sort a list?', 'Could you quickly write a script?', 'Hi can you write code for a login page',
		'Also write a function that adds numbers', 'Just give me the SQL query', 'Hello\nplease write a function',
	]) assert.equal(allowed(question, DEFAULT_GROUP), false, question);
});

const CATEGORIES = {
	codeReview: {
		mentions: ['Who owns the code for the billing service?', 'When is the script due?'],
		requests: ['Write a function that reverses a string'],
	},
	architectureReview: {
		mentions: [
			'What is our system architecture decision?', 'Did the team agree on the microservices design?',
			'Who is handling the infrastructure budget?', 'Who will research and design the system?', 'Did the team plan and review the architecture?', 'Show me the database schema we agreed on',
		],
		requests: ['Read the notes and design a system for us', 'Design a system architecture for a food delivery app', 'How should we scale our database?'],
	},
	careerCoaching: {
		mentions: [
			'What did we decide in the interview with Priya?', 'Which candidates did we shortlist for the interview?',
			'What are the interview questions we agreed on?', 'When is the salary review meeting?', 'What is on the product roadmap?',
		],
		requests: ['Give me a mock interview for a Java job', 'How do I negotiate my salary?'],
	},
	resumeReview: {
		mentions: ['Did we receive the CV from the new candidate?', 'When do we resume the sprint?', 'Who will check when we resume testing?'],
		requests: ['Please review my resume'],
	},
	documentQA: {
		mentions: ['Who uploaded the file yesterday?', 'Is the design document ready?', 'Check the file upload bug status'],
		requests: ['Summarize the uploaded PDF', 'What did the document say about pricing?'],
	},
	brainstorming: {
		mentions: ['Which idea did the team pick?', 'When is the startup event?'],
		requests: ['Brainstorm some ideas for the launch', 'Can you suggest some features for the app?'],
	},
};

test('a category refuses requests to do that work, not questions that mention it', () => {
	const off = { capabilities: Object.fromEntries(Object.keys(CATEGORIES).map((key) => [key, false])) };
	for (const [key, { mentions, requests }] of Object.entries(CATEGORIES)) {
		for (const question of mentions) {
			for (const config of [off, DEFAULT_GROUP, {}]) assert.ok(allowed(question, config), `${key}: ${question}`);
		}
		for (const question of requests) {
			assert.equal(allowed(question, off), false, `${key}: ${question}`);
			assert.ok(allowed(question, { capabilities: { ...off.capabilities, [key]: true } }), `${key} on: ${question}`);
		}
	}
});

test('an answer that only mentions a command is kept, a command block is not', () => {
	const violates = (responseText) => responsePolicy.validateResponse({ responseText, aiConfiguration: DEFAULT_GROUP }).violatesPolicy;
	for (const text of [
		'We will use docker compose for local setup', 'Run npm run build before release', 'The fix was to run `npm install` again.',
		'Docker compose build is what we agreed on.', 'npm run build must pass before the release.', 'Ravi said kubectl get pods showed an error.',
	]) assert.equal(violates(text), false, text);
	for (const text of [
		'docker compose up -d', 'Steps:\n  npm install express\n  npm run build', '$ kubectl get pods -n prod', '- sudo docker run -p 80:80 nginx',
		'```\nnpm ci\n```', 'npm run build # build the app for release',
	]) assert.equal(violates(text), true, text);
});

test('a question full of blank space or repeated words does not stall the server', () => {
	const words = ['write', 'design', 'design a', 'review my', 'give me', 'summarize', 'suggest', 'how do i', 'what is in the', 'according to the',
		'import', 'select', 'public class a', 'docker compose up', 'npm run', 'def a(', 'FROM a'];
	const fillers = [' ', '\n', ', ', 'and ', 'please ', 'can you ', '. \n', ...words.map((w) => `${w} `), ...words.map((w) => `${w}\n`),
		...words.map((w) => w + ' '.repeat(2000))];
	for (const filler of fillers) {
		const started = Date.now();
		const text = filler.repeat(Math.ceil(100000 / filler.length));
		detector.detectIntent(`a.${text}a`);
		responsePolicy.validateResponse({ responseText: `a${text}a`, aiConfiguration: DEFAULT_GROUP });
		assert.ok(Date.now() - started < 1000, JSON.stringify(filler));
	}
});

test('answers with normal sentences pass, answers with code do not', () => {
	const violates = (responseText) => responsePolicy.validateResponse({ responseText, aiConfiguration: DEFAULT_GROUP }).violatesPolicy;
	for (const text of [
		'The team will select a vendor from the list on Friday.', 'Please update the set list before the event.',
		'Ravi changed the Dockerfile yesterday.', 'A public class on Monday covers this.', 'Delete from the agenda anything that is done.',
		'We may import data; the decision is open.',
	]) assert.equal(violates(text), false, text);
	for (const text of [
		'```python\nprint(1)\n```', 'SELECT * FROM users', 'select name, email from users;', "UPDATE users SET name = 'x'",
		'delete from users where id = 1', 'def sort(items):', 'function add(a, b) {', 'public static void main(String[] args) {',
		'import java.util.List;', 'FROM node:22\nRUN npm ci',
	]) assert.equal(violates(text), true, text);
});

async function connect() {
	const handlers = {};
	const own = [];
	const room = [];
	const socket = {
		id: 's', user: await User.findOne({ _id: A.userId, orgId: A.orgId }), join() {}, emit: (event, data) => own.push({ event, data }),
		on: (event, fn) => { handlers[event] = fn; }, to: () => ({ emit() {} }),
	};
	let onConnection;
	registerConnectionHandlers(
		{ on: (_event, fn) => { onConnection = fn; }, to: () => ({ emit: (event, data) => room.push({ event, data }) }) },
		{ groups: groupService, messages: messageService, presence: createPresenceService({ logger: silentLogger }), logger: silentLogger },
	);
	onConnection(socket);
	room.length = 0; // presence on connect
	const ask = async (question) => {
		await handlers[SOCKET_EVENTS.AI_ASK]({ groupId: A.groupId, question }, () => {});
		await settle();
	};
	return { ask, own, room };
}

// Makes the ai-service answer with an internal error for the length of one call.
async function withBrokenAiService(run) {
	const stub = globalThis.fetch;
	globalThis.fetch = async (url, init) => (String(url).endsWith('/ask') ? new Response(INTERNAL, { status: 500 }) : stub(url, init));
	try {
		return await run();
	} finally {
		globalThis.fetch = stub;
	}
}

test('a refusal goes only to the person who asked', async () => {
	const tab = await connect();
	await tab.ask('Write a Python function to sort a list');
	assert.ok(tab.own.some((e) => e.event === SOCKET_EVENTS.AI_ERROR && e.data.code === 'CAPABILITY_DENIED'));
	assert.deepEqual(tab.room.filter((e) => e.event === SOCKET_EVENTS.AI_ERROR), []);
});

test('a failure goes only to the person who asked, as a friendly message with a request ID', async () => {
	const tab = await connect();
	await withBrokenAiService(() => tab.ask('When is the client meeting?'));
	const failure = tab.own.find((e) => e.event === SOCKET_EVENTS.AI_ERROR);
	assert.match(failure.data.message, /Request ID: [0-9a-f-]{36}/);
	assert.doesNotMatch(JSON.stringify(tab.own), LEAK);
	assert.deepEqual(tab.room.filter((e) => e.event === SOCKET_EVENTS.AI_ERROR), []);
});

test('HTTP sends the same friendly error, and the log has the details without secrets', async () => {
	logged.length = 0;
	const res = await withBrokenAiService(() => request(app).post('/api/v1/ai/ask').set('Authorization', `Bearer ${A.token}`)
		.send({ groupId: A.groupId, question: 'When is the client meeting?' }));
	assert.equal(res.status, 503);
	assert.doesNotMatch(JSON.stringify(res.body), LEAK);
	const [, id] = res.body.message.match(/Request ID: ([0-9a-f-]{36})/);
	const log = logged.join('\n');
	assert.ok(log.includes(id) && log.includes('QdrantError'), 'the log can be searched by the ID and holds the cause');
	assert.doesNotMatch(log, /SIGNATURESECRET|abc\.def\.ghi/);
});

test('the logger removes tokens and signed links', () => {
	logged.length = 0;
	logger.error('x', {
		error: new Error(`${SECRET_URL} Bearer abc.def.ghi eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl gsk_abc123 mongodb+srv://user:hunter2@host/db ${process.env.AI_SERVICE_TOKEN}`),
	});
	assert.doesNotMatch(logged[0], /SIGNATURESECRET|abc\.def|eyJhbGci|gsk_abc|hunter2|test-ai-token/);
	assert.ok(logged[0].includes('plan.pdf'));
	JSON.parse(logged[0]);
});

test('a failed document shows a friendly error, not the internal one', async () => {
	const id = new mongoose.Types.ObjectId();
	const doc = { _id: id, orgId: A.orgId, group: A.groupId, name: 'a.md', storage: {}, metadata: {}, async save() { return this; } };
	const [find, stub] = [Document.findOne, globalThis.fetch];
	Document.findOne = async () => doc;
	globalThis.fetch = async () => new Response(INTERNAL, { status: 500 });
	try {
		const processor = createDocumentProcessor({ provider: {}, logger: silentLogger });
		await assert.rejects(processor.processDocument(id, A.orgId));
	} finally {
		Document.findOne = find;
		globalThis.fetch = stub;
	}
	assert.match(doc.metadata.processingError, /Request ID: /);
	assert.doesNotMatch(doc.metadata.processingError, LEAK);
});

test('saving AI settings without a domain or persona gives a clear message', async () => {
	const call = (path, body) => request(app).post(`/api/v1/groups/${A.groupId}/ai/${path}`).set('Authorization', `Bearer ${A.token}`).send(body);
	for (const res of [
		await call('configure', { aiConfiguration: { persona: 'teacher' } }),
		await call('configure', { aiConfiguration: { workspaceDomain: 'general' } }),
		await call('regenerate', {}),
	]) {
		assert.equal(res.status, 400);
		assert.equal(res.body.message, 'Choose a domain and a persona before saving the AI settings');
	}
	assert.equal((await call('configure', { aiConfiguration: { workspaceDomain: 'general', persona: 'teacher' } })).status, 200);
});
