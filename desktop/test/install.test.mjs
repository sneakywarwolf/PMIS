import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { updateTarget } = createRequire(import.meta.url)('../shell/install.cjs');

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
