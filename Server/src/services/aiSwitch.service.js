import Organization from '../models/Organization.js';
import { ConflictError } from '../utils/AppError.js';

// The one check for "may this company's data go to the AI service?". Every AI feature must use it:
//   const work = await startAiWork(orgId);     null when the company turned AI off: do not call the AI service
//   ... call the AI service ...
//   if (!(await work.isCurrent())) ...         turned off meanwhile: do not save or show the result
// The switch is read from the database each time, never cached, so turning it off takes effect at once.
// aiRun goes up each time AI is turned off or a deletion of the search data is asked for, so work from before does not count after it is turned on again.

const read = (orgId) => Organization.findById(orgId).select('settings.aiEnabled aiRun').lean();
const isOn = (organization) => organization?.settings?.aiEnabled !== false;

// shortcut: known to this server only; with several, a streamed answer on another one stops at its end instead of at once.
const lastTurnedOff = new Map();

export async function startAiWork(orgId) {
	if (!orgId) throw new Error('orgId is required for AI work');
	const organization = await read(orgId);
	if (!isOn(organization)) return null;
	const run = organization?.aiRun || 0;
	return {
		run,
		async isCurrent() {
			const now = await read(orgId);
			return isOn(now) && (now?.aiRun || 0) === run;
		},
		// For streamed text, where a database read for every word would be too slow.
		stopped: () => (lastTurnedOff.get(String(orgId)) ?? run) > run,
	};
}

export async function companiesWithAiOff() {
	return (await Organization.find({ 'settings.aiEnabled': false }).select('_id').lean()).map(({ _id }) => _id);
}

// Returns whether anything changed. aiResume stays set until what waited has been picked up, also after a restart.
export async function setAiEnabled(orgId, enabled) {
	const before = await Organization.findOneAndUpdate(
		{ _id: orgId, ...(enabled ? { 'settings.aiEnabled': false, searchDeletionAskedAt: null } : { 'settings.aiEnabled': { $ne: false } }) },
		enabled ? { $set: { 'settings.aiEnabled': true, aiResume: true } } : { $set: { 'settings.aiEnabled': false }, $inc: { aiRun: 1 } },
	).select('aiRun').lean();
	if (before && !enabled) lastTurnedOff.set(String(orgId), (before.aiRun || 0) + 1);
	if (!before && enabled && !isOn(await read(orgId))) throw new ConflictError('The search data is still being deleted. AI can be turned on when that has finished.');
	return Boolean(before);
}
