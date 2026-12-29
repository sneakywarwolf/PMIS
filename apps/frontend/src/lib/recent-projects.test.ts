import test from 'node:test';
import assert from 'node:assert/strict';
import { RECENT_LIMIT, pinnedIds, recentIds, recordRecent, sortByUse, togglePin } from './recent-projects.ts';

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
};

test('recent projects are newest first, without repeats, and capped', () => {
  const store = memory();
  for (let i = 0; i < 10; i++) recordRecent('u', `p${i}`, store);
  recordRecent('u', 'p5', store);
  assert.equal(recentIds('u', store).length, RECENT_LIMIT);
  assert.deepEqual(recentIds('u', store).slice(0, 2), ['p5', 'p9']);
  assert.deepEqual(recentIds('other', store), []);
});

test('pinning toggles, and pinned projects sort first', () => {
  const store = memory();
  togglePin('u', 'c', store);
  assert.deepEqual(pinnedIds('u', store), ['c']);
  const sorted = sortByUse([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['c'], ['b']);
  assert.deepEqual(sorted.map((s) => s.id), ['c', 'b', 'a']);
  togglePin('u', 'c', store);
  assert.deepEqual(pinnedIds('u', store), []);
});

test('unreadable storage gives nothing', () => {
  assert.deepEqual(recentIds('u', { getItem: () => '{', setItem: () => {} }), []);
});
