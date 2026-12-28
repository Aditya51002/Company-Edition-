import { ENDED } from './decisions.js';

// The name a source is listed under. A chat source is always named after who really sent it.
export function sourceTitle(source) {
  if (source.sourceType === 'decision') return `⚖️ ${ENDED[source.status] || 'Current'} decision · confirmed by ${source.confirmedBy?.name || 'an unknown person'}`;
  if (source.sourceType !== 'message') return `📄 ${source.name || source.filename || 'Document'}`;
  const date = new Date(source.sentAt);
  return `💬 ${source.senderName}${Number.isNaN(date.getTime()) ? '' : ` · ${date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`}`;
}
