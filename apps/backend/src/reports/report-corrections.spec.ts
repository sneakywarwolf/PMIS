import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { DocxManipulatorService } from './docx-manipulator.service';
import { ReportsService, limitScrReferences, SCR_MAX_REFERENCES } from './reports.service';
import { resolveTemplateParameter } from './template-parameters';
import { LINE_SEP } from '../common/nessus-text.util';
import { CreateProjectDto, UpdateProjectDto } from '../projects/dto/project.dto';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('jszip');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const svc = new (ReportsService as any)({}, {}, {}, {}, {}, {}, {}, {}) as any;
const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;

async function generate(body: string, opts: { rules?: any[]; findings?: any[]; tools?: any[]; options?: any } = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  const out = await new DocxManipulatorService().generateReport(await zip.generateAsync({ type: 'nodebuffer' }), opts.rules ?? [], opts.findings ?? [], [], undefined, undefined, [], [], opts.tools ?? [], undefined, opts.options);
  const xml: string = await (await JSZip.loadAsync(out)).file('word/document.xml').async('text');
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  return { xml, doc, text: Array.from(doc.getElementsByTagNameNS(W, 'p')).map((x: any) => x.textContent).join('|') };
}

const project = (over: any = {}) => ({ name: 'Real Project', appVersion: 'APP-4.2', toolsUsed: 'Fortify 19.2', subType: 'SCR', loc: '125000', documentVersion: '1.0', ...over });
const rulesFor = (pr: any) => svc.buildFieldRules(pr, '1.0', '01-01-2026');

describe('App Version and Tool Version are never interchanged', () => {
  const body = p('App: {App-Version}') + p('Name: {Application Name}') +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{S. No}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>{Tool Name}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>{Tool version}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const tools = [{ name: 'Fortify', version: 'TOOL-19.2', licenseType: 'Licensed' }];

  it.each(['SCR', 'WEB', 'API', 'MOBILE', 'THICK_CLIENT', 'NETWORK'])('%s: each value in its own place', async (subType) => {
    const { text } = await generate(body, { rules: rulesFor(project({ subType })), tools });
    expect(text).toContain('App: APP-4.2');
    expect(text).toContain('Fortify');
    expect(text).toContain('TOOL-19.2');
    expect(text.split('|')[0]).not.toContain('TOOL-19.2');
    expect(text.match(/APP-4\.2/g)).toHaveLength(1);
  });

  it('a missing App Version stays empty and never takes the tool version', async () => {
    const { text } = await generate(body, { rules: rulesFor(project({ appVersion: '' })), tools });
    expect(text.split('|')[0]).toBe('App: ');
    expect(text.match(/TOOL-19\.2/g)).toHaveLength(1); // only in the tools table
  });

  it('the admin-mapped parameters are separate too', () => {
    expect(resolveTemplateParameter('project.appVersion', project({ toolsUsed: 'TOOL-19.2' }), String)).toBe('APP-4.2');
    expect(resolveTemplateParameter('project.appVersion', project({ appVersion: '', toolsUsed: 'TOOL-19.2' }), String)).toBe('');
  });
});

describe('Project Name placeholder', () => {
  it('{Application Name} (and the mapped project.applicationName) come from project.name for every report type', async () => {
    for (const subType of ['SCR', 'WEB', 'API', 'MOBILE', 'THICK_CLIENT', 'NETWORK']) {
      const pr = project({ subType, name: `Name of ${subType}` });
      const { text } = await generate(p('{Application Name}'), { rules: rulesFor(pr) });
      expect(text).toBe(`Name of ${subType}`);
      expect(resolveTemplateParameter('project.applicationName', pr, String)).toBe(`Name of ${subType}`);
    }
  });
});

describe('{LOC}', () => {
  it("prints the SCR project's own LOC", async () => {
    expect((await generate(p('LOC {LOC}'), { rules: rulesFor(project()) })).text).toBe('LOC 125000');
  });
  it('is empty when missing, and for a non-SCR project (even with a stray value)', async () => {
    expect((await generate(p('LOC {LOC}'), { rules: rulesFor(project({ loc: null })) })).text).toBe('LOC ');
    expect((await generate(p('LOC {LOC}'), { rules: rulesFor(project({ subType: 'WEB' })) })).text).toBe('LOC ');
  });
  it('does not capture {Location} or {Code Location}', async () => {
    const pr = project({ location: 'Mumbai', codeLocation: 'repo/x' });
    expect((await generate(p('{Location}|{Code Location}|{LOC}'), { rules: rulesFor(pr) })).text).toBe('Mumbai|repo/x|125000');
  });
  it('is available for Template Mapping', () => {
    expect(resolveTemplateParameter('project.loc', project(), String)).toBe('125000');
  });
  it('validation: digits (grouped) or empty; letters rejected; on create and update', async () => {
    const base = { name: 'n', clientName: 'c', category: 'VAPT', subType: 'SCR', startDate: '2026-01-01' };
    const bad = async (loc: string) => (await validate(plainToInstance(UpdateProjectDto, { loc }))).some((e) => e.property === 'loc');
    expect(await bad('125000')).toBe(false);
    expect(await bad('1,25,000')).toBe(false);
    expect(await bad('')).toBe(false);
    expect(await bad('12k')).toBe(true);
    expect(await bad('1'.repeat(31))).toBe(true);
    expect((await validate(plainToInstance(CreateProjectDto, { ...base, loc: 'abc' }))).some((e) => e.property === 'loc')).toBe(true);
  });
});

const finding = (instances: string[], references = '') => ({
  id: 'f', findingType: 'VA', classification: 'SCR Finding', cvssScoreOverride: null, affectedInstances: instances,
  vulnerability: { name: 'F', severity: 'High', cvssScore: null, cvssVector: null, description: 'd', impact: 'i', remediation: 'r', references, cveId: null, cweId: null },
});
const row = (a: string, b: string) => `<w:tr><w:tc><w:p><w:r><w:t>${a}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${b}</w:t></w:r></w:p></w:tc></w:tr>`;
const findingTable = (label: string, placeholder: string) =>
  `<w:tbl>${row('{Vulnerability Name}', '{CVE/CWE}')}${row(label, placeholder)}${row('D', '{Description}')}${row('R', '{Remediation}')}</w:tbl>`;

describe('Affected Instances: one per line', () => {
  const instances = ['a.java:10', 'b.java:20, with comma', 'c.java:30'];

  it.each(['SCR', 'WEB', 'API', 'MOBILE', 'THICK_CLIENT'])('%s: every instance on its own line (real line breaks), in order, none split', async (subType) => {
    const { doc } = await generate(findingTable('Affected', '{Affected Instances}'), { findings: [svc.toFindingData(finding(instances), 1, [], undefined, subType)] });
    const cell = (Array.from(doc.getElementsByTagNameNS(W, 'tc')) as any[]).find((c) => c.textContent.includes('a.java'));
    expect(cell.getElementsByTagNameNS(W, 'br')).toHaveLength(2);
    const texts = (Array.from(cell.getElementsByTagNameNS(W, 't')) as any[]).map((t) => t.textContent);
    expect(texts).toEqual(instances);
  });

  it('a Network report keeps its existing form; all instances stay in the data', () => {
    expect(svc.toFindingData(finding(instances), 1, [], undefined, 'NETWORK').affectedInstances).toBe(instances.join('\n'));
    expect(svc.toFindingData(finding(instances), 1, [], undefined, 'SCR').affectedInstances.split(LINE_SEP)).toEqual(instances);
  });

  it('a grouped import with many instances keeps every one', () => {
    const many = Array.from({ length: 500 }, (_, i) => `host-${i}:443`);
    expect(svc.toFindingData(finding(many), 1, [], undefined, 'WEB').affectedInstances.split(LINE_SEP)).toEqual(many);
  });
});

describe('SCR references are limited to 20', () => {
  const refs = (n: number) => Array.from({ length: n }, (_, i) => `[${i + 1}] Title ${i + 1}, Author, https://example.com/${i + 1}`);
  const lines = (s: string) => (s ? s.split(LINE_SEP) : []);

  it.each([[0, 0], [1, 1], [19, 19], [20, 20], [21, 20], [60, 20]])('%i references -> %i printed', (n, shown) => {
    expect(lines(limitScrReferences(refs(n).join('\n')))).toHaveLength(shown);
  });

  it('keeps the first 20 in their order, each entry whole (long text and URLs untouched)', () => {
    const long = `[1] ${'very long description '.repeat(50)}, https://example.com/${'a'.repeat(400)}`;
    const input = [long, ...refs(30).slice(1)];
    const out = lines(limitScrReferences(input.join('\n')));
    expect(out).toEqual(input.slice(0, SCR_MAX_REFERENCES));
    expect(out[0]).toBe(long);
  });

  it('repeated references are kept as the existing logic keeps them (no new de-duplication)', () => {
    expect(lines(limitScrReferences(['[1] Same', '[2] Same', '[3] Same'].join('\n')))).toHaveLength(3);
  });

  it('applies to SCR reports only, and never changes what is stored', () => {
    const stored = refs(30).join('\n');
    const f = finding([], stored);
    expect(lines(svc.toFindingData(f, 1, [], undefined, 'SCR').references)).toHaveLength(20);
    expect(svc.toFindingData({ ...f, classification: null, findingType: 'PT' }, 1, [], undefined, 'WEB').references).toBe(stored);
    expect(f.vulnerability.references).toBe(stored);
  });

  it('prints at most 20 entries in the generated document', async () => {
    const { text } = await generate(findingTable('Ref', '{Reference}'), { findings: [svc.toFindingData(finding([], refs(30).join('\n')), 1, [], undefined, 'SCR')] });
    expect(text.match(/\[\d+\] Title/g)).toHaveLength(20);
    expect(text).toContain('[20] Title 20');
    expect(text).not.toContain('[21] Title 21');
  });
});

describe('Table of Contents', () => {
  const field = (instr: string, inner: string) =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${inner}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const entry = (level: number, title: string, bm: string, page: string) =>
    `<w:p><w:pPr><w:pStyle w:val="TOC${level}"/></w:pPr><w:hyperlink w:anchor="${bm}" w:history="1"><w:r><w:t>${title}</w:t></w:r><w:r><w:tab/></w:r>${field(`PAGEREF ${bm} \\h`, `<w:r><w:t>${page}</w:t></w:r>`)}</w:hyperlink></w:p>`;
  const heading = (level: number, title: string, bm?: string, id = 1) =>
    `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr>${bm ? `<w:bookmarkStart w:id="${id}" w:name="${bm}"/>` : ''}<w:r><w:t>${title}</w:t></w:r>${bm ? `<w:bookmarkEnd w:id="${id}"/>` : ''}</w:p>`;
  // Same shape as the real templates: the first entry carries the TOC field's begin/separate, the last paragraph its end.
  const toc = (entries: string[]) => {
    const first = entries[0].replace('</w:pPr>', '</w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>');
    return first + entries.slice(1).join('') + '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
  };
  const fullToc = () => toc([entry(1, 'Introduction', '_Toc1', '3'), entry(1, 'Network Testing', '_Toc2', '5'), entry(2, 'Port Results', '_Toc3', '6'), entry(1, 'Conclusion', '_Toc4', '9')]);
  const sections = (middle: string) => heading(1, 'Introduction', '_Toc1', 1) + middle + heading(1, 'Conclusion', '_Toc4', 4);
  const networkBlock = p('{#network}') + heading(1, 'Network Testing', '_Toc2', 2) + heading(2, 'Port Results', '_Toc3', 3) + p('{/network}');
  const entryTexts = (d: any) =>
    (Array.from(d.getElementsByTagNameNS(W, 'p')) as any[])
      .filter((x) => /<w:pStyle w:val="TOC\d"/.test(new XMLSerializer().serializeToString(x)) && x.getElementsByTagNameNS(W, 'hyperlink').length)
      .map((x) => x.getElementsByTagNameNS(W, 'hyperlink').item(0).getElementsByTagNameNS(W, 't').item(0).textContent);
  const balanced = (xml: string) => [...xml.matchAll(/fldCharType="begin"/g)].length === [...xml.matchAll(/fldCharType="end"/g)].length;

  it('drops the entries of a section removed by a conditional block, keeps the rest in order', async () => {
    const body = fullToc() + sections(networkBlock);
    expect(entryTexts((await generate(body, { options: { projectSubType: 'WEB' } })).doc)).toEqual(['Introduction', 'Conclusion']);
    expect(entryTexts((await generate(body, { options: { projectSubType: 'NETWORK' } })).doc)).toEqual(['Introduction', 'Network Testing', 'Port Results', 'Conclusion']);
  });

  it("keeps the field structure balanced, marks fields for recalculation, and keeps the template's entries", async () => {
    const { xml } = await generate(fullToc() + sections(networkBlock), { options: { projectSubType: 'WEB' } });
    expect(balanced(xml)).toBe(true);
    expect(xml).toMatch(/<w:instrText[^>]*> TOC /);
    expect(xml).toContain('w:dirty="true"');
    expect(xml).toContain('<w:pStyle w:val="TOC1"/>');
  });

  it('when the FIRST entry is the excluded one, the TOC field itself survives', async () => {
    const body = toc([entry(1, 'Network Testing', '_Toc2', '5'), entry(1, 'Conclusion', '_Toc4', '9')]) + p('{#network}') + heading(1, 'Network Testing', '_Toc2', 2) + p('{/network}') + heading(1, 'Conclusion', '_Toc4', 4);
    const { xml, doc } = await generate(body, { options: { projectSubType: 'WEB' } });
    expect(entryTexts(doc)).toEqual(['Conclusion']);
    expect(xml).toMatch(/<w:instrText[^>]*> TOC /);
    expect(balanced(xml)).toBe(true);
  });

  it('adds an entry (same level, document order, with a bookmark) for a heading the TOC does not list', async () => {
    const body = fullToc() + heading(1, 'Introduction', '_Toc1', 1) + heading(1, 'Network Testing', '_Toc2', 2) + heading(2, 'Port Results', '_Toc3', 3) + heading(1, 'Brand New Section') + heading(1, 'Conclusion', '_Toc4', 4);
    const { doc, xml } = await generate(body, { options: { projectSubType: 'NETWORK' } });
    expect(entryTexts(doc)).toEqual(['Introduction', 'Network Testing', 'Port Results', 'Brand New Section', 'Conclusion']);
    const added = (Array.from(doc.getElementsByTagNameNS(W, 'hyperlink')) as any[]).find((h) => h.textContent.includes('Brand New'));
    const anchor = added.getAttributeNS(W, 'anchor');
    expect(xml).toContain(`w:name="${anchor}"`);
    expect(xml).toContain(`PAGEREF ${anchor}`);
    expect(balanced(xml)).toBe(true);
  });

  it('a document without a TOC is left alone', async () => {
    expect((await generate(heading(1, 'Only', '_Toc1'), { options: { projectSubType: 'WEB' } })).text).toBe('Only');
  });
});
