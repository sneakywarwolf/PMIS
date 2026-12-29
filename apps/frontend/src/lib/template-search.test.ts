import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesSearch } from './template-search.ts';

const shown = ['App-Security-Test_{Client-Name}_Web', 'CERT_IN', 'Cert-In', 'Web Application', 'Word Report', 'Draft / Inactive'];

test('finds a template by any part of its name, type, format or status, in any order and case', () => {
  for (const term of ['', '  ', 'security', 'CLIENT name', 'cert in', 'cert-in web', 'word draft', 'web cert']) {
    assert.ok(matchesSearch(term, shown), term);
  }
});

test('every word has to be found', () => {
  for (const term of ['mobile', 'cert mobile', 'excel', 'pci']) assert.ok(!matchesSearch(term, shown), term);
});

test('letters outside English are searched as typed', () => {
  assert.ok(matchesSearch('जाँच', ['वेब जाँच']));
  assert.ok(!matchesSearch('जाँच', ['Web']));
});
