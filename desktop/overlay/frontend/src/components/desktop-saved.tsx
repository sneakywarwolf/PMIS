'use client';

// Desktop edition only: after a file is saved, offer to show it in its folder.
import { useEffect, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';

export function DesktopSaved() {
  const [name, setName] = useState('');

  useEffect(() => {
    let later: ReturnType<typeof setTimeout>;
    const stop = (window as any).pmisDesktop?.onSaved((file: string) => {
      setName(file);
      clearTimeout(later);
      later = setTimeout(() => setName(''), 12000);
    });
    return () => { clearTimeout(later); stop?.(); };
  }, []);

  if (!name) return null;
  return (
    <div role="status" className="fixed bottom-4 left-1/2 z-[250] flex -translate-x-1/2 items-center gap-3 rounded-xl border border-emerald-500/30 bg-gray-900/90 px-4 py-3 text-sm shadow-2xl backdrop-blur-md">
      <span className="max-w-[24rem] truncate text-gray-200">Saved {name}</span>
      <button type="button" onClick={() => (window as any).pmisDesktop?.showSaved()} className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500">
        <FolderOpen className="w-4 h-4" /> Show in folder
      </button>
      <button type="button" onClick={() => setName('')} aria-label="Dismiss" className="text-gray-500 hover:text-white"><X className="w-4 h-4" /></button>
    </div>
  );
}
