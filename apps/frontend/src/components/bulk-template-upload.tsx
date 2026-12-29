'use client';

import { useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { api } from '@/contexts/auth-context';
import { useBranding } from '@/contexts/branding-context';
import { useToast } from '@/components/toast-provider';
import { toDateInputValue } from '@/lib/datetime';

type Item = { path: string; reportFormat: 'WORD' | 'EXCEL'; category: string | null; subTypes: string[]; include: boolean };
type Result = { path: string; status: 'activated' | 'uploaded' | 'failed'; message?: string };

const CATEGORIES: [string, string][] = [['PCI', 'PCI'], ['VAPT', 'VAPT'], ['CERT_IN', 'Cert-In'], ['NPCI', 'NPCI']];
const SUB_TYPES: [string, string][] = [['WEB', 'Web'], ['API', 'API'], ['MOBILE', 'Mobile'], ['THICK_CLIENT', 'Thick Client'], ['NETWORK', 'Network'], ['SCR', 'SCR']];
const select = 'px-2 py-1 rounded-lg bg-gray-800/50 border border-gray-700 text-xs';

const ready = (i: Item) => Boolean(i.category && i.subTypes.length);
// Selected files that would replace each other if activated (same compliance type, format and a shared Testing Type).
const conflicts = (items: Item[]) => new Set(items.filter((a) => a.include && ready(a)).filter((a) => items.some(
  (b) => b !== a && b.include && b.category === a.category && b.reportFormat === a.reportFormat && b.subTypes.some((s) => a.subTypes.includes(s)),
)).map((a) => a.path));

export function BulkTemplateUpload() {
  const toast = useToast();
  const { can } = useBranding();
  const [file, setFile] = useState<File | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [activate, setActivate] = useState(false);
  const [effectiveFrom, setEffectiveFrom] = useState(toDateInputValue(new Date()));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const send = async (url: string, fields: Record<string, string>, zip: File) => {
    const data = new FormData();
    data.append('file', zip);
    for (const [k, v] of Object.entries(fields)) data.append(k, v);
    setBusy(true);
    try {
      return (await api.post(url, data, { headers: { 'Content-Type': 'multipart/form-data' } })).data;
    } catch (error: any) {
      const reason = [error.response?.data?.message || error.message || 'Bulk upload failed'].flat().join(' ');
      setStatus(`Failed: ${reason}`);
      toast(reason, 'error');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const choose = async (zip: File | null) => {
    setFile(zip);
    setItems([]);
    setResults([]);
    setIgnored([]);
    setStatus('');
    if (!zip) return;
    setStatus('Reading the .zip…');
    const preview = await send('/reports/templates/bulk/preview', {}, zip);
    if (preview) { setIgnored(preview.ignored); setStatus(''); }
    if (preview) toast(`${preview.items.length} template(s) found. Check the types, then import.`, 'info');
    if (preview) setItems(preview.items.map((i: any) => ({ ...i, include: Boolean(i.category && i.subTypes.length) })));
  };

  const change = (path: string, patch: Partial<Item>) => setItems((all) => all.map((i) => (i.path === path ? { ...i, ...patch } : i)));

  const selected = items.filter((i) => i.include);
  const clashing = activate ? conflicts(items) : new Set<string>();
  const blocked = selected.length === 0 || selected.some((i) => !ready(i)) || clashing.size > 0;

  const run = async () => {
    if (!file || blocked) return;
    const chosen = selected.map(({ path, category, subTypes }) => ({ path, category, subTypes }));
    setStatus(`Importing ${chosen.length} template(s). Each one is checked, so this can take a while…`);
    toast(`Importing ${chosen.length} template(s)…`, 'info');
    const done = await send('/reports/templates/bulk/import', { items: JSON.stringify(chosen), activate: String(activate), effectiveFrom }, file);
    if (!done) return;
    const list: Result[] = done.results;
    const failed = list.filter((r) => r.status === 'failed');
    // Uploaded, but not activated although that was asked for: the message says why.
    const held = list.filter((r) => r.status !== 'failed' && r.message);
    const imported = list.length - failed.length;
    setResults(list);
    setItems([]);
    const summary = `${imported} of ${list.length} template(s) imported successfully${activate ? `, ${list.filter((r) => r.status === 'activated').length} activated` : ''}.`;
    setStatus(summary);
    if (imported) toast(summary, held.length ? 'info' : 'success');
    for (const r of failed.slice(0, 3)) toast(`${r.path} failed: ${r.message}`, 'error');
    if (failed.length > 3) toast(`${failed.length - 3} more template(s) failed. See the list below.`, 'error');
    if (held.length) toast(`${held.length} template(s) were uploaded but not activated. See the list below.`, 'info');
  };

  return (
    <div className="glass-card rounded-xl p-6 mt-6 space-y-4 max-w-2xl">
      <div>
        <h2 className="text-lg font-semibold text-white">Bulk Upload (.zip)</h2>
        <p className="text-xs text-gray-400 mt-1">
          Put the .docx and .xlsx templates in one .zip. The Compliance Type (PCI, VAPT, Cert-In, NPCI) and Testing Type (Web, API,
          Mobile, Thick Client, Network, SCR) are read from each file or folder name, for example <code>VAPT/Web.docx</code> or{' '}
          <code>PCI API report.docx</code>. Check them below before importing.
        </p>
      </div>
      <input type="file" accept=".zip" disabled={busy} onChange={(e) => choose(e.target.files?.[0] ?? null)} className="block w-full text-sm text-gray-400" />
      {(busy || status) && (
        <p role="status" className={`flex items-center gap-2 text-sm ${status.startsWith('Failed') ? 'text-red-400' : 'text-gray-300'}`}>
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}{status || 'Working…'}
        </p>
      )}

      {ignored.length > 0 && items.length > 0 && (
        <p className="text-xs text-gray-500 break-all">Not imported (Issue Log samples and other files): {ignored.join(', ')}</p>
      )}

      {items.length > 0 && (
        <>
          <ul className="divide-y divide-gray-800 text-sm">
            {items.map((i) => (
              <li key={i.path} className="py-2 flex flex-wrap items-center gap-2">
                <input type="checkbox" aria-label={`Import ${i.path}`} checked={i.include} onChange={(e) => change(i.path, { include: e.target.checked })} />
                <span className="flex-1 min-w-[12rem] break-all">{i.path}</span>
                <select aria-label={`Compliance Type of ${i.path}`} value={i.category ?? ''} onChange={(e) => change(i.path, { category: e.target.value || null })} className={select}>
                  <option value="">Compliance Type…</option>
                  {CATEGORIES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
                <select aria-label={`Testing Type of ${i.path}`} value={i.subTypes.join(',')} onChange={(e) => change(i.path, { subTypes: e.target.value ? e.target.value.split(',') : [] })} className={select}>
                  <option value="">Testing Type…</option>
                  {i.subTypes.length > 1 && <option value={i.subTypes.join(',')}>{i.subTypes.map((s) => SUB_TYPES.find(([v]) => v === s)?.[1] ?? s).join(' + ')}</option>}
                  {SUB_TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
                {i.include && !ready(i) && <span className="w-full text-xs text-amber-400">Choose both types.</span>}
                {clashing.has(i.path) && <span className="w-full text-xs text-amber-400">Another selected file has the same types: activating both would delete one.</span>}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <label className="flex items-center gap-2">Effective from
              <input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} className={select} />
            </label>
            {can('templates.activate') && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
                Activate templates that pass validation
              </label>
            )}
          </div>
          {activate && <p className="text-xs text-amber-400/90">Activating replaces the current active template of the same types.</p>}
          <button type="button" onClick={run} disabled={busy || blocked} className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm disabled:opacity-50">
            <Upload className="w-4 h-4" /> Import {selected.length} template(s)
          </button>
        </>
      )}

      {results.length > 0 && (
        <ul className="text-sm space-y-1">
          {results.map((r) => (
            <li key={r.path} className={r.status === 'failed' ? 'text-red-400' : r.message ? 'text-amber-400' : 'text-emerald-400'}>
              {r.path}: {r.status === 'activated' ? 'activated' : r.status === 'uploaded' ? 'uploaded as draft' : 'failed'}{r.message && ` — ${r.message}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
