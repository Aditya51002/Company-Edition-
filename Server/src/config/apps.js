const MIN_SECRET_LENGTH = 32;

function readSettings() {
	const [url, secret, orgId] = ['GATEWAY_URL', 'GATEWAY_PASS_SECRET', 'GATEWAY_ORG_ID'].map((name) => (process.env[name] || '').trim());
	return url && secret && orgId ? { url, secret, orgId } : null;
}

// The messages never contain a value.
function problemWith({ url, secret, orgId }) {
	if (secret.length < MIN_SECRET_LENGTH) return `GATEWAY_PASS_SECRET must be at least ${MIN_SECRET_LENGTH} characters`;
	if (secret === process.env.JWT_SECRET?.trim()) return 'GATEWAY_PASS_SECRET must not be the same as JWT_SECRET';
	if (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) return 'GATEWAY_URL must be an http or https address';
	if (!/^[0-9a-f]{24}$/.test(orgId)) return 'GATEWAY_ORG_ID must be the id of one company';
	return null;
}

// Checked at startup. Without all three settings apps are off, and that is fine.
export function assertAppSettings() {
	const settings = readSettings();
	const problem = settings && problemWith(settings);
	if (problem) throw new Error(problem);
}

// What is needed to reach the apps, or null: the gateway serves one company only.
export function appSettingsFor(orgId) {
	const settings = readSettings();
	return settings && settings.orgId === String(orgId) && !problemWith(settings) ? settings : null;
}
