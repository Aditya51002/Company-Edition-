import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceTitle } from './sources.js';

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
