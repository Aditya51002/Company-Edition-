import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { aiCalls, startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Message from '../src/models/Message.js';
import { createMessageIndexer } from '../src/services/messageIndexer.service.js';
import { backfillMessageIndex } from '../scripts/backfill-message-index.js';

const oid = () => new mongoose.Types.ObjectId();
const A = { orgId: oid(), groups: [oid(), oid()] };
const B = { orgId: oid(), groups: [oid()] };

// Messages as they were stored before indexing existed: no mark at all.
const old = (orgId, group, count, extra = {}) => Message.collection.insertMany(Array.from({ length: count }, (_, i) => (
	{ orgId, group, sender: oid(), message: `old ${i}`, type: 'text', deleted: false, createdAt: new Date(2025, 0, 1, 0, i), ...extra })));

const snapshot = async () => JSON.stringify(await Message.collection.find().sort({ _id: 1 }).toArray());
const run = (options = {}) => {
	const lines = [];
	return backfillMessageIndex({ indexer: createMessageIndexer({ batchSize: 4 }), log: (line) => lines.push(line), waitMs: 5, ...options })
		.then((summary) => ({ ...summary, lines }));
};
const sent = () => aiCalls.filter((call) => call.path === '/index-messages').flatMap((call) => call.body.messages.map((m) => m.messageId));

before(async () => {
	await startTestEnv();
	await old(A.orgId, A.groups[0], 10);
	await old(A.orgId, A.groups[1], 3);
	await old(B.orgId, B.groups[0], 2);
	await old(A.orgId, A.groups[0], 2, { type: 'ai' });
	await old(A.orgId, A.groups[0], 1, { type: 'system' });
	await old(A.orgId, A.groups[0], 1, { deleted: true });
	await old(A.orgId, A.groups[0], 1, { indexedAt: new Date() });
});
after(stopTestEnv);

test('--dry-run counts each group and changes nothing', async () => {
	const before = await snapshot();
	const summary = await run({ dryRun: true });
	assert.equal(summary.total, 15);
	assert.deepEqual(summary.groups.map((g) => [g.orgId, g.groupId, g.count]).sort(), [
		[String(A.orgId), String(A.groups[0]), 10], [String(A.orgId), String(A.groups[1]), 3], [String(B.orgId), String(B.groups[0]), 2],
	].sort());
	assert.equal(summary.lines.length, 4, 'one line per group and a total');
	assert.equal(await snapshot(), before);
	assert.equal(sent().length, 0);
});

test('a stopped run continues, and a second run does nothing', async () => {
	// The AI service disappears after two batches, as if the script were stopped there.
	const stub = globalThis.fetch;
	let calls = 0;
	globalThis.fetch = (...args) => {
		calls += 1;
		if (calls > 2) throw new Error('connect ECONNREFUSED');
		return stub(...args);
	};
	let stopped;
	try { stopped = await run({ tries: 2 }); } finally { globalThis.fetch = stub; }
	assert.equal(stopped.total, 15);
	assert.ok(stopped.remaining > 0 && stopped.remaining < 15, String(stopped.remaining));

	const done = await run();
	assert.equal(done.total, stopped.remaining, 'only what was left');
	assert.equal(done.remaining, 0);
	const texts = await Message.countDocuments({ indexedAt: { $ne: null } }).setOptions({ skipOrgFilter: true });
	assert.equal(texts, 16); // the 15 and the one indexed before

	aiCalls.length = 0;
	const again = await run();
	assert.deepEqual([again.total, again.remaining, sent().length], [0, 0, 0]);
});
