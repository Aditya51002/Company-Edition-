const UNCONFIRMED = 'Could not confirm it was sent. Check the chat before sending again';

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
