import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel } from './days.js';

test('a day is Today, Yesterday or its date, by the calendar and not by 24 hours', () => {
  const now = new Date(2027, 0, 1, 0, 5); // five past midnight, new year
  assert.equal(dayLabel(new Date(2027, 0, 1, 0, 1).toISOString(), now), 'Today');
  assert.equal(dayLabel(new Date(2026, 11, 31, 23, 59).toISOString(), now), 'Yesterday');
  assert.equal(dayLabel(new Date(2026, 11, 31, 0, 0).toISOString(), now), 'Yesterday');
  const older = dayLabel(new Date(2026, 11, 30, 23, 59).toISOString(), now);
  assert.match(older, /30/);
  assert.match(older, /2026/);
  assert.equal(dayLabel(undefined, now), '');
});
