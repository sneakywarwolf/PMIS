// Runs the bundled PostgreSQL: password authentication, loopback only, no Unix socket.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';

export function postgresPackage(platform = process.platform, arch = process.arch) {
  const name = { 'win32/x64': 'windows-x64', 'linux/x64': 'linux-x64', 'linux/arm64': 'linux-arm64', 'darwin/x64': 'darwin-x64', 'darwin/arm64': 'darwin-arm64' }[`${platform}/${arch}`];
  if (!name) throw new Error(`No bundled PostgreSQL for ${platform}/${arch}`);
  return `@embedded-postgres/${name}`;
}

export async function binaries() {
  const pkg = postgresPackage();
  return import(pkg);
}

/** @param beforeStart  runs on an existing database while the server is stopped (the upgrade backup) */
export async function startPostgres({ dataDir, port, password, beforeStart }) {
  const bin = await binaries();
  // stdio is ignored because on Windows the server inherits the pipe and the call would never return; the log file has it all.
  const pgCtl = (...args) => execFileSync(bin.pg_ctl, ['-D', dataDir, ...args], { stdio: 'ignore', windowsHide: true });
  const stop = () => pgCtl('-m', 'fast', '-w', 'stop');

  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    const pwFile = `${dataDir}.pw`;
    writeFileSync(pwFile, password, { mode: 0o600 });
    try {
      execFileSync(bin.initdb, ['-D', dataDir, '-U', 'pmis', `--pwfile=${pwFile}`, '--auth=scram-sha-256', '-E', 'UTF8', '--locale=C'], { stdio: 'ignore', windowsHide: true });
    } finally {
      rmSync(pwFile, { force: true });
    }
  } else {
    // A server left running by an earlier crash would make the start below fail.
    try { stop(); } catch { /* it was not running */ }
    beforeStart?.();
  }
  const socket = process.platform === 'win32' ? '' : " -c unix_socket_directories=''";
  pgCtl('-l', `${dataDir}.log`, '-o', `-p ${port} -c listen_addresses=127.0.0.1${socket}`, '-w', 'start');
  return stop;
}
