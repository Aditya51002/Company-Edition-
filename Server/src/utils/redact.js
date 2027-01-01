// Removes secrets from text before it is logged.
const RULES = [
	[/(https?:\/\/[^\s"'\\?#]+)[?#][^\s"'\\]*/gi, '$1?[redacted]'], // signed links keep their path only
	[/\bBearer\s+[^\s"'\\,]+/gi, 'Bearer [redacted]'],
	[/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]'], // login tokens
	[/\bgsk_\w+/g, '[redacted]'],
	[/(?:github_pat|gh[pousr])_\w+/g, '[redacted]'], // GitHub tokens
	[/\/\/[^\s"'\\/@]+:[^\s"'\\/@]+@/g, '//[redacted]@'], // passwords inside addresses
];
const SECRET_VARIABLES = ['AI_SERVICE_TOKEN', 'JWT_SECRET', 'GATEWAY_PASS_SECRET', 'IMAGEKIT_PRIVATE_KEY', 'GROQ_API_KEY'];

export function redact(text) {
	let clean = RULES.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), String(text));
	for (const name of SECRET_VARIABLES) {
		const secret = process.env[name];
		if (secret?.length >= 8) clean = clean.split(secret).join('[redacted]');
	}
	return clean;
}
