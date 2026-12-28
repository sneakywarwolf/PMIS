// End to end on the assembled build: bundled PostgreSQL, migrations, seed, API, then one Word report. No Redis, no S3.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { connect } from 'node:net';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { startPostgres } from '../runtime/postgres.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backend = path.join(desktop, '.build', 'backend');
const work = mkdtempSync(path.join(tmpdir(), 'pmis-smoke-'));
const PG_PORT = 55432;
const API_PORT = 45100;
const API = `http://127.0.0.1:${API_PORT}`;
const secret = () => randomBytes(32).toString('hex');
const dbPassword = secret();
const adminPassword = `Aa1!${secret()}`.slice(0, 32);
const env = {
  ...process.env,
  NODE_ENV: 'production',
  PORT: String(API_PORT),
  DATABASE_URL: `postgresql://pmis:${dbPassword}@127.0.0.1:${PG_PORT}/pmis?schema=public`,
  JWT_ACCESS_SECRET: secret(),
  JWT_REFRESH_SECRET: secret(),
  ADMIN_PASSWORD: adminPassword,
  PMIS_FILES_DIR: path.join(work, 'files'),
};
const node = (...args) => execFileSync(process.execPath, args, { cwd: backend, env, stdio: 'inherit' });
const step = (msg) => console.log(`\n=== ${msg}`);

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const table = (rows) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>${
  rows.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

async function template() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  const body = [
    p('Report for {Client Name}'),
    table([['Vulnerability Name', 'Score Value'], ['{Vulnerability Name}', '{Score Value}']]),
    table([
      ['{Vulnerability Name}', 'CVE/CWE {CVE/CWE}'],
      ['Affected URL', '{Affected Instances}'],
      ['Description', '{Vulnerability Description}'],
      ['Remediation', '{Vulnerability Remediation}'],
      ['Reference', '{Reference Link}'],
      ['POC Reproduction Steps', '{Steps}'],
      ['POC Snapshot', '{POC Snapshot}'],
    ]),
  ].join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpq8gAAAABJRU5ErkJggg==', 'base64');

const cookies = new Map();
async function api(method, url, { json, form, raw } = {}) {
  const headers = { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
  if (json) headers['content-type'] = 'application/json';
  const res = await fetch(API + url, { method, headers, body: json ? JSON.stringify(json) : form });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
  }
  if (raw) return res;
  const text = await res.text();
  assert.ok(res.ok, `${method} ${url} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const refused = (host) => new Promise((resolve) => {
  const socket = connect({ host, port: API_PORT, timeout: 2000 });
  socket.on('connect', () => { socket.destroy(); resolve(false); });
  socket.on('error', () => resolve(true));
  socket.on('timeout', () => { socket.destroy(); resolve(true); });
});

let stopPostgres;
let server;
try {
  step('Start bundled PostgreSQL');
  stopPostgres = await startPostgres({ dataDir: path.join(work, 'pgdata'), port: PG_PORT, password: dbPassword });

  step('Migrate and seed');
  node('node_modules/prisma/build/index.js', 'migrate', 'deploy');
  node('node_modules/ts-node/dist/bin.js', '--transpile-only', 'prisma/seed.ts');

  step('Start API');
  server = spawn(process.execPath, ['--require', path.join(desktop, 'runtime', 'loopback.cjs'), 'dist/src/main'], { cwd: backend, env, stdio: 'inherit' });
  let up = false;
  for (let i = 0; i < 60 && !up && server.exitCode === null; i++) {
    up = await fetch(`${API}/settings/public-theme`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 1000));
  }
  assert.ok(up, 'API did not become healthy');
  for (const nic of Object.values(networkInterfaces()).flat()) {
    if (nic && !nic.internal && nic.family === 'IPv4') assert.ok(await refused(nic.address), `API answers on ${nic.address}`);
  }

  step('Sign in');
  await api('POST', '/auth/login', { json: { username: 'admin', password: adminPassword } });
  await api('POST', '/auth/change-password', { json: { newPassword: `Zz9!${secret()}`.slice(0, 32) } });
  assert.equal((await api('GET', '/reports/templates', { raw: true })).status, 200);

  step('Upload and activate a template');
  const form = new FormData();
  form.set('file', new Blob([await template()]), 'smoke template.docx');
  for (const [k, v] of Object.entries({ name: 'Smoke', category: 'VAPT', subType: 'WEB', effectiveFrom: '2026-01-01' })) form.set(k, v);
  const uploaded = await api('POST', '/reports/templates', { form });
  const templateId = uploaded.template?.id ?? uploaded.id;
  await api('PUT', `/reports/templates/${templateId}/activate`);

  step('Create a project and a finding');
  const project = await api('POST', '/projects', { json: { name: 'Smoke', clientName: 'Desktop Smoke Client', startDate: '2026-01-05', complianceType: 'VAPT', category: 'VAPT', subType: 'WEB' } });
  const { finding } = await api('POST', '/findings/manual', { json: {
    projectId: project.id, name: 'Smoke Test Finding', severity: 'High', description: 'd', impact: 'i', remediation: 'r',
    references: 'https://example.com', syncVulnDb: false,
  } });
  const image = new FormData();
  image.set('file', new Blob([PNG], { type: 'image/png' }), 'proof.png');
  const { path: imagePath } = await api('POST', '/findings/upload-poc-image', { form: image });
  await api('POST', `/findings/${finding.id}/poc-steps`, { json: { stepNo: 1, description: 'Reproduced by the smoke test', imagePath } });

  step('Generate the report');
  const queued = await api('POST', '/reports/generate', { json: { projectId: project.id } });
  let status;
  for (let i = 0; i < 60; i++) {
    status = await api('GET', `/reports/generate/${queued.reportId}/status`);
    if (status.status !== 'PENDING') break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(status.status, 'COMPLETED', status.error ?? 'still pending');
  const download = await api('GET', status.docxUrl.replace(/^\/api/, ''), { raw: true });
  assert.equal(download.status, 200);
  const docx = await JSZip.loadAsync(Buffer.from(await download.arrayBuffer()));
  const xml = await docx.file('word/document.xml').async('string');
  assert.match(xml, /Desktop Smoke Client/);
  assert.match(xml, /Smoke Test Finding/);
  assert.match(xml, /Reproduced by the smoke test/);
  assert.ok(Object.keys(docx.files).some((n) => /^word\/.*\.png$/.test(n)), 'evidence image missing from the report');
  assert.ok(readdirSync(path.join(work, 'files', 'reports', project.id)).length === 1, 'report not on local disk');

  console.log('\nSMOKE TEST PASSED');
} catch (error) {
  console.error(error);
  try { console.error(readFileSync(path.join(work, 'pgdata.log'), 'utf8').slice(-4000)); } catch {}
  process.exitCode = 1;
} finally {
  server?.kill();
  if (server) await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
  stopPostgres?.();
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
