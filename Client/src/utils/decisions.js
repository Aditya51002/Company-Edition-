export const MAX_DECISION_TEXT = 500; // the same limit as on the server, for the statement and the reason

// Says that a decision is no longer valid.
export const ENDED = { replaced: 'Replaced', withdrawn: 'Withdrawn' };

const newestFirst = (a, b) => b.changedAt.localeCompare(a.changedAt) || b.id.localeCompare(a.id);

// Adds or updates records. A copy older than the one already here is dropped, so late news cannot undo a change.
export function mergeDecisions(current, incoming) {
  const byId = new Map(current.map((decision) => [decision.id, decision]));
  for (const decision of incoming) {
    if (!(byId.get(decision.id)?.changedAt > decision.changedAt)) byId.set(decision.id, decision);
  }
  return [...byId.values()].sort(newestFirst);
}

// Is this message an active decision? The message says what was true when it was loaded, the records know what changed since.
export function decisionFinder(decisions) {
  const activeMessages = new Set(decisions.filter(({ status }) => status === 'active').map(({ messageId }) => messageId));
  const ended = new Set(decisions.filter(({ status }) => status !== 'active').map(({ id }) => id));
  return (message) => activeMessages.has(message.id) || Boolean(message.meta?.decisionId && !ended.has(message.meta.decisionId));
}

// Is this message offered as a decision? changes holds the live news by message id, which is newer than what the message was loaded with.
export function offerFinder(isDecision, changes) {
  return (message) => Boolean(changes[message.id] ?? message.meta?.decisionOffer) && !isDecision(message);
}

// Never "decided by": the author wrote the message, someone else may have made it a decision.
export function confirmedLine({ confirmedBy, decidedBy }) {
  return `Confirmed by ${confirmedBy?.name || 'an unknown person'}, from a message by ${decidedBy?.name || 'an unknown person'}`;
}

// What is wrong with a statement, or null.
export function statementProblem(statement) {
  const { length } = statement.trim();
  if (!length) return 'Write what was decided';
  return length > MAX_DECISION_TEXT ? `Too long by ${length - MAX_DECISION_TEXT} characters. Please shorten it` : null;
}

export const formatWhen = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
