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
const openProjects = async () => { await page.goto(`${site}/dashboard/projects`); await page.getByRole('button', { name: 'Import Project' }).waitFor(); };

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
  await page.getByRole('button', { name: /^Pin .*Zenith Pay$/ }).first().click();
  await page.getByRole('button', { name: /^Unpin .*Zenith Pay$/ }).first().waitFor();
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
  // 96, so that the import cannot finish between two looks at its progress.
  const names = [1, 2, 3, 4].flatMap((n) => ['PCI', 'VAPT', 'CERT-IN', 'NPCI'].flatMap((c) => ['Web', 'API', 'Mobile', 'Thick Client', 'Network', 'SCR'].map((t) => `${c}/${n}/${t}.docx`)));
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
  const shown = page.getByTestId('template-name');
  await box.waitFor();
  const all = await shown.count();
  await box.fill('npci thick');
  const found = await shown.allInnerTexts();
  expect(found.length === 4 && found.every((n) => n === 'Thick Client'), `"npci thick" shows ${found.join(', ') || 'nothing'} of ${all}`);
  await page.getByRole('tab', { name: /^PCI/ }).click();
  await page.getByText('No templates match "npci thick" in PCI').waitFor();
  await box.press('Escape');
  expect(await shown.count() === 24, `clearing the search under PCI shows ${await shown.count()}`);
});

await check('a project card shows its types and dates, says why Report is off, and opens from the keyboard', async () => {
  await call('POST', '/projects', { name: 'Empty one', clientName: 'Aardvark', scope: 'x', startDate: '2026-01-10', endDate: '2026-01-20', category: 'VAPT', subType: 'API', complianceType: 'VAPT' });
  await openProjects();
  const card = page.locator('.card-hover', { hasText: 'Empty one' });
  for (const text of ['VAPT', 'API', 'Dates', '10/01/2026 – 20/01/2026', 'Add a finding, or set the status to Compliant']) await card.getByText(text, { exact: false }).first().waitFor();
  expect(await card.getByRole('button', { name: 'Report' }).isDisabled(), 'Report is offered without findings');
  await card.getByRole('link', { name: 'Empty one' }).focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/projects\/[a-z0-9]{8,}$/);
});

await check('projects can be sorted, and the choice is remembered', async () => {
  await openProjects();
  const first = () => page.locator('.card-hover h3').first().innerText();
  await page.getByLabel('Sort projects').selectOption('client');
  expect(await first() === 'Empty one', `by client the first is ${await first()}`);
  await openProjects();
  expect(await page.getByLabel('Sort projects').inputValue() === 'client', 'the choice was forgotten');
  await page.getByLabel('Sort projects').selectOption('newest');
});

await check('Delete is in the card menu, asks first, and can be cancelled', async () => {
  await openProjects();
  const before = await projects();
  const card = page.locator('.card-hover', { hasText: 'Empty one' });
  expect(await card.getByRole('button', { name: /^Delete/ }).count() === 0, 'a Delete button is on the card');
  for (const answer of ['Cancel', 'Delete Permanently']) {
    await card.getByRole('button', { name: 'More actions for Empty one' }).click();
    await page.getByRole('menuitem', { name: 'Delete permanently' }).click();
    expect(new URL(page.url()).pathname === '/dashboard/projects', 'the click also opened the project');
    await page.getByRole('button', { name: answer, exact: true }).click();
    if (answer === 'Cancel') expect(await projects() === before, 'cancelling deleted it');
  }
  await card.waitFor({ state: 'detached' });
  expect(await projects() === before - 1, 'not deleted');
});

await check('templates are titled by use and filtered by testing type and status', async () => {
  await page.goto(`${site}/dashboard/reports`);
  const names = page.getByTestId('template-name');
  await names.first().waitFor();
  const all = await names.count();
  await page.getByRole('group', { name: 'Filter templates by testing type' }).getByRole('button', { name: 'Thick Client' }).click();
  expect(await names.count() === 16, `Thick Client shows ${await names.count()} of ${all}`);
  await page.getByText('NPCI · Thick Client', { exact: true }).first().waitFor();
  const status = page.getByRole('group', { name: 'Filter templates by status' });
  await status.getByRole('button', { name: 'Active' }).click();
  await page.getByText('No templates match these filters').waitFor();
  await status.getByRole('button', { name: 'Draft' }).click();
  expect(await names.count() === 16, `Draft Thick Client shows ${await names.count()}`);
});

await check('a bulk import is still shown after leaving Reports and coming back', async () => {
  const template = await wordTemplate();
  const zip = new JSZip();
  for (let n = 0; n < 96; n++) zip.file(`PCI/${n}/Web.docx`, template);
  const file = path.join(folder, 'many.zip');
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  await page.goto(`${site}/dashboard/reports`);
  await page.getByRole('button', { name: 'Upload Template' }).click();
  await page.locator('input[type=file][accept=".zip"]').setInputFiles(file);
  await page.getByRole('button', { name: 'Import 96 template(s)' }).click();
  await page.getByText(/^Importing templates: [1-9]\d* of 96 done$/).waitFor({ timeout: 60_000 });
  // By the menu, not by address: a reload of the whole page would end what is being tested.
  await page.locator('nav a', { hasText: 'Projects' }).click();
  await page.getByRole('button', { name: 'Import Project' }).waitFor();
  await page.locator('nav a', { hasText: 'Reports' }).click();
  await page.getByTestId('bulk-progress').waitFor();
  await page.getByText('Import complete', { exact: true }).waitFor({ timeout: 180_000 });
});

await check('AI Features is asked for Web, API, Mobile and Thick Client only, saved, and editable', async () => {
  await page.goto(`${site}/dashboard/projects/new`);
  const box = page.getByRole('checkbox', { name: 'Application has AI features' });
  const type = page.locator('select').filter({ has: page.locator('option[value="THICK_CLIENT"]') }).first();
  for (const [value, asked] of [['WEB', 1], ['API', 1], ['MOBILE', 1], ['THICK_CLIENT', 1], ['NETWORK', 0], ['SCR', 0]]) {
    await type.selectOption(value);
    expect(await box.count() === asked, `${value}: ${await box.count()} box(es)`);
  }
  await type.selectOption('WEB');
  await box.check();
  const named = (label) => page.locator(`label:has-text("${label}") + input`).first();
  await named('Application Name').fill('Assistant');
  await named('Client Name').fill('Model Co');
  await page.locator('input[type=date]').first().fill('2027-01-04');
  await page.locator('textarea[required]').first().fill('https://ai.test');
  const created = page.waitForResponse((r) => r.url().endsWith('/api/projects') && r.request().method() === 'POST');
  await page.locator('button[type=submit]').click();
  const id = (await (await created).json()).id;
  expect((await call('GET', `/projects/${id}`)).aiFeatures === true, 'the tick was not saved');
  await page.goto(`${site}/dashboard/projects`);
  await page.locator('.card-hover', { hasText: 'Assistant' }).getByRole('button', { name: 'Edit' }).click();
  expect(await box.isChecked(), 'the edit form does not show the tick');
  await box.uncheck();
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(id));
  await page.getByRole('button', { name: 'Save Changes' }).click();
  const answer = await saved;
  expect(answer.ok(), `saving answered ${answer.status()}: ${(await answer.text()).slice(0, 300)}`);
  expect((await call('GET', `/projects/${id}`)).aiFeatures === false, 'unticking was not saved');
});

await check('About shows release notes and the change log as text, not Markdown marks', async () => {
  // Fixed text in place of GitHub's: a shared build machine is often refused there, which left nothing to look at.
  const fixed = async (route) => {
    const response = await route.fetch();
    const latest = { version: '999.0.0', name: 'next', url: 'https://example.test', publishedAt: '2026-01-01T00:00:00Z', available: true, notes: '## Highlights\n- **Bold** note' };
    await route.fulfill({ response, json: { ...(await response.json()), latest, checkError: null, changelog: '# Changelog\n\n## 999.0.0\n\n- Change: `code`' } });
  };
  await page.route('**/api/update/status', fixed);
  await page.goto(`${site}/dashboard/about`);
  const section = page.locator('section', { hasText: 'Release notes' });
  for (const text of ['Highlights', 'Bold', 'Changelog', '999.0.0']) await section.getByText(text).first().waitFor();
  await page.getByText('Update available', { exact: true }).waitFor();
  const shown = await section.innerText();
  expect(!/^#{1,6} |\*\*|`/m.test(shown), `Markdown marks are showing: ${shown.slice(0, 200)}`);
  await page.unroute('**/api/update/status', fixed);
});

await check('ASV takes NPCI\'s place on a new project and offers Network only', async () => {
  await page.goto(`${site}/dashboard/projects/new`);
  const category = page.locator('select').filter({ has: page.locator('option[value="CERT_IN"]') }).first();
  const type = page.locator('select').filter({ has: page.locator('option[value="NETWORK"]') }).first();
  await category.waitFor();
  const values = (select) => select.locator('option').evaluateAll((all) => all.map((o) => o.value).join());
  expect(await values(category) === 'VAPT,PCI,CERT_IN,ASV', `categories: ${await values(category)}`);
  await category.selectOption('ASV');
  expect(await values(type) === 'NETWORK' && await type.inputValue() === 'NETWORK', `ASV offers ${await values(type)}`);
  await category.selectOption('PCI');
  expect((await values(type)).split(',').length === 6, `PCI offers ${await values(type)}`);
  const create = () => api(page, 'POST', '/projects', { name: 'x', clientName: 'x', scope: 'x', startDate: '2026-01-10', category: 'ASV', subType: 'WEB', complianceType: 'ASV' });
  let refused = await create();
  // A server with its request limit on answers 429 after a run this long: wait for the limit to pass.
  for (let i = 0; i < 7 && refused.status === 429; i++) {
    await page.waitForTimeout(10_000);
    refused = await create();
  }
  expect(refused.status === 400, `an ASV Web project answered ${refused.status}`);
});

await check('Import and approve all asks first, keeps what is told to, and leaves the rest out', async () => {
  const template = await wordTemplate();
  const upload = async (names) => {
    const zip = new JSZip();
    for (const name of names) zip.file(name, template);
    const file = path.join(folder, 'approve.zip');
    writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
    await page.goto(`${site}/dashboard/reports`);
    await page.getByRole('button', { name: /upload template/i }).first().click();
    await page.locator('input[type=file][accept=".zip"]').setInputFiles(file);
    await page.getByRole('button', { name: 'Import and approve all' }).click();
  };
  const dialog = page.getByRole('dialog', { name: 'Import and approve' });
  const confirm = dialog.getByRole('button', { name: 'Confirm import' });
  const active = async () => (await call('GET', '/reports/templates?category=ASV')).map((t) => t.name).sort();
  const run = async () => {
    await confirm.click();
    await page.getByText('Import complete', { exact: true }).waitFor({ timeout: 180_000 });
  };

  // Two files of one type: nothing can be confirmed until one of them is picked.
  await upload(['ASV/Executive-Report-first.docx', 'ASV/Executive-Report-second.docx']);
  expect(await confirm.isDisabled(), 'two templates of one type could be approved unasked');
  await dialog.getByLabel('What to do with ASV/Executive-Report-first.docx').selectOption('approve');
  await run();
  const one = await active();
  expect(one.length === 1, `active after the first import: ${one}`);

  // A newer file: keeping the existing one leaves it active.
  await upload(['ASV/Executive-Report-third.docx']);
  await dialog.getByRole('button', { name: 'Keep all existing' }).click();
  await run();
  expect(String(await active()) === String(one), `keeping existing changed the active template: ${await active()}`);

  // Replacing swaps it.
  await upload(['ASV/Executive-Report-fourth.docx']);
  await dialog.getByRole('button', { name: 'Replace all existing' }).click();
  await run();
  const after = await active();
  expect(after.length === 1 && after[0] !== one[0], `after replacing: ${after}`);
});

await check('Import Project takes only PMIS project files, and the two template uploads sit side by side', async () => {
  await openProjects();
  const other = path.join(folder, 'findings.zip');
  writeFileSync(other, 'not a project');
  await page.locator('input[type=file][accept=".pmisproject"]').setInputFiles(other);
  await page.getByText('Choose a PMIS project file (.pmisproject).').waitFor();
  expect(await page.getByRole('dialog').count() === 0, 'a passphrase was asked for a file that is not a project');
  const status = await page.evaluate(async () => {
    const csrf = decodeURIComponent((document.cookie.match(/(?:^|; )[^=;]*csrf[^=;]*=([^;]+)/i) || [])[1] || '');
    const body = new FormData();
    body.append('file', new Blob(['x']), 'project.zip');
    const response = await fetch('/api/projects/import', { method: 'POST', credentials: 'include', headers: { 'x-csrf-token': csrf }, body });
    return { status: response.status, text: await response.text() };
  });
  expect(status.status === 429 || (status.status === 400 && status.text.includes('.pmisproject')), `the server answered ${status.status} ${status.text.slice(0, 120)} to another kind of file`);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${site}/dashboard/reports`);
  await page.getByRole('button', { name: /upload template/i }).first().click();
  const single = await page.getByRole('heading', { name: 'Upload Report Template' }).boundingBox();
  const bulk = await page.getByRole('heading', { name: 'Bulk Upload (.zip)' }).boundingBox();
  expect(bulk.x > single.x + 300 && Math.abs(bulk.y - single.y) < 10, `single at ${JSON.stringify(single)}, bulk at ${JSON.stringify(bulk)}`);
  await page.screenshot({ path: path.join(folder, 'upload-side-by-side.png') });
});

await check('the bulk upload takes a dropped .zip, selects in one click and summarises the result', async () => {
  const zip = new JSZip();
  const template = await wordTemplate();
  for (const name of ['VAPT/Mobile.docx', 'unnamed.docx']) zip.file(name, template);
  const bytes = [...(await zip.generateAsync({ type: 'uint8array' }))];
  await page.goto(`${site}/dashboard/reports`);
  await page.getByRole('button', { name: /upload template/i }).first().click();
  const zone = page.locator('label', { hasText: 'Drop a .zip here' });
  const dropped = await page.evaluateHandle((data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(data)], 'dropped.zip', { type: 'application/zip' }));
    return transfer;
  }, bytes);
  await zone.dispatchEvent('drop', { dataTransfer: dropped });
  await page.getByText('dropped.zip').waitFor();
  await page.getByText('1 without types').waitFor();
  await page.getByRole('button', { name: 'Select none' }).click();
  expect(await page.getByRole('button', { name: 'Import 0 template(s)' }).isDisabled(), 'nothing selected can be imported');
  await page.getByRole('button', { name: 'Select all' }).click();
  await page.getByRole('button', { name: 'Show only those' }).click();
  const rows = page.getByRole('list', { name: 'Templates in the .zip' }).getByRole('listitem');
  expect(await rows.count() === 1, `filtered to ${await rows.count()} rows`);
  await page.screenshot({ path: path.join(folder, 'bulk-list.png'), fullPage: true });
  await page.getByRole('checkbox', { name: 'Import unnamed.docx' }).uncheck();
  await page.getByRole('button', { name: 'Import 1 template(s)' }).click();
  await page.getByText('1 saved as draft').waitFor({ timeout: 120_000 });
});

await check('Ctrl+K finds a project by application name, and Critical badges can be read', async () => {
  await openProjects();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search pages, projects and findings' }).fill('gatew');
  await page.getByRole('option', { name: /Gateway · Zenith Pay/ }).first().waitFor();
  await page.keyboard.press('Escape');
  await page.goto(`${site}/dashboard/vulnerabilities`);
  const badge = page.locator('tbody span', { hasText: /^Critical$/ }).first();
  await badge.waitFor();
  const [text, fill] = await badge.evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor]);
  expect(text === 'rgb(255, 255, 255)' && fill === 'rgb(192, 0, 0)', `Critical is ${text} on ${fill}`);
});

await check('typed work is not left behind without asking', async () => {
  await page.goto(`${site}/dashboard/projects/new`);
  const client = page.getByLabel('Client Name *');
  await client.click();
  await page.keyboard.type('half typed');
  await page.locator('aside a[href="/dashboard/reports"]').click();
  await page.getByText('Leave without saving?').waitFor();
  await page.getByRole('button', { name: 'Cancel' }).last().click();
  expect(new URL(page.url()).pathname === '/dashboard/projects/new', 'it left anyway');
  await page.locator('aside a[href="/dashboard/reports"]').click();
  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await page.waitForURL(/reports/);
});

await check('each menu entry is one Tab stop, and the menu can be skipped', async () => {
  await openProjects();
  await page.waitForTimeout(800);
  const stops = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate(() => document.activeElement.innerText.trim()));
  }
  expect(stops[0] === 'Skip to content', `first stop is ${stops[0]}`);
  expect(new Set(stops).size === stops.length, `repeated stops: ${stops}`);
});

await check('findings outside the scope are pointed out on the project and in the list', async () => {
  const made = await call('POST', '/projects', { name: 'Scoped', clientName: 'Fence Co', scope: 'https://app.fence.test', startDate: '2026-03-01', category: 'VAPT', subType: 'WEB', complianceType: 'VAPT' });
  const library = await call('GET', '/vulnerabilities');
  const vulnerability = (Array.isArray(library) ? library : library.items ?? library.data)[0];
  await call('POST', '/findings', { projectId: made.id, vulnId: vulnerability.id, affectedInstances: ['https://app.fence.test/login', 'https://other.fence.test/'] });
  await page.goto(`${site}/dashboard/projects/${made.id}`);
  const warning = page.getByRole('alert').filter({ hasText: 'do not match' });
  await warning.waitFor();
  expect((await warning.innerText()).includes('https://other.fence.test/') && !(await warning.innerText()).includes('app.fence.test/login'), await warning.innerText());
  await page.getByText('Outside scope').waitFor();
  await openProjects();
  await page.locator('.card-hover', { hasText: 'Scoped' }).getByText('Scope mismatch').waitFor();
});

await check('no field or label shares an id, and every linked label reaches a control', async () => {
  const bad = [];
  for (const where of ['projects', 'projects/new', `projects/${project}`, 'reports', 'vulnerabilities', 'users', 'profile', 'settings', 'cyberdigest']) {
    await page.goto(`${site}/dashboard/${where}`);
    await page.waitForTimeout(1500);
    bad.push(...(await page.evaluate(() => {
      const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
      return [...ids.filter((id, i) => ids.indexOf(id) !== i), ...[...document.querySelectorAll('label[for]')].filter((l) => !l.control).map((l) => `label "${l.innerText}" reaches nothing`)];
    })).map((x) => `${where}: ${x}`));
  }
  expect(bad.length === 0, bad.slice(0, 6).join(' | '));
});

await check('a page load refused for too many requests does not sign the user out', async () => {
  let refused = 0;
  const busy = (route) => (refused++ < 2 ? route.fulfill({ status: 429, body: '{}', contentType: 'application/json' }) : route.fallback());
  await page.route('**/api/auth/me', busy);
  await openProjects();
  expect(refused > 2 && new URL(page.url()).pathname === '/dashboard/projects', `at ${page.url()} after ${refused} asks`);
  await page.unroute('**/api/auth/me', busy);
});

await check('Approve all drafts in Browse Templates asks first, and leaves an invalid template a draft', async () => {
  const bad = new JSZip();
  const good = await JSZip.loadAsync(await wordTemplate());
  for (const name of Object.keys(good.files)) {
    if (!good.files[name].dir) bad.file(name, name === 'word/document.xml' ? (await good.files[name].async('string')).replace(/<w:tbl>[\s\S]*<\/w:tbl>/, '') : await good.files[name].async('nodebuffer'));
  }
  const zip = new JSZip();
  zip.file('VAPT/Web/zebra-good.docx', await wordTemplate());
  zip.file('PCI/SCR/zebra-bad.docx', await bad.generateAsync({ type: 'nodebuffer' }));
  const file = path.join(folder, 'drafts.zip');
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  await page.goto(`${site}/dashboard/reports`);
  await page.getByRole('button', { name: /upload template/i }).first().click();
  await page.locator('input[type=file][accept=".zip"]').setInputFiles(file);
  await page.getByRole('button', { name: 'Import 2 template(s)' }).click();
  await page.getByText('Import complete', { exact: true }).waitFor({ timeout: 120_000 });
  await page.goto(`${site}/dashboard/reports`);
  await page.getByRole('searchbox', { name: 'Search templates' }).fill('zebra');
  await page.getByRole('button', { name: 'Approve all drafts (2)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve drafts' });
  await dialog.waitFor();
  for (const select of await dialog.locator('select').all()) await select.selectOption('approve');
  await dialog.getByRole('button', { name: 'Approve 2' }).click();
  await page.getByRole('list', { name: 'Templates that stayed drafts' }).getByText('zebra-bad', { exact: false }).waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Approve all drafts (1)' }).waitFor();
  const stored = (await call('GET', '/reports/templates/all')).filter((t) => t.name.startsWith('zebra-'));
  expect(stored.find((t) => t.name === 'zebra-good')?.isActive === true && stored.find((t) => t.name === 'zebra-bad')?.isActive === false, JSON.stringify(stored.map((t) => [t.name, t.isActive])));
});

// Last: it ends the session.
await check('a session that has ended is left at once, even with typed text on screen', async () => {
  await page.goto(`${site}/dashboard/projects/new`);
  await page.getByLabel('Client Name *').click();
  await page.keyboard.type('unsaved and unattended');
  await page.context().clearCookies();
  await page.keyboard.press('Control+k');
  await page.waitForURL(/\/login/, { timeout: 15_000 });
});

await check('no script errors', async () => expect(errors.length === 0, errors.join(' | ')));

await browser.close();
if (failed.length) {
  console.log(`${failed.length} check(s) failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('Every shared feature answered');
