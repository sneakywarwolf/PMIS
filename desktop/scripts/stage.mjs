// After `npm run assemble`: builds the web interface and lays out .build/stage, the folder the installed app runs from.
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { postgresPackage } from '../runtime/postgres.mjs';
import { PORTS } from '../runtime/stack.mjs';
import { fetchDictionaries } from './dictionaries.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const build = path.join(desktop, '.build');
const stage = path.join(build, 'stage');
const backend = path.join(build, 'apps', 'backend');
const frontend = path.join(build, 'apps', 'frontend');
const run = (cwd, cmd, env = {}) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
// verbatimSymlinks: PostgreSQL's library links are relative and must stay so, or the installed app points into the build folder.
const copy = (from, to) => cpSync(from, path.join(stage, to), { recursive: true, verbatimSymlinks: true });

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

run(frontend, 'npm ci --no-audit --no-fund');
run(frontend, 'npm run build', { BACKEND_URL: `http://127.0.0.1:${PORTS.api}`, NEXT_TELEMETRY_DISABLED: '1' });
const standalone = path.join(frontend, '.next', 'standalone');
// Next mirrors the folder layout from the nearest outer lockfile into the output, so the app may sit a few levels down.
const app = [standalone, path.join(standalone, path.relative(desktop, frontend)), path.join(standalone, path.relative(path.dirname(desktop), frontend))]
  .find((dir) => existsSync(path.join(dir, 'server.js')));
if (!app) throw new Error(`No server.js in ${standalone}`);
if (app !== standalone && existsSync(path.join(standalone, 'node_modules'))) copy(path.join(standalone, 'node_modules'), 'web/node_modules');
copy(app, 'web');
copy(path.join(frontend, '.next', 'static'), 'web/.next/static');
copy(path.join(frontend, 'public'), 'web/public');
copy(path.join(frontend, 'forwarded-for.js'), 'web/forwarded-for.js');

// Production dependencies only, as the backend Docker image does. Pruning restores the real libraries, so swap again.
run(backend, 'npm prune --omit=dev --no-audit --no-fund');
run(backend, 'npx prisma generate');
run(desktop, 'node scripts/swap-shims.mjs');
for (const item of ['dist', 'node_modules', 'prisma', 'package.json', 'tsconfig.json']) copy(path.join(backend, item), `backend/${item}`);

// The About page's change log when GitHub cannot be reached.
copy(path.join(build, 'CHANGELOG.md'), 'backend/CHANGELOG.md');
copy(path.join(desktop, 'runtime'), 'runtime');
await fetchDictionaries(path.join(stage, 'dictionaries'));
const pg = postgresPackage();
const pgDir = path.dirname(path.dirname(createRequire(import.meta.url).resolve(pg)));
copy(pgDir, `node_modules/${pg}`);
// The same Node version that built and tested the app (22, as in the Docker images), not the one inside Electron.
copy(process.execPath, process.platform === 'win32' ? 'node.exe' : 'node');

// PostgreSQL needs the Visual C++ runtime, which a fresh Windows may not have. It is shipped beside the binaries.
if (process.platform === 'win32') {
  for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    copy(path.join(process.env.SystemRoot, 'System32', dll), `node_modules/${pg}/native/bin/${dll}`);
  }
}
// Source maps and type declarations are never read by the running app, and they are a third of its files: slower to
// install and to scan. TypeScript's own library files stay, because the seed still runs through it.
let removed = 0;
const prune = (folder) => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) { if (!full.endsWith(path.join('typescript', 'lib'))) prune(full); }
    else if (entry.isFile() && /\.(map|d\.[cm]?ts)$/.test(entry.name)) { rmSync(full); removed++; }
  }
};
prune(stage);
console.log(`Staged desktop/.build/stage (${removed} files the app never reads were left out)`);
