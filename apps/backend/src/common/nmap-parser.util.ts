import { BadRequestException } from '@nestjs/common';
import { DOMParser } from '@xmldom/xmldom';

export interface NmapPortRecord {
  ip: string;
  port: string;
  protocol: string;
  service: string;
  status: string;
}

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
      records.push({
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
    const reportMatch = line.match(/^Nmap scan report for\s+(.+)$/);
    if (reportMatch) {
      const target = reportMatch[1].trim();
      const parenMatch = target.match(/\(([^)]+)\)\s*$/);
      currentIp = parenMatch ? parenMatch[1] : target;
      continue;
    }

    const portMatch = line.match(/^(\d+)\/(tcp|udp|sctp)\s+(\S+)\s+(\S+)/i);
    if (portMatch && currentIp) {
      records.push({
        ip: currentIp,
        port: portMatch[1],
        protocol: portMatch[2].toLowerCase(),
        status: portMatch[3].toLowerCase(),
        service: portMatch[4],
      });
    }
  }

  return records;
}

/** Sniffs actual content rather than trusting the file extension. */
export function parseNmapScan(content: string): NmapPortRecord[] {
  return content.includes('<nmaprun') ? parseNmapXml(content) : parseNmapText(content);
}

/**
 * Ports a Nessus scan reported on ("host:port/proto" entries of its findings, any severity), as Nmap-style rows
 * not already in `existing` (same ip+port+protocol). Nessus only reports a port it reached, so status is 'open'.
 * The service is the scan's `svc_name` for that port (.nessus only; a .csv has none, so it stays empty, shown as NA).
 */
export function nmapPortsFromNessus(findings: { affected: string[]; services?: Record<string, string> }[], existing: NmapPortRecord[] = []): NmapPortRecord[] {
  const seen = new Map(existing.map((r, i) => [`${r.ip}|${r.port}|${r.protocol}`.toLowerCase(), r]));
  const out: NmapPortRecord[] = [];
  for (const f of findings) {
    for (const at of f.affected) {
      const m = at.trim().match(/^(.+):(\d+)\/(\w+)$/);
      if (!m) continue;
      const service = f.services?.[at.trim()] || '';
      const k = `${m[1]}|${m[2]}|${m[3]}`.toLowerCase();
      const known = seen.get(k);
      if (known) {
        if (!known.service && service && out.includes(known)) known.service = service; // a later finding names the service
        continue;
      }
      const rec = { ip: m[1], port: m[2], protocol: m[3].toLowerCase(), service, status: 'open' };
      seen.set(k, rec);
      out.push(rec);
    }
  }
  return out;
}
