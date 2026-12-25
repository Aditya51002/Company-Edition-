const positive = (value, fallback) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback);

// Number of proxies in front of the server. Never `true`: that would let any client choose its own IP.
export const trustProxyHops = (value = process.env.TRUST_PROXY_HOPS) => positive(value, 0);

export const LIMITS = Object.freeze({
	aiPerUserPerMinute: positive(process.env.AI_USER_LIMIT_PER_MINUTE, 10),
	aiPerCompanyPerMinute: positive(process.env.AI_COMPANY_LIMIT_PER_MINUTE, 60),
	// More than two per-user windows, so one person cannot fill every place.
	aiConcurrent: positive(process.env.AI_MAX_CONCURRENT, 25),
	messagesPerMinute: positive(process.env.MESSAGE_LIMIT_PER_MINUTE, 60),
	uploadsPerHour: positive(process.env.UPLOAD_LIMIT_PER_HOUR, 30),
	groupsPerHour: positive(process.env.GROUP_CREATE_LIMIT_PER_HOUR, 20),
	loginPerIp: positive(process.env.LOGIN_IP_LIMIT, 10),
	loginPerAccount: positive(process.env.LOGIN_ACCOUNT_LIMIT, 100),
});
