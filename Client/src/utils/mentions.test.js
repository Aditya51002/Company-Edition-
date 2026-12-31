import assert from 'node:assert/strict';
import test from 'node:test';
import { activeMentions, addMention, mentionAt, moveMentions, suggestions } from './mentions.js';

const RAVI = { id: 'r1', name: 'Ravi', loginId: 'ravi' };
const OTHER_RAVI = { id: 'r2', name: 'Ravi', loginId: 'ravi.k' };
const PEOPLE = [RAVI, OTHER_RAVI, { id: 'm', name: 'Meera Rao', loginId: 'mrao' }];
const pick = (state, person) => addMention({ ...state, start: state.text.lastIndexOf('@'), caret: state.text.length, person });
const edit = (state, text, caret = text.length) => ({ text, mentions: moveMentions(state.mentions, state.text, text, caret) });
const ids = ({ text, mentions }) => activeMentions(mentions, text).map(({ id }) => id);
const at = (text, mentions = []) => mentionAt(text, text.length, mentions);

test('an @ starts a mention only at the beginning of a word', () => {
  assert.deepEqual(at('@'), { start: 0, query: '' });
  assert.deepEqual(at('hi @Meera R'), { start: 3, query: 'Meera R' });
  assert.deepEqual(at('(@ra'), { start: 1, query: 'ra' });
  for (const text of ['', 'hi', 'ravi@acme', '@ ', '@Ravi\nhello', '@AI ', '  @ai what is new']) assert.equal(at(text), null, text);
  assert.deepEqual(mentionAt('@ra hello', 3, []), { start: 0, query: 'ra' });
  assert.equal(mentionAt('@ra', 0, []), null);
});

test('names are found by any part or by login, and AI is offered', () => {
  const found = (query, atStart = true) => suggestions(query, PEOPLE, atStart).map(({ id, isAi }) => (isAi ? 'AI' : id));
  assert.deepEqual(found(''), ['AI', 'r1', 'r2', 'm']);
  assert.deepEqual(found('', false), ['r1', 'r2', 'm', 'AI']);
  assert.deepEqual(found('a'), ['AI']);
  assert.deepEqual(found('RA'), ['r1', 'r2', 'm']);
  assert.deepEqual(found('mr'), ['m']);
  assert.deepEqual(found('Ravi hello'), []);
});

test('the id of the chosen person is kept, also for two people with one name', () => {
  let state = pick({ text: '@ra', mentions: [] }, OTHER_RAVI);
  assert.deepEqual([state.text, state.caret, ids(state)], ['@Ravi ', 6, ['r2']]);
  assert.equal(at(state.text, state.mentions), null, 'the list does not open again after a choice');
  state = pick({ ...state, text: `${state.text}and @` }, RAVI);
  assert.deepEqual([state.text, ids(state)], ['@Ravi and @Ravi ', ['r2', 'r1']]);
  assert.deepEqual(ids(edit(state, 'and @Ravi ', 0)), ['r1'], 'the first is removed');
  assert.deepEqual(ids(edit(state, '@Ravi and ')), ['r2'], 'the second is removed');
  const twins = { text: '@Ravi @Ravi ', mentions: [{ ...RAVI, start: 0 }, { ...OTHER_RAVI, start: 6 }] };
  assert.deepEqual(ids(edit(twins, '@Ravi ', 0)), ['r2'], 'equal text, the cursor tells which one is gone');
  assert.deepEqual(ids(edit(twins, '@Ravi ', 6)), ['r1']);
});

test('a mention moves with the text and goes away with its name', () => {
  const state = pick({ text: 'hi @me', mentions: [] }, PEOPLE[2]);
  assert.equal(state.text, 'hi @Meera Rao ');
  assert.deepEqual(ids(edit(state, 'oh hi @Meera Rao ', 3)), ['m']);
  assert.deepEqual(ids(edit(state, 'hi @Meera Rao, look')), ['m']);
  for (const [text, caret] of [['hi @Meera Ro ', 11], ['hi Meera Rao ', 3], ['hi ', 3], ['', 0], ['hi @Meera Raos ', 14], ['hi @Meera xRao ', 11]]) assert.deepEqual(ids(edit(state, text, caret)), [], text);
  // Typed by hand, no person was chosen.
  assert.deepEqual(ids({ text: '@Ravi', mentions: [] }), []);
});
