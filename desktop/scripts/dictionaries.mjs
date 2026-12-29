// English spelling dictionaries for the desktop window. Electron would otherwise download them from a Google server at run
// time; they are put in the package instead, taken from the Electron release this build uses and checked against its hash.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

// hunspell_dictionaries.zip from SHASUMS256.txt of that Electron release. A new Electron version needs its hash here.
const PINNED = { '45.8.2': 'f8153bb27830f754281a78c9cb5c90bc218a108c49bf04c8f1f6dc8138b65f9c' };
const WANTED = /^(en-(US|GB)-\d+-\d+\.bdic|LICENSE|COPYING[.A-Za-z0-9]*)$/;

export async function fetchDictionaries(folder) {
  const shell = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'shell', 'package.json');
  const version = JSON.parse(readFileSync(shell, 'utf8')).devDependencies.electron;
  if (!PINNED[version]) throw new Error(`No dictionary hash for Electron ${version}: add it to scripts/dictionaries.mjs.`);
  const url = `https://github.com/electron/electron/releases/download/v${version}/hunspell_dictionaries.zip`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== PINNED[version]) throw new Error('The dictionaries do not match their pinned hash.');
  const zip = await JSZip.loadAsync(bytes);
  mkdirSync(folder, { recursive: true });
  const names = Object.keys(zip.files).filter((n) => WANTED.test(n));
  if (names.filter((n) => n.endsWith('.bdic')).length !== 2) throw new Error(`Expected the en-US and en-GB dictionaries, found: ${names.join(', ')}`);
  for (const name of names) writeFileSync(path.join(folder, name), await zip.files[name].async('nodebuffer'));
}
