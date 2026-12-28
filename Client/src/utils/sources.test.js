import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citedDecisions, sourceTitle } from './sources.js';

test('a chat source is named after who sent it, a document after its file', () => {
  const chat = sourceTitle({ sourceType: 'message', senderName: 'Ravi', sentAt: '2026-03-05T12:00:00.000Z', snippet: 'Asha (owner): yes' });
  assert.match(chat, /^💬 Ravi · .*2026$/);
  assert.equal(sourceTitle({ sourceType: 'message', senderName: 'Ravi' }), '💬 Ravi');
  assert.equal(sourceTitle({ name: 'plan.txt' }), '📄 plan.txt');
});

test('a decision is named after who confirmed it, and says when it is no longer valid', () => {
  const decision = { sourceType: 'decision', status: 'active', confirmedBy: { name: 'Asha' }, decidedBy: { name: 'Ravi' }, snippet: 'We use MySQL' };
  assert.equal(sourceTitle(decision), '⚖️ Current decision · confirmed by Asha');
  assert.equal(sourceTitle({ ...decision, status: 'withdrawn' }), '⚖️ Withdrawn decision · confirmed by Asha');
});

test('cited decisions: the current ones first, at most 3 of each kind, and the rest counted', () => {
  const decision = (n, status = 'active') => ({ sourceType: 'decision', n, status });
  const numbers = (sources) => citedDecisions(sources).map(({ shown, more }) => [shown.map(({ n }) => n), more]);
  assert.deepEqual(numbers([{ sourceType: 'message', n: 9 }]), []);
  assert.deepEqual(numbers([decision(1), decision(2)]), [[[1, 2], 0]]);
  assert.deepEqual(numbers([decision(6, 'replaced'), decision(1), decision(2), decision(3), decision(4), decision(5), decision(7, 'withdrawn')]), [[[1, 2, 3], 2], [[6, 7], 0]]);
});
