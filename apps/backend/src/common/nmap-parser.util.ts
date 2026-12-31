import { BadRequestException } from '@nestjs/common';
import { DOMParser } from '@xmldom/xmldom';
import { parseCsv } from './csv-validation.util';

export interface NmapPortRecord {
  ip: string;
  port: string;
  protocol: string;
  service: string;
  status: string;
  /** Product and version, where the scan reported them (Nmap -sV). */
  version?: string;
  /** Which scan kinds reported this port (set from the import that added it; older rows have none). */
  sources?: PortSource[];
  /** What each source said, kept apart so a merge never overwrites one source's value with another's. */
  bySource?: Partial<Record<PortSource, { service: string; status: string }>>;
}

export type PortSource = 'Nmap' | 'Nessus' | 'Qualys' | 'Qualys scan';

/**
 * Parses an Nmap XML scan result (`nmap -oX`). Each <port> stays tied to
 * the <address> of its enclosing <host> so multiple hosts/ports never mix.
 */
export function parseNmapXml(xml: string): NmapPortRecord[] {
  // Scan files are data only: no DTD/entity declarations (XXE, entity expansion).
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new BadRequestException('Malformed Nmap file: DTD/entity declarations are not allowed.');
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const hosts = Array.from(doc.getElementsByTagName('host'));
  const records: NmapPortRecord[] = [];

  for (const host of hosts) {
    const addresses = Array.from(host.getElementsByTagName('address'));
    const address = addresses.find((a) => a.getAttribute('addrtype') === 'ipv4') || addresses[0];
    const ip = address?.getAttribute('addr') || '';
    if (!ip) continue;

    const ports = Array.from(host.getElementsByTagName('port'));
    for (const port of ports) {
      const state = port.getElementsByTagName('state')[0];
      const service = port.getElementsByTagName('service')[0];
      const version = [service?.getAttribute('product'), service?.getAttribute('version')].filter(Boolean).join(' ');
      records.push({
        ...(version && { version }),
        ip,
        port: port.getAttribute('portid') || '',
        protocol: port.getAttribute('protocol') || '',
        service: service?.getAttribute('name') || '',
        status: state?.getAttribute('state') || '',
      });
    }
  }

  return records;
}

const MAX_NMAP_LINE = 4096;
const REPORT_LINE = 'Nmap scan report for';

/**
 * Parses Nmap's plain-text scan output (`-oN`/`-oA`, i.e. .txt/.nmap files):
 *   Nmap scan report for host1.local (10.0.0.1)
 *   PORT     STATE  SERVICE
 *   22/tcp   open   ssh
 * Each port line attaches to the most recently seen "Nmap scan report for"
 * line, so ports never cross over to the wrong host.
 */
export function parseNmapText(text: string): NmapPortRecord[] {
  const records: NmapPortRecord[] = [];
  let currentIp = '';

  for (const line of text.split(/\r?\n/)) {
    // No host or port line is this long, and matching one that is can take time quadratic in its length. A skipped
    // host line must not leave its ports on the host before it.
    if (line.length > MAX_NMAP_LINE) {
      if (line.startsWith(REPORT_LINE)) currentIp = '';
      continue;
    }
    if (line.startsWith(REPORT_LINE) && /^\s/.test(line.slice(REPORT_LINE.length))) {
      const target = line.slice(REPORT_LINE.length).trim();
      if (target) {
        const parenMatch = target.match(/\(([^()]+)\)$/);
        currentIp = parenMatch ? parenMatch[1] : target;
        continue;
      }
    }

    const portMatch = line.match(/^(\d+)\/(tcp|udp|sctp)\s+(\S+)\s+(\S+)(?:[ \t]+(\S.*))?$/i);
    if (portMatch && currentIp) {
      records.push({
        ip: currentIp,
        port: portMatch[1],
        protocol: portMatch[2].toLowerCase(),
        status: portMatch[3].toLowerCase(),
        service: portMatch[4],
        ...(portMatch[5] && { version: portMatch[5].trim() }),
      });
    }
  }

  return records;
}

/** Header row of a Qualys Open Services report (CSV); summary lines come before it. */
const QUALYS_HEADER = /^"?IP Address"?,.*"?Port"?,"?Protocol"?/m;

function parseQualysServices(text: string): NmapPortRecord[] {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''));
  const start = rows.findIndex((r) => r[0] === 'IP Address');
  const at = (name: string) => rows[start].indexOf(name);
  const [port, protocol, service] = [at('Port'), at('Protocol'), at('Service')];
  return rows
    .slice(start + 1)
    .filter((r) => r[0]?.trim() && r[port]?.trim())
    .map((r) => ({ ip: r[0].trim(), port: r[port].trim(), protocol: (r[protocol] ?? '').trim().toLowerCase(), service: (r[service] ?? '').trim(), status: 'open' }));
}

/** Which scanner an uploaded port result came from. */
export const portSourceOf = (content: string): PortSource => (QUALYS_HEADER.test(content.replace(/^\uFEFF/, '')) ? 'Qualys' : 'Nmap');

/** Sniffs actual content rather than trusting the file extension. */
export function parseNmapScan(content: string): NmapPortRecord[] {
  if (portSourceOf(content) === 'Qualys') return parseQualysServices(content);
  return content.includes('<nmaprun') ? parseNmapXml(content) : parseNmapText(content);
}

/**
 * Ports a Nessus scan reported on ("host:port/proto" entries of its findings, any severity), as Nmap-style rows.
 * Nessus only reports a port it reached, so status is 'open'. The service is the scan's `svc_name` for that port
 * (.nessus only; a .csv has none, so it stays empty, shown as NA). Duplicates are NOT removed here: every row goes
 * through mergePortRecords, the one place that decides what counts as the same port.
 */
export function nmapPortsFromNessus(findings: { affected: string[]; services?: Record<string, string> }[]): NmapPortRecord[] {
  const out: NmapPortRecord[] = [];
  for (const f of findings) {
    for (const at of f.affected) {
      const m = at.trim().match(/^(.+):(\d+)\/(\w+)$/);
      if (!m) continue;
      out.push({ ip: m[1], port: m[2], protocol: m[3].toLowerCase(), service: f.services?.[at.trim()] || '', status: 'open' });
    }
  }
  return out;
}

// ─── Port Results: identity, merge, ids ───

/** Host as compared: trimmed and lower-cased; an IPv4 address loses leading zeros in its octets (010 -> 10). */
export function normalizeHost(ip: unknown): string {
  const v = String(ip ?? '').trim().toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v) && v.split('.').every((o) => Number(o) <= 255)) return v.split('.').map((o) => String(Number(o))).join('.');
  return v;
}

/**
 * Identity of a port result: host + port number + transport protocol. null when any of the three is missing or not
 * valid (no host, port not 1-65535, no protocol): such a row is never merged with anything, since matching on
 * incomplete data could drop a distinct result.
 */
export function portKey(r: { ip?: unknown; port?: unknown; protocol?: unknown }): string | null {
  const host = normalizeHost(r.ip);
  const portText = String(r.port ?? '').trim();
  const protocol = String(r.protocol ?? '').trim().toLowerCase();
  if (!host || !/^\d{1,5}$/.test(portText) || !protocol) return null;
  const port = Number(portText);
  return port >= 1 && port <= 65535 ? `${host}|${port}|${protocol}` : null;
}

const clean = (v: unknown) => String(v ?? '').trim();

/** One record with the same port seen again: fills blanks and records what this source said; conflicts keep the first value. */
function absorb(into: NmapPortRecord, from: NmapPortRecord, source?: PortSource): void {
  if (!clean(into.service) && clean(from.service)) into.service = clean(from.service);
  if (!clean(into.status) && clean(from.status)) into.status = clean(from.status);
  if (!clean(into.version) && clean(from.version)) into.version = clean(from.version);
  const sources = new Set<PortSource>([...(into.sources ?? []), ...(from.sources ?? []), ...(source ? [source] : [])]);
  if (sources.size) into.sources = [...sources];
  const said = { ...(from.bySource ?? {}), ...(source ? { [source]: { service: clean(from.service), status: clean(from.status) } } : {}) };
  if (Object.keys(said).length) {
    into.bySource = { ...said, ...(into.bySource ?? {}) }; // what a source already told us is kept
  }
}

/**
 * The one merge every port import goes through (Nmap and Nessus alike): `incoming` rows of `source` are added to
 * `existing`; a row with the same host+port+protocol as one already there is folded into it instead of added.
 * Existing rows that are already duplicates of each other are folded too. Rows with incomplete identity are kept
 * as they are. Pure: inputs are not modified.
 */
export function mergePortRecords(existing: NmapPortRecord[], incoming: NmapPortRecord[], source: PortSource): { records: NmapPortRecord[]; added: number; merged: number } {
  const records: NmapPortRecord[] = [];
  const byKey = new Map<string, NmapPortRecord>();
  const place = (r: NmapPortRecord, src?: PortSource) => {
    const key = portKey(r);
    const known = key ? byKey.get(key) : undefined;
    if (known) {
      absorb(known, r, src);
      return false;
    }
    const copy: NmapPortRecord = { ...r, ip: clean(r.ip), port: clean(r.port), protocol: clean(r.protocol).toLowerCase(), service: clean(r.service), status: clean(r.status) };
    if (src) absorb(copy, copy, src);
    records.push(copy);
    if (key) byKey.set(key, copy);
    return true;
  };
  for (const r of existing) place({ ...r, bySource: r.bySource && { ...r.bySource }, sources: r.sources && [...r.sources] });
  const before = records.length;
  let merged = 0;
  for (const r of incoming) if (!place(r, source)) merged++;
  return { records, added: records.length - before, merged };
}

/**
 * The ports of a Qualys CSV (its finding rows) merged into Port Results. A project has one scan, so what only the previous
 * Qualys upload reported is removed first; rows another source also reported stay.
 */
export function mergeQualysPorts(existing: NmapPortRecord[], rows: Record<string, string>[]): NmapPortRecord[] {
  const kept = existing.flatMap((r) => {
    if (!r.sources?.includes('Qualys scan')) return [r];
    const sources = r.sources.filter((s) => s !== 'Qualys scan');
    const { 'Qualys scan': _old, ...bySource } = r.bySource ?? {};
    return sources.length ? [{ ...r, sources, bySource }] : [];
  });
  const incoming = rows
    .filter((r) => r.IP && r.Port && r.Protocol)
    .map((r) => ({ ip: r.IP, port: r.Port, protocol: r.Protocol, service: '', status: 'open' }));
  return mergePortRecords(kept, incoming, 'Qualys scan').records;
}

/** Stable id of each port row: its identity key, or (incomplete identity) its own content plus an occurrence number. */
export function portIds(records: NmapPortRecord[]): string[] {
  const seen = new Map<string, number>();
  return records.map((r) => {
    const base = portKey(r) ?? `raw:${[r.ip, r.port, r.protocol, r.service, r.status].map(clean).join('|')}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}#${n}`;
  });
}

/** `records` with their `id`, for the API. */
export function withPortIds<T extends NmapPortRecord>(records: T[] | null | undefined): (T & { id: string })[] {
  const list = records ?? [];
  const ids = portIds(list);
  return list.map((r, i) => ({ ...r, id: ids[i] }));
}
