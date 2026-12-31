const count = (number, one, many = `${one}s`) => `${number.toLocaleString('en')} ${number === 1 ? one : many}`;

const PERIODS = [
  { label: 'The last 24 hours', range: { period: '24h' } },
  { label: 'The last 7 days', range: { period: '7d' } },
  { label: 'Everything', range: { period: 'all' } },
];

// What to say and offer, the first choice being the fitting one. readState is what was read when the group was opened, or null if unknown.
export function catchUpChoices(readState) {
  const { lastReadMessageId: after, unreadCount = 0 } = readState || {};
  if (unreadCount && after) {
    return { intro: `${count(unreadCount, 'message')} came in since you were last here.`, choices: [{ label: 'Since I was last here', range: { after } }, ...PERIODS] };
  }
  if (unreadCount) {
    return { intro: `Welcome! You have not read anything in this group yet. ${count(unreadCount, 'message')} ${unreadCount === 1 ? 'was' : 'were'} written so far.`, choices: [PERIODS[2], PERIODS[1], PERIODS[0]] };
  }
  return { intro: readState ? 'You have no unread messages. You can still look back.' : 'Choose how far to look back.', choices: PERIODS };
}

// From the checked fields, never from the AI's sentence.
export function taskLine({ kind, person, writtenBy }) {
  if (kind === 'offered') return `Offered by ${writtenBy}`;
  return person ? `Asked by ${writtenBy}, for ${person}` : `Asked by ${writtenBy}, nobody is named`;
}

// What the summary does not cover.
export function coverageNotes({ messagesRead, messagesNotRead, messagesShortened }) {
  const notes = [];
  if (messagesNotRead) notes.push(`The summary covers only the newest ${count(messagesRead, 'message')}. ${count(messagesNotRead, 'older message was', 'older messages were')} not read.`);
  if (messagesShortened) notes.push(`${count(messagesShortened, 'very long message was', 'very long messages were')} shortened.`);
  return notes;
}

export const notShown = (number, what) => (number ? `${count(number, `more ${what} is`, `more ${what}s are`)} not shown here.` : null);
