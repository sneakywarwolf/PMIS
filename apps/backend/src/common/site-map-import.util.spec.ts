import { parseSiteMapFile } from './site-map-import.util';

const f = (name: string, text: string) => ({ originalname: name, buffer: Buffer.from(text) }) as Express.Multer.File;

describe('parseSiteMapFile', () => {
  it('reads Directory Name / File Name in any column order and case, drops blanks and repeats', async () => {
    const r = await parseSiteMapFile(f('m.csv', 'file name,DIRECTORY NAME\nindex.js,/src\nindex.js,/src\n,\napp.js,\n,/lib\n'));
    expect(r.rows).toEqual([
      { directoryName: '/src', fileName: 'index.js' },
      { directoryName: '', fileName: 'app.js' },
      { directoryName: '/lib', fileName: '' },
    ]);
    expect(r.duplicates).toBe(1);
  });
  it('rejects a missing header, wrong type, empty and header-only files', async () => {
    await expect(parseSiteMapFile(f('m.csv', 'Directory,File\na,b'))).rejects.toThrow(/Directory Name, File Name/);
    await expect(parseSiteMapFile(f('m.txt', 'x'))).rejects.toThrow(/\.csv and \.xlsx/);
    await expect(parseSiteMapFile(undefined)).rejects.toThrow(/empty/);
    await expect(parseSiteMapFile(f('m.csv', 'Directory Name,File Name\n'))).rejects.toThrow(/No rows/);
  });
});

describe('parseSiteMapFile: large files', () => {
  const big = (n: number, extra = '') => 'Directory Name,File Name\n' + Array.from({ length: n }, (_, i) => `/src/m${i % 50},F${i}.java`).join('\n') + extra;
  it.each([1000, 5000, 5001, 25000])('imports every row of a %i-row file, in order', async (n) => {
    const r = await parseSiteMapFile(f('m.csv', big(n)));
    expect(r.rows).toHaveLength(n);
    expect(r.rows[0].fileName).toBe('F0.java');
    expect(r.rows[n - 1].fileName).toBe(`F${n - 1}.java`);
  });
  it('reports progress while reading', async () => {
    const seen: number[] = [];
    const { parseSiteMapBuffer } = await import('./site-map-import.util');
    await parseSiteMapBuffer(Buffer.from(big(12000)), 'm.csv', { progressEvery: 5000, onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([5000, 10000, 12000]);
  });
  it('rejects a file over the row limit instead of cutting it off', async () => {
    const { parseSiteMapBuffer } = await import('./site-map-import.util');
    await expect(parseSiteMapBuffer(Buffer.from(big(11)), 'm.csv', { maxRows: 10 })).rejects.toThrow(/Too many rows \(maximum 10\)/);
    await expect(parseSiteMapBuffer(Buffer.from(big(10)), 'm.csv', { maxRows: 10 })).resolves.toBeDefined();
  });
  it('counts every rejected row even past the reported list', async () => {
    const long = 'x'.repeat(501);
    const r = await parseSiteMapFile(f('m.csv', big(2) + `\n/a,${long}\n/b,${long}`));
    expect(r.rows).toHaveLength(2);
    expect(r.rejected).toBe(2);
    expect(r.errors[0].line).toBe(4);
  });
});
