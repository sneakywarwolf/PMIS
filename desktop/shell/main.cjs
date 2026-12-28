'use strict';
// The desktop window: starts the local services, signs in as the local Admin and shows the PMIS web interface.
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, safeStorage, screen, session, shell } = require('electron');
const { spawn } = require('child_process');
const { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const updates = require('./update.cjs');
const install = require('./install.cjs');
const features = require('./features.cjs');
const { pickScreenColor } = require('./picker.cjs');

const HOME = '/dashboard/projects';
// Modules the desktop edition does not offer. The user is Admin of their own machine, so hiding them is not a security control.
const HIDDEN = ['/dashboard/quiz', '/dashboard/retention', '/dashboard/users', '/dashboard/profile'];
const HIDE_CSS = [...HIDDEN, '/dashboard'].map((href) => `nav a[href="${href}"], aside a[href="${href}"]`).join(',') + '{display:none!important}';

// Only present in builds made after the maintainer created an update key (see README).
const keyFile = path.join(__dirname, 'update-key.pub');
// How this copy was installed decides what it is updated with; a copy run from a source folder is not updated.
const updateTarget = install.updateTarget({ packaged: app.isPackaged });
const updateKey = updateTarget && existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : null;
// For CI: another releases address, and installing without asking. Neither gets past the signature check.
const updateApi = process.env.PMIS_UPDATE_API;
const applyUpdate = process.argv.includes('--apply-update');

// --self-test=<folder>: open, sign in, save a screenshot of Projects there and quit. Used by CI on the installed app.
const selfTest = process.argv.find((a) => a.startsWith('--self-test='))?.slice('--self-test='.length);

// Linux: ~/.local/share/PMIS, apart from the window's own cache in ~/.config.
// macOS: a sub-folder of the app's Application Support folder, apart from the window's cache.
const defaultDataDir = {
  win32: () => path.join(process.env.LOCALAPPDATA, 'PMIS'),
  darwin: () => path.join(app.getPath('userData'), 'data'),
  linux: () => path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share'), 'PMIS'),
}[process.platform];
const dataDir = process.env.PMIS_DATA_DIR || defaultDataDir();

// Outside KDE, use the Secret Service (GNOME Keyring and compatible). Electron otherwise falls back to a fixed key on desktops
// it does not recognise, which PMIS refuses.
if (process.platform === 'linux' && !/kde/i.test(process.env.XDG_CURRENT_DESKTOP || '') && !app.commandLine.hasSwitch('password-store')) {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}
const preferencesFile = path.join(dataDir, 'preferences.json');
const windowFile = path.join(dataDir, 'window.json');
const preferences = () => features.loadPreferences(preferencesFile);
const change = (patch) => { features.savePreferences(preferencesFile, { ...preferences(), ...patch }); buildMenu(); };
// Free space needed to install, and to safely write a report or an import.
const INSTALL_BYTES = 3 * 1024 ** 3;
const WORK_BYTES = 500 * 1024 ** 2;

const root = app.isPackaged ? path.join(process.resourcesPath, 'pmis') : path.join(__dirname, '..', '.build', 'stage');

let stack;
let win;

const protector = {
  encrypt(text) {
    // Linux without a secret store falls back to a fixed key, which protects nothing.
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('No secure credential storage is available. On Linux, install and unlock GNOME Keyring or KWallet.');
    }
    return safeStorage.encryptString(text);
  },
  decrypt: (buffer) => safeStorage.decryptString(buffer),
};

async function signIn() {
  const response = await session.defaultSession.fetch(`${stack.url}/api/auth/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: stack.username, password: stack.password }),
  });
  if (!response.ok) throw new Error(`Local sign-in failed (${response.status})`);
}

// History starts at Projects, so Back never returns to the waiting or sign-in pages.
const goHome = async () => {
  await win.loadURL(stack.url + HOME);
  win.webContents.navigationHistory.clear();
};

async function guard(url) {
  const { origin, pathname } = new URL(url);
  if (origin !== stack?.url) return;
  // An idle timeout or a sign-out lands on the login page: sign in again instead of showing it.
  if (pathname === '/login') await signIn().then(goHome);
  else if (pathname === '/dashboard' || HIDDEN.some((p) => pathname.startsWith(p))) await goHome();
}

let checking = false;
/** Looks for a newer signed release; installs it if the user agrees. */
async function checkForUpdate() {
  if (!updateKey || checking || busy) return;
  checking = true;
  try {
    const options = { fetchImpl: fetch, allowInsecure: Boolean(updateApi), target: updateTarget };
    const update = await updates.findUpdate({ ...options, current: app.getVersion(), publicKey: updateKey, ...(updateApi && { api: updateApi }) });
    if (!update) return;
    if (!applyUpdate) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'info', buttons: ['Install and restart', 'Later'], defaultId: 0, cancelId: 1,
        message: `PMIS ${update.version} is available`,
        detail: `You have ${app.getVersion()}. The database is backed up before it is upgraded.`,
      });
      if (response !== 0) return;
    }
    await assertSpace(app.getPath('temp'), INSTALL_BYTES, 'install the update');
    win.setTitle(`PMIS: downloading ${update.version}`);
    // A folder only this run uses, so nothing left there earlier is picked up.
    const folder = mkdtempSync(path.join(app.getPath('temp'), 'pmis-update-'));
    const installer = path.join(folder, update.file);
    await updates.download(update, installer, options);
    // A package installed as root is verified again by root, which needs the signed description beside it.
    const manifest = path.join(folder, updates.TARGETS[updateTarget].manifest);
    writeFileSync(manifest, update.signed.bytes);
    writeFileSync(`${manifest}.sig`, update.signed.signature);
    await runInstaller(installer, manifest);
  } finally {
    checking = false;
  }
}

async function assertSpace(folder, needed, what) {
  const free = await features.freeBytes(folder);
  if (free < needed) throw new Error(`Not enough disk space to ${what}: ${features.size(free)} free, ${features.size(needed)} needed.`);
}

async function runInstaller(installer, manifest) {
  // The installer replaces files the services are using, so they stop first.
  const running = stack;
  stack = undefined;
  await running.stop();
  try {
    await install.apply({
      target: updateTarget, installer, manifest, args: process.argv.slice(1),
      elevate: 'pkexec',
      beforeRestart: () => app.releaseSingleInstanceLock(),
    });
  } catch (error) {
    // Nothing was installed (for example the password prompt was cancelled): carry on with this version.
    await launch();
    await signIn();
    await goHome();
    throw error;
  }
  app.exit(0);
}

/** For a computer without internet: the three release files copied over by hand, checked like a downloaded update. */
async function installFromFile() {
  if (busy || !stack) return;
  if (!updateKey) {
    await dialog.showMessageBox(win, { type: 'info', message: 'Updates from a file are not available in this build', detail: 'It was built without the update key. Install the newer package instead.' });
    return;
  }
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: `Choose ${updates.TARGETS[updateTarget].manifest}`, filters: [{ name: 'PMIS update', extensions: ['json'] }], properties: ['openFile'] });
  if (canceled) return;
  const update = updates.readLocalUpdate(filePaths[0], { current: app.getVersion(), publicKey: updateKey, target: updateTarget });
  await assertSpace(app.getPath('temp'), INSTALL_BYTES, 'install the update');
  const { response } = await dialog.showMessageBox(win, {
    type: 'info', buttons: ['Install and restart', 'Cancel'], defaultId: 0, cancelId: 1,
    message: `Install PMIS ${update.version}?`, detail: `You have ${app.getVersion()}. The database is backed up before it is upgraded.`,
  });
  if (response === 0) await runInstaller(update.installer, filePaths[0]);
}

const reportUpdateError = (error) => {
  console.error(error);
  if (applyUpdate) writeFileSync(path.join(dataDir, 'update-error.txt'), String(error.stack || error));
  win?.setTitle('PMIS');
};

// The start in progress: closing waits for it, or the services it starts would be left running with nobody to stop them.
let launching = null;
const launch = () => (launching = start().finally(() => { launching = null; }));
const start = async () => {
  const { startStack } = await import(pathToFileURL(path.join(root, 'runtime', 'stack.mjs')).href);
  stack = await startStack({ root, dataDir, protector, version: app.getVersion(), onStatus: (s) => {
    win.setTitle(`PMIS: ${s}`);
    // Shown on the waiting page: the first start creates the database and takes the longest.
    win.webContents.executeJavaScript(`document.body.textContent = ${JSON.stringify(`${s}…`)}`).catch(() => {});
  } });
  win.setTitle('PMIS');
};
const waitingPage = (text) => win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(
  `<body style="background:#0b1020;color:#cbd5e1;font:16px sans-serif;display:grid;place-items:center;height:90vh">${text}</body>`)}`);

/** A small window for the backup passphrase. Resolves to null if it is closed. */
function askPassphrase(isNew) {
  return new Promise((resolve) => {
    const prompt = new BrowserWindow({
      parent: win, modal: true, width: 440, height: isNew ? 340 : 260, resizable: false, minimizable: false, maximizable: false, title: 'PMIS',
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, spellcheck: false, preload: path.join(__dirname, 'prompt-preload.cjs') },
    });
    prompt.removeMenu();
    let value = null;
    const receive = (event, passphrase) => {
      if (event.sender !== prompt.webContents || typeof passphrase !== 'string') return;
      value = passphrase;
      prompt.close();
    };
    ipcMain.on('passphrase', receive);
    prompt.on('closed', () => { ipcMain.removeListener('passphrase', receive); resolve(value); });
    prompt.loadFile(path.join(__dirname, 'prompt.html'), { hash: isNew ? 'new' : 'open' });
  });
}

/** Runs `work` with the services stopped, then starts them again, also when `work` fails. */
let busy = false;
async function offline(message, work) {
  busy = true;
  try {
    await waitingPage(message);
    const running = stack;
    stack = undefined;
    await running.stop();
    try {
      return await work(await import(pathToFileURL(path.join(root, 'runtime', 'backup.mjs')).href));
    } finally {
      await launch();
      await signIn();
      await goHome();
    }
  } finally {
    busy = false;
  }
}

const fileFilters = [{ name: 'PMIS backup', extensions: ['pmisbackup'] }];

async function backUp() {
  if (busy || !stack) return;
  const passphrase = await askPassphrase(true);
  if (passphrase === null) return;
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Back up PMIS', filters: fileFilters, defaultPath: path.join(app.getPath('documents'), `PMIS-${new Date().toISOString().slice(0, 10)}.pmisbackup`),
  });
  if (canceled) return;
  await assertSpace(path.dirname(filePath), await features.folderBytes(path.join(dataDir, 'pgdata')), 'back up');
  await offline('Backing up…', ({ createBackup }) => createBackup({ dataDir, target: filePath, passphrase, protector, version: app.getVersion() }));
  await dialog.showMessageBox(win, { type: 'info', message: 'Backup saved', detail: filePath });
}

async function restore() {
  if (busy || !stack) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: 'Restore PMIS', filters: fileFilters, properties: ['openFile'] });
  if (canceled) return;
  const passphrase = await askPassphrase(false);
  if (passphrase === null) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Restore', 'Cancel'], defaultId: 1, cancelId: 1,
    message: 'Replace all PMIS data with this backup?',
    detail: 'Projects, findings, templates, reports and settings are replaced. The current data is kept in the backups folder.',
  });
  if (response !== 0) return;
  const kept = await offline('Restoring…', ({ restoreBackup }) => restoreBackup({ dataDir, source: filePaths[0], passphrase, protector, version: app.getVersion() }));
  await dialog.showMessageBox(win, { type: 'info', message: 'Backup restored', detail: `The data it replaced is in ${kept}` });
}

const run = (action) => () => action().catch((error) => dialog.showErrorBox('PMIS', String(error.message || error)));

// ---- Automatic backup: runs when PMIS is closed and the chosen interval has passed -------------------------------------

async function setUpAutoBackup() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: 'Folder for automatic backups', properties: ['openDirectory', 'createDirectory'] });
  if (canceled) return false;
  const passphrase = await askPassphrase(true);
  if (passphrase === null) return false;
  const auto = preferences().autoBackup;
  // Kept so backups can run unattended, encrypted by the operating system for this user.
  change({ autoBackup: { ...auto, folder: filePaths[0], passphrase: protector.encrypt(passphrase).toString('base64') } });
  return true;
}

async function chooseFrequency(frequency) {
  const { autoBackup } = preferences();
  if (frequency !== 'off' && (!autoBackup.folder || !autoBackup.passphrase) && !(await setUpAutoBackup())) return buildMenu();
  change({ autoBackup: { ...preferences().autoBackup, frequency } });
  if (frequency !== 'off') {
    await dialog.showMessageBox(win, { type: 'info', message: `Automatic backup is ${frequency}`, detail: `It runs when you close PMIS. The newest 7 are kept in ${preferences().autoBackup.folder}` });
  }
}

/** Called with the services stopped. A failure is shown, and never keeps PMIS from closing. */
async function autoBackup() {
  const auto = preferences().autoBackup;
  try {
    if (!existsSync(auto.folder)) throw new Error(`The backup folder ${auto.folder} is not available.`);
    await assertSpace(auto.folder, await features.folderBytes(path.join(dataDir, 'pgdata')), 'back up');
    const { createBackup } = await import(pathToFileURL(path.join(root, 'runtime', 'backup.mjs')).href);
    const passphrase = protector.decrypt(Buffer.from(auto.passphrase, 'base64'));
    await createBackup({ dataDir, target: path.join(auto.folder, features.autoBackupName()), passphrase, protector, version: app.getVersion() });
    features.pruneBackups(auto.folder);
    change({ autoBackup: { ...auto, last: new Date().toISOString() } });
  } catch (error) {
    dialog.showErrorBox('Automatic backup failed', String(error.message || error));
  }
}

// ---- Closing ------------------------------------------------------------------------------------------------------------

const pendingUploads = new Set();
const working = () => pendingUploads.size > 0 || Boolean(stack?.busyJobs());
let closing = false;

async function requestQuit() {
  if (closing || busy) return;
  if (stack && await win.webContents.executeJavaScript('Boolean(window.pmisUnsaved?.())').catch(() => false)) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Keep PMIS open', 'Close without saving'], defaultId: 0, cancelId: 0,
      message: 'There are unsaved changes', detail: 'What you typed on this page will be lost.',
    });
    if (response !== 1) return;
  }
  if (working()) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Keep PMIS open', 'Close anyway'], defaultId: 0, cancelId: 0,
      message: 'A report or import is still running', detail: 'Closing now interrupts it, and you will have to start it again.',
    });
    if (response !== 1) return;
  }
  closing = true;
  await launching?.catch(() => {});
  const running = stack;
  stack = undefined;
  if (running && preferences().autoBackup.frequency !== 'off' && features.backupDue(preferences().autoBackup)) {
    await waitingPage('Backing up before closing…');
    await running.stop();
    await autoBackup();
  } else {
    await running?.stop();
  }
  app.exit(0);
}

// ---- Downloads and disk space -------------------------------------------------------------------------------------------

let lastSaved = '';
function onDownload(_event, item) {
  const { downloadDir, openAfterDownload } = preferences();
  if (downloadDir && existsSync(downloadDir)) item.setSavePath(features.uniquePath(downloadDir, item.getFilename()));
  item.once('done', (_e, state) => {
    if (state === 'completed') {
      lastSaved = item.getSavePath();
      win.webContents.send('saved', path.basename(lastSaved));
    }
    if (state === 'completed' && openAfterDownload && /\.(docx|xlsx)$/i.test(item.getSavePath())) shell.openPath(item.getSavePath());
  });
}

// Requests that write reports, templates, evidence or imported data.
const WRITES = /^\/api\/(reports\/(generate|templates)|findings\/|projects\/import|projects\/[^/]+\/(nmap-import|site-map)|vulnerabilities\/bulk-upload)/;
let spaceWarned = 0;

function watchRequests() {
  const urls = [`${stack.url}/api/*`];
  const { webRequest } = session.defaultSession;
  webRequest.onBeforeRequest({ urls }, (details, done) => {
    if (details.method !== 'POST' || !WRITES.test(new URL(details.url).pathname)) return done({});
    features.freeBytes(dataDir).then((free) => {
      if (free >= WORK_BYTES) {
        pendingUploads.add(details.id);
        return done({});
      }
      done({ cancel: true });
      if (Date.now() - spaceWarned > 5000) {
        spaceWarned = Date.now();
        dialog.showErrorBox('Disk space is low', `Only ${features.size(free)} is free. Free at least ${features.size(WORK_BYTES)}, then try again.`);
      }
    }, () => done({}));
  });
  webRequest.onCompleted({ urls }, (details) => {
    pendingUploads.delete(details.id);
    // "Check for updates" on the About page also offers the desktop installer.
    if (new URL(details.url).pathname === '/api/update/check') checkForUpdate().catch(reportUpdateError);
  });
  webRequest.onErrorOccurred({ urls }, (details) => pendingUploads.delete(details.id));
}

// ---- Health, storage and diagnostics ------------------------------------------------------------------------------------

async function showHealth() {
  if (busy || !stack) return;
  const health = stack.health();
  const [files, backups, database, free] = await Promise.all([
    features.folderBytes(path.join(dataDir, 'files')), features.folderBytes(path.join(dataDir, 'backups')),
    features.folderBytes(path.join(dataDir, 'pgdata')), features.freeBytes(dataDir),
  ]);
  const problems = [...health.problems, ...(free < INSTALL_BYTES ? [`Less than ${features.size(INSTALL_BYTES)} of disk space is free.`] : [])];
  await dialog.showMessageBox(win, {
    type: problems.length ? 'warning' : 'info',
    message: problems.length ? `${problems.length} problem(s) found` : 'No problems found',
    detail: [
      ...problems, ...(problems.length ? [''] : []),
      `Checked: ${health.tables} tables, ${health.rows} rows, ${health.files} stored files`,
      `Database: ${features.size(database)}`, `Reports, templates and evidence: ${features.size(files)}`,
      `Safety copies (backups folder): ${features.size(backups)}`, `Free disk space: ${features.size(free)}`, `Location: ${dataDir}`,
    ].join('\n'),
  });
}

async function exportDiagnostics() {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Export diagnostic log', defaultPath: path.join(app.getPath('documents'), `PMIS-diagnostics-${new Date().toISOString().slice(0, 10)}.txt`),
  });
  if (canceled) return;
  const logs = path.join(dataDir, 'logs');
  const sources = [...(existsSync(logs) ? readdirSync(logs).map((n) => path.join(logs, n)) : []), path.join(dataDir, 'pgdata.log')];
  const parts = [`PMIS ${app.getVersion()} on ${process.platform} ${process.arch}, ${process.getSystemVersion()}`,
    `Free disk space: ${features.size(await features.freeBytes(dataDir))}`];
  for (const file of sources) {
    if (!existsSync(file)) continue;
    // The end of each log is where a failure is.
    const data = readFileSync(file);
    parts.push(`\n===== ${path.basename(file)} (${statSync(file).mtime.toISOString()}) =====`, data.subarray(Math.max(0, data.length - 300 * 1024)).toString('utf8'));
  }
  writeFileSync(filePath, features.redact(parts.join('\n'), app.getPath('home')));
  await dialog.showMessageBox(win, { type: 'info', message: 'Diagnostic log saved', detail: `${filePath}\n\nE-mail addresses, passwords and tokens were removed. Client names may remain: read it before you send it.` });
}

// ---- Menu ----------------------------------------------------------------------------------------------------------------


const SHORTCUTS = ['Ctrl+K  Search pages, projects and findings', 'Ctrl+F  Find on this page', 'Ctrl+S  Save', 'Ctrl+Shift+N  New project',
  'Ctrl+R  Reports', 'Alt+Left  Back', 'Ctrl++ / Ctrl+- / Ctrl+0  Zoom', '', 'You can also drag files onto a page that uploads them.'].join('\n');

function buildMenu() {
  const { autoBackup: auto, downloadDir, openAfterDownload } = preferences();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    // On macOS the first menu belongs to the application.
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { id: 'backup', label: 'Back up…', click: run(backUp) },
        { id: 'restore', label: 'Restore…', click: run(restore) },
        { type: 'separator' },
        ...(process.platform !== 'darwin' ? [{ id: 'offline-update', label: 'Install update from file…', click: run(installFromFile) }] : []),
        { role: 'quit' },
      ],
    },
    {
      label: 'Preferences',
      submenu: [
        {
          label: 'Automatic backup',
          submenu: [['off', 'Off (back up by hand)'], ['daily', 'Daily'], ['weekly', 'Weekly']].map(([id, label]) => (
            { id: `auto-${id}`, label, type: 'radio', checked: auto.frequency === id, click: run(() => chooseFrequency(id)) })),
        },
        { label: 'Automatic backup folder and passphrase…', click: run(setUpAutoBackup) },
        { type: 'separator' },
        {
          label: 'Save downloads to',
          submenu: [
            { label: 'Ask each time', type: 'radio', checked: !downloadDir, click: () => change({ downloadDir: '' }) },
            {
              id: 'download-folder', label: downloadDir || 'Choose a folder…', type: 'radio', checked: Boolean(downloadDir),
              click: run(async () => {
                const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
                if (canceled) return buildMenu();
                change({ downloadDir: filePaths[0] });
              }),
            },
          ],
        },
        { id: 'open-after', label: 'Open reports after saving', type: 'checkbox', checked: openAfterDownload, click: (item) => change({ openAfterDownload: item.checked }) },
      ],
    },
    { role: 'editMenu' },
    // No Reload here: it would drop what is typed into a form.
    { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    {
      label: 'Help',
      submenu: [
        { id: 'health', label: 'Database health and storage…', click: run(showHealth) },
        { id: 'diagnostics', label: 'Export diagnostic log…', click: run(exportDiagnostics) },
        { label: 'Keyboard shortcuts', click: () => dialog.showMessageBox(win, { type: 'info', message: 'Keyboard shortcuts', detail: SHORTCUTS }) },
        { label: 'Repair PMIS…', click: () => dialog.showMessageBox(win, { type: 'info', message: 'Repairing PMIS', detail: install.repairHelp(updateTarget) }) },
      ],
    },
  ]));
}

function restoredWindow() {
  let saved;
  try { saved = JSON.parse(readFileSync(windowFile, 'utf8')); } catch { return { bounds: { width: 1400, height: 900 }, maximized: false }; }
  const usable = features.onScreen(saved.bounds, screen.getAllDisplays());
  return { bounds: usable ? saved.bounds : { width: 1400, height: 900 }, maximized: Boolean(saved.maximized) };
}

async function createWindow() {
  const last = restoredWindow();
  win = new BrowserWindow({
    ...last.bounds, show: false, title: 'PMIS',
    // The spell checker would download its dictionaries from Google.
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, spellcheck: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  win.once('ready-to-show', () => {
    if (last.maximized) win.maximize();
    win.show();
  });
  win.on('close', (event) => {
    writeFileSync(windowFile, JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
    event.preventDefault();
    run(requestQuit)();
  });
  // The mouse's Back button.
  win.on('app-command', (_event, command) => {
    if (command === 'browser-backward' && win.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();
  });
  // What the page may ask of the shell, and only the PMIS page in this window.
  const fromPmis = (channel, work) => ipcMain.handle(channel, (event) => {
    if (event.sender !== win.webContents || new URL(event.senderFrame.url).origin !== stack?.url) return null;
    return work();
  });
  // The colour of the pixel the user clicks. The page never sees the screen image.
  fromPmis('pick-color', () => pickScreenColor({ BrowserWindow, desktopCapturer, ipcMain, screen }, __dirname));
  fromPmis('show-saved', () => { if (lastSaved && existsSync(lastSaved)) shell.showItemInFolder(lastSaved); });
  fromPmis('backup-status', () => preferences().autoBackup.frequency !== 'off');
  // The same dialogs as Preferences > Automatic backup: nothing is chosen by the page.
  fromPmis('set-up-backup', () => chooseFrequency('daily'));
  buildMenu();
  session.defaultSession.setSpellCheckerEnabled(false);
  await waitingPage('Starting PMIS…');
  await launch();
  if (closing) return;

  const contents = win.webContents;
  // Only PMIS itself loads in the window; web links open in the user's browser.
  contents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === stack?.url) return;
    event.preventDefault();
    if (url.startsWith('https://')) shell.openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).origin === stack?.url) contents.downloadURL(url);
    else if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  const onNavigate = (_event, url) => guard(url).catch((e) => console.error(e));
  contents.on('did-navigate', (event, url) => { contents.insertCSS(HIDE_CSS); onNavigate(event, url); });
  contents.on('did-navigate-in-page', onNavigate);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'clipboard-sanitized-write'));

  session.defaultSession.on('will-download', onDownload);
  watchRequests();

  await signIn();
  await goHome();
}

async function runSelfTest() {
  mkdirSync(selfTest, { recursive: true });
  await new Promise((r) => setTimeout(r, 5000));
  const url = win.webContents.getURL();
  const text = await win.webContents.executeJavaScript('document.body.innerText');
  writeFileSync(path.join(selfTest, 'projects.png'), (await win.webContents.capturePage()).toPNG());
  writeFileSync(path.join(selfTest, 'result.json'), JSON.stringify({ url, text: text.slice(0, 2000) }, null, 2));
  if (!url.endsWith(HOME) || !/Projects/.test(text)) throw new Error(`Self test: unexpected page ${url}`);
}

async function quit(code) {
  const running = stack;
  stack = undefined;
  await running?.stop();
  app.exit(code);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => { if (!busy && !closing) quit(0); });
  app.on('before-quit', (event) => { if (busy || stack || launching) { event.preventDefault(); run(requestQuit)(); } });
  app.whenReady().then(async () => {
    mkdirSync(dataDir, { recursive: true });
    await createWindow();
    if (closing) return;
    if (selfTest) { await runSelfTest(); await quit(0); return; }
    await checkForUpdate().catch(reportUpdateError);
  }).catch(async (error) => {
    if (closing) return; // Closed while starting: requestQuit stops what was started.
    if (selfTest) {
      mkdirSync(selfTest, { recursive: true });
      writeFileSync(path.join(selfTest, 'error.txt'), String(error.stack || error));
    } else {
      dialog.showErrorBox('PMIS could not start', String(error.message || error));
    }
    await quit(1);
  });
}
