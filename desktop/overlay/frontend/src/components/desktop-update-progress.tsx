'use client';

// Desktop edition only, on About: how far the update being fetched has got.
import { useEffect, useState } from 'react';

type State = { version: string; percent: number; installing?: boolean } | null;

export function DesktopUpdateProgress() {
  const [state, setState] = useState<State>(null);
  useEffect(() => (window as any).pmisDesktop?.onUpdateProgress?.(setState), []);
  if (!state) return null;
  return (
    <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
      <p role="status" className="text-sm text-emerald-300">
        {state.installing ? `Installing version ${state.version}. PMIS restarts by itself.` : `Downloading version ${state.version}: ${state.percent}%`}
      </p>
      <div role="progressbar" aria-label="Update download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.percent} className="h-2 overflow-hidden rounded-full bg-gray-700">
        <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-300" style={{ width: `${state.percent}%` }} />
      </div>
    </div>
  );
}
