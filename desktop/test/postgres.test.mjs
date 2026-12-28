import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startWithRetries } from '../runtime/postgres.mjs';

const folder = () => path.join(mkdtempSync(path.join(tmpdir(), 'pg-')), 'pgdata');

test('a start that fails for a moment is tried again, and access is granted only before the last try', async () => {
  for (const failures of [0, 1, 2]) {
    const dataDir = folder();
    let calls = 0;
    const granted = [];
    await startWithRetries(() => { if (calls++ < failures) throw new Error('denied'); }, () => {}, dataDir,
      { pause: 1, platform: 'win32', run: (_c, args) => { granted.push(args.includes('/grant')); return 'acl'; } });
    assert.equal(calls, failures + 1);
    assert.equal(granted.filter(Boolean).length, failures === 2 ? 1 : 0);
  }
});

test('a database that never starts is reported, with the log to read', async () => {
  const dataDir = folder();
  await assert.rejects(startWithRetries(() => { throw new Error('denied'); }, () => {}, dataDir, { pause: 1, platform: 'linux' }), /did not start/);
  assert.equal(readFileSync(`${dataDir}.log`, 'utf8').match(/start attempt \d of 3 failed/g).length, 3);
});
