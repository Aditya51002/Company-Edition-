// The name a source is listed under. A chat source is always named after who really sent it.
export function sourceTitle(source) {
  if (source.sourceType !== 'message') return `📄 ${source.name || source.filename || 'Document'}`;
  const date = new Date(source.sentAt);
  return `💬 ${source.senderName}${Number.isNaN(date.getTime()) ? '' : ` · ${date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`}`;
}
