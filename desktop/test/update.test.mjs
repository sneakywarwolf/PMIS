import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { stageLocalUpdate, TARGETS, findUpdate, download, isNewer, verifyManifest } = createRequire(import.meta.url)('../shell/update.cjs');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const installer = Buffer.from('installer bytes');

function releases({ version = '1.2.0', key = privateKey, tamper = false, served = installer } = {}) {
  const manifest = Buffer.from(JSON.stringify({ version, file: `PMIS-Setup-${version}.exe`, size: installer.length, sha256: createHash('sha256').update(installer).digest('hex') }));
  const files = {
    'PMIS-update.json': tamper ? Buffer.from(manifest.toString().replace(/"size":\d+/, '"size":1')) : manifest,
    'PMIS-update.json.sig': Buffer.from(sign(null, manifest, key).toString('base64')),
    [`PMIS-Setup-${version}.exe`]: served,
  };
  const api = [
    { tag_name: 'v9.0.0', assets: [] }, // newer, but without a desktop installer
    { tag_name: `v${version}`, assets: Object.keys(files).map((name) => ({ name, browser_download_url: `https://example.test/${name}` })) },
  ];
  return async (url) => new Response(url.includes('releases') ? JSON.stringify(api) : files[url.split('/').pop()]);
}
const find = (fetchImpl, current = '1.1.7') => findUpdate({ current, publicKey, fetchImpl });

test('versions compare numerically', () => {
  assert.ok(isNewer('v1.10.0', '1.9.9'));
  assert.ok(!isNewer('1.1.7', '1.1.7'));
  assert.ok(!isNewer('latest', '1.0.0'));
});

test('a signed newer release is offered and downloaded', async () => {
  const fetchImpl = releases();
  const update = await find(fetchImpl);
  assert.equal(update.version, '1.2.0');
  const dir = mkdtempSync(path.join(tmpdir(), 'pmis-up-'));
  await download(update, path.join(dir, update.file), { fetchImpl });
  assert.ok(existsSync(path.join(dir, update.file)));
  rmSync(dir, { recursive: true });
});

test('a wrong key, an edited description and a swapped installer are refused', async () => {
  await assert.rejects(find(releases({ key: other.privateKey })), /not signed/);
  await assert.rejects(find(releases({ tamper: true })), /not signed/);
  const swapped = releases({ served: Buffer.from('something else!') });
  const update = await find(swapped);
  await assert.rejects(download(update, path.join(tmpdir(), 'never.exe'), { fetchImpl: swapped }), /does not match/);
});

test('nothing is offered to an up-to-date app, and plain HTTP is refused', async () => {
  assert.equal(await find(releases(), '9.0.0'), null);
  await assert.rejects(findUpdate({ current: '1.0.0', publicKey, fetchImpl: releases(), api: 'http://example.test/releases' }), /non-HTTPS/);
});

test('each system only accepts its own file, at the version the description states', () => {
  const signed = (file, version = '1.2.0') => {
    const bytes = Buffer.from(JSON.stringify({ version, file, size: 1, sha256: 'a'.repeat(64) }));
    return [bytes, sign(null, bytes, privateKey).toString('base64'), publicKey];
  };
  const names = {
    'win-x64': 'PMIS-Setup-1.2.0.exe', 'linux-x64-deb': 'PMIS-1.2.0-linux-amd64.deb', 'linux-arm64-deb': 'PMIS-1.2.0-linux-arm64.deb',
    'linux-x64-appimage': 'PMIS-1.2.0-linux-x86_64.AppImage', 'linux-arm64-appimage': 'PMIS-1.2.0-linux-arm64.AppImage',
  };
  assert.deepEqual(Object.keys(names).sort(), Object.keys(TARGETS).sort());
  for (const [target, file] of Object.entries(names)) {
    assert.equal(verifyManifest(...signed(file), target).file, file);
    for (const other of Object.keys(names).filter((t) => t !== target)) assert.throws(() => verifyManifest(...signed(file), other), /not valid/);
    assert.throws(() => verifyManifest(...signed(file, '9.9.9'), target), /not valid/);
  }
  assert.throws(() => verifyManifest(...signed('../PMIS-1.2.0-linux-amd64.deb'), 'linux-x64-deb'), /not valid/);
});

test('a download reports how far it is, and stops when it is larger than what was signed', async () => {
  const bytes = Buffer.alloc(1000, 7);
  const update = { url: 'https://example.test/x', file: 'x', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const served = (body) => async () => new Response(new ReadableStream({
    start(c) { for (let i = 0; i < body.length; i += 250) c.enqueue(new Uint8Array(body.subarray(i, i + 250))); c.close(); },
  }));
  const target = path.join(mkdtempSync(path.join(tmpdir(), 'pmis-dl-')), 'x');
  const seen = [];
  await download(update, target, { fetchImpl: served(bytes), onProgress: (p) => seen.push(p) });
  assert.deepEqual(seen, [0.25, 0.5, 0.75, 1]);
  assert.deepEqual(readFileSync(target), bytes);
  await assert.rejects(download(update, `${target}-2`, { fetchImpl: served(Buffer.alloc(2000, 7)) }), /does not match/);
});

test('an installer from a file is run from a private copy that is checked again', () => {
  const folder = () => mkdtempSync(path.join(tmpdir(), 'pmis-stage-'));
  const [from, to] = [folder(), folder()];
  const file = path.join(from, 'PMIS-setup.exe');
  writeFileSync(file, installer);
  const update = { installer: file, size: installer.length, sha256: createHash('sha256').update(installer).digest('hex') };

  const staged = stageLocalUpdate(update, to);
  writeFileSync(file, 'swapped while the dialog was open');
  assert.equal(staged.installer, path.join(to, 'PMIS-setup.exe'));
  assert.ok(readFileSync(staged.installer).equals(installer));
  // Swapped before the copy: refused.
  assert.throws(() => stageLocalUpdate(update, to), /does not match/);
  for (const d of [from, to]) rmSync(d, { recursive: true });
});
