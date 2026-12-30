// The bulk template import in progress, held outside the page: leaving Reports and coming back still shows where it is,
// and the import itself carries on. A reload of the whole window still loses the display.
import { api } from '@/contexts/auth-context';

export type BulkResult = { path: string; status: 'activated' | 'uploaded' | 'failed'; message?: string };
// `sent` is the upload's percentage; `done` counts the templates the server has finished.
export type BulkProgress = { sent: number; done: number; total: number; current: string | null; finished: boolean; failed: number };
export type BulkState = { userId: string; running: boolean; progress: BulkProgress | null; summary: string; results: BulkResult[] };

const IDLE: BulkState = { userId: '', running: false, progress: null, summary: '', results: [] };
const POLL_MS = 700;
let state = IDLE;
const listeners = new Set<() => void>();
const set = (patch: Partial<BulkState>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};
const progress = (patch: Partial<BulkProgress>) => state.progress && set({ progress: { ...state.progress, ...patch } });

export const subscribeBulkImport = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const bulkImportState = () => state;
export const idleBulkImport = () => IDLE;
/** Forgets a finished import; a running one is left alone. */
export const clearBulkImport = () => { if (!state.running) set(IDLE); };

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g,
  (c) => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16)));

export async function startBulkImport(
  userId: string,
  zip: File,
  chosen: { path: string; category: string | null; subTypes: string[]; activate?: boolean }[],
  { activate, effectiveFrom }: { activate: boolean; effectiveFrom: string },
  toast: (message: string, type?: 'success' | 'error' | 'info') => void,
) {
  if (state.running) return;
  set({ userId, running: true, summary: '', results: [], progress: { sent: 0, done: 0, total: chosen.length, current: null, finished: false, failed: 0 } });
  toast(`Importing ${chosen.length} template(s)…`, 'info');
  const progressId = newId();
  // Only feeds the bar: a poll that fails is ignored, and the import's own answer says what happened.
  let over = false;
  const poll = async () => {
    while (!over) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const now = await api.get(`/reports/templates/bulk/progress/${progressId}`).then((r) => r.data.progress, () => null);
      if (now && !over && state.progress) progress({ sent: 100, done: Math.max(state.progress.done, now.done), current: now.current });
    }
  };
  void poll();

  const data = new FormData();
  data.append('file', zip);
  for (const [key, value] of Object.entries({ items: JSON.stringify(chosen), activate: String(activate), effectiveFrom, progressId })) data.append(key, value);
  try {
    const response = await api.post('/reports/templates/bulk/import', data, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: (e) => { if (e.total && state.progress) progress({ sent: Math.max(state.progress.sent, Math.round((e.loaded / e.total) * 100)) }); },
    });
    const results: BulkResult[] = response.data.results;
    const failed = results.filter((r) => r.status === 'failed');
    // Uploaded, but not activated although that was asked for: the message says why.
    const held = results.filter((r) => r.status !== 'failed' && r.message);
    const imported = results.length - failed.length;
    const summary = `${imported} of ${results.length} template(s) imported successfully${activate ? `, ${results.filter((r) => r.status === 'activated').length} activated` : ''}.`;
    set({ running: false, results, summary, progress: { sent: 100, done: results.length, total: results.length, current: null, finished: true, failed: failed.length } });
    if (imported) toast(summary, held.length ? 'info' : 'success');
    for (const r of failed.slice(0, 3)) toast(`${r.path} failed: ${r.message}`, 'error');
    if (failed.length > 3) toast(`${failed.length - 3} more template(s) failed. See the list on Upload Template.`, 'error');
    if (held.length) toast(`${held.length} template(s) were uploaded but not activated. See the list on Upload Template.`, 'info');
  } catch (error: any) {
    const reason = [error.response?.data?.message || error.message || 'Bulk upload failed'].flat().join(' ');
    set({ running: false, progress: null, summary: `Failed: ${reason}` });
    toast(reason, 'error');
  } finally {
    over = true;
  }
}
