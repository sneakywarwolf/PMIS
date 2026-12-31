import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectTypes, reportBlockedReason, sortProjects } from './project-list.ts';

const projects = [
  { name: 'Portal 10', clientName: 'beta', status: 'COMPLETED', startDate: '2027-01-05' },
  { name: 'Portal 2', clientName: 'Acme', status: 'NOT_STARTED', startDate: '2027-03-01' },
  { name: 'Gateway', clientName: 'Acme', status: 'IN_PROGRESS', startDate: '2026-11-20' },
];
const names = (sort: Parameters<typeof sortProjects>[1]) => sortProjects(projects, sort).map((p) => p.name);

test('projects are ordered as asked, without changing the list they came from', () => {
  assert.deepEqual(names('newest'), ['Portal 10', 'Portal 2', 'Gateway']);
  assert.deepEqual(names('start'), ['Portal 2', 'Portal 10', 'Gateway']);
  assert.deepEqual(names('client'), ['Gateway', 'Portal 2', 'Portal 10']);
  assert.deepEqual(names('name'), ['Gateway', 'Portal 2', 'Portal 10']); // 2 before 10
  assert.deepEqual(names('status'), ['Portal 2', 'Gateway', 'Portal 10']);
  assert.equal(projects[0].name, 'Portal 10');
});

test('a card shows its compliance and testing types', () => {
  assert.deepEqual(projectTypes({ complianceType: 'CERT_IN', subType: 'THICK_CLIENT' }), ['Cert-In', 'Thick Client']);
  assert.deepEqual(projectTypes({ category: 'VAPT', subType: 'WEB' }), ['VAPT', 'Web']);
  assert.deepEqual(projectTypes({}), []);
});

test('a report needs a finding or a Compliant status', () => {
  assert.match(reportBlockedReason({ _count: { findings: 0 } })!, /Add a finding/);
  assert.equal(reportBlockedReason({ _count: { findings: 1 } }), null);
  assert.equal(reportBlockedReason({ _count: { findings: 0 }, complianceStatus: 'Compliant' }), null);
});

test('a report is off while findings lack steps or PoC', () => {
  assert.equal(reportBlockedReason({ _count: { findings: 3 }, findingsNotReady: 2 }), '2 findings need steps or PoC before a report.');
  assert.equal(reportBlockedReason({ _count: { findings: 1 }, findingsNotReady: 1 }), '1 finding needs steps or PoC before a report.');
  assert.equal(reportBlockedReason({ _count: { findings: 1 }, findingsNotReady: 0 }), null);
});
