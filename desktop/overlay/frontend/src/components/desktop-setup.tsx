'use client';

// Desktop edition only: what a new installation needs before its first report.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Circle, X } from 'lucide-react';
import { api, useAuth } from '@/contexts/auth-context';

const DISMISSED = 'pmis-setup-dismissed';
type State = { contacts: boolean; templates: boolean; backup: boolean };

export function DesktopSetup() {
  const { user } = useAuth();
  const [state, setState] = useState<State | null>(null);

  const load = async () => {
    const [me, templates, backup] = await Promise.all([
      api.get('/users/profile').then((r) => r.data),
      api.get('/reports/templates').then((r) => r.data),
      (window as any).pmisDesktop?.backupStatus() ?? false,
    ]);
    setState({ contacts: Boolean(me.fullName && me.designation), templates: templates.length > 0, backup });
  };

  useEffect(() => {
    if (user && !localStorage.getItem(DISMISSED)) load().catch(() => {});
  }, [user?.id]);

  if (!state || (state.contacts && state.templates && state.backup)) return null;

  const action = 'ml-auto shrink-0 rounded-lg border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:bg-white/5';
  const steps = [
    { done: state.contacts, text: 'Your name and designation, and your Team Lead and Manager, as printed on reports', action: <Link href="/dashboard/contacts" className={action}>Report Contacts</Link> },
    { done: state.templates, text: 'Your report templates (a .zip imports them all at once)', action: <Link href="/dashboard/reports" className={action}>Add templates</Link> },
    { done: state.backup, text: 'A daily backup to a folder of your choice', action: <button type="button" className={action} onClick={async () => { await (window as any).pmisDesktop?.setUpBackup(); await load(); }}>Set up</button> },
  ];

  return (
    <section className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4" aria-label="Set up PMIS">
      <div className="mb-3 flex items-center">
        <h2 className="text-sm font-semibold text-white">Before your first report</h2>
        <button type="button" aria-label="Do not show this again" title="Do not show this again" className="ml-auto text-gray-500 hover:text-white"
          onClick={() => { localStorage.setItem(DISMISSED, '1'); setState(null); }}><X className="w-4 h-4" /></button>
      </div>
      <ul className="space-y-2">
        {steps.map((s) => (
          <li key={s.text} className="flex items-center gap-3 text-sm">
            {s.done ? <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" /> : <Circle className="w-4 h-4 shrink-0 text-gray-600" />}
            <span className={s.done ? 'text-gray-500 line-through' : 'text-gray-300'}>{s.text}</span>
            {!s.done && s.action}
          </li>
        ))}
      </ul>
    </section>
  );
}
