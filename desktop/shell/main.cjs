'use strict';
// The desktop window: starts the local services, signs in as the local Admin and shows the PMIS web interface.
const { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell } = require('electron');
const { spawn } = require('child_process');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const updates = require('./update.cjs');

const HOME = '/dashboard/projects';
// Modules the desktop edition does not offer. The user is Admin of their own machine, so hiding them is not a security control.
const HIDDEN = ['/dashboard/quiz', '/dashboard/retention', '/dashboard/users', '/dashboard/profile'];
const HIDE_CSS = [...HIDDEN, '/dashboard'].map((href) => `nav a[href="${href}"], aside a[href="${href}"]`).join(',') + '{display:none!important}';

// Only present in builds made after the maintainer created an update key (see README).
const keyFile = path.join(__dirname, 'update-key.pub');
// Windows only: a Linux package is upgraded with the system's package tools.
const updateKey = process.platform === 'win32' && existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : null;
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
    const options = { fetchImpl: fetch, allowInsecure: Boolean(updateApi) };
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
    win.setTitle(`PMIS: downloading ${update.version}`);
    const installer = path.join(app.getPath('temp'), update.file);
    await updates.download(update, installer, options);
    // The installer replaces files the services are using, so they stop first.
    const running = stack;
    stack = undefined;
    await running.stop();
    spawn(installer, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    app.exit(0);
  } finally {
    checking = false;
  }
}

const reportUpdateError = (error) => {
  console.error(error);
  if (applyUpdate) writeFileSync(path.join(dataDir, 'update-error.txt'), String(error.stack || error));
  win?.setTitle('PMIS');
};

const launch = async () => {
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

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    // On macOS the first menu belongs to the application.
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { id: 'backup', label: 'Back up…', click: run(backUp) },
        { id: 'restore', label: 'Restore…', click: run(restore) },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
  ]));
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, show: false, title: 'PMIS',
    // The spell checker would download its dictionaries from Google.
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  // The mouse's Back button.
  win.on('app-command', (_event, command) => {
    if (command === 'browser-backward' && win.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();
  });
  buildMenu();
  session.defaultSession.setSpellCheckerEnabled(false);
  await waitingPage('Starting PMIS…');
  await launch();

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

  // "Check for updates" on the About page also offers the desktop installer.
  session.defaultSession.webRequest.onCompleted({ urls: [`${stack.url}/api/update/check`] }, () => checkForUpdate().catch(reportUpdateError));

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
  app.on('window-all-closed', () => { if (!busy) quit(0); });
  app.on('before-quit', (event) => { if (busy || stack) { event.preventDefault(); if (!busy) quit(0); } });
  app.whenReady().then(async () => {
    mkdirSync(dataDir, { recursive: true });
    await createWindow();
    if (selfTest) { await runSelfTest(); await quit(0); return; }
    await checkForUpdate().catch(reportUpdateError);
  }).catch(async (error) => {
    if (selfTest) {
      mkdirSync(selfTest, { recursive: true });
      writeFileSync(path.join(selfTest, 'error.txt'), String(error.stack || error));
    } else {
      dialog.showErrorBox('PMIS could not start', String(error.message || error));
    }
    await quit(1);
  });
}
