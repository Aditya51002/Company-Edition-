import Document from '../models/Document.js';
import Message from '../models/Message.js';
import Organization from '../models/Organization.js';
import { ConflictError, DependencyError } from '../utils/AppError.js';
import defaultLogger from '../utils/logger.js';
import audit from './audit.service.js';
import messageIndexer from './messageIndexer.service.js';
import documentProcessor from './rag/documentProcessor.service.js';

const AI_SERVICE_URL = (process.env.AI_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, '');

// Picks up the messages and files that waited while a company's AI was off.
export async function resumeCompany(orgId) {
	await messageIndexer.release(orgId);
	await documentProcessor.resumePending(orgId);
	await Organization.updateOne({ _id: orgId }, { $unset: { aiResume: 1 } });
	void messageIndexer.run();
}

// Everything the search index holds for one company goes; the original messages and files stay.
// AI is off and cannot be turned on until this has finished, so nothing new is indexed meanwhile.
async function deleteSearchData(orgId) {
	const asked = { _id: orgId, 'settings.aiEnabled': false, searchDeletionAskedAt: { $ne: null } };
	const organization = await Organization.findOne(asked).select('aiRun').lean();
	if (!organization) return;
	const response = await fetch(`${AI_SERVICE_URL}/delete-company`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '' },
		// aiRun: work that began before this deletion is refused if it still tries to write.
		body: JSON.stringify({ orgId: String(organization._id), aiRun: organization.aiRun }),
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) throw new DependencyError(`Could not delete search data (${response.status})`);
	// All of it counts as not indexed again, so turning AI on brings it back.
	await Message.updateMany({ orgId, $or: [{ indexedAt: { $ne: null } }, { indexPending: true }] }, { $unset: { indexedAt: 1, indexPending: 1 } }, { timestamps: false });
	await Document.updateMany({ orgId, processingStatus: 'ready' }, { $set: { processingStatus: 'uploaded', vectorIds: [], 'metadata.vectorized': false } });
	await Organization.updateOne(asked, { $unset: { searchDeletionAskedAt: 1 }, $set: { searchDeletedAt: new Date() } });
	audit.record({ orgId, action: 'search_data.deleted', targetType: 'organization', targetId: orgId });
}

// One at a time per company: a slow second one could wipe the marks of what was indexed after the first.
// shortcut: known to this server only, use a shared lock before running several.
const deleting = new Map();
function finishDeletion(orgId) {
	const key = String(orgId);
	if (!deleting.has(key)) deleting.set(key, deleteSearchData(orgId).finally(() => deleting.delete(key)));
	return deleting.get(key);
}

// Remembered first, so a failure here is only a delay: the sweep tries again until it works.
export async function requestSearchDataDeletion({ orgId, actor, ip }, logger = defaultLogger) {
	const asked = await Organization.updateOne({ _id: orgId, 'settings.aiEnabled': false }, { $set: { searchDeletionAskedAt: new Date() }, $inc: { aiRun: 1 } });
	if (!asked.matchedCount) throw new ConflictError('Turn AI off before deleting the search data');
	audit.record({ orgId, actorId: actor._id, action: 'search_data.deletion_requested', targetType: 'organization', targetId: orgId, ip });
	try { await finishDeletion(orgId); }
	catch (error) { logger.error('Search data deletion remains pending', { error, orgId: String(orgId) }); }
	return Organization.findById(orgId).lean();
}

// Finishes what a failure or a restart interrupted. One company's trouble does not stop the others.
export async function sweep(logger = defaultLogger) {
	const attempt = async (what, work) => {
		try { await work(); } catch (error) { logger.error(`Could not ${what}, trying again later`, { error }); }
	};
	for (const { _id } of await Organization.find({ searchDeletionAskedAt: { $ne: null } }).select('_id').lean()) await attempt('delete search data', () => finishDeletion(_id));
	for (const { _id } of await Organization.find({ aiResume: true, 'settings.aiEnabled': true }).select('_id').lean()) await attempt('pick up waiting AI work', () => resumeCompany(_id));
	// A file whose company was switched off and on while it was being processed is in no queue.
	await documentProcessor.resumePending();
}

export function startAiSweep(intervalMs = 60_000, logger = defaultLogger) {
	let running = false;
	return setInterval(async () => {
		if (running) return;
		running = true;
		try { await sweep(logger); }
		catch (error) { logger.error('The AI sweep failed', { error }); }
		finally { running = false; }
	}, intervalMs).unref();
}
