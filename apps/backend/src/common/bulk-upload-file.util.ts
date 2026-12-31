import { BadRequestException } from '@nestjs/common';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { assertZipInflatesWithin } from './zip-limits.util';
import { MAX_CSV_COLUMNS } from './csv-validation.util';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10MB

// Multer cap for every file upload, so oversized files are rejected while streaming instead of buffered in memory.
export const UPLOAD_LIMITS = { limits: { fileSize: 25 * 1024 * 1024, files: 1 } };
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // 'PK\x03\x04'

// Zip entries that indicate macros, embedded objects, or external links —
// none of these can appear in a legitimate data-only .xlsx.
const DANGEROUS_ENTRY_PATTERNS = [
  /^xl\/vbaProject\.bin$/i,
  /^xl\/embeddings\//i,
  /^xl\/oleObjects\//i,
  /^xl\/activeX\//i,
  /^xl\/externalLinks\//i,
];

/**
 * Turns an uploaded bulk-upload file (.csv or .xlsx) into plain CSV text,
 * rejecting anything that isn't inert data before a single row is read.
 * Never evaluates file content — formulas, macros, and embedded objects are
 * treated as reasons to reject, not to execute.
 */
export async function parseUploadedFileToCsv(file?: Express.Multer.File, maxBytes: number = MAX_UPLOAD_BYTES, maxSheetRows: number = 50_001): Promise<string> {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new BadRequestException('No file uploaded, or the file is empty.');
  }
  if (file.buffer.length > maxBytes) {
    throw new BadRequestException(`File is too large. Maximum upload size is ${Math.round(maxBytes / (1024 * 1024))}MB.`);
  }

  const name = (file.originalname || '').toLowerCase();
  const isZip = file.buffer.subarray(0, 4).equals(ZIP_MAGIC);

  if (name.endsWith('.xlsx')) {
    if (!isZip) {
      throw new BadRequestException('File is not a valid .xlsx file.');
    }
    return parseXlsxToCsv(file.buffer, maxSheetRows);
  }

  if (name.endsWith('.csv')) {
    // A .csv can never legitimately be a zip container (that's what an
    // .xlsx/.xlsm actually is) — reject content that's been mislabeled.
    if (isZip) {
      throw new BadRequestException('File content does not match .csv format (looks like a binary/Office file).');
    }
    const text = file.buffer.toString('utf-8');
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x08\x0e-\x1f]/.test(text)) {
      throw new BadRequestException('File does not appear to be a valid text CSV.');
    }
    return text;
  }

  throw new BadRequestException('Only .csv and .xlsx files are allowed.');
}

async function parseXlsxToCsv(buffer: Buffer, maxSheetRows: number): Promise<string> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new BadRequestException('File is not a valid .xlsx file.');
  }

  const entryNames = Object.keys(zip.files);
  // Zip-bomb guard: declared uncompressed size is checked before the workbook parser expands anything.
  const declared = entryNames.reduce((n, e) => n + ((zip.files[e] as any)._data?.uncompressedSize ?? 0), 0);
  if (entryNames.length > 500 || declared > 100 * 1024 * 1024) {
    throw new BadRequestException('File rejected: workbook is too large when decompressed.');
  }
  // The declared sizes are sender-controlled (and absent on some entries): count what the entries really inflate to.
  await assertZipInflatesWithin(zip, 100 * 1024 * 1024, 'File rejected: workbook is too large when decompressed.');
  if (entryNames.some((entry) => DANGEROUS_ENTRY_PATTERNS.some((p) => p.test(entry)))) {
    throw new BadRequestException(
      'File rejected: macros, embedded objects, or external links are not allowed in bulk upload files.',
    );
  }

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: true, bookVBA: true, sheetRows: maxSheetRows });
  } catch {
    throw new BadRequestException('File is not a valid .xlsx file.');
  }

  if (workbook.vbaraw) {
    throw new BadRequestException('File rejected: macro-enabled workbooks are not allowed.');
  }

  const sheetName = workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) {
    throw new BadRequestException('The uploaded workbook has no sheets.');
  }

  const hasFormula = Object.keys(sheet).some((key) => key[0] !== '!' && (sheet[key] as XLSX.CellObject)?.f);
  if (hasFormula) {
    throw new BadRequestException('File rejected: formulas are not allowed in bulk upload files. Use static values only.');
  }

  boundSheetRange(sheet);
  return XLSX.utils.sheet_to_csv(sheet);
}

/** sheet_to_csv visits every cell of the sheet's range, filled or not. */
const MAX_SHEET_CELLS = 2_000_000;

/**
 * Two cells at opposite corners of a sheet make a tiny file with a range of millions of cells. A range that is too large
 * only because of empty formatted cells is narrowed to what holds a value; one whose values really span it is refused.
 */
function boundSheetRange(sheet: XLSX.WorkSheet): void {
  if (!sheet['!ref']) return;
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const tooLarge = () => {
    const columns = range.e.c - range.s.c + 1;
    return columns > MAX_CSV_COLUMNS || columns * (range.e.r - range.s.r + 1) > MAX_SHEET_CELLS;
  };
  if (!tooLarge()) return;

  const end = { r: range.s.r, c: range.s.c };
  for (const key of Object.keys(sheet)) {
    if (key[0] === '!') continue;
    const value = (sheet[key] as XLSX.CellObject).v;
    if (value === undefined || value === '') continue;
    const at = XLSX.utils.decode_cell(key);
    end.r = Math.max(end.r, at.r);
    end.c = Math.max(end.c, at.c);
  }
  range.e = end;
  if (tooLarge()) {
    throw new BadRequestException(`File rejected: the first sheet spans too many cells (max ${MAX_CSV_COLUMNS} columns and ${MAX_SHEET_CELLS} cells).`);
  }
  sheet['!ref'] = XLSX.utils.encode_range(range);
}
