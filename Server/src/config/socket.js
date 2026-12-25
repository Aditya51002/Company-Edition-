const DEFAULT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost'];

export function getAllowedOrigins(origin = process.env.CLIENT_URL || process.env.CLIENT_ORIGIN) {
	const local = process.env.NODE_ENV === 'production' ? [] : DEFAULT_ORIGINS;
	const configured = origin
		? origin.split(',').map((value) => value.trim().replace(/\/+$/, '')).filter(Boolean)
		: [];
	return [...new Set([...configured, ...local])];
}

export function createSocketConfig({ origin } = {}) {
	return {
		cors: {
			origin: getAllowedOrigins(origin),
			credentials: true,
			methods: ['GET', 'POST'],
		},
	};
}
