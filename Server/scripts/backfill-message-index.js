// Puts messages written before indexing existed into the search index. Needs the AI service running.
//   node scripts/backfill-message-index.js [--dry-run]
// Safe to run again, and after being stopped: finished messages are marked in MongoDB and skipped.
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import Message from '../src/models/Message.js';
import { NOT_INDEXED, createMessageIndexer } from '../src/services/messageIndexer.service.js';
import { companiesWithAiOff } from '../src/services/aiSwitch.service.js';

const everyCompany = { skipOrgFilter: true };

export async function backfillMessageIndex({ dryRun = false, indexer = createMessageIndexer(), log = console.log, waitMs = 5000, tries = 60 } = {}) {
	const off = await companiesWithAiOff();
	if (off.length) log(`skipping ${off.length} company(ies) that turned AI off: ${off.join(', ')}`);
	const wanted = { ...NOT_INDEXED, orgId: { $nin: off } };
	const counts = await Message.aggregate([{ $match: wanted }, { $group: { _id: { orgId: '$orgId', group: '$group' }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).option(everyCompany);
	const groups = counts.map(({ _id, count }) => ({ orgId: String(_id.orgId), groupId: String(_id.group), count }));
	const total = groups.reduce((sum, group) => sum + group.count, 0);
	for (const group of groups) log(`company ${group.orgId} group ${group.groupId}: ${group.count}`);
	log(`${total} message(s) in ${groups.length} group(s) are not indexed`);
	if (dryRun || !total) return { total, groups, remaining: dryRun ? total : 0 };

	await Message.updateMany(wanted, { $set: { indexPending: true } }, { timestamps: false }).setOptions(everyCompany);
	let remaining = total;
	// Gives up after `tries` passes with no progress: the AI service may only be busy with a document or the server's own batch.
	for (let stuck = 0; remaining && stuck < tries;) {
		await indexer.run();
		const left = await Message.countDocuments({ ...wanted, indexPending: true }).setOptions(everyCompany);
		stuck = left < remaining ? 0 : stuck + 1;
		remaining = left;
		if (remaining && stuck < tries) {
			log(`${remaining} left, trying again`);
			await new Promise((resolve) => setTimeout(resolve, waitMs));
		}
	}
	log(remaining ? `Stopped with ${remaining} message(s) left. Check the AI service, then run this again.` : `Indexed ${total} message(s).`);
	return { total, groups, remaining };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const unknown = process.argv.slice(2).filter((arg) => arg !== '--dry-run');
	// A mistyped --dry-run must not become a real run.
	if (unknown.length) throw new Error(`Unknown option: ${unknown.join(' ')}`);
	const dryRun = process.argv.includes('--dry-run');
	if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not defined');
	if (!dryRun && !process.env.AI_SERVICE_TOKEN) throw new Error('AI_SERVICE_TOKEN is not defined');
	// Neither run may create collections or indexes: the server does that.
	mongoose.set('autoIndex', false);
	mongoose.set('autoCreate', false);
	await mongoose.connect(process.env.MONGODB_URI);
	try {
		const { remaining } = await backfillMessageIndex({ dryRun });
		if (dryRun) console.log('Dry run: nothing was changed.');
		else if (remaining) process.exitCode = 1;
	} finally {
		await mongoose.disconnect();
	}
}
