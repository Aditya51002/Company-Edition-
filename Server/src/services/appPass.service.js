import jwt from 'jsonwebtoken';
import { appSettingsFor } from '../config/apps.js';

const PASS_SECONDS = 120;
const READ_ACTIONS = Object.freeze(['github.list_issues', 'github.get_issue']);

// What the AI service needs to look something up for one question, or null if this group has no app.
// Call it only after the membership, limit and AI checks. The pass is a secret: it goes in a header to the AI service and nowhere else.
export function appAccess({ orgId, groupId, userId, repo }) {
	const settings = appSettingsFor(orgId);
	if (!settings || !repo) return null;
	const pass = jwt.sign(
		{ orgId: String(orgId), groupId: String(groupId), userId: String(userId), actions: READ_ACTIONS, repos: [repo] },
		settings.secret,
		{ algorithm: 'HS256', issuer: 'collix-backend', audience: 'mcp-gateway', expiresIn: PASS_SECONDS, notBefore: 0 },
	);
	return { pass, details: { gatewayUrl: settings.url, repo, actions: READ_ACTIONS } };
}
