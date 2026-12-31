'use client';

import { categoryOptions, testingTypesFor } from '@/lib/compliance';
import { useState, useSyncExternalStore } from 'react';
import { AlertCircle, CheckCircle2, FileArchive, FileText, Loader2, Upload, UploadCloud, XCircle } from 'lucide-react';
import { api, useAuth } from '@/contexts/auth-context';
import { bulkImportState, clearBulkImport, idleBulkImport, startBulkImport, subscribeBulkImport } from '@/lib/bulk-import-store';
import { useBranding } from '@/contexts/branding-context';
import { useToast } from '@/components/toast-provider';
import { toDateInputValue } from '@/lib/datetime';
import { BulkApprovalDialog } from '@/components/bulk-approval-dialog';
import type { Active, Choice } from '@/lib/template-approval';

type Item = { path: string; reportFormat: 'WORD' | 'EXCEL'; category: string | null; subTypes: string[]; include: boolean };
const SUB_TYPES: [string, string][] = [['WEB', 'Web'], ['API', 'API'], ['MOBILE', 'Mobile'], ['THICK_CLIENT', 'Thick Client'], ['NETWORK', 'Network'], ['SCR', 'SCR']];
const select = 'px-2 py-1 rounded-lg bg-gray-800/50 border border-gray-700 text-xs';

const ready = (i: Item) => Boolean(i.category && i.subTypes.length);
const fileSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const quiet = 'rounded-md px-2 py-1 text-xs text-gray-300 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50';
export function BulkTemplateUpload() {
  const toast = useToast();
  const { can } = useBranding();
  const [file, setFile] = useState<File | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  // The templates already active, fetched when approving is asked for; null while the review is closed.
  const [review, setReview] = useState<Active[] | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState(toDateInputValue(new Date()));
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState('');
  const [over, setOver] = useState(false);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const { user } = useAuth();
  // The import lives outside this page, so it is still here after looking elsewhere. Another user sees none of it.
  const shared = useSyncExternalStore(subscribeBulkImport, bulkImportState, idleBulkImport);
  const mine = shared.userId === user?.id ? shared : idleBulkImport();
  const { progress, results } = mine;
  const busy = reading || shared.running;
  const status = note || mine.summary;

  const preview = async (zip: File) => {
    const data = new FormData();
    data.append('file', zip);
    setReading(true);
    try {
      return (await api.post('/reports/templates/bulk/preview', data, { headers: { 'Content-Type': 'multipart/form-data' } })).data;
    } catch (error: any) {
      const reason = [error.response?.data?.message || error.message || 'Bulk upload failed'].flat().join(' ');
      setNote(`Failed: ${reason}`);
      toast(reason, 'error');
      return null;
    } finally {
      setReading(false);
    }
  };

  const choose = async (zip: File | null) => {
    setFile(zip);
    setItems([]);
    setIgnored([]);
    setOnlyOpen(false);
    setNote('');
    clearBulkImport();
    if (!zip) return;
    setNote('Reading the .zip…');
    const found = await preview(zip);
    if (!found) return;
    setIgnored(found.ignored);
    setNote('');
    toast(`${found.items.length} template(s) found. Check the types, then import.`, 'info');
    setItems(found.items.map((i: any) => ({ ...i, include: Boolean(i.category && i.subTypes.length) })));
  };

  // Dropped here, it is dealt with here: the desktop edition's page-wide drop must not pick it up a second time.
  const drop = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setOver(false);
    const dropped = event.dataTransfer.files[0];
    if (!dropped || busy) return;
    if (!/\.zip$/i.test(dropped.name)) return toast('Choose a .zip file.', 'error');
    void choose(dropped);
  };

  const tick = (include: boolean) => setItems((all) => all.map((i) => ({ ...i, include })));

  const change = (path: string, patch: Partial<Item>) => setItems((all) => all.map((i) => (i.path === path ? { ...i, ...patch } : i)));

  const selected = items.filter((i) => i.include);
  const blocked = selected.length === 0 || selected.some((i) => !ready(i));

  // Without choices everything selected goes in as a draft.
  const run = (choices?: Record<string, Choice>) => {
    if (!file || !user || blocked) return;
    const chosen = selected
      .filter((i) => choices?.[i.path] !== 'skip')
      .map(({ path, category, subTypes }) => ({ path, category, subTypes, ...(choices && { activate: choices[path] === 'approve' }) }));
    setReview(null);
    setItems([]);
    setNote('');
    void startBulkImport(user.id, file, chosen, { activate: Boolean(choices) && chosen.some((i) => i.activate), effectiveFrom }, toast);
  };

  const approve = async () => {
    try {
      setReview((await api.get('/reports/templates')).data);
    } catch (error: any) {
      toast(error.response?.data?.message || 'Could not read the current templates', 'error');
    }
  };

  const unsettled = items.filter((i) => !ready(i)).length;
  const shown = onlyOpen && unsettled ? items.filter((i) => !ready(i)) : items;
  const count = (status: string) => results.filter((r) => r.status === status).length;
  const ordered = [...results].sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed') || Number(Boolean(b.message)) - Number(Boolean(a.message)));

  return (
    <div className="glass-card rounded-xl p-6 space-y-4 max-w-2xl">
      <div>
        <h2 className="text-lg font-semibold text-white">Bulk Upload (.zip)</h2>
        <p className="text-xs text-gray-400 mt-1">Upload many .docx and .xlsx templates at once. You check their types before anything is imported.</p>
        <details className="mt-1 text-xs text-gray-400">
          <summary className="cursor-pointer text-emerald-400 hover:underline">How file names are read</summary>
          <p className="mt-1">
            The Compliance Type (PCI, VAPT, Cert-In, ASV) and Testing Type (Web, API, Mobile, Thick Client, Network, SCR) are read
            from each file or folder name, for example <code>VAPT/Web.docx</code> or <code>PCI API report.docx</code>.
          </p>
        </details>
      </div>

      <label
        onDragOver={(e) => { e.preventDefault(); if (!busy) setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={`flex items-center gap-4 rounded-xl border-2 border-dashed p-5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-emerald-500/50 ${
          busy ? 'cursor-not-allowed border-gray-700 opacity-60' : over ? 'cursor-pointer border-emerald-500 bg-emerald-500/10' : 'cursor-pointer border-gray-700 hover:border-emerald-500/60 hover:bg-white/5'
        }`}
      >
        <input type="file" accept=".zip" disabled={busy} onChange={(e) => { const picked = e.target.files?.[0] ?? null; e.target.value = ''; if (picked) void choose(picked); }} className="sr-only" />
        {file ? <FileArchive className="h-8 w-8 shrink-0 text-emerald-400" /> : <UploadCloud className="h-8 w-8 shrink-0 text-emerald-400" />}
        <span className="min-w-0">
          <span className="block break-all text-sm font-medium text-white">{file ? file.name : 'Drop a .zip here, or click to choose'}</span>
          <span className="block text-xs text-gray-400">{file ? `${fileSize(file.size)} · click or drop to choose another` : 'Up to 100 templates, 100 MB'}</span>
        </span>
      </label>
      {progress && (
        <div className="space-y-2 rounded-xl border border-gray-700 bg-gray-800/40 p-4" data-testid="bulk-progress">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            {!progress.finished ? <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
              : progress.failed ? <AlertCircle className="w-4 h-4 text-amber-400" /> : <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
            <span role="status">
              {progress.finished ? (progress.failed ? `Import complete: ${progress.failed} of ${progress.total} failed` : 'Import complete')
                : progress.sent < 100 ? `Uploading the .zip: ${progress.sent}%`
                : `Importing templates: ${progress.done} of ${progress.total} done`}
            </span>
            <span className="ml-auto font-mono text-xs text-gray-400 tabular-nums">{Math.round((progress.done / progress.total) * 100)}%</span>
          </div>
          <div role="progressbar" aria-label="Templates imported" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="h-2 w-full overflow-hidden rounded-full bg-gray-700">
            <div className={`h-full rounded-full transition-[width] duration-300 ${progress.failed ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${(progress.done / progress.total) * 100}%` }} />
          </div>
          {progress.current && <p className="break-all text-xs text-gray-400">Now: {progress.current}</p>}
        </div>
      )}
      {((busy && !progress) || status) && (
        <p role="status" className={`flex items-center gap-2 text-sm ${status.startsWith('Failed') ? 'text-red-400' : 'text-gray-300'}`}>
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}{status || 'Working…'}
        </p>
      )}

      {items.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="mr-auto text-gray-300">
              <strong className="text-white">{selected.length}</strong> of {items.length} selected
              {unsettled > 0 && <span className="text-amber-400"> · {unsettled} without types</span>}
            </span>
            {unsettled > 0 && (
              <button type="button" aria-pressed={onlyOpen} onClick={() => setOnlyOpen((v) => !v)} className={`${quiet} ${onlyOpen ? 'bg-amber-500/15 !text-amber-300' : ''}`}>{onlyOpen ? 'Show all' : 'Show only those'}</button>
            )}
            <button type="button" onClick={() => tick(true)} className={quiet}>Select all</button>
            <button type="button" onClick={() => tick(false)} className={quiet}>Select none</button>
          </div>

          <ul aria-label="Templates in the .zip" className="max-h-96 space-y-2 overflow-y-auto pr-1">
            {shown.map((i) => {
              const slash = i.path.lastIndexOf('/');
              return (
                <li key={i.path} className={`rounded-lg border p-3 transition-colors ${!i.include ? 'border-gray-800 opacity-60' : ready(i) ? 'border-gray-700 bg-gray-800/30' : 'border-amber-500/50 bg-amber-500/5'}`}>
                  <label className="flex cursor-pointer items-start gap-3">
                    <input type="checkbox" aria-label={`Import ${i.path}`} checked={i.include} onChange={(e) => change(i.path, { include: e.target.checked })} className="mt-0.5 h-4 w-4 accent-emerald-500" />
                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                    <span className="min-w-0 flex-1 break-all text-sm">
                      {slash >= 0 && <span className="text-gray-500">{i.path.slice(0, slash + 1)}</span>}
                      <span className="text-white">{i.path.slice(slash + 1)}</span>
                    </span>
                    <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-medium text-gray-400">{i.reportFormat === 'EXCEL' ? 'Excel' : 'Word'}</span>
                  </label>
                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-7">
                    <select aria-label={`Compliance Type of ${i.path}`} value={i.category ?? ''} onChange={(e) => change(i.path, { category: e.target.value || null, subTypes: e.target.value === 'ASV' ? ['NETWORK'] : i.subTypes })} className={select}>
                      <option value="">Compliance Type…</option>
                      {categoryOptions(i.category).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                    </select>
                    {i.category === 'ASV' ? (
                      <p className={select} aria-label="Testing Type">Network</p>
                    ) : (
                      <select aria-label={`Testing Type of ${i.path}`} value={i.subTypes.join(',')} onChange={(e) => change(i.path, { subTypes: e.target.value ? e.target.value.split(',') : [] })} className={select}>
                        <option value="">Testing Type…</option>
                        {i.subTypes.length > 1 && <option value={i.subTypes.join(',')}>{i.subTypes.map((s) => SUB_TYPES.find(([v]) => v === s)?.[1] ?? s).join(' + ')}</option>}
                        {SUB_TYPES.filter(([v]) => testingTypesFor(i.category ?? '').includes(v)).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                      </select>
                    )}
                    {i.include && !ready(i) && <span className="text-xs text-amber-400">Choose both types.</span>}
                  </div>
                </li>
              );
            })}
          </ul>
          {ignored.length > 0 && (
            <details className="text-xs text-gray-500">
              <summary className="cursor-pointer">{ignored.length} file(s) not imported (Issue Log samples and other files)</summary>
              <p className="mt-1 break-all">{ignored.join(', ')}</p>
            </details>
          )}

          <div className="space-y-3 border-t border-gray-800 pt-4">
            <label className="flex items-center gap-2 text-sm">Effective from
              <input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} className={select} />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => run()} disabled={busy || blocked} className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm disabled:opacity-50">
                <Upload className="w-4 h-4" /> Import {selected.length} template(s)
              </button>
              {can('templates.activate') && (
                <button type="button" onClick={approve} disabled={busy || blocked} className="flex items-center gap-2 px-4 py-2 rounded-lg border border-emerald-500/60 text-sm text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-50">
                  <CheckCircle2 className="w-4 h-4" /> Import and approve all
                </button>
              )}
            </div>
            <p className="text-xs text-gray-500">Import keeps them as drafts. Import and approve all asks first which to approve or leave out.</p>
          </div>
          {review && <BulkApprovalDialog uploads={selected} active={review} onCancel={() => setReview(null)} onConfirm={run} />}
        </>
      )}

      {results.length > 0 && (
        <div className="space-y-2">
          <p className="flex flex-wrap gap-2 text-xs">
            {count('activated') > 0 && <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-300">{count('activated')} activated</span>}
            {count('uploaded') > 0 && <span className="rounded-full bg-blue-500/15 px-2 py-0.5 text-blue-300">{count('uploaded')} saved as draft</span>}
            {count('failed') > 0 && <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-red-300">{count('failed')} failed</span>}
          </p>
          <ul aria-label="Import results" className="max-h-72 space-y-1 overflow-y-auto pr-1 text-sm">
            {ordered.map((r) => (
              <li key={r.path} className={`flex items-start gap-2 ${r.status === 'failed' ? 'text-red-400' : r.message ? 'text-amber-400' : 'text-emerald-400'}`}>
                {r.status === 'failed' ? <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> : r.message ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
                <span className="min-w-0 break-all">{r.path}: {r.status === 'activated' ? 'activated' : r.status === 'uploaded' ? 'uploaded as draft' : 'failed'}{r.message && ` — ${r.message}`}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
