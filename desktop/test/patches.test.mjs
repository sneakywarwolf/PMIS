import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PATCHES, applyPatches } from '../patches.mjs';

const upstream = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

test('every patch still matches PMIS, and changes it', () => {
  const files = {};
  applyPatches(PATCHES, (f) => files[f] ?? upstream(f), (f, text) => { files[f] = text; });
  const settings = files['apps/frontend/src/app/dashboard/settings/page.tsx'];
  for (const id of ['notifications', 'rbac', 'system', 'easterEgg']) assert.ok(!settings.includes(`{ id: '${id}'`), id);
  assert.ok(!settings.includes('Retention &amp; Deletion') && settings.includes('ScreenColorButton label={sev}'));
  for (const id of ['general', 'formatting', 'issueLog', 'workflow']) assert.ok(settings.includes(`{ id: '${id}'`), id);
  const layout = files['apps/frontend/src/app/dashboard/layout.tsx'];
  // Only the forced password change screen, which the desktop never shows, still signs out.
  assert.equal(layout.split("await logout()").length - 1, 1);
  assert.ok(layout.includes('useIdleTimer(false)'));
  assert.ok(layout.includes('<UnsavedGuard />') && layout.includes('<DesktopSaved />'));
  assert.ok(files['apps/frontend/src/app/dashboard/projects/page.tsx'].includes('<DesktopSetup />'));
  // Ctrl+K asks before leaving unsaved work: that is now PMIS's own, so there is nothing to patch.
  assert.ok(upstream('apps/frontend/src/components/command-palette.tsx').includes('pmisLeave'));
  assert.doesNotMatch(files['apps/backend/src/app.module.ts'], /^ {4}RetentionModule,/m);
});

test('a patch that no longer matches stops the build', () => {
  assert.throws(() => applyPatches([{ file: 'x', find: 'gone', replace: '' }], () => 'nothing', () => {}), /found it 0 times/);
});
