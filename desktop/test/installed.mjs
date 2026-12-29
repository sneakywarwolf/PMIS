// node test/installed.mjs <pmis resources folder> <artifacts.json>
// Starts the services from an installed (or staged) app and runs the report scenario against them, through the web server.
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { networkInterfaces, tmpdir } from 'node:os';
import { connect } from 'node:net';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runScenario } from './scenario.mjs';

const [root, outFile] = process.argv.slice(2).map((p) => path.resolve(p));
const { startStack, PORTS } = await import(pathToFileURL(path.join(root, 'runtime', 'stack.mjs')).href);
const dataDir = mkdtempSync(path.join(tmpdir(), 'pmis installed '));
// The test protects nothing; the shell uses the operating system's credential store.
const protector = { encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() };
const reachable = (host, port) => new Promise((resolve) => {
  const socket = connect({ host, port, timeout: 2000 });
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.on('timeout', () => { socket.destroy(); resolve(false); });
});

let stack;
// The desktop's own rules: a Team Lead and AVP added under Users appear on the reports of the single user.
async function contacts(stack) {
  const cookie = [];
  const api = async (method, url, json) => {
    const res = await fetch(`${stack.url}/api${url}`, { method, headers: { cookie: cookie.join('; '), ...(json && { 'content-type': 'application/json' }) }, body: json && JSON.stringify(json) });
    for (const c of res.headers.getSetCookie()) cookie.push(c.split(';')[0]);
    assert.ok(res.ok, `${method} ${url} -> ${res.status} ${await res.clone().text()}`);
    return res;
  };
  const json = async (...a) => (await api(...a)).json();
  await api('POST', '/auth/login', { username: 'admin', password: stack.password });
  // The removed retention job must not be running, and the new contacts page must be served.
  assert.equal((await fetch(`${stack.url}/api/retention`, { headers: { cookie: cookie.join('; ') } })).status, 404);
  assert.equal((await fetch(`${stack.url}/dashboard/contacts`)).status, 200);
  const existing = (await json('GET', '/projects'));
  const web = (existing.data ?? existing.projects ?? existing).find((p) => p.name === 'Parity WEB');
  const idOf = (r) => r.user?.id ?? r.id;
  const avp = idOf(await json('POST', '/users', { username: 'avp.contact', email: 'avp@example.com', role: 'AVP', fullName: 'Asha Verma', designation: 'AVP Security', phone: '+91 9000000001' }));
  const lead = idOf(await json('POST', '/users', { username: 'lead.contact', email: 'lead@example.com', role: 'TEAM_LEAD', fullName: 'Ravi Menon', designation: 'Team Lead', phone: '+91 9000000002', managerId: avp }));

  assert.equal((await json('GET', `/projects/${web.id}`)).tlId, lead, 'existing project did not take the Team Lead');
  const fresh = await json('POST', '/projects', { name: 'After lead', clientName: 'C', startDate: '2026-01-05', complianceType: 'VAPT', category: 'VAPT', subType: 'WEB' });
  assert.equal(fresh.tlId, lead, 'new project did not take the Team Lead');

  const queued = await json('POST', '/reports/generate', { projectId: web.id });
  let status;
  for (let i = 0; i < 60; i++) {
    status = await json('GET', `/reports/generate/${queued.reportId}/status`);
    if (status.status !== 'PENDING') break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(status.status, 'COMPLETED', status.error);
  const docx = await JSZip.loadAsync(Buffer.from(await (await api('GET', status.docxUrl.replace(/^\/api/, ''))).arrayBuffer()));
  const xml = await docx.file('word/document.xml').async('string');
  for (const expected of ['Asha Verma', 'AVP Security', 'Ravi Menon', 'lead@example.com']) assert.ok(xml.includes(expected), `report lacks ${expected}`);
  if (process.env.PMIS_LIVE_FEEDS) await cyberdigest(json);
}

// Against the real feeds, so it needs the internet: every source is polled, and stories must come out.
async function cyberdigest(json) {
  const news = ['thehackernews', 'bleepingcomputer', 'cybersecuritynews', 'portswigger-blog', 'portswigger-research', 'cloudflare-blog'];
  const results = [];
  for (const slug of [...news, 'cisa-kev']) {
    const r = await json('POST', `/cyberdigest/sources/${slug}/poll`);
    results.push(r);
    console.log(`cyberdigest ${slug}: ${r.ok ? `ok, ${r.fetched} fetched, ${r.created} new` : `FAILED ${r.error}`}`);
  }
  const { total } = await json('GET', '/cyberdigest/stories');
  console.log(`cyberdigest stories: ${total}`);
  assert.ok(results.some((r) => r.ok && news.includes(r.slug)), 'no news feed could be read');
  assert.ok(results.find((r) => r.slug === 'cisa-kev').ok, 'CISA KEV could not be read');
  assert.ok(total > 0, 'no stories after polling');
}

// Back up the used installation, restore it into an empty one (another computer), and read the data there.
async function backupAndRestore() {
  const { createBackup, restoreBackup } = await import(pathToFileURL(path.join(root, 'runtime', 'backup.mjs')).href);
  const other = mkdtempSync(path.join(tmpdir(), 'pmis restored '));
  const file = path.join(other, 'test.pmisbackup');
  const passphrase = 'installed test passphrase';
  await createBackup({ dataDir, target: file, passphrase, protector, version: '1.1.8' });
  const elsewhere = { encrypt: (s) => Buffer.from(`x${s}`), decrypt: (b) => b.toString().slice(1) };
  await restoreBackup({ dataDir: other, source: file, passphrase, protector: elsewhere, version: '1.1.8' });
  const restored = await startStack({ root, dataDir: other, protector: elsewhere, version: '1.1.8' });
  try {
    const login = await fetch(`${restored.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: restored.password }) });
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const projects = await (await fetch(`${restored.url}/api/projects`, { headers: { cookie } })).text();
    for (const name of ['Parity WEB', 'Parity NETWORK', 'After lead']) assert.ok(projects.includes(name), `restored data lacks ${name}`);
    assert.ok(readdirSync(path.join(other, 'files', 'reports')).length >= 2, 'reports not restored');
  } finally {
    await restored.stop();
    rmSync(other, { recursive: true, force: true, maxRetries: 5 });
  }
}

try {
  // Twice: the second start uses the existing database, as a newer version, so it must back it up first.
  for (const round of [1, 2]) {
    stack = await startStack({ root, dataDir, protector, version: round === 1 ? '1.1.7' : '1.1.8' });
    for (const nic of Object.values(networkInterfaces()).flat()) {
      if (nic.internal || nic.family !== 'IPv4') continue;
      for (const port of Object.values(PORTS)) assert.ok(!(await reachable(nic.address, port)), `port ${port} answers on ${nic.address}`);
    }
    if (round === 1) {
      // The window's "still running" warning depends on the services reporting their queued jobs.
      let mostBusy = 0;
      const watch = setInterval(() => { mostBusy = Math.max(mostBusy, stack.busyJobs()); }, 5);
      writeFileSync(outFile, JSON.stringify(await runScenario(`${stack.url}/api`, stack.password), null, 2));
      clearInterval(watch);
      assert.ok(mostBusy > 0, 'report jobs were not reported as running');
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(stack.busyJobs(), 0, 'a finished job is still reported as running');
      const health = stack.health();
      assert.deepEqual(health.problems, []);
      assert.ok(health.tables > 20 && health.files > 0, JSON.stringify(health));
    }
    if (round === 2) {
      assert.equal(readdirSync(path.join(dataDir, 'backups')).length, 1, 'no backup before the upgrade');
      await contacts(stack);
    }
    await stack.stop();
  }
  await backupAndRestore();
  console.log('INSTALLED APP TEST PASSED');
} catch (error) {
  console.error(error);
  for (const log of ['logs/api.log', 'logs/web.log', 'pgdata.log']) {
    try { console.error(`--- ${log}\n${readFileSync(path.join(dataDir, log), 'utf8').slice(-3000)}`); } catch { /* not written */ }
  }
  await stack?.stop();
  process.exitCode = 1;
} finally {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
