import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmedLine, decisionFinder, mergeDecisions, offerFinder, statementProblem } from './decisions.js';

const record = (id, minute, more = {}) => ({ id, messageId: `m-${id}`, status: 'active', changedAt: `2026-12-28T10:${minute}:00.000Z`, ...more });
const ids = (decisions) => decisions.map(({ id }) => id);

test('records are added newest first, and late news does not undo a change', () => {
  const withdrawn = record('a', '30', { status: 'withdrawn' });
  const merged = mergeDecisions([record('a', '10'), record('b', '20')], [withdrawn, record('c', '25')]);
  assert.deepEqual(ids(merged), ['a', 'c', 'b']);
  const later = mergeDecisions(merged, [record('a', '10'), record('b', '20')]);
  assert.deepEqual(later, merged);
});

test('the badge follows the records, whatever the message said when it was loaded', () => {
  const isDecision = decisionFinder([record('new', '10'), record('gone', '20', { status: 'withdrawn' }), record('old', '30', { status: 'replaced', messageId: 'm-new' })]);
  const message = (id, decisionId) => ({ id, meta: { decisionId } });
  assert.equal(isDecision(message('m-new')), true, 'confirmed after loading');
  assert.equal(isDecision(message('m-new', 'old')), true, 'reworded: the same message, another record');
  assert.equal(isDecision(message('m-gone', 'gone')), false, 'withdrawn after loading');
  assert.equal(isDecision(message('m-far', 'not-loaded')), true, 'a decision on a page that is not loaded');
  assert.equal(isDecision({ id: 'm-plain' }), false);
});

test('the line names who confirmed and who wrote, and never says who decided', () => {
  const line = confirmedLine({ confirmedBy: { name: 'Asha' }, decidedBy: { name: 'Ravi' } });
  assert.equal(line, 'Confirmed by Asha, from a message by Ravi');
  assert.doesNotMatch(line, /decided/i);
});

test('a statement must be 1 to 500 characters, and says how much is too much', () => {
  assert.equal(statementProblem('  '), 'Write what was decided');
  assert.equal(statementProblem(` ${'x'.repeat(500)} `), null);
  assert.equal(statementProblem('x'.repeat(620)), 'Too long by 120 characters. Please shorten it');
});

test('an offer follows the latest news, and a decision is never offered', () => {
  const offered = { id: 'a', meta: { decisionOffer: true } };
  const plain = { id: 'b', meta: {} };
  const none = () => false;
  assert.deepEqual([offered, plain].map(offerFinder(none, {})), [true, false]);
  assert.deepEqual([offered, plain].map(offerFinder(none, { a: false, b: true })), [false, true]);
  assert.equal(offerFinder(() => true, { a: true })(offered), false);
});
