import { ENDED } from './decisions.js';

const SHOWN = 3;

// The decisions to show under an answer: the current ones first, at most 3 of each kind, and how many are left out.
export function citedDecisions(sources) {
  const cited = sources.filter((source) => source.sourceType === 'decision');
  const current = cited.filter((source) => !ENDED[source.status]);
  const ended = cited.filter((source) => ENDED[source.status]);
  return [current, ended].filter((list) => list.length).map((list) => ({ shown: list.slice(0, SHOWN), more: Math.max(0, list.length - SHOWN) }));
}

// The name a source is listed under. A chat source is always named after who really sent it.
export function sourceTitle(source) {
  if (source.sourceType === 'decision') return `⚖️ ${ENDED[source.status] || 'Current'} decision · confirmed by ${source.confirmedBy?.name || 'an unknown person'}`;
  if (source.sourceType !== 'message') return `📄 ${source.name || source.filename || 'Document'}`;
  const date = new Date(source.sentAt);
  return `💬 ${source.senderName}${Number.isNaN(date.getTime()) ? '' : ` · ${date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`}`;
}
