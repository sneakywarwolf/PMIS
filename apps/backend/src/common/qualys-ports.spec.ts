import { mergePortRecords, mergeQualysPorts, NmapPortRecord, parseNmapScan, portSourceOf } from './nmap-parser.util';

const row = (IP: string, Port: string, Protocol = 'tcp') => ({ IP, Port, Protocol });

describe('Qualys CSV ports in Port Results', () => {
  const nmap = mergePortRecords([], [{ ip: '10.0.0.1', port: '443', protocol: 'tcp', service: 'https', status: 'open' }], 'Nmap').records;

  it('adds each host port once, combined with what Nmap reported', () => {
    const out = mergeQualysPorts(nmap, [row('10.0.0.1', '443'), row('10.0.0.1', '443'), row('10.0.0.1', '22'), row('10.0.0.1', '', '')]);
    expect(out.map((r) => [r.port, r.service, r.sources])).toEqual([
      ['443', 'https', ['Nmap', 'Qualys scan']],
      ['22', '', ['Qualys scan']],
    ]);
  });

  it('a replacement scan drops ports only the old scan reported, and keeps the rest', () => {
    const first = mergeQualysPorts(nmap, [row('10.0.0.1', '443'), row('10.0.0.1', '22')]);
    const second: NmapPortRecord[] = mergeQualysPorts(first, [row('10.0.0.1', '80')]);
    expect(second.map((r) => [r.port, r.sources])).toEqual([['443', ['Nmap']], ['80', ['Qualys scan']]]);
    expect(second[0].bySource).not.toHaveProperty('Qualys scan');
  });
});

describe('Qualys Open Services report (CSV)', () => {
  const report = [
    '"Authorized","Unauthorized","Unreviewed"', '0,0,2,', '', 'RESULT',
    '"IP Address","Hostname","Service","Port","Protocol","Description","Last Detected On","Last Updated On","Classification","Comments","Updated By"',
    '"192.0.2.10","a.example","http over ssl","443","TCP","http over TLS/SSL","12/09/2026","N/A","Unreviewed","",""',
    '"192.0.2.10","a.example","unknown","3434","TCP","unknown","12/09/2026","N/A","Unreviewed","",""',
  ].join('\r\n');

  it('is read like an Nmap result', () => {
    expect(parseNmapScan('\uFEFF' + report)).toEqual([
      { ip: '192.0.2.10', port: '443', protocol: 'tcp', service: 'http over ssl', status: 'open' },
      { ip: '192.0.2.10', port: '3434', protocol: 'tcp', service: 'unknown', status: 'open' },
    ]);
    expect(portSourceOf(report)).toBe('Qualys');
    expect(portSourceOf('22/tcp open ssh')).toBe('Nmap');
  });

  it('survives a later replacement of the scan CSV', () => {
    const imported = mergePortRecords([], parseNmapScan(report), 'Qualys').records;
    expect(mergeQualysPorts(imported, []).map((r) => r.port)).toEqual(['443', '3434']);
  });
});
