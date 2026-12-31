import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectLabel, projectSearchText } from './project-label.ts';

test('a project is named by application and client, and the client only once', () => {
  assert.equal(projectLabel({ name: 'Payments Portal', clientName: 'Acme Bank' }), 'Payments Portal · Acme Bank');
  assert.equal(projectLabel({ name: 'Orbit Telecom - Network - Q1', clientName: 'Orbit Telecom' }), 'Orbit Telecom - Network - Q1');
});

test('search finds the application name even when there is a scope', () => {
  const text = projectSearchText({ name: 'Payments Portal', clientName: 'Acme Bank', scope: 'https://a.test' });
  for (const word of ['payments', 'acme', 'a.test']) assert.ok(text.includes(word));
});
