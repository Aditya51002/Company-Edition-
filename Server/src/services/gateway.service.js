// Talks to the gateway about a company's connection to GitHub. The gateway keeps the token; nothing here stores, logs or returns it.
import jwt from 'jsonwebtoken';
import { appSettings } from '../config/apps.js';
import { AuthorizationError, ConflictError, DependencyError, RateLimitError, ValidationError } from '../utils/AppError.js';
import logger from '../utils/logger.js';
import { GITHUB_REPO } from '../validators/group.validator.js';

const PASS_SECONDS = 30;
const TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 25_000; // the gateway gives GitHub 15 seconds
const KNOWN_TIMEOUT_MS = 2_000;
const KNOWN_MS = 10_000;
const MAX_REPLY_BYTES = 64 * 1024;
const ROUTES = {
	status: ['GET', ''],
	connect: ['PUT', ''],
	repos: ['PATCH', ''],
	disconnect: ['DELETE', ''],
	test: ['POST', '/test'],
};
const RESULTS = ['works', 'no_access', 'token_refused', 'unreachable'];

// Written here: a message of the gateway is never passed on.
const REFUSALS = {
	INVALID_INPUT: () => new ValidationError('The gateway did not accept the token or one of the repos. Nothing was saved.'),
	NOT_CONNECTED: () => new ConflictError('GitHub is not connected. Connect it with a token first.'),
	CHANGED: () => new ConflictError('Someone else changed the connection in the meantime. Look at it again, then repeat what you wanted to do.'),
	RATE_LIMITED: () => new RateLimitError('Your company has tested the connection too often. Try again in a minute.'),
};

function unavailable(message, { unclear = false } = {}) {
	// unclear: the change may have been made although no answer came.
	return Object.assign(new DependencyError(message), { code: 'GATEWAY_UNAVAILABLE', isPublic: true, unclear });
}

async function readReply(response) {
	const parts = [];
	let size = 0;
	for await (const part of response.body ?? []) {
		size += part.length;
		if (size > MAX_REPLY_BYTES) throw new Error('The reply is too large');
		parts.push(part);
	}
	return JSON.parse(Buffer.concat(parts).toString());
}

async function call(orgId, action, { body, timeoutMs = TIMEOUT_MS } = {}) {
	const settings = appSettings();
	if (!settings) throw new AuthorizationError('Apps are not set up on this server');
	const [method, path] = ROUTES[action];
	// Another audience than the pass of a question: neither works in place of the other.
	const pass = jwt.sign({ orgId: String(orgId), action }, settings.secret, {
		algorithm: 'HS256', issuer: 'collix-backend', audience: 'mcp-gateway-connections', expiresIn: PASS_SECONDS, notBefore: 0,
	});
	let status;
	let reply;
	try {
		const response = await fetch(new URL(`connections/github${path}`, settings.url.replace(/\/+$/, '')), {
			method,
			headers: { Authorization: `Bearer ${pass}`, ...(body && { 'Content-Type': 'application/json' }) },
			body: body && JSON.stringify(body),
			redirect: 'error', // the token goes to this address only
			signal: AbortSignal.timeout(timeoutMs),
		});
		status = response.status;
		if (status !== 401) reply = await readReply(response);
	} catch (error) {
		// Only the kind: the text of an error can hold what was sent.
		const kind = error.cause?.code || error.name;
		logger.warn('The gateway did not answer', { orgId: String(orgId), action, kind });
		throw unavailable('The app gateway could not be reached. Try again in a moment.', { unclear: !['ECONNREFUSED', 'ENOTFOUND'].includes(kind) });
	}
	if (status === 200 && reply && typeof reply === 'object') return reply;
	const code = reply?.error?.code;
	if (Object.hasOwn(REFUSALS, String(code))) throw REFUSALS[code]();
	logger.warn('The gateway refused a request', { orgId: String(orgId), action, status });
	if (status === 401) throw unavailable('The app gateway refused the request. The person who runs Collix has to check its version and its GATEWAY_PASS_SECRET.');
	throw unavailable('The app gateway had a problem. Try again in a moment.', { unclear: true });
}

const repoNames = (value) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string' && GITHUB_REPO.test(name)) : []);

// Only known fields in their known form go on, whatever the gateway sent.
function toConnection(reply) {
	if (!['connected', 'not_connected', 'unreadable'].includes(reply.status)) throw unavailable('The app gateway sent an answer that could not be read.', { unclear: true });
	const updated = new Date(reply.updatedAt ?? NaN);
	return {
		status: reply.status,
		repos: repoNames(reply.repos),
		updatedAt: Number.isNaN(updated.getTime()) ? null : updated.toISOString(),
		version: /^[0-9a-f]{16}$/.test(reply.version) ? reply.version : null,
	};
}

// shortcut: remembered in this process only, so another server notices a change up to KNOWN_MS later; the gateway itself stops lookups at once
const known = new Map();

export const connectionStatus = async (orgId) => toConnection(await call(orgId, 'status'));

// A change and the repos from before it.
async function change(orgId, action, body) {
	try {
		const reply = await call(orgId, action, { body });
		return { connection: toConnection(reply), previous: repoNames(reply.previous), removed: reply.removed === true };
	} finally {
		known.delete(String(orgId));
	}
}
export const connect = (orgId, { token, repos, version }) => change(orgId, 'connect', { token, repos, version });
export const changeRepos = (orgId, { repos, version }) => change(orgId, 'repos', { repos, version });
export const disconnect = (orgId) => change(orgId, 'disconnect');

export async function testConnection(orgId) {
	const { results } = await call(orgId, 'test', { timeoutMs: TEST_TIMEOUT_MS });
	if (!Array.isArray(results)) throw unavailable('The app gateway sent an answer that could not be read.');
	return results.filter((item) => repoNames([item?.repo]).length && RESULTS.includes(item.result)).map(({ repo, result }) => ({ repo, result }));
}

// Whether a group's repo can be read now: active, not_connected, not_listed, or unknown if the gateway does not say. null: no repo, or no apps.
export async function repoStatus(orgId, repo) {
	if (!repo || !appSettings()) return null;
	const key = String(orgId);
	let entry = known.get(key);
	if (!entry || entry.until < Date.now()) {
		entry = { until: Date.now() + KNOWN_MS, connection: call(orgId, 'status', { timeoutMs: KNOWN_TIMEOUT_MS }).then(toConnection).catch(() => null) };
		known.set(key, entry);
	}
	const connection = await entry.connection;
	if (!connection) return 'unknown';
	if (connection.status !== 'connected') return 'not_connected';
	return isListed(connection, repo) ? 'active' : 'not_listed';
}

export const isListed = ({ repos }, repo) => repos.some((name) => name.toLowerCase() === repo.toLowerCase());
