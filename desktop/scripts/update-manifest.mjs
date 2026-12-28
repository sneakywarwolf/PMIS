// node scripts/update-manifest.mjs <installer or package> [private-key-file]
// Writes the description of one release file beside it (PMIS-update.json for Windows, PMIS-update-linux-<arch>-<type>.json
// for Linux) and, with a key, its .sig. All go on the GitHub release. The key may also come from DESKTOP_UPDATE_KEY.
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const { TARGETS } = createRequire(import.meta.url)('../shell/update.cjs');
const [installer, keyFile] = process.argv.slice(2);
const file = path.basename(installer ?? '');
const target = Object.values(TARGETS).find((t) => t.file.test(file));
if (!target) throw new Error('Give the path of a PMIS-Setup-x.y.z.exe, or a PMIS-x.y.z-linux-<arch> .deb or .AppImage');
const version = target.file.exec(file)[1];
const data = readFileSync(installer);
const manifest = path.join(path.dirname(installer), target.manifest);
const bytes = Buffer.from(JSON.stringify({ version, file, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
writeFileSync(manifest, bytes);
const pem = keyFile ? readFileSync(keyFile, 'utf8') : process.env.DESKTOP_UPDATE_KEY;
if (pem) writeFileSync(`${manifest}.sig`, sign(null, bytes, createPrivateKey(pem)).toString('base64'));
console.log(pem ? `Signed ${manifest}` : `Wrote ${manifest} (not signed)`);
