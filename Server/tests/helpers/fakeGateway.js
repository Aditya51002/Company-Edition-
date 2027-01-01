// A stand-in for the gateway's connection routes: a real HTTP server on this computer that checks the pass as the gateway does.
// It keeps the tokens where a test can look at them. reply: a function that answers in its place.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';

const ACTIONS = {
	'GET /connections/github': 'status', 'PUT /connections/github': 'connect', 'PATCH /connections/github': 'repos',
	'DELETE /connections/github': 'disconnect', 'POST /connections/github/test': 'test',
};

export async function startFakeGateway(secret) {
	const gateway = { stored: new Map(), calls: [], reply: null };
	let changes = 0;
	const state = (org) => {
		const found = gateway.stored.get(org);
		if (!found) return { status: 'not_connected', repos: [], updatedAt: null, version: null };
		return { status: 'connected', repos: found.repos, updatedAt: '2027-01-02T10:00:00+00:00', version: found.version };
	};
	const save = (org, token, repos) => gateway.stored.set(org, { token, repos, version: createHash('sha256').update(String(changes += 1)).digest('hex').slice(0, 16) });
	gateway.connect = (org, repos) => save(String(org), 'ghp_SEEDED0MADE0UP', repos);

	const answer = (action, org, body) => {
		const before = state(org);
		if (action === 'status') return [200, before];
		if (action === 'test') return before.version ? [200, { results: before.repos.map((repo) => ({ repo, result: 'works' })) }] : [404, { error: { code: 'NOT_CONNECTED' } }];
		if (action === 'disconnect') {
			gateway.stored.delete(org);
			return [200, { ...state(org), removed: Boolean(before.version), previous: before.repos }];
		}
		if (body.version !== before.version) return [409, { error: { code: 'CHANGED' } }];
		save(org, action === 'connect' ? body.token : gateway.stored.get(org).token, body.repos);
		return [200, { ...state(org), previous: before.repos }];
	};

	const server = createServer(async (req, res) => {
		let text = '';
		for await (const part of req) text += part;
		const call = { route: `${req.method} ${req.url}`, pass: req.headers.authorization?.replace('Bearer ', ''), body: text ? JSON.parse(text) : undefined };
		gateway.calls.push(call);
		const send = (status, body, headers = {}) => res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body));
		let claims;
		try {
			claims = jwt.verify(call.pass, secret, { algorithms: ['HS256'], issuer: 'collix-backend', audience: 'mcp-gateway-connections' });
		} catch { /* refused below */ }
		if (!claims || claims.action !== ACTIONS[call.route] || claims.exp - claims.iat > 60) return send(401, 'A valid pass is required.');
		if (gateway.reply) return gateway.reply({ ...call, org: claims.orgId, send, state });
		return send(...answer(claims.action, claims.orgId, call.body));
	}).listen(0, '127.0.0.1');
	await once(server, 'listening');
	gateway.url = `http://127.0.0.1:${server.address().port}/mcp`;
	gateway.stop = () => { server.closeAllConnections(); server.close(); };
	return gateway;
}
