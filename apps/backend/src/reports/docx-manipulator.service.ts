import { asksAboutAiFeatures } from '../common/ai-features';
import { badgeKey, severityBadges } from './asv-badges';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { defaultRiskPair } from '../common/risk-matrix.util';
import { replaceTags } from '../common/linear-regex.util';
import { stripCvssPrefix } from '../common/cvss-vector.util';
import { LINE_SEP } from '../common/nessus-text.util';
import * as JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { NmapPortRecord } from '../common/nmap-parser.util';

export interface TemplateField {
  id: string;
  name: string;
  normalizedName: string;
  category: 'project_info' | 'vulnerability' | 'contact' | 'date' | 'other';
  description: string;
  isRepeatable: boolean;
}

export interface FieldRule {
  /** Normalized substrings to match against the placeholder text */
  match: string[];
  /** Value to insert */
  value: string;
  /** If true, ALL substrings must be present (e.g. a merged "Start Date ... End Date ..." run). Default: any match wins */
  requireAll?: boolean;
  /** If true, the placeholder name must EQUAL a match entry (a short name like "loc" must not catch "location"). */
  exact?: boolean;
  /** Occurrence-ordered values: the Nth matching placeholder in the document gets values[N] (used when one placeholder name repeats with different values). */
  values?: string[];
}

export interface PocStepData {
  stepNo: number;
  description: string;
  imageKey?: string | null;
  /** Every PoC of the step, in order. `imageKey` alone (older callers) is the same as a one-item list. */
  imageKeys?: string[];
}

export interface PocImage {
  key: string;
  buffer: Buffer;
  extension: string; // 'png' | 'jpg' | 'jpeg' | 'gif'
}

export interface PersonValues {
  fullName: string;
  designation: string;
  phone: string;
  email: string;
}

export interface ContactValues {
  avp?: PersonValues;
  tl?: PersonValues;
  tester?: PersonValues;
}

export interface SiteMapRow {
  directoryName: string;
  fileName: string;
}

export interface NetworkScopeRow {
  ip: string;
  domainHostname: string;
  purpose: string;
}

export interface ToolUsedRow {
  name: string;
  version: string;
  licenseType: string;
}

export interface AsvOptions {
  /** Part 3a lines; the findings argument holds the detailed blocks. */
  summary: FindingData[];
  /** One entry per host; no recommendations means the host passed. */
  hostComments: { host: string; recommendations: string[]; patches?: string }[];
  /** Part 3b rows and Part 3c paragraphs, from the scan's PDF; empty leaves the template's own row. */
  specialNotes?: string[][];
  fullNotes?: string[];
  rowSets: Record<string, string>[][];
  pass: number;
  fail: number;
}

export interface FindingData {
  no: number;
  title: string;
  severity: string;
  cvssScore: number | null;
  cvssVector: string | null;
  /** SCR projects: CVSS score/vector placeholders print empty (Fortify supplies none and the report doesn't use it). */
  hideCvss?: boolean;
  /**
   * Set only for a Fortify finding in an SCR project (the risk-matrix context). {Likelihood} and {Impact} then print
   * these matrix-derived levels (empty when the severity is not one the matrix supports). Everywhere else it is
   * undefined and {Impact} keeps meaning the narrative impact text.
   */
  scrRisk?: { likelihood: string; impact: string };
  description: string;
  impact: string;
  remediation: string;
  references: string;
  cveId: string | null;
  cweId: string | null;
  affectedInstances: string;
  authenticationType: string | null;
  vulnerabilityDependency: string | null;
  reportStatus: string;
  /** e.g. 'VA Finding' for scan imports; null for library findings. */
  classification?: string | null;
  /** Scan plugin output; printed in the PoC snapshot cell of VA findings' steps that have no screenshot. */
  pocText?: string | null;
  /** VA = scan import (project-scoped), PT = Vulnerability DB. Drives the VA/PT table split in Network reports. */
  findingType?: 'VA' | 'PT';
  /** The Admin's display name for `severity` (Settings > Workflow); printed instead of it when set. */
  severityLabel?: string;
  /** Set only for a Compliant project: the tester's remark, or the default sentence. Prints a final "Closure Remarks" row. */
  closureRemarks?: string;
  pocSteps: PocStepData[];
  /** ASV findings only: values for their own `{ASV ...}` placeholders, by exact normalized name. */
  extra?: Record<string, string>;
  /** ASV detailed blocks only: the host, printed in the empty bar above the table wherever it changes. */
  heading?: string;
}

export interface TemplateAnalysis {
  fields: TemplateField[];
  hasSummaryTable: boolean;
  hasDetailedTable: boolean;
  missingMandatory: string[];
  warnings: string[];
}

interface RegisteredImage {
  rId: string;
  mediaName: string;
  widthEmu: number;
  heightEmu: number;
}

const EMU_PER_PX = 9525; // 96 DPI
const MAX_IMAGE_WIDTH_EMU = 5029200; // 5.5 inches

/** Fallback if the caller doesn't pass admin-configured colors (matches settings.defaults.ts). */
const DEFAULT_SEVERITY_COLORS: Record<string, string> = {
  Critical: '#c00000', High: '#ff0000', Medium: '#ffc000', Low: '#ffff00', Info: '#92d050',
};

@Injectable()
export class DocxManipulatorService {
  private readonly logger = new Logger(DocxManipulatorService.name);
  private readonly W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  private readonly R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  private readonly WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  private readonly A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  private readonly PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
  private readonly RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
  private readonly CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
  /** Matches a single {Parameter} placeholder; braces don't nest so this stays non-greedy without lookahead tricks. */
  private readonly PLACEHOLDER_RE = /\{([^{}]+)\}/g;

  // ---------------------------------------------------------------------------
  // Template field extraction (upload flow)
  // ---------------------------------------------------------------------------

  /**
   * Extract `{Parameter}` placeholders from a DOCX buffer. Parameter
   * detection no longer depends on yellow highlighting — only literal
   * {...} text counts. Scoped to paragraphs outside any table, so this
   * never sees (or interferes with) the findings/summary/contact tables,
   * which keep their own dedicated, highlight-based cell-filling logic.
   */
  async extractPlaceholderFields(docxBuffer: Buffer): Promise<TemplateField[]> {
    const { doc } = await this.loadDocument(docxBuffer);
    const paragraphs = Array.from(doc.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
    const fields: Map<string, TemplateField> = new Map();

    // Extraction is read-only reporting of what's literally in the
    // template, so — unlike the generation-time replacement pass — it
    // scans everywhere, including the findings/contact tables. Those
    // tables are populated by their own dedicated logic at generation
    // time, but their {Parameter} placeholders still need to show up in
    // Template Mapping for Admin visibility.
    for (const para of paragraphs) {
      const fullText = this.getParagraphRunSpans(para).map((s) => s.text).join('');
      const re = new RegExp(this.PLACEHOLDER_RE);
      let match: RegExpExecArray | null;
      while ((match = re.exec(fullText))) {
        const raw = match[1].trim();
        if (/^[#/]\s*(VA|PT|NETWORK|WEB|MOBILE|TC|SCR|INTERNAL|EXTERNAL|BLACKBOX|GREYBOX|AI)$/i.test(raw)) continue; // conditional block marker, not a field
        if (!raw) continue;

        const normalizedName = this.normalizeFieldName(raw);
        if (!normalizedName || fields.has(normalizedName)) continue;

        fields.set(normalizedName, {
          id: `field_${normalizedName}`,
          name: raw,
          normalizedName,
          category: this.categorizeField(raw),
          description: this.generateDescription(raw),
          isRepeatable: this.isRepeatableField(raw),
        });
      }
    }

    return Array.from(fields.values());
  }

  /**
   * Analyze a template for the upload-validation flow: fields plus
   * structural checks on the mandatory findings tables.
   */
  async analyzeTemplate(docxBuffer: Buffer): Promise<TemplateAnalysis> {
    const fields = await this.extractPlaceholderFields(docxBuffer);
    const { doc } = await this.loadDocument(docxBuffer);
    this.mergeAllHighlightedRuns(doc);

    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    const tables = body ? body.getElementsByTagNameNS(this.W_NS, 'tbl') : ([] as any);

    let hasSummaryTable = false;
    let hasDetailedTable = false;
    let hasPocRow = false;
    for (let t = 0; t < tables.length; t++) {
      const table = tables.item(t);
      if (!table) continue;
      const text = this.tableText(table);
      // Same classification the generator uses (fillFindingsTables): a CVE/CWE
      // header without description/remediation placeholders is a summary table.
      const hasTitle = text.includes('{vulnerability name}') || text.includes('{finding title}');
      const hasCveCwe = text.includes('cve/cwe') || text.includes('{cve/cwe}') || text.includes('{cvss vector}');
      const hasDetailBody = ['{vulnerability description}', '{description}', '{vulnerability remediation}', '{remediation}'].some((k) => text.includes(k));
      if (hasTitle && hasCveCwe && hasDetailBody) {
        hasDetailedTable = true;
        // Same POC-row detection fillDetailedBlock() uses to expand steps.
        if (/poc reproduction|poc snapshot|step\s*1|\{steps\}|\{poc\}/.test(text)) hasPocRow = true;
      }
      if (hasTitle && !hasDetailBody && (hasCveCwe || text.includes('{score value}') || text.includes('{cvss score}') || DocxManipulatorService.hasRatingColumn(text))) hasSummaryTable = true;
    }

    // Required-field keys accept every alias resolveFindingParameter() understands.
    const allText = fields.map((f) => f.normalizedName).join(' ');
    const mandatory: { label: string; present: boolean }[] = [
      { label: 'Summary table ({Vulnerability Name} + {Score Value})', present: hasSummaryTable },
      { label: 'Detailed findings table (with CVE/CWE ID)', present: hasDetailedTable },
      { label: 'Affected URL and Paths', present: ['affected_url', 'affected_instances', 'affected'].some((k) => allText.includes(k)) },
      { label: 'Vulnerability Description', present: allText.includes('vulnerability_description') },
      { label: 'Reference Link', present: ['reference_link', 'vulnerability_references', 'references'].some((k) => allText.includes(k)) },
      { label: 'POC reproduction Steps', present: hasPocRow || allText.includes('poc_reproduction_steps') },
      { label: 'POC Snapshot', present: allText.includes('poc_snapshot') },
    ];

    const missingMandatory = mandatory.filter((m) => !m.present).map((m) => m.label);
    const warnings: string[] = [];
    const suspicious = fields.filter((f) => f.normalizedName.length < 3);
    if (suspicious.length > 0) {
      warnings.push(
        `Suspicious short fields detected (possible split placeholders): ${suspicious
          .map((f) => `"${f.name}"`)
          .join(', ')}`,
      );
    }
    // Optional: not every report type shows it, so it never blocks activation.
    if (!allText.includes('authentication_type')) warnings.push('Authentication Type placeholder not found (optional).');
    if (!hasSummaryTable) warnings.push('Summary-of-findings table was not detected.');
    if (!hasDetailedTable) warnings.push('Detailed-findings table was not detected.');

    return { fields, hasSummaryTable, hasDetailedTable, missingMandatory, warnings };
  }

  // ---------------------------------------------------------------------------
  // Report generation
  // ---------------------------------------------------------------------------

  /**
   * Generate a report by filling template placeholders with rule-based values,
   * filling the template's own summary + detailed findings tables, and
   * embedding POC step images.
   */
  async generateReport(
    templateBuffer: Buffer,
    rules: FieldRule[],
    findings: FindingData[],
    images: PocImage[] = [],
    contacts?: ContactValues,
    severityColors: Record<string, string> = DEFAULT_SEVERITY_COLORS,
    networkScope: NetworkScopeRow[] = [],
    nmapPorts: NmapPortRecord[] = [],
    toolsUsed: ToolUsedRow[] = [],
    reportName?: string,
    options?: { splitVaPt?: boolean; activityType?: string | null; complianceStatus?: string | null; projectCategory?: string | null; projectSubType?: string | null; scopeExposure?: string | null; testingApproach?: string | null; aiFeatures?: boolean | null; siteMap?: SiteMapRow[] | null; asv?: AsvOptions },
  ): Promise<Buffer> {
    const zip = await JSZip.loadAsync(templateBuffer);
    const documentXml = await zip.file('word/document.xml')?.async('text');
    if (!documentXml) {
      throw new Error('Invalid DOCX: document.xml not found');
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(documentXml, 'text/xml');

    // Step 0: register POC images (media files, relationships, content types)
    const badges = options?.asv ? severityBadges([...options.asv.summary, ...findings].map((f) => f.severity)) : [];
    const imageRegistry = await this.registerImages(zip, [...images, ...badges]);
    let asvSummaryTable: Element | undefined;

    // Step 1: merge split highlighted runs so placeholders are whole
    this.mergeAllHighlightedRuns(doc);

    // Step 1.2: {#VA}...{/VA} / {#PT}...{/PT} blocks, kept or dropped by the project's activity type
    this.applyActivityBlocks(doc, options?.activityType, options?.projectSubType, options);

    // Step 1.25: a sub-heading must continue its parent heading's list, not restart another one ("2.1")
    this.alignSubheadingNumbering(doc);

    // Step 1.26: Network reports start the Scope and Detail Findings sections on a new page
    if (options?.splitVaPt) this.startSectionsOnNewPage(doc);

    // Step 1.3: {Project Status} / {Compliance Status} text and background colour
    this.applyComplianceStatus(doc, options?.complianceStatus);

    // Step 1.5: {Report Name} resolves to the final generated filename and,
    // unlike the generic project-info rules below, must populate every
    // occurrence regardless of whether it sits inside a table cell (cover
    // page / footer layouts commonly use tables) — so it runs first, over
    // every paragraph in the document, ahead of all other placeholder passes.
    if (reportName) {
      this.fillReportNamePlaceholder(doc, reportName);
    }

    // Step 2: fill the contact table row-aware (AVP / TL / Tester each get
    // their own phone/email/title — a generic rule cannot distinguish rows).
    // Filled runs lose their highlight, so the generic pass below skips them.
    if (contacts) {
      this.fillContactTable(doc, contacts);
    }

    // Step 2.5: fill the {Network Scope} table (Network testing projects only —
    // a no-op if the template has no such table). Row-cloned like the
    // findings summary table, one row per scope entry, so multiple
    // IP/Domain/Purpose entries stay independently associated.
    this.fillNetworkScopeTable(doc, networkScope);
    this.fillNmapPortsTable(doc, nmapPorts, !!options?.asv);
    this.fillSiteMapTable(doc, options?.siteMap ?? []);
    this.fillToolsUsedTable(doc, toolsUsed);
    if (options?.asv) {
      this.fillRowSets(doc, options.asv.rowSets);
    }

    // Step 3: replace {Parameter} placeholders (project-info / contact / date)
    // using the same rule set and match semantics as before — only the
    // placeholder syntax and replacement precision changed, not the
    // rule-resolution priority (admin-mapped > generic > custom).
    this.replacePlaceholders(doc, this.buildResolver(rules));

    // Step 3.5: serial-number columns ({S No} in e.g. the Engagement Scope asset table)
    this.numberSerialColumns(doc);

    // Step 4: fill the template's own findings tables.
    // Network templates with separate VA / PT tables: VA tables take only VA findings, every other
    // findings table only PT findings, each numbered from 1. Templates without VA tables use the path below unchanged.
    const vaTables = options?.splitVaPt ? this.findVaTables(doc) : [];
    if (vaTables.length > 0) {
      const unresolvedFindingParams = new Set<string>();
      const renumber = (list: FindingData[]) => list.map((f, i) => ({ ...f, no: i + 1 }));
      const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0)!;
      const vaSet = new Set(vaTables);
      const otherTables = (Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[]).filter((t) => !vaSet.has(t));
      this.fillFindingsTables(doc, renumber(findings.filter((f) => f.findingType === 'VA')), imageRegistry, severityColors, unresolvedFindingParams, vaTables);
      this.fillFindingsTables(doc, renumber(findings.filter((f) => f.findingType !== 'VA')), imageRegistry, severityColors, unresolvedFindingParams, otherTables);
      if (unresolvedFindingParams.size > 0) {
        this.logger.debug(`Unresolved finding-table parameter(s) left as literal: ${[...unresolvedFindingParams].join(', ')}`);
      }
    } else if (findings.length > 0 || options?.asv) {
      // Unresolved finding-table {Parameter}s are left as literal text —
      // same as any other unmapped placeholder — never a reason to block
      // generation. Logged for developer diagnostics only.
      const unresolvedFindingParams = new Set<string>();
      asvSummaryTable = this.fillFindingsTables(doc, findings, imageRegistry, severityColors, unresolvedFindingParams, undefined, options?.asv?.summary);
      if (unresolvedFindingParams.size > 0) {
        this.logger.debug(`Unresolved finding-table parameter(s) left as literal: ${[...unresolvedFindingParams].join(', ')}`);
      }
    }

    // Step 4.5: severity charts (e.g. Cert-In "Risk Matrix") — counts from the findings
    await this.updateSeverityCharts(
      zip,
      findings,
      vaTables.length > 0 ? { va: findings.filter((f) => f.findingType === 'VA'), pt: findings.filter((f) => f.findingType !== 'VA') } : undefined,
    );

    this.expandLineSeparators(doc);
    if (options?.asv) {
      // After every placeholder pass: a "{...}" inside scan text must print as written.
      this.fillHostComments(doc, options.asv.hostComments);
      this.fillNoteTable(doc, 'part 3b.', options.asv.specialNotes ?? []);
      this.fillNoteTable(doc, 'part 3c.', (options.asv.fullNotes ?? []).map((note) => [note]));
      this.shadePassFail(doc);
      // Last: w:vAlign has to follow the shading in a cell's properties.
      if (asvSummaryTable) this.centreVertically(asvSummaryTable);
      await this.fillPassFailChart(zip, options.asv.pass, options.asv.fail);
    }

    // Step 4.8: TOC entries match the final document (after every insertion and removal above)
    this.refreshTableOfContents(doc);

    // Step 5: serialize back
    const serializer = new XMLSerializer();
    const updatedXml = serializer.serializeToString(doc);
    zip.file('word/document.xml', updatedXml);

    await this.fillHeaderFooterStatus(zip, options?.complianceStatus, options?.activityType, options?.projectSubType, options);
    await this.markFieldsForUpdate(zip);

    return zip.generateAsync({ type: 'nodebuffer' });
  }

  /**
   * Table of Contents entries, brought in line with the FINAL document (after conditional blocks, inserted and removed
   * content). The TOC is a Word field: its entries are cached text the template was saved with.
   *   - an entry whose target heading is gone (e.g. inside an excluded {#network} block) is removed;
   *   - a Heading 1-3 paragraph with no entry gets one, cloned from an entry of the same level (so style, tabs,
   *     hyperlink and fonts are the template's own), placed in document order;
   *   - every TOC / PAGEREF field is marked dirty so Word recalculates them.
   * What this CANNOT do is compute page numbers: that needs a layout engine (Word or LibreOffice), and none ships in the
   * server image. Existing entries keep their cached number until Word refreshes the fields on open (w:updateFields is
   * set, see markFieldsForUpdate); a newly added entry has an empty number until then.
   */
  private refreshTableOfContents(doc: Document): void {
    const W = this.W_NS;
    const kids = (el: Element, name: string) => (Array.from(el.childNodes as any as Node[]) as Node[]).filter((n) => n.nodeType === 1 && (n as Element).localName === name) as Element[];
    const style = (p: Element) => {
      const pPr = kids(p, 'pPr')[0];
      return (pPr && kids(pPr, 'pStyle')[0]?.getAttributeNS(W, 'val')) || '';
    };
    const instrOf = (p: Element) => (Array.from(p.getElementsByTagNameNS(W, 'instrText')) as Element[]).map((i) => i.textContent || '').join(' ');
    const paras = Array.from(doc.getElementsByTagNameNS(W, 'p')) as Element[];

    // The TOC field's own paragraphs: from the one holding its begin to the one holding its matching end.
    const beginIdx = paras.findIndex((p) => /^\s*TOC\b/.test(instrOf(p)));
    if (beginIdx < 0) return;
    const range: Element[] = [];
    let depth = 0;
    let done = false;
    for (let i = beginIdx; i < paras.length && !done; i++) {
      range.push(paras[i]);
      for (const f of Array.from(paras[i].getElementsByTagNameNS(W, 'fldChar')) as Element[]) {
        const t = f.getAttributeNS(W, 'fldCharType');
        if (t === 'begin') depth++;
        else if (t === 'end' && --depth === 0) { done = true; break; }
      }
    }
    const entryLevel = (p: Element) => Number(/^TOC([1-9])$/i.exec(style(p))?.[1] ?? 0);
    const entries = range.filter((p) => entryLevel(p) > 0);
    if (!entries.length) return;
    const levels = (/\\o\s*"(\d)-(\d)"/.exec(instrOf(paras[beginIdx])) ?? [, '1', '3']).slice(1).map(Number);
    const inRange = new Set(range);

    const marks = Array.from(doc.getElementsByTagNameNS(W, 'bookmarkStart')) as Element[];
    const live = new Set(marks.map((b) => b.getAttributeNS(W, 'name') || b.getAttribute('w:name') || ''));
    const targetOf = (p: Element) => {
      const link = p.getElementsByTagNameNS(W, 'hyperlink').item(0);
      return link?.getAttributeNS(W, 'anchor') || link?.getAttribute('w:anchor') || /PAGEREF\s+(\S+)/.exec(instrOf(p))?.[1] || '';
    };
    // A paragraph that also carries the field's own begin/separate/end runs must stay; only its entry is emptied.
    const carriesField = (p: Element) => kids(p, 'r').some((r) => r.getElementsByTagNameNS(W, 'fldChar').length > 0);

    for (const e of entries) {
      const target = targetOf(e);
      if (target && live.has(target)) continue;
      if (carriesField(e)) kids(e, 'hyperlink').forEach((h) => e.removeChild(h));
      else e.parentNode!.removeChild(e);
    }
    const kept = entries.filter((e) => e.parentNode && kids(e, 'hyperlink').length > 0);

    // Headings with no entry yet.
    const headings = paras.filter((p) => {
      const m = /^heading([1-9])$/i.exec(style(p));
      return !!m && !inRange.has(p) && p.parentNode && Number(m[1]) >= levels[0] && Number(m[1]) <= levels[1] && this.getElementText(p).trim() !== '';
    });
    let nextId = Math.max(0, ...marks.map((b) => Number(b.getAttributeNS(W, 'id') || b.getAttribute('w:id')) || 0)) + 1;
    let previous: Element | null = null;
    for (const h of headings) {
      const level = Number(/^heading([1-9])$/i.exec(style(h))![1]);
      // A heading often carries several _Toc bookmarks (Word adds one per TOC rebuild); it is covered when ANY of them is an entry's target.
      const names = kids(h, 'bookmarkStart').map((b) => b.getAttributeNS(W, 'name') || b.getAttribute('w:name') || '').filter((n) => /^_Toc/.test(n));
      // (or an entry already carries this heading's title, e.g. the template's TOC points at an older bookmark)
      const title = this.getElementText(h).trim().toLowerCase();
      // A title of digits and dots only (an IP address) has no words left to compare: only its bookmark can match.
      const words = title.replace(/^[\d.\s]+/, '');
      const existing = kept.find((e) => names.includes(targetOf(e)) || (words !== '' && this.getElementText(e).trim().toLowerCase().replace(/\s*\d*$/, '').replace(/^[\d.\s]+/, '') === words));
      if (existing) { previous = existing; continue; }
      let name = names[0];
      if (!name) {
        name = `_Toc9${String(nextId).padStart(8, '0')}`;
        const start = doc.createElementNS(W, 'w:bookmarkStart');
        start.setAttributeNS(W, 'w:id', String(nextId));
        start.setAttributeNS(W, 'w:name', name);
        const end = doc.createElementNS(W, 'w:bookmarkEnd');
        end.setAttributeNS(W, 'w:id', String(nextId++));
        const pPr = kids(h, 'pPr')[0];
        h.insertBefore(start, pPr ? pPr.nextSibling : h.firstChild);
        h.appendChild(end);
      }
      const model = kept.find((e) => entryLevel(e) === level) ?? kept.find((e) => entryLevel(e) > 0);
      if (!model) continue;
      const clone = model.cloneNode(true) as Element;
      // The first entry also carries the TOC field's own begin/instruction/separate runs: the copy must not.
      kids(clone, 'r').filter((r) => r.getElementsByTagNameNS(W, 'fldChar').length || r.getElementsByTagNameNS(W, 'instrText').length).forEach((r) => clone.removeChild(r));
      const link = kids(clone, 'hyperlink')[0];
      link.setAttributeNS(W, 'w:anchor', name);
      for (const i of Array.from(clone.getElementsByTagNameNS(W, 'instrText')) as Element[]) i.textContent = ` PAGEREF ${name} \\h `;
      // Title = the text before the tab; page number = the text after the field separator (empty until Word recalculates).
      let beforeTab = true;
      let afterSeparator = false;
      let titled = false;
      for (const r of kids(link, 'r')) {
        if (r.getElementsByTagNameNS(W, 'tab').length) beforeTab = false;
        const f = r.getElementsByTagNameNS(W, 'fldChar').item(0)?.getAttributeNS(W, 'fldCharType');
        if (f === 'separate') afterSeparator = true;
        for (const t of Array.from(r.getElementsByTagNameNS(W, 't')) as Element[]) {
          if (beforeTab) { t.textContent = titled ? '' : this.getElementText(h).trim(); titled = true; }
          else if (afterSeparator) t.textContent = '';
        }
      }
      (previous ?? kept[0]).parentNode!.insertBefore(clone, previous ? previous.nextSibling : kept[0]);
      previous = clone;
      kept.push(clone);
    }

    // Word recalculates the TOC and every PAGEREF page number from these.
    for (const i of Array.from(doc.getElementsByTagNameNS(W, 'instrText')) as Element[]) {
      if (!/^\s*(TOC|PAGEREF)\b/.test(i.textContent || '')) continue;
      // the run holding this instruction follows the run that holds the field's begin
      let n: Node | null = i.parentNode?.previousSibling ?? null;
      while (n && !(n as Element).getElementsByTagNameNS?.(W, 'fldChar').length) n = n.previousSibling;
      (n as Element | null)?.getElementsByTagNameNS(W, 'fldChar').item(0)?.setAttributeNS(W, 'w:dirty', 'true');
    }
  }

  /** {Project Status} / {Compliance Status} and conditional blocks in page headers and footers, which document.xml does not hold. */
  private async fillHeaderFooterStatus(zip: any, status?: string | null, activityType?: string | null, projectSubType?: string | null, conds?: { scopeExposure?: string | null; testingApproach?: string | null; aiFeatures?: boolean | null }): Promise<void> {
    const names = Object.keys(zip.files).filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n));
    for (const name of names) {
      const xml: string = await zip.file(name).async('text');
      const text = replaceTags(xml, /<[^>]+>/g, '');
      if (!/status/i.test(text) && !/\{\s*[#/]/.test(text)) continue;
      const part = new DOMParser().parseFromString(xml, 'text/xml');
      this.mergeAllHighlightedRuns(part);
      this.applyActivityBlocks(part, activityType, projectSubType, conds);
      this.applyComplianceStatus(part, status);
      zip.file(name, new XMLSerializer().serializeToString(part));
    }
  }

  /**
   * "Scope" and "Detail(s) Findings" headings begin on a fresh page. Done with the paragraph's own
   * pageBreakBefore, so no extra paragraph or blank page is added, and skipped where the template already
   * provides the transition (heading already has it, or a page/section break sits right before it).
   */
  private startSectionsOnNewPage(doc: Document): void {
    const W = this.W_NS;
    const child = (el: Element, name: string) => Array.from(el.childNodes as any as Node[]).find((c) => c.nodeType === 1 && (c as Element).localName === name) as Element | undefined;
    const breaks = (p: Element) =>
      Array.from(p.getElementsByTagNameNS(W, 'br') as any as Element[]).some((br) => br.getAttributeNS(W, 'type') === 'page' || br.getAttribute('w:type') === 'page') ||
      !!child(p, 'pPr') && !!child(child(p, 'pPr')!, 'pageBreakBefore') ||
      (() => { const t = child(p, 'pPr') && child(child(p, 'pPr')!, 'sectPr'); const ty = t && child(t, 'type'); return !!t && ty?.getAttributeNS(W, 'val') !== 'continuous' && ty?.getAttribute('w:val') !== 'continuous'; })();
    const empty = (p: Element) => !this.getElementText(p).trim() && !breaks(p) && !p.getElementsByTagNameNS(W, 'drawing').length && !p.getElementsByTagNameNS(W, 'pict').length;

    for (const p of Array.from(doc.getElementsByTagNameNS(W, 'p')) as Element[]) {
      const style = child(p, 'pPr') && child(child(p, 'pPr')!, 'pStyle')?.getAttributeNS(W, 'val');
      if (!style || !/^heading/i.test(style) || !/^(scope|details?\s+findings)$/i.test(this.getElementText(p).trim()) || (p.parentNode as Element | null)?.localName !== 'body') continue;
      if (breaks(p)) continue;
      let prev = p.previousSibling;
      while (prev && (prev.nodeType !== 1 || ((prev as Element).localName === 'p' && empty(prev as Element)))) prev = prev.previousSibling;
      if (!prev || ((prev as Element).localName === 'p' && breaks(prev as Element))) continue; // top of document, or a break is already there
      let pPr = child(p, 'pPr');
      if (!pPr) { pPr = doc.createElementNS(W, 'w:pPr'); p.insertBefore(pPr, p.firstChild); }
      const flag = doc.createElementNS(W, 'w:pageBreakBefore');
      const after = Array.from(pPr.childNodes as any as Node[]).filter((c) => c.nodeType === 1 && ['pStyle', 'keepNext', 'keepLines'].includes((c as Element).localName)).pop();
      pPr.insertBefore(flag, after ? after.nextSibling : pPr.firstChild);
    }
  }

  /**
   * A Heading 2 numbered from a different list (numId) than the Heading 1 above it shows as "<list start>.1"
   * ("2.1" for the Network template's "Details of VA/PT Findings") instead of continuing the section number.
   * It joins the parent heading's list; level, style and every other paragraph are untouched.
   */
  private alignSubheadingNumbering(doc: Document): void {
    const W = this.W_NS;
    let parentNumId: string | null = null;
    for (const p of Array.from(doc.getElementsByTagNameNS(W, 'p')) as Element[]) {
      const style = (p.getElementsByTagNameNS(W, 'pStyle')[0] as Element | undefined)?.getAttributeNS(W, 'val');
      const numPr = p.getElementsByTagNameNS(W, 'numPr')[0] as Element | undefined;
      const numId = numPr?.getElementsByTagNameNS(W, 'numId')[0] as Element | undefined;
      if (!numId || !style) continue;
      if (style === 'Heading1') parentNumId = numId.getAttributeNS(W, 'val');
      else if (style === 'Heading2' && parentNumId && numId.getAttributeNS(W, 'val') !== parentNumId) numId.setAttributeNS(W, 'w:val', parentNumId);
    }
  }

  /**
   * Conditional blocks. A paragraph that is only `{#VA}` / `{#PT}` opens a block, one that is only
   * `{/VA}` / `{/PT}` closes it; everything between (paragraphs, tables, ...) is kept or removed as
   * a unit. VA keeps VA blocks, PT keeps PT blocks, VAPT keeps both; an unset/unknown activity type
   * keeps both, so existing templates and projects are unchanged.
   *
   * Layout is preserved: kept content is never touched. A marker paragraph is deleted, unless it also
   * carries a page break, section break or bookmark, in which case only its marker text goes and the
   * (now empty) paragraph stays so that break survives. Excluded blocks vanish with their own breaks;
   * a section break that ended a section which still has retained content moves onto the paragraph
   * before the block. Blank paragraphs / page breaks that end up adjacent only because a block was
   * removed are collapsed to one, so no gap or blank page appears.
   *
   * `{#internal}` / `{#external}` (Scope Exposure) and `{#blackbox}` / `{#greybox}` (Testing Approach) use it too, as does
   * `{#AI}`, kept when the project is ticked as having AI features (never for Network or SCR).
   * `{#network}`, `{#web}`, `{#mobile}`, `{#tc}` and `{#SCR}` blocks use this same engine; only the keep rule differs.
   * They are kept by the project's Testing Type (platform, i.e. subType): NETWORK, WEB or API, MOBILE, THICK_CLIENT, SCR,
   * and dropped for everything else (never kept "by default"). Like {#VA} / {#PT}, all are optional: a template without them generates normally, and a block
   * whose closing marker is missing is logged and left as it is, never an error.
   */
  private applyActivityBlocks(doc: Document, activityType?: string | null, projectSubType?: string | null, conds?: { scopeExposure?: string | null; testingApproach?: string | null; aiFeatures?: boolean | null }): void {
    const activity = (activityType || '').trim().toUpperCase();
    const subType = (projectSubType || '').trim().toUpperCase();
    // {#internal}/{#external} follow the project's Scope Exposure, {#blackbox}/{#greybox} its Testing Approach. An
    // empty or other value (e.g. White Box) keeps neither block: nothing is assumed.
    const exposure = (conds?.scopeExposure || '').toUpperCase();
    const approach = (conds?.testingApproach || '').toUpperCase().replace(/[\s_-]/g, '');
    const keep = (kind: string) =>
      kind === 'INTERNAL' || kind === 'EXTERNAL' ? exposure.includes(kind)
      : kind === 'BLACKBOX' || kind === 'GREYBOX' ? approach.includes(kind)
      : kind === 'AI' ? conds?.aiFeatures === true && asksAboutAiFeatures(subType)
      : kind === 'NETWORK' ? subType === 'NETWORK'
      : kind === 'WEB' ? subType === 'WEB' || subType === 'API'
      : kind === 'MOBILE' ? subType === 'MOBILE'
      : kind === 'TC' ? subType === 'THICK_CLIENT'
      : kind === 'SCR' ? subType === 'SCR'
      : !['VA', 'PT', 'VAPT'].includes(activity) || activity.includes(kind);
    const W = this.W_NS;
    const MARKER_RE = /^\{\s*([#/])\s*(VA|PT|NETWORK|WEB|MOBILE|TC|SCR|INTERNAL|EXTERNAL|BLACKBOX|GREYBOX|AI)\s*\}$/i;

    const isPara = (n: Node | null): n is Element => !!n && n.nodeType === 1 && (n as Element).localName === 'p';
    const has = (el: Element, name: string) => el.getElementsByTagNameNS(W, name).length > 0;
    const marker = (n: Node | null) => (isPara(n) ? MARKER_RE.exec(this.getElementText(n).trim()) : null);
    const pageBreaks = (el: Element) =>
      Array.from(el.getElementsByTagNameNS(W, 'br') as any as Element[]).filter((br) => br.getAttributeNS(W, 'type') === 'page' || br.getAttribute('w:type') === 'page');
    const paraProp = (el: Element, name: string) => {
      const pPr = Array.from(el.childNodes as any as Node[]).find((c) => c.nodeType === 1 && (c as Element).localName === 'pPr') as Element | undefined;
      return pPr ? (Array.from(pPr.childNodes as any as Node[]).find((c) => c.nodeType === 1 && (c as Element).localName === name) as Element | undefined) : undefined;
    };
    // Things that make a paragraph more than empty space.
    const CONTENT = ['drawing', 'pict', 'object', 'fldChar', 'fldSimple', 'instrText', 'sym', 'sectPr', 'pageBreakBefore'];
    // A tab character is content; a tab stop in <w:tabs> is only paragraph formatting.
    const hasTab = (el: Element) => (Array.from(el.getElementsByTagNameNS(W, 'tab') as any as Element[])).some((t) => t.parentNode!.nodeName.replace(/^w:/, '') !== 'tabs');
    const isBlank = (n: Node | null) => isPara(n) && !this.getElementText(n).trim() && pageBreaks(n).length === 0 && !has(n, 'br') && !hasTab(n) && !CONTENT.some((c) => has(n, c));
    const isPageBreakOnly = (n: Node | null) =>
      isPara(n) && !this.getElementText(n).trim() && pageBreaks(n).length > 0 && !['drawing', 'pict', 'object', 'sectPr'].some((c) => has(n, c));
    const prevEl = (n: Node | null) => { let x = n ? n.previousSibling : null; while (x && x.nodeType !== 1) x = x.previousSibling; return x; };
    const nextEl = (n: Node | null) => { let x = n ? n.nextSibling : null; while (x && x.nodeType !== 1) x = x.nextSibling; return x; };

    // A chart/picture can share a paragraph with a marker (the PT risk matrix does); a kept block must not lose it.
    const DRAWINGS = ['drawing', 'pict', 'object'];
    /** Drop a marker paragraph, but keep an empty paragraph if it also holds a break/section/bookmark/drawing. */
    const dropMarker = (para: Element) => {
      const carries = pageBreaks(para).length > 0 || has(para, 'sectPr') || has(para, 'pageBreakBefore') || has(para, 'bookmarkStart') || has(para, 'bookmarkEnd') || DRAWINGS.some((c) => has(para, c));
      if (!carries) return para.parentNode!.removeChild(para);
      for (const run of Array.from(para.childNodes as any as Node[]).filter((c) => c.nodeType === 1 && (c as Element).localName === 'r') as Element[]) {
        if (pageBreaks(run).length > 0 || DRAWINGS.some((c) => has(run, c))) {
          Array.from(run.getElementsByTagNameNS(W, 't') as any as Element[]).forEach((t) => t.parentNode!.removeChild(t));
        } else {
          para.removeChild(run);
        }
      }
    };

    /** Section break found inside an excluded block, if the section it ends still has retained content before the block. */
    const rescueSection = (open: Element, between: Node[]) => {
      const sect = between.filter(isPara).map((pp) => paraProp(pp, 'sectPr')).filter(Boolean).pop() as Element | undefined;
      if (!sect) return;
      let retained = false;
      for (let x = prevEl(open); x; x = prevEl(x)) {
        if (isPara(x) && paraProp(x, 'sectPr')) break;
        if (!isBlank(x)) { retained = true; break; }
      }
      if (!retained) return;
      const prev = prevEl(open);
      const clone = sect.cloneNode(true) as Element;
      if (isPara(prev) && !paraProp(prev, 'sectPr')) {
        let pPr = Array.from(prev.childNodes as any as Node[]).find((c) => c.nodeType === 1 && (c as Element).localName === 'pPr') as Element | undefined;
        if (!pPr) { pPr = doc.createElementNS(W, 'w:pPr'); prev.insertBefore(pPr, prev.firstChild); }
        pPr.appendChild(clone);
      } else {
        const carrier = doc.createElementNS(W, 'w:p');
        const pPr = doc.createElementNS(W, 'w:pPr');
        pPr.appendChild(clone);
        carrier.appendChild(pPr);
        open.parentNode!.insertBefore(carrier, open);
      }
    };

    // Inline blocks: `{#network}text{/network}` inside one paragraph (markers may be split across runs). Characters are
    // deleted in place across the w:t nodes, so runs and formatting stay; the block loop below only sees whole-paragraph markers.
    const INLINE_RE = /(\{\s*#\s*(VA|PT|NETWORK|WEB|MOBILE|TC|SCR|INTERNAL|EXTERNAL|BLACKBOX|GREYBOX|AI)\s*\})([\s\S]*?)(\{\s*\/\s*\2\s*\})/gi;
    for (const para of Array.from(doc.getElementsByTagNameNS(W, 'p')) as Element[]) {
      const ts = Array.from(para.getElementsByTagNameNS(W, 't')) as Element[];
      const full = ts.map((t) => t.textContent || '').join('');
      const cuts: [number, number][] = [];
      for (const m of full.matchAll(INLINE_RE)) {
        const end = m.index! + m[0].length;
        if (keep(m[2].toUpperCase())) cuts.push([m.index!, m.index! + m[1].length], [end - m[4].length, end]);
        else cuts.push([m.index!, end]);
      }
      if (!cuts.length) continue;
      let off = 0;
      for (const t of ts) {
        const s = t.textContent || '';
        t.textContent = s.split('').filter((_, i) => !cuts.some(([a, b]) => off + i >= a && off + i < b)).join('');
        off += s.length;
      }
      if (isBlank(para) && para.parentNode && (para.parentNode as Element).localName !== 'tc') para.parentNode.removeChild(para); // a cell keeps its last paragraph
    }

    const edges: (Node | null)[] = []; // what sat just outside each block, to trim the template's padding there afterwards
    for (const open of Array.from(doc.getElementsByTagNameNS(W, 'p')) as Element[]) {
      const m = open.parentNode && marker(open);
      if (!m || m[1] !== '#') continue;
      const kind = m[2].toUpperCase();
      const between: Node[] = [];
      let close: Node | null = null;
      for (let n = open.nextSibling; n; n = n.nextSibling) {
        const c = marker(n);
        if (c && c[1] === '/' && c[2].toUpperCase() === kind) { close = n; break; }
        between.push(n);
      }
      if (!close) {
        this.logger.warn(`Template block {#${kind}} has no matching {/${kind}} in the same section; leaving it as is`);
        continue;
      }
      const parent = open.parentNode!;
      edges.push(prevEl(open), nextEl(close));
      if (keep(kind)) {
        dropMarker(open);
        dropMarker(close as Element);
        continue;
      }
      rescueSection(open, between);
      const before = prevEl(open);
      const after = nextEl(close);
      between.forEach((n) => parent.removeChild(n));
      parent.removeChild(open);
      parent.removeChild(close);
      // Only what the removal made adjacent is collapsed; spacing that was already like that in the template stays.
      if ((isBlank(before) && isBlank(after)) || (isPageBreakOnly(before) && isPageBreakOnly(after))) parent.removeChild(after!);
    }

    // The template pads the gap between blocks with a long run of empty paragraphs; whichever blocks survive, a run
    // touching a block boundary keeps at most two (ponytail: fixed cap, the template's own spacing for a short gap).
    for (const edge of edges) {
      if (!edge || !edge.parentNode || !isBlank(edge)) continue;
      const run: Node[] = [edge];
      for (let n = prevEl(edge); isBlank(n); n = prevEl(n)) run.unshift(n!);
      for (let n = nextEl(edge); isBlank(n); n = nextEl(n)) run.push(n!);
      run.slice(2).forEach((n) => n.parentNode!.removeChild(n));
    }
    this.applyLooseBlocks(doc, keep);
  }

  /**
   * Conditional markers the paragraph-level pass above could not take: a marker sharing its paragraph with other
   * text, or an opener and closer in different containers (two cells of a row, body and table, marker table rows).
   * Every marker is found in the paragraph text (so runs split by formatting are fine), paired per kind in document
   * order, and the block is cut by characters and paragraphs: a kept block loses only its markers, an excluded one
   * everything from its opener to its closer. Rows, cells and tables emptied by that are removed or kept valid.
   * Unpaired markers make the template invalid (BadRequestException) instead of silently leaving literal markers.
   */
  private applyLooseBlocks(doc: Document, keep: (kind: string) => boolean): void {
    const W = this.W_NS;
    const RE = /\{\s*([#/\\])\s*(VA|PT|NETWORK|WEB|MOBILE|TC|SCR|INTERNAL|EXTERNAL|BLACKBOX|GREYBOX|AI)\s*\}/gi;
    type Tok = { para: Element; start: number; end: number; kind: string; near: string };
    const paras = Array.from(doc.getElementsByTagNameNS(W, 'p')) as Element[];
    const stacks = new Map<string, Tok[]>();
    const pairs: [Tok, Tok][] = [];
    const bad: string[] = [];
    for (const para of paras) {
      const text = this.getElementText(para);
      for (const m of text.matchAll(RE)) {
        const kind = m[2].toUpperCase();
        const near = `"${text.slice(Math.max(0, m.index! - 20), m.index! + m[0].length + 30).trim()}"`;
        if (m[1] === '\\') {
          bad.push(`${m[0]} near ${near} is not a valid marker (a closing marker is {/${kind}})`);
          continue;
        }
        const tok = { para, start: m.index!, end: m.index! + m[0].length, kind, near };
        const stack = stacks.get(kind) ?? [];
        stacks.set(kind, stack);
        if (m[1] === '#') stack.push(tok);
        else {
          const open = stack.pop();
          if (open) pairs.push([open, tok]);
          else bad.push(`{/${kind}} near ${near} has no opening {#${kind}}`);
        }
      }
    }
    for (const [kind, stack] of stacks) {
      for (const t of stack) bad.push(`{#${kind}} near ${t.near} has no closing {/${kind}}`);
      // The usual cause: the closer was typed as a second opener, {#x}...{#x} instead of {#x}...{/x}.
      if (stack.length > 1) bad.push(`{#${kind}} was opened ${stack.length} times and never closed; if one is meant to end a block, it must be written {/${kind}}`);
    }
    if (bad.length) throw new BadRequestException(`Malformed conditional block(s) in the template: ${bad.join('; ')}.`);
    if (!pairs.length) return;

    const cuts = new Map<Element, [number, number][]>();
    const cut = (para: Element, a: number, b: number) => cuts.set(para, [...(cuts.get(para) ?? []), [a, b]]);
    const removed = new Set<Element>();
    const index = new Map(paras.map((x, i) => [x, i]));
    for (const [o, c] of pairs) {
      if (keep(o.kind)) {
        cut(o.para, o.start, o.end);
        cut(c.para, c.start, c.end);
      } else if (o.para === c.para) {
        cut(o.para, o.start, c.end);
      } else {
        cut(o.para, o.start, Infinity);
        cut(c.para, 0, c.end);
        for (let i = index.get(o.para)! + 1; i < index.get(c.para)!; i++) removed.add(paras[i]);
      }
    }

    const up = (el: Element, name: string) => { let n = el.parentNode as Element | null; while (n && n.localName !== name) n = n.parentNode as Element | null; return n; };
    const touched = new Set<Element>([...cuts.keys(), ...removed]);
    const rows = new Set<Element>();
    const cells = new Set<Element>();
    const tables = new Set<Element>();
    for (const t of touched) {
      const tc = up(t, 'tc'), tr = up(t, 'tr'), tbl = up(t, 'tbl');
      if (tc) cells.add(tc);
      if (tr) rows.add(tr);
      if (tbl) tables.add(tbl);
    }

    for (const [para, ranges] of cuts) {
      let off = 0;
      for (const t of Array.from(para.getElementsByTagNameNS(W, 't')) as Element[]) {
        const s = t.textContent ?? '';
        t.textContent = [...s].filter((_, i) => !ranges.some(([a, b]) => off + i >= a && off + i < b)).join('');
        off += s.length;
      }
    }
    const CONTENT = ['drawing', 'pict', 'object', 'fldChar', 'fldSimple', 'instrText', 'sym', 'sectPr', 'pageBreakBefore', 'br', 'tab', 'bookmarkStart'];
    const blank = (para: Element) => !this.getElementText(para).trim() && !CONTENT.some((n) => para.getElementsByTagNameNS(W, n).length > 0);
    for (const para of touched) {
      const carries = !blank(para) || CONTENT.some((n) => para.getElementsByTagNameNS(W, n).length > 0);
      if (removed.has(para)) Array.from(para.getElementsByTagNameNS(W, 't')).forEach((t) => { t.textContent = ''; }); // a section-break paragraph stays, emptied
      if (para.parentNode && (removed.has(para) ? !para.getElementsByTagNameNS(W, 'sectPr').length : !carries)) para.parentNode.removeChild(para);
    }
    // Rows left with nothing in them go; a cell must keep one paragraph; a table without rows goes.
    const kids = (el: Element, name: string) => (Array.from(el.childNodes) as Node[]).filter((n) => n.nodeType === 1 && (n as Element).localName === name) as Element[];
    const cellBlank = (tc: Element) => !kids(tc, 'tbl').length && kids(tc, 'p').every(blank);
    for (const tr of rows) if (tr.parentNode && kids(tr, 'tc').every(cellBlank)) tr.parentNode.removeChild(tr);
    for (const tc of cells) if (tc.parentNode && !kids(tc, 'p').length && !kids(tc, 'tbl').length) tc.appendChild(doc.createElementNS(W, 'w:p'));
    for (const tbl of tables) if (tbl.parentNode && !kids(tbl, 'tr').length) tbl.parentNode.removeChild(tbl);
  }

  /**
   * {Project Status} / {Compliance Status}: the project's saved status as text, with a background colour.
   * Compliant -> "Compliant" on #92D050; Non-Compliant -> "Non-Compliant" on #FF0000; In Progress is reported
   * exactly like Non-Compliant. Any other or unset status -> empty, and the template's own background is left
   * exactly as it is. The status is the project's saved one, never changed here. The colour goes on
   * the table cell holding the placeholder, or on the paragraph when it is not in a table.
   */
  private applyComplianceStatus(doc: Document, status?: string | null): void {
    const key = (status || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
    const look = key === 'compliant' ? { value: 'Compliant', fill: '92D050' } : key === 'non-compliant' || key === 'in-progress' ? { value: 'Non-Compliant', fill: 'FF0000' } : null;
    const NAME_RE = /^(project|compliance)[\s_-]*status$/i;
    const resolver = (n: string) => (/^(project|compliance)_status$/.test(n) ? look?.value ?? '' : undefined);

    for (const para of Array.from(doc.getElementsByTagNameNS(this.W_NS, 'p')) as Element[]) {
      const text = this.getParagraphRunSpans(para).map((s) => s.text).join('');
      const hasStatus = [...text.matchAll(new RegExp(this.PLACEHOLDER_RE))].some((m) => NAME_RE.test(m[1].trim()));
      if (!hasStatus) continue;
      let cell: Node | null = para.parentNode;
      while (cell && (cell as Element).localName !== 'tc') cell = cell.parentNode;
      // The colour is only for a placeholder that stands alone ("{Compliance Status}"). With other text beside
      // it ("{Compliance Status} Report Delivered") only the text is filled and the background is left alone.
      const scope = (cell as Element | null) ?? para;
      const standsAlone = !this.getElementText(scope)
        .replace(new RegExp(this.PLACEHOLDER_RE), (m, name: string) => (NAME_RE.test(name.trim()) ? '' : m))
        .trim();
      this.replacePlaceholdersInParagraph(para, resolver);
      if (!look || !standsAlone) continue;
      if (cell) this.setCellShading(cell as Element, look.fill);
      else this.setParagraphShading(para, look.fill);
    }
  }

  /** Paragraph background, placed where the schema wants <w:shd> inside <w:pPr>. */
  private setParagraphShading(para: Element, hexColor: string): void {
    const doc = para.ownerDocument;
    let pPr = this.getFirstChildByTagName(para, 'pPr');
    if (!pPr) {
      pPr = doc.createElementNS(this.W_NS, 'w:pPr');
      para.insertBefore(pPr, para.firstChild);
    }
    for (const old of Array.from(pPr.getElementsByTagNameNS(this.W_NS, 'shd')) as Element[]) {
      if (old.parentNode === pPr) pPr.removeChild(old);
    }
    const shd = doc.createElementNS(this.W_NS, 'w:shd');
    shd.setAttributeNS(this.W_NS, 'w:val', 'clear');
    shd.setAttributeNS(this.W_NS, 'w:color', 'auto');
    shd.setAttributeNS(this.W_NS, 'w:fill', hexColor);
    const after = ['tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'];
    const next = Array.from(pPr.childNodes as any as Node[]).find((c) => c.nodeType === 1 && after.includes((c as Element).localName));
    pPr.insertBefore(shd, next ?? null);
  }

  /**
   * Table of Contents (and every other field) is recalculated by Word, not by
   * us — page numbers need a layout engine. Setting w:updateFields makes Word
   * refresh them when the report is opened (it asks the user once).
   * ponytail: Word shows an "update fields?" prompt on open; a server-side
   * LibreOffice pass could pre-render the TOC if that prompt is unwanted.
   */
  private async markFieldsForUpdate(zip: any): Promise<void> {
    await this.refreshDateFieldResults(zip);
    const path = 'word/settings.xml';
    let xml: string | undefined = await zip.file(path)?.async('text');
    if (!xml || xml.includes('w:updateFields')) return;
    const tag = '<w:updateFields w:val="true"/>';
    // CT_Settings order: updateFields precedes hdrShapeDefaults/footnotePr/endnotePr/compat
    const next = xml.match(/<w:(hdrShapeDefaults|footnotePr|endnotePr|compat)[\s>\/]/);
    xml = next ? xml.slice(0, next.index) + tag + xml.slice(next.index) : xml.replace('</w:settings>', tag + '</w:settings>');
    zip.file(path, xml);
  }

  /**
   * DATE fields (e.g. the cover-page date) recalculate in Word on open, but
   * previewers/converters show the cached result — still the template's
   * date. Rewrite that cached text to today in the field's own \@ format
   * (same run, so formatting is untouched). Only simple month/day/year
   * pictures are handled; anything else is left for Word to refresh.
   */
  private async refreshDateFieldResults(zip: any): Promise<void> {
    const path = 'word/document.xml';
    const xml: string | undefined = await zip.file(path)?.async('text');
    if (!xml) return;
    const now = new Date();
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const out = xml.replace(
      /(DATE\s*\\@\s*(?:&quot;|")([^"&]+)(?:&quot;|")[\s\S]*?fldCharType="separate"\/><\/w:r>\s*<w:r[ >](?:(?!<\/w:r>)[\s\S])*?<w:t[^>]*>)[^<]*(<\/w:t>)/g,
      (all, head, fmt, tail) => {
        if (/[^MdyY ,\/.\-]/.test(fmt.replace(/MMMM|MMM/g, ''))) return all; // unsupported picture: let Word refresh it
        const text = fmt
          .replace(/MMMM/g, months[now.getMonth()])
          .replace(/MMM/g, months[now.getMonth()].slice(0, 3))
          .replace(/MM/g, String(now.getMonth() + 1).padStart(2, '0'))
          .replace(/M/g, String(now.getMonth() + 1))
          .replace(/dd/g, String(now.getDate()).padStart(2, '0'))
          .replace(/d/g, String(now.getDate()))
          .replace(/yyyy/gi, String(now.getFullYear()))
          .replace(/yy/gi, String(now.getFullYear()).slice(2));
        return head + text + tail;
      },
    );
    if (out !== xml) zip.file(path, out);
  }

  /**
   * A table's first-column {S No} placeholder that step 3 left unresolved
   * (it's a row index, not a project value) becomes 1, 2, 3... by row.
   * Findings/summary/contact tables are skipped — they number via their
   * own per-finding resolution.
   */
  private numberSerialColumns(doc: Document): void {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return;
    for (const table of Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[]) {
      if (this.isProtectedTable(table)) continue;
      const rows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'));
      let n = 0;
      for (const row of rows) {
        const cell = row.getElementsByTagNameNS(this.W_NS, 'tc').item(0);
        if (!cell || !/^\{\s*s\.?\s*no\.?\s*\}$/i.test(this.getElementText(cell).trim())) continue;
        n++;
        for (const para of Array.from(cell.getElementsByTagNameNS(this.W_NS, 'p')) as Element[]) {
          this.replacePlaceholdersInParagraph(para, () => String(n));
        }
      }
    }
  }

  /**
   * Template-driven severity chart fill: any chart whose series are named
   * after severities (Critical/High/Medium/Low/Info) gets each series' own
   * category point set to that severity's finding count — in the chart cache
   * (what Word renders) and in the embedded workbook (so "Edit Data" in Word
   * shows the same numbers). Charts without severity series are untouched.
   */
  private async updateSeverityCharts(
    zip: any,
    findings: FindingData[],
    split?: { va: FindingData[]; pt: FindingData[] },
  ): Promise<void> {
    const countsOf = (list: FindingData[]) => {
      const counts: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
      for (const f of list) {
        const k = (f.severity || '').toLowerCase().startsWith('info') ? 'info' : (f.severity || '').toLowerCase();
        if (k in counts) counts[k]++;
      }
      return counts;
    };
    const allCounts = countsOf(findings);
    const sevKey = (name: string) => (name.toLowerCase().startsWith('info') ? 'info' : name.toLowerCase());

    /** Fills one chart's XML from `counts`; null when the chart has no severity series/categories. */
    const fillChart = (xml: string, counts: Record<string, number>) => {
      const cellUpdates: Record<string, number> = {};
      let matched = false;

      const updated = xml.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (ser) => {
        const name = ser.match(/<c:tx>[\s\S]*?<c:v>([^<]*)<\/c:v>/)?.[1]?.trim() ?? '';
        const key = sevKey(name);
        if (!(key in counts)) return ser;
        const cats = [...(ser.match(/<c:cat>[\s\S]*?<\/c:cat>/)?.[0] ?? '').matchAll(/<c:pt idx="(\d+)"><c:v>([^<]*)<\/c:v>/g)];
        const catIdx = cats.find((m) => sevKey(m[2].trim()) === key)?.[1];
        if (catIdx === undefined) return ser;
        matched = true;
        const ref = ser.match(/<c:val>[\s\S]*?<c:f>([^<]*)<\/c:f>/)?.[1] ?? '';
        const col = ref.match(/\$([A-Z]+)\$(\d+)/);
        if (col) cellUpdates[`${col[1]}${parseInt(col[2], 10) + parseInt(catIdx, 10)}`] = counts[key];
        return ser.replace(/(<c:val>[\s\S]*?<c:ptCount val="\d+"\/>)[\s\S]*?(<\/c:numCache>)/, `$1<c:pt idx="${catIdx}"><c:v>${counts[key]}</c:v></c:pt>$2`);
      });
      let result = updated;
      if (!matched) {
        // Alternate layout: one series whose categories are the severities
        // (value i = count of category i), e.g. a simple "Risk Matrix" bar/pie.
        result = xml.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (ser) => {
          const cats = [...(ser.match(/<c:cat>[\s\S]*?<\/c:cat>/)?.[0] ?? '').matchAll(/<c:pt idx="(\d+)"><c:v>([^<]*)<\/c:v>/g)];
          if (cats.length === 0 || !cats.every((m) => sevKey(m[2].trim()) in counts)) return ser;
          matched = true;
          const pts = cats.map((m) => `<c:pt idx="${m[1]}"><c:v>${counts[sevKey(m[2].trim())]}</c:v></c:pt>`).join('');
          return ser.replace(/(<c:val>[\s\S]*?<c:ptCount val="\d+"\/>)[\s\S]*?(<\/c:numCache>)/, `$1${pts}$2`);
        });
      }
      return matched ? { result, cellUpdates } : null;
    };

    let chartPaths = Object.keys(zip.files).filter((n) => /^word\/charts\/chart[^/]*\.xml$/.test(n));
    if (split) {
      // Charts in the order they appear in the document (not file-name order).
      const order = await this.chartPartsInDocumentOrder(zip);
      const rank = (c: string) => (order.indexOf(c) === -1 ? order.length : order.indexOf(c));
      chartPaths = chartPaths.sort((a, b) => rank(a) - rank(b));
    }

    let severityChartIndex = 0;
    for (const chartPath of chartPaths) {
      const xml: string = await zip.file(chartPath).async('text');
      let filled = fillChart(xml, allCounts);
      if (!filled) continue;

      if (split) {
        // A chart titled "VA…"/"PT…" belongs to that group; otherwise the first severity chart in the
        // document is the VA chart and the second the PT chart. Any further chart keeps the combined counts.
        const kind = this.chartTitleKind(xml) ?? (severityChartIndex === 0 ? 'VA' : severityChartIndex === 1 ? 'PT' : null);
        severityChartIndex++;
        if (kind) filled = fillChart(xml, countsOf(kind === 'VA' ? split.va : split.pt))!;
      }
      const { result, cellUpdates } = filled;
      zip.file(chartPath, result);

      // Embedded workbook (best-effort: only cells the template already has)
      const relsPath = chartPath.replace('charts/', 'charts/_rels/') + '.rels';
      const rels: string | undefined = await zip.file(relsPath)?.async('text');
      const target = rels?.match(/Target="\.\.\/(embeddings\/[^"]+\.xlsx)"/)?.[1];
      const wbFile = target && zip.file(`word/${target}`);
      if (!wbFile) continue;
      const wb = await JSZip.loadAsync(await wbFile.async('nodebuffer'));
      const sheetPath = 'xl/worksheets/sheet1.xml';
      let sheet: string | undefined = await wb.file(sheetPath)?.async('text');
      if (!sheet) continue;
      for (const [cell, value] of Object.entries(cellUpdates)) {
        sheet = sheet.replace(new RegExp(`(<c r="${cell}"[^>]*>)<v>[^<]*</v>`), `$1<v>${value}</v>`);
      }
      wb.file(sheetPath, sheet);
      zip.file(`word/${target}`, await wb.generateAsync({ type: 'nodebuffer' }));
    }
  }

  /**
   * Text that carries LINE_SEP (VA description / plugin output only) becomes real line breaks inside the
   * same run, so the paragraph keeps the template's own spacing. All other text is left exactly as it is.
   */
  private expandLineSeparators(doc: Document): void {
    for (const t of Array.from(doc.getElementsByTagNameNS(this.W_NS, 't')) as Element[]) {
      // xmldom's textContent is stale after setRunText wrote the value; the text node's .data is current.
      const node: any = t.firstChild;
      const text: string = node?.data ?? node?.nodeValue ?? '';
      if (!text.includes(LINE_SEP)) continue;
      const parts = text.split(LINE_SEP);
      const run = t.parentNode as Element;
      t.textContent = parts[0];
      t.setAttribute('xml:space', 'preserve');
      let anchor: Node = t;
      for (const part of parts.slice(1)) {
        const br = doc.createElementNS(this.W_NS, 'w:br');
        const next = doc.createElementNS(this.W_NS, 'w:t');
        next.setAttribute('xml:space', 'preserve');
        next.textContent = part;
        run.insertBefore(br, anchor.nextSibling);
        run.insertBefore(next, br.nextSibling);
        anchor = next;
      }
    }
  }

  /** 'VA' / 'PT' when the chart's own title says so (axis titles ignored); null when absent or ambiguous. */
  private chartTitleKind(chartXml: string): 'VA' | 'PT' | null {
    const title = chartXml.split('<c:plotArea>')[0].match(/<c:title>[\s\S]*?<\/c:title>/)?.[0] ?? '';
    const text = [...title.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' ');
    const va = /\bVA\b|vulnerability assessment/i.test(text);
    const pt = /\bPT\b|penetration test/i.test(text);
    return va && !pt ? 'VA' : pt && !va ? 'PT' : null;
  }

  /** word/charts/*.xml parts in the order the document references them. */
  private async chartPartsInDocumentOrder(zip: any): Promise<string[]> {
    const docXml: string = (await zip.file('word/document.xml')?.async('text')) ?? '';
    const rels: string = (await zip.file('word/_rels/document.xml.rels')?.async('text')) ?? '';
    const targets = new Map<string, string>();
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = m[0].match(/\bId="([^"]+)"/)?.[1];
      const target = m[0].match(/\bTarget="([^"]+)"/)?.[1];
      if (id && target) targets.set(id, target);
    }
    const out: string[] = [];
    for (const m of docXml.matchAll(/<c:chart\b[^>]*\br:id="([^"]+)"/g)) {
      const target = targets.get(m[1]);
      if (target && /charts\/chart[^/]*\.xml$/.test(target)) out.push(target.startsWith('/') ? target.slice(1) : `word/${target}`);
    }
    return out;
  }

  /**
   * Row-aware fill of the contact-details table:
   * rows are "AVP Name", "Team Lead Name", "Tester Name"; each row has its
   * own highlighted Title / Contact Number / Email id cells.
   */
  private fillContactTable(doc: Document, contacts: ContactValues): void {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return;

    const tables = Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[];
    const contactTable = tables.find((t) => {
      const x = this.getElementText(t).toLowerCase();
      return x.includes('avp name') && x.includes('team lead name') && x.includes('tester name');
    });
    if (!contactTable) return;

    const rows = Array.from(contactTable.getElementsByTagNameNS(this.W_NS, 'tr'));
    for (const row of rows) {
      const cells = Array.from(row.getElementsByTagNameNS(this.W_NS, 'tc'));
      if (cells.length === 0) continue;

      const nameText = this.getElementText(cells[0]).toLowerCase();
      const person = nameText.includes('avp')
        ? contacts.avp
        : nameText.includes('team lead')
          ? contacts.tl
          : nameText.includes('tester')
            ? contacts.tester
            : undefined;
      if (!person) continue;

      cells.forEach((cell, cellIndex) => {
        const runs = Array.from(cell.getElementsByTagNameNS(this.W_NS, 'r'));
        for (const run of runs) {
          const rPr = this.getFirstChildByTagName(run, 'rPr');
          if (!rPr || !this.hasYellowHighlight(rPr)) continue;

          const normalized = this.normalizeFieldName(this.getRunText(run).trim());
          let value: string | null = null;
          if (cellIndex === 0 || normalized.includes('name')) {
            value = person.fullName;
          } else if (normalized.includes('contact') || normalized.includes('phone')) {
            value = person.phone;
          } else if (normalized.includes('email')) {
            value = person.email;
          } else if (normalized.includes('title')) {
            value = person.designation;
          }
          if (value !== null) {
            this.setRunText(run, value || 'N/A');
            this.removeYellowHighlight(rPr);
          }
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Simple field replacement
  // ---------------------------------------------------------------------------

  /**
   * Builds a normalizedName -> value lookup from the existing FieldRule[]
   * (admin-mapped rules first, then generic, then custom — order set by the
   * caller in reports.service.ts, untouched). Matching predicate is copied
   * verbatim from the old highlight-based replacer so resolution behavior
   * is unchanged; only the placeholder syntax it's applied to is new.
   */
  buildResolver(rules: FieldRule[]): (normalizedName: string) => string | undefined {
    return (normalizedName: string) => {
      const rule = rules.find((r) =>
        r.exact
          ? r.match.includes(normalizedName)
          : r.requireAll
            ? r.match.every((m) => normalizedName.includes(m))
            : r.match.some((m) => normalizedName.includes(m)),
      );
      if (rule?.values) return rule.values.shift(); // exhausted -> undefined -> left literal
      return rule ? rule.value : undefined;
    };
  }

  /**
   * True only for the specific tables the existing pipeline owns: the
   * findings/summary tables and the AVP/TL/Tester contact table — detected
   * with the exact same marker text fillFindingsTables/fillContactTable
   * already key off. A plain layout table (e.g. a cover-page info grid
   * using {Client Name}-style placeholders) is NOT protected, so its
   * placeholders are still extracted/replaced normally.
   */
  private isProtectedTable(table: Element): boolean {
    const text = this.tableText(table);
    const hasTitle = text.includes('{vulnerability name}') || text.includes('{finding title}');
    const hasCveCwe = text.includes('cve/cwe') || text.includes('{cve/cwe}') || text.includes('{cvss vector}');
    const isDetailed = hasTitle && hasCveCwe;
    const isSummary = !isDetailed && hasTitle && (text.includes('{score value}') || text.includes('{cvss score}') || DocxManipulatorService.hasRatingColumn(text));
    const isContact = text.includes('avp name') && text.includes('team lead name') && text.includes('tester name');
    return isDetailed || isSummary || isContact;
  }

  /** True if this node sits inside one of the protected tables above. */
  private findVaTables(doc: Document): Element[] {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return [];
    return (Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[]).filter((t) => this.isVaTable(t));
  }

  /** `{VA Vulnerability Name}` marks a table whose rows/slots belong to VA (scan-imported) findings. */
  private static readonly VA_TITLE_RE = /\{\s*va[\s_-]+(?:vulnerability|finding)[\s_-]+(?:name|title)\s*\}/i;
  /** Summary tables without a score column (PCI / VAPT SCR: Finding | Likelihood | Impact | Severity | Status). `text` is lower-cased. */
  private static hasRatingColumn(text: string): boolean {
    return ['{severity}', '{risk rating}', '{status}', '{likelihood}'].some((k) => text.includes(k));
  }
  private static readonly VA_PREFIX_RE = /\{\s*va[\s_-]+/gi;

  private isVaTable(table: Element): boolean {
    return DocxManipulatorService.VA_TITLE_RE.test(this.getElementText(table));
  }

  /**
   * Lower-cased table text with the `VA ` prefix dropped from placeholders, so every existing table
   * detection rule (title / score / CVE-CWE / description markers) treats `{VA X}` exactly like `{X}`.
   * Identical to the plain lower-cased text for any template that has no VA placeholders.
   */
  private tableText(table: Element): string {
    return this.getElementText(table).toLowerCase().replace(DocxManipulatorService.VA_PREFIX_RE, '{');
  }

  private isInsideTable(node: Node): boolean {
    let cur: Node | null = node.parentNode;
    while (cur) {
      const localName = (cur as any).localName || (cur as Element).tagName;
      if (localName === 'tbl' || localName === 'w:tbl') return this.isProtectedTable(cur as Element);
      cur = cur.parentNode;
    }
    return false;
  }

  /** Direct <w:r> children of a paragraph with each run's text and its [start,end) offset in the paragraph's concatenated text. */
  private getParagraphRunSpans(para: Element): { run: Element; text: string; start: number; end: number }[] {
    const runs: Element[] = [];
    // Runs may sit directly in the paragraph or inside a hyperlink / tracked insertion / smart tag / content control.
    const WRAPPERS = ['hyperlink', 'ins', 'smartTag', 'sdt', 'sdtContent', 'customXml'];
    const collect = (parent: Element) => {
      for (let i = 0; i < parent.childNodes.length; i++) {
        const child = parent.childNodes.item(i) as Element;
        const localName = (child as any).localName || child.tagName;
        if (localName === 'r' || localName === 'w:r') runs.push(child);
        else if (WRAPPERS.includes(localName)) collect(child);
      }
    };
    collect(para);
    let offset = 0;
    return runs.map((run) => {
      const text = this.getRunText(run);
      const span = { run, text, start: offset, end: offset + text.length };
      offset += text.length;
      return span;
    });
  }

  /**
   * Replaces every resolvable {Parameter} placeholder in non-table
   * paragraphs. Unresolved placeholders (no rule matches) are left as
   * literal text, untouched — never silently blanked or guessed.
   */
  /**
   * {Report Name}: the final generated filename, resolved everywhere it
   * appears — including inside tables — unlike the generic project-info
   * pass below, which intentionally skips table paragraphs (those are
   * handled by their own dedicated table fillers).
   */
  private fillReportNamePlaceholder(doc: Document, reportName: string): void {
    const paragraphs = Array.from(doc.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
    const resolver = (n: string) => (n === 'report_name' ? reportName : undefined);
    for (const para of paragraphs) {
      this.replacePlaceholdersInParagraph(para, resolver);
    }
  }

  private replacePlaceholders(doc: Document, resolveValue: (normalizedName: string) => string | undefined): void {
    const paragraphs = Array.from(doc.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
    for (const para of paragraphs) {
      if (this.isInsideTable(para)) continue;
      this.replacePlaceholdersInParagraph(para, resolveValue);
    }
  }

  private replacePlaceholdersInParagraph(para: Element, resolveValue: (n: string) => string | undefined): void {
    // Re-reads the paragraph's runs fresh each iteration (rather than
    // caching stale offsets) so multiple placeholders sharing a single run
    // (e.g. "{Start Date} to {End Date}" typed as one run) resolve
    // correctly instead of one replacement overwriting another.
    // The search resumes after what was just inserted: text from a finding or a scan is data, not template syntax.
    let from = 0;
    for (let guard = 0; guard < 100; guard++) {
      const spans = this.getParagraphRunSpans(para);
      const fullText = spans.map((s) => s.text).join('');
      const re = new RegExp(this.PLACEHOLDER_RE);
      re.lastIndex = from;
      let m: RegExpExecArray | null;
      let target: { start: number; end: number; value: string } | null = null;
      while ((m = re.exec(fullText))) {
        const raw = m[1].trim();
        const normalizedName = this.normalizeFieldName(raw);
        if (!raw || !normalizedName) continue; // "{}" / punctuation-only — not a real placeholder
        const value = resolveValue(normalizedName);
        if (value !== undefined) {
          target = { start: m.index, end: m.index + m[0].length, value };
          break;
        }
      }
      if (!target) break; // nothing left to resolve — remaining placeholders stay literal
      from = target.start + target.value.length;

      const overlapping = spans.filter((s) => s.start < target!.end && s.end > target!.start);
      if (overlapping.length === 0) break;
      const first = overlapping[0];
      const last = overlapping[overlapping.length - 1];
      const before = first.text.slice(0, Math.max(0, target.start - first.start));
      const after = last.text.slice(Math.max(0, target.end - last.start));
      this.setRunText(first.run, before + target.value + after);
      for (let j = 1; j < overlapping.length; j++) {
        if (overlapping[j].run !== first.run) {
          overlapping[j].run.parentNode?.removeChild(overlapping[j].run);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Findings tables
  // ---------------------------------------------------------------------------

  private fillFindingsTables(
    doc: Document,
    findings: FindingData[],
    imageRegistry: Map<string, RegisteredImage>,
    severityColors: Record<string, string>,
    unresolved: Set<string>,
    scope?: Element[],
    asvSummary?: FindingData[],
  ): Element | undefined {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return;

    // Snapshot the table list — we mutate the tree while processing.
    // `scope` (VA/PT split only) restricts this pass to the given tables.
    const tables = scope ?? (Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[]);

    const hasTitle = (x: string) => x.includes('{vulnerability name}') || x.includes('{finding title}');
    const hasScore = (x: string) => x.includes('{score value}') || x.includes('{cvss score}');
    const hasRating = (x: string) => DocxManipulatorService.hasRatingColumn(x);
    const hasCveCwe = (x: string) => x.includes('cve/cwe') || x.includes('{cve/cwe}') || x.includes('{cvss vector}');
    // A "CVE/CWE" column header also appears in row-repeating summary tables
    // (header row + one {Parameter} row, e.g. Cert-In). Those carry no
    // description/remediation placeholders — only a real per-finding detail
    // block does — so they're classified as summary, not detailed.
    const hasDetailBody = (x: string) =>
      ['{vulnerability description}', '{description}', '{vulnerability remediation}', '{remediation}'].some((k) => x.includes(k));
    const isDetailed = (t: Element) => {
      const x = this.tableText(t);
      return hasTitle(x) && hasCveCwe(x) && hasDetailBody(x);
    };
    const isSummary = (t: Element) => {
      const x = this.tableText(t);
      return hasTitle(x) && !hasDetailBody(x) && (hasCveCwe(x) || hasScore(x) || hasRating(x));
    };

    const summaryTable = tables.find(isSummary);
    if (summaryTable) {
      // Only score-style summaries get the wider S.No column; a multi-column
      // summary (e.g. Cert-In) keeps the template's own column sizing.
      // ASV templates are laid out to one table width: nothing there is widened.
      if (!asvSummary && hasScore(this.getElementText(summaryTable).toLowerCase())) this.widenFirstColumn(summaryTable);
      // The column is found before filling, while its cell still reads {Severity}.
      const severityColumn = asvSummary ? this.columnOf(summaryTable, '{severity}') : -1;
      this.fillSummaryTable(doc, summaryTable, asvSummary ?? findings, severityColors, unresolved);
      if (severityColumn >= 0) this.useSeverityBadges(doc, summaryTable, severityColumn, imageRegistry, 'center');
    }

    // Templates ship with one detailed-findings table PER finding slot
    // (pre-numbered 1..N). Fill table i with finding i; clone for extra
    // findings; remove unused placeholder tables.
    const detailedTables = tables.filter(isDetailed);
    if (detailedTables.length === 0) return summaryTable;

    // Widen before cloning the pristine copy, so every finding's table —
    // original template slots and clones alike — gets the wider column.
    if (!asvSummary) detailedTables.forEach((t) => this.widenFirstColumn(t));
    const pristine = detailedTables[0].cloneNode(true) as Element;
    const detailSeverityColumn = asvSummary ? this.columnOf(pristine, '{severity}') : -1;

    // `anchor` tracks the node after which the next NEW table must be
    // inserted, so clones for finding 3, 4, 5... land in order instead of
    // all being inserted right after the original last placeholder table.
    let anchor: Element = detailedTables[detailedTables.length - 1];

    // The template's empty paragraph right above the first block is the bar that takes `heading`.
    let above = detailedTables[0].previousSibling;
    while (above && above.nodeType !== 1) above = above.previousSibling;
    const bar = above && (above as Element).localName === 'p' && !this.getElementText(above as Element).trim() ? (above as Element) : null;
    const pristineBar = bar?.cloneNode(true) as Element | undefined;

    findings.forEach((finding, i) => {
      let tbl = detailedTables[i];
      if (!tbl) {
        // Beyond the template's own static finding slots (finding 5, 6, 7...
        // for a template with 4 slots): each gets its own page, inserted
        // only once the previous finding's table is fully complete.
        const pageBreak = this.createPageBreakParagraph(doc);
        anchor.parentNode?.insertBefore(pageBreak, anchor.nextSibling);
        tbl = pristine.cloneNode(true) as Element;
        pageBreak.parentNode?.insertBefore(tbl, pageBreak.nextSibling);
      }
      if (bar && finding.heading && finding.heading !== findings[i - 1]?.heading) {
        const heading = i === 0 ? bar : (pristineBar!.cloneNode(true) as Element);
        this.boldRun(this.appendHeadingText(doc, heading, finding.heading));
        if (i > 0) tbl.parentNode?.insertBefore(heading, tbl);
      }
      this.fillDetailedBlock(doc, tbl, finding, imageRegistry, severityColors, unresolved);
      if (finding.heading) this.boldHeaderRowAndColumn(tbl);
      if (detailSeverityColumn >= 0) this.useSeverityBadges(doc, tbl, detailSeverityColumn, imageRegistry);
      anchor = tbl;
    });

    // Remove unused placeholder tables
    for (let i = findings.length; i < detailedTables.length; i++) {
      detailedTables[i].parentNode?.removeChild(detailedTables[i]);
    }
    return summaryTable;
  }

  private columnOf(table: Element, placeholder: string): number {
    for (const row of Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'))) {
      const i = Array.from(row.getElementsByTagNameNS(this.W_NS, 'tc'))
        .findIndex((c) => this.getElementText(c as Element).toLowerCase().includes(placeholder));
      if (i >= 0) return i;
    }
    return -1;
  }

  /** ASV: the severity word becomes its pill, on an unshaded cell. */
  private useSeverityBadges(doc: Document, table: Element, column: number, registry: Map<string, RegisteredImage>, align?: 'center'): void {
    for (const row of Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'))) {
      const cell = row.getElementsByTagNameNS(this.W_NS, 'tc').item(column) as Element | null;
      const severity = cell ? this.getElementText(cell).trim() : '';
      const image = registry.get(badgeKey(severity));
      if (!cell || !image) continue;
      const tcPr = this.getFirstChildByTagName(cell, 'tcPr');
      const shade = tcPr && this.getFirstChildByTagName(tcPr, 'shd');
      if (shade) tcPr!.removeChild(shade);

      const old = Array.from(cell.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
      const width = 685800; // 0.75 inch: fits the template's Severity column once its side margins are narrowed
      this.narrowSideMargins(doc, cell);
      this.appendCellImage(doc, cell, { ...image, widthEmu: width, heightEmu: Math.round((width * image.heightEmu) / image.widthEmu) }, false);
      const paragraph = cell.lastChild as Element;
      (paragraph.getElementsByTagNameNS(this.WP_NS, 'docPr').item(0) as Element).setAttribute('descr', severity);
      const pPr = paragraph.insertBefore(doc.createElementNS(this.W_NS, 'w:pPr'), paragraph.firstChild) as Element;
      if (align) (pPr.appendChild(doc.createElementNS(this.W_NS, 'w:jc')) as Element).setAttributeNS(this.W_NS, 'w:val', align);
      for (const p of old) cell.removeChild(p);
    }
  }

  private narrowSideMargins(doc: Document, cell: Element): void {
    let tcPr = this.getFirstChildByTagName(cell, 'tcPr');
    if (!tcPr) tcPr = cell.insertBefore(doc.createElementNS(this.W_NS, 'w:tcPr'), cell.firstChild) as Element;
    const margins = doc.createElementNS(this.W_NS, 'w:tcMar') as Element;
    for (const side of ['left', 'right']) {
      const margin = margins.appendChild(doc.createElementNS(this.W_NS, `w:${side}`)) as Element;
      margin.setAttributeNS(this.W_NS, 'w:w', '28');
      margin.setAttributeNS(this.W_NS, 'w:type', 'dxa');
    }
    // Schema order: w:tcMar comes before these.
    const next = ['textDirection', 'tcFitText', 'vAlign', 'hideMark'].map((n) => this.getFirstChildByTagName(tcPr!, n)).find(Boolean);
    tcPr.insertBefore(margins, next ?? null);
  }

  private centreVertically(table: Element): void {
    const doc = table.ownerDocument!;
    for (const cell of Array.from(table.getElementsByTagNameNS(this.W_NS, 'tc')) as Element[]) {
      let tcPr = this.getFirstChildByTagName(cell, 'tcPr');
      if (!tcPr) tcPr = cell.insertBefore(doc.createElementNS(this.W_NS, 'w:tcPr'), cell.firstChild) as Element;
      const old = this.getFirstChildByTagName(tcPr, 'vAlign');
      if (old) tcPr.removeChild(old);
      const vAlign = tcPr.appendChild(doc.createElementNS(this.W_NS, 'w:vAlign')) as Element;
      vAlign.setAttributeNS(this.W_NS, 'w:val', 'center');
    }
  }

  /** Adds text to an empty paragraph, in the paragraph mark's own font and colour. */
  private appendHeadingText(doc: Document, paragraph: Element, text: string): Element {
    const run = doc.createElementNS(this.W_NS, 'w:r');
    const pPr = this.getFirstChildByTagName(paragraph, 'pPr');
    const rPr = pPr && this.getFirstChildByTagName(pPr, 'rPr');
    if (rPr) run.appendChild(rPr.cloneNode(true));
    run.appendChild(doc.createElementNS(this.W_NS, 'w:t')).appendChild(doc.createTextNode(text));
    paragraph.appendChild(run);
    return run;
  }

  private boldRun(run: Element): void {
    const doc = run.ownerDocument!;
    let rPr = this.getFirstChildByTagName(run, 'rPr');
    if (!rPr) rPr = run.insertBefore(doc.createElementNS(this.W_NS, 'w:rPr'), run.firstChild) as Element;
    for (const tag of ['b', 'bCs']) {
      const old = this.getFirstChildByTagName(rPr, tag);
      if (old) old.removeAttributeNS(this.W_NS, 'val');
      else {
        // Schema order: rStyle, rFonts, b, bCs, ... (Word rejects some documents that break it).
        const after = Array.from(rPr.childNodes).filter((n) => ['rStyle', 'rFonts', 'b'].includes((n as Element).localName!)).pop();
        rPr.insertBefore(doc.createElementNS(this.W_NS, `w:${tag}`), after ? after.nextSibling : rPr.firstChild);
      }
    }
  }

  private boldText(element: Element): void {
    for (const run of Array.from(element.getElementsByTagNameNS(this.W_NS, 'r')) as Element[]) this.boldRun(run);
  }

  /** ASV detailed blocks: the first row and the label column. */
  private boldHeaderRowAndColumn(table: Element): void {
    Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr')).forEach((row, i) => {
      const first = row.getElementsByTagNameNS(this.W_NS, 'tc').item(0);
      if (i === 0) this.boldText(row as Element);
      else if (first) this.boldText(first as Element);
    });
  }

  /** ASV: the empty two-row table under "Host Comments" becomes a host row and a comment row per host. */
  private fillHostComments(doc: Document, hosts: AsvOptions['hostComments']): void {
    const all = Array.from(doc.getElementsByTagName('*')) as Element[];
    const title = all.findIndex((e) => e.localName === 'p' && this.getElementText(e).trim().toLowerCase() === 'host comments');
    const table = title < 0 ? undefined : all.slice(title + 1).find((e) => e.localName === 'tbl');
    if (!table || this.getElementText(table).trim()) return;
    const [hostRow, commentRow] = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr')) as Element[];
    if (!commentRow) return;

    const paragraphOf = (row: Element) => row.getElementsByTagNameNS(this.W_NS, 'p').item(0) as Element;
    for (const { host, recommendations, patches } of hosts) {
      const head = hostRow.cloneNode(true) as Element;
      this.boldRun(this.appendHeadingText(doc, paragraphOf(head), host));
      const body = commentRow.cloneNode(true) as Element;
      const blank = paragraphOf(body);
      for (const text of recommendations) {
        const bullet = blank.cloneNode(true) as Element;
        this.indentAsBullet(doc, bullet);
        const run = this.appendHeadingText(doc, bullet, '•');
        run.appendChild(doc.createElementNS(this.W_NS, 'w:tab'));
        run.appendChild(doc.createElementNS(this.W_NS, 'w:t')).appendChild(doc.createTextNode(text));
        blank.parentNode!.insertBefore(bullet, blank);
      }
      if (patches) {
        const paragraph = blank.cloneNode(true) as Element;
        this.appendHeadingText(doc, paragraph, `Applicable patches: ${patches}`);
        blank.parentNode!.insertBefore(paragraph, blank);
      }
      if (recommendations.length) blank.parentNode!.removeChild(blank);
      else this.appendHeadingText(doc, blank, 'No PCI failing vulnerability identified.');
      table.appendChild(head);
      table.appendChild(body);
    }
    table.removeChild(hostRow);
    table.removeChild(commentRow);
  }

  /** ASV: the last row of the table titled "Part 3x." (the template's "-" or "NA") is replaced by one row per note. */
  private fillNoteTable(doc: Document, title: string, rows: string[][]): void {
    if (!rows.length) return;
    const table = (Array.from(doc.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[])
      .find((t) => this.getElementText(t).trim().toLowerCase().startsWith(title));
    const last = table ? (Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr')) as Element[]).pop() : undefined;
    // A template without the table, or with something else in its last row, would silently lose the notes.
    const cells = last ? (Array.from(last.getElementsByTagNameNS(this.W_NS, 'tc')) as Element[]) : [];
    if (!last || cells.length !== rows[0].length || cells.some((c) => !['', '-', 'na', 'n/a'].includes(this.getElementText(c).trim().toLowerCase()))) {
      throw new BadRequestException(`The template needs the "${title.replace('part', 'Part').slice(0, -1)}" table with a last row of "-" to take the PDF's notes.`);
    }
    for (const row of rows) {
      const clone = last.cloneNode(true) as Element;
      Array.from(clone.getElementsByTagNameNS(this.W_NS, 'tc')).forEach((cell, i) => {
        const [first, ...rest] = Array.from((cell as Element).getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
        for (const p of rest) p.parentNode!.removeChild(p);
        for (const run of Array.from(first.getElementsByTagNameNS(this.W_NS, 'r'))) first.removeChild(run);
        this.appendHeadingText(doc, first, row[i] || '-');
      });
      table!.insertBefore(clone, last);
    }
    table!.removeChild(last);
  }

  private indentAsBullet(doc: Document, paragraph: Element): void {
    let pPr = this.getFirstChildByTagName(paragraph, 'pPr');
    if (!pPr) pPr = paragraph.insertBefore(doc.createElementNS(this.W_NS, 'w:pPr'), paragraph.firstChild) as Element;
    const ind = doc.createElementNS(this.W_NS, 'w:ind');
    ind.setAttributeNS(this.W_NS, 'w:left', '360');
    ind.setAttributeNS(this.W_NS, 'w:hanging', '360');
    // w:ind comes before w:jc and the paragraph mark's w:rPr.
    pPr.insertBefore(ind, this.getFirstChildByTagName(pPr, 'jc') ?? this.getFirstChildByTagName(pPr, 'rPr') ?? null);
  }

  /**
   * A page break needs a paragraph to carry it, but that paragraph's own
   * line still reserves vertical space — inheriting the template's default
   * paragraph spacing/font size left a visible gap around every break.
   * Zero the spacing and shrink the run so the paragraph mark is ~1pt tall.
   */
  private createPageBreakParagraph(doc: Document): Element {
    const p = doc.createElementNS(this.W_NS, 'w:p');

    const pPr = doc.createElementNS(this.W_NS, 'w:pPr');
    const spacing = doc.createElementNS(this.W_NS, 'w:spacing');
    spacing.setAttributeNS(this.W_NS, 'w:before', '0');
    spacing.setAttributeNS(this.W_NS, 'w:after', '0');
    spacing.setAttributeNS(this.W_NS, 'w:line', '240');
    spacing.setAttributeNS(this.W_NS, 'w:lineRule', 'auto');
    pPr.appendChild(spacing);
    const pRPr = doc.createElementNS(this.W_NS, 'w:rPr');
    pRPr.appendChild(doc.createElementNS(this.W_NS, 'w:sz')).setAttributeNS(this.W_NS, 'w:val', '2');
    pPr.appendChild(pRPr);
    p.appendChild(pPr);

    const run = doc.createElementNS(this.W_NS, 'w:r');
    const rPr = doc.createElementNS(this.W_NS, 'w:rPr');
    const sz = doc.createElementNS(this.W_NS, 'w:sz');
    sz.setAttributeNS(this.W_NS, 'w:val', '2');
    rPr.appendChild(sz);
    run.appendChild(rPr);
    const br = doc.createElementNS(this.W_NS, 'w:br');
    br.setAttributeNS(this.W_NS, 'w:type', 'page');
    run.appendChild(br);
    p.appendChild(run);
    return p;
  }

  /** Widens a table's first column (grid + every row's first cell) by ~3px. */
  private widenFirstColumn(table: Element): void {
    const deltaTwips = 645; // 43px (3+5+10px, plus a further 25px) at 96 DPI (1px = 15 twips)

    let widened = false;
    const rows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'));
    for (const row of rows) {
      const firstCell = row.getElementsByTagNameNS(this.W_NS, 'tc').item(0);
      if (!firstCell) continue;
      const tcPr = this.getFirstChildByTagName(firstCell, 'tcPr');
      const tcW = tcPr && this.getFirstChildByTagName(tcPr, 'tcW');
      if (!tcW) continue;
      const type = tcW.getAttributeNS(this.W_NS, 'type');
      if (type && type !== 'dxa') continue; // only widen fixed-width columns
      const w = parseInt(tcW.getAttributeNS(this.W_NS, 'w') || '0', 10);
      tcW.setAttributeNS(this.W_NS, 'w:w', String(w + deltaTwips));
      widened = true;
    }

    // Keep the grid in step with the cells: a percentage-width table (PCI / VAPT SCR) has no fixed cells to widen, and
    // widening only its grid leaves grid and cells disagreeing (a malformed table in Word).
    const firstCol = widened ? this.getFirstChildByTagName(table, 'tblGrid')?.getElementsByTagNameNS(this.W_NS, 'gridCol').item(0) : null;
    if (firstCol) {
      const w = parseInt(firstCol.getAttributeNS(this.W_NS, 'w') || '0', 10);
      firstCol.setAttributeNS(this.W_NS, 'w:w', String(w + deltaTwips));
    }
  }

  /** Summary of Findings: S.No | Findings | CVSS Base Score | Severity | Status */
  private fillSummaryTable(doc: Document, table: Element, findings: FindingData[], severityColors: Record<string, string>, unresolved: Set<string>): void {
    const rows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'));
    const placeholderRows = rows.filter((r) => {
      const t = this.getElementText(r).toLowerCase().replace(DocxManipulatorService.VA_PREFIX_RE, '{');
      return t.includes('{vulnerability name}') || t.includes('{finding title}');
    });
    if (placeholderRows.length === 0) return;

    const templateRow = placeholderRows[0];
    const anchor = placeholderRows[0];

    for (const finding of findings) {
      const clone = templateRow.cloneNode(true) as Element;
      this.fillSummaryRow(clone, finding, severityColors, unresolved);
      table.insertBefore(clone, anchor);
    }

    for (const row of placeholderRows) {
      table.removeChild(row);
    }
  }

  /**
   * Fills a summary row purely by resolving whatever {Parameter}
   * placeholders its cells contain — same engine as the rest of the
   * document, just resolved against this one finding instead of the
   * project. No row-position or literal-text heuristics.
   */
  private fillSummaryRow(row: Element, finding: FindingData, severityColors: Record<string, string>, unresolved: Set<string>): void {
    const resolver = (n: string) => {
      // A summary row always wants the categorical Likelihood / Impact (never the narrative impact), for any finding.
      const risk = n === 'likelihood' || n === 'impact' ? (finding.scrRisk ?? defaultRiskPair(finding.severity)) : null;
      const v = risk ? risk[n as 'likelihood' | 'impact'] : this.resolveFindingParameter(n, finding);
      if (v === undefined) unresolved.add(n);
      return v;
    };
    const cells = Array.from(row.getElementsByTagNameNS(this.W_NS, 'tc'));
    for (const cell of cells) {
      // Only the Severity column is colour-coded: a Likelihood / Impact cell can read "High" too but must stay unshaded.
      const isRiskCell = /\{\s*(likelihood|impact)\s*\}/i.test(this.getElementText(cell));
      const paragraphs = Array.from(cell.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
      for (const para of paragraphs) {
        this.replacePlaceholdersInParagraph(para, resolver);
      }
      if (!isRiskCell && [finding.severity, finding.severityLabel].includes(this.getElementText(cell).trim())) {
        const color = severityColors[finding.severity];
        if (color) this.setCellShading(cell, color);
      }
    }
  }

  /**
   * {Network Scope}: table with {IP} | {Domain&Hostname} | {Purpose} rows.
   * Located by header/placeholder-row content rather than a fixed table
   * index, same approach as the findings summary table. A no-op when the
   * template has no such table (e.g. non-Network report).
   */
  private fillNetworkScopeTable(doc: Document, scope: NetworkScopeRow[]): void {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return;

    const tables = Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[];
    const table = tables.find((t) => {
      const x = this.getElementText(t).toLowerCase();
      return x.includes('{ip}') && x.includes('{purpose}');
    });
    if (!table) return;

    const rows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'));
    const placeholderRows = rows.filter((r) => this.getElementText(r).toLowerCase().includes('{ip}'));
    if (placeholderRows.length === 0) return;

    const templateRow = placeholderRows[0];
    const anchor = placeholderRows[0];

    for (const entry of scope) {
      const clone = templateRow.cloneNode(true) as Element;
      this.fillNetworkScopeRow(clone, entry);
      table.insertBefore(clone, anchor);
    }

    for (const row of placeholderRows) {
      table.removeChild(row);
    }
  }

  /** Each of {IP}/{Domain&Hostname}/{Purpose} falls back to "NA" independently, per row. */
  private fillNetworkScopeRow(row: Element, entry: NetworkScopeRow): void {
    const resolver = (n: string) => {
      if (n.includes('ip')) return entry.ip || 'NA';
      if (n.includes('domain')) return entry.domainHostname || 'NA';
      if (n.includes('purpose')) return entry.purpose || 'NA';
      return undefined;
    };
    const paragraphs = Array.from(row.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
    for (const para of paragraphs) {
      this.replacePlaceholdersInParagraph(para, resolver);
    }
  }

  /**
   * {Directory Name} | {File Name}: the SCR Site Map, one row per uploaded file. With no Site Map the row stays once
   * with both cells empty. A no-op when the template has no such table.
   */
  private fillSiteMapTable(doc: Document, entries: SiteMapRow[]): void {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return;
    const tables = Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[];
    const table = tables.find((t) => {
      const x = this.getElementText(t).toLowerCase();
      return x.includes('{directory name}') && x.includes('{file name}');
    });
    if (!table) return;
    const placeholderRows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr')).filter((r) => {
      const x = this.getElementText(r).toLowerCase();
      return x.includes('{directory name}') || x.includes('{file name}');
    });
    if (placeholderRows.length === 0) return;
    const anchor = placeholderRows[0];
    for (const entry of entries.length ? entries : [{ directoryName: '', fileName: '' }]) {
      const clone = anchor.cloneNode(true) as Element;
      const resolver = (n: string) => (n.includes('directory') ? entry.directoryName : n.includes('file') ? entry.fileName : undefined);
      for (const para of Array.from(clone.getElementsByTagNameNS(this.W_NS, 'p')) as Element[]) this.replacePlaceholdersInParagraph(para, resolver);
      table.insertBefore(clone, anchor);
    }
    for (const row of placeholderRows) table.removeChild(row);
  }

  /**
   * {Tool Name} / {Tool Version} / {Open Source/Licensed}: table of tools
   * used, one row per tool. Same clone-per-record approach as the Network
   * Scope table. A no-op when the template has no such table.
   */
  private fillToolsUsedTable(doc: Document, tools: ToolUsedRow[]): void {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return;

    const tables = Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[];
    const table = tables.find((t) => {
      const x = this.getElementText(t).toLowerCase();
      return x.includes('{tool name}') && x.includes('{tool version}');
    });
    if (!table) return;

    const rows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'));
    const placeholderRows = rows.filter((r) => this.getElementText(r).toLowerCase().includes('{tool name}'));
    if (placeholderRows.length === 0) return;

    const templateRow = placeholderRows[0];
    const anchor = placeholderRows[0];

    tools.forEach((entry, i) => {
      const clone = templateRow.cloneNode(true) as Element;
      this.fillToolsUsedRow(clone, entry, i + 1);
      table.insertBefore(clone, anchor);
    });

    for (const row of placeholderRows) {
      table.removeChild(row);
    }
  }

  /** Each of {S.No}/{Tool Name}/{Tool Version}/{Open Source/Licensed} falls back to "NA" independently, per row. */
  private fillToolsUsedRow(row: Element, entry: ToolUsedRow, sNo: number): void {
    const resolver = (n: string) => {
      if (n.includes('s_no') || n === 'sno') return String(sNo);
      if (n.includes('tool_name')) return entry.name || 'NA';
      if (n.includes('tool_version')) return entry.version || 'NA';
      if (n.includes('open_source') || n.includes('licensed')) return entry.licenseType || 'NA';
      return undefined;
    };
    const paragraphs = Array.from(row.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
    for (const para of paragraphs) {
      this.replacePlaceholdersInParagraph(para, resolver);
    }
  }

  /**
   * {network.nmap_ip} / {port} / {Protocol} / {Service} / {Status}: table
   * fed by an imported Nmap scan. Same clone-per-record approach as the
   * Network Scope table — one row per record, never merged across hosts.
   */
  private fillNmapPortsTable(doc: Document, records: NmapPortRecord[], withVersion = false): void {
    const body = doc.getElementsByTagNameNS(this.W_NS, 'body').item(0);
    if (!body) return;

    const tables = Array.from(body.getElementsByTagNameNS(this.W_NS, 'tbl')) as Element[];
    const table = tables.find((t) => {
      const x = this.getElementText(t).toLowerCase();
      return x.includes('nmap') && x.includes('{port}');
    });
    if (!table) return;

    const rows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'));
    const placeholderRows = rows.filter((r) => this.getElementText(r).toLowerCase().includes('{port}'));
    if (placeholderRows.length === 0) return;

    const templateRow = placeholderRows[0];
    const anchor = placeholderRows[0];

    // ASV templates have a "Version" column with an empty cell under it.
    const versionColumn = withVersion ? this.columnOf(table, 'version') : -1;

    for (const record of records) {
      const clone = templateRow.cloneNode(true) as Element;
      this.fillNmapPortsRow(clone, record);
      const cell = versionColumn < 0 ? null : (clone.getElementsByTagNameNS(this.W_NS, 'tc').item(versionColumn) as Element | null);
      const paragraph = cell && !this.getElementText(cell).trim() ? (cell.getElementsByTagNameNS(this.W_NS, 'p').item(0) as Element) : null;
      if (paragraph) this.appendHeadingText(doc, paragraph, record.version?.replace(/[{}]/g, '') || 'N/A');
      table.insertBefore(clone, anchor);
    }

    for (const row of placeholderRows) {
      table.removeChild(row);
    }
  }

  private fillNmapPortsRow(row: Element, record: NmapPortRecord): void {
    // A service banner is written by the scanned host: braces would be filled as report placeholders later on.
    const banner = (value?: string) => (value ?? '').replace(/[{}]/g, '');
    const resolver = (n: string) => {
      if (n.includes('nmap')) return record.ip || 'NA';
      if (n.includes('port')) return record.port || 'NA';
      if (n.includes('protocol')) return record.protocol || 'NA';
      if (n.includes('service')) return banner(record.service) || 'NA';
      if (n.includes('status')) return record.status || 'NA';
      return undefined;
    };
    const paragraphs = Array.from(row.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
    for (const para of paragraphs) {
      this.replacePlaceholdersInParagraph(para, resolver);
    }
  }

  /**
   * Detailed Findings: one template table represents ONE finding block.
   * Fill its label/value rows in place; expand the POC step row into one
   * row per POC step (with embedded snapshot).
   */
  private fillDetailedBlock(
    doc: Document,
    table: Element,
    finding: FindingData,
    imageRegistry: Map<string, RegisteredImage>,
    severityColors: Record<string, string>,
    unresolved: Set<string>,
  ): void {
    const rows = Array.from(table.getElementsByTagNameNS(this.W_NS, 'tr'));
    const isPocStepRow = (row: Element) => {
      const text = this.getElementText(row).toLowerCase();
      return (
        text.includes('poc reproduction') || text.includes('poc snapshot') || /step\s*1/.test(text) ||
        text.includes('{steps}') || text.includes('{poc}')
      );
    };

    // SCR templates have no "Step 1 / POC Snapshot" row: their evidence row is "Code Snippet:" with an empty value cell.
    // It takes the finding's PoC steps (same expansion as the Application rows) when the finding has any; without
    // steps it stays exactly as the template has it.
    const hasSteps = (finding.pocSteps || []).some((st) => st.description?.trim() || st.imageKeys?.length || st.imageKey);
    const isCodeSnippetRow = (row: Element) => {
      const first = row.getElementsByTagNameNS(this.W_NS, 'tc').item(0);
      return !!first && /^code\s*snippets?\s*:?$/i.test(this.getElementText(first).trim());
    };

    for (const row of rows) {
      const codeSnippet = isCodeSnippetRow(row);
      if (!(isPocStepRow(row) || (codeSnippet && hasSteps))) {
        this.fillDetailedRow(row, finding, severityColors, unresolved);
        continue;
      }
      // An empty template cell has no run to carry text; give it one.
      for (const c of Array.from(row.getElementsByTagNameNS(this.W_NS, 'tc'))) {
        if (c.getElementsByTagNameNS(this.W_NS, 'r').length) continue;
        const para = c.getElementsByTagNameNS(this.W_NS, 'p').item(0);
        const run = doc.createElementNS(this.W_NS, 'w:r');
        run.appendChild(doc.createElementNS(this.W_NS, 'w:t'));
        para?.appendChild(run);
      }

      // Expand into one row per POC step
      const pocSteps = finding.pocSteps || [];
      // No steps, or only blank ones (no text, no screenshot): "POC: Observe the Screenshot." replaces "Step 1".
      const stepIsBlank = (st: FindingData['pocSteps'][number]) => !st.description?.trim() && !(st.imageKeys?.length || st.imageKey);
      if (pocSteps.every(stepIsBlank)) {
        const cells = Array.from(row.getElementsByTagNameNS(this.W_NS, 'tc'));
        if (cells[0]) this.setStepCellText(cells[0], 1, 'Observe the Screenshot.', 'POC:');
        // Scan output (Nessus / Fortify trace) is still shown when there is one; otherwise the cell stays blank, never "N/A".
        if (cells[1]) {
          this.setCellMultilineText(cells[1], finding.pocText ?? '');
          this.unbold(cells[1]);
        }
        continue;
      }
      for (const step of pocSteps) {
        const clone = row.cloneNode(true) as Element;
        const cells = Array.from(clone.getElementsByTagNameNS(this.W_NS, 'tc'));
        if (cells[0]) this.setStepCellText(cells[0], step.stepNo, step.description);
        if (cells[1]) {
          const imgs = (step.imageKeys ?? (step.imageKey ? [step.imageKey] : []))
            .map((key) => imageRegistry.get(key))
            .filter((img): img is RegisteredImage => !!img);
          if (imgs.length > 0) {
            this.setCellImages(doc, cells[1], imgs);
          } else if (finding.pocText) {
            this.setCellMultilineText(cells[1], finding.pocText);
            this.unbold(cells[1]);
          } else {
            this.replaceCellValue(cells[1], '');
          }
        }
        table.insertBefore(clone, row);
      }
      table.removeChild(row);
    }
    if (typeof finding.closureRemarks === 'string') this.appendClosureRemarks(table, finding.closureRemarks);
  }

  /**
   * Compliant projects: a final "Closure Remarks | <text>" row, cloned from a plain two-cell row of the same table so
   * borders, fonts, alignment and spacing are the table's own. Called once per finding table, so no duplicates.
   */
  private appendClosureRemarks(table: Element, remarks: string): void {
    const W = this.W_NS;
    const rows = Array.from(table.getElementsByTagNameNS(W, 'tr')).filter((r) => r.parentNode === table);
    const plain = (r: Element) => {
      const cells = (Array.from(r.childNodes as any as Node[]) as Node[]).filter((c) => c.nodeType === 1 && (c as Element).localName === 'tc');
      return cells.length === 2 && !['vMerge', 'gridSpan', 'drawing', 'pict'].some((n) => r.getElementsByTagNameNS(W, n).length);
    };
    const model = [...rows].reverse().find(plain);
    if (!model) return;
    const clone = model.cloneNode(true) as Element;
    const cells = Array.from(clone.getElementsByTagNameNS(W, 'tc')) as Element[];
    cells.forEach((c, i) => {
      // One paragraph per cell; a value cell loses the severity shading it may have had.
      Array.from(c.getElementsByTagNameNS(W, 'p')).slice(1).forEach((x) => x.parentNode!.removeChild(x));
      if (i === 1) Array.from(c.getElementsByTagNameNS(W, 'shd')).forEach((x) => x.parentNode!.removeChild(x));
    });
    this.setCellMultilineText(cells[0], 'Closure Remarks');
    this.setCellMultilineText(cells[1], remarks);
    table.insertBefore(clone, rows[rows.length - 1].nextSibling);
  }

  /**
   * Fills a detailed-block row purely by resolving whatever {Parameter}
   * placeholders its cells contain — the same engine used for the rest of
   * the document and the summary table, just resolved against this one
   * finding. Replaces the old row-label/digit-position heuristics: a
   * finding-table cell must now contain an explicit {Finding Title},
   * {Severity}, {CVSS Vector}, {CVE/CWE}, etc. placeholder to be filled.
   */
  private fillDetailedRow(row: Element, finding: FindingData, severityColors: Record<string, string>, unresolved: Set<string>): void {
    const resolver = (n: string) => {
      const v = this.resolveFindingParameter(n, finding);
      if (v === undefined) unresolved.add(n);
      return v;
    };
    const cells = Array.from(row.getElementsByTagNameNS(this.W_NS, 'tc'));
    for (const cell of cells) {
      // A cell may combine {Severity} with other values (e.g. Cert-In's
      // "{Severity} | {CVSS Score} | {CVSS Vector}") — it's still the severity cell.
      const hadSeverity = /\{\s*severity\s*\}/i.test(this.getElementText(cell));
      const paragraphs = Array.from(cell.getElementsByTagNameNS(this.W_NS, 'p')) as Element[];
      for (const para of paragraphs) {
        this.replacePlaceholdersInParagraph(para, resolver);
      }
      if (hadSeverity || [finding.severity, finding.severityLabel].includes(this.getElementText(cell).trim())) {
        const color = severityColors[finding.severity];
        if (color) this.setCellShading(cell, color);
      }
    }
  }

  /**
   * Per-finding Application Parameter Registry — the finding-scoped
   * counterpart to reports.service.ts's project/report parameter
   * resolver. FindingData already carries every value a template could
   * need, so resolution here is a straightforward canonical-name lookup;
   * several aliases are accepted per parameter to match the naming
   * variants used across existing and new templates.
   */
  resolveFindingParameter(normalizedName: string, finding: FindingData): string | undefined {
    // {VA Vulnerability Name}, {VA Severity}, ...: the same value as the unprefixed parameter, but only ever for a VA finding.
    if (normalizedName.startsWith('va_')) {
      if (finding.findingType !== 'VA') return undefined;
      normalizedName = normalizedName.slice(3);
      if (normalizedName === 'output') return finding.pocText ?? '';
    }
    const cvssCombined = finding.hideCvss ? '' : finding.cvssScore != null
      ? `${finding.cvssScore}${finding.cvssVector ? ` | ${stripCvssPrefix(finding.cvssVector)}` : ''}`
      : 'N/A';
    const cveCwe = [finding.cveId, finding.cweId].filter(Boolean).join(' / ') || 'N/A';

    const registry: Record<string, string> = {
      s_no: `${finding.no}.`,
      finding_no: `${finding.no}.`,
      sno: `${finding.no}.`,
      finding_title: finding.title,
      vulnerability_name: finding.title,
      severity: finding.severityLabel || finding.severity,
      cvss_score: finding.hideCvss ? '' : finding.cvssScore != null ? String(finding.cvssScore) : 'N/A',
      score_value: finding.hideCvss ? '' : finding.cvssScore != null ? String(finding.cvssScore) : 'N/A',
      cvss_vector: finding.hideCvss ? '' : stripCvssPrefix(finding.cvssVector) || 'N/A',
      cvss: cvssCombined,
      cve_cwe: cveCwe,
      cve_id: finding.cveId || 'N/A',
      cve: finding.cveId || 'N/A',
      cwe_id: finding.cweId || 'N/A',
      cwe: finding.cweId || 'N/A',
      description: finding.description || 'N/A',
      vulnerability_description: finding.description || 'N/A',
      impact: finding.impact || 'N/A',
      vulnerability_impact: finding.impact || 'N/A',
      remediation: finding.remediation || 'N/A',
      vulnerability_remediation: finding.remediation || 'N/A',
      reference: finding.references || 'N/A',
      references: finding.references || 'N/A',
      reference_link: finding.references || 'N/A',
      vulnerability_references: finding.references || 'N/A',
      affected: finding.affectedInstances || 'N/A',
      affected_url: finding.affectedInstances || 'N/A',
      affected_instances: finding.affectedInstances || 'N/A',
      authentication: finding.authenticationType || 'N/A',
      authentication_type: finding.authenticationType || 'N/A',
      vulnerability_dependency: finding.vulnerabilityDependency || 'N/A',
      status: finding.reportStatus || 'Open',
      report_status: finding.reportStatus || 'Open',
    };
    // Risk-matrix context: the categorical Impact replaces the narrative one for {Impact} only; {Vulnerability Impact} stays narrative.
    if (finding.scrRisk) {
      registry.likelihood = finding.scrRisk.likelihood;
      registry.impact = finding.scrRisk.impact;
    }
    return registry[normalizedName] ?? finding.extra?.[normalizedName];
  }

  // ---------------------------------------------------------------------------
  // Image embedding
  // ---------------------------------------------------------------------------

  private async registerImages(zip: any, images: PocImage[]): Promise<Map<string, RegisteredImage>> {
    const registry = new Map<string, RegisteredImage>();
    if (images.length === 0) return registry;

    // Relationships
    const relsPath = 'word/_rels/document.xml.rels';
    const relsXml = await zip.file(relsPath)?.async('text');
    if (!relsXml) {
      this.logger.warn('document.xml.rels not found — images will be skipped');
      return registry;
    }
    const parser = new DOMParser();
    const relsDoc = parser.parseFromString(relsXml, 'text/xml');

    let maxRid = 0;
    const existing = relsDoc.getElementsByTagName('Relationship');
    for (let i = 0; i < existing.length; i++) {
      const id = existing.item(i)?.getAttribute('Id') || '';
      const m = id.match(/rId(\d+)/);
      if (m) maxRid = Math.max(maxRid, parseInt(m[1], 10));
    }

    // Content types
    const ctPath = '[Content_Types].xml';
    const ctXml = await zip.file(ctPath)?.async('text');
    const ctDoc = ctXml ? parser.parseFromString(ctXml, 'text/xml') : null;
    const ensuredExtensions = new Set<string>();

    let index = 0;
    for (const image of images) {
      index++;
      const ext = image.extension.toLowerCase().replace('jpeg', 'jpg');
      const mediaName = `poc_image_${index}.${ext}`;
      zip.file(`word/media/${mediaName}`, image.buffer);

      maxRid++;
      const rId = `rId${maxRid}`;
      const rel = relsDoc.createElementNS(this.RELS_NS, 'Relationship');
      rel.setAttribute('Id', rId);
      rel.setAttribute(
        'Type',
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
      );
      rel.setAttribute('Target', `media/${mediaName}`);
      relsDoc.documentElement.appendChild(rel);

      if (ctDoc && !ensuredExtensions.has(ext)) {
        ensuredExtensions.add(ext);
        this.ensureContentTypeDefault(ctDoc, ext, ext === 'png' ? 'image/png' : 'image/jpeg');
      }

      const dims = this.getImageDimensions(image.buffer, ext);
      let widthEmu = dims.width * EMU_PER_PX;
      let heightEmu = dims.height * EMU_PER_PX;
      if (widthEmu > MAX_IMAGE_WIDTH_EMU) {
        const scale = MAX_IMAGE_WIDTH_EMU / widthEmu;
        widthEmu = MAX_IMAGE_WIDTH_EMU;
        heightEmu = Math.round(heightEmu * scale);
      }

      registry.set(image.key, { rId, mediaName, widthEmu, heightEmu });
    }

    const serializer = new XMLSerializer();
    zip.file(relsPath, serializer.serializeToString(relsDoc));
    if (ctDoc) {
      zip.file(ctPath, serializer.serializeToString(ctDoc));
    }

    return registry;
  }

  private ensureContentTypeDefault(ctDoc: Document, extension: string, contentType: string): void {
    const defaults = ctDoc.getElementsByTagName('Default');
    for (let i = 0; i < defaults.length; i++) {
      if (defaults.item(i)?.getAttribute('Extension') === extension) return;
    }
    const el = ctDoc.createElementNS(this.CT_NS, 'Default');
    el.setAttribute('Extension', extension);
    el.setAttribute('ContentType', contentType);
    ctDoc.documentElement.appendChild(el);
  }

  private getImageDimensions(buffer: Buffer, ext: string): { width: number; height: number } {
    try {
      if (ext === 'png' && buffer.length > 24) {
        return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
      }
      if (ext === 'jpg') {
        let offset = 2;
        while (offset + 9 < buffer.length) {
          if (buffer[offset] !== 0xff) break;
          const marker = buffer[offset + 1];
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return {
              height: buffer.readUInt16BE(offset + 5),
              width: buffer.readUInt16BE(offset + 7),
            };
          }
          const len = buffer.readUInt16BE(offset + 2);
          offset += 2 + len;
        }
      }
    } catch {
      // fall through to default
    }
    return { width: 800, height: 450 };
  }

  /** Puts every PoC of a step into the cell, one paragraph each, in order. */
  private setCellImages(doc: Document, cell: Element, imgs: RegisteredImage[]): void {
    // Clear existing paragraphs' text
    const paragraphs = Array.from(cell.getElementsByTagNameNS(this.W_NS, 'p'));
    for (const p of paragraphs) {
      cell.removeChild(p);
    }
    for (const img of imgs) this.appendCellImage(doc, cell, img);
  }

  private appendCellImage(doc: Document, cell: Element, img: RegisteredImage, outline = true): void {
    const para = doc.createElementNS(this.W_NS, 'w:p');
    const run = doc.createElementNS(this.W_NS, 'w:r');
    const drawing = doc.createElementNS(this.W_NS, 'w:drawing');

    const inline = doc.createElementNS(this.WP_NS, 'wp:inline');
    const extent = doc.createElementNS(this.WP_NS, 'wp:extent');
    extent.setAttribute('cx', String(img.widthEmu));
    extent.setAttribute('cy', String(img.heightEmu));
    inline.appendChild(extent);

    const docPr = doc.createElementNS(this.WP_NS, 'wp:docPr');
    docPr.setAttribute('id', String(Math.floor(Math.random() * 100000) + 1));
    docPr.setAttribute('name', img.mediaName);
    inline.appendChild(docPr);

    const graphic = doc.createElementNS(this.A_NS, 'a:graphic');
    const graphicData = doc.createElementNS(this.A_NS, 'a:graphicData');
    graphicData.setAttribute(
      'uri',
      'http://schemas.openxmlformats.org/drawingml/2006/picture',
    );

    const pic = doc.createElementNS(this.PIC_NS, 'pic:pic');

    const nvPicPr = doc.createElementNS(this.PIC_NS, 'pic:nvPicPr');
    const cNvPr = doc.createElementNS(this.PIC_NS, 'pic:cNvPr');
    cNvPr.setAttribute('id', '0');
    cNvPr.setAttribute('name', img.mediaName);
    nvPicPr.appendChild(cNvPr);
    nvPicPr.appendChild(doc.createElementNS(this.PIC_NS, 'pic:cNvPicPr'));
    pic.appendChild(nvPicPr);

    const blipFill = doc.createElementNS(this.PIC_NS, 'pic:blipFill');
    const blip = doc.createElementNS(this.A_NS, 'a:blip');
    blip.setAttributeNS(this.R_NS, 'r:embed', img.rId);
    blipFill.appendChild(blip);
    const stretch = doc.createElementNS(this.A_NS, 'a:stretch');
    stretch.appendChild(doc.createElementNS(this.A_NS, 'a:fillRect'));
    blipFill.appendChild(stretch);
    pic.appendChild(blipFill);

    const spPr = doc.createElementNS(this.PIC_NS, 'pic:spPr');
    const xfrm = doc.createElementNS(this.A_NS, 'a:xfrm');
    const off = doc.createElementNS(this.A_NS, 'a:off');
    off.setAttribute('x', '0');
    off.setAttribute('y', '0');
    xfrm.appendChild(off);
    const ext = doc.createElementNS(this.A_NS, 'a:ext');
    ext.setAttribute('cx', String(img.widthEmu));
    ext.setAttribute('cy', String(img.heightEmu));
    xfrm.appendChild(ext);
    spPr.appendChild(xfrm);
    const prstGeom = doc.createElementNS(this.A_NS, 'a:prstGeom');
    prstGeom.setAttribute('prst', 'rect');
    prstGeom.appendChild(doc.createElementNS(this.A_NS, 'a:avLst'));
    spPr.appendChild(prstGeom);
    // Solid black 0.75pt outline on every PoC snapshot. It is a line on the picture's own edge, so the picture's
    // extent, aspect ratio and the page layout are unchanged. Order in spPr: xfrm, geometry, fill, ln.
    const ln = doc.createElementNS(this.A_NS, 'a:ln');
    ln.setAttribute('w', '9525');
    const lnFill = doc.createElementNS(this.A_NS, 'a:solidFill');
    const lnColor = doc.createElementNS(this.A_NS, 'a:srgbClr');
    lnColor.setAttribute('val', '000000');
    lnFill.appendChild(lnColor);
    ln.appendChild(lnFill);
    if (outline) spPr.appendChild(ln);
    pic.appendChild(spPr);

    graphicData.appendChild(pic);
    graphic.appendChild(graphicData);
    inline.appendChild(graphic);
    drawing.appendChild(inline);
    run.appendChild(drawing);
    para.appendChild(run);
    cell.appendChild(para);
  }

  // ---------------------------------------------------------------------------
  // Run merging (fixes placeholders split across multiple runs by Word)
  // ---------------------------------------------------------------------------

  private mergeAllHighlightedRuns(doc: Document): void {
    const paragraphs = doc.getElementsByTagNameNS(this.W_NS, 'p');
    for (let i = 0; i < paragraphs.length; i++) {
      const para = paragraphs.item(i);
      if (para) this.mergeHighlightedRunsInParagraph(para);
    }
  }

  private mergeHighlightedRunsInParagraph(para: Element): void {
    let target: Element | null = null;
    const children = para.childNodes;

    // Iterate over a snapshot because we mutate during the walk
    const snapshot: Element[] = [];
    for (let i = 0; i < children.length; i++) {
      const child = children.item(i);
      if (child && (child as Element).tagName) snapshot.push(child as Element);
    }

    for (const child of snapshot) {
      const localName = (child as any).localName || child.tagName;
      if (localName !== 'r' && localName !== 'w:r') {
        // Non-run elements (bookmarks, proofErr) do not break a merge group
        continue;
      }
      const rPr = this.getFirstChildByTagName(child, 'rPr');
      const highlighted = rPr && this.hasYellowHighlight(rPr);

      if (highlighted) {
        if (target) {
          // Merge this run into the target run
          const text = this.getRunText(child);
          if (text) {
            const textNodes = target.getElementsByTagNameNS(this.W_NS, 't');
            const firstText = textNodes.item(0);
            if (firstText?.firstChild) {
              // NOTE: xmldom nodeValue is stale after writes — use .data for read+write
              const tn: any = firstText.firstChild;
              tn.data = (tn.data || '') + text;
            } else if (firstText) {
              firstText.textContent = text;
            }
          }
          para.removeChild(child);
        } else {
          target = child;
        }
      } else {
        target = null;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Low-level helpers
  // ---------------------------------------------------------------------------

  private async loadDocument(docxBuffer: Buffer): Promise<{ zip: any; doc: Document }> {
    const zip = await JSZip.loadAsync(docxBuffer);
    const documentXml = await zip.file('word/document.xml')?.async('text');
    if (!documentXml) {
      throw new Error('Invalid DOCX: document.xml not found');
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(documentXml, 'text/xml');
    return { zip, doc };
  }

  /** The run's own text nodes. Not descendants: a run holding a text box would otherwise be rewritten together with the box. */
  private ownTextNodes(run: Element): Element[] {
    return (Array.from(run.childNodes) as Element[]).filter((n) => n.localName === 't' && n.namespaceURI === this.W_NS);
  }

  private getRunText(run: Element): string {
    const textNodes = this.ownTextNodes(run);
    let text = '';
    for (let i = 0; i < textNodes.length; i++) {
      const node = textNodes[i];
      // Read .data first: xmldom nodeValue is stale after writes
      const v: any = node?.firstChild;
      if (v) text += v.data ?? v.nodeValue ?? '';
    }
    return text;
  }

  private setRunText(run: Element, text: string): void {
    const textNodes = this.ownTextNodes(run);
    const first = textNodes[0];
    if (first) {
      if (first.firstChild) {
        // NOTE: xmldom nodeValue is stale after writes — use .data
        (first.firstChild as any).data = text;
      } else {
        first.textContent = text;
      }
      for (let i = textNodes.length - 1; i > 0; i--) {
        run.removeChild(textNodes[i]);
      }
    } else {
      const doc = run.ownerDocument;
      const t = doc.createElementNS(this.W_NS, 'w:t');
      t.textContent = text;
      run.appendChild(t);
    }
  }

  /** ASV: a row holding one of a set's placeholders is repeated once per entry of that set. */
  private fillRowSets(doc: Document, rowSets: Record<string, string>[][]): void {
    for (const entries of rowSets) {
      const names = Object.keys(entries[0] ?? {});
      const rows = (Array.from(doc.getElementsByTagNameNS(this.W_NS, 'tr')) as Element[]).filter((row) =>
        (this.getElementText(row).match(/\{[^{}]+\}/g) ?? []).some((m) => names[0] === this.normalizeFieldName(m.slice(1, -1))),
      );
      for (const row of rows) {
        for (const entry of entries) {
          const clone = row.cloneNode(true) as Element;
          for (const para of Array.from(clone.getElementsByTagNameNS(this.W_NS, 'p')) as Element[]) {
            this.replacePlaceholdersInParagraph(para, (n) => entry[n]);
          }
          row.parentNode!.insertBefore(clone, row);
        }
        row.parentNode!.removeChild(row);
      }
    }
  }

  private shadePassFail(doc: Document): void {
    for (const cell of Array.from(doc.getElementsByTagNameNS(this.W_NS, 'tc')) as Element[]) {
      const text = this.getElementText(cell).trim();
      if (text === 'Pass' || text === 'Fail' || text === 'Info') this.boldText(cell);
      if (text === 'Pass' || text === 'Fail') this.setCellShading(cell, text === 'Pass' ? '92D050' : 'FF0000');
    }
  }

  /** The ASV pie chart: its categories are "Pass" and "Fail" (cached values; Word renders these). */
  private async fillPassFailChart(zip: any, pass: number, fail: number): Promise<void> {
    for (const path of Object.keys(zip.files).filter((n) => /^word\/charts\/chart[^/]*\.xml$/.test(n))) {
      const xml: string = await zip.file(path).async('text');
      const cats = [...(xml.match(/<c:cat>[\s\S]*?<\/c:cat>/)?.[0] ?? '').matchAll(/<c:pt idx="(\d+)"><c:v>(Pass|Fail)<\/c:v>/g)];
      if (!cats.length) continue;
      const points = cats.map((m) => `<c:pt idx="${m[1]}"><c:v>${m[2] === 'Pass' ? pass : fail}</c:v></c:pt>`).join('');
      zip.file(path, xml.replace(/(<c:val>[\s\S]*?<c:ptCount val="\d+"\/>)[\s\S]*?(<\/c:numCache>)/, `$1${points}$2`));
    }
  }

  /** Renders "STEP n: description" with only the "STEP n:" label bold. */
  /**
   * Writes "Step N: description" into the template's step cell. Both runs
   * clone the template label run's own formatting (font, size, colour, bold,
   * ...) — only the description drops bold/italic-style emphasis the label
   * carries — and the label keeps the template's own wording/case
   * ("STEP 1: " vs "Step 1:") with just the number swapped.
   */
  /** `customLabel` replaces the default "Step n:" label; only the label is bold, the description is not. */
  private setStepCellText(cell: Element, stepNo: number, description: string, customLabel?: string): void {
    const doc = cell.ownerDocument;
    const para = cell.getElementsByTagNameNS(this.W_NS, 'p').item(0);
    if (!para) return;

    const labelRun = Array.from(para.getElementsByTagNameNS(this.W_NS, 'r')).find((r) => this.getRunText(r).trim()) ?? null;
    const templateRPr = labelRun ? this.getFirstChildByTagName(labelRun, 'rPr') : null;
    const labelText = labelRun ? this.getRunText(labelRun) : '';
    const label = customLabel ? customLabel.replace(/(\S)$/, '$1 ') : (/\d/.test(labelText) ? labelText.replace(/\d+/, String(stepNo)) : `Step ${stepNo}:`).replace(/(\S)$/, '$1 ');

    for (const run of Array.from(para.getElementsByTagNameNS(this.W_NS, 'r'))) {
      para.removeChild(run);
    }

    const makeRun = (text: string, emphasis: boolean) => {
      const run = doc.createElementNS(this.W_NS, 'w:r');
      if (templateRPr) {
        const rPr = templateRPr.cloneNode(true) as Element;
        if (!emphasis) {
          for (const tag of ['b', 'bCs']) {
            for (const n of Array.from(rPr.getElementsByTagNameNS(this.W_NS, tag))) rPr.removeChild(n);
          }
        }
        // "POC:" is always bold, whatever the template's own label run looked like.
        if (emphasis && customLabel && !rPr.getElementsByTagNameNS(this.W_NS, 'b').length) rPr.insertBefore(doc.createElementNS(this.W_NS, 'w:b'), rPr.firstChild);
        run.appendChild(rPr);
      }
      const t = doc.createElementNS(this.W_NS, 'w:t');
      t.setAttribute('xml:space', 'preserve');
      t.textContent = text;
      run.appendChild(t);
      return run;
    };

    para.appendChild(makeRun(label, true));
    para.appendChild(makeRun(description, false));
  }

  private replaceCellValue(cell: Element, value: string): void {
    const runs = Array.from(cell.getElementsByTagNameNS(this.W_NS, 'r'));
    // Prefer the highlighted run; otherwise the first run with text; otherwise first run
    const highlighted = runs.find((r) => {
      const rPr = this.getFirstChildByTagName(r, 'rPr');
      return rPr && this.hasYellowHighlight(rPr);
    });
    const target =
      highlighted ||
      runs.find((r) => this.getRunText(r).trim().length > 0) ||
      runs[0];

    if (target) {
      this.setRunText(target, value);
      const rPr = this.getFirstChildByTagName(target, 'rPr');
      if (rPr) this.removeYellowHighlight(rPr);
      // Clear any other runs in the cell that held placeholder fragments
      for (const r of runs) {
        if (r !== target) this.setRunText(r, '');
      }
    }
  }

  /** Scan output printed in a snapshot cell is plain text, whatever weight the template's placeholder had. */
  private unbold(cell: Element): void {
    for (const rPr of Array.from(cell.getElementsByTagNameNS(this.W_NS, 'rPr')) as Element[]) {
      for (const tag of ['b', 'bCs']) {
        for (const n of Array.from(rPr.getElementsByTagNameNS(this.W_NS, tag)) as Element[]) rPr.removeChild(n);
      }
    }
  }

  /** Like replaceCellValue, but keeps line breaks (Word ignores \n inside a text run). */
  private setCellMultilineText(cell: Element, value: string): void {
    const [first, ...rest] = value.split(new RegExp(`\\r?\\n|${LINE_SEP}`));
    this.replaceCellValue(cell, first);
    const run = Array.from(cell.getElementsByTagNameNS(this.W_NS, 'r')).find((r) => this.getRunText(r) === first);
    if (!run) return;
    const doc = run.ownerDocument;
    for (const line of rest) {
      run.appendChild(doc.createElementNS(this.W_NS, 'w:br'));
      const t = doc.createElementNS(this.W_NS, 'w:t');
      t.setAttribute('xml:space', 'preserve');
      t.textContent = line;
      run.appendChild(t);
    }
  }

  /** Sets a table cell's background fill to the given hex color (e.g. "#ef4444"). */
  private setCellShading(cell: Element, hexColor: string): void {
    const doc = cell.ownerDocument;
    let tcPr = this.getFirstChildByTagName(cell, 'tcPr');
    if (!tcPr) {
      tcPr = doc.createElementNS(this.W_NS, 'w:tcPr');
      cell.insertBefore(tcPr, cell.firstChild);
    }
    const existing = tcPr.getElementsByTagNameNS(this.W_NS, 'shd');
    for (let i = existing.length - 1; i >= 0; i--) {
      const node = existing.item(i);
      if (node) tcPr.removeChild(node);
    }
    const shd = doc.createElementNS(this.W_NS, 'w:shd');
    shd.setAttributeNS(this.W_NS, 'w:val', 'clear');
    shd.setAttributeNS(this.W_NS, 'w:color', 'auto');
    shd.setAttributeNS(this.W_NS, 'w:fill', hexColor.replace('#', ''));
    tcPr.appendChild(shd);
  }

  private hasYellowHighlight(rPr: Element): boolean {
    const highlights = rPr.getElementsByTagNameNS(this.W_NS, 'highlight');
    for (let i = 0; i < highlights.length; i++) {
      const val = highlights.item(i)?.getAttributeNS(this.W_NS, 'val');
      if (val && val.toLowerCase() === 'yellow') return true;
    }
    const shadings = rPr.getElementsByTagNameNS(this.W_NS, 'shd');
    for (let i = 0; i < shadings.length; i++) {
      const fill = shadings.item(i)?.getAttributeNS(this.W_NS, 'fill');
      if (fill && ['ffff00', 'ffee00', 'ffd700'].includes(fill.toLowerCase())) return true;
    }
    return false;
  }

  private removeYellowHighlight(rPr: Element): void {
    const highlights = rPr.getElementsByTagNameNS(this.W_NS, 'highlight');
    for (let i = highlights.length - 1; i >= 0; i--) {
      const highlight = highlights.item(i);
      if (highlight && highlight.getAttributeNS(this.W_NS, 'val')?.toLowerCase() === 'yellow') {
        rPr.removeChild(highlight);
      }
    }
    const shadings = rPr.getElementsByTagNameNS(this.W_NS, 'shd');
    for (let i = shadings.length - 1; i >= 0; i--) {
      const shading = shadings.item(i);
      const fill = shading?.getAttributeNS(this.W_NS, 'fill');
      if (shading && fill && ['ffff00', 'ffee00', 'ffd700'].includes(fill.toLowerCase())) {
        rPr.removeChild(shading);
      }
    }
  }

  private normalizeFieldName(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .substring(0, 100);
  }

  /** Same grouping used for Word placeholders; lets other template formats categorise names identically. */
  categorizeFieldName(text: string): TemplateField['category'] {
    return this.categorizeField(text);
  }

  private categorizeField(text: string): TemplateField['category'] {
    const lower = text.toLowerCase();
    if (
      lower.includes('vulnerability') || lower.includes('score') || lower.includes('cve') ||
      lower.includes('cwe') || lower.includes('affected url') || lower.includes('poc') ||
      lower.includes('snapshot') || lower.includes('description') || lower.includes('reference')
    ) {
      return 'vulnerability';
    }
    if (
      lower.includes('name') || lower.includes('client') || lower.includes('application') ||
      lower.includes('api') || lower.includes('scope') || lower.includes('purpose') ||
      lower.includes('limitation') || lower.includes('environment') || lower.includes('box') ||
      lower.includes('tools') || lower.includes('login')
    ) {
      return 'project_info';
    }
    if (
      lower.includes('contact') || lower.includes('email') || lower.includes('phone') ||
      lower.includes('lead') || lower.includes('avp') || lower.includes('tester') ||
      lower.includes('reviewer')
    ) {
      return 'contact';
    }
    if (lower.includes('date') || lower.includes('month')) {
      return 'date';
    }
    return 'other';
  }

  private generateDescription(text: string): string {
    return text.replace(/[{}[\]]/g, '').replace(/^\s+/, '').replace(/\s+$/, '');
  }

  private isRepeatableField(text: string): boolean {
    const lower = text.toLowerCase();
    return (
      lower.includes('vulnerability') || lower.includes('score') ||
      lower.includes('cve') || lower.includes('cwe') ||
      lower.includes('description') || lower.includes('poc') ||
      lower.includes('snapshot') || lower.includes('affected')
    );
  }

  private getElementText(element: Element): string {
    const textNodes = element.getElementsByTagNameNS(this.W_NS, 't');
    let text = '';
    for (let i = 0; i < textNodes.length; i++) {
      const node = textNodes.item(i);
      const v: any = node?.firstChild;
      if (v) text += v.data ?? v.nodeValue ?? '';
    }
    return text;
  }

  private getFirstChildByTagName(parent: Element, tagName: string): Element | null {
    const children = parent.getElementsByTagNameNS(this.W_NS, tagName);
    return children.length > 0 ? children.item(0) : null;
  }
}
