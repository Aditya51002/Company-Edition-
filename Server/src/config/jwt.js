export const JWT_ALGORITHM = 'HS256';
const MIN_SECRET_LENGTH = 32;
// Values printed in .env.example, now or before.
const EXAMPLES = ['your-super-secret-jwt-key', 'replace-with-at-least-32-random-characters'];

// Checked at startup. The message never contains the secret.
export function assertJwtSecret(secret = process.env.JWT_SECRET) {
	if (!secret || secret.length < MIN_SECRET_LENGTH || EXAMPLES.includes(secret)) {
		throw new Error(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters and not the example value`);
	}
}
