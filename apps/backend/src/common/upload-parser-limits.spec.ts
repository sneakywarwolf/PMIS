import * as XLSX from 'xlsx';
import { parseUploadedFileToCsv } from './bulk-upload-file.util';
import { MAX_CSV_ROWS, parseCsv } from './csv-validation.util';
import { parseNmapScan } from './nmap-parser.util';

// A small crafted upload must not stall the event loop or exhaust the heap. The time limits are far above what the
// linear code needs and far below what the quadratic or unbounded code took.
const timed = <T>(work: () => T) => {
  const start = Date.now();
  const result = work();
  return { result, ms: Date.now() - start };
};

describe('Nmap text upload', () => {
  it.each([
    ['a run of "("', 'Nmap scan report for ' + '('.repeat(2_000_000)],
    ['a long whitespace run before a line separator', 'Nmap scan report for' + ' '.repeat(2_000_000) + '\u2028'],
    ['many lines just under the length limit', ('Nmap scan report for ' + '('.repeat(4000) + '\n').repeat(500)],
    ['many whitespace lines just under the length limit', ('Nmap scan report for' + ' '.repeat(4000) + '\u2028\n').repeat(500)],
  ])('parses %s quickly', (_name, text) => {
    expect(timed(() => parseNmapScan(text)).ms).toBeLessThan(2000);
  });

  it('still reads the address in parentheses, and never gives an over-long host line\'s ports to the previous host', () => {
    const text = [
      'Nmap scan report for web.local (10.0.0.1)',
      '22/tcp open ssh',
      'Nmap scan report for ' + 'x'.repeat(5000),
      '80/tcp open http',
      'Nmap scan report for 10.0.0.2',
      '443/tcp open https',
    ].join('\n');
    expect(parseNmapScan(text).map((r) => `${r.ip}:${r.port}`)).toEqual(['10.0.0.1:22', '10.0.0.2:443']);
  });
});

describe('CSV row limit', () => {
  it('refuses the file at the first row over the limit, without reading the rest', () => {
    const push = jest.spyOn(Array.prototype, 'push');
    const text = 'a\n'.repeat(MAX_CSV_ROWS * 4);
    let pushes = 0;
    try {
      push.mockClear();
      expect(() => parseCsv(text)).toThrow(/exceeds the allowed size/);
      pushes = push.mock.calls.length;
    } finally {
      push.mockRestore();
    }
    expect(pushes).toBeLessThan(MAX_CSV_ROWS * 3); // one for the field and one for the row, per row read
  });

  it('accepts a file of exactly the limit', () => {
    expect(parseCsv('a\n'.repeat(MAX_CSV_ROWS))).toHaveLength(MAX_CSV_ROWS);
  });
});

describe('.xlsx upload with a huge sheet range', () => {
  const upload = (sheet: XLSX.WorkSheet) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'S');
    const buffer: Buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    return parseUploadedFileToCsv({ originalname: 'f.xlsx', buffer } as Express.Multer.File);
  };
  const cells = (values: Record<string, string>, ref: string): XLSX.WorkSheet => ({
    ...Object.fromEntries(Object.entries(values).map(([at, v]) => [at, { t: 's', v }])),
    '!ref': ref,
  });

  it.each([
    ['too many columns', { A1: 'a', GS500: 'b' }, 'A1:GS500'], // 201 columns
    ['too many cells', { A1: 'a', GR10001: 'b' }, 'A1:GR10001'], // just over 2,000,000
  ])('refuses values spread over %s', async (_name, values, ref) => {
    await expect(upload(cells(values, ref))).rejects.toThrow(/spans too many cells/);
  });

  it('narrows a range that is large only because of empty cells', async () => {
    const sheet = cells({ A1: 'ip', B1: 'port', A2: '10.0.0.1', B2: '22', GS500: '' }, 'A1:GS500');
    await expect(upload(sheet)).resolves.toBe('ip,port\n10.0.0.1,22');
  });
});
