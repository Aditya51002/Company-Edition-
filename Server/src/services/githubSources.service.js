const MAX_TITLE = 200;
const MAX_SOURCES = 30; // at most 20 issues of a list and 2 asked for by number are shown to the model

// On one line, without characters that turn the reading direction around. It is shown as plain text only.
const plainText = (text) => text.toWellFormed().replace(/[\u202A-\u202E\u2066-\u2069]/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, MAX_TITLE).toWellFormed();

// What the AI service says it read on GitHub, checked again. repo is the group's own, which the pass was signed for.
// Only known fields are kept, and the link is made here: one that comes along, or stands in an issue, is never used.
export function checkedGithubSources(sources, repo) {
	const seen = new Set();
	return sources.flatMap(({ sourceType, repo: readRepo, number, title, state, checkedAt }) => {
		const checked = typeof checkedAt === 'string' ? new Date(checkedAt) : new Date(NaN);
		if (!repo || readRepo !== repo || Number.isNaN(checked.getTime())) return [];
		const common = { sourceType, app: 'github', repo, checkedAt: checked.toISOString() };
		const key = sourceType === 'github_lookup' ? sourceType : number;
		if (seen.has(key) || seen.size === MAX_SOURCES) return [];
		if (sourceType === 'github_lookup') {
			seen.add(key);
			return [{ ...common, url: `https://github.com/${repo}/issues` }];
		}
		if (!Number.isSafeInteger(number) || number < 1 || typeof title !== 'string' || !['open', 'closed'].includes(state)) return [];
		seen.add(key);
		return [{ ...common, number, title: plainText(title), state, url: `https://github.com/${repo}/issues/${number}` }];
	});
}

export const isGithubSource = ({ sourceType } = {}) => typeof sourceType === 'string' && sourceType.startsWith('github_');
