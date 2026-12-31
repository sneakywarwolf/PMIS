import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysLeft } from './days-left.ts';

test('counts calendar days, whatever the time of day', () => {
  const late = new Date(2026, 11, 31, 23, 30);
  assert.equal(daysLeft('2027-01-03T00:00:00.000Z', late), 3);
  assert.equal(daysLeft('2026-12-31', late), 0);
  assert.equal(daysLeft('2026-12-29', late), -2);
});
