import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { DocxManipulatorService } from './docx-manipulator.service';
import { mergeQualysPorts, parseNmapScan } from '../common/nmap-parser.util';
import { parseScan, classify, severityOf, plainText } from './asv-scan';
import { buildAsvReport, asvVariantFromName } from './asv-report';

const COLS = ['IP', 'DNS', 'OS', 'Title', 'Type', 'Port', 'Protocol', 'QID', 'Category', 'CVE ID', 'CVSS Base', 'CVSS3.1 Base', 'Results', 'PCI Vuln', 'Solution'];
const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
const line = (o: Record<string, string>) =>
  COLS.map((c) => q(o[c] ?? ({ IP: '10.0.0.1', Title: 'T', QID: '1', Type: 'Vuln', 'PCI Vuln': 'no' } as Record<string, string>)[c] ?? '')).join(',');
const csv = (rows: Record<string, string>[], trailer = '') => [
  '"Scan Results","x"',
  '"Launch Date","Active Hosts","Total Hosts","Excluded IPs"',
  '"d","8","9","10.0.0.20-10.0.0.21, 10.0.0.30"',
  '', COLS.map(q).join(','), ...rows.map(line), trailer,
].join('\r\n');

describe('ASV scan parsing', () => {
  it('reads findings, the header counts and the trailing notices', () => {
    const s = parseScan(csv([{ Results: 'a "b"\nc,d' }], '\r\n"Hosts not scanned"'));
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0].Results).toBe('a "b"\nc,d');
    expect(s.notices).toEqual(['Hosts not scanned']);
    expect([s.activeHosts, s.excludedCount]).toEqual([8, 3]);
  });
  it('rejects a file without the findings header or a required column', () => {
    expect(() => parseScan('"a","b"')).toThrow(/header/);
    expect(() => parseScan('"IP","Title"\n"1.1.1.1","x"')).toThrow(/Missing column/);
  });
  it('drops characters Word cannot hold and refuses an oversized scan', () => {
    expect(parseScan(csv([{ Results: 'a\u0000\u0008b\tc' }])).rows[0].Results).toBe('ab\tc');
    expect(() => parseScan(csv(Array.from({ length: 5001 }, () => ({}))))).toThrow(/5000/);
  });
  it('treats "-" as no score, so CVSS Base is still used', () => {
    const f = classify(parseScan(csv([{ 'CVSS3.1 Base': '-', 'CVSS Base': '9.8' }])).rows[0]);
    expect([f.score, f.fail]).toEqual([9.8, true]);
  });
  it('refuses a malformed findings row instead of turning it into a notice', () => {
    expect(() => parseScan(csv([{}], '"10.0.0.5","x","9.8"'))).toThrow(/columns/);
    expect(() => parseScan(csv([{}], '"a","b","c","d"'))).toThrow(/columns/);
    expect(parseScan(csv([{}], '"10.0.0.8, 10.0.0.9"')).notices).toHaveLength(1);
  });
  it('lists hosts that did not answer as not active, from a row or from the short line', () => {
    const s = parseScan(csv([{}, { IP: '10.0.0.5', QID: '', Title: '', 'PCI Vuln': '' }], '"10.0.0.6, 10.0.0.1","","","hosts not scanned, host not alive, 2 hosts"\r\n"10.0.0.7","","","hosts not scanned, host not alive, 1 hosts"'));
    expect(s.rows).toHaveLength(1);
    expect(s.inactive).toEqual(['10.0.0.5', '10.0.0.6', '10.0.0.7']);
  });
  it('bands severity and fails at 4.0 or when PCI Vuln says so', () => {
    expect([null, 0, 0.1, 3.9, 4, 6.9, 7].map(severityOf)).toEqual(['Info', 'Info', 'Low', 'Low', 'Medium', 'Medium', 'High']);
    const c = (o: Record<string, string>) => classify(parseScan(csv([o])).rows[0]);
    expect(c({ 'CVSS3.1 Base': '4' }).fail).toBe(true);
    expect(c({ 'CVSS3.1 Base': '2', 'PCI Vuln': 'yes' }).fail).toBe(true);
    expect(c({ 'CVSS Base': '5 (AV:N)' }).flags[0]).toMatch(/CVSS Base/);
    expect(() => c({ 'CVSS3.1 Base': 'high' })).toThrow(/CVSS/);
    expect(() => c({ 'PCI Vuln': '' })).toThrow(/PCI Vuln/);
  });
});

describe('ASV report values', () => {
  const scan = () => parseScan(csv([
    { IP: '10.0.0.10', 'CVSS3.1 Base': '5', 'PCI Vuln': 'yes', Port: '443', Protocol: 'tcp' },
    { IP: '10.0.0.2', 'CVSS3.1 Base': '5', 'PCI Vuln': 'yes' },
    { IP: '10.0.0.2', QID: '2' },
  ]));
  const project = { endDate: new Date('2026-12-01T00:00:00Z'), asvDetails: { city: 'Delhi' } };
  const value = (r: ReturnType<typeof buildAsvReport>, name: string) => r.rules.find((x) => x.match[0] === name)?.value;

  it('counts summary lines and fills scalar placeholders by exact name', () => {
    const r = buildAsvReport(scan(), project, (d) => d.toISOString().slice(0, 10));
    expect(r.summary.map((f) => f.affectedInstances)).toEqual(['10.0.0.2, 10.0.0.10 443/tcp']);
    expect(r.details.map((f) => [f.no, f.heading, f.affectedInstances])).toEqual(
      [[1, '10.0.0.2', '10.0.0.2'], [2, '10.0.0.2', '10.0.0.2'], [3, '10.0.0.10', '10.0.0.10 443/tcp']]);
    expect([value(r, 'asv_medium_fail'), value(r, 'asv_info_pass'), value(r, 'asv_total_count'), value(r, 'asv_fail_count')]).toEqual(['2', '1', '3', '2']);
    expect([value(r, 'asv_expiry_date'), value(r, 'asv_city'), value(r, 'asv_zip'), value(r, 'asv_hosts_active'), value(r, 'asv_excluded_count')])
      .toEqual(['2027-03-01', 'Delhi', 'N/A', '8', '3']);
    expect(r.rules.every((x) => x.exact && x.match[0].startsWith('asv_'))).toBe(true);
    expect(r.complianceStatus).toBe('Non-Compliant');
    expect([r.pass, r.fail]).toEqual([1, 2]);
  });
  it('lists each scanned host with its own result', () => {
    const r = buildAsvReport(scan(), project, String);
    expect(r.rowSets[0]).toEqual([
      { asv_ip_and_domain: '10.0.0.2', asv_pass_fail: 'Fail' },
      { asv_ip_and_domain: '10.0.0.10', asv_pass_fail: 'Fail' },
    ]);
  });
  it('gives each host its fixes, and none to a host that passed', () => {
    const r = buildAsvReport(parseScan(csv([
      { IP: '10.0.0.1', 'CVSS3.1 Base': '5', 'PCI Vuln': 'yes', Solution: 'Patch\nnow' },
      { IP: '10.0.0.1', QID: '2', 'CVSS3.1 Base': '9', 'PCI Vuln': 'yes' },
      { IP: '10.0.0.2', Solution: 'not needed' },
    ])), {}, String);
    expect(r.hostComments).toEqual([
      { host: '10.0.0.1', patches: '', recommendations: ['T: no solution given by the scan.', 'Patch now'] },
      { host: '10.0.0.2', patches: '', recommendations: [] },
    ]);
  });
  it('reads the template variant from the file name', () => {
    expect(asvVariantFromName('VA-ASV_{Client Name}_Executive-Report.docx')).toBe('EXECUTIVE');
    expect(asvVariantFromName('x_Technical Report.docx')).toBe('TECHNICAL');
    expect(asvVariantFromName('x.docx')).toBeNull();
  });
});

describe('port versions', () => {
  it('keeps the Nmap version through the merge with the Qualys ports', () => {
    const nmap = parseNmapScan('Nmap scan report for 10.0.0.1\n22/tcp open ssh OpenSSH 9.6\n80/tcp open http');
    expect(nmap.map((r) => r.version)).toEqual(['OpenSSH 9.6', undefined]);
    expect(mergeQualysPorts(nmap, [{ IP: '10.0.0.1', Port: '22', Protocol: 'tcp' }])[0].version).toBe('OpenSSH 9.6');
    const xml = '<nmaprun><host><address addr="10.0.0.1" addrtype="ipv4"/><ports><port protocol="tcp" portid="22"><service name="ssh" product="OpenSSH" version="9.6"/></port></ports></host></nmaprun>';
    expect(parseNmapScan(xml)[0].version).toBe('OpenSSH 9.6');
  });
});

it('prints a port banner without braces, so it cannot pull report data in', () => {
  const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
  const doc = new DOMParser().parseFromString(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr>${cell('Nmap')}${cell('Port')}${cell('Service')}${cell('Version')}</w:tr><w:tr>${cell('{nmap IP}')}${cell('{Port}')}${cell('{Service}')}<w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>`, 'text/xml');
  (new (DocxManipulatorService as any)()).fillNmapPortsTable(doc, [{ ip: '10.0.0.1', port: '22', protocol: 'tcp', service: '{Client Name}', status: 'open', version: '{End Date}' }], true);
  // Serialised, as the report is: xmldom's textContent does not see text written through .data.
  const text = new XMLSerializer().serializeToString(doc);
  expect(text).toContain('Client Name');
  expect(text).toContain('End Date');
  expect(text).not.toMatch(/\{(Client Name|End Date)\}/);
});

describe('ASV prose and Part 3a', () => {
  it('drops layout tags but keeps quoted configuration', () => {
    expect(plainText('Upgrade.</P>\r\n<DT>TLS</DT><DD><A HREF="https://x.test/a">advisory</A></DD>')).toBe('Upgrade.\nTLS\nhttps://x.test/a advisory');
    const config = '<httpProtocol><customHeaders><add name="X-Frame-Options" value="DENY"/></customHeaders></httpProtocol>';
    expect(plainText(config)).toBe(config);
  });
  it('prints one Part 3a row per vulnerability while the counts stay per host', () => {
    const r = buildAsvReport(parseScan(csv([
      { IP: '10.0.0.1', 'CVSS3.1 Base': '5', 'PCI Vuln': 'yes', Port: '443', Protocol: 'tcp' },
      { IP: '10.0.0.2', 'CVSS3.1 Base': '5', 'PCI Vuln': 'yes', Port: '8443', Protocol: 'tcp' },
      { IP: '10.0.0.2', 'CVSS3.1 Base': '5', 'PCI Vuln': 'yes', Port: '443', Protocol: 'tcp' },
    ])), {}, String);
    expect(r.summary.map((f) => [f.no, f.affectedInstances])).toEqual([[1, '10.0.0.1 443/tcp, 10.0.0.2 8443/tcp, 10.0.0.2 443/tcp']]);
    expect(r.rules.find((x) => x.match[0] === 'asv_medium_fail')?.value).toBe('2');
  });
});

it('strips HTML from a crafted 1 MB cell without stalling', () => {
  const started = Date.now();
  for (const cell of ['<a ' + 'href='.repeat(200_000), ' '.repeat(1_000_000) + 'x', '<a '.repeat(300_000)]) plainText(cell);
  expect(Date.now() - started).toBeLessThan(3000);
});
