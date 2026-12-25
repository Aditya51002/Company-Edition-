import assert from 'node:assert/strict';
import test from 'node:test';
import { isStaleSession, revocationAction, revocationMessage, session } from './session.js';

test('a revoked event before the new token is saved does not sign this tab out', () => {
  session.changingPassword = true;
  assert.equal(revocationAction({ reason: 'password_changed', socketToken: 'old', storedToken: 'old' }), 'ignore');
  assert.equal(isStaleSession('old', 'old'), true); // a 401 for another request made during the change
  session.changingPassword = false;
});

test('a newer token in this browser is picked up instead of signing out', () => {
  assert.equal(revocationAction({ reason: 'password_changed', socketToken: 'old', storedToken: 'new' }), 'adopt');
  assert.equal(isStaleSession('old', 'new'), true);
});

test('another tab waits for the new token; a real end of the session signs out', () => {
  assert.equal(revocationAction({ reason: 'password_changed', socketToken: 'old', storedToken: 'old' }), 'wait');
  for (const reason of ['logged_out', 'deactivated', 'expired', 'revoked']) {
    assert.equal(revocationAction({ reason, socketToken: 'old', storedToken: 'old' }), 'sign_out');
    assert.equal(revocationAction({ reason, socketToken: 'old', storedToken: null }), 'sign_out');
  }
  assert.equal(isStaleSession('old', 'old'), false);
});

test('only an administrator action is described as one', () => {
  assert.match(revocationMessage('deactivated'), /administrator/);
  for (const reason of ['logged_out', 'password_changed', 'expired']) {
    assert.doesNotMatch(revocationMessage(reason), /administrator/);
  }
});
