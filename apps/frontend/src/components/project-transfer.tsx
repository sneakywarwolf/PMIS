'use client';

// Hand one project to another PMIS: export it as a .pmisproject file, or create a project from one.
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { Download, FolderInput, Upload } from 'lucide-react';
import { api } from '@/contexts/auth-context';
import { useToast } from '@/components/toast-provider';
import { downloadBlob } from '@/lib/download';

const field = 'w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 focus:border-emerald-500 text-sm';
const secondary = 'flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-700 text-gray-300 hover:bg-white/5 transition-all text-sm';

/** The server's message, also when it arrives as a file because a file was asked for. */
async function reason(e: any): Promise<string> {
  let data = e.response?.data;
  if (data instanceof Blob) data = await data.text().then(JSON.parse).catch(() => undefined);
  return [data?.message ?? e.message].flat().join(' ');
}

function PassphraseDialog({ open, title, hint, action, onClose, onSubmit }: {
  open: boolean; title: string; hint: string; action: string; onClose: () => void; onSubmit: (passphrase: string) => Promise<void>;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => { setPassphrase(''); onClose(); };
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o && !busy) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[150] bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[160] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-gray-700 bg-gray-900/95 p-5 shadow-2xl">
          <Dialog.Title className="text-sm font-semibold text-white">{title}</Dialog.Title>
          <Dialog.Description className="mt-1 mb-3 text-sm text-gray-400">{hint}</Dialog.Description>
          <form onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try { await onSubmit(passphrase); setPassphrase(''); } finally { setBusy(false); }
          }}>
            <input type="password" autoComplete="off" aria-label="Passphrase" placeholder="Passphrase (optional)" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} className={field} data-no-dirty />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={close} disabled={busy} className="px-4 py-1.5 rounded-lg text-sm text-gray-300 hover:bg-white/5">Cancel</button>
              <button type="submit" disabled={busy} className="px-4 py-1.5 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50">{busy ? 'Working…' : action}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ExportProjectButton({ projectId }: { projectId: string }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);

  const run = async (passphrase: string) => {
    try {
      const response = await api.post(`/projects/${projectId}/export`, { passphrase }, { responseType: 'blob' });
      const name = /filename="([^"]+)"/.exec(response.headers['content-disposition'] ?? '')?.[1] ?? 'project.pmisproject';
      downloadBlob(response.data, name);
      setOpen(false);
    } catch (e) {
      toast(await reason(e), 'error');
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={secondary} title="Export this project, its findings and PoC images"><Upload className="w-4 h-4" /> Project Export</button>
      <PassphraseDialog open={open} title="Export project" action="Export" onClose={() => setOpen(false)} onSubmit={run}
        hint="The file holds the client's findings and evidence. A passphrase (8 characters or more) encrypts it; without one, anyone with the file can read it." />
    </>
  );
}

export function ImportProjectButton() {
  const toast = useToast();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);

  const run = async (passphrase: string) => {
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    body.append('passphrase', passphrase);
    try {
      // Without this the client's JSON default turns the form into JSON and the file is lost.
      const { data } = await api.post('/projects/import', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      toast(`Imported "${data.name}": ${data.findings} finding(s), ${data.images} image(s)`, 'success');
      setFile(null);
      router.push(`/dashboard/projects/${data.id}`);
    } catch (e) {
      toast(await reason(e), 'error');
    }
  };

  // The file picker can be switched to "All files", so what was picked is looked at too.
  const choose = (picked: File | null) => {
    if (picked && !/\.pmisproject$/i.test(picked.name)) return toast('Choose a PMIS project file (.pmisproject).', 'error');
    setFile(picked);
  };

  return (
    <>
      <input ref={input} type="file" accept=".pmisproject" className="hidden" onChange={(e) => { choose(e.target.files?.[0] ?? null); e.target.value = ''; }} />
      <button type="button" onClick={() => input.current?.click()} className={secondary}><FolderInput className="w-4 h-4" /> Import Project</button>
      <PassphraseDialog open={Boolean(file)} title="Import project" action="Import" onClose={() => setFile(null)} onSubmit={run}
        hint={`${file?.name ?? ''}: enter its passphrase, or leave empty if it has none.`} />
    </>
  );
}
