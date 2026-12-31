// Starts the whole desktop edition from a staged folder (see scripts/stage.mjs): PostgreSQL, migrations, seed, the local
// administrator, the API and the web interface. Used by the Electron shell and by the packaged-install test.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { startPostgres } from './postgres.mjs';

// Fixed, because the web build has the API address compiled in.
export const PORTS = { api: 45100, web: 45101, db: 45102 };

const secret = () => randomBytes(32).toString('hex');
const execute = promisify(execFile);

/**
 * Migrations and the data seed are for a new or changed database, and take seconds. They are skipped only when the
 * database was there before this start, was last used by this version, and was fully prepared for exactly these
 * migrations. A failed or interrupted preparation leaves no such record, so it runs again.
 */
export const needsPreparing = ({ databaseExisted, previous, version, record, wanted }) =>
  !(databaseExisted && previous === version && record === wanted);

/**
 * Asks a service to stop, and ends it if it has not after a while. On Linux and macOS the web server can wait without end
 * for a connection that is still in use, which left a backup, restore or close waiting on it.
 */
export function stopChild(child, grace = 10_000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const force = setTimeout(() => child.kill('SIGKILL'), grace);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    child.kill();
  });
}

const assertFree = (port) => new Promise((resolve, reject) => {
  const server = createServer()
    .once('error', () => reject(new Error(`Port ${port} is already in use. Close the program using it, then start PMIS again.`)))
    .once('listening', () => server.close(resolve))
    .listen(port, '127.0.0.1');
});

/** True once the service started with this token answers: another program on the port cannot know it. */
export const answers = (url, header, token) => fetch(url).then((r) => r.ok && r.headers.get(header) === token, () => false);

// A newer version may migrate the database, which an older version cannot read back. Copy it first; keep the last two.
function backupBeforeUpgrade(dataDir, previous) {
  const backups = path.join(dataDir, 'backups');
  cpSync(path.join(dataDir, 'pgdata'), path.join(backups, `before-upgrade-from-${previous}-${Date.now()}`), { recursive: true });
  const old = readdirSync(backups).filter((n) => n.startsWith('before-upgrade-')).map((n) => path.join(backups, n)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs).slice(2);
  for (const dir of old) rmSync(dir, { recursive: true, force: true });
}

/**
 * @param root       staged application folder (read only)
 * @param dataDir    this user's data: database, files, logs
 * @param protector  { encrypt(string) -> Buffer, decrypt(Buffer) -> string }, for the database password
 * @param version    shown on the About page
 */
export async function startStack({ root, dataDir, protector, version, onStatus = () => {} }) {
  const node = path.join(root, process.platform === 'win32' ? 'node.exe' : 'node');
  const backend = path.join(root, 'backend');
  const web = path.join(root, 'web');
  const logs = path.join(dataDir, 'logs');
  mkdirSync(logs, { recursive: true });
  for (const port of [PORTS.api, PORTS.web]) await assertFree(port);

  const passwordFile = path.join(dataDir, 'database.key');
  if (!existsSync(passwordFile)) {
    if (existsSync(path.join(dataDir, 'pgdata', 'PG_VERSION'))) throw new Error(`The database exists but ${passwordFile} is missing.`);
    writeFileSync(passwordFile, protector.encrypt(secret()), { mode: 0o600 });
  }
  const dbPassword = protector.decrypt(readFileSync(passwordFile));

  // A new password at every start: nothing to remember, and nothing on disk that signs in.
  const adminPassword = `Aa1!${secret()}`.slice(0, 64);
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    // Report dates use the process time zone; the Docker product runs in UTC.
    TZ: 'UTC',
    PORT: String(PORTS.api),
    APP_VERSION: version,
    DATABASE_URL: `postgresql://pmis:${dbPassword}@127.0.0.1:${PORTS.db}/pmis?schema=public`,
    JWT_ACCESS_SECRET: secret(),
    JWT_REFRESH_SECRET: secret(),
    ADMIN_PASSWORD: adminPassword,
    FRONTEND_URL: `http://127.0.0.1:${PORTS.web}`,
    PMIS_FILES_DIR: path.join(dataDir, 'files'),
  };

  const children = [];
  let busyJobs = 0;
  let stopPostgres;
  const stop = async () => {
    await Promise.all(children.map((child) => stopChild(child)));
    try { stopPostgres?.(); } catch { /* already down */ }
  };

  // Not execFileSync: this is the app's main process, and its window must keep drawing while these run.
  const run = async (args) => {
    try {
      await execute(node, args, { cwd: backend, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    } catch (error) {
      throw new Error(`${args.join(' ')} failed:\n${error.stdout}\n${error.stderr}`.slice(0, 4000));
    }
  };
  const serve = async (name, cwd, args, extraEnv, url, after) => {
    const log = createWriteStream(path.join(logs, `${name}.log`));
    // Each service has its own header and token: the web server passes the API's replies on, headers and all.
    const header = `x-pmis-${name}`;
    const token = secret();
    const child = spawn(node, ['--require', path.join(root, 'runtime', 'instance.cjs'), ...args], {
      cwd, env: { ...env, ...extraEnv, PMIS_INSTANCE: `${header}:${token}` }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.stdout.on('data', (chunk) => {
      const reported = [...String(chunk).matchAll(/^PMIS_BUSY (\d+)$/gm)].at(-1);
      if (reported) busyJobs = Number(reported[1]);
    });
    children.push(child);
    // Not asked before what it depends on is ready, so that its log is not filled with refusals.
    await after;
    for (let i = 0; i < 400 && child.exitCode === null && child.signalCode === null; i++) {
      if (await answers(url, header, token)) return;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`${name} did not start. See ${path.join(logs, `${name}.log`)}`);
  };

  try {
    onStatus('Starting the database');
    const versionFile = path.join(dataDir, 'version');
    const previous = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : null;
    const databaseExisted = existsSync(path.join(dataDir, 'pgdata', 'PG_VERSION'));
    stopPostgres = await startPostgres({
      dataDir: path.join(dataDir, 'pgdata'),
      port: PORTS.db,
      password: dbPassword,
      beforeStart: previous && previous !== version ? () => backupBeforeUpgrade(dataDir, previous.replace(/[^0-9A-Za-z.-]/g, '')) : undefined,
    });
    const preparedFile = path.join(dataDir, 'prepared');
    const wanted = [version, ...readdirSync(path.join(backend, 'prisma', 'migrations')).sort()].join('\n');
    const record = existsSync(preparedFile) ? readFileSync(preparedFile, 'utf8') : null;
    if (needsPreparing({ databaseExisted, previous, version, record, wanted })) {
      onStatus('Preparing the database');
      rmSync(preparedFile, { force: true });
      await run(['node_modules/prisma/build/index.js', 'migrate', 'deploy']);
      await run(['node_modules/ts-node/dist/bin.js', '--transpile-only', 'prisma/seed.ts']);
      writeFileSync(preparedFile, wanted);
    }
    onStatus('Signing you in');
    await run([path.join(root, 'runtime', 'prepare-admin.cjs')]);
    writeFileSync(versionFile, version);
    onStatus('Starting PMIS');
    // Both at once: each takes about as long to load as to become ready.
    const api = serve('api', backend, ['--require', path.join(root, 'runtime', 'loopback.cjs'), 'dist/src/main'], {}, `http://127.0.0.1:${PORTS.api}/settings/public-theme`);
    await Promise.all([api, serve('web', web, ['--require', path.join(web, 'forwarded-for.js'), 'server.js'],
      { PORT: String(PORTS.web), HOSTNAME: '127.0.0.1' }, `http://127.0.0.1:${PORTS.web}/api/settings/public-theme`, api)]);
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${PORTS.web}`,
    username: 'admin',
    password: adminPassword,
    stop,
    busyJobs: () => busyJobs,
    /** Reads every table and checks that stored files exist. The services keep running. */
    health: () => JSON.parse(execFileSync(node, [path.join(root, 'runtime', 'health.cjs')], { cwd: backend, env, windowsHide: true }).toString()),
  };
}
