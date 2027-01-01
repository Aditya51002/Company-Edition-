import { ValidationError } from '../utils/AppError.js';
import { GITHUB_REPO } from './group.validator.js';

const MAX_REPOS = 50; // as in the gateway
const GITHUB_TOKEN = /^(?:github_pat|gh[pousr])_[A-Za-z0-9_]{4,240}$/;

// No message repeats what was sent: a token can end up in the wrong box.
export function validateGithubRepos(body = {}) {
	const { repos, version = null } = body ?? {};
	if (!Array.isArray(repos) || !repos.length || repos.length > MAX_REPOS) throw new ValidationError(`Name 1 to ${MAX_REPOS} repos`);
	const names = repos.map((name) => (typeof name === 'string' ? name.trim().toLowerCase() : ''));
	if (!names.every((name) => GITHUB_REPO.test(name))) throw new ValidationError('Write each repo as owner/name, for example acme/website');
	if (version !== null && (typeof version !== 'string' || !/^[0-9a-f]{16}$/.test(version))) throw new ValidationError('Load the page again, then repeat the change');
	return { repos: [...new Set(names)], version };
}

export function validateGithubConnection(body = {}) {
	const token = typeof body?.token === 'string' ? body.token.trim() : '';
	if (!GITHUB_TOKEN.test(token)) throw new ValidationError('This does not look like a GitHub token. A fine-grained token starts with github_pat_');
	return { ...validateGithubRepos(body), token };
}
