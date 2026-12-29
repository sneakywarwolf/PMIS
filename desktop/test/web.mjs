// The features shared with the server product, clicked through in a plain browser against a running PMIS.
//   node test/web.mjs <webUrl> <empty folder> [browser program]     (ADMIN_PASSWORD in the environment)
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { chromium } from 'playwright-core';
import { wordTemplate } from './scenario.mjs';

const [site, folder, executablePath] = process.argv.slice(2);
if (!site || !folder || !process.env.ADMIN_PASSWORD) throw new Error('Give the web address and an empty folder, with ADMIN_PASSWORD set');
mkdirSync(folder, { recursive: true });

const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
const page = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 900 } })).newPage();
page.setDefaultTimeout(30_000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));

const failed = [];
const check = async (name, work) => {
  try {
    await work();
    console.log(`ok    ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`FAIL  ${name}: ${error.message.split('\n')[0].slice(0, 300)}`);
    await page.screenshot({ path: path.join(folder, `${failed.length}.png`) }).catch(() => {});
  }
};
const expect = (condition, message) => { if (!condition) throw new Error(message); };

const api = (on, method, url, body) => on.evaluate(async ([method, url, body]) => {
  const csrf = decodeURIComponent((document.cookie.match(/(?:^|; )[^=;]*csrf[^=;]*=([^;]+)/i) || [])[1] || '');
  const response = await fetch(`/api${url}`, { method, credentials: 'include', headers: { ...(body && { 'content-type': 'application/json' }), 'x-csrf-token': csrf }, body: body && JSON.stringify(body) });
  const json = (response.headers.get('content-type') || '').includes('json');
  return { status: response.status, data: json ? await response.json() : null };
}, [method, url, body]);
const call = async (method, url, body) => {
  const r = await api(page, method, url, body);
  if (r.status >= 300) throw new Error(`${method} ${url} answered ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
  return r.data;
};
const signIn = async (on, username, password) => {
  await on.goto(`${site}/login`);
  await on.getByPlaceholder('Enter username or email').fill(username);
  await on.getByPlaceholder('Enter password').fill(password);
  await on.locator('button[type=submit]').click();
  await on.waitForURL(/dashboard|password|profile/);
};
// The first Admin and every new user must choose their own password before anything else.
const ownPassword = async (on) => {
  const r = await api(on, 'POST', '/auth/change-password', { newPassword: `Bb2#${randomBytes(18).toString('base64url')}` });
  if (r.status >= 300) throw new Error(`change-password answered ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
};

await signIn(page, 'admin', process.env.ADMIN_PASSWORD);
if ((await api(page, 'GET', '/projects/search')).status === 403) await ownPassword(page);
await page.goto(`${site}/dashboard/projects`);
let project;
const projects = async () => (await call('GET', '/projects/search')).length;
const openProjects = async () => { await page.goto(`${site}/dashboard/projects`); await page.getByRole('button', { name: 'Import' }).waitFor(); };

await check('a project with a finding', async () => {
  project = (await call('POST', '/projects', { name: 'Gateway', clientName: 'Zenith Pay', scope: 'https://z.test', startDate: '2026-02-02', category: 'VAPT', subType: 'WEB', complianceType: 'VAPT' })).id;
  const library = await call('GET', '/vulnerabilities');
  const vulnerability = (Array.isArray(library) ? library : library.items ?? library.data)[0];
  await call('POST', '/findings', { projectId: project, vulnId: vulnerability.id, testerNotes: 'quokka-note' });
});

const files = {};
await check('Export button saves an encrypted and an unencrypted file', async () => {
  await page.goto(`${site}/dashboard/projects/${project}`);
  for (const [name, passphrase] of [['locked', 'correct horse battery'], ['plain', '']]) {
    await page.getByRole('button', { name: 'Export' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Passphrase').fill(passphrase);
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    files[name] = path.join(folder, `${name}.pmisproject`);
    await (await download).saveAs(files[name]);
    await dialog.waitFor({ state: 'hidden' });
  }
  expect(!readFileSync(files.locked).includes('Zenith Pay'), 'the encrypted file is readable');
});

const importWithButton = async (file, passphrase) => {
  await openProjects();
  await page.locator('input[type=file][accept=".pmisproject"]').setInputFiles(file);
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Passphrase').fill(passphrase);
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/projects/import'));
  await dialog.getByRole('button', { name: 'Import' }).click();
  const response = await answered;
  return { status: response.status(), data: await response.json() };
};

await check('Import button: a wrong passphrase or a junk file creates nothing', async () => {
  const before = await projects();
  const junk = path.join(folder, 'junk.pmisproject');
  writeFileSync(junk, 'not a project file');
  for (const [file, passphrase] of [[files.locked, 'wrong passphrase'], [files.locked, ''], [junk, '']]) {
    const r = await importWithButton(file, passphrase);
    expect(r.status === 400, `answered ${r.status}`);
    await page.getByText(r.data.message).first().waitFor();
  }
  expect(await projects() === before, 'something was created');
});

await check('Import button imports both files', async () => {
  for (const [file, passphrase] of [[files.locked, 'correct horse battery'], [files.plain, '']]) {
    const r = await importWithButton(file, passphrase);
    expect(r.status < 300, `answered ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
    expect(r.data.findings === 1, `imported ${r.data.findings} findings`);
    await page.waitForURL(new RegExp(`projects/${r.data.id}$`));
  }
});

await check('pin, recent, and Ctrl+K finding search', async () => {
  await page.goto(`${site}/dashboard/projects/${project}`);
  await page.getByRole('button', { name: 'Export' }).waitFor();
  await openProjects();
  await page.getByRole('button', { name: 'Pin Zenith Pay' }).first().click();
  await page.getByRole('button', { name: 'Unpin Zenith Pay' }).first().waitFor();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('quokka');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Enter');
  await page.waitForURL(/projects\/[a-z0-9]{8,}/);
});

await check('default severity colours', async () => {
  await page.goto(`${site}/dashboard/settings`);
  await page.getByRole('button', { name: 'Workflow' }).click();
  await page.getByText('Severity Labels & Colors').waitFor();
  const colours = await page.locator('input[type=color]').evaluateAll((all) => all.map((x) => x.value));
  expect(colours.join() === '#c00000,#ff0000,#ffc000,#ffff00,#92d050', `${colours}`);
});

await check('nothing of the desktop edition shows in the browser', async () => {
  expect(await page.getByRole('button', { name: 'Back to the previous page' }).count() === 0, 'the desktop Back button');
  expect(await page.getByRole('button', { name: /colour from the screen/ }).count() === 0, 'the screen colour picker');
  expect(await page.evaluate(() => window.pmisDesktop === undefined), 'a desktop bridge');
});

await check('a tester who is not on the project cannot export it or find its findings', async () => {
  const made = await call('POST', '/users', { username: 'outsider', email: 'outsider@example.test', role: 'TESTER', fullName: 'Out Sider' });
  const temporary = made.temporaryPassword ?? made.password ?? made.tempPassword ?? made.generatedPassword;
  expect(temporary, `no temporary password in ${Object.keys(made)}`);
  const other = await (await browser.newContext()).newPage();
  await other.goto(`${site}/login`);
  const login = await api(other, 'POST', '/auth/login', { username: 'outsider', password: temporary });
  expect(login.status < 300, `sign-in answered ${login.status}: ${JSON.stringify(login.data).slice(0, 200)}`);
  await ownPassword(other);
  const exported = await api(other, 'POST', `/projects/${project}/export`, { passphrase: '' });
  expect([401, 403, 404].includes(exported.status), `export answered ${exported.status}`);
  const found = await api(other, 'GET', '/findings/search?q=quokka');
  expect([401, 403].includes(found.status) || found.data.length === 0, `search returned ${JSON.stringify(found).slice(0, 200)}`);
  console.log(`      export answered ${exported.status}, search answered ${found.status} with ${found.data?.length ?? 0} result(s)`);
  const own = await call('GET', '/findings/search?q=quokka');
  expect(own.length > 0, 'the search finds nothing for the Admin either, so the check above proves nothing');
});

await check('bulk template import shows how far it is, and that it has finished', async () => {
  const names = ['PCI', 'VAPT', 'CERT-IN', 'NPCI'].flatMap((c) => ['Web', 'API', 'Mobile', 'Thick Client', 'Network', 'SCR'].map((t) => `${c}/${t}.docx`));
  const template = await wordTemplate();
  const zip = new JSZip();
  for (const name of names) zip.file(name, template);
  const file = path.join(folder, 'templates.zip');
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  const polled = [];
  page.on('response', async (r) => {
    if (r.url().includes('/bulk/progress/')) polled.push((await r.json().catch(() => ({}))).progress);
  });
  await page.goto(`${site}/dashboard/reports`);
  await page.getByRole('button', { name: /upload template/i }).first().click();
  await page.locator('input[type=file][accept=".zip"]').setInputFiles(file);
  await page.getByRole('button', { name: `Import ${names.length} template(s)` }).click();
  await page.getByText('Import complete', { exact: true }).waitFor({ timeout: 180_000 });
  const bar = page.getByRole('progressbar', { name: 'Templates imported' });
  expect(await bar.getAttribute('aria-valuenow') === String(names.length), `the bar ends at ${await bar.getAttribute('aria-valuenow')}`);
  const between = polled.filter((p) => p && p.done > 0 && p.done < names.length);
  console.log(`      ${polled.length} progress answer(s), ${between.length} part way${between.length ? ` (for example ${between[0].done} of ${between[0].total})` : ''}`);
  expect(between.length > 0, 'no progress was seen between start and finish');
});

await check('Browse Templates search narrows the list as you type', async () => {
  await page.goto(`${site}/dashboard/reports`);
  const box = page.getByRole('searchbox', { name: 'Search templates' });
  const shown = page.locator('div.glass-card p.font-medium');
  await box.waitFor();
  const all = await shown.count();
  await box.fill('npci thick');
  const found = await shown.allInnerTexts();
  expect(found.length === 1 && found[0] === 'Thick Client', `"npci thick" shows ${found.join(', ') || 'nothing'} of ${all}`);
  await page.getByRole('tab', { name: /^PCI/ }).click();
  await page.getByText('No templates match "npci thick" in PCI').waitFor();
  await box.press('Escape');
  expect(await shown.count() === 6, `clearing the search under PCI shows ${await shown.count()}`);
});

await check('no script errors', async () => expect(errors.length === 0, errors.join(' | ')));

await browser.close();
if (failed.length) {
  console.log(`${failed.length} check(s) failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('Every shared feature answered');
