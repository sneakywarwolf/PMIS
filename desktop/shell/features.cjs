'use strict';
// The parts of the desktop features that need no window, so they can be tested without Electron.
const fs = require('fs');
const path = require('path');

const DEFAULTS = { autoBackup: { frequency: 'off', folder: '', passphrase: '', last: '' }, downloadDir: '', openAfterDownload: false };
const DAY = 24 * 60 * 60 * 1000;
const KEEP_BACKUPS = 7;
const AUTO_BACKUP = /^PMIS-auto-\d{4}-\d{2}-\d{2}-\d{6}\.pmisbackup$/;

function loadPreferences(file) {
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet, or unreadable: defaults */ }
  return { ...DEFAULTS, ...stored, autoBackup: { ...DEFAULTS.autoBackup, ...stored.autoBackup } };
}
const savePreferences = (file, preferences) => fs.writeFileSync(file, JSON.stringify(preferences, null, 2), { mode: 0o600 });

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

module.exports = { loadPreferences, savePreferences, backupDue, autoBackupName, pruneBackups, uniquePath, freeBytes, folderBytes, size, redact, onScreen };
