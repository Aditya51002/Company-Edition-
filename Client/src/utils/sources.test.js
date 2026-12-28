import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceTitle } from './sources.js';

test('a chat source is named after who sent it, a document after its file', () => {
  const chat = sourceTitle({ sourceType: 'message', senderName: 'Ravi', sentAt: '2026-03-05T12:00:00.000Z', snippet: 'Asha (owner): yes' });
  assert.match(chat, /^💬 Ravi · .*2026$/);
  assert.equal(sourceTitle({ sourceType: 'message', senderName: 'Ravi' }), '💬 Ravi');
  assert.equal(sourceTitle({ name: 'plan.txt' }), '📄 plan.txt');
});
