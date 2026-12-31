// Stopping a service must end it, also when it does not end by itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { needsPreparing, stopChild } from '../runtime/stack.mjs';

const service = async (script) => {
  const child = spawn(process.execPath, ['-e', `${script}; setInterval(() => {}, 1000); console.log('up')`], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout.once('data', r));
  return child;
};

test('a service that stops when asked is not forced', async () => {
  const child = await service('');
  await stopChild(child, 30_000);
  assert.notEqual(child.signalCode, 'SIGKILL');
});

// Windows ends a process at once whatever it is asked, so there is nothing to ignore there.
test('a service that ignores the request is ended after the grace time', { skip: process.platform === 'win32', timeout: 20_000 }, async () => {
  const child = await service("process.on('SIGTERM', () => {})");
  await stopChild(child, 500);
  assert.equal(child.signalCode, 'SIGKILL');
});

test('the database is prepared unless this version already prepared this very database', () => {
  const done = { databaseExisted: true, previous: '2.0.0', version: '2.0.0', record: '2.0.0\nm1', wanted: '2.0.0\nm1' };
  assert.equal(needsPreparing(done), false);
  for (const change of [{ databaseExisted: false }, { previous: null }, { previous: '1.9.0' }, { record: null }, { record: '2.0.0' }]) {
    assert.equal(needsPreparing({ ...done, ...change }), true, JSON.stringify(change));
  }
});
