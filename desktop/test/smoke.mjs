// End to end on the assembled build: bundled PostgreSQL, migrations, seed, API, then one Word report. No Redis, no S3.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { connect } from 'node:net';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runScenario } from './scenario.mjs';
import { startPostgres } from '../runtime/postgres.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backend = path.join(desktop, '.build', 'apps', 'backend');
const work = mkdtempSync(path.join(tmpdir(), 'pmis-smoke-'));
const PG_PORT = 55432;
const API_PORT = 45100;
const API = `http://127.0.0.1:${API_PORT}`;
const secret = () => randomBytes(32).toString('hex');
const dbPassword = secret();
const adminPassword = `Aa1!${secret()}`.slice(0, 32);
const env = {
  ...process.env,
  NODE_ENV: 'production',
  PORT: String(API_PORT),
  DATABASE_URL: `postgresql://pmis:${dbPassword}@127.0.0.1:${PG_PORT}/pmis?schema=public`,
  JWT_ACCESS_SECRET: secret(),
  JWT_REFRESH_SECRET: secret(),
  ADMIN_PASSWORD: adminPassword,
  PMIS_FILES_DIR: path.join(work, 'files'),
  // Report dates use the process time zone; the Docker product runs in UTC.
  TZ: 'UTC',
};
const node = (...args) => execFileSync(process.execPath, args, { cwd: backend, env, stdio: 'inherit' });
const step = (msg) => console.log(`\n=== ${msg}`);

const refused = (host) => new Promise((resolve) => {
  const socket = connect({ host, port: API_PORT, timeout: 2000 });
  socket.on('connect', () => { socket.destroy(); resolve(false); });
  socket.on('error', () => resolve(true));
  socket.on('timeout', () => { socket.destroy(); resolve(true); });
});

let stopPostgres;
let server;
try {
  step('Start bundled PostgreSQL');
  stopPostgres = await startPostgres({ dataDir: path.join(work, 'pgdata'), port: PG_PORT, password: dbPassword });

  step('Migrate and seed');
  node('node_modules/prisma/build/index.js', 'migrate', 'deploy');
  node('node_modules/ts-node/dist/bin.js', '--transpile-only', 'prisma/seed.ts');

  step('Start API');
  server = spawn(process.execPath, ['--require', path.join(desktop, 'runtime', 'loopback.cjs'), 'dist/src/main'], { cwd: backend, env, stdio: 'inherit' });
  let up = false;
  for (let i = 0; i < 60 && !up && server.exitCode === null; i++) {
    up = await fetch(`${API}/settings/public-theme`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 1000));
  }
  assert.ok(up, 'API did not become healthy');
  for (const nic of Object.values(networkInterfaces()).flat()) {
    if (nic && !nic.internal && nic.family === 'IPv4') assert.ok(await refused(nic.address), `API answers on ${nic.address}`);
  }

  step('Run the report scenario');
  const artifacts = await runScenario(API, adminPassword);
  assert.ok(readdirSync(path.join(work, 'files', 'reports')).length === 2, 'reports not on local disk');
  if (process.env.PMIS_ARTIFACTS) writeFileSync(process.env.PMIS_ARTIFACTS, JSON.stringify(artifacts, null, 2));

  console.log('\nSMOKE TEST PASSED');
} catch (error) {
  console.error(error);
  try { console.error(readFileSync(path.join(work, 'pgdata.log'), 'utf8').slice(-4000)); } catch {}
  process.exitCode = 1;
} finally {
  server?.kill();
  if (server) await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
  stopPostgres?.();
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
