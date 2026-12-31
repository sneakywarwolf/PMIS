'use client';

import { useRef, useState } from 'react';
import { Eye, FileText, Loader2, Upload } from 'lucide-react';
import { api } from '@/contexts/auth-context';
import { triggerDownload } from '@/lib/download';
import { describeUploadError } from '@/lib/upload-error';
import { useToast } from '@/components/toast-provider';

export type AsvDetails = Partial<Record<'phone' | 'city' | 'state' | 'zip' | 'country' | 'website' | 'hostsInAccount', string>>;

const FIELDS: [keyof AsvDetails, string][] = [
  ['phone', 'Client Telephone'], ['city', 'City'], ['state', 'State / Province'], ['zip', 'ZIP / Postal Code'],
  ['country', 'Country'], ['website', 'Client Website'], ['hostsInAccount', 'Hosts in Account'],
];

/** The client details only an ASV report prints. */
export function AsvDetailFields({ value, onChange, labelCls, inputCls }: {
  value: AsvDetails; onChange: (next: AsvDetails) => void; labelCls: string; inputCls: string;
}) {
  return (
    <>
      {FIELDS.map(([key, label]) => (
        <div key={key}>
          <label className={labelCls} htmlFor={`asv-${key}`}>{label}</label>
          <input id={`asv-${key}`} type="text" maxLength={200} value={value[key] ?? ''} onChange={(e) => onChange({ ...value, [key]: e.target.value })} className={inputCls} />
        </div>
      ))}
    </>
  );
}

type ScanSummary = {
  findingCount: number; hostCount: number; pass: number; fail: number; complianceStatus: string;
  notices: string[]; inactive: string[]; review: { ip: string; port: string; qid: string; title: string; flags: string[] }[];
};

type Preview = {
  components: { host: string; result: string }[];
  vulnerabilities: { component: string; title: string; severity: string; score: number | null; result: string }[];
  specialNotes: string[][]; fullNotes: string[];
};

function PreviewTable({ title, head, rows }: { title: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div>
      <h4 className="font-semibold text-white mb-1">{title}</h4>
      <div className="max-h-64 overflow-auto border border-gray-800 rounded-lg">
        <table className="w-full text-left">
          <thead className="bg-gray-900 sticky top-0"><tr>{head.map((h) => <th key={h} className="px-2 py-1 font-medium text-gray-400">{h}</th>)}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td className="px-2 py-1 text-gray-500" colSpan={head.length}>None</td></tr>}
            {rows.map((row, i) => (
              <tr key={i} className="border-t border-gray-800 align-top">
                {row.map((cell, j) => <td key={j} className={`px-2 py-1 break-words ${cell === 'Fail' ? 'text-red-400 font-semibold' : cell === 'Pass' ? 'text-emerald-400 font-semibold' : ''}`}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** ASV projects: upload the Qualys CSV, then generate the Executive or the Technical report from it. */
export function AsvReportPanel({ projectId, scanName, pdfName, canGenerate, onChanged }: {
  projectId: string; scanName?: string | null; pdfName?: string | null; canGenerate: boolean; onChanged: () => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const pdfInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [summary, setSummary] = useState<ScanSummary | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  if (!canGenerate) return null;

  const run = async (label: string, failure: string, work: () => Promise<void>) => {
    setBusy(label);
    try {
      await work();
    } catch (error: any) {
      toast(error.response?.data?.message || error.message || failure, 'error');
    } finally {
      setBusy(null);
    }
  };

  // A rejected scan stays on screen with its reason: a toast is gone before the file can be fixed.
  const upload = async (file: File, kind: 'scan' | 'pdf') => {
    const [type, limit, expected] = kind === 'scan' ? ['.csv', 10, 'the Qualys PCI scan results CSV'] : ['.pdf', 20, 'the Qualys PCI Technical Report PDF'];
    const wrong = !file.name.toLowerCase().endsWith(type) ? `it is not a ${type} file` : file.size > limit * 1024 * 1024 ? `it is larger than ${limit} MB` : null;
    if (wrong) {
      setUploadError(`${file.name} was not uploaded: ${wrong}. Choose ${expected}.`);
      return;
    }
    setBusy(kind === 'scan' ? 'upload' : 'pdf');
    setUploadError(null);
    setPreview(null);
    if (kind === 'scan') setSummary(null);
    const progress = { loaded: 0 };
    const started = Date.now();
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await api.post(`/reports/asv-${kind}/${projectId}`, body, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (e) => { progress.loaded = e.loaded; },
      });
      if (kind === 'scan') setSummary(res.data);
      else toast(`PDF checked against the scan: patches for ${res.data.hostsWithPatches} host(s), ${res.data.specialNotes + res.data.fullNotes} note(s).`, 'success');
      onChanged();
    } catch (error: any) {
      const status = error.response?.status;
      // PMIS's own 4xx messages name the problem; "Internal server error" and Multer's "File too large" do not.
      const reason = status === 413
        ? `The file is larger than ${kind === 'scan' ? 10 : 20} MB, or than a proxy in front of PMIS allows.`
        : describeUploadError(status >= 500 ? { response: { status } } : error, { fileSize: file.size, uploaded: progress.loaded, elapsed: (Date.now() - started) / 1000 });
      setUploadError(`${file.name} was not uploaded. ${reason}${status === 400 && (kind === 'scan' ? scanName : pdfName) ? ` ${kind === 'scan' ? scanName : pdfName} is still in use.` : ''}`);
    } finally {
      setBusy(null);
    }
  };

  const generate = (variant: 'EXECUTIVE' | 'TECHNICAL') =>
    run(variant, 'Report generation failed', async () => {
      const queued = await api.post('/reports/generate', { projectId, variant });
      let { status } = queued.data;
      while (status === 'PENDING') {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const poll = await api.get(`/reports/generate/${queued.data.reportId}/status`);
        status = poll.data.status;
        if (status === 'COMPLETED' && poll.data.docxUrl) triggerDownload(poll.data.docxUrl, poll.data.fileName);
        if (status === 'FAILED') throw new Error(poll.data.error || 'Report generation failed');
      }
      onChanged();
    });

  const showPreview = () => (preview ? setPreview(null) : run('preview', 'Preview failed', async () => {
    setPreview((await api.get(`/reports/asv-preview/${projectId}`)).data);
  }));

  const button = 'flex items-center gap-2 px-4 py-2 rounded-lg text-sm bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-500/20 transition-all disabled:opacity-50';
  const icon = (label: string, Icon: typeof FileText) => (busy === label ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />);

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-white mr-auto">ASV scan report</h3>
        <input ref={input} type="file" accept=".csv" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file, 'scan'); }} />
        <input ref={pdfInput} type="file" accept=".pdf" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file, 'pdf'); }} />
        <button onClick={() => input.current?.click()} disabled={!!busy} className={button}>{icon('upload', Upload)}{scanName ? 'Replace scan CSV' : 'Upload scan CSV'}</button>
        <button onClick={() => pdfInput.current?.click()} disabled={!!busy || !scanName} className={button}>{icon('pdf', Upload)}{pdfName ? 'Replace Qualys Technical Report (PDF)' : 'Upload Qualys Technical Report (PDF)'}</button>
        <button onClick={showPreview} disabled={!!busy || !scanName} aria-expanded={!!preview} className={button}>{icon('preview', Eye)}{preview ? 'Hide preview' : 'Preview Parts 2, 3a, 3b, 3c'}</button>
        <button onClick={() => generate('EXECUTIVE')} disabled={!!busy || !scanName} className={button}>{icon('EXECUTIVE', FileText)}Executive report</button>
        <button onClick={() => generate('TECHNICAL')} disabled={!!busy || !scanName} className={button}>{icon('TECHNICAL', FileText)}Technical report</button>
      </div>
      <p className="text-xs text-gray-400">{scanName ? `Scan: ${scanName}` : 'Upload the Qualys PCI scan CSV to enable the reports.'}</p>
      {scanName && <p className="text-xs text-gray-400">{pdfName ? `PDF: ${pdfName}` : 'No PDF: reports leave out applicable patches and Part 3b/3c notes. Replacing the CSV removes the PDF.'}</p>}
      <ul className="text-xs text-gray-400 list-disc pl-4 space-y-0.5">
        <li><span className="text-gray-300">Step 1, CSV (required, up to 10 MB):</span> the Qualys PCI scan results downloaded as CSV, unedited. Not the Open Services or Asset report.</li>
        <li><span className="text-gray-300">Step 2, PDF (optional, up to 20 MB):</span> the Qualys &quot;PCI Technical Report&quot; of the <em>same scan</em>. Not the Executive Report or a scanned copy. It is refused if its hosts, failing count or date differ from the CSV.</li>
      </ul>
      {uploadError && <p className="text-xs text-red-400 break-words" role="alert">{uploadError}</p>}
      {preview && (
        <div className="text-xs text-gray-300 space-y-3">
          <PreviewTable title="Part 2. Component Compliance Summary" head={['Component', 'Result']} rows={preview.components.map((c) => [c.host, c.result])} />
          <PreviewTable title="Part 3a. Vulnerabilities Noted for each Component" head={['Component', 'Vulnerability', 'Severity', 'CVSS', 'Status']}
            rows={preview.vulnerabilities.map((v) => [v.component, v.title, v.severity, v.score ?? 'N/A', v.result])} />
          <PreviewTable title="Part 3b. Special Notes to Scan Customer by Component" head={['Component', 'Special Note', 'Item Noted', "Scan customer's description"]} rows={preview.specialNotes} />
          <PreviewTable title="Part 3c. Special Notes" head={['Note']} rows={preview.fullNotes.map((n) => [n])} />
          {!pdfName && <p className="text-amber-400">Parts 3b and 3c come from the Qualys Technical Report PDF, which is not uploaded.</p>}
        </div>
      )}
      {summary && (
        <div className="text-xs text-gray-300 space-y-1" role="status">
          <p>{summary.hostCount} hosts, {summary.findingCount} findings, {summary.pass} pass, {summary.fail} fail: {summary.complianceStatus}</p>
          {summary.inactive.length > 0 && <p className="text-amber-400 break-words">Not active: {summary.inactive.join(', ')}</p>}
          {summary.notices.map((n) => <p key={n} className="text-amber-400">Scan notice: {n}</p>)}
          {summary.review.length > 0 && (
            <ul className="max-h-40 overflow-auto text-amber-400">
              {summary.review.map((r, i) => <li key={i}>Check {r.ip} {r.port} {r.title}: {r.flags.join(' ')}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
