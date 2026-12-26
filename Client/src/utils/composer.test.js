import assert from 'node:assert/strict';
import test from 'node:test';
import { pendingSend, routeMessage, sendProblem } from './composer.js';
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
  assert.equal(sendProblem(new Error('operation has timed out')), 'Could not confirm it was sent. Press send again, it will not be posted twice');
  assert.equal(sendProblem(null, { error: { message: 'Too many messages' } }), 'Too many messages');
  assert.equal(sendProblem(null, { success: true }), null);
});

test('a retry keeps its id; a new message gets a new one', () => {
  const first = pendingSend(null, 'g1', 'hello');
  assert.match(first.id, /^[a-f0-9]{32}$/);
  assert.equal(pendingSend(first, 'g1', 'hello'), first);
  assert.notEqual(pendingSend(first, 'g2', 'hello').id, first.id);
  assert.notEqual(pendingSend(first, 'g1', 'hello!').id, first.id);
  assert.notEqual(pendingSend(null, 'g1', 'hello').id, first.id);
});
