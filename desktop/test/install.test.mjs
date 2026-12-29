import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { updateTarget, restartNotice, startFailure } = createRequire(import.meta.url)('../shell/install.cjs');

test('the kind of installation decides what it is updated with', () => {
  const linux = (extra) => updateTarget({ packaged: true, platform: 'linux', arch: 'x64', env: {}, execPath: '/opt/PMIS/pmis', ...extra });
  assert.equal(updateTarget({ packaged: true, platform: 'win32' }), 'win-x64');
  assert.equal(linux({}), 'linux-x64-deb');
  assert.equal(linux({ arch: 'arm64' }), 'linux-arm64-deb');
  assert.equal(linux({ env: { APPIMAGE: '/h/PMIS.AppImage', APPDIR: '/tmp/.mount_x' }, execPath: '/tmp/.mount_x/pmis' }), 'linux-x64-appimage');
  // Started from another program's AppImage, or from an unpacked folder: not ours to replace.
  assert.equal(linux({ env: { APPIMAGE: '/h/Other.AppImage', APPDIR: '/tmp/.mount_o' }, execPath: '/home/u/pmis/pmis' }), null);
  assert.equal(linux({ execPath: '/home/u/linux-unpacked/pmis' }), null);
  assert.equal(linux({ packaged: false }), null);
  assert.equal(updateTarget({ packaged: true, platform: 'darwin' }), null);
});

test('before closing to install, the user is told PMIS comes back by itself', () => {
  for (const target of ['win-x64', 'linux-x64-deb', 'linux-arm64-appimage']) {
    const notice = restartNotice(target, '9.9.9');
    assert.match(notice.message, /9\.9\.9/);
    assert.match(notice.detail, /starts again by itself/);
  }
});

test('a start during an install says so instead of naming a missing file', () => {
  const error = new Error("Cannot find module 'stack.mjs'");
  assert.equal(startFailure(error, { platform: 'win32', programComplete: false }).title, 'PMIS is still being installed');
  assert.deepEqual(startFailure(error, { platform: 'win32', programComplete: true }), { title: 'PMIS could not start', detail: error.message });
  assert.equal(startFailure(error, { platform: 'linux', programComplete: false }).title, 'PMIS could not start');
});
