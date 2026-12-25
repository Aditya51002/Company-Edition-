import { DependencyError } from '../../../utils/AppError.js';
import defaultLogger, { assertLogger } from '../../../utils/logger.js';

// Jobs wait in one lane per key (the company), and the lanes take turns, so one company's
// many files cannot hold up another's. Jobs may set permanent (never retry) or busy (wait) on an error.
export function createInMemoryQueueProvider({
	concurrency = 2, retries = 3, retryDelayMs = 30_000, busyDelayMs = 5_000, busyLimit = 120, logger = defaultLogger,
} = {}) {
	assertLogger(logger);
	const lanes = new Map(); // a Map keeps insertion order: the first lane has waited longest
	const names = new Set(); // one job per name, whether waiting, running or between tries
	let active = 0;

	function push(entry) {
		const key = entry.job.key ?? '';
		if (!lanes.has(key)) lanes.set(key, []);
		lanes.get(key).push(entry);
		runNext();
	}

	function later(entry, delay) {
		if (delay) setTimeout(() => push(entry), delay);
		else push(entry);
	}

	async function runNext() {
		if (active >= concurrency || !lanes.size) return;
		const [key, lane] = lanes.entries().next().value;
		const entry = lane.shift();
		lanes.delete(key);
		if (lane.length) lanes.set(key, lane); // to the back of the line
		active += 1;
		const { job } = entry;
		const attempts = job.retries ?? retries;
		const canWait = entry.waits < busyLimit;
		try {
			await job.run({ attempt: entry.attempt, lastTry: entry.attempt >= attempts, canWait });
			names.delete(job.name);
		} catch (error) {
			if (error.busy && canWait) {
				entry.waits += 1;
				later(entry, busyDelayMs);
			} else if (!error.permanent && entry.attempt < attempts) {
				logger.warn('Retrying queue job', { error, job: job.name, attempt: entry.attempt });
				entry.attempt += 1;
				later(entry, retryDelayMs * 4 ** (entry.attempt - 2)); // 30 s, then 2 minutes
			} else {
				names.delete(job.name);
				logger.error('Queue job failed', { error, job: job.name });
			}
		} finally {
			active -= 1;
			runNext();
		}
	}

	function enqueue(job) {
		if (!job || typeof job.run !== 'function') {
			throw new DependencyError('Queue jobs require a run function');
		}
		if (job.name && names.has(job.name)) return job;
		if (job.name) names.add(job.name);
		push({ job, attempt: 1, waits: 0 });
		return job;
	}

	return { enqueue };
}

export function createQueueProvider({ implementation = 'in-memory', concurrency = 2, retries = 3, logger = defaultLogger } = {}) {
	assertLogger(logger);
	if (implementation !== 'in-memory') {
		throw new DependencyError(`Queue implementation "${implementation}" is not available yet`);
	}

	return createInMemoryQueueProvider({ concurrency, retries, logger });
}

const queueProvider = createQueueProvider();

export default queueProvider;
