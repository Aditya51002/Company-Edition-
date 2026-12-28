import Message from '../models/Message.js';
import User from '../models/User.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import { startAiWork } from './aiSwitch.service.js';

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://localhost:8000';
// What people wrote and the index does not hold yet.
export const NOT_INDEXED = { type: 'text', deleted: false, indexedAt: null, askedAi: { $ne: true } };
const AROUND = 2; // messages of context on each side

// Sends messages marked indexPending to the ai-service. The mark lives in MongoDB, so a failure or restart loses nothing.
// Chat never waits for this. One batch at a time.
// shortcut: every server instance sweeps on its own (same result, repeated work), use one worker when there are several.
const REJECT_LIMIT = 5; // this many refusing groups means the service is at fault, not their text

export function createMessageIndexer({ batchSize = 16, delayMs = 2000, sweepMs = 30_000, logger = defaultLogger } = {}) {
	assertLogger(logger);
	let started = false;
	let running = null;
	let soon = null;

	// The oldest waiting messages of one group, plus the two before each, whose context just changed.
	// Cut by time and then id: many messages can share one time, and the window must still reach each of them.
	async function buildBatch(orgId, groupId, oldest) {
		const { createdAt, _id } = oldest;
		const load = (side, idSide, order, limit) => Message.find({ orgId, group: groupId, type: 'text', deleted: false, askedAi: { $ne: true },
			$or: [{ createdAt: { [side]: createdAt } }, { createdAt, _id: { [idSide]: _id } }] })
			.sort({ createdAt: order, _id: order }).limit(limit).select('sender senderRole message createdAt indexPending').lean();
		const [earlier, later] = await Promise.all([
			load('$lt', '$lt', -1, 2 * AROUND),
			load('$gt', '$gte', 1, batchSize + AROUND),
		]);
		const line = [...earlier.reverse(), ...later];
		const pending = line.filter((message) => message.indexPending).slice(0, batchSize);
		const wanted = new Set();
		for (const message of pending) {
			const at = line.indexOf(message);
			for (let i = Math.max(0, at - AROUND); i <= at; i += 1) wanted.add(i);
		}
		const users = await User.find({ orgId, _id: { $in: line.map((message) => message.sender) } }).select('name username').lean();
		const names = new Map(users.map((user) => [String(user._id), user.name || user.username]));
		const said = (message) => ({ messageId: String(message._id), senderName: names.get(String(message.sender)) || 'User', text: message.message });
		const messages = [...wanted].sort((a, b) => a - b).map((at) => ({
			...said(line[at]),
			senderRole: line[at].senderRole || '',
			sentAt: line[at].createdAt.toISOString(),
			before: line.slice(Math.max(0, at - AROUND), at).map(said),
			after: line.slice(at + 1, at + 1 + AROUND).map(said),
		}));
		return { messages, ids: pending.map((message) => message._id) };
	}

	// Marks everything a company still has to index as waiting.
	async function release(orgId) {
		await Message.updateMany({ orgId, ...NOT_INDEXED }, { $set: { indexPending: true } }, { timestamps: false });
	}

	// AI is off: these leave the waiting list, so one company's backlog is not read through again for the others.
	async function hold(orgId) {
		await Message.updateMany({ orgId, indexPending: true }, { $unset: { indexPending: 1 } }, { timestamps: false });
		if (await startAiWork(orgId)) await release(orgId); // turned on at that very moment
	}

	async function drain() {
		const rejected = [];
		let indexed = 0;
		for (;;) {
			// Looks across companies only to find work; everything after is scoped by what this message says.
			const next = await Message.findOne({ indexPending: true, type: 'text', deleted: false, group: { $nin: rejected } })
				.sort({ createdAt: 1, _id: 1 }).select('orgId group createdAt').setOptions({ skipOrgFilter: true }).lean();
			if (!next) return { indexed, complete: !rejected.length };
			const work = await startAiWork(next.orgId);
			if (!work) {
				await hold(next.orgId);
				continue;
			}
			const { messages, ids } = await buildBatch(next.orgId, next.group, next);
			const response = await fetch(`${AI_SERVICE_URL}/index-messages`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '' },
				body: JSON.stringify({ orgId: String(next.orgId), groupId: String(next.group), messages, aiRun: work.run }),
				signal: AbortSignal.timeout(60_000),
			});
			if (!(await work.isCurrent())) continue; // turned off meanwhile: the messages stay waiting
			if ([400, 422, 500].includes(response.status) && rejected.length < REJECT_LIMIT) {
				// Something about this group's text: leave it waiting and carry on with the others.
				logger.error('The AI service rejected a batch of messages', { status: response.status, groupId: String(next.group) });
				rejected.push(next.group);
				continue;
			}
			if (!response.ok) throw new Error(`Message indexing failed (${response.status})`);
			await Message.updateMany({ orgId: next.orgId, group: next.group, _id: { $in: ids } }, { $unset: { indexPending: 1 }, $set: { indexedAt: new Date() } }, { timestamps: false });
			if (!(await work.isCurrent())) {
				// Search data deleted while this was being marked: the mark would hide that these are gone from the index.
				await Message.updateMany({ orgId: next.orgId, _id: { $in: ids } }, { $unset: { indexedAt: 1 }, $set: { indexPending: true } }, { timestamps: false });
				continue;
			}
			indexed += ids.length;
		}
	}

	// Never rejects. Callers that arrive during a pass share it.
	function run() {
		running ||= drain()
			.catch((error) => {
				logger.warn('Messages could not be indexed yet, they stay waiting', { error });
				return { indexed: 0, complete: false };
			})
			.finally(() => { running = null; });
		return running;
	}

	// The indexer hook of the message service. A short wait gathers a burst into one batch.
	function indexMessage() {
		if (!started || soon) return;
		soon = setTimeout(() => { soon = null; void run(); }, delayMs);
		soon.unref();
	}

	// Called once by the server. The sweep retries after failures and picks up what a restart left.
	function start() {
		started = true;
		void run();
		return setInterval(run, sweepMs).unref();
	}

	return { indexMessage, release, run, start };
}

const messageIndexer = createMessageIndexer();
export default messageIndexer;
