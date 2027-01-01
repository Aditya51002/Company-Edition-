import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupCount, groupsText, parseRepos, reposWithUse } from './repos.js';

test('repos come from lines or commas, each once, and one wrong name refuses all', () => {
  assert.deepEqual(parseRepos(' Tea/Web\ntea/app, tea/web\n\n'), ['tea/web', 'tea/app']);
  for (const text of ['', ' \n', 'web', 'tea/web\nhttps://github.com/tea/app', 'tea/..', 'tea/web/issues']) assert.equal(parseRepos(text), null, text);
});

test('groups the admin may not see are only counted', () => {
  assert.equal(groupsText(), '');
  assert.equal(groupsText({ groups: [{ name: 'Web' }], hiddenGroups: 0 }), 'Web');
  assert.equal(groupsText({ groups: [], hiddenGroups: 1 }), '1 private group you are not in');
  assert.equal(groupsText({ groups: [{ name: 'Web' }, { name: 'Release' }], hiddenGroups: 2 }), 'Web, Release and 2 private groups you are not in');
});

test('a repo that a group still has but the company does not list is shown as such', () => {
  const usage = [{ repo: 'tea/old', groups: [], hiddenGroups: 2 }, { repo: 'tea/web', groups: [{ name: 'Web' }], hiddenGroups: 0 }];
  assert.deepEqual(reposWithUse(['tea/app', 'tea/web'], usage), [
    { repo: 'tea/app', listed: true, used: '' }, { repo: 'tea/web', listed: true, used: 'Web' }, { repo: 'tea/old', listed: false, used: '2 private groups you are not in' },
  ]);
  assert.equal(groupCount(usage), 3);
});
