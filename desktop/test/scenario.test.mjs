import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutRunDay } from './scenario.mjs';

test('two runs on either side of midnight compare equal, and project dates are left as they are', () => {
  const run = (day, issued, file) => withoutRunDay({ xml: `Dates: January 05, 2026; issued ${issued}`, file }, new Date(day));
  const before = run('2026-12-30T23:59:00Z', '30-12-2026', 'Issue-Log_v0.1_30-12-2026.csv');
  assert.deepEqual(run('2026-12-31T00:01:00Z', '31-12-2026', 'Issue-Log_v0.1_31-12-2026.csv'), before);
  assert.match(before.xml, /January 05, 2026; issued \{RUN-DAY\}/);
});
