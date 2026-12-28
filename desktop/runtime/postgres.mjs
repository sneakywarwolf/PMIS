// Runs the bundled PostgreSQL: password authentication, loopback only, no Unix socket.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';

export async function binaries() {
  const pkg = { win32: 'windows-x64', linux: 'linux-x64' }[process.platform];
  if (!pkg || process.arch !== 'x64') throw new Error(`No bundled PostgreSQL for ${process.platform}/${process.arch}`);
  return import(`@embedded-postgres/${pkg}`);
}

export async function startPostgres({ dataDir, port, password }) {
  const bin = await binaries();
  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    const pwFile = `${dataDir}.pw`;
    writeFileSync(pwFile, password, { mode: 0o600 });
    try {
      execFileSync(bin.initdb, ['-D', dataDir, '-U', 'pmis', `--pwfile=${pwFile}`, '--auth=scram-sha-256', '-E', 'UTF8', '--locale=C'], { stdio: 'inherit' });
    } finally {
      rmSync(pwFile, { force: true });
    }
  }
  const socket = process.platform === 'win32' ? '' : " -c unix_socket_directories=''";
  // stdio is ignored because on Windows the server inherits the pipe and the call would never return; the log file has it all.
  execFileSync(bin.pg_ctl, ['-D', dataDir, '-l', `${dataDir}.log`, '-o', `-p ${port} -c listen_addresses=127.0.0.1${socket}`, '-w', 'start'], { stdio: 'ignore' });
  return () => execFileSync(bin.pg_ctl, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
}
