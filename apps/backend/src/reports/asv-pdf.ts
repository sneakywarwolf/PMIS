// Qualys PCI Technical Report PDF -> the parts an ASV report takes from it, each checked against the scan CSV.
// Nothing here guesses: whatever cannot be read for certain, or does not agree with the scan, refuses the file.
import { Worker } from 'worker_threads';
import { classify, Scan } from './asv-scan';

export type PdfText = { x: number; y: number; text: string };
/** `rules` are the y positions of the page's horizontal lines (table row borders). */
export type PdfPage = { texts: PdfText[]; rules: number[] };
export type AsvPdf = {
  /** Host -> "Applicable patches" text, only for hosts that have them. */
  patches: Record<string, string>;
  /** Part 3b rows: component, special note, item noted, scan customer's description. */
  specialNotes: string[][];
  /** Part 3c paragraphs. */
  fullNotes: string[];
};

const MAX_PAGES = 3000;
const PARSE_TIMEOUT_MS = 90_000;
/** How much the server may grow while one file is parsed. */
const MAX_PARSE_GROWTH = 1.5 * 1024 ** 3;
/** And its total size: growth alone would creep up if memory from earlier files stayed resident. */
const MAX_SERVER_RSS = 3 * 1024 ** 3;
const MAX_HOSTS = 10_000;
const FOOTER_Y = 46.5;
/** A paragraph ends where the gap between two lines is larger than this (line spacing is about 0.55). */
const PARAGRAPH_GAP = 0.8;

// Parsing runs in its own thread: the file is untrusted and large ones take seconds of CPU.
const WORKER = `
const { parentPort, workerData } = require('worker_threads');
const PDFParser = require(workerData.lib);
console.log = console.warn = () => {};
// The library turns font data into code with new Function (the pdf.js family's way in for hostile files): off.
globalThis.Function = function () { throw new Error('code generation is disabled'); };
const parser = new PDFParser(null, 1);
const fail = () => parentPort.postMessage({ error: true });
const decode = (t) => { try { return decodeURIComponent(t); } catch { return t; } };
parser.on('pdfParser_dataError', fail);
parser.on('pdfParser_dataReady', (data) => {
  if (data.Pages.length > workerData.maxPages) return fail();
  parentPort.postMessage({ pages: data.Pages.map((p) => ({
    texts: p.Texts.map((t) => ({ x: t.x, y: t.y, text: decode(t.R.map((r) => r.T).join('')) })),
    rules: p.HLines.map((l) => l.y),
  })) });
});
parser.parseBuffer(Buffer.from(workerData.bytes));
`;

let queue: Promise<unknown> = Promise.resolve();
// ponytail: one parse at a time per server, so parallel uploads cannot multiply the memory; a pool if that gets slow.
export function readPdfPages(buffer: Buffer): Promise<PdfPage[]> {
  const run = queue.then(() => parsePdf(buffer));
  queue = run.catch(() => undefined);
  return run;
}

function parsePdf(buffer: Buffer): Promise<PdfPage[]> {
  const unreadable = new Error('The file could not be read as a PDF.');
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') return Promise.reject(unreadable);
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: { bytes: new Uint8Array(buffer), lib: require.resolve('pdf2json'), maxPages: MAX_PAGES },
      resourceLimits: { maxOldGenerationSizeMb: 768 },
    });
    let settled = false;
    const done = (result: PdfPage[] | null) => {
      // The thread's own exit, caused by terminate(), must not overrule the result already received.
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      // Settled only once the thread is gone, so the next file in the queue does not measure from its memory.
      void worker.terminate().finally(() => (result ? resolve(result) : reject(unreadable)));
    };
    const timer = setTimeout(() => done(null), PARSE_TIMEOUT_MS);
    // resourceLimits covers only the JS heap; decoded PDF streams live outside it.
    // ponytail: polled, so one huge allocation can outrun it; a child process under an OS memory limit if that matters.
    const before = process.memoryUsage().rss;
    const watch = setInterval(() => {
      const { rss } = process.memoryUsage();
      if (rss - before > MAX_PARSE_GROWTH || rss > MAX_SERVER_RSS) done(null);
    }, 50);
    worker.once('message', (m) => done(m.pages ?? null));
    worker.once('error', () => done(null));
    worker.once('exit', () => done(null));
  });
}

type Line = { page: number; y: number; texts: PdfText[]; text: string };

/** Pages as one run of text lines, top to bottom, without the page footer. */
function toLines(pages: PdfPage[]): Line[] {
  return pages.flatMap((p, page) => {
    const rows = new Map<number, PdfText[]>();
    for (const t of p.texts) {
      if (t.y >= FOOTER_Y) continue;
      const row = rows.get(t.y);
      if (row) row.push(t);
      else rows.set(t.y, [t]);
    }
    return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([y, texts]) => {
      texts.sort((a, b) => a.x - b.x);
      return { page, y, texts, text: texts.map((t) => t.text).join(' ').replace(/[\x00-\x1F\uFFFE\uFFFF]/g, ' ').replace(/\s+/g, ' ').trim() };
    }).filter((l) => l.text);
  });
}

const continues = (a: Line, b: Line) =>
  a.page === b.page ? b.y - a.y < PARAGRAPH_GAP : b.page === a.page + 1 && a.y > 42 && b.y < 4;

/** The "Applicable patches:" text of one comment block: from those words to the end of their paragraph. */
function patchesIn(block: Line[]): string {
  const start = block.findIndex((l) => l.text.includes('Applicable patches:'));
  if (start < 0) return '';
  let end = start + 1;
  while (end < block.length && continues(block[end - 1], block[end])) end++;
  const text = block.slice(start, end).map((l) => l.text).join(' ');
  return text.slice(text.indexOf('Applicable patches:') + 'Applicable patches:'.length).replace(/\s+/g, ' ').trim();
}

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

/** "a, b, c.d.e.1-c.d.e.4" -> every address. */
function hostList(lines: Line[], section: string): string[] {
  const joined = lines.map((l) => l.text).join(',');
  const hosts = new Set<string>();
  const add = (host: string) => {
    hosts.add(host);
    if (hosts.size > MAX_HOSTS) throw new Error(`More than ${MAX_HOSTS} addresses under ${section}.`);
  };
  let expanded = 0;
  for (const entry of joined.split(',').map((h) => h.trim()).filter((h) => h && h !== '-')) {
    const range = entry.split('-').map((s) => s.trim());
    if (range.length === 2 && range.every((s) => IPV4.test(s))) {
      const [from, to] = range.map((s) => s.split('.').map(Number));
      if ([...from, ...to].some((n) => n > 255) || from.slice(0, 3).join('.') !== to.slice(0, 3).join('.') || to[3] < from[3]) throw new Error(`Unreadable address range "${entry}" under ${section}.`);
      // Counted before expanding, so repeating one range cannot keep the server busy either.
      expanded += to[3] - from[3] + 1;
      if (expanded > MAX_HOSTS) throw new Error(`More than ${MAX_HOSTS} addresses under ${section}.`);
      for (let n = from[3]; n <= to[3]; n++) add(`${from.slice(0, 3).join('.')}.${n}`);
      continue;
    }
    if (!/^[A-Za-z0-9._:-]+$/.test(entry)) throw new Error(`Unreadable host "${entry.slice(0, 60)}" under ${section}.`);
    add(entry);
  }
  return [...hosts];
}

/** The lines between a heading and the next of the given headings. */
function section(lines: Line[], start: number, stops: RegExp): Line[] {
  const end = lines.findIndex((l, i) => i > start && stops.test(l.text));
  if (end < 0) throw new Error(`The end of "${lines[start].text}" was not found.`);
  return lines.slice(start + 1, end);
}

function only(lines: Line[], test: (l: Line) => boolean, what: string): number {
  const found = lines.flatMap((l, i) => (test(l) ? [i] : []));
  if (found.length !== 1) throw new Error(found.length ? `"${what}" appears more than once.` : `"${what}" was not found: upload the Qualys PCI Technical Report.`);
  return found[0];
}

/** The number printed on the line of a label (or just beside it, where the label wraps). */
function valueOf(lines: Line[], label: string, pattern: RegExp): string {
  const at = lines.findIndex((l) => l.text.includes(label));
  if (at >= 0) {
    for (const l of lines.slice(at, at + 4)) {
      if (l.page !== lines[at].page || l.y - lines[at].y > 0.6) break;
      const hit = l.texts.map((t) => t.text.trim()).find((t) => pattern.test(t));
      if (hit) return hit;
    }
  }
  throw new Error(`"${label}" was not found: upload the Qualys PCI Technical Report.`);
}

/** Part 3b: one row per pair of table borders, one cell per column of its heading. */
function specialNotesOf(pages: PdfPage[], lines: Line[]): string[][] {
  const start = only(lines, (l) => l.text.startsWith('Part 3b. Special Notes to Scan Customer'), 'Part 3b');
  const body = section(lines, start, /^Part 3c\./);
  const head = body.find((l) => l.texts.some((t) => t.text.trim() === 'Component') && l.texts.some((t) => t.text.trim() === 'Item Noted'));
  const note = head?.texts.find((t) => t.text.trim().startsWith('Special Note'));
  const item = head?.texts.find((t) => t.text.trim() === 'Item Noted');
  const description = head?.texts.find((t) => item && t.x > item.x);
  if (!head || !note || !item || !description) throw new Error('The columns of Part 3b could not be read.');
  const edges = [note.x, item.x, description.x].map((x) => x - 0.3);
  const rules = [...new Set(pages[head.page].rules)].sort((a, b) => a - b);
  const headerBottom = rules.find((y) => y > head.y + 0.2);

  const rows = new Map<string, Line[]>();
  for (const l of body) {
    if (l.page === head.page && headerBottom !== undefined && l.y < headerBottom - 0.2) continue;
    // Page furniture repeated on a following page is not part of the table.
    const i = l.page === head.page ? rules.findIndex((y) => y - 0.2 > l.y) : -1;
    if (i <= 0) throw new Error(`Part 3b text "${l.text.slice(0, 60)}" is not inside a table row, so its host cannot be established.`);
    const row = rows.get(String(i));
    if (row) row.push(l);
    else rows.set(String(i), [l]);
  }
  return [...rows.values()].map((row) => [0, 1, 2, 3].map((column) =>
    row.flatMap((l) => l.texts.filter((t) => edges.filter((x) => t.x >= x).length === column).map((t) => t.text.trim())).join(' ').trim(),
  )).filter((cells) => cells.some((c) => c && c !== '-'));
}

export function parseAsvPdf(pages: PdfPage[]) {
  const lines = toLines(pages);

  const scanned = only(lines, (l) => l.text === 'Hosts Scanned', 'Hosts Scanned');
  const heading = lines.slice(0, scanned).map((l) => l.text).lastIndexOf('Host Comments');
  if (heading < 0) throw new Error('"Host Comments" was not found.');
  const hostsScanned = hostList(section(lines, scanned, /^(Hosts Not Alive|Option Profile|Report Legend|Appendices)$/), 'Hosts Scanned');
  const dead = lines.findIndex((l, i) => i > scanned && l.text === 'Hosts Not Alive');
  const notAlive = dead < 0 ? [] : hostList(section(lines, dead, /^(Option Profile|Report Legend|Appendices)$/), 'Hosts Not Alive');

  // Host Comments: an address line, then that host's comment.
  const comments = new Map<string, string>();
  const commentLines = lines.slice(heading + 1, scanned);
  const hostAt = commentLines.flatMap((l, i) => (IPV4.test(l.text) ? [i] : []));
  hostAt.forEach((at, i) => {
    const ip = commentLines[at].text;
    if (comments.has(ip)) throw new Error(`Host Comments lists ${ip} twice.`);
    comments.set(ip, patchesIn(commentLines.slice(at + 1, hostAt[i + 1] ?? commentLines.length)));
  });

  // The same comment as printed after the host's findings: the two must agree.
  const plans = new Map<string, string>();
  const planAt = lines.flatMap((l, i) => (l.text.startsWith('Consolidated Solution/Correction Plan for ') ? [i] : []));
  planAt.forEach((at, i) => {
    const ip = lines[at].text.slice('Consolidated Solution/Correction Plan for '.length).split(' ')[0];
    if (plans.has(ip)) throw new Error(`Two correction plans for ${ip}.`);
    // Walks this plan only, so many plans do not rescan the whole file each.
    let next = at + 1;
    while (next < lines.length && next !== planAt[i + 1] && !lines[next].text.startsWith('Part 3b.')) next++;
    plans.set(ip, patchesIn(lines.slice(at + 1, next)));
  });

  const fullStart = only(lines, (l) => l.text.startsWith('Part 3c. Special Notes'), 'Part 3c');
  const full = section(lines, fullStart, /^Part 4a\./).filter((l) => l.text !== 'Note' && l.text !== '-');
  const fullNotes = full.reduce<string[]>((out, l, i) => {
    if (i && continues(full[i - 1], l)) out[out.length - 1] += ` ${l.text}`;
    else out.push(l.text);
    return out;
  }, []);

  return {
    hostsScanned,
    notAlive,
    comments,
    plans,
    specialNotes: specialNotesOf(pages, lines),
    fullNotes,
    completed: valueOf(lines, 'Date scan was completed:', /^\d{2}\/\d{2}\/\d{4}$/),
    failing: Number(valueOf(lines, 'Number of identified failing vulnerabilities', /^\d+$/)),
  };
}

const list = (values: string[]) => values.slice(0, 10).join(', ') + (values.length > 10 ? ` and ${values.length - 10} more` : '');
/** Days since 1970 for Qualys's MM/DD/YYYY. */
const day = (value: string) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(value);
  return m ? Date.UTC(+m[3], +m[1] - 1, +m[2]) / 86_400_000 : NaN;
};

/** Refuses the PDF unless it describes the same scan as the CSV, host by host. */
export function checkAgainstScan(pdf: ReturnType<typeof parseAsvPdf>, scan: Scan): AsvPdf {
  const findings = scan.rows.map(classify);
  const hosts = [...new Set(findings.map((f) => f.ip))];
  const failingHosts = [...new Set(findings.filter((f) => f.fail).map((f) => f.ip))];
  const problems: string[] = [];
  const same = (what: string, inPdf: string[], inCsv: string[]) => {
    const [pdfSet, csvSet] = [new Set(inPdf), new Set(inCsv)];
    const extra = inPdf.filter((h) => !csvSet.has(h));
    const missing = inCsv.filter((h) => !pdfSet.has(h));
    if (extra.length) problems.push(`${what}: ${list(extra)} only in the PDF.`);
    if (missing.length) problems.push(`${what}: ${list(missing)} only in the CSV.`);
  };

  same('Scanned hosts', pdf.hostsScanned, hosts);
  same('Hosts not active', pdf.notAlive, scan.inactive);
  same('Hosts with a comment (hosts that failed)', [...pdf.comments.keys()], failingHosts);
  same('Hosts with a correction plan', [...pdf.plans.keys()], [...pdf.comments.keys()]);
  const squash = (s: string) => s.replace(/\s+/g, '');
  for (const [ip, patches] of pdf.comments) {
    if (pdf.plans.has(ip) && squash(pdf.plans.get(ip)!) !== squash(patches)) {
      problems.push(`${ip}: the patches in Host Comments and in the correction plan differ.`);
    }
  }
  const failing = findings.filter((f) => f.fail).length;
  if (pdf.failing !== failing) problems.push(`The PDF counts ${pdf.failing} failing vulnerabilities, the CSV ${failing}.`);
  const gap = day(pdf.completed) - day(scan.launchDate);
  if (!(gap >= -1 && gap <= 3)) problems.push(`The PDF's scan was completed on ${pdf.completed}; the CSV's was launched on ${scan.launchDate.slice(0, 10) || 'an unknown date'}.`);
  // Sets: a hostile PDF can name any number of addresses.
  const scanned = new Set(hosts);
  const known = new Set([...hosts, ...scan.inactive]);
  for (const row of pdf.specialNotes) {
    const named = row[0].match(/(\d{1,3}\.){3}\d{1,3}/g) ?? [];
    if (!named.length || named.some((ip) => !scanned.has(ip))) problems.push(`Part 3b note for "${row[0].slice(0, 60)}" does not name a host of this scan.`);
  }
  const strangers = [...new Set(pdf.fullNotes.join(' ').match(/\b(\d{1,3}\.){3}\d{1,3}\b/g) ?? [])].filter((ip) => !known.has(ip));
  if (strangers.length) problems.push(`Part 3c names ${list(strangers)}, which this scan does not contain.`);

  if (problems.length) throw new Error(`The PDF does not match the scan CSV. ${problems.join(' ')}`);
  return {
    patches: Object.fromEntries([...pdf.comments].filter(([, p]) => p)),
    specialNotes: pdf.specialNotes,
    fullNotes: pdf.fullNotes,
  };
}
