// Qualys PCI scan CSV -> classified findings.
import { parseCsv } from '../common/csv-validation.util';

export type Row = Record<string, string>;
export type Severity = 'High' | 'Medium' | 'Low' | 'Info';
export type Scan = { rows: Row[]; notices: string[]; inactive: string[]; launchDate: string; activeHosts: number | null; excludedCount: number };
export type AsvFinding = {
  ip: string; dns: string; os: string; port: string; qid: string; title: string; type: string; category: string;
  cve: string; vendorRef: string; threat: string; impact: string; solution: string; result: string;
  score: number | null; vector: string; severity: Severity; fail: boolean; flags: string[];
};

/** One report block per row: past this a report is too big to build or to read. */
const MAX_FINDINGS = 5000;

const REQUIRED = ['IP', 'QID', 'Title', 'Type', 'Port', 'CVSS Base', 'CVSS3.1 Base', 'PCI Vuln'];

/** Addresses in a Qualys list such as "10.0.0.2-10.0.0.5, 10.0.0.9"; ranges are counted within their last octet. */
const countIps = (list: string) =>
  list.split(',').map((p) => p.trim()).filter(Boolean).reduce((n, part) => {
    const [from, to] = part.split('-').map((ip) => Number(ip.trim().split('.').pop()));
    return n + (to >= from ? to - from + 1 : 1);
  }, 0);

/** `notices` is every non-finding line after the findings (e.g. hosts Qualys did not scan). */
export function parseScan(text: string): Scan {
  // Scan text comes from the scanned hosts: control characters would make the Word file unreadable.
  const records = parseCsv(text.replace(/^\uFEFF/, '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, ''));
  const start = records.findIndex((r) => r[0] === 'IP' && r.includes('Title'));
  if (start < 0) throw new Error('Findings header row (starting "IP") not found.');
  const header = records[start];
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) throw new Error(`Missing column(s): ${missing.join(', ')}`);

  const rows: Row[] = [], notices: string[] = [], inactive: string[] = [];
  const notAlive = (cells: string[]) => cells.some((c) => /not alive/i.test(c));
  for (const r of records.slice(start + 1)) {
    if (r.length === header.length) {
      const row = Object.fromEntries(header.map((h, i) => [h, r[i]]));
      // No PCI verdict and no finding: the host did not answer. A finding without a verdict is still refused.
      if (!row['PCI Vuln']?.trim() && !row.QID?.trim()) {
        const host = row.IP?.trim() || row.DNS?.trim();
        if (host) inactive.push(host);
      } else rows.push(row);
    } else if (notAlive(r)) {
      // Qualys also lists them on one short line: "a, b, c",,,,"hosts not scanned, host not alive, 3 hosts".
      inactive.push(...r[0].split(',').map((h) => h.trim()).filter(Boolean));
      notices.push(r.filter((c) => c.trim()).join(', '));
    } else if (r.some((c) => c.trim())) {
      // A damaged finding must not drop out of the compliance result: only short non-address lines are notices.
      const cells = r.filter((c) => c.trim());
      if (r.length > 1 && (/^\d{1,3}(\.\d{1,3}){3}$/.test(r[0].trim()) || cells.length > 3)) {
        throw new Error(`A findings row has ${r.length} columns instead of ${header.length} (starts "${cells[0].slice(0, 40)}").`);
      }
      notices.push(cells.join(', '));
    }
  }

  if (rows.length > MAX_FINDINGS) throw new Error(`The scan has more than ${MAX_FINDINGS} findings. Split it into smaller scans.`);

  const info = records.findIndex((r) => r.includes('Active Hosts'));
  const meta = (name: string) => (info >= 0 && info < start ? records[info + 1]?.[records[info].indexOf(name)] : undefined);
  const active = Number.parseInt(meta('Active Hosts') ?? '', 10);
  const scanned = new Set(rows.flatMap((row) => [row.IP, row.DNS]));
  return { rows, notices, launchDate: meta('Launch Date') ?? '', inactive: [...new Set(inactive)].filter((h) => !scanned.has(h)), activeHosts: Number.isNaN(active) ? null : active, excludedCount: countIps(meta('Excluded IPs') ?? '') };
}

export const severityOf = (score: number | null): Severity =>
  score === null || score === 0 ? 'Info' : score >= 7 ? 'High' : score >= 4 ? 'Medium' : 'Low';

// Only layout tags: Qualys solutions also quote configuration such as <httpProtocol><add .../>, which must stay.
const LAYOUT_TAG = /<\/?(p|br|div|dl|dt|dd|ul|ol|li|table|tbody|tr|td|th|b|i|u|em|strong|span|font|pre|code|a)(?=[\s/>])[^<>]*>/gi;
const INLINE = ['b', 'i', 'u', 'em', 'strong', 'span', 'font', 'code', 'a'];

/** Qualys prose without its HTML layout: block tags become line breaks, a link keeps its address. */
export const plainText = (text: string) =>
  text
    // The tag first, then the address inside it: one pattern for both backtracks badly on a crafted cell.
    .replace(/<a\s[^<>]*>/gi, (tag) => `${/href\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] ?? ''} `)
    .replace(LAYOUT_TAG, (_tag, name: string) => (INLINE.includes(name.toLowerCase()) ? '' : '\n'))
    .split('\n').map((line) => line.trim()).filter(Boolean).join('\n');

export function classify(row: Row): AsvFinding {
  const where = `${row.IP} QID ${row.QID}`;
  const flags: string[] = [];
  // Qualys writes "-" for "no score" in either column.
  const cvss = (column: string) => (row[column]?.trim() === '-' ? '' : (row[column]?.trim() ?? ''));
  let raw = cvss('CVSS3.1 Base');
  if (!raw && cvss('CVSS Base')) {
    raw = cvss('CVSS Base');
    flags.push('No CVSS 3.1 score: used CVSS Base.');
  }
  let score: number | null = null, vector = '';
  if (raw) {
    const m = /^(\d{1,2}(?:\.\d+)?)(?:\s*\(([^()]*)\))?$/.exec(raw);
    if (!m || Number(m[1]) > 10) throw new Error(`${where}: unreadable CVSS value "${raw.slice(0, 40)}"`);
    score = Number(m[1]);
    vector = m[2] ?? '';
  }
  const pci = row['PCI Vuln']?.trim().toLowerCase();
  if (pci !== 'yes' && pci !== 'no') throw new Error(`${where}: PCI Vuln must be yes or no`);
  const over = score !== null && score >= 4;
  const fail = pci === 'yes' || over;
  if ((pci === 'yes') !== over) flags.push(`PCI Vuln "${pci}" and score ${score ?? 'none'} disagree.`);
  if (fail && /denial[\s-]of[\s-]service/i.test(`${row.Title} ${row.Category} ${row.Threat} ${row.Impact}`)) {
    flags.push('Mentions denial of service: check whether the DoS exception applies.');
  }
  return {
    ip: row.IP, dns: row.DNS ?? '', os: row.OS ?? '', qid: row.QID, title: row.Title,
    port: row.Port ? [row.Port, row.Protocol].filter(Boolean).join('/') : '',
    type: row.Type === 'Vuln' ? 'Confirmed' : row.Type === 'Practice' ? 'Potential' : 'Informational',
    category: row.Category ?? '', cve: row['CVE ID'] ?? '', vendorRef: plainText(row['Vendor Reference'] ?? ''),
    threat: plainText(row.Threat ?? ''), impact: plainText(row.Impact ?? ''), solution: plainText(row.Solution ?? ''), result: row.Results ?? '',
    score, vector, severity: severityOf(score), fail, flags,
  };
}
