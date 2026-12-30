import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const pending = createRequire(import.meta.url)('../shell/pending.cjs');

const keys = crypto.generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
const installerBytes = Buffer.from('an installer');
const update = (version = '2.0.0') => {
  const bytes = Buffer.from(JSON.stringify({ version, file: `PMIS-Setup-${version}.exe`, size: installerBytes.length, sha256: crypto.createHash('sha256').update(installerBytes).digest('hex') }));
  return { version, file: `PMIS-Setup-${version}.exe`, size: installerBytes.length, sha256: crypto.createHash('sha256').update(installerBytes).digest('hex'), url: 'https://example.test/i', signed: { bytes, signature: crypto.sign(null, bytes, keys.privateKey).toString('base64') } };
};
const options = { fetchImpl: async () => ({ ok: true, arrayBuffer: async () => installerBytes }) };
const where = () => path.join(mkdtempSync(path.join(tmpdir(), 'pmis-pending-')), 'updates');
const check = { current: '1.0.0', publicKey, target: 'win-x64' };

test('a downloaded update waits with its plan and is verified when read', async () => {
  const folder = where();
  await pending.fetch(folder, update(), 'win-x64', options);
  pending.setPlan(folder, { mode: 'close' });
  const waiting = pending.read(folder, check);
  assert.equal(waiting.version, '2.0.0');
  assert.equal(waiting.mode, 'close');
  assert.ok(existsSync(waiting.installer));
});

test('a changed installer, a foreign signature or an installed version is thrown away', async () => {
  for (const spoil of [
    (folder) => writeFileSync(path.join(folder, 'PMIS-Setup-2.0.0.exe'), 'something else'),
    (folder) => writeFileSync(path.join(folder, 'PMIS-update.json.sig'), crypto.sign(null, Buffer.from('x'), keys.privateKey).toString('base64')),
    () => {},
  ]) {
    const folder = where();
    await pending.fetch(folder, update(), 'win-x64', options);
    pending.setPlan(folder, { mode: 'close' });
    spoil(folder);
    const current = existsSync(folder) && spoil.length === 0 ? '2.0.0' : '1.0.0';
    assert.equal(pending.read(folder, { ...check, current }), null);
    assert.ok(!existsSync(folder));
  }
});

test('a scheduled time is in the future, within 30 days, and due once reached', () => {
  const now = Date.parse('2027-01-01T10:00:00Z');
  assert.equal(pending.parseAt('2027-01-02T10:00:00Z', now), '2027-01-02T10:00:00.000Z');
  for (const bad of ['2026-12-31T10:00:00Z', '2027-03-01T10:00:00Z', 'soon', '']) assert.throws(() => pending.parseAt(bad, now));
  assert.ok(pending.due({ mode: 'at', at: '2027-01-01T09:00:00Z' }, now));
  assert.ok(!pending.due({ mode: 'at', at: '2027-01-01T11:00:00Z' }, now));
  assert.ok(!pending.due({ mode: 'close' }, now));
  assert.ok(!pending.due(null, now));
});
