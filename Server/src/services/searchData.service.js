import Organization from '../models/Organization.js';
import defaultLogger from '../utils/logger.js';
import messageIndexer from './messageIndexer.service.js';
import documentProcessor from './rag/documentProcessor.service.js';

// Picks up the messages and files that waited while a company's AI was off.
export async function resumeCompany(orgId) {
	await messageIndexer.release(orgId);
	await documentProcessor.resumePending(orgId);
	await Organization.updateOne({ _id: orgId }, { $unset: { aiResume: 1 } });
	void messageIndexer.run();
}

// Finishes what a failure or a restart interrupted.
async function sweep() {
	for (const { _id } of await Organization.find({ aiResume: true, 'settings.aiEnabled': true }).select('_id').lean()) await resumeCompany(_id);
	// A file whose company was switched off and on while it was being processed is in no queue.
	await documentProcessor.resumePending();
}

export function startAiSweep(intervalMs = 60_000, logger = defaultLogger) {
	let running = false;
	return setInterval(async () => {
		if (running) return;
		running = true;
		try { await sweep(); }
		catch (error) { logger.error('Could not pick up waiting AI work', { error }); }
		finally { running = false; }
	}, intervalMs).unref();
}
