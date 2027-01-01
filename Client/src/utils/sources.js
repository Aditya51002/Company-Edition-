import { ENDED } from './decisions.js';

const SHOWN = 3;

// The decisions to show under an answer: the current ones first, at most 3 of each kind, and how many are left out.
export function citedDecisions(sources) {
  const cited = sources.filter((source) => source.sourceType === 'decision');
  const current = cited.filter((source) => !ENDED[source.status]);
  const ended = cited.filter((source) => ENDED[source.status]);
  return [current, ended].filter((list) => list.length).map((list) => ({ shown: list.slice(0, SHOWN), more: Math.max(0, list.length - SHOWN) }));
}

// What was read on GitHub, kept apart from chat, files and decisions. Older answers have none.
export const isGithub = (source) => source?.sourceType === 'github_issue' || source?.sourceType === 'github_lookup';

// "GitHub issue #3, open, Dark mode, checked 1 Jan 10:00". The state is the one from that time.
export function githubParts(source) {
  const date = new Date(source.checkedAt);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  const checked = Number.isNaN(date.getTime()) ? 'at an unknown time' : `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year })} ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
  return source.sourceType === 'github_issue'
    ? { name: `GitHub issue #${source.number}`, rest: `, ${source.state}, ${source.title}, checked ${checked}` }
    : { name: `Issues of ${source.repo}`, rest: `, checked ${checked}` };
}

// The app knows what was sent to the AI, not what it used. So next to another kind of fact it can only say "may".
export function chatNote({ usesChat }, sources) {
  if (!usesChat) return null;
  return sources.some((source) => isGithub(source) || source.sourceType === 'decision')
    ? 'The answer may also use chat messages, which are not confirmed decisions'
    : 'Based on chat messages, not a confirmed decision';
}

// The name a source is listed under. A chat source is always named after who really sent it.
export function sourceTitle(source) {
  if (source.sourceType === 'decision') return `⚖️ ${ENDED[source.status] || 'Current'} decision · confirmed by ${source.confirmedBy?.name || 'an unknown person'}`;
  if (source.sourceType !== 'message') return `📄 ${source.name || source.filename || 'Document'}`;
  const date = new Date(source.sentAt);
  return `💬 ${source.senderName}${Number.isNaN(date.getTime()) ? '' : ` · ${date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`}`;
}
