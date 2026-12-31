import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryOptions, shows, testingTypesFor } from './compliance.ts';

const values = (...args: Parameters<typeof categoryOptions>) => categoryOptions(...args).map(([v]) => v);

test('ASV takes NPCI\'s place, and offers Network only', () => {
  assert.deepEqual(values('VAPT'), ['VAPT', 'PCI', 'CERT_IN', 'ASV']);
  assert.deepEqual(testingTypesFor('ASV'), ['NETWORK']);
  assert.equal(testingTypesFor('PCI').length, 6);
});

test('an existing project can only move to ASV when it is a Network project', () => {
  assert.ok(values('VAPT', 'NETWORK').includes('ASV'));
  assert.ok(!values('VAPT', 'WEB').includes('ASV'));
});

test('something already NPCI still shows NPCI', () => {
  assert.ok(values('NPCI', 'WEB').includes('NPCI'));
});

test('ASV projects hide what their report never prints; other projects keep it', () => {
  assert.equal(shows('ASV', 'findings'), false);
  assert.equal(shows('ASV', 'template'), false);
  assert.equal(shows('PCI', 'findings'), true);
  assert.equal(shows(null, 'template'), true);
});
