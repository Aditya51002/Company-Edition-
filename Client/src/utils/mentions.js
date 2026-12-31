// People mentioned in the text of the chat box: { id, name, detail, start }, where the text has "@name" at start.
// The id is what counts, because two people can have the same name. The server checks again who may be mentioned.

const endOf = ({ start, name }) => start + name.length + 1;
const isLetter = (char) => /[\p{L}\p{N}_]/u.test(char || '');

// What is being typed after an @ in front of the cursor: { start, query }, or null. An @ inside a word is an e-mail address.
export function mentionAt(text, caret, mentions) {
  const start = text.lastIndexOf('@', caret - 1);
  if (start < 0 || caret <= start || isLetter(text[start - 1]) || mentions.some((mention) => mention.start === start)) return null;
  const query = text.slice(start + 1, caret);
  // "@AI " at the start is a question to the AI, not the beginning of a name.
  if (/[\n]|^\s/.test(query) || query.length > 60 || (!text.slice(0, start).trim() && /^ai\s/i.test(query))) return null;
  return { start, query };
}

// The people whose name, any part of it, or login begins with the query. AI comes first only at the start of the text,
// so that Enter after "see you @" does not turn a message into a question.
export function suggestions(query, people, atStart) {
  const wanted = query.toLowerCase();
  const fits = ({ name, loginId = '' }) => ` ${name.toLowerCase()}`.includes(` ${wanted}`) || loginId.toLowerCase().startsWith(wanted);
  const ai = 'ai'.startsWith(wanted) ? [{ isAi: true, name: 'AI' }] : [];
  const found = people.filter(fits);
  return atStart ? [...ai, ...found] : [...found, ...ai];
}

// Moves the mentions along with an edit and drops those that the edit touched. caret: where the cursor is after the edit.
export function moveMentions(mentions, before, after, caret) {
  // What follows the cursor was not edited. This tells which of two equal names was removed.
  let kept = after.length - caret;
  if (!before.endsWith(after.slice(caret))) {
    kept = 0;
    while (kept < Math.min(before.length, after.length) && before.at(-1 - kept) === after.at(-1 - kept)) kept += 1;
  }
  let same = 0;
  while (same < Math.min(before.length, after.length) - kept && before[same] === after[same]) same += 1;
  return mentions.flatMap((mention) => {
    if (endOf(mention) <= same) return [mention];
    return mention.start >= before.length - kept ? [{ ...mention, start: mention.start + after.length - before.length }] : [];
  });
}

// The mentions the text really has now: "@Ravi" is none in "@Ravindra".
export const activeMentions = (mentions, text) => mentions.filter((mention) => text.slice(mention.start, endOf(mention)) === `@${mention.name}` && !isLetter(text[endOf(mention)]));

// Puts a chosen person in place of what was typed from start to caret.
export function addMention({ text, mentions, start, caret, person }) {
  const inserted = `@${person.name} `;
  const next = text.slice(0, start) + inserted + text.slice(caret).replace(/^ /, '');
  const mention = { id: person.id, name: person.name, detail: person.loginId, start };
  return { text: next, caret: start + inserted.length, mentions: [...moveMentions(mentions, text, next, start + inserted.length), mention] };
}
