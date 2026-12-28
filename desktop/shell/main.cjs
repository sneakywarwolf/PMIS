'use strict';
// The desktop window: starts the local services, signs in as the local Admin and shows the PMIS web interface.
const { app, BrowserWindow, dialog, safeStorage, session, shell } = require('electron');
const { spawn } = require('child_process');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const updates = require('./update.cjs');

const HOME = '/dashboard/projects';
// Modules the desktop edition does not offer. The user is Admin of their own machine, so hiding them is not a security control.
const HIDDEN = ['/dashboard/quiz', '/dashboard/retention'];
const HIDE_CSS = [...HIDDEN, '/dashboard'].map((href) => `nav a[href="${href}"], aside a[href="${href}"]`).join(',') + '{display:none!important}';

// Only present in builds made after the maintainer created an update key (see README).
const keyFile = path.join(__dirname, 'update-key.pub');
const updateKey = existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : null;
// For CI: another releases address, and installing without asking. Neither gets past the signature check.
const updateApi = process.env.PMIS_UPDATE_API;
const applyUpdate = process.argv.includes('--apply-update');

// --self-test=<folder>: open, sign in, save a screenshot of Projects there and quit. Used by CI on the installed app.
const selfTest = process.argv.find((a) => a.startsWith('--self-test='))?.slice('--self-test='.length);

const dataDir = process.env.PMIS_DATA_DIR
  || path.join(process.platform === 'win32' ? process.env.LOCALAPPDATA : app.getPath('appData'), 'PMIS');
const root = app.isPackaged ? path.join(process.resourcesPath, 'pmis') : path.join(__dirname, '..', '.build', 'stage');

let stack;
let win;

const protector = {
  encrypt(text) {
    // Linux without a secret store falls back to a fixed key, which protects nothing.
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('No secure credential storage is available on this system.');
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

const goHome = () => win.loadURL(stack.url + HOME);

async function guard(url) {
  const { origin, pathname } = new URL(url);
  if (origin !== stack.url) return;
  // An idle timeout or a sign-out lands on the login page: sign in again instead of showing it.
  if (pathname === '/login') await signIn().then(goHome);
  else if (pathname === '/dashboard' || HIDDEN.some((p) => pathname.startsWith(p))) await goHome();
}

let checking = false;
/** Looks for a newer signed release; installs it if the user agrees. */
async function checkForUpdate() {
  if (!updateKey || checking) return;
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

async function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, show: false, autoHideMenuBar: true, title: 'PMIS',
    // The spell checker would download its dictionaries from Google.
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  await win.loadURL('data:text/html,<body style="background:%230b1020;color:%23cbd5e1;font:16px sans-serif;display:grid;place-items:center;height:90vh">Starting PMIS…</body>');

  const { startStack } = await import(pathToFileURL(path.join(root, 'runtime', 'stack.mjs')).href);
  stack = await startStack({ root, dataDir, protector, version: app.getVersion(), onStatus: (s) => win.setTitle(`PMIS: ${s}`) });
  win.setTitle('PMIS');

  const contents = win.webContents;
  // Only PMIS itself loads in the window; web links open in the user's browser.
  contents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === stack.url) return;
    event.preventDefault();
    if (url.startsWith('https://')) shell.openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).origin === stack.url) contents.downloadURL(url);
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
  app.on('window-all-closed', () => quit(0));
  app.on('before-quit', (event) => { if (stack) { event.preventDefault(); quit(0); } });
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
