// Runs against the compiled overlay, so assemble first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { safeSegment, objectPath } = require('../.build/apps/backend/dist/src/reports/storage-name.js');

test('keys cannot leave the storage folder or use names Windows rejects', () => {
  const root = path.resolve('store');
  for (const key of ['../../etc/passwd', '..\\..\\x', 'a/./b', 'con', 'NUL.docx', 'x<>:"|?*.docx', 'trailing. ']) {
    const out = objectPath(root, key);
    assert.ok(out.startsWith(root + path.sep), key);
    for (const part of path.relative(root, out).split(path.sep)) {
      assert.doesNotMatch(part, /[<>:"|?*\\]|[. ]$|^(con|nul)(\.|$)/i, key);
    }
  }
  assert.notEqual(safeSegment('a?'), safeSegment('a%3f'));
  assert.ok(safeSegment('y'.repeat(400)).length <= 120);
});

test('the storage quota refuses a file that does not fit and stores nothing', async () => {
  const { mkdtempSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { StorageService } = require('../.build/apps/backend/dist/src/reports/storage.service.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'pmis-store-'));
  try {
    const prisma = { appSettings: { findUnique: async () => ({ data: { system: { totalStorageQuotaMb: 1 } } }) } };
    const storage = new StorageService({ get: () => dir }, prisma);
    await storage.uploadFile('a/small.bin', Buffer.alloc(1024), 'application/octet-stream');
    await assert.rejects(storage.uploadFile('a/big.bin', Buffer.alloc(2 * 1024 * 1024), 'application/octet-stream'), (e) => e.getStatus() === 507);
    assert.equal(await storage.getUsedBytes(), 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
