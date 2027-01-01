import { BlockList } from 'node:net';

const MIN_SECRET_LENGTH = 32;

const PRIVATE = new BlockList();
for (const [address, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]]) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::1', 128], ['fc00::', 7]]) PRIVATE.addSubnet(address, bits, 'ipv6');

// This computer or a private network. A name counts if it cannot be one on the internet: a single word such as a Docker service, or .internal.
function isPrivateHost(hostname) {
	if (hostname.startsWith('[')) return PRIVATE.check(hostname.slice(1, -1), 'ipv6');
	if (/^[\d.]+$/.test(hostname)) return PRIVATE.check(hostname, 'ipv4');
	return !hostname.includes('.') || /\.(?:localhost|internal)$/.test(hostname);
}

function readSettings() {
	const [url, secret] = ['GATEWAY_URL', 'GATEWAY_PASS_SECRET'].map((name) => (process.env[name] || '').trim());
	return url && secret ? { url, secret } : null;
}

// The messages never contain a value.
function problemWith({ url, secret }) {
	if (secret.length < MIN_SECRET_LENGTH) return `GATEWAY_PASS_SECRET must be at least ${MIN_SECRET_LENGTH} characters`;
	if (secret === process.env.JWT_SECRET?.trim()) return 'GATEWAY_PASS_SECRET must not be the same as JWT_SECRET';
	const { protocol, hostname, username, password } = URL.canParse(url) ? new URL(url) : {};
	if (!['http:', 'https:'].includes(protocol) || username || password) return 'GATEWAY_URL must be an http or https address, without a name or password in it';
	if (protocol === 'http:' && !isPrivateHost(hostname)) {
		return 'GATEWAY_URL must start with https, because GitHub tokens are sent to it. Plain http is allowed only for this computer or a private network';
	}
	return null;
}

// Checked at startup. Without both settings apps are off, and that is fine.
export function assertAppSettings() {
	const settings = readSettings();
	const problem = settings && problemWith(settings);
	if (problem) throw new Error(problem);
}

// What is needed to reach the gateway, or null: apps are off.
export function appSettings() {
	const settings = readSettings();
	return settings && !problemWith(settings) ? settings : null;
}
