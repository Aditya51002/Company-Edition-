const UNCONFIRMED = 'Could not confirm it was sent. Press send again, it will not be posted twice';

// What to tell the sender after a send, or null when it was accepted. A timed-out message may have arrived.
export function sendProblem(timedOut, response) {
  if (timedOut) return UNCONFIRMED;
  return response?.error ? response.error.message || 'Failed to send message' : null;
}

// Where a typed message goes. Only the exact word "@AI" at the start asks the AI.
export function routeMessage(input) {
  const text = input.trim();
  const mention = /^@ai(?=\s|$)/i.exec(text);
  return mention ? { to: 'ai', text: text.slice(mention[0].length).trim() } : { to: 'group', text };
}

// The id that makes a repeated send count once: kept while the same text is unsent in the same group.
export function pendingSend(previous, groupId, text) {
  if (previous?.groupId === groupId && previous.text === text) return previous;
  // Not crypto.randomUUID: browsers offer it only on https and localhost.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { groupId, text, id };
}
