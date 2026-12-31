// One encrypted file holding the database and the stored files. The services must be stopped while either function runs.
//
//   "PMISBK1\n" | salt (16) | iv (12) | AES-256-GCM( gzip( entries ) ) | tag (16)
//   entry = u32 header length | header JSON {type, path, size} | size bytes
//
// The key comes from the user's passphrase (scrypt), so the file restores on any computer. It carries the database password,
// which on each computer is otherwise protected by that computer's credential store.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

const MAGIC = Buffer.from('PMISBK1\n');
const HEADER = MAGIC.length + 16 + 12;
const TAG = 16;
const TREES = ['pgdata', 'files'];
export const MIN_PASSPHRASE = 12;

const deriveKey = (passphrase, salt) => scryptSync(passphrase.normalize('NFC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });

function entry(type, name, data = Buffer.alloc(0), size = data.length) {
  const header = Buffer.from(JSON.stringify({ type, path: name, size }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return Buffer.concat([length, header, data]);
}

async function* walk(root, relative) {
  for (const item of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const name = `${relative}/${item.name}`;
    if (item.isDirectory()) {
      yield entry('dir', name); // PostgreSQL needs its empty folders back
      yield* walk(root, name);
    } else if (item.isFile() && item.name !== 'postmaster.pid') {
      const full = path.join(root, name);
      const { size } = await stat(full);
      yield entry('file', name, Buffer.alloc(0), size);
      let read = 0;
      for await (const chunk of createReadStream(full)) { read += chunk.length; yield chunk; }
      if (read !== size) throw new Error(`${name} changed while it was being backed up`);
    }
  }
}

export async function createBackup({ dataDir, target, passphrase, protector, version }) {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  const databasePassword = protector.decrypt(await readFile(path.join(dataDir, 'database.key')));
  async function* entries() {
    yield entry('meta', 'meta', Buffer.from(JSON.stringify({ version, databasePassword })));
    for (const tree of TREES) {
      if (!existsSync(path.join(dataDir, tree))) continue;
      yield entry('dir', tree);
      yield* walk(dataDir, tree);
    }
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const partial = `${target}.partial`;
  try {
    await writeFile(partial, Buffer.concat([MAGIC, salt, iv]), { mode: 0o600 });
    await pipeline(entries, createGzip(), cipher, createWriteStream(partial, { flags: 'a' }));
    await writeFile(partial, cipher.getAuthTag(), { flag: 'a' });
    await rename(partial, target);
  } finally {
    await rm(partial, { force: true });
  }
}

/**
 * PostgreSQL runs commands and loads libraries named in these files, and a backup's author chooses what is in it. So the
 * restored database starts with this computer's own settings, or with plain ones where there are none yet.
 */
const DATABASE_SETTINGS = {
  'postgresql.conf': '',
  'postgresql.auto.conf': '',
  'pg_hba.conf': 'host all all 127.0.0.1/32 scram-sha-256\n',
  'pg_ident.conf': '',
};
async function keepOwnSettings(restored, previous) {
  for (const [name, plain] of Object.entries(DATABASE_SETTINGS)) {
    const own = path.join(previous, name);
    const target = path.join(restored, name);
    await rm(target, { recursive: true, force: true });
    await writeFile(target, existsSync(own) ? await readFile(own) : plain, { mode: 0o600 });
  }
}

const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;

/** Writes the entries of the decrypted stream under `staging` and returns the metadata. */
async function unpack(source, staging) {
  let buffer = Buffer.alloc(0);
  let meta;
  let current; // { handle, remaining }
  for await (const chunk of source) {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (current) {
        const part = buffer.subarray(0, current.remaining);
        if (part.length) await current.handle.write(part);
        current.remaining -= part.length;
        buffer = buffer.subarray(part.length);
        if (current.remaining) break;
        await current.handle.close();
        current = undefined;
        continue;
      }
      if (buffer.length < 4) break;
      const length = buffer.readUInt32BE(0);
      if (length > 65536) throw new Error('The backup is damaged.');
      if (buffer.length < 4 + length) break;
      const header = JSON.parse(buffer.subarray(4, 4 + length).toString('utf8'));
      if (header.type === 'meta') {
        if (buffer.length < 4 + length + header.size) break;
        meta = JSON.parse(buffer.subarray(4 + length, 4 + length + header.size).toString('utf8'));
        buffer = buffer.subarray(4 + length + header.size);
        continue;
      }
      buffer = buffer.subarray(4 + length);
      const parts = String(header.path).split('/');
      if (!TREES.includes(parts[0]) || parts.some((p) => !p || p === '.' || p === '..' || /[\\:\0]/.test(p))) {
        throw new Error('The backup contains an unexpected path.');
      }
      const full = path.join(staging, ...parts);
      if (header.type === 'dir') await mkdir(full, { recursive: true, mode: 0o700 });
      else current = { handle: await open(full, 'wx', 0o600), remaining: header.size };
      if (current && current.remaining === 0) { await current.handle.close(); current = undefined; }
    }
  }
  await current?.handle.close();
  if (!meta || current || buffer.length) throw new Error('The backup is incomplete.');
  return meta;
}

/**
 * Replaces the data in `dataDir` with the backup's. Nothing changes unless the whole file decrypts and passes its integrity
 * check. The data it replaces is kept under backups/before-restore-<time>; that folder's path is returned.
 */
export async function restoreBackup({ dataDir, source, passphrase, protector, version }) {
  const { size } = await stat(source);
  const head = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  const handle = await open(source, 'r');
  try {
    await handle.read(head, 0, HEADER, 0);
    await handle.read(tag, 0, TAG, Math.max(0, size - TAG));
  } finally {
    await handle.close();
  }
  if (size <= HEADER + TAG || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('This is not a PMIS backup.');

  const decipher = createDecipheriv('aes-256-gcm', deriveKey(passphrase, head.subarray(MAGIC.length, MAGIC.length + 16)), head.subarray(MAGIC.length + 16));
  decipher.setAuthTag(tag);
  await mkdir(dataDir, { recursive: true });
  const staging = path.join(dataDir, `restore-${randomBytes(6).toString('hex')}`);
  await mkdir(staging, { mode: 0o700 });
  try {
    let meta;
    try {
      await pipeline(createReadStream(source, { start: HEADER, end: size - TAG - 1 }), decipher, createGunzip(), async (stream) => {
        meta = await unpack(stream, staging);
      });
    } catch (error) {
      if (/authenticate|header check|invalid (stored|distance|block|code)|unexpected end/i.test(error.message)) {
        throw new Error('Wrong passphrase, or the backup file is damaged.');
      }
      throw error;
    }
    if (newer(meta.version, version)) throw new Error(`The backup was made by PMIS ${meta.version}. Update this installation first.`);
    if (!existsSync(path.join(staging, 'pgdata', 'PG_VERSION'))) throw new Error('The backup holds no database.');
    await chmod(path.join(staging, 'pgdata'), 0o700);

    const kept = path.join(dataDir, 'backups', `before-restore-${Date.now()}`);
    await mkdir(kept, { recursive: true });
    const moved = [];
    const move = async (from, to) => { await rename(from, to); moved.push([from, to]); };
    try {
      for (const name of [...TREES, 'database.key', 'version']) {
        if (existsSync(path.join(dataDir, name))) await move(path.join(dataDir, name), path.join(kept, name));
      }
      for (const tree of TREES) {
        if (existsSync(path.join(staging, tree))) await move(path.join(staging, tree), path.join(dataDir, tree));
      }
      await keepOwnSettings(path.join(dataDir, 'pgdata'), path.join(kept, 'pgdata'));
      await writeFile(path.join(dataDir, 'database.key'), protector.encrypt(meta.databasePassword), { mode: 0o600 });
      await writeFile(path.join(dataDir, 'version'), meta.version);
      // Whatever was restored is checked and prepared in full at the next start.
      await rm(path.join(dataDir, 'prepared'), { force: true });
    } catch (error) {
      await rm(path.join(dataDir, 'database.key'), { force: true });
      for (const [from, to] of moved.reverse()) await rename(to, from);
      throw error;
    }
    return kept;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
