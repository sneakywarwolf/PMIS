import { checkAgainstScan, parseAsvPdf, PdfPage, readPdfPages } from './asv-pdf';
import { parseScan } from './asv-scan';

const COLS = ['IP', 'QID', 'Title', 'Type', 'Port', 'CVSS Base', 'CVSS3.1 Base', 'PCI Vuln'];
const scan = () => parseScan([
  '"Launch Date","Active Hosts"', '"07/27/2026 at 11:02:07 (GMT+0530)","2"', '', COLS.join(','),
  '10.0.0.1,1,Weak TLS,Vuln,443,,7.5,yes', '10.0.0.2,2,Banner,Vuln,80,,2.0,no', '10.0.0.3,,,,,,,',
].join('\n'));

/** One page per call: rows of [y, ...[x, text]]. */
const page = (rows: [number, ...[number, string][]][], rules: number[] = []): PdfPage => ({
  rules, texts: rows.flatMap(([y, ...cells]) => cells.map(([x, text]) => ({ x, y, text }))),
});
const report = (change: { patches?: string; failing?: string; notAlive?: string; noteHost?: string } = {}) => [
  page([
    [7, [1, 'Date scan was completed:'], [10, '07/27/2026']],
    [9, [1, 'Number of identified failing vulnerabilities'], [27, change.failing ?? '1']],
  ]),
  page([
    [2, [1, 'Consolidated Solution/Correction Plan for 10.0.0.1 ()']],
    [3, [1, 'Applicable patches: KB1,KB2']],
    [10, [1, 'Part 3b. Special Notes to Scan Customer by Component']],
    [11.4, [1.4, 'Component'], [4.9, 'Special Note to Scan Customer'], [13.7, 'Item Noted'], [20.7, 'description']],
    [13, [1.4, change.noteHost ?? '10.0.0.1'], [4.9, 'Remote access'], [13.7, 'SSH'], [20.7, 'Needed for support']],
    [13.5, [20.7, 'and monitored']],
    [20, [1, 'Part 3c. Special Notes Full Text']],
    [21, [1.4, 'Note']],
    [22, [1.4, 'Firewall was in place.']],
    [24, [1, 'Part 4a. Scope Submitted']],
  ], [10.8, 12.8, 14.5]),
  page([
    [2, [1, 'Host Comments']],
    [3, [2, '10.0.0.1']],
    [4, [2, 'No fix is available.']],
    [4.55, [2, 'Applicable patches: ' + (change.patches ?? 'KB1,')]],
    [5.1, [2, change.patches ? '' : 'KB2']],
    [7, [2, 'na']],
    [9, [1, 'Hosts Scanned']],
    [10, [1, '10.0.0.1-10.0.0.2']],
    [12, [1, 'Hosts Not Alive']],
    [13, [1, change.notAlive ?? '10.0.0.3']],
    [15, [1, 'Option Profile']],
  ]),
];
const check = (change?: Parameters<typeof report>[0]) => checkAgainstScan(parseAsvPdf(report(change)), scan());

describe('ASV scan PDF', () => {
  it('takes patches and notes that belong to the scan', () => {
    expect(check()).toEqual({
      patches: { '10.0.0.1': 'KB1, KB2' },
      specialNotes: [['10.0.0.1', 'Remote access', 'SSH', 'Needed for support and monitored']],
      fullNotes: ['Firewall was in place.'],
    });
  });
  it('refuses anything that does not agree with the CSV', () => {
    expect(() => check({ patches: 'KB9' })).toThrow(/patches .* differ/);
    expect(() => check({ failing: '2' })).toThrow(/counts 2 failing/);
    expect(() => check({ notAlive: '10.0.0.4' })).toThrow(/not active: 10.0.0.4 only in the PDF/);
    expect(() => check({ noteHost: '10.0.0.9' })).toThrow(/does not name a host/);
  });
  it('refuses a full note that names an address the scan does not contain', () => {
    const pages = report();
    pages[1].texts.find((t) => t.text === 'Firewall was in place.')!.text = 'Firewall on 10.0.0.1, 10.0.0.3 and 10.0.0.9.';
    expect(() => checkAgainstScan(parseAsvPdf(pages), scan())).toThrow(/Part 3c names 10\.0\.0\.9, which/);
  });
  it('refuses a note that is outside every table row', () => {
    const pages = report();
    pages[1].rules = [10.8, 12.8];
    expect(() => parseAsvPdf(pages)).toThrow(/not inside a table row/);
  });
  it('refuses a file that is not a PDF', async () => {
    await expect(readPdfPages(Buffer.from('hello'))).rejects.toThrow(/could not be read/);
    await expect(readPdfPages(Buffer.from('%PDF-1.7 broken'))).rejects.toThrow(/could not be read/);
  });
});

describe('reading a PDF file', () => {
  it('returns the pages of a valid file', async () => {
    let pdf = '%PDF-1.4\n';
    const offsets = [
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<<>>/Contents 4 0 R>>',
      '<</Length 0>>\nstream\n\nendstream',
    ].map((body, i) => {
      const at = pdf.length;
      pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
      return `${String(at).padStart(10, '0')} 00000 n \n`;
    });
    pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.join('')}trailer\n<</Size 5/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF`;
    await expect(readPdfPages(Buffer.from(pdf))).resolves.toHaveLength(1);
  });
});

describe('hostile PDF', () => {
  const at = (y: number, text: string) => ({ x: 1, y, text });
  const report = (hosts: string) => [{ rules: [], texts: ['Host Comments', 'Hosts Scanned', hosts, 'Report Legend'].map((t, i) => at(i + 1, t)) }];

  it('refuses address lists that would expand without limit', () => {
    expect(() => parseAsvPdf(report(Array(100_000).fill('10.0.0.0-10.0.0.255').join(',')))).toThrow('More than 10000 addresses');
    expect(() => parseAsvPdf(report('10.0.0.1-10.0.0.999'))).toThrow('Unreadable address range');
  });

  it('stops a parse when the server is already too large, however little it grew', async () => {
    const spy = jest.spyOn(process, 'memoryUsage').mockImplementation((() => ({ rss: 4 * 1024 ** 3 })) as never);
    await expect(readPdfPages(Buffer.from('%PDF-1.4'))).rejects.toThrow('could not be read');
    expect(spy.mock.calls.length).toBeGreaterThan(1);
    spy.mockRestore();
  });

  it('stops a parse that makes the server grow too much', async () => {
    let calls = 0;
    const spy = jest.spyOn(process, 'memoryUsage').mockImplementation((() => ({ rss: calls++ ? 4 * 1024 ** 3 : 0 })) as never);
    await expect(readPdfPages(Buffer.from('%PDF-1.4'))).rejects.toThrow('could not be read');
    expect(spy.mock.calls.length).toBeGreaterThan(1);
    spy.mockRestore();
  });
});
