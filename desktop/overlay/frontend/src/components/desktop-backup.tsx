'use client';

// Desktop edition only, at the foot of the menu: when the data was last backed up, and a way to do it now.
import { useEffect, useState } from 'react';
import { DatabaseBackup } from 'lucide-react';

/** "today", "yesterday", "12 days ago" or "never". Days are calendar days, not spans of 24 hours. */
export function backupAge(last: string | null, now = new Date()) {
  const then = last ? new Date(last) : null;
  if (!then || Number.isNaN(then.getTime())) return 'never';
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((day(now) - day(then)) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

export function DesktopBackup() {
  const [info, setInfo] = useState<{ last: string | null } | null>(null);

  useEffect(() => {
    const bridge = (window as any).pmisDesktop;
    if (!bridge?.backupInfo) return;
    const load = () => bridge.backupInfo().then((i: any) => i && setInfo(i));
    load();
    return bridge.onBackedUp?.(load);
  }, []);

  if (!info) return null;
  const age = backupAge(info.last);
  return (
    <div className="mb-2 flex items-center justify-between gap-2 px-3 text-xs">
      <span className={age === 'never' ? 'text-amber-400' : 'text-gray-500'} title={info.last ? new Date(info.last).toLocaleString() : undefined}>
        Last backup: {age}
      </span>
      <button type="button" onClick={() => (window as any).pmisDesktop.backUpNow()} className="flex items-center gap-1 rounded px-1.5 py-1 text-emerald-400 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50">
        <DatabaseBackup className="h-3.5 w-3.5" /> Back up now
      </button>
    </div>
  );
}
