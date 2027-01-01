// The same form the server accepts.
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/\.{0,2}[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;

// The repos in a text box, one on each line or with commas between. null: at least one is not owner/name.
export function parseRepos(text) {
  const names = [...new Set(text.toLowerCase().split(/[\s,]+/).filter(Boolean))];
  return names.length && names.every((name) => REPO.test(name)) ? names : null;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// "Web, Release and 2 private groups you are not in"
export function groupsText({ groups = [], hiddenGroups = 0 } = {}) {
  const parts = groups.map(({ name }) => name);
  if (hiddenGroups) parts.push(count(hiddenGroups, 'private group you are not in', 'private groups you are not in'));
  if (parts.length < 2) return parts[0] || '';
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

// The company's repos with the groups that use them, then the repos that groups still have but the company no longer lists.
export function reposWithUse(repos, usage) {
  const use = new Map(usage.map((entry) => [entry.repo, entry]));
  return [
    ...repos.map((repo) => ({ repo, listed: true, used: groupsText(use.get(repo)) })),
    ...usage.filter(({ repo }) => !repos.includes(repo)).map((entry) => ({ repo: entry.repo, listed: false, used: groupsText(entry) })),
  ];
}

export const groupCount = (usage) => usage.reduce((sum, { groups, hiddenGroups }) => sum + groups.length + hiddenGroups, 0);
