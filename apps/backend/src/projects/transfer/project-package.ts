// The file one PMIS hands a project to another in: a .zip of project.json and the PoC images, optionally encrypted.
import { BadRequestException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto';
import JSZip from 'jszip';
import { assertZipInflatesWithin } from '../../common/zip-limits.util';

export const PACKAGE_MAX_BYTES = 200 * 1024 * 1024;
const INFLATED_MAX_BYTES = 500 * 1024 * 1024;
const MAX_FINDINGS = 5000;
const MAX_IMAGES = 3000;
const MAX_TEXT = 200_000;
const MAX_JSON = 5 * 1024 * 1024;
// A Site Map comes from a source file of up to 25 MB, and grows when written out with its field names.
const MAX_SITE_MAP_JSON = 48 * 1024 * 1024;
// project.json is parsed in one go, in memory many times its size: bound both its length and how many values it holds.
const MAX_PROJECT_JSON = 64 * 1024 * 1024;
const MAX_VALUES = 3_000_000;
const MAGIC = Buffer.from('PMISPRJ1');

export const TEXT_FIELDS = ['name', 'clientName', 'scope', 'appVersion', 'location', 'clientSpocName', 'clientSpocDesignation', 'clientSpocEmail',
  'documentVersion', 'toolsUsed', 'testingEnvironment', 'qaReviewerName', 'applicationDetails', 'testingType', 'loginSystemTypes', 'applicationNature',
  'testingLimitation', 'mobilePlatform', 'sha1', 'codeLocation', 'systemUsername', 'systemHostname', 'loc', 'externalInternal', 'networkActivityType',
  'quarter', 'complianceStatus'] as const;
export const DATE_FIELDS = ['startDate', 'startDateChangedAt', 'endDate', 'createdAt'] as const;
export const JSON_FIELDS = ['networkScope', 'nmapPorts', 'siteMap', 'toolsUsedTable', 'customFieldValues'] as const;
const SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Info'];

export type Step = { stepNo: number; description: string; images: string[] };
export type Vuln = {
  name: string; severity: string; cvssScore: number | null; cvssVector: string | null; cvssVectorSource: string | null; description: string;
  impact: string; remediation: string; references: string; cveId: string | null; cweId: string | null; category: string | null;
  projectOnly: null | { source: string; sourceKey: string; classification: string };
};
export type PackagedFinding = {
  vulnerability: Vuln; testerNotes: string; status: string; affectedInstances: string[]; authenticationType: string | null;
  proofOfConcept: string | null; vulnerabilityDependency: string | null; reportStatus: string; closureRemarks: string | null;
  cvssScoreOverride: number | null; cvssVectorOverride: string | null; createdAt: string; evidence: string[]; steps: Step[];
};
export type ProjectPackage = { project: Record<string, any>; findings: PackagedFinding[] };

const bad = (message: string) => new BadRequestException(message);
const key = (passphrase: string, salt: Buffer) => scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

/** `images` maps the names used in the package (files/1, files/2 …) to their bytes. */
export async function writePackage(data: ProjectPackage, images: Map<string, Buffer>, passphrase?: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('project.json', JSON.stringify({ format: 'pmis-project', version: 1, ...data }));
  // Images are compressed already: compressing them again takes over a minute per 100 MB and saves next to nothing.
  for (const [name, bytes] of images) zip.file(name, bytes, { compression: 'STORE' });
  const plain = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (!passphrase) return plain;
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

function decrypt(file: Buffer, passphrase?: string): Buffer {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) return file;
  if (!passphrase) throw bad('This file is protected. Enter its passphrase.');
  const at = MAGIC.length;
  try {
    // The tag length is fixed: a cut-off file would otherwise give a short tag, which Node accepts and is weak.
    const decipher = createDecipheriv('aes-256-gcm', key(passphrase, file.subarray(at, at + 16)), file.subarray(at + 16, at + 28), { authTagLength: 16 });
    decipher.setAuthTag(file.subarray(at + 28, at + 44));
    return Buffer.concat([decipher.update(file.subarray(at + 44)), decipher.final()]);
  } catch {
    throw bad('Wrong passphrase, or the file is damaged.');
  }
}

// ---- Everything below treats the file as untrusted: only the fields listed here are ever read from it -------------------

const text = (v: unknown, what: string, max = MAX_TEXT): string => {
  if (typeof v !== 'string' || v.length > max) throw bad(`Not a valid project file (${what}).`);
  return v;
};
const optional = (v: unknown, what: string) => (v === null || v === undefined ? null : text(v, what));
const number = (v: unknown, what: string): number | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`Not a valid project file (${what}).`);
  return v;
};
const date = (v: unknown, what: string): string | null => {
  if (v === null || v === undefined) return null;
  if (Number.isNaN(Date.parse(text(v, what, 40)))) throw bad(`Not a valid project file (${what}).`);
  return v as string;
};
const list = (v: unknown, what: string, max: number): any[] => {
  if (!Array.isArray(v) || v.length > max) throw bad(`Not a valid project file (${what}).`);
  return v;
};

function readVuln(v: any): Vuln {
  if (!v || !SEVERITIES.includes(v.severity)) throw bad('Not a valid project file (severity).');
  const only = v.projectOnly;
  return {
    name: text(v.name, 'vulnerability name', 1000), severity: v.severity, cvssScore: number(v.cvssScore, 'CVSS score'),
    cvssVector: optional(v.cvssVector, 'CVSS vector'), cvssVectorSource: optional(v.cvssVectorSource, 'CVSS source'),
    description: text(v.description, 'description'), impact: text(v.impact, 'impact'), remediation: text(v.remediation, 'remediation'),
    references: text(v.references, 'references'), cveId: optional(v.cveId, 'CVE'), cweId: optional(v.cweId, 'CWE'),
    category: optional(v.category, 'category'),
    projectOnly: only
      ? { source: text(only.source, 'source', 40), sourceKey: text(only.sourceKey, 'source key', 1000), classification: text(only.classification, 'classification', 40) }
      : null,
  };
}

/** Whether the JSON holds more than MAX_VALUES objects, lists and items, counted without parsing it. */
function tooManyValues(bytes: Buffer): boolean {
  let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if ((c === 0x2c || c === 0x7b || c === 0x5b) && ++n > MAX_VALUES) return true; // , { [
  }
  return false;
}

export async function readPackage(file: Buffer, passphrase?: string): Promise<{ data: ProjectPackage; images: Map<string, Buffer> }> {
  const zip = await JSZip.loadAsync(decrypt(file, passphrase)).catch(() => { throw bad('Not a PMIS project file.'); });
  await assertZipInflatesWithin(zip, INFLATED_MAX_BYTES, 'The project file is too large when unpacked.');
  const bytes = await zip.file('project.json')?.async('nodebuffer');
  if (!bytes?.length) throw bad('Not a PMIS project file.');
  if (bytes.length > MAX_PROJECT_JSON || tooManyValues(bytes)) throw bad('The project in this file is too large to import.');
  const raw = bytes.toString('utf8');
  let json: any;
  try { json = JSON.parse(raw); } catch { throw bad('Not a PMIS project file.'); }
  if (json?.format !== 'pmis-project') throw bad('Not a PMIS project file.');
  if (json.version !== 1) throw bad('This project file was made by a newer version of PMIS.');

  const source = json.project ?? {};
  const project: Record<string, any> = {};
  for (const f of TEXT_FIELDS) project[f] = optional(source[f], f);
  if (!project.name || !project.clientName) throw bad('Not a valid project file (name).');
  for (const f of DATE_FIELDS) project[f] = date(source[f], f);
  if (!project.startDate) throw bad('Not a valid project file (start date).');
  // Absent in files made before PMIS had it.
  project.aiFeatures = source.aiFeatures === true;
  for (const f of JSON_FIELDS) {
    if (source[f] !== null && source[f] !== undefined && (typeof source[f] !== 'object' || JSON.stringify(source[f]).length > (f === 'siteMap' ? MAX_SITE_MAP_JSON : MAX_JSON))) {
      throw bad(`Not a valid project file (${f}).`);
    }
    project[f] = source[f] ?? null;
  }
  for (const f of ['status', 'complianceType', 'category', 'subType']) project[f] = optional(source[f], f);
  for (const f of ['totalScopeCount', 'reportVersionCounter']) {
    const n = number(source[f], f);
    if (n !== null && (!Number.isInteger(n) || n < 0 || n > 1_000_000)) throw bad(`Not a valid project file (${f}).`);
    project[f] = n;
  }

  const images = new Map<string, Buffer>();
  const image = async (name: unknown): Promise<string> => {
    const n = text(name, 'image reference', 20);
    if (!/^files\/\d{1,6}$/.test(n)) throw bad('Not a valid project file (image reference).');
    if (!images.has(n)) {
      const entry = zip.file(n);
      if (!entry || images.size >= MAX_IMAGES) throw bad('Not a valid project file (images).');
      images.set(n, await entry.async('nodebuffer'));
    }
    return n;
  };

  const findings: PackagedFinding[] = [];
  for (const f of list(json.findings, 'findings', MAX_FINDINGS)) {
    const steps: Step[] = [];
    for (const s of list(f?.steps, 'steps', 500)) {
      const stepImages: string[] = [];
      for (const n of list(s?.images, 'step images', 100)) stepImages.push(await image(n));
      const stepNo = number(s.stepNo, 'step number');
      if (stepNo === null || !Number.isInteger(stepNo)) throw bad('Not a valid project file (step number).');
      steps.push({ stepNo, description: text(s.description, 'step'), images: stepImages });
    }
    const evidence: string[] = [];
    for (const n of list(f.evidence, 'evidence', 100)) evidence.push(await image(n));
    findings.push({
      vulnerability: readVuln(f.vulnerability),
      testerNotes: text(f.testerNotes, 'notes'), status: text(f.status, 'status', 40),
      affectedInstances: list(f.affectedInstances, 'affected instances', 20_000).map((i) => text(i, 'affected instance', 4000)),
      authenticationType: optional(f.authenticationType, 'authentication'), proofOfConcept: optional(f.proofOfConcept, 'proof of concept'),
      vulnerabilityDependency: optional(f.vulnerabilityDependency, 'dependency'), reportStatus: text(f.reportStatus, 'report status', 100),
      closureRemarks: optional(f.closureRemarks, 'closure remarks'), cvssScoreOverride: number(f.cvssScoreOverride, 'CVSS override'),
      cvssVectorOverride: optional(f.cvssVectorOverride, 'CVSS override'), createdAt: date(f.createdAt, 'date') ?? new Date().toISOString(),
      evidence, steps,
    });
  }
  return { data: { project, findings }, images };
}
