'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Active, Choice, Upload, choose, decided, planApproval, startingChoices } from '@/lib/template-approval';

const NAMES: Record<string, string> = { WEB: 'Web', API: 'API', MOBILE: 'Mobile', THICK_CLIENT: 'Thick Client', NETWORK: 'Network', SCR: 'SCR' };
const names = (types: string[]) => types.map((t) => NAMES[t] ?? t).join(', ');

/** Asked before "Import and approve all": which templates to approve, which existing ones to keep, what to leave out. */
export function BulkApprovalDialog({ uploads, active, onCancel, onConfirm }: {
  uploads: Upload[];
  active: Active[];
  onCancel: () => void;
  onConfirm: (choices: Record<string, Choice>) => void;
}) {
  const [rows] = useState(() => planApproval(uploads, active));
  const [choices, setChoices] = useState(() => startingChoices(rows));
  useEffect(() => {
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [onCancel]);

  const replacing = rows.filter((r) => r.replaces.length && !r.rivals.length);
  const all = (choice: Choice) => setChoices((c) => ({ ...c, ...Object.fromEntries(replacing.map((r) => [r.path, choice])) }));
  const count = (choice: Choice) => rows.filter((r) => choices[r.path] === choice).length;
  const button = 'rounded-lg border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:bg-white/5';

  // On the body: inside the frosted upload card, "fixed" would mean fixed to the card.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-label="Import and approve" className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-gray-700 bg-gray-900">
        <div className="space-y-2 border-b border-gray-700 p-5">
          <h2 className="text-lg font-semibold text-white">Import and approve</h2>
          <p className="text-xs text-gray-400">
            Approving makes a template active. A template it replaces is deleted, unless it also serves other Testing Types.
            Reports already generated are not changed.
          </p>
          {replacing.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
              {replacing.length} file(s) would replace an existing template:
              <button type="button" className={button} onClick={() => all('approve')}>Replace all existing</button>
              <button type="button" className={button} onClick={() => all('draft')}>Keep all existing</button>
            </div>
          )}
        </div>
        <ul className="flex-1 divide-y divide-gray-800 overflow-y-auto px-5 text-sm">
          {rows.map((r) => (
            <li key={r.path} className="space-y-1 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-[12rem] flex-1 break-all text-gray-200">{r.path}</span>
                <select aria-label={`What to do with ${r.path}`} value={choices[r.path]} onChange={(e) => setChoices((c) => choose(rows, c, r.path, e.target.value as Choice))} className="rounded-lg border border-gray-700 bg-gray-800 px-2 py-1 text-xs">
                  <option value="" disabled>Choose…</option>
                  <option value="approve">{r.replaces.length ? 'Approve and replace' : 'Approve'}</option>
                  <option value="draft">{r.replaces.length ? 'Keep existing (import as draft)' : 'Import as draft'}</option>
                  <option value="skip">Do not import</option>
                </select>
              </div>
              {r.replaces.map((t) => (
                <p key={t.name} className="text-xs text-amber-400">
                  {t.keeps.length ? `Takes ${names(t.loses)} from “${t.name}”, which keeps ${names(t.keeps)}.` : `Replaces and deletes “${t.name}”.`}
                </p>
              ))}
              {r.rivals.length > 0 && <p className="text-xs text-amber-400">Same types as {r.rivals.join(', ')}: approve only one.</p>}
            </li>
          ))}
        </ul>
        <div className="space-y-3 border-t border-gray-700 p-5">
          <p className="text-xs text-gray-400">
            {count('approve')} to approve, {count('draft')} as draft, {count('skip')} left out. A file with validation problems stays a draft.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onCancel} className={button}>Cancel</button>
            <button type="button" autoFocus disabled={!decided(rows, choices)} onClick={() => onConfirm(choices)} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50">
              Confirm import
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
