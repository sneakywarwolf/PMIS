// node scripts/update-manifest.mjs <PMIS-Setup-x.y.z.exe> [private-key-file]
// Writes PMIS-update.json beside the installer and, with a key, PMIS-update.json.sig. Both go on the GitHub release.
// The key may also come from the DESKTOP_UPDATE_KEY environment variable.
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [installer, keyFile] = process.argv.slice(2);
const file = path.basename(installer ?? '');
const version = /^PMIS-Setup-(\d+\.\d+\.\d+)\.exe$/.exec(file)?.[1];
if (!version) throw new Error('Give the path of a PMIS-Setup-x.y.z.exe');
const data = readFileSync(installer);
const manifest = path.join(path.dirname(installer), 'PMIS-update.json');
const bytes = Buffer.from(JSON.stringify({ version, file, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
writeFileSync(manifest, bytes);
const pem = keyFile ? readFileSync(keyFile, 'utf8') : process.env.DESKTOP_UPDATE_KEY;
if (pem) writeFileSync(`${manifest}.sig`, sign(null, bytes, createPrivateKey(pem)).toString('base64'));
console.log(pem ? `Signed ${manifest}` : `Wrote ${manifest} (not signed)`);
