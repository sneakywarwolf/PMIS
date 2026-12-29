// Runs the bundled PostgreSQL: password authentication, loopback only, no Unix socket.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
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

const portTaken = (port) => new Promise((resolve) => {
  const server = createServer().once('error', () => resolve(true)).once('listening', () => server.close(() => resolve(false))).listen(port, '127.0.0.1');
});

/** @param beforeStart  runs on an existing database while the server is stopped (the upgrade backup) */
export async function startPostgres({ dataDir, port, password, beforeStart }) {
  const bin = await binaries();
  // stdio is ignored because on Windows the server inherits the pipe and the call would never return; the log file has it all.
  // With a time limit: on Windows a server that dies while starting can leave pg_ctl waiting with no end.
  const pgCtl = (...args) => execFileSync(bin.pg_ctl, ['-D', dataDir, ...args], { stdio: 'ignore', windowsHide: true, timeout: 90_000 });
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
  // Looked at only now, so that a server of our own left over from a crash has been stopped first.
  if (await portTaken(port)) throw new Error(`Port ${port} is already in use. Close the program using it, then start PMIS again.`);
  const socket = process.platform === 'win32' ? '' : " -c unix_socket_directories=''";
  await startWithRetries(() => pgCtl('-l', `${dataDir}.log`, '-o', `-p ${port} -c listen_addresses=127.0.0.1${socket}`, '-w', 'start'), stop, dataDir);
  return stop;
}

/**
 * Starting can fail for a moment on Windows: seen right after a restore, as "global/pg_control: Permission denied". So it
 * is tried again after a pause, and the last time after giving this user full access to the database folder. What was found
 * goes into the database log.
 */
export async function startWithRetries(start, stop, dataDir, { pause = 3000, platform = process.platform, run = execFileSync } = {}) {
  const note = (text) => { try { appendFileSync(`${dataDir}.log`, `PMIS: ${text}\n`); } catch { /* the log is only for support */ } };
  const icacls = (...args) => String(run('icacls', args, { windowsHide: true, stdio: 'pipe' }) ?? '').trim();
  for (let attempt = 1; ; attempt++) {
    try {
      start();
      if (attempt > 1) note(`the database started on attempt ${attempt}`);
      return;
    } catch (error) {
      note(`start attempt ${attempt} of 3 failed: ${error.code ?? error.status ?? error.message}`);
      if (attempt === 3) throw new Error(`The database did not start. See ${dataDir}.log`);
      try { stop(); } catch { /* nothing left running */ }
      if (platform === 'win32') {
        try {
          note(`permissions of pg_control:\n${icacls(path.join(dataDir, 'global', 'pg_control'))}`);
          if (attempt === 2) {
            icacls(dataDir, '/grant', `${process.env.USERNAME}:(OI)(CI)F`, '/T', '/C', '/Q');
            note('gave this user full access to the database folder');
          }
        } catch (problem) {
          note(`could not read or change the permissions: ${problem.message}`);
        }
      }
      await new Promise((r) => setTimeout(r, pause * attempt));
    }
  }
}
