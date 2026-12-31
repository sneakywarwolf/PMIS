'use strict';
// Updates from GitHub releases. The installer is unsigned for Windows, so trust comes from our own Ed25519 signature: a release
// is installed only if PMIS-update.json is signed by the key whose public half was built into this app, and the installer has
// the size and SHA-256 that file states. The version must be newer, so an old signed release cannot be replayed.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RELEASES = 'https://api.github.com/repos/sneakywarwolf/PMIS/releases?per_page=10';

/**
 * What this installation is updated with: Windows' installer, or on Linux the same kind of package it was installed from.
 * Each has its own signed description, so an app is never handed another system's or architecture's file.
 */
const TARGETS = {
  'win-x64': { manifest: 'PMIS-update.json', file: /^PMIS-Setup-(\d+\.\d+\.\d+)\.exe$/ },
  'linux-x64-deb': { manifest: 'PMIS-update-linux-x64-deb.json', file: /^PMIS-(\d+\.\d+\.\d+)-linux-amd64\.deb$/ },
  'linux-arm64-deb': { manifest: 'PMIS-update-linux-arm64-deb.json', file: /^PMIS-(\d+\.\d+\.\d+)-linux-arm64\.deb$/ },
  'linux-x64-appimage': { manifest: 'PMIS-update-linux-x64-appimage.json', file: /^PMIS-(\d+\.\d+\.\d+)-linux-x86_64\.AppImage$/ },
  'linux-arm64-appimage': { manifest: 'PMIS-update-linux-arm64-appimage.json', file: /^PMIS-(\d+\.\d+\.\d+)-linux-arm64\.AppImage$/ },
};

const parse = (v) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v))?.slice(1).map(Number);
function isNewer(candidate, current) {
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** The manifest, if `signature` (base64) is a valid signature of exactly these bytes. */
function verifyManifest(bytes, signature, publicKey, target = 'win-x64') {
  if (!crypto.verify(null, bytes, publicKey, Buffer.from(String(signature).trim(), 'base64'))) {
    throw new Error('The update is not signed with the PMIS update key.');
  }
  const m = JSON.parse(bytes.toString('utf8'));
  // The file must be for this system, and be the version the description states.
  if (!parse(m.version) || TARGETS[target]?.file.exec(m.file)?.[1] !== m.version || !/^[0-9a-f]{64}$/.test(m.sha256) || !Number.isInteger(m.size)) {
    throw new Error('The update description is not valid.');
  }
  return m;
}

async function get(url, fetchImpl, allowInsecure) {
  if (!allowInsecure && new URL(url).protocol !== 'https:') throw new Error(`Refusing a non-HTTPS address: ${url}`);
  const response = await fetchImpl(url, { headers: { 'User-Agent': 'pmis-desktop', Accept: '*/*' } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

/** The newest release after `current` that carries a signed desktop installer, or null. */
async function findUpdate({ current, publicKey, fetchImpl, api = RELEASES, allowInsecure = false, target = 'win-x64' }) {
  const MANIFEST = TARGETS[target].manifest;
  const releases = await (await get(api, fetchImpl, allowInsecure)).json();
  const candidates = releases
    .filter((r) => !r.draft && !r.prerelease && isNewer(r.tag_name, current))
    .sort((a, b) => (isNewer(a.tag_name, b.tag_name) ? -1 : 1));
  for (const release of candidates) {
    const asset = (name) => release.assets?.find((a) => a.name === name)?.browser_download_url;
    if (!asset(MANIFEST) || !asset(`${MANIFEST}.sig`)) continue; // for example a release with only Docker images
    const bytes = Buffer.from(await (await get(asset(MANIFEST), fetchImpl, allowInsecure)).arrayBuffer());
    const signature = await (await get(asset(`${MANIFEST}.sig`), fetchImpl, allowInsecure)).text();
    const manifest = verifyManifest(bytes, signature, publicKey, target);
    if (!isNewer(manifest.version, current)) throw new Error('The signed update is not newer than this version.');
    if (!asset(manifest.file)) throw new Error('The release does not contain the signed installer.');
    return { ...manifest, url: asset(manifest.file), signed: { bytes, signature } };
  }
  return null;
}

/** Downloads the installer to `target` and checks it against the signed description. */
/** The body of a response, reporting how much of `total` has arrived. More than `total` is not the file that was signed. */
async function read(response, total, onProgress) {
  if (!response.body?.getReader) return Buffer.from(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    received += part.value.length;
    if (received > total) {
      await reader.cancel();
      break;
    }
    chunks.push(part.value);
    onProgress?.(received / total);
  }
  return received > total ? Buffer.alloc(0) : Buffer.concat(chunks);
}

async function download(update, target, { fetchImpl, allowInsecure = false, onProgress }) {
  const bytes = await read(await get(update.url, fetchImpl, allowInsecure), update.size, onProgress);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== update.size || sha256 !== update.sha256) throw new Error('The downloaded installer does not match the signed update.');
  fs.writeFileSync(target, bytes);
}

/** An update copied to this computer by hand: the signed description, its .sig and the installer in one folder. Same checks. */
function readLocalUpdate(manifestPath, { current, publicKey, target = 'win-x64' }) {
  const bytes = fs.readFileSync(manifestPath);
  const manifest = verifyManifest(bytes, fs.readFileSync(`${manifestPath}.sig`, 'utf8'), publicKey, target);
  if (!isNewer(manifest.version, current)) throw new Error(`That update (${manifest.version}) is not newer than this version (${current}).`);
  const installer = path.join(path.dirname(manifestPath), manifest.file);
  const data = fs.readFileSync(installer);
  if (data.length !== manifest.size || crypto.createHash('sha256').update(data).digest('hex') !== manifest.sha256) {
    throw new Error('The installer does not match the signed update.');
  }
  return { ...manifest, installer };
}

/**
 * A copy of a checked installer in a folder only this user can write to, checked again. The original sits wherever the
 * user keeps it, and could be replaced while PMIS waits on a dialog before running it.
 */
function stageLocalUpdate(update, folder) {
  const installer = path.join(folder, path.basename(update.installer));
  fs.copyFileSync(update.installer, installer);
  const data = fs.readFileSync(installer);
  if (data.length !== update.size || crypto.createHash('sha256').update(data).digest('hex') !== update.sha256) {
    throw new Error('The installer does not match the signed update.');
  }
  return { ...update, installer };
}

module.exports = { stageLocalUpdate, TARGETS, isNewer, verifyManifest, findUpdate, download, readLocalUpdate };
