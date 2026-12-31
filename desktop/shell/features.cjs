'use strict';
// The parts of the desktop features that need no window, so they can be tested without Electron.
const fs = require('fs');
const path = require('path');

const DEFAULTS = { autoBackup: { frequency: 'off', folder: '', passphrase: '', last: '' }, downloadDir: '', openAfterDownload: false, showRecent: true };
const DAY = 24 * 60 * 60 * 1000;
const KEEP_BACKUPS = 7;
const AUTO_BACKUP = /^PMIS-auto-\d{4}-\d{2}-\d{2}-\d{6}\.pmisbackup$/;

function loadPreferences(file) {
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet, or unreadable: defaults */ }
  return { ...DEFAULTS, ...stored, autoBackup: { ...DEFAULTS.autoBackup, ...stored.autoBackup } };
}
// Written beside the old file and renamed over it: stopped half way, the old settings are still there, not half a file.
const savePreferences = (file, preferences) => {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(preferences, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
};

function backupDue(auto, now = Date.now()) {
  const every = { daily: DAY, weekly: 7 * DAY }[auto.frequency];
  if (!every || !auto.folder || !auto.passphrase) return false;
  const last = Date.parse(auto.last);
  // An hour of slack, so that closing at about the same time each day still counts as a day.
  return Number.isNaN(last) || now - last >= every - 60 * 60 * 1000;
}

const autoBackupName = (date = new Date()) => `PMIS-auto-${date.toISOString().slice(0, 10)}-${date.toISOString().slice(11, 19).replace(/:/g, '')}.pmisbackup`;

/** Removes the oldest automatic backups. Files the user made or renamed are never touched. */
function pruneBackups(folder, keep = KEEP_BACKUPS) {
  const old = fs.readdirSync(folder).filter((n) => AUTO_BACKUP.test(n)).sort().reverse().slice(keep);
  for (const name of old) fs.rmSync(path.join(folder, name), { force: true });
  return old;
}

/** A free name in the folder: "report.docx", then "report (2).docx". */
function uniquePath(folder, fileName) {
  const { name, ext } = path.parse(path.basename(fileName));
  let candidate = path.join(folder, `${name}${ext}`);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(folder, `${name} (${i})${ext}`);
  return candidate;
}

async function freeBytes(folder) {
  const s = await fs.promises.statfs(folder);
  return s.bavail * s.bsize;
}

async function folderBytes(folder) {
  const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
  let total = 0;
  for (const e of entries) {
    const full = path.join(folder, e.name);
    total += e.isDirectory() ? await folderBytes(full) : (await fs.promises.stat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

const size = (bytes) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);

/** Removes what commonly identifies a person or opens a door from log text. Client names can still appear. */
function redact(text, home) {
  let out = text;
  if (home) out = out.split(home).join('~').split(home.replace(/\\/g, '/')).join('~');
  return out
    .replace(/([A-Za-z]:[\\/]Users[\\/]|\/home\/|\/Users\/)[^\\/\s"']+/g, '$1<user>')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<token>')
    .replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/g, '$1<credentials>@')
    .replace(/\b((?:password|passwd|passphrase|secret|token|api[_-]?key|authorization|cookie)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1<removed>')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/\b(?!127\.)(?!0\.0\.0\.0)(\d{1,3}\.){3}\d{1,3}\b/g, '<ip>');
}

/** Whether a stored window position is still on one of the screens. */
function onScreen(bounds, displays) {
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return false;
  return displays.some(({ workArea: a }) =>
    bounds.x < a.x + a.width - 100 && bounds.x + bounds.width > a.x + 100 && bounds.y >= a.y - 20 && bounds.y < a.y + a.height - 50);
}

// ---- Files and projects the operating system asks PMIS to open ----------------------------------------------------------

const OPENABLE = { '.pmisproject': 'project', '.pmisbackup': 'backup' };

/** The PMIS file named on the command line, if any. It comes from outside, so it must be an ordinary existing file. */
function openedFile(argv, cwd = process.cwd()) {
  for (const argument of argv.slice(1)) {
    const type = OPENABLE[path.extname(argument).toLowerCase()];
    if (!type || argument.startsWith('-')) continue;
    const file = path.resolve(cwd, argument);
    try {
      if (fs.statSync(file).isFile()) return { type, path: file };
    } catch { /* not there: nothing to open */ }
  }
  return null;
}

const PROJECT_ID = /^[a-z0-9]{8,40}$/i;
/** The project a taskbar entry asks for. */
const openedProject = (argv) => argv.map((a) => /^--open-project=(.*)$/.exec(a)?.[1]).find((id) => id && PROJECT_ID.test(id)) ?? null;

/** Windows taskbar jump list: the pinned and recent projects, as the page lists them. */
function jumpList(projects, program) {
  const items = (Array.isArray(projects) ? projects : [])
    .filter((p) => p && typeof p.id === 'string' && PROJECT_ID.test(p.id) && typeof p.title === 'string')
    .slice(0, 6)
    // Windows refuses the whole list over one long or multi-line entry.
    .map((p) => ({ type: 'task', program, args: `--open-project=${p.id}`, iconPath: program, iconIndex: 0, title: p.title.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Project' }));
  return items.length ? [{ type: 'custom', name: 'Recent projects', items }] : [];
}

// ---- Right-click menu ---------------------------------------------------------------------------------------------------

/** Electron has no right-click menu of its own. `params` is what its context-menu event reports. */
function contextMenu(params, act) {
  const groups = [];
  if (params.misspelledWord) {
    const suggestions = params.dictionarySuggestions.slice(0, 6).map((word) => ({ label: word, click: () => act.replace(word) }));
    groups.push([...(suggestions.length ? suggestions : [{ label: 'No spelling suggestions', enabled: false }]),
      { label: 'Add to dictionary', click: () => act.learn(params.misspelledWord) }]);
  }
  if (params.isEditable) {
    const can = params.editFlags;
    groups.push([{ role: 'undo', enabled: can.canUndo }, { role: 'redo', enabled: can.canRedo }]);
    groups.push([{ role: 'cut', enabled: can.canCut }, { role: 'copy', enabled: can.canCopy }, { role: 'paste', enabled: can.canPaste },
      { role: 'selectAll', enabled: can.canSelectAll }]);
  } else if (params.selectionText.trim()) {
    groups.push([{ role: 'copy' }]);
  }
  if (params.mediaType === 'image' && params.hasImageContents) {
    groups.push([{ label: 'Copy image', click: () => act.copyImage() }, { label: 'Save image…', click: () => act.saveImage(params.srcURL) }]);
  }
  if (params.linkURL.startsWith('https://')) {
    groups.push([{ label: 'Open link in browser', click: () => act.openLink(params.linkURL) }, { label: 'Copy link address', click: () => act.copyText(params.linkURL) }]);
  }
  return groups.flatMap((group, i) => (i ? [{ type: 'separator' }, ...group] : group));
}

module.exports = { openedFile, openedProject, jumpList, contextMenu, loadPreferences, savePreferences, backupDue, autoBackupName, pruneBackups, uniquePath, freeBytes, folderBytes, size, redact, onScreen };
