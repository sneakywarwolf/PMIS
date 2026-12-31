import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readinessOf } from './finding-readiness.ts';

const step = (description: string, imagePath: string | null) => ({ description, imagePath });

test('every step needs both a description and a screenshot', () => {
  assert.equal(readinessOf([]), 'both_missing');
  assert.equal(readinessOf([step('a', 'p.png')]), 'ready');
  assert.equal(readinessOf([step('a', 'p.png'), step('b', null)]), 'poc_missing');
  assert.equal(readinessOf([step('a', 'p.png'), step('  ', 'q.png')]), 'steps_missing');
  assert.equal(readinessOf([step('', null)]), 'both_missing');
});
