import { BadRequestException } from '@nestjs/common';
import { ReportFormat, TemplateCategory, TemplateSubType } from '@prisma/client';
import JSZip from 'jszip';
import { assertZipInflatesWithin } from '../common/zip-limits.util';
import { PLATFORMS } from './template-subtypes';
import { asvVariantFromName } from './asv-report';

/** Bulk upload: one .zip of report templates. Compliance Type and Testing Type are read from folder and file names. */
export const BULK_ZIP_MAX_BYTES = 100 * 1024 * 1024;
export const BULK_MAX_TEMPLATES = 100;
const BULK_MAX_UNPACKED_BYTES = 300 * 1024 * 1024;

export type BulkClassification = { category: TemplateCategory | null; subTypes: TemplateSubType[] };
export type BulkEntry = BulkClassification & { path: string; fileName: string; name: string; reportFormat: ReportFormat; buffer: Buffer };

// Matched against the name in lower case with every run of other characters turned into one space.
const CATEGORY_WORDS: [TemplateCategory, RegExp][] = [
  [TemplateCategory.PCI, /\bpci\b/],
  [TemplateCategory.VAPT, /\bvapt\b/],
  [TemplateCategory.CERT_IN, /\bcert ?in\b/],
  [TemplateCategory.NPCI, /\bnpci\b/],
  [TemplateCategory.ASV, /\basv\b/],
];
const SUB_TYPE_WORDS: [TemplateSubType, RegExp][] = [
  [TemplateSubType.WEB, /\bweb(app)?\b/],
  [TemplateSubType.API, /\bapis?\b/],
  [TemplateSubType.MOBILE, /\bmobile\b/],
  [TemplateSubType.THICK_CLIENT, /\bthick ?client\b/],
  [TemplateSubType.NETWORK, /\bnetwork\b/],
  [TemplateSubType.SCR, /\bscr\b|\b(secure|source) code review\b/],
];

// {Placeholders} belong to the name of the report that will be generated, not to the template's type: the "{VAPT}" in a PCI
// Network template's name must not make it a VAPT one.
const words = (s: string) => s.replace(/\{[^{}]*\}/g, ' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ');

/** Issue Log samples are kept beside the report templates; the Issue Log is built from Settings, not from a template. */
export const isIssueLogSample = (fileName: string) => /^issue[ _-]*log/i.test(fileName);
const matches = <T>(text: string, table: [T, RegExp][]) => table.filter(([, re]) => re.test(words(text))).map(([v]) => v);

/**
 * The file name decides; a folder name is used only for what the file name does not say (the nearest folder first). A name
 * with two compliance types is left undecided for the user, never guessed. Several Testing Types mean one template for all.
 */
export function classifyTemplatePath(path: string): BulkClassification {
  const parts = path.replace(/\.[^./]+$/, '').split('/').reverse();
  const first = <T>(table: [T, RegExp][]): T[] => parts.map((p) => matches(p, table)).find((found) => found.length > 0) ?? [];
  const categories = first(CATEGORY_WORDS);
  let subTypes = first(SUB_TYPE_WORDS);
  // Excel reports exist only for Network projects.
  if (subTypes.length === 0 && /\.xlsx$/i.test(path)) subTypes = [TemplateSubType.NETWORK];
  const category = categories.length === 1 ? categories[0] : null;
  // ASV is Network only, so a name need not say it.
  if (subTypes.length === 0 && category === TemplateCategory.ASV) subTypes = [TemplateSubType.NETWORK];
  return { category, subTypes: subTypes.filter((s) => PLATFORMS.includes(s)) };
}

/** The .docx and .xlsx files of the archive. Nothing is written to disk and folder names never become paths. */
export async function readTemplateBundle(zipBuffer: Buffer): Promise<{ entries: BulkEntry[]; ignored: string[] }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(zipBuffer);
  } catch {
    throw new BadRequestException('The file is not a readable .zip archive.');
  }
  const files = Object.values(zip.files)
    .filter((f) => !f.dir && !f.name.split('/').some((p) => p === '__MACOSX' || p.startsWith('.') || p.startsWith('~$')))
    .sort((a, b) => a.name.localeCompare(b.name));
  const templates = files.filter((f) => /\.(docx|xlsx)$/i.test(f.name) && !isIssueLogSample(f.name.split('/').pop()!));
  if (templates.length === 0) throw new BadRequestException('The .zip holds no .docx or .xlsx templates.');
  if (templates.length > BULK_MAX_TEMPLATES) throw new BadRequestException(`A .zip may hold at most ${BULK_MAX_TEMPLATES} templates.`);
  await assertZipInflatesWithin(zip, BULK_MAX_UNPACKED_BYTES, 'The .zip is too large when unpacked.');

  const entries: BulkEntry[] = [];
  for (const file of templates) {
    const fileName = file.name.split('/').pop()!.split('\\').pop()!;
    entries.push({
      path: file.name,
      fileName,
      name: fileName.replace(/\.[^.]+$/, '').trim().slice(0, 255) || 'Template',
      reportFormat: /\.xlsx$/i.test(fileName) ? ReportFormat.EXCEL : ReportFormat.WORD,
      ...classifyTemplatePath(file.name),
      buffer: await file.async('nodebuffer'),
    });
  }
  return { entries, ignored: files.filter((f) => !templates.includes(f)).map((f) => f.name) };
}

type Target = BulkClassification & { path: string; reportFormat: ReportFormat };

/** Files that would replace each other if all were activated: same compliance type, format and a shared Testing Type. */
export function conflictingPaths(items: Target[]): Set<string> {
  const owners = new Map<string, string[]>();
  for (const item of items) {
    if (!item.category) continue;
    for (const subType of item.subTypes) {
      // ASV keeps an Executive and a Technical template active side by side.
      const variant = item.category === TemplateCategory.ASV ? asvVariantFromName(item.path.split('/').pop()!) : null;
      const key = `${item.category}:${variant}:${item.reportFormat}:${subType}`;
      owners.set(key, [...(owners.get(key) ?? []), item.path]);
    }
  }
  return new Set([...owners.values()].filter((paths) => paths.length > 1).flat());
}
