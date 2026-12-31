'use strict';
// The desktop window: starts the local services, signs in as the local Admin and shows the PMIS web interface.
const { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, safeStorage, screen, session, shell } = require('electron');
const { spawn } = require('child_process');
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const updates = require('./update.cjs');
const install = require('./install.cjs');
const features = require('./features.cjs');
const pending = require('./pending.cjs');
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
// With it, CI takes the other route: download, close, and let the update go in without PMIS starting again.
const applyOnClose = process.argv.includes('--on-close');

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
const pendingDir = path.join(dataDir, 'updates');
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
// What About shows: the newer signed release found, the one waiting to be installed, and a download in progress.
const offer = { available: null, pending: null, progress: null, error: null };
let found = null;
const waitingUpdate = () => (updateKey ? pending.read(pendingDir, { current: app.getVersion(), publicKey: updateKey, target: updateTarget }) : null);
const publicState = () => ({ ...offer, pending: offer.pending && { version: offer.pending.version, mode: offer.pending.mode, at: offer.pending.at } });
function announce(patch) {
  Object.assign(offer, patch);
  if (!win.isDestroyed()) win.webContents.send('update-changed', publicState());
}
const updateOptions = () => ({ fetchImpl: fetch, allowInsecure: Boolean(updateApi), target: updateTarget });

/** Looks for a newer signed release. With `ask`, offers it in a dialog; About has its own buttons. */
async function checkForUpdate({ ask }) {
  if (!updateKey || checking || busy) return;
  checking = true;
  let choice = null;
  try {
    found = await updates.findUpdate({ ...updateOptions(), current: app.getVersion(), publicKey: updateKey, ...(updateApi && { api: updateApi }) });
    announce({ available: found?.version ?? null, error: null });
    if (!found) return;
    if (applyUpdate) choice = applyOnClose ? 'close' : 'now';
    else if (ask && offer.pending?.version !== found.version) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'info', buttons: ['Update now', 'Install when I close PMIS', 'Later'], defaultId: 0, cancelId: 2,
        message: `PMIS ${found.version} is available`,
        detail: `You have ${app.getVersion()}. The database is backed up before it is upgraded. To pick a date and time, open About.`,
      });
      choice = ['now', 'close', null][response];
    }
  } finally {
    checking = false;
  }
  if (choice) await updateAction(choice);
  if (choice === 'close' && applyUpdate) await requestQuit();
}

/** Downloads the release on offer into the waiting folder, showing how far it is. */
async function downloadFound() {
  await assertSpace(app.getPath('temp'), INSTALL_BYTES, 'install the update');
  const { version } = found;
  let shown = -1;
  const onProgress = (done) => {
    const percent = Math.floor(done * 100);
    if (percent === shown) return;
    shown = percent;
    win.setProgressBar(done);
    win.setTitle(`PMIS: downloading ${version} (${percent}%)`);
    announce({ progress: { version, percent } });
  };
  try {
    win.setTitle(`PMIS: downloading ${version}`);
    onProgress(0);
    return await pending.fetch(pendingDir, found, updateTarget, { ...updateOptions(), onProgress });
  } finally {
    announce({ progress: null });
    if (!win.isDestroyed()) {
      win.setProgressBar(-1);
      win.setTitle('PMIS');
    }
  }
}

/** The user's choice, from the dialog or from About: 'now', 'close', 'at' (with a time) or 'cancel'. */
async function updateAction(action, at) {
  if (!updateKey || checking || busy) return;
  if (action === 'cancel') {
    pending.clear(pendingDir);
    return announce({ pending: null, error: null });
  }
  if (!['now', 'close', 'at'].includes(action)) return;
  checking = true;
  try {
    const plan = action === 'at' ? { mode: 'at', at: pending.parseAt(at) } : { mode: 'close' };
    announce({ error: null });
    // Already downloaded, and still verifies: not fetched twice.
    let ready = waitingUpdate();
    if (!ready || (found && ready.version !== found.version)) {
      if (!found) return;
      ready = await downloadFound();
    }
    if (action === 'now') return await installReady(ready);
    pending.setPlan(pendingDir, plan);
    announce({ pending: waitingUpdate() });
  } catch (error) {
    announce({ error: String(error.message || error) });
    if (applyUpdate) throw error;
  } finally {
    checking = false;
  }
}

/** Installs a downloaded update and starts PMIS again. */
async function installReady({ installer, manifest, version }, { notice = true } = {}) {
  announce({ progress: { version, percent: 100, installing: true } });
  showWorking(true);
  try {
    await runInstaller(installer, manifest, version, { notice });
  } finally {
    announce({ progress: null });
    showWorking(false);
  }
}

/** A scheduled time has come: a minute to postpone, then it installs. Never in the middle of work. */
async function installWhenDue() {
  if (checking || busy || closing || !stack || working() || !pending.due(offer.pending)) return;
  checking = true;
  try {
    const ready = waitingUpdate();
    if (!ready) return announce({ pending: null });
    const countdown = new AbortController();
    let elapsed = false;
    const timer = setTimeout(() => { elapsed = true; countdown.abort(); }, 60_000);
    const { response } = await dialog.showMessageBox(win, {
      type: 'info', buttons: ['Install now', 'Postpone 1 hour'], defaultId: 0, cancelId: 1, signal: countdown.signal,
      message: `Scheduled update to PMIS ${ready.version}`,
      detail: `It starts by itself in one minute. ${install.restartNotice(updateTarget, ready.version).detail}`,
    });
    clearTimeout(timer);
    if ((elapsed || response === 0) && (await mayLeave())) return await installReady(ready, { notice: false });
    pending.setPlan(pendingDir, { mode: 'at', at: new Date(Date.now() + 60 * 60_000).toISOString() });
    announce({ pending: waitingUpdate() });
  } catch (error) {
    announce({ error: String(error.message || error) });
    reportUpdateError(error);
  } finally {
    checking = false;
  }
}

/** At start-up: an update whose time passed while PMIS was closed is asked about, never installed unannounced. */
async function resumePending() {
  announce({ pending: waitingUpdate() });
  if (!pending.due(offer.pending) || applyUpdate) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'info', buttons: ['Install now', 'Install when I close PMIS', 'Cancel the update'], defaultId: 0, cancelId: 1,
    message: `PMIS ${offer.pending.version} was scheduled for ${new Date(offer.pending.at).toLocaleString()}`,
    detail: 'PMIS was not open then.',
  });
  if (response === 0) return installReady(waitingUpdate());
  if (response === 2) return updateAction('cancel');
  return updateAction('close');
}

/** Called while closing, with the services stopped: puts in an update that was waiting for this. */
async function installOnClose() {
  if (offer.pending?.mode !== 'close') return;
  try {
    const ready = waitingUpdate();
    if (!ready) return;
    if (!applyUpdate) {
      await dialog.showMessageBox(win, {
        type: 'info', buttons: ['OK'], message: `Installing PMIS ${ready.version} as it closes`,
        detail: 'Wait a few minutes before opening PMIS again, and do not shut down the computer until then.',
      });
    }
    // Once only: a failed installation is offered again at the next start, not repeated at every close.
    pending.setPlan(pendingDir, { mode: 'done' });
    await install.apply({ target: updateTarget, installer: ready.installer, manifest: ready.manifest, args: [], elevate: 'pkexec', beforeRestart: () => {}, restart: false });
  } catch (error) {
    dialog.showErrorBox('The update was not installed', String(error.message || error));
  }
}

async function assertSpace(folder, needed, what) {
  const free = await features.freeBytes(folder);
  if (free < needed) throw new Error(`Not enough disk space to ${what}: ${features.size(free)} free, ${features.size(needed)} needed.`);
}

async function runInstaller(installer, manifest, version, { notice = true } = {}) {
  // Said before PMIS closes, as nothing on screen says it afterwards. An unattended update has nobody to tell.
  if (notice && !applyUpdate) await dialog.showMessageBox(win, { type: 'info', buttons: ['OK'], ...install.restartNotice(updateTarget, version) });
  // Nothing is left waiting once it runs, so closing does not install it a second time.
  offer.pending = null;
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
  if (response !== 0) return;
  const staged = updates.stageLocalUpdate(update, mkdtempSync(path.join(app.getPath('temp'), 'pmis-update-')));
  await runInstaller(staged.installer, filePaths[0], staged.version);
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
/** A moving bar on the window's taskbar button, and on the waiting page, while something of unknown length runs. */
const BAR = 'body::after{content:"";position:fixed;left:0;top:0;height:3px;width:30%;background:#10b981;animation:run 1.2s linear infinite}@keyframes run{from{transform:translateX(-100%)}to{transform:translateX(340%)}}';
function showWorking(on) {
  // Installing an update ends the app, and the window is gone by the time the caller tidies up.
  if (win.isDestroyed()) return;
  if (!on) win.setProgressBar(-1);
  else win.setProgressBar(2, { mode: 'indeterminate' });
}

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
    showWorking(true);
    await win.webContents.insertCSS(BAR);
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
    showWorking(false);
    busy = false;
  }
}

/** Remembered for the menu's "Last backup", however the backup was made. */
function noteBackup() {
  change({ lastBackup: new Date().toISOString() });
  if (!win.isDestroyed()) win.webContents.send('backed-up');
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
  noteBackup();
  await dialog.showMessageBox(win, { type: 'info', message: 'Backup saved', detail: filePath });
}

/** @param opened  a backup file the operating system asked PMIS to open; otherwise one is chosen */
async function restore(opened) {
  if (busy || !stack) return;
  const { canceled, filePaths } = opened ? { filePaths: [opened] }
    : await dialog.showOpenDialog(win, { title: 'Restore PMIS', filters: fileFilters, properties: ['openFile'] });
  if (canceled) return;
  const passphrase = await askPassphrase(false);
  if (passphrase === null) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Restore', 'Cancel'], defaultId: 1, cancelId: 1,
    message: 'Replace all PMIS data with this backup?',
    detail: 'Projects, findings, templates, reports and settings are replaced. The current data is kept in the backups folder.\n\nOnly restore a backup that you made yourself or got from someone you trust: a crafted one can run programs on this computer.',
  });
  if (response !== 0) return;
  const kept = await offline('Restoring…', ({ restoreBackup }) => restoreBackup({ dataDir, source: filePaths[0], passphrase, protector, version: app.getVersion() }));
  await dialog.showMessageBox(win, { type: 'info', message: 'Backup restored', detail: `The data it replaced is in ${kept}` });
}

const run = (action) => () => action().catch((error) => dialog.showErrorBox('PMIS', String(error.message || error)));

// ---- Opening a file or a project from outside ---------------------------------------------------------------------------

// The largest project file the server accepts (PACKAGE_MAX_BYTES in apps/backend).
const PROJECT_FILE_BYTES = 200 * 1024 * 1024;
let projectFile = null;

/** Whether the page on screen may be left, asking when something typed would be lost. */
async function mayLeave() {
  if (!(await win.webContents.executeJavaScript('Boolean(window.pmisUnsaved?.())').catch(() => false))) return true;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Stay on this page', 'Leave without saving'], defaultId: 0, cancelId: 0,
    message: 'There are unsaved changes', detail: 'What you typed on this page will be lost.',
  });
  return response === 1;
}

/** A .pmisproject or .pmisbackup file, or a project from the taskbar. Nothing is imported or replaced without being confirmed. */
async function openFromOutside(argv, cwd) {
  if (busy || closing || !stack) return;
  const file = features.openedFile(argv, cwd);
  if (file?.type === 'backup') return restore(file.path);
  if (file) {
    if (statSync(file.path).size > PROJECT_FILE_BYTES) throw new Error('That project file is larger than PMIS accepts (200 MB).');
    if (!(await mayLeave())) return;
    projectFile = file.path;
    // The projects page asks for it, and then asks the user for its passphrase.
    if (new URL(win.webContents.getURL()).pathname === HOME) win.webContents.send('open-file');
    else await win.loadURL(stack.url + HOME);
    return;
  }
  const project = features.openedProject(argv);
  if (project && (await mayLeave())) await win.loadURL(`${stack.url}${HOME}/${project}`);
}

// ---- Taskbar, spelling and the right-click menu -------------------------------------------------------------------------

let recentProjects = [];
function updateJumpList() {
  if (process.platform !== 'win32') return;
  const result = app.setJumpList(features.jumpList(preferences().showRecent ? recentProjects : [], process.execPath));
  if (result !== 'ok') console.error(`Jump list: ${result}`);
}

/** English spelling from the dictionaries in the package; macOS uses its own. */
function setUpSpelling() {
  const ses = session.defaultSession;
  ses.setSpellCheckerEnabled(true);
  if (process.platform === 'darwin') return;
  // Nothing is fetched from the internet: the address leads nowhere, and the files are put where Chromium looks first.
  ses.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
  const source = path.join(root, 'dictionaries');
  const target = path.join(app.getPath('sessionData'), 'Dictionaries');
  mkdirSync(target, { recursive: true });
  for (const name of existsSync(source) ? readdirSync(source).filter((n) => n.endsWith('.bdic')) : []) {
    const to = path.join(target, name);
    if (!existsSync(to) || statSync(to).size !== statSync(path.join(source, name)).size) copyFileSync(path.join(source, name), to);
  }
  ses.setSpellCheckerLanguages(['en-US', 'en-GB']);
}

function showContextMenu(_event, params) {
  const contents = win.webContents;
  const template = features.contextMenu(params, {
    replace: (word) => contents.replaceMisspelling(word),
    learn: (word) => contents.session.addWordToSpellCheckerDictionary(word),
    copyImage: () => contents.copyImageAt(params.x, params.y),
    saveImage: (url) => contents.downloadURL(url),
    openLink: (url) => shell.openExternal(url),
    copyText: (text) => clipboard.writeText(text),
  });
  if (template.length) Menu.buildFromTemplate(template).popup({ window: win });
}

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
    noteBackup();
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
  // Closing now would drop the download, and the update the user asked for would silently never happen.
  if (offer.progress && !offer.progress.installing) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Keep PMIS open', 'Close anyway'], defaultId: 0, cancelId: 0,
      message: 'An update is still downloading', detail: 'Closing now stops the download, and nothing is installed.',
    });
    if (response !== 1) return;
  }
  closing = true;
  await launching?.catch(() => {});
  const running = stack;
  stack = undefined;
  if (running && preferences().autoBackup.frequency !== 'off' && features.backupDue(preferences().autoBackup)) {
    await waitingPage('Backing up before closing…');
    showWorking(true);
    await win.webContents.insertCSS(BAR);
    await running.stop();
    await autoBackup();
  } else {
    await running?.stop();
  }
  await installOnClose();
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
    // "Check for updates" on the About page also looks for a desktop installer, which About then offers.
    if (new URL(details.url).pathname === '/api/update/check') checkForUpdate({ ask: false }).catch(reportUpdateError);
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
        { id: 'restore', label: 'Restore…', click: run(() => restore()) },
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
        ...(process.platform === 'win32' ? [{
          id: 'show-recent', label: 'Show recent projects in the taskbar', type: 'checkbox', checked: preferences().showRecent,
          click: (item) => { change({ showRecent: item.checked }); updateJumpList(); },
        }] : []),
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
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    ...last.bounds, show: false, title: 'PMIS',
    minWidth: Math.min(1100, area.width), minHeight: Math.min(650, area.height),
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, spellcheck: true, preload: path.join(__dirname, 'preload.cjs') },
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
  const fromPmis = (channel, work) => ipcMain.handle(channel, (event, argument) => {
    if (event.sender !== win.webContents || new URL(event.senderFrame.url).origin !== stack?.url) return null;
    return work(argument);
  });
  // The colour of the pixel the user clicks. The page never sees the screen image.
  fromPmis('pick-color', () => pickScreenColor({ BrowserWindow, desktopCapturer, ipcMain, screen }, __dirname));
  fromPmis('show-saved', () => { if (lastSaved && existsSync(lastSaved)) shell.showItemInFolder(lastSaved); });
  fromPmis('backup-info', () => ({ last: preferences().lastBackup ?? preferences().autoBackup.last ?? null }));
  ipcMain.handle('backup-now', (event) => {
    if (event.sender !== win.webContents || new URL(event.senderFrame.url).origin !== stack?.url) return null;
    run(backUp)();
    return null;
  });
  fromPmis('backup-status', () => preferences().autoBackup.frequency !== 'off');
  // The same dialogs as Preferences > Automatic backup: nothing is chosen by the page.
  fromPmis('set-up-backup', () => chooseFrequency('daily'));
  // The content of the file PMIS was asked to open, handed over once.
  fromPmis('take-file', () => {
    const file = projectFile;
    projectFile = null;
    return file && { name: path.basename(file), bytes: readFileSync(file) };
  });
  fromPmis('update-state', () => publicState());
  ipcMain.handle('update-action', (event, action, at) => {
    if (event.sender !== win.webContents || new URL(event.senderFrame.url).origin !== stack?.url) return null;
    return updateAction(action, at);
  });
  fromPmis('set-recent', (projects) => { recentProjects = Array.isArray(projects) ? projects : []; updateJumpList(); });
  buildMenu();
  setUpSpelling();
  win.webContents.on('context-menu', showContextMenu);
  await waitingPage('Starting PMIS…');
  // A moving bar, so that a few seconds of starting do not look like a window that has stopped.
  showWorking(true);
  await win.webContents.insertCSS(BAR);
  await launch();
  showWorking(false);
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
  app.on('second-instance', (_event, argv, cwd) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    run(() => openFromOutside(argv, cwd))();
  });
  // Ties the window to its Start menu shortcut, which the taskbar list belongs to.
  if (process.platform === 'win32') app.setAppUserModelId('io.github.sneakywarwolf.pmis');
  app.on('window-all-closed', () => { if (!busy && !closing) quit(0); });
  app.on('before-quit', (event) => { if (busy || stack || launching) { event.preventDefault(); run(requestQuit)(); } });
  app.whenReady().then(async () => {
    mkdirSync(dataDir, { recursive: true });
    await createWindow();
    if (closing) return;
    if (selfTest) { await runSelfTest(); await quit(0); return; }
    run(() => openFromOutside(process.argv, process.cwd()))();
    await resumePending().catch(reportUpdateError);
    setInterval(() => installWhenDue().catch(reportUpdateError), 15_000);
    await checkForUpdate({ ask: true }).catch(reportUpdateError);
  }).catch(async (error) => {
    if (closing) return; // Closed while starting: requestQuit stops what was started.
    if (selfTest) {
      mkdirSync(selfTest, { recursive: true });
      writeFileSync(path.join(selfTest, 'error.txt'), String(error.stack || error));
    } else {
      // Let go first: the installer starts PMIS when it finishes, and that start must not find this one in the way.
      app.releaseSingleInstanceLock();
      const failure = install.startFailure(error, { programComplete: existsSync(path.join(root, 'runtime', 'stack.mjs')) });
      dialog.showErrorBox(failure.title, failure.detail);
    }
    await quit(1);
  });
}
