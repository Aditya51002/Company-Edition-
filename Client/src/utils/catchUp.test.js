import assert from 'node:assert/strict';
import test from 'node:test';
import { catchUpChoices, coverageNotes, notShown, taskLine } from './catchUp.js';

const offered = (state) => {
  const { intro, choices } = catchUpChoices(state);
  return [intro, choices.map(({ range }) => range.after || range.period)];
};

test('the first choice fits: since the last visit, everything for a new member, or a period', () => {
  assert.deepEqual(offered({ lastReadMessageId: 'm1', unreadCount: 1 }), ['1 message came in since you were last here.', ['m1', '24h', '7d', 'all']]);
  assert.deepEqual(offered({ lastReadMessageId: null, unreadCount: 1200 }), ['Welcome! You have not read anything in this group yet. 1,200 messages were written so far.', ['all', '7d', '24h']]);
  for (const lastReadMessageId of ['m1', null]) assert.deepEqual(offered({ lastReadMessageId, unreadCount: 0 }), ['You have no unread messages. You can still look back.', ['24h', '7d', 'all']]);
  assert.deepEqual(offered(null), ['Choose how far to look back.', ['24h', '7d', 'all']]);
});

test('a task says who wrote it, and for whom', () => {
  assert.equal(taskLine({ kind: 'offered', person: 'Ravi', writtenBy: 'Ravi' }), 'Offered by Ravi');
  assert.equal(taskLine({ kind: 'asked', person: 'Ravi', writtenBy: 'Asha' }), 'Asked by Asha, for Ravi');
  assert.equal(taskLine({ kind: 'asked', person: null, writtenBy: 'Asha' }), 'Asked by Asha, nobody is named');
});

test('what is left out is always said, with the number', () => {
  assert.deepEqual(coverageNotes({ messagesRead: 31, messagesNotRead: 0, messagesShortened: 0 }), []);
  assert.deepEqual(coverageNotes({ messagesRead: 140, messagesNotRead: 1860, messagesShortened: 1 }), [
    'The summary covers only the newest 140 messages. 1,860 older messages were not read.', '1 very long message was shortened.',
  ]);
  assert.equal(notShown(0, 'decision'), null);
  assert.equal(notShown(1, 'decision'), '1 more decision is not shown here.');
  assert.equal(notShown(12, 'mention'), '12 more mentions are not shown here.');
});
