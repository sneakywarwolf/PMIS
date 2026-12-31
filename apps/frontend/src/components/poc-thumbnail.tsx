'use client';

// A small picture of an attached screenshot, enlarged on click, so that a wrong one is caught before it is in a report.
import { useEffect, useState } from 'react';
import { ImageOff, Loader2, X } from 'lucide-react';
import { api } from '@/contexts/auth-context';

export function PocThumbnail({ findingId, path, preview, label }: {
  /** The saved finding, if any. */
  findingId?: string;
  path: string;
  /** An object URL of the file just chosen, for one that is not saved to a finding yet. */
  preview?: string;
  label: string;
}) {
  const [url, setUrl] = useState(preview);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (preview) return setUrl(preview);
    if (!findingId) return setFailed(true);
    let objectUrl = '';
    let gone = false;
    api.get(`/findings/${findingId}/poc-image`, { params: { key: path }, responseType: 'blob' })
      .then((r) => {
        if (gone) return;
        objectUrl = URL.createObjectURL(r.data);
        setUrl(objectUrl);
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [findingId, path, preview]);

  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);

  if (!url) {
    return (
      <span className="flex h-12 w-16 shrink-0 items-center justify-center rounded border border-gray-700 text-gray-500" title={failed ? 'No preview' : 'Loading'}>
        {failed ? <ImageOff className="h-4 w-4" aria-hidden="true" /> : <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
      </span>
    );
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`Enlarge ${label}`} className="shrink-0 overflow-hidden rounded border border-gray-700 hover:border-emerald-500">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" className="h-12 w-16 object-cover" />
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={label} onClick={() => setOpen(false)} className="fixed inset-0 z-[250] flex items-center justify-center bg-black/85 p-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={label} className="max-h-full max-w-full rounded-lg object-contain" />
          <button type="button" autoFocus aria-label="Close preview" className="absolute right-4 top-4 rounded-lg bg-gray-800 p-2 text-white hover:bg-gray-700">
            <X className="h-5 w-5" />
          </button>
        </div>
      )}
    </>
  );
}
