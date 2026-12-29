import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const f = require('../shell/features.cjs');
const { readLocalUpdate } = require('../shell/update.cjs');
const temp = () => mkdtempSync(path.join(tmpdir(), 'pmis-ft-'));

test('preferences default sensibly and survive a damaged file', () => {
  const dir = temp();
  const file = path.join(dir, 'preferences.json');
  assert.equal(f.loadPreferences(file).autoBackup.frequency, 'off');
  writeFileSync(file, '{not json');
  assert.equal(f.loadPreferences(file).openAfterDownload, false);
  f.savePreferences(file, { ...f.loadPreferences(file), downloadDir: 'x' });
  assert.equal(f.loadPreferences(file).downloadDir, 'x');
  rmSync(dir, { recursive: true });
});

test('an automatic backup is due by its interval, and only when set up', () => {
  const now = Date.parse('2026-05-10T12:00:00Z');
  const auto = { frequency: 'daily', folder: '/b', passphrase: 'x', last: '' };
  assert.ok(f.backupDue(auto, now));
  assert.ok(!f.backupDue({ ...auto, last: '2026-05-10T02:00:00Z' }, now));
  assert.ok(f.backupDue({ ...auto, last: '2026-05-09T12:30:00Z' }, now));
  assert.ok(!f.backupDue({ ...auto, frequency: 'weekly', last: '2026-05-06T12:00:00Z' }, now));
  assert.ok(!f.backupDue({ ...auto, frequency: 'off' }, now));
  assert.ok(!f.backupDue({ ...auto, passphrase: '' }, now));
});

test('only old automatic backups are removed, and downloads never overwrite', () => {
  const dir = temp();
  for (let i = 1; i <= 9; i++) writeFileSync(path.join(dir, f.autoBackupName(new Date(Date.UTC(2026, 0, i)))), '');
  writeFileSync(path.join(dir, 'PMIS-2026-01-01.pmisbackup'), 'mine');
  assert.equal(f.pruneBackups(dir).length, 2);
  assert.equal(readdirSync(dir).length, 8);
  writeFileSync(path.join(dir, 'r.docx'), '');
  assert.equal(path.basename(f.uniquePath(dir, 'r.docx')), 'r (2).docx');
  assert.equal(f.uniquePath(dir, '../../evil.docx'), path.join(dir, 'evil.docx'));
  rmSync(dir, { recursive: true });
});

test('logs lose addresses, passwords, tokens and user names', () => {
  const out = f.redact([
    'C:\\Users\\nirmal\\AppData', 'postgresql://pmis:s3cret@127.0.0.1:45102/pmis', 'from a.b@client.com at 10.1.2.3',
    'password=hunter2 Authorization: abc123', 'cookie eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc_def',
  ].join('\n'));
  for (const secret of ['nirmal', 's3cret', 'a.b@client.com', '10.1.2.3', 'hunter2', 'abc123', 'eyJzdWI']) assert.ok(!out.includes(secret), secret);
  assert.ok(out.includes('127.0.0.1'));
});

test('a window is restored only where a screen still is', () => {
  const screens = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
  assert.ok(f.onScreen({ x: 100, y: 50, width: 1400, height: 900 }, screens));
  assert.ok(!f.onScreen({ x: 2500, y: 50, width: 1400, height: 900 }, screens));
  assert.ok(!f.onScreen(undefined, screens));
});

test('an update from a file needs the signature, a newer version and the matching installer', () => {
  const dir = temp();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const data = Buffer.from('installer');
  const manifest = Buffer.from(JSON.stringify({ version: '2.0.0', file: 'PMIS-Setup-2.0.0.exe', size: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
  const file = path.join(dir, 'PMIS-update.json');
  writeFileSync(file, manifest);
  writeFileSync(`${file}.sig`, sign(null, manifest, privateKey).toString('base64'));
  writeFileSync(path.join(dir, 'PMIS-Setup-2.0.0.exe'), data);
  assert.equal(readLocalUpdate(file, { current: '1.0.0', publicKey }).version, '2.0.0');
  assert.throws(() => readLocalUpdate(file, { current: '2.0.0', publicKey }), /not newer/);
  assert.throws(() => readLocalUpdate(file, { current: '1.0.0', publicKey: generateKeyPairSync('ed25519').publicKey }), /not signed/);
  writeFileSync(path.join(dir, 'PMIS-Setup-2.0.0.exe'), 'swapped!!');
  assert.throws(() => readLocalUpdate(file, { current: '1.0.0', publicKey }), /does not match/);
  rmSync(dir, { recursive: true });
});

test('a PMIS file on the command line is opened only if it is an existing file of a known type', () => {
  const dir = temp();
  writeFileSync(path.join(dir, 'a.PMISPROJECT'), 'x');
  writeFileSync(path.join(dir, 'b.pmisbackup'), 'x');
  writeFileSync(path.join(dir, 'c.exe'), 'x');
  mkdirSync(path.join(dir, 'folder.pmisproject'));
  assert.deepEqual(f.openedFile(['pmis', '--no-sandbox', 'a.PMISPROJECT'], dir), { type: 'project', path: path.join(dir, 'a.PMISPROJECT') });
  assert.equal(f.openedFile(['pmis', path.join(dir, 'b.pmisbackup')]).type, 'backup');
  for (const argument of ['c.exe', 'missing.pmisproject', 'folder.pmisproject', '--file=a.pmisproject']) assert.equal(f.openedFile(['pmis', argument], dir), null, argument);
  // The program's own path is never taken for a file.
  assert.equal(f.openedFile([path.join(dir, 'b.pmisbackup')]), null);
  rmSync(dir, { recursive: true });
});

test('a taskbar entry carries a project id and nothing else', () => {
  assert.equal(f.openedProject(['pmis', '--open-project=clx0abc123def456']), 'clx0abc123def456');
  for (const bad of ['--open-project=../settings', '--open-project=a b', '--open-project=', '--open-project=short']) assert.equal(f.openedProject(['pmis', bad]), null, bad);
  const list = f.jumpList([{ id: 'clx0abc123def456', title: `Acme\nBank ${'x'.repeat(200)}` }, { id: '../x', title: 'no' }, { id: 'clx0abc123def457' }, null], 'PMIS.exe');
  assert.equal(list[0].items.length, 1);
  assert.equal(list[0].items[0].args, '--open-project=clx0abc123def456');
  assert.ok(list[0].items[0].title.length <= 100 && !list[0].items[0].title.includes('\n'));
  assert.deepEqual(f.jumpList([], 'PMIS.exe'), []);
  assert.deepEqual(f.jumpList('not a list', 'PMIS.exe'), []);
});

test('the right-click menu offers what fits what was clicked', () => {
  const params = { misspelledWord: '', dictionarySuggestions: [], isEditable: false, selectionText: '', mediaType: 'none', linkURL: '',
    editFlags: { canUndo: false, canRedo: false, canCut: false, canCopy: true, canPaste: true, canSelectAll: true } };
  const names = (changes) => f.contextMenu({ ...params, ...changes }, {}).map((i) => i.label ?? i.role ?? i.type);
  assert.deepEqual(names({}), []);
  assert.deepEqual(names({ selectionText: 'CVE-2026-1' }), ['copy']);
  assert.deepEqual(names({ isEditable: true, misspelledWord: 'recieve', dictionarySuggestions: ['receive'] }),
    ['receive', 'Add to dictionary', 'separator', 'undo', 'redo', 'separator', 'cut', 'copy', 'paste', 'selectAll']);
  assert.deepEqual(names({ mediaType: 'image', hasImageContents: true }), ['Copy image', 'Save image…']);
  assert.deepEqual(names({ linkURL: 'https://example.test/a' }), ['Open link in browser', 'Copy link address']);
  assert.deepEqual(names({ linkURL: 'file:///etc/passwd' }), []);
});
