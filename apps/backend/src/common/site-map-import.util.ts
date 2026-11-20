import { BadRequestException } from '@nestjs/common';
import { parseUploadedFileToCsv } from './bulk-upload-file.util';
import { CsvRowStream, normalizeCsvHeader } from './csv-validation.util';

export interface SiteMapRow {
  directoryName: string;
  fileName: string;
}
export interface SiteMapRejection {
  line: number;
  value: string;
  reason: string;
}
export interface SiteMapImportResult {
  rows: SiteMapRow[];
  /** The first rejected rows (capped), with the reason. */
  errors: SiteMapRejection[];
  /** Every rejected row, including those past the cap on `errors`. */
  rejected: number;
  duplicates: number;
  /** Data rows read (blank rows excluded). */
  processed: number;
}

/** Most rows one Site Map may have. Configurable; the default is what the importer was measured to handle (see the import tests). */
export const SITE_MAP_MAX_ROWS = Math.max(1, parseInt(process.env.SITE_MAP_MAX_ROWS || '', 10) || 100_000);
/** Largest Site Map upload, in bytes. Matches the multer cap (UPLOAD_LIMITS) that every upload already has. */
export const SITE_MAP_MAX_BYTES = 25 * 1024 * 1024;
const MAX_FIELD = 500;
const CHUNK_CHARS = 256 * 1024;
const MAX_REPORTED_ERRORS = 1000;

export interface SiteMapParseOptions {
  maxRows?: number;
  /** Called about every `progressEvery` rows and once at the end, with the rows read so far. */
  onProgress?: (processed: number) => void;
  progressEvery?: number;
}

/**
 * Reads a Site Map file (.csv or .xlsx) with the header row "Directory Name", "File Name" (any order, any case).
 * Rows with neither value are skipped; repeated Directory+File pairs are dropped. The file is only read as data.
 *
 * The .xlsx is converted by the existing hardened path (zip-bomb, macro and formula checks). That conversion is
 * not incremental (SheetJS cannot stream a read), so large workbooks must be parsed off the API's event loop: see
 * site-map-worker.ts. The CSV text is then consumed in bounded chunks, never split into a second full copy.
 */
export async function parseSiteMapBuffer(buffer: Buffer, originalname: string, opts: SiteMapParseOptions = {}): Promise<SiteMapImportResult> {
  if (!buffer?.length) throw new BadRequestException('No file uploaded, or the file is empty.');
  const name = (originalname || '').toLowerCase();
  if (!name.endsWith('.csv') && !name.endsWith('.xlsx')) throw new BadRequestException('Only .csv and .xlsx files are allowed.');
  const maxRows = opts.maxRows ?? SITE_MAP_MAX_ROWS;

  // maxRows data rows + the header, +1 so one row too many is detected rather than silently cut off.
  const text = await parseUploadedFileToCsv({ buffer, originalname } as Express.Multer.File, SITE_MAP_MAX_BYTES, maxRows + 2);

  const result: SiteMapImportResult = { rows: [], errors: [], rejected: 0, duplicates: 0, processed: 0 };
  const seen = new Set<string>();
  let header: string[] | null = null;
  let dir = -1;
  let fileCol = -1;
  let line = 0;
  let dataRows = 0;
  const every = opts.progressEvery ?? 5000;

  const onRow = (r: string[]) => {
    line++;
    if (!header) {
      header = r.map(normalizeCsvHeader);
      dir = header.indexOf('directoryname');
      fileCol = header.indexOf('filename');
      if (dir < 0 || fileCol < 0) throw new BadRequestException('Missing column. The header row must contain: Directory Name, File Name.');
      return;
    }
    if (++dataRows > maxRows) throw new BadRequestException(`Too many rows (maximum ${maxRows}).`);
    const row: SiteMapRow = { directoryName: (r[dir] ?? '').trim(), fileName: (r[fileCol] ?? '').trim() };
    if (!row.directoryName && !row.fileName) return;
    result.processed++;
    if (result.processed % every === 0) opts.onProgress?.(result.processed);
    if (row.directoryName.length > MAX_FIELD || row.fileName.length > MAX_FIELD) {
      result.rejected++;
      if (result.errors.length < MAX_REPORTED_ERRORS) result.errors.push({ line, value: (row.fileName || row.directoryName).slice(0, 60), reason: `Longer than ${MAX_FIELD} characters` });
      return;
    }
    const key = `${row.directoryName}\u0000${row.fileName}`;
    if (seen.has(key)) {
      result.duplicates++;
      return;
    }
    seen.add(key);
    result.rows.push(row);
  };

  const stream = new CsvRowStream(onRow, { maxFieldChars: MAX_FIELD * 4 });
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < clean.length; i += CHUNK_CHARS) stream.write(clean.slice(i, i + CHUNK_CHARS));
  stream.end();
  if (!header) throw new BadRequestException('Missing column. The header row must contain: Directory Name, File Name.');
  if (result.rows.length === 0) throw new BadRequestException('No rows to import: the file has a header but no Directory Name / File Name values.');
  opts.onProgress?.(result.processed);
  return result;
}

/** Same as parseSiteMapBuffer, for an in-memory multer file. */
export async function parseSiteMapFile(file: Express.Multer.File | undefined): Promise<SiteMapImportResult> {
  if (!file?.buffer?.length) throw new BadRequestException('No file uploaded, or the file is empty.');
  return parseSiteMapBuffer(file.buffer, file.originalname || '');
}
