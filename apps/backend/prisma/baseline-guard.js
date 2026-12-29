#!/usr/bin/env node
/**
 * Runs BEFORE `prisma migrate deploy` (see the db:migrate script and the Docker CMD).
 *
 * The 61 incremental migrations that preceded 1.1.3 were replaced by one baseline. A database created before that has some or
 * all of them recorded in `_prisma_migrations` but not the baseline, and the baseline would fail on it ("table already
 * exists"). This script tells those databases apart from new ones. The old migrations are kept, unchanged, in `legacy/`:
 * a database that stopped part of the way is first brought to the end of that history, and the baseline is recorded as
 * applied, without running it, only when the schema is then exactly the baseline's (`legacy/schema.prisma`).
 *
 *   empty database                          -> nothing to do (migrate deploy builds it from the baseline)
 *   already has the baseline                -> nothing to do
 *   part of the legacy history              -> apply the rest of it, then continue as below
 *   full legacy history + schema identical  -> stamp the baseline as applied
 *   anything else                           -> refuse, say why, change nothing
 *
 * It never drops anything itself and never stamps on a guess. Back up the database before any upgrade.
 * `node prisma/baseline-guard.js --check` reports the decision without acting.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const BASELINE = '20261107000000_baseline';
/** The last migration of the legacy history. A database that has it has all the ones before it. */
const LEGACY_LAST = '20261106000000_cyberdigest_system_evidence';

const LEGACY_DIR = path.join(__dirname, 'legacy');
const LEGACY_SCHEMA = path.join(LEGACY_DIR, 'schema.prisma');
const legacyNames = () => {
  const dir = path.join(LEGACY_DIR, 'migrations');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^\d{14}_/.test(n)) : [];
};

const log = (msg) => console.log(`[db-baseline] ${new Date().toISOString()} ${msg}`);

/**
 * Pure decision. state = {
 *   hasHistoryTable: boolean, appTableCount: number,
 *   applied: [{ name, finished, rolledBack }], schemaMatches: boolean | null  (null = not checked)
 * }
 * returns { action: 'none' | 'stamp' | 'refuse', reason, needsSchemaCheck?: boolean }
 */
function decide(state) {
  const { hasHistoryTable, appTableCount, applied } = state;
  if (!hasHistoryTable) {
    return appTableCount === 0
      ? { action: 'none', reason: 'empty database: migrate deploy will build it from the baseline' }
      : { action: 'refuse', reason: `the database has ${appTableCount} tables but no migration history. It was not created by PMIS migrations, so it cannot be baselined automatically. Restore it from a backup or recreate it.` };
  }
  const live = applied.filter((m) => !m.rolledBack);
  const failed = live.filter((m) => !m.finished);
  if (failed.length) {
    return { action: 'refuse', reason: `migration "${failed[0].name}" is recorded as failed. Resolve it first (prisma migrate resolve --rolled-back "${failed[0].name}" after restoring the database from backup), then start again.` };
  }
  const names = new Set(live.map((m) => m.name));
  if (names.has(BASELINE)) return { action: 'none', reason: 'baseline already recorded' };
  if (live.length === 0) {
    return appTableCount === 0
      ? { action: 'none', reason: 'empty database: migrate deploy will build it from the baseline' }
      : { action: 'refuse', reason: 'the migration history is empty but the database has tables. Restore it from a backup or recreate it.' };
  }
  if (!names.has(LEGACY_LAST)) {
    // Only a history made of nothing but PMIS's own old migrations can be completed.
    const known = new Set(state.legacyNames ?? []);
    if (known.has(LEGACY_LAST) && [...names].every((n) => known.has(n))) {
      return { action: 'upgrade', reason: `older database (last applied: "${[...names].sort().pop()}"): the remaining migrations up to "${LEGACY_LAST}" will be applied first` };
    }
    return { action: 'refuse', reason: `this database has an older migration history (last applied: "${[...names].sort().pop()}") that is not complete. Upgrade it first with the release that still contains the individual migrations, until "${LEGACY_LAST}" is recorded, then upgrade to this version.` };
  }
  if (state.schemaMatches === null) return { action: 'stamp', reason: 'full legacy history present', needsSchemaCheck: true };
  return state.schemaMatches
    ? { action: 'stamp', reason: 'full legacy history present and the schema matches the baseline exactly' }
    : { action: 'refuse', reason: 'the legacy history is complete but the database schema differs from the expected one (manual changes?). Compare it with `prisma migrate diff` and fix the differences before upgrading.' };
}

function prismaCli(args, env) {
  const cli = require.resolve('prisma/build/index.js');
  return spawnSync(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, ...env } });
}

async function readState(prisma) {
  const [{ has }] = await prisma.$queryRawUnsafe(`SELECT to_regclass(current_schema() || '._prisma_migrations') IS NOT NULL AS has`);
  const [{ n }] = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`);
  const applied = has
    ? (await prisma.$queryRawUnsafe(`SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM _prisma_migrations`)).map((r) => ({ name: r.migration_name, finished: r.finished, rolledBack: r.rolled_back }))
    : [];
  return { hasHistoryTable: !!has, appTableCount: n, applied, schemaMatches: null, legacyNames: legacyNames() };
}

function schemaMatches() {
  // The schema as it was at the baseline, not today's: later migrations run afterwards and must not count as differences.
  const schema = LEGACY_SCHEMA;
  // exit 0 = no difference, 2 = differences, 1 = error. Anything but 0 is "do not stamp".
  const r = prismaCli(['migrate', 'diff', '--from-url', process.env.DATABASE_URL, '--to-schema-datamodel', schema, '--exit-code']);
  return r.status === 0;
}

/** Like Prisma, take DATABASE_URL from apps/backend/.env when the shell has none. Real env wins over the file. */
function loadEnv(dir = path.join(__dirname, '..')) {
  const file = path.join(dir, '.env');
  if (!process.env.DATABASE_URL && fs.existsSync(file)) process.env.DATABASE_URL = require('util').parseEnv(fs.readFileSync(file, 'utf8')).DATABASE_URL;
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  loadEnv();
  if (!process.env.DATABASE_URL) {
    // Exiting 0 here let `migrate deploy` run unguarded against a pre-baseline database.
    log('DATABASE_URL is not set (shell or apps/backend/.env); refusing to continue.');
    process.exit(1);
  }
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    let state = await readState(prisma);
    let d = decide(state);
    if (d.action === 'upgrade' && !checkOnly) {
      log(`decision: ${d.action} (${d.reason})`);
      const r = prismaCli(['migrate', 'deploy', `--schema=${LEGACY_SCHEMA}`]);
      if (r.status !== 0) {
        log(`could not apply the older migrations: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-8).join(' | ')}`);
        process.exit(1);
      }
      state = await readState(prisma);
      d = decide(state);
    }
    if (d.needsSchemaCheck) d = decide({ ...state, schemaMatches: schemaMatches() });
    log(`decision: ${d.action} (${d.reason})`);
    if (d.action === 'refuse') process.exit(1);
    if (d.action === 'stamp' && !checkOnly) {
      const r = prismaCli(['migrate', 'resolve', '--applied', BASELINE]);
      if (r.status !== 0) {
        log(`could not record the baseline: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ')}`);
        process.exit(1);
      }
      log(`baseline "${BASELINE}" recorded as applied (it was not executed: the schema already matches it).`);
    }
  } catch (e) {
    log(`failed: ${e.message}`);
    process.exit(1);
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

if (require.main === module) main();
module.exports = { decide, loadEnv, BASELINE, LEGACY_LAST };
