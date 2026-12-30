'use strict';
// Putting a verified update in place, by how PMIS was installed.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const DEB_HELPER = '/opt/PMIS/resources/update-helper.cjs';
const DEB_NODE = '/opt/PMIS/resources/pmis/node';

/** null when this copy cannot be updated in place (run from source, or a system without a package for it). */
function updateTarget({ packaged, platform = process.platform, arch = process.arch, env = process.env, execPath = process.execPath }) {
  if (platform === 'win32') return 'win-x64';
  if (platform !== 'linux' || !packaged || !['x64', 'arm64'].includes(arch)) return null;
  // APPIMAGE is inherited by programs an AppImage starts, so it only counts when PMIS runs from inside that mount.
  if (env.APPIMAGE && env.APPDIR && execPath.startsWith(`${env.APPDIR}/`)) return `linux-${arch}-appimage`;
  return execPath.startsWith('/opt/PMIS/') ? `linux-${arch}-deb` : null;
}

function repairHelp(target) {
  const keep = 'Damaged or missing program files are replaced. Your data is not touched.';
  if (target?.endsWith('-deb')) return `Close PMIS, then run: sudo apt install --reinstall ./PMIS-<version>-linux-<arch>.deb. ${keep}`;
  if (target?.endsWith('-appimage')) return `Close PMIS, download the AppImage again and replace this one. ${keep}`;
  return `Close PMIS and run its installer again. ${keep}`;
}

/** What to say before PMIS closes to install: the installer runs without a window, so silence looks like a crash. */
function restartNotice(target, version) {
  const wait = target === 'win-x64' ? 'This usually takes a few minutes, and nothing is shown on screen meanwhile.'
    : target?.endsWith('-deb') ? 'You are asked for your password first.' : 'This takes a moment.';
  return {
    message: `PMIS will close to install version ${version}`,
    detail: `${wait}\n\nPMIS starts again by itself once the upgrade is finished. Do not open it yourself or shut down the computer until then.`,
  };
}

/** The error box for a start that failed. Opened during an install, program files are still missing. */
function startFailure(error, { platform = process.platform, programComplete }) {
  if (platform === 'win32' && !programComplete) {
    return {
      title: 'PMIS is still being installed',
      detail: 'Wait for the installation to finish: after an update, PMIS starts again by itself.\n\nIf nothing has happened after 10 minutes, run the PMIS installer again. Your data is not touched.',
    };
  }
  return { title: 'PMIS could not start', detail: String(error?.message || error) };
}

const finished = (child) => new Promise((resolve, reject) => {
  child.once('error', reject);
  child.once('exit', (code) => resolve(code));
});
const startAgain = (program, args) => spawn(program, args.filter((a) => a !== '--apply-update'), { detached: true, stdio: 'ignore' }).unref();

/** @param restart  false when PMIS is being closed anyway: the update goes in and PMIS stays closed. */
async function apply({ target, installer, manifest, args, elevate, beforeRestart, env = process.env, restart = true }) {
  if (target === 'win-x64') {
    spawn(installer, ['--updated', '/S', ...(restart ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  if (target.endsWith('-appimage')) {
    // Written beside the old one and renamed over it, so there is never a half-written program. The name, and with it the
    // user's shortcuts, stays.
    const next = `${env.APPIMAGE}.update`;
    fs.copyFileSync(installer, next);
    fs.chmodSync(next, 0o755);
    fs.renameSync(next, env.APPIMAGE);
    if (!restart) return;
    beforeRestart();
    startAgain(env.APPIMAGE, args);
    return;
  }
  const code = await finished(spawn(elevate, [DEB_NODE, DEB_HELPER, manifest, installer], { stdio: 'inherit' })).catch((error) => {
    throw new Error(`Could not ask for permission to install (${error.message}). Install it by hand: sudo apt install "${installer}"`);
  });
  if (code !== 0) throw new Error(`The update was not installed. You can install it by hand: sudo apt install "${path.resolve(installer)}"`);
  if (!restart) return;
  beforeRestart();
  startAgain(process.execPath, args);
}

module.exports = { updateTarget, repairHelp, restartNotice, startFailure, apply };
