// Copies ../apps/backend into .build/, lays overlay/ on top, builds, then swaps in the shim packages. ../apps is only read.
//   node scripts/assemble.mjs                 build
//   node scripts/assemble.mjs --test          build and run PMIS's own tests against the overlaid copy
//   node scripts/assemble.mjs --update-lock   record the current upstream hashes after reviewing an upstream change
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const upstream = path.resolve(desktop, '..', 'apps');
const overlay = path.join(desktop, 'overlay');
const build = path.join(desktop, '.build');
const lockFile = path.join(desktop, 'overlay.lock.json');

const files = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]);
// Line endings are normalised so a Windows checkout hashes like a Linux one.
const hash = (file) => createHash('sha256').update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex');

const current = Object.fromEntries(files(overlay).filter((f) => existsSync(path.join(upstream, f))).sort()
  .map((f) => [f, hash(path.join(upstream, f))]));
if (process.argv.includes('--update-lock')) {
  writeFileSync(lockFile, JSON.stringify(current, null, 2) + '\n');
  console.log(`Locked ${Object.keys(current).length} replaced file(s)`);
  process.exit(0);
}
const locked = JSON.parse(readFileSync(lockFile, 'utf8'));
const drift = [...new Set([...Object.keys(locked), ...Object.keys(current)])].filter((f) => locked[f] !== current[f]);
if (drift.length) {
  console.error(`Upstream files replaced by the desktop edition have changed:\n  ${drift.join('\n  ')}\n` +
    'Carry the change into desktop/overlay, then run: npm run assemble -- --update-lock');
  process.exit(1);
}

// .build mirrors the repository (tracked files only, so no .env or node_modules), because some upstream tests read files
// outside apps/backend.
const repo = path.resolve(desktop, '..');
rmSync(build, { recursive: true, force: true });
for (const file of execSync('git ls-files -z', { cwd: repo, encoding: 'utf8' }).split('\0')) {
  if (!file || file.startsWith('desktop/')) continue;
  mkdirSync(path.join(build, path.dirname(file)), { recursive: true });
  cpSync(path.join(repo, file), path.join(build, file));
}
const backend = path.join(build, 'apps', 'backend');
cpSync(path.join(overlay, 'backend'), backend, { recursive: true });

const run = (cmd) => execSync(cmd, { cwd: backend, stdio: 'inherit' });
run('npm ci --no-audit --no-fund');
run('npx prisma generate');
run('npm run build');
// PMIS's own tests, on the copy with the overlay, before the shims replace the real libraries. Left out: the S3 quota test,
// which tests the file this edition replaces (test/storage-name.test.mjs covers the replacement's quota).
if (process.argv.includes('--test')) {
  run('npx jest --testPathIgnorePatterns storage.quota');
}

// Swapped after the compile, so the sources are still type-checked against the real libraries.
for (const [pkg, shim] of [['ioredis', 'ioredis'], ['bullmq', 'bullmq'], ['@nestjs/bullmq', 'nestjs-bullmq']]) {
  const target = path.join(backend, 'node_modules', pkg);
  rmSync(target, { recursive: true, force: true });
  cpSync(path.join(desktop, 'shims', shim), target, { recursive: true });
}
console.log('Assembled desktop/.build/apps/backend');
