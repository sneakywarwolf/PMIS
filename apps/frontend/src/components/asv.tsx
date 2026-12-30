'use client';

import { useRef, useState } from 'react';
import { FileText, Loader2, Upload } from 'lucide-react';
import { api } from '@/contexts/auth-context';
import { triggerDownload } from '@/lib/download';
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
  notices: string[]; review: { ip: string; port: string; qid: string; title: string; flags: string[] }[];
};

/** ASV projects: upload the Qualys CSV, then generate the Executive or the Technical report from it. */
export function AsvReportPanel({ projectId, scanName, canGenerate, onChanged }: {
  projectId: string; scanName?: string | null; canGenerate: boolean; onChanged: () => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [summary, setSummary] = useState<ScanSummary | null>(null);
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

  const upload = (file: File) =>
    run('upload', 'Scan upload failed', async () => {
      const body = new FormData();
      body.append('file', file);
      const res = await api.post(`/reports/asv-scan/${projectId}`, body, { headers: { 'Content-Type': 'multipart/form-data' } });
      setSummary(res.data);
      onChanged();
    });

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

  const button = 'flex items-center gap-2 px-4 py-2 rounded-lg text-sm bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-500/20 transition-all disabled:opacity-50';
  const icon = (label: string, Icon: typeof FileText) => (busy === label ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />);

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-white mr-auto">ASV scan report</h3>
        <input ref={input} type="file" accept=".csv" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file); }} />
        <button onClick={() => input.current?.click()} disabled={!!busy} className={button}>{icon('upload', Upload)}{scanName ? 'Replace scan CSV' : 'Upload scan CSV'}</button>
        <button onClick={() => generate('EXECUTIVE')} disabled={!!busy || !scanName} className={button}>{icon('EXECUTIVE', FileText)}Executive report</button>
        <button onClick={() => generate('TECHNICAL')} disabled={!!busy || !scanName} className={button}>{icon('TECHNICAL', FileText)}Technical report</button>
      </div>
      <p className="text-xs text-gray-400">{scanName ? `Scan: ${scanName}` : 'Upload the Qualys PCI scan CSV to enable the reports.'}</p>
      {summary && (
        <div className="text-xs text-gray-300 space-y-1" role="status">
          <p>{summary.hostCount} hosts, {summary.findingCount} findings, {summary.pass} pass, {summary.fail} fail: {summary.complianceStatus}</p>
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
