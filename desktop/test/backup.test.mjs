import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBackup, restoreBackup } from '../runtime/backup.mjs';

const passphrase = 'correct horse battery';
const machine = (name) => ({ encrypt: (s) => Buffer.from(`${name}:${s}`), decrypt: (b) => b.toString().replace(`${name}:`, '') });
const fresh = () => mkdtempSync(path.join(tmpdir(), 'pmis-bk-'));
const big = randomBytes(3 * 1024 * 1024);

function install(dir, password, marker) {
  mkdirSync(path.join(dir, 'pgdata', 'pg_notify'), { recursive: true });
  mkdirSync(path.join(dir, 'files', 'poc'), { recursive: true });
  writeFileSync(path.join(dir, 'pgdata', 'PG_VERSION'), '16');
  writeFileSync(path.join(dir, 'pgdata', 'postmaster.pid'), '1');
  writeFileSync(path.join(dir, 'pgdata', 'empty'), '');
  writeFileSync(path.join(dir, 'files', 'poc', 'evidence.bin'), big);
  writeFileSync(path.join(dir, 'files', 'marker'), marker);
  writeFileSync(path.join(dir, 'database.key'), machine('a').encrypt(password));
  writeFileSync(path.join(dir, 'version'), '1.1.7');
}
const read = (dir, ...p) => readFileSync(path.join(dir, ...p));

test('a backup restores on another computer, and the replaced data is kept', async () => {
  const from = fresh();
  const to = fresh();
  install(from, 'db-secret', 'mine');
  install(to, 'other-secret', 'theirs');
  const file = path.join(from, 'out.pmisbackup');
  await createBackup({ dataDir: from, target: file, passphrase, protector: machine('a'), version: '1.1.7' });
  assert.ok(!read(from, 'out.pmisbackup').includes('db-secret'));

  const kept = await restoreBackup({ dataDir: to, source: file, passphrase, protector: machine('b'), version: '1.1.8' });
  assert.equal(read(to, 'files', 'marker').toString(), 'mine');
  assert.ok(read(to, 'files', 'poc', 'evidence.bin').equals(big));
  assert.equal(read(to, 'database.key').toString(), 'b:db-secret');
  assert.ok(existsSync(path.join(to, 'pgdata', 'pg_notify')));
  assert.ok(!existsSync(path.join(to, 'pgdata', 'postmaster.pid')));
  assert.equal(read(kept, 'files', 'marker').toString(), 'theirs');
  for (const d of [from, to]) rmSync(d, { recursive: true });
});

test('a wrong passphrase, a damaged file, a newer version and a weak passphrase change nothing', async () => {
  const from = fresh();
  const to = fresh();
  install(from, 'db-secret', 'mine');
  install(to, 'other-secret', 'theirs');
  const file = path.join(from, 'out.pmisbackup');
  await createBackup({ dataDir: from, target: file, passphrase, protector: machine('a'), version: '2.0.0' });
  const restore = (options) => restoreBackup({ dataDir: to, source: file, passphrase, protector: machine('b'), version: '2.0.0', ...options });

  await assert.rejects(restore({ passphrase: 'wrong passphrase!' }), /Wrong passphrase/);
  await assert.rejects(restore({ version: '1.1.7' }), /Update this installation/);
  const bytes = readFileSync(file);
  bytes[bytes.length - 40] ^= 1;
  writeFileSync(file, bytes);
  await assert.rejects(restore({}), /Wrong passphrase|damaged|incomplete/);
  await assert.rejects(createBackup({ dataDir: from, target: file, passphrase: 'short', protector: machine('a'), version: '2.0.0' }), /12 characters/);

  assert.equal(read(to, 'files', 'marker').toString(), 'theirs');
  assert.deepEqual(readdirSync(to).filter((n) => n.startsWith('restore-') || n === 'backups'), []);
  for (const d of [from, to]) rmSync(d, { recursive: true });
});

test('a restored backup does not bring its own database settings', async () => {
  const from = fresh();
  const to = fresh();
  install(from, 'db-secret', 'mine');
  install(to, 'other-secret', 'theirs');
  const planted = "archive_command = 'planted'";
  for (const name of ['postgresql.conf', 'postgresql.auto.conf', 'pg_hba.conf']) writeFileSync(path.join(from, 'pgdata', name), planted);
  writeFileSync(path.join(to, 'pgdata', 'postgresql.conf'), '# this computer');
  const file = path.join(from, 'out.pmisbackup');
  await createBackup({ dataDir: from, target: file, passphrase, protector: machine('a'), version: '1.1.7' });
  await restoreBackup({ dataDir: to, source: file, passphrase, protector: machine('b'), version: '1.1.8' });

  assert.equal(read(to, 'pgdata', 'postgresql.conf').toString(), '# this computer');
  assert.equal(read(to, 'pgdata', 'postgresql.auto.conf').toString(), '');
  assert.match(read(to, 'pgdata', 'pg_hba.conf').toString(), /scram-sha-256/);
  for (const d of [from, to]) rmSync(d, { recursive: true });
});
