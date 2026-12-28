// Runs against the compiled overlay, so assemble first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { safeSegment, objectPath } = require('../.build/backend/dist/src/reports/storage-name.js');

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
