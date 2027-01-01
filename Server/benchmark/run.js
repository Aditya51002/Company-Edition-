// Asks the benchmark questions through the real route, AI service, embedding model, Qdrant (test collection) and Groq.
//   node benchmark/run.js          asks what has no saved answer yet
//   node benchmark/run.js --fake   the same without Groq, nothing is saved
//   node benchmark/run.js report   scores the saved answers, asks nothing
// --run=2 keeps the answers in a file of their own, answers-2.local, so an earlier run stays as it is.
// Not real: MongoDB runs in memory, and the files are handed over directly, not through the file storage.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CHAT, DECISIONS, DOCUMENTS, messagesOf, PEOPLE } from './data.js';
import { GROUPS, QUESTIONS } from './questions.js';
import { hasRightSource, isRight } from './score.js';
import { SECOND, SECOND_GROUPS, SECOND_QUESTIONS } from './second.js';

const PORT = 8124;
const name = process.argv.find((arg) => /^--run=\w+$/.test(arg))?.slice(6);
const SAVED = fileURLToPath(new URL(`./answers${name ? `-${name}` : ''}.local`, import.meta.url)); // git leaves *.local out
const AI_DIR = fileURLToPath(new URL('../../ai-service', import.meta.url));
// Groq's free plan: 10 requests and 8,000 tokens a minute, where the longest allowed answer counts in full. So one question a minute.
const PAUSE_MS = 62_000;
const MAX_REQUESTS = 42;

const CHATS = [
	{ name: SECOND.name, chat: messagesOf(SECOND.days), decisions: SECOND.decisions, documents: SECOND.documents, questions: SECOND_QUESTIONS },
	{ name: 'Shop launch', chat: CHAT, decisions: DECISIONS, documents: DOCUMENTS, questions: QUESTIONS },
];
const ALL = CHATS.flatMap(({ questions }) => questions);

const fake = process.argv.includes('--fake');
const saved = !fake && existsSync(SAVED) ? JSON.parse(readFileSync(SAVED, 'utf8')) : { requests: 0, companies: [], answers: {}, failures: [] };
const save = () => { if (!fake) writeFileSync(SAVED, JSON.stringify(saved, null, '\t')); };

function report() {
	table('Second part, new questions', SECOND_GROUPS, SECOND_QUESTIONS);
	table('First part', GROUPS, QUESTIONS);
	console.log(`\nRequests to Groq ${saved.requests}, failures ${JSON.stringify(saved.failures)}`);
}

function table(title, groups, questions) {
	const rows = questions.filter(({ id }) => saved.answers[id]).map((question) => {
		const { answer, sources, ms, usage } = saved.answers[question.id];
		return { ...question, answer, ms, tokens: usage.totalTokens, right: isRight(question, answer), rightSource: hasRightSource(question, answer, sources) };
	});
	if (!rows.length) return;
	console.log(`\n===== ${title}`);
	const part = (list, good) => `${list.filter(good).length} of ${list.length}`;
	const line = (name, list) => `| ${name} | ${part(list, (row) => row.right)} | ${part(list.filter((row) => row.rightSource !== null), (row) => row.rightSource)} |`;
	console.log('| Group | Right answers | Right sources |\n|---|---|---|');
	for (const [group, name] of Object.entries(groups)) console.log(line(name, rows.filter((row) => row.group === group)));
	console.log(line('All', rows));
	const times = rows.map(({ ms }) => ms).sort((a, b) => a - b);
	const tokens = rows.map((row) => row.tokens);
	const average = (list) => Math.round(list.reduce((sum, value) => sum + value, 0) / list.length);
	const middle = times.length % 2 ? times[(times.length - 1) / 2] : average([times[times.length / 2 - 1], times[times.length / 2]]);
	console.log(`\nTime: average ${average(times)} ms, middle ${middle} ms, slowest ${times.at(-1)} ms`);
	console.log(`Tokens per question: average ${average(tokens)}, most ${Math.max(...tokens)}, together ${tokens.reduce((a, b) => a + b, 0)}`);
	console.log(`Asked ${rows.length} of ${questions.length}`);
	for (const row of rows.filter((item) => !item.right || item.rightSource === false)) {
		const { sources } = saved.answers[row.id];
		console.log(`\n--- ${row.id}: ${row.right ? 'right' : 'WRONG'} answer, ${row.rightSource === false ? 'WRONG source' : 'source fine'}\nQuestion: ${row.ask}\nSources given: ${sources.map(({ n, key }) => `${n}=${key}`).join(', ')}\n\n${row.answer}`);
	}
}

// ---- the real parts ----
const events = []; // what the AI service reports about its requests to Groq
async function startAiService(token) {
	const child = spawn('.venv/bin/python', ['-m', 'scripts.benchmark_service', String(PORT), ...(fake ? ['--fake'] : [])], {
		cwd: AI_DIR, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, QDRANT_COLLECTION: 'collix_test_messages', AI_SERVICE_TOKEN: token },
	});
	createInterface({ input: child.stdout }).on('line', (line) => {
		if (!line.startsWith('GROQ ')) return;
		const event = JSON.parse(line.slice(5));
		events.push(event);
		if (event.sent) {
			saved.requests += 1;
			save();
		}
	});
	for (let i = 0; i < 120; i += 1) {
		if (child.exitCode !== null) throw new Error('The AI service did not start');
		if (await fetch(`http://127.0.0.1:${PORT}/ready`).then((res) => res.ok, () => false)) return child;
		await sleep(1000);
	}
	child.kill();
	throw new Error('The AI service did not become ready');
}

async function run() {
	const open = ALL.filter(({ id }) => !saved.answers[id]);
	if (!open.length) return;
	const token = randomUUID();
	process.env.AI_SERVICE_URL = `http://127.0.0.1:${PORT}`;
	process.env.AI_SERVICE_TOKEN = token;
	const realFetch = globalThis.fetch;
	const { startTestEnv, stopTestEnv } = await import('../tests/helpers/testEnv.js');
	const service = await startAiService(token);
	const post = (path, body) => realFetch(`${process.env.AI_SERVICE_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': token }, body: JSON.stringify(body) });
	const removeSearchData = async (orgId) => {
		const res = await post('/delete-company', { orgId, aiRun: 1_000_000 });
		if (!res.ok) throw new Error(`Search data of the made-up company ${orgId} is still there (${res.status})`);
		saved.companies = saved.companies.filter((id) => id !== orgId);
		save();
	};
	try {
		for (const orgId of [...saved.companies]) await removeSearchData(orgId); // left by a run that was killed
		const app = await startTestEnv();
		globalThis.fetch = (url, init) => {
			if (!String(url).startsWith(process.env.AI_SERVICE_URL)) throw new Error('Only the local AI service may be called');
			if (!String(url).endsWith('/ingest')) return realFetch(url, init);
			const body = JSON.parse(init.body);
			return realFetch(url, { ...init, body: JSON.stringify({ ...body, storageUrl: null, contentBase64: Buffer.from(DOCUMENTS[body.filename]).toString('base64') }) });
		};
		await askAll(app, open);
	} finally {
		for (const orgId of [...saved.companies]) await removeSearchData(orgId).catch((error) => console.error(error.message));
		service.kill();
		await stopTestEnv();
	}
}

async function askAll(app, open) {
	const [{ default: request }, { default: Message }, { default: Document }, { default: messageService }, { default: indexer }, { createDocumentProcessor }] = await Promise.all([
		import('supertest'), import('../src/models/Message.js'), import('../src/models/Document.js'), import('../src/services/message.services.js'),
		import('../src/services/messageIndexer.service.js'), import('../src/services/rag/documentProcessor.service.js')]);
	const call = async (who, path, body) => {
		const res = await request(app).post(`/api/v1${path}`).set(who ? { Authorization: `Bearer ${who.token}` } : {}).send(body);
		if (res.status > 299) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.body)}`);
		return res.body.data;
	};

	const [ownerName, ...others] = PEOPLE;
	const signup = await call(null, '/auth/signup-company', { companyName: 'Tea shop', slug: 'tea-shop', ownerName, loginId: 'owner', password: 'made-up-pass-1' });
	const orgId = signup.organization.id;
	saved.companies.push(orgId);
	save();
	const people = { [ownerName]: { id: signup.user.id, token: signup.token } };
	for (const name of others) {
		const loginId = name.toLowerCase();
		const made = await call(people[ownerName], '/org/users', { name, loginId });
		const first = await call(null, '/auth/login', { orgSlug: 'tea-shop', loginId, password: made.temporaryPassword });
		const { token } = await call(first, '/auth/change-password', { currentPassword: made.temporaryPassword, newPassword: `${loginId}-made-up-1` });
		people[name] = { id: made.user.id, token };
	}

	const keys = new Map(); // id -> the key used in questions.js
	const groupOf = new Map(); // question -> the group it is asked in
	for (const { name, chat, decisions, documents, questions } of CHATS) {
		const { id: groupId } = (await call(people[ownerName], '/groups', { name, visibility: 'private' })).group;
		for (const who of others) await call(people[ownerName], `/groups/${groupId}/members`, { userId: people[who].id });
		for (const question of questions) groupOf.set(question.id, groupId);
		await fill({ groupId, chat, decisions, documents });
	}

	async function fill({ groupId, chat, decisions, documents }) {
		const messageIds = {};
		for (const { who, text, key, at } of chat) {
			const { id } = await Message.create({ orgId, group: groupId, sender: people[who].id, senderRole: who === ownerName ? 'owner' : 'member', type: 'text', message: text, createdAt: at });
			keys.set(id, `message:${key ?? text.slice(0, 40)}`);
			if (key) messageIds[key] = id;
		}
		const decisionIds = {};
		for (const { key, statement, replaces, withdrawn } of decisions) {
			const path = `/groups/${groupId}/decisions${replaces ? `/${decisionIds[replaces]}/replace` : ''}`;
			decisionIds[key] = (await call(people[ownerName], path, { messageId: messageIds[key], statement })).decision.id;
			keys.set(decisionIds[key], `decision:${key}`);
			if (withdrawn) await call(people[ownerName], `/groups/${groupId}/decisions/${decisionIds[key]}/withdraw`, { reason: withdrawn });
		}
		for (const [name, text] of Object.entries(documents)) {
			const document = await Document.create({ orgId, group: groupId, uploadedBy: people[ownerName].id, name, originalName: name, mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/plain', size: text.length, storage: { provider: 'imagekit', key: name, url: 'https://files.invalid/none' } });
			keys.set(document.id, `document:${name}`);
			await createDocumentProcessor().processDocument(document.id, orgId);
		}
	}

	await indexer.release(orgId);
	for (let i = 0; i < 5 && !(await indexer.run()).complete; i += 1) await sleep(1000);
	const waiting = await Message.countDocuments({ orgId, indexedAt: null });
	if (waiting) throw new Error(`${waiting} messages are not in the search index`);

	let refusedInARow = 0;
	for (const [i, question] of open.entries()) {
		const groupId = groupOf.get(question.id);
		if (saved.requests + 2 > MAX_REQUESTS) throw new Error(`Stopped: ${saved.requests} requests used`);
		if (i && !fake) await sleep(PAUSE_MS);
		// Every question meets the same chat: earlier questions and answers of the benchmark are gone.
		await Message.deleteMany({ orgId, group: groupId, $or: [{ askedAi: true }, { type: 'ai' }] });
		if (question.before) {
			const asked = await messageService.createUserMessage({ orgId, groupId, senderId: people.Meera.id, message: question.before[0], askedAi: true });
			await messageService.createSystemMessage({ orgId, groupId, message: question.before[1], type: 'ai', replyTo: asked._id });
		}
		const asker = people[fake ? PEOPLE[i % PEOPLE.length] : 'Meera']; // without pauses, one person would reach the app's own limit
		events.length = 0;
		const started = performance.now();
		const res = await request(app).post('/api/v1/ai/ask').set({ Authorization: `Bearer ${asker.token}` }).send({ groupId, question: question.ask, timeZone: 'UTC' });
		const ms = Math.round(performance.now() - started);
		const statuses = events.filter((event) => event.status).map(({ status }) => status);
		console.error(`${i + 1}/${open.length} ${question.id}: ${res.status}, ${ms} ms, Groq ${statuses.join(' ') || 'gave nothing'}`);
		if (res.status === 200) {
			const { answer, sources, aiMetadata } = res.body.data;
			saved.answers[question.id] = { at: new Date().toISOString(), answer, ms, usage: aiMetadata.usage, model: aiMetadata.model, groq: statuses,
				sources: sources.map((source) => ({ n: source.n, key: keys.get(String(source.decisionId ?? source.documentId ?? source.messageId)) ?? 'unknown' })) };
			refusedInARow = 0;
		} else {
			// Not a wrong answer. The next run asks it again, this one does not.
			const last = events.findLast((event) => event.status);
			saved.failures.push({ id: question.id, at: new Date().toISOString(), refusedByGroq: Boolean(last && last.status !== 200), status: last?.status ?? null, retryAfter: last?.retryAfter ?? null });
			refusedInARow += 1;
		}
		save();
		if (refusedInARow === 2) throw new Error('Stopped: two questions in a row got no answer');
	}
}

let failed = null;
if (process.argv[2] !== 'report') await run().catch((error) => { failed = error; });
if (Object.keys(saved.answers).length) report();
if (failed) console.error(failed);
process.exit(failed ? 1 : 0);
