import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choose, decided, planApproval, startingChoices } from './template-approval.ts';

const file = (path: string, subTypes: string[], category = 'PCI') => ({ path, category, subTypes, reportFormat: 'WORD' });
const active = [{ name: 'Old PCI', category: 'PCI', reportFormat: 'WORD', subType: 'WEB', extraSubTypes: ['API'] }];

test('a new template is approved by default; one that replaces another waits for an answer', () => {
  const rows = planApproval([file('a.docx', ['MOBILE']), file('b.docx', ['WEB'])], active);
  assert.deepEqual(rows[0].replaces, []);
  assert.deepEqual(rows[1].replaces, [{ name: 'Old PCI', loses: ['WEB'], keeps: ['API'] }]);
  assert.deepEqual(startingChoices(rows), { 'a.docx': 'approve', 'b.docx': '' });
  assert.equal(decided(rows, startingChoices(rows)), false);
});

test('another compliance type or format is left alone', () => {
  assert.deepEqual(planApproval([file('a.docx', ['WEB'], 'VAPT')], active)[0].replaces, []);
  assert.deepEqual(planApproval([{ ...file('a.xlsx', ['WEB']), reportFormat: 'EXCEL' }], active)[0].replaces, []);
});

test('of two files for the same type only one can be approved', () => {
  const rows = planApproval([file('a.docx', ['MOBILE']), file('b.docx', ['MOBILE'])], []);
  assert.deepEqual(startingChoices(rows), { 'a.docx': '', 'b.docx': '' });
  const picked = choose(rows, startingChoices(rows), 'b.docx', 'approve');
  assert.deepEqual(picked, { 'a.docx': 'draft', 'b.docx': 'approve' });
  assert.ok(decided(rows, picked));
  assert.equal(decided(rows, { 'a.docx': 'approve', 'b.docx': 'approve' }), false);
});

test('there is nothing to import when everything is skipped', () => {
  const rows = planApproval([file('a.docx', ['MOBILE'])], []);
  assert.equal(decided(rows, { 'a.docx': 'skip' }), false);
});

test('ASV Executive and Technical templates do not replace or clash with each other', () => {
  const asv = (path: string) => ({ path, reportFormat: 'WORD', category: 'ASV', subTypes: ['NETWORK'] });
  const active = [{ name: 'Old technical', category: 'ASV', reportFormat: 'WORD', subType: 'NETWORK', variant: 'TECHNICAL' }];
  const [executive, technical] = planApproval([asv('ASV Executive-Report.docx'), asv('ASV Technical-Report.docx')], active);
  assert.deepEqual([executive.replaces.length, executive.rivals.length], [0, 0]);
  assert.deepEqual([technical.replaces.length, technical.rivals.length], [1, 0]);
});
