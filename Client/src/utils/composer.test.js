import assert from 'node:assert/strict';
import test from 'node:test';
import { routeMessage, sendProblem } from './composer.js';
import { isSafeLink } from './safeLink.js';

test('only the exact word @AI at the start asks the AI', () => {
  for (const text of ['@AI when is the release?', '@ai when is the release?', '  @Ai\nwhen is the release?']) {
    assert.deepEqual(routeMessage(text), { to: 'ai', text: 'when is the release?' });
  }
  for (const text of ['@airport pickup at 5', '@aisha can you check', 'ask @AI later', '@AI, hello', 'hello']) {
    assert.deepEqual(routeMessage(text), { to: 'group', text: text.trim() });
  }
  assert.deepEqual(routeMessage('@AI  '), { to: 'ai', text: '' });
});

test('only http, https and mailto links are allowed', () => {
  for (const url of ['http://a.test', 'https://a.test/x?y=1', 'HTTPS://A.TEST', 'mailto:a@b.test']) assert.ok(isSafeLink(url), url);
  for (const url of ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '//evil.test', '/relative', 'ftp://a.test', '', undefined]) {
    assert.equal(isSafeLink(url), false, String(url));
  }
});

test('a timed-out send says it may have been sent', () => {
  assert.equal(sendProblem(new Error('operation has timed out')), 'Could not confirm it was sent. Check the chat before sending again');
  assert.equal(sendProblem(null, { error: { message: 'Too many messages' } }), 'Too many messages');
  assert.equal(sendProblem(null, { success: true }), null);
});
