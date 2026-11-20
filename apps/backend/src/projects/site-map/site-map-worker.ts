import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
import { SiteMapImportResult, parseSiteMapBuffer } from '../../common/site-map-import.util';

/**
 * Runs the Site Map parse in a worker thread with its own heap cap, so a large workbook (SheetJS reads the whole
 * file, it cannot stream) never blocks the API's event loop and cannot take the API process down with it: an
 * out-of-memory in the thread only rejects this promise.
 */
/** A parse still running after this long is stopped (a malformed file must not hold the worker forever). */
const JOB_TIMEOUT_MS = Math.max(10_000, parseInt(process.env.SITE_MAP_JOB_TIMEOUT_MS || '', 10) || 10 * 60 * 1000);
const WORKER_HEAP_MB = Math.max(128, parseInt(process.env.SITE_MAP_WORKER_HEAP_MB || '', 10) || 768);

export interface SiteMapThreadMessage {
  type: 'progress' | 'done' | 'error';
  processed?: number;
  result?: SiteMapImportResult;
  message?: string;
  /** True for a problem with the file (do not retry); false for a crash / limit (a retry may succeed). */
  permanent?: boolean;
}

if (!isMainThread && workerData?.kind === 'site-map-parse') {
  const post = (m: SiteMapThreadMessage) => parentPort!.postMessage(m);
  parseSiteMapBuffer(Buffer.from(workerData.buffer), workerData.fileName, { onProgress: (processed) => post({ type: 'progress', processed }) })
    .then((result) => post({ type: 'done', result }))
    .catch((e: any) => post({ type: 'error', message: e?.response?.message ?? e?.message ?? 'Could not read the file.', permanent: !!e?.getStatus }));
}

export function parseSiteMapInThread(buffer: Buffer, fileName: string, onProgress: (processed: number) => void): Promise<SiteMapImportResult> {
  // Under ts-jest/ts-node this file is .ts and cannot be loaded as a worker: parse inline (tests only).
  if (__filename.endsWith('.ts')) return parseSiteMapBuffer(buffer, fileName, { onProgress });
  return new Promise((resolve, reject) => {
    const copy = new Uint8Array(buffer); // the thread gets its own copy; the caller's buffer is released right after
    const worker = new Worker(__filename, {
      workerData: { kind: 'site-map-parse', buffer: copy, fileName },
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error('The import took too long and was stopped.'), { permanent: false }))), JOB_TIMEOUT_MS);
    worker.on('message', (m: SiteMapThreadMessage) => {
      if (m.type === 'progress') onProgress(m.processed ?? 0);
      else if (m.type === 'done') finish(() => resolve(m.result!));
      else finish(() => reject(Object.assign(new Error(m.message), { permanent: !!m.permanent })));
    });
    worker.on('error', (e) => finish(() => reject(Object.assign(new Error(/heap|memory/i.test(String(e?.message)) ? `The file is too large to process within the ${WORKER_HEAP_MB} MB worker limit.` : `Import worker failed: ${e?.message}`), { permanent: false }))));
    worker.on('exit', (code) => finish(() => reject(Object.assign(new Error(`Import worker stopped unexpectedly (exit ${code}).`), { permanent: false }))));
  });
}
