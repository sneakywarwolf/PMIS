// node test/ui.mjs <installed PMIS program> <empty folder> [extra arguments]
// Drives the installed app through the desktop features. The same list runs on every system the edition ships for, so a
// feature that works on one and not on another fails the build there.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { _electron } from 'playwright-core';
import { wordTemplate } from './scenario.mjs';

const [program, folder, ...args] = process.argv.slice(2);
if (!program || !folder) throw new Error('Give the program and an empty folder');
const dataDir = path.join(folder, 'data');
const downloads = path.join(folder, 'downloads');
const shots = path.join(folder, 'shots');
for (const dir of [dataDir, downloads, shots]) mkdirSync(dir, { recursive: true });
// Downloads go to a folder of their own, so that no "Save as" window waits for an answer.
writeFileSync(path.join(dataDir, 'preferences.json'), JSON.stringify({ downloadDir: downloads }));

const app = await _electron.launch({ executablePath: program, args, env: { ...process.env, PMIS_DATA_DIR: dataDir }, timeout: 120_000 });
const win = await app.firstWindow();
const pageErrors = [];
win.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 200)));
win.setDefaultTimeout(30_000);

/** Where the app is when a step fails: what its window says, and the end of its logs. */
async function diagnose() {
  const window = await Promise.race([
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => `${w.getTitle()} | ${w.webContents.getURL().slice(0, 80)}`)),
    new Promise((r) => setTimeout(() => r('the main process did not answer in 10 s'), 10_000)),
  ]).catch((e) => e.message);
  console.log('      windows:', JSON.stringify(window));
  const logs = [path.join(dataDir, 'pgdata.log'), path.join(dataDir, 'logs', 'api.log'), path.join(dataDir, 'logs', 'web.log')];
  for (const file of logs.filter((f) => existsSync(f))) {
    console.log(`      --- ${path.basename(file)}\n${readFileSync(file, 'utf8').split('\n').slice(-12).join('\n')}`);
  }
  console.log('      data folder:', readdirSync(dataDir).join(' '));
}

const failed = [];
async function check(name, work) {
  try {
    await work();
    console.log(`ok    ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`FAIL  ${name}: ${error.message.split('\n')[0].slice(0, 300)}`);
    await diagnose().catch((e) => console.log('      no diagnostics:', e.message));
    await win.screenshot({ path: path.join(shots, `${failed.length}.png`), timeout: 10_000 }).catch(() => {});
    await win.keyboard.press('Escape').catch(() => {});
  }
}
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const nav = async (label) => { await win.locator('nav a', { hasText: label }).click(); await win.waitForTimeout(800); };
const until = async (condition, message, seconds = 30) => {
  for (let i = 0; i < seconds * 4; i++) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(message);
};

await win.waitForURL(/dashboard\/projects/, { timeout: 180_000 });
await win.waitForTimeout(2000);

// The system's own file and message windows cannot be driven: answer them from here and keep what they said.
await app.evaluate(({ dialog }) => {
  globalThis.said = [];
  globalThis.answer = 0;
  dialog.showMessageBox = async (...a) => { globalThis.said.push(a.at(-1)); return { response: globalThis.answer }; };
  dialog.showErrorBox = (title, content) => { globalThis.said.push({ message: `${title}: ${content}` }); };
});
const said = () => app.evaluate(() => globalThis.said.map((s) => s.message));
const menu = (id) => app.evaluate(({ Menu }, item) => { Menu.getApplicationMenu().getMenuItemById(item).click(); }, id);

await check('pages offered, and those left out', async () => {
  const links = (await win.locator('nav a:visible').allInnerTexts()).map((t) => t.trim());
  for (const label of ['Projects', 'Reports', 'Vulnerabilities', 'Cyberdigest', 'Report Contacts', 'Settings', 'About']) expect(links.includes(label), `${label} is missing`);
  for (const label of ['Dashboard', 'Quiz', 'Retention', 'Users']) expect(!links.includes(label), `${label} is offered`);
});

await check('no Logout, and a Back button', async () => {
  const account = win.locator('header button, main button').filter({ has: win.locator('svg.lucide-circle-user, svg.lucide-user-circle') }).first();
  await account.click();
  await win.locator('text=My Profile').waitFor();
  expect(await win.locator('text=Logout').count() === 0, 'Logout is offered');
  // A layer behind the open menu closes it: click where the button is, through that layer.
  const at = await account.boundingBox();
  await win.mouse.click(at.x + 5, at.y + 5);
  await win.locator('text=My Profile').waitFor({ state: 'hidden' });
  expect(await win.getByRole('button', { name: 'Back to the previous page' }).count() === 1, 'no Back button');
});

await check('first-run checklist', async () => {
  await nav('Projects');
  await until(async () => await win.locator('section[aria-label="Set up PMIS"] li').count() === 3, 'the checklist is missing');
});

let project;
await check('project with a finding and a PoC image, exported encrypted and imported', async () => {
  const result = await win.evaluate(async () => {
    const csrf = () => decodeURIComponent((document.cookie.match(/(?:^|; )[^=;]*csrf[^=;]*=([^;]+)/i) || [])[1] || '');
    const call = async (method, url, body) => {
      const form = body instanceof FormData;
      const r = await fetch(`/api${url}`, { method, credentials: 'include', headers: { ...(!form && body && { 'content-type': 'application/json' }), 'x-csrf-token': csrf() }, body: form ? body : body && JSON.stringify(body) });
      if (!r.ok) throw new Error(`${method} ${url} answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return (r.headers.get('content-type') || '').includes('json') ? r.json() : r.arrayBuffer();
    };
    const p = await call('POST', '/projects', { name: 'Portal', clientName: 'Acme Bank', scope: 'https://acme.test', startDate: '2026-01-05', category: 'VAPT', subType: 'WEB', complianceType: 'VAPT' });
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 20;
    canvas.getContext('2d').fillRect(0, 0, 10, 10);
    const image = new FormData();
    image.append('file', await new Promise((done) => canvas.toBlob(done, 'image/png')), 'poc.png');
    const { path: stored } = await call('POST', '/findings/upload-poc-image', image);
    const library = await call('GET', '/vulnerabilities');
    const vulnerability = (Array.isArray(library) ? library : library.items ?? library.data)[0];
    const finding = await call('POST', '/findings', { projectId: p.id, vulnId: vulnerability.id, testerNotes: 'zebra-marker' });
    await call('POST', `/findings/${finding.id}/poc-steps`, { stepNo: 1, description: 'Send the payload', imagePaths: [stored] });
    const file = await call('POST', `/projects/${p.id}/export`, { passphrase: 'a long passphrase' });
    const upload = new FormData();
    upload.append('file', new Blob([file]), 'x.pmisproject');
    upload.append('passphrase', 'a long passphrase');
    const imported = await call('POST', '/projects/import', upload);
    return { id: p.id, imported, clear: new TextDecoder().decode(file).includes('Acme Bank') };
  });
  project = result.id;
  expect(result.imported.findings === 1 && result.imported.images === 1, `imported ${JSON.stringify(result.imported)}`);
  expect(!result.clear, 'the encrypted file holds readable text');
});

await check('Export and Import buttons', async () => {
  await nav('Reports');
  await nav('Projects');
  expect(await win.getByRole('button', { name: 'Import Project' }).count() === 1, 'no Import Project button');
  await win.locator('main a', { hasText: 'View' }).first().click().catch(() => win.locator('text=View').first().click());
  await win.getByRole('button', { name: 'Export' }).waitFor();
});

await check('pinned and recent projects', async () => {
  await nav('Projects');
  await win.locator('[aria-label="Pinned and recent projects"]').waitFor();
});

await check('Ctrl+K finds a finding', async () => {
  await win.keyboard.press('Control+k');
  await win.locator('[role=combobox]').fill('zebra-marker');
  await win.locator('[role=option]', { hasText: 'finding' }).first().waitFor();
  await win.keyboard.press('Escape');
});

await check('keyboard shortcuts', async () => {
  await win.keyboard.press('Control+Shift+N');
  await win.waitForURL(/projects\/new/);
  await win.keyboard.press('Alt+ArrowLeft');
  await until(() => !win.url().includes('/projects/new'), 'Alt+Left did not go back');
});

await check('unsaved changes are noticed', async () => {
  await nav('Report Contacts');
  const box = win.locator('form input').first();
  await box.waitFor();
  await win.waitForTimeout(1000);
  await box.click();
  await box.pressSequentially('x');
  await nav('Reports');
  await win.locator('text=Leave without saving?').waitFor();
  await win.getByRole('button', { name: 'Leave' }).click();
  await win.waitForURL(/\/reports/);
});

await check('template .zip import shows how far it is, and that it has finished', async () => {
  const names = ['PCI', 'VAPT', 'CERT-IN', 'NPCI'].flatMap((c) => ['Web', 'API', 'Mobile', 'Thick Client', 'Network', 'SCR'].map((t) => `${c}/${t}.docx`));
  const template = await wordTemplate();
  const zip = new JSZip();
  for (const name of names) zip.file(name, template);
  const file = path.join(folder, 'templates.zip');
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  await nav('Reports');
  await win.getByRole('button', { name: /upload template/i }).first().click();
  await win.locator('input[type=file][accept=".zip"]').setInputFiles(file);
  await win.getByRole('button', { name: `Import ${names.length} template(s)` }).click();
  await win.getByText('Import complete', { exact: true }).waitFor({ timeout: 180_000 });
  const done = await win.getByRole('progressbar', { name: 'Templates imported' }).getAttribute('aria-valuenow');
  expect(done === String(names.length), `the bar ends at ${done}`);
});

await check('Cyberdigest without the verification tab', async () => {
  await nav('Cyberdigest');
  await win.waitForTimeout(1500);
  expect(await win.locator('text=/verification & source health/i').count() === 0, 'the tab is shown');
});

await check('settings: severity colours, screen picker, nothing that does not apply', async () => {
  await nav('Settings');
  for (const tab of ['Notifications', 'RBAC', 'System', 'Easter Egg']) expect(await win.locator('button:visible').filter({ hasText: new RegExp(`^\\s*${tab}\\s*$`) }).count() === 0, `${tab} is offered`);
  await win.getByRole('button', { name: 'Workflow' }).click();
  await win.locator('text=Severity Labels & Colors').waitFor();
  const colours = await win.locator('input[type=color]').evaluateAll((all) => all.map((x) => x.value));
  expect(colours.join() === '#c00000,#ff0000,#ffc000,#ffff00,#92d050', `default colours are ${colours}`);
  expect(await win.locator('text=Retention & Deletion').count() === 0, 'retention periods are shown');
  const picker = win.getByRole('button', { name: 'Pick the Critical colour from the screen' });
  await picker.waitFor();
  const opened = app.waitForEvent('window', { predicate: (w) => w.url().includes('picker.html') });
  await picker.click();
  const overlay = await opened;
  await overlay.waitForFunction(() => document.querySelector('canvas').width > 300);
  await overlay.keyboard.press('Escape').catch(() => {});
  await until(() => app.windows().length === 1, 'the picker did not close');
});

await check('a saved file offers Show in folder', async () => {
  await win.evaluate(() => {
    const a = Object.assign(document.createElement('a'), { href: '/api/findings/import/sample', download: 'sample.csv' });
    document.body.appendChild(a);
    a.click();
  });
  await win.locator('[role=status]', { hasText: 'Show in folder' }).waitFor();
  expect(readdirSync(downloads).length === 1, 'the file is not in the download folder');
});

/**
 * Starts PMIS again while it is open, as the file manager or the taskbar does. NO_CLEANUP: without FUSE, as in CI, an
 * AppImage unpacks into one folder, and a second start would delete it from under the first when it ends.
 */
const openAgain = (argument) => spawn(program, [...args, argument], { env: { ...process.env, PMIS_DATA_DIR: dataDir, NO_CLEANUP: '1' }, stdio: 'ignore' });

await check('right-click menu with English spelling suggestions, without any download', async () => {
  await app.evaluate(({ Menu }) => {
    const build = Menu.buildFromTemplate;
    Menu.buildFromTemplate = (template) => Object.assign(build.call(Menu, template), { popup: () => { globalThis.context = template.map((i) => i.label ?? i.role ?? i.type); } });
  });
  await win.evaluate(() => {
    const box = Object.assign(document.createElement('textarea'), { id: 'spelling', spellcheck: true, lang: 'en' });
    box.style.cssText = 'position:fixed;left:40%;top:40%;width:300px;height:80px;z-index:999;font-size:24px;color:#000;background:#fff';
    document.body.appendChild(box);
  });
  const box = win.locator('#spelling');
  await box.click();
  await win.keyboard.type('recieve ', { delay: 30 });
  const labels = () => app.evaluate(() => globalThis.context ?? []);
  // The dictionary loads in the background on the first use.
  await until(async () => {
    await box.click({ button: 'right', position: { x: 25, y: 18 } });
    await win.waitForTimeout(500);
    return (await labels()).includes('receive');
  }, `the menu offered ${JSON.stringify(await labels())}`, 30);
  expect((await labels()).includes('paste'), 'no Paste');
  await box.evaluate((e) => e.remove());
});

await check('recent projects go to the taskbar', async () => {
  if (process.platform !== 'win32') return;
  await app.evaluate(({ app: electron }) => {
    const set = electron.setJumpList.bind(electron);
    electron.setJumpList = (list) => { globalThis.jump = { list, result: set(list) }; return globalThis.jump.result; };
  });
  await nav('Projects');
  await win.locator('main a', { hasText: 'View' }).first().click().catch(() => win.locator('text=View').first().click());
  await until(async () => await app.evaluate(() => globalThis.jump?.list[0]?.items.length > 0), 'no jump list');
  const jump = await app.evaluate(() => globalThis.jump);
  expect(jump.result === 'ok', `Windows answered ${jump.result}`);
});

await check('a project opened from the taskbar', async () => {
  await nav('Projects');
  openAgain(`--open-project=${project}`);
  await win.waitForURL((url) => url.pathname.endsWith(project), { timeout: 60_000 });
});

await check('a .pmisproject file opened from outside is offered for import', async () => {
  const bytes = await win.evaluate(async (id) => {
    const csrf = () => decodeURIComponent((document.cookie.match(/(?:^|; )[^=;]*csrf[^=;]*=([^;]+)/i) || [])[1] || '');
    const r = await fetch(`/api/projects/${id}/export`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() }, body: JSON.stringify({ passphrase: '' }) });
    return Array.from(new Uint8Array(await r.arrayBuffer()));
  }, project);
  const file = path.join(folder, 'opened.pmisproject');
  writeFileSync(file, Buffer.from(bytes));
  await nav('Reports');
  openAgain(file);
  const dialog = win.getByRole('dialog');
  await dialog.getByText('opened.pmisproject').waitFor({ timeout: 60_000 });
  const answered = win.waitForResponse((r) => r.url().endsWith('/api/projects/import'));
  await dialog.getByRole('button', { name: 'Import' }).click();
  const response = await answered;
  expect(response.ok(), `the import answered ${response.status()}: ${(await response.text()).slice(0, 200)}`);
  await win.waitForURL((url) => /projects\/[a-z0-9]+$/.test(url.pathname));
});

await check('About offers when to update, and shows how far a download has got', async () => {
  await nav('About');
  await win.getByRole('heading', { name: 'About' }).waitFor();
  const send = (state) => app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('update-changed', s), state);
  const none = { available: null, pending: null, progress: null, error: null };
  await send({ ...none, available: '9.9.9' });
  await win.getByText('Version 9.9.9 is available.').waitFor();
  await win.getByRole('button', { name: 'Update now' }).waitFor();
  await win.getByRole('button', { name: 'More update options' }).click();
  await win.getByRole('menuitem', { name: 'Download now, install when I close PMIS' }).waitFor();
  await win.getByRole('menuitem', { name: 'Schedule…' }).click();
  await win.getByRole('button', { name: 'Schedule update' }).waitFor();
  await send({ ...none, pending: { version: '9.9.9', mode: 'close' } });
  await win.getByText('It installs when you close PMIS.').waitFor();
  await win.getByRole('button', { name: 'More update options' }).click();
  await win.getByRole('menuitem', { name: 'Cancel the waiting update' }).waitFor();
  await win.keyboard.press('Escape');
  await send({ ...none, available: '9.9.9', progress: { version: '9.9.9', percent: 61 } });
  await win.getByText('Downloading version 9.9.9: 61%').waitFor();
  expect(await win.getByRole('progressbar', { name: 'Update download' }).getAttribute('aria-valuenow') === '61', 'the bar is not at 61');
  await send(none);
  await win.getByRole('progressbar', { name: 'Update download' }).waitFor({ state: 'detached' });
});

await check('one user: no role, no Team Lead filter, no role colours, and the name follows Report Contacts', async () => {
  await nav('Projects');
  expect(await win.getByLabel('Filter by Team Lead').count() === 0, 'the Team Lead filter is there');
  expect(await win.getByText('Administrator', { exact: true }).count() === 0, 'a role is shown');
  await nav('Settings');
  await win.getByRole('heading', { name: 'Branding', exact: true }).waitFor();
  expect(!(await win.getByLabel('TESTER colour').isVisible().catch(() => false)), 'role colours are offered');
  await nav('Report Contacts');
  const name = win.getByRole('group', { name: 'Tester (you)' }).getByLabel('Full name');
  await name.fill('Priya Raman');
  await win.getByRole('button', { name: /^Save/ }).click();
  await win.locator('aside').getByText('Priya Raman').waitFor();
});

await check('the menu says when the data was last backed up, and the window has a smallest size', async () => {
  await win.getByText(/^Last backup: /).waitFor();
  const [minimum] = await app.evaluate(({ BrowserWindow }) => [BrowserWindow.getAllWindows()[0].getMinimumSize()]);
  expect(minimum[0] >= 800 && minimum[1] >= 500, `smallest size ${minimum}`);
});

await check('menus', async () => {
  const ids = await app.evaluate(({ Menu }) => ['backup', 'restore', 'offline-update', 'health', 'diagnostics', 'auto-daily', 'auto-weekly', 'open-after', 'download-folder'].filter((id) => !Menu.getApplicationMenu().getMenuItemById(id)));
  expect(ids.length === 0, `missing menu entries: ${ids}`);
});

await check('database health', async () => {
  await menu('health');
  await until(async () => (await said()).some((m) => m === 'No problems found'), `it said ${JSON.stringify(await said())}`, 60);
});

const passphraseFor = async (id) => {
  const opened = app.waitForEvent('window', { predicate: (w) => w.url().includes('prompt.html') });
  await menu(id);
  const prompt = await opened;
  // Its script sets the text and takes over the form: typing before that would submit the bare page.
  await prompt.waitForFunction(() => document.getElementById('message')?.textContent);
  await prompt.locator('#one').fill('a long backup passphrase');
  if (await prompt.locator('#two').isVisible()) await prompt.locator('#two').fill('a long backup passphrase');
  await prompt.getByRole('button', { name: 'Continue' }).click().catch(() => {});
};

await check('backup, then restore', async () => {
  const file = path.join(folder, 'test.pmisbackup');
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, file);
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()[0];
    const bar = main.setProgressBar.bind(main);
    globalThis.bar = [];
    main.setProgressBar = (value, options) => { globalThis.bar.push(value); bar(value, options); };
  });
  await passphraseFor('backup');
  await until(async () => (await said()).includes('Backup saved'), `it said ${JSON.stringify(await said())}`, 180);
  expect(existsSync(file), 'no backup file');
  const bar = await app.evaluate(() => globalThis.bar);
  expect(bar.includes(2) && bar.at(-1) === -1, `the progress bar was ${JSON.stringify(bar)}`);
  // Opened from outside, a backup goes through the same questions as Restore; closing the first leaves the data alone.
  const asked = app.waitForEvent('window', { predicate: (w) => w.url().includes('prompt.html'), timeout: 60_000 });
  openAgain(file);
  await (await asked).close();
  // Three times over: a stall here has been seen once on Windows, not every time.
  for (let round = 1; round <= 3; round++) {
    const before = (await said()).filter((m) => m === 'Backup restored').length;
    const started = Date.now();
    await passphraseFor('restore');
    await until(async () => (await said()).filter((m) => m === 'Backup restored').length > before, `restore ${round} of 3 did not finish; it said ${JSON.stringify(await said())}`, 300);
    console.log(`      restore ${round} of 3 took ${Math.round((Date.now() - started) / 1000)} s`);
    await win.waitForURL(/dashboard\/projects/);
  }
  const retried = readFileSync(path.join(dataDir, 'pgdata.log'), 'utf8').split('\n').filter((l) => /^PMIS:|icacls|:\((I|OI|CI|F|M|R)/.test(l.trim()));
  if (retried.length) console.log(`      the database needed more than one start:\n      ${retried.join('\n      ')}`);
  const kept = await win.evaluate((id) => fetch(`/api/projects/${id}`, { credentials: 'include' }).then((r) => r.status), project);
  expect(kept === 200, 'the project is not there after the restore');
});

await check('no script errors', async () => expect(pageErrors.length === 0, pageErrors.join(' | ')));

await app.close().catch(() => {});
if (failed.length) {
  console.log(`${failed.length} check(s) failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('Every desktop feature answered');
process.exit(0);
