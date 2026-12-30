'use strict';
// An update that has been downloaded and is waiting: for PMIS to close, or for a chosen time. It is kept in its own folder
// with the signed description, and checked again from there, signature and all, before it is ever run.
const fs = require('fs');
const path = require('path');
const updates = require('./update.cjs');

const PLAN = 'plan.json';
const LATEST = 30 * 24 * 60 * 60 * 1000;

const clear = (folder) => {
  // A running installer keeps its own file open on Windows: what cannot be removed now is removed at a later start.
  try { fs.rmSync(folder, { recursive: true, force: true }); } catch {}
};

/** The time the user picked, as an ISO string. Refuses the past and anything more than 30 days away. */
function parseAt(text, now = Date.now()) {
  const at = new Date(String(text)).getTime();
  if (!Number.isFinite(at) || at < now - 60_000) throw new Error('Choose a time in the future.');
  if (at > now + LATEST) throw new Error('Choose a time within the next 30 days.');
  return new Date(at).toISOString();
}

/** plan: { mode: 'close' } or { mode: 'at', at }. */
const setPlan = (folder, plan) => fs.writeFileSync(path.join(folder, PLAN), JSON.stringify(plan));

/** The waiting update, verified, or null. Anything that no longer verifies, or is not newer any more, is thrown away. */
function read(folder, { current, publicKey, target }) {
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(folder, PLAN), 'utf8'));
    if (plan.mode !== 'close' && !(plan.mode === 'at' && Number.isFinite(Date.parse(plan.at)))) throw new Error('unknown plan');
    const manifest = path.join(folder, updates.TARGETS[target].manifest);
    const { version, installer } = updates.readLocalUpdate(manifest, { current, publicKey, target });
    return { version, installer, manifest, mode: plan.mode, at: plan.at };
  } catch {
    if (fs.existsSync(folder)) clear(folder);
    return null;
  }
}

/** Downloads `update` into `folder`, replacing whatever waited there. Returns what runInstaller needs. */
async function fetch(folder, update, target, options) {
  clear(folder);
  fs.mkdirSync(folder, { recursive: true });
  const installer = path.join(folder, update.file);
  await updates.download(update, installer, options);
  const manifest = path.join(folder, updates.TARGETS[target].manifest);
  fs.writeFileSync(manifest, update.signed.bytes);
  fs.writeFileSync(`${manifest}.sig`, update.signed.signature);
  return { version: update.version, installer, manifest };
}

const due = (waiting, now = Date.now()) => waiting?.mode === 'at' && now >= Date.parse(waiting.at);

module.exports = { parseAt, setPlan, read, fetch, clear, due };
