// Once, on the maintainer's own machine:  node scripts/update-keygen.mjs <private-key-file outside the repository>
// Writes the private key there and the public half to shell/update-key.pub, which is committed.
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] && path.resolve(process.argv[2]);
if (!target || !path.relative(path.dirname(desktop), target).startsWith('..')) {
  console.error('Give a file path for the private key, outside the repository.');
  process.exit(1);
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
writeFileSync(target, privateKey, { mode: 0o600, flag: 'wx' });
writeFileSync(path.join(desktop, 'shell', 'update-key.pub'), publicKey);
console.log(`Private key: ${target} (keep it safe and never commit it)\nPublic key:  desktop/shell/update-key.pub (commit it)`);
