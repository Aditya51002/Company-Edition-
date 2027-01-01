// Unset or empty means the default. Anything else invalid stops the server at startup, so a typo is noticed.
function wholeNumber(env, name, fallback, min = 1) {
	const text = String(env[name] ?? '').trim();
	if (!text) return fallback;
	const value = Number(text);
	if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min) {
		throw new Error(`${name} must be a whole number of ${min} or more, got "${text}"`);
	}
	return value;
}

// Number of proxies in front of the server. Never `true`: that would let any client choose its own IP.
export const trustProxyHops = (value = process.env.TRUST_PROXY_HOPS) => wholeNumber({ TRUST_PROXY_HOPS: value }, 'TRUST_PROXY_HOPS', 0, 0);

export function readLimits(env) {
	return Object.freeze({
		aiPerUserPerMinute: wholeNumber(env, 'AI_USER_LIMIT_PER_MINUTE', 10),
		aiPerUserPerDay: wholeNumber(env, 'AI_USER_LIMIT_PER_DAY', 100),
		aiPerCompanyPerMinute: wholeNumber(env, 'AI_COMPANY_LIMIT_PER_MINUTE', 60),
		aiConcurrent: wholeNumber(env, 'AI_MAX_CONCURRENT', 25),
		aiConcurrentPerCompany: wholeNumber(env, 'AI_MAX_CONCURRENT_PER_COMPANY', 10),
		aiConcurrentPerUser: wholeNumber(env, 'AI_MAX_CONCURRENT_PER_USER', 2),
		aiSettingsPerHour: wholeNumber(env, 'AI_SETTINGS_LIMIT_PER_HOUR', 20),
		messagesPerMinute: wholeNumber(env, 'MESSAGE_LIMIT_PER_MINUTE', 60),
		uploadsPerHour: wholeNumber(env, 'UPLOAD_LIMIT_PER_HOUR', 30),
		groupsPerHour: wholeNumber(env, 'GROUP_CREATE_LIMIT_PER_HOUR', 20),
		integrationsPerMinute: wholeNumber(env, 'INTEGRATION_LIMIT_PER_MINUTE', 30),
		loginPerIp: wholeNumber(env, 'LOGIN_IP_LIMIT', 50),
		loginPerAccount: wholeNumber(env, 'LOGIN_ACCOUNT_LIMIT', 100),
	});
}

export const LIMITS = readLimits(process.env);
