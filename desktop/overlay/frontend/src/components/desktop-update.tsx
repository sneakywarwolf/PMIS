'use client';

// Desktop edition only, on About: when to install a newer version, and how far it has got. The shell decides what is
// on offer (only a signed release) and does the work; this page only asks.
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download } from 'lucide-react';

type State = {
  available: string | null;
  pending: { version: string; mode: 'close' | 'at'; at?: string } | null;
  progress: { version: string; percent: number; installing?: boolean } | null;
  error?: string | null;
};

const inAnHour = () => {
  const d = new Date(Date.now() + 60 * 60_000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function DesktopUpdate() {
  const [state, setState] = useState<State | null>(null);
  const [menu, setMenu] = useState(false);
  const [when, setWhen] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const bridge = () => (window as any).pmisDesktop;

  useEffect(() => {
    bridge()?.updateState?.().then((s: State | null) => s && setState(s));
    return bridge()?.onUpdate?.(setState);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close); };
  }, [menu]);

  const act = (action: 'now' | 'close' | 'at' | 'cancel', at?: string) => {
    setMenu(false);
    setWhen(null);
    bridge()?.updateAction?.(action, at);
  };

  if (!state || (!state.available && !state.pending && !state.progress)) return null;
  const { progress, pending, available, error } = state;
  const item = 'block w-full px-3 py-2 text-left text-sm text-gray-200 hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none';
  const main = 'flex items-center gap-2 bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50';

  if (progress) {
    return (
      <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
        <p role="status" className="text-sm text-emerald-300">
          {progress.installing ? `Installing version ${progress.version}. PMIS restarts by itself.` : `Downloading version ${progress.version}: ${progress.percent}%`}
        </p>
        <div role="progressbar" aria-label="Update download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent} className="h-2 overflow-hidden rounded-full bg-gray-700">
          <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-300" style={{ width: `${progress.percent}%` }} />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-sm text-emerald-300">
          {!pending ? `Version ${available} is available.`
            : pending.mode === 'close' ? `Version ${pending.version} is downloaded. It installs when you close PMIS.`
            : `Version ${pending.version} is downloaded. It installs on ${new Date(pending.at!).toLocaleString()}.`}
        </p>
        <div ref={box} className="relative flex">
          <button type="button" onClick={() => act('now')} className={`${main} rounded-l-lg`}>
            <Download className="h-4 w-4" /> Update now
          </button>
          <button type="button" aria-label="More update options" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} className={`${main} rounded-r-lg border-l border-emerald-400/40 !px-2`}>
            <ChevronDown className="h-4 w-4" />
          </button>
          {menu && (
            <div role="menu" className="absolute right-0 top-full z-20 mt-1 w-64 overflow-hidden rounded-lg border border-gray-700 bg-gray-900 shadow-xl">
              <button type="button" role="menuitem" className={item} onClick={() => act('close')}>Download now, install when I close PMIS</button>
              <button type="button" role="menuitem" className={item} onClick={() => { setMenu(false); setWhen(inAnHour()); }}>Schedule…</button>
              {pending && <button type="button" role="menuitem" className={item} onClick={() => act('cancel')}>Cancel the waiting update</button>}
            </div>
          )}
        </div>
      </div>
      {when !== null && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); act('at', new Date(when).toISOString()); }}>
          <label className="text-sm text-gray-300">
            Install on
            <input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} className="ml-2" />
          </label>
          <button type="submit" className={`${main} rounded-lg`}>Schedule update</button>
          <button type="button" onClick={() => setWhen(null)} className="rounded-lg px-3 py-2 text-sm text-gray-300 hover:bg-white/5">Cancel</button>
          <p className="w-full text-xs text-gray-400">PMIS downloads the update now and installs it at that time if it is open. If it is closed then, it asks when you next open it.</p>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
    </div>
  );
}

/** The "Latest version" row when the page's own look-up failed: the shell may still have found a signed release. */
export function DesktopLatest({ otherwise }: { otherwise: string }) {
  const [available, setAvailable] = useState<string | null>(null);
  useEffect(() => {
    const bridge = (window as any).pmisDesktop;
    bridge?.updateState?.().then((s: State | null) => setAvailable(s?.available ?? null));
    return bridge?.onUpdate?.((s: State) => setAvailable(s.available));
  }, []);
  return <>{available ? `v${available} — update available` : otherwise}</>;
}
