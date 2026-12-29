'use strict';
// Run as root (through pkexec) by the .deb edition. The package the app downloaded lies in a folder the user, and anything
// running as the user, can write to. So it is copied where only root can, checked there again against the key installed
// with this package, and only that copy is installed.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const updates = require('./update.cjs');

const [manifest, installer] = process.argv.slice(2);
const target = `linux-${process.arch}-deb`;
const folder = fs.mkdtempSync('/var/tmp/pmis-update-'); // 0700, root's
try {
  const name = updates.TARGETS[target].manifest;
  if (path.basename(manifest ?? '') !== name || !updates.TARGETS[target].file.test(path.basename(installer ?? ''))) {
    throw new Error('Not a PMIS update for this computer.');
  }
  for (const [from, to] of [[manifest, name], [`${manifest}.sig`, `${name}.sig`], [installer, path.basename(installer)]]) {
    // A link or a pipe put there in place of a file is refused.
    if (!fs.lstatSync(from).isFile()) throw new Error(`${from} is not a file.`);
    fs.copyFileSync(from, path.join(folder, to));
  }
  const checked = updates.readLocalUpdate(path.join(folder, name), {
    current: fs.readFileSync(path.join(__dirname, 'version'), 'utf8').trim(),
    publicKey: fs.readFileSync(path.join(__dirname, 'update-key.pub'), 'utf8'),
    target,
  });
  execFileSync('/usr/bin/apt-get', ['install', '--yes', '--no-install-recommends', checked.installer], {
    stdio: 'inherit', env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', DEBIAN_FRONTEND: 'noninteractive' },
  });
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
