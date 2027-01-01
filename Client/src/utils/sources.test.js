import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatNote, citedDecisions, githubParts, isGithub, sourceTitle } from './sources.js';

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

const issue = (number, more = {}) => ({ sourceType: 'github_issue', app: 'github', repo: 'tea/web', number, title: 'Dark mode', state: 'open', checkedAt: new Date(new Date().getFullYear(), 0, 1, 10, 0).toISOString(), ...more });

test('an issue is named with its state and the time of the check, and its title is only text', () => {
  const line = ({ name, rest }) => name + rest;
  assert.equal(line(githubParts(issue(3))), 'GitHub issue #3, open, Dark mode, checked 1 Jan 10:00');
  assert.equal(line(githubParts(issue(3, { title: '<b>x</b> [a](javascript:x)', state: 'closed', checkedAt: new Date(2020, 4, 2, 9, 5).toISOString() }))), 'GitHub issue #3, closed, <b>x</b> [a](javascript:x), checked 2 May 2020 09:05');
  assert.equal(line(githubParts({ ...issue(3), sourceType: 'github_lookup' })), 'Issues of tea/web, checked 1 Jan 10:00');
  assert.match(githubParts(issue(3, { checkedAt: undefined })).rest, /unknown time/);
});

test('the note about chat: never "based on" next to GitHub, and never gone when chat was used', () => {
  const [chat, file] = [{ sourceType: 'message', n: 1 }, { name: 'plan.txt' }];
  const uses = { usesChat: true };
  for (const sources of [[issue(3)], [chat, issue(3)], [{ sourceType: 'github_lookup' }, chat], [{ sourceType: 'decision' }]]) assert.match(chatNote(uses, sources), /^The answer may also use chat messages/);
  for (const sources of [[], [chat], [chat, file]]) assert.match(chatNote(uses, sources), /^Based on chat messages/);
  assert.equal(chatNote({}, [issue(3)]), null);
});

test('sources of older answers are not taken for GitHub', () => {
  assert.deepEqual([{ sourceType: 'message' }, { name: 'plan.txt' }, { sourceType: 'decision' }, {}, null, undefined].map(isGithub), Array(6).fill(false));
  assert.deepEqual([issue(1), { sourceType: 'github_lookup' }].map(isGithub), [true, true]);
});
