import { DOMParser } from '@xmldom/xmldom';
import { DocxManipulatorService, FindingData } from './docx-manipulator.service';
import { DEFAULT_CLOSURE_REMARKS } from './reports.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('jszip');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const cell = (t: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${t}</w:t></w:r></w:p></w:tc>`;
const row = (...c: string[]) => `<w:tr>${c.map(cell).join('')}</w:tr>`;
const detail = `<w:tbl>${row('{S No}', '{Vulnerability Name}')}${row('Severity', '{Severity}')}${row('CVSS', '{CVSS Vector}')}${row('Description', '{Vulnerability Description}')}</w:tbl>`;

const finding = (name: string, closureRemarks?: string): FindingData => ({
  no: 1, title: name, severity: 'High', cvssScore: 5, cvssVector: 'v', description: `d-${name}`, impact: '', remediation: '', references: '',
  cveId: null, cweId: null, affectedInstances: '', authenticationType: null, vulnerabilityDependency: null, reportStatus: 'Open', pocSteps: [],
  ...(closureRemarks !== undefined && { closureRemarks }),
});

async function tables(findings: FindingData[]) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>${detail}${detail}</w:body></w:document>`);
  const out = await new DocxManipulatorService().generateReport(await zip.generateAsync({ type: 'nodebuffer' }), [], findings);
  const xml = await (await JSZip.loadAsync(out)).file('word/document.xml').async('text');
  return Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagNameNS(W, 'tbl')).map((t: any) => ({
    rows: Array.from(t.getElementsByTagNameNS(W, 'tr')).map((r: any) => Array.from(r.getElementsByTagNameNS(W, 'tc')).map((c: any) => c.textContent)),
    xml: new (require('@xmldom/xmldom').XMLSerializer)().serializeToString(t) as string,
  }));
}

describe('Closure Remarks row (Compliant projects)', () => {
  it('adds one final two-cell row per finding table, each with its own remark; formatting cloned from the table', async () => {
    const t = await tables([finding('A', DEFAULT_CLOSURE_REMARKS), finding('B', 'Patched in v2.1')]);
    expect(t).toHaveLength(2);
    expect(t[0].rows[t[0].rows.length - 1]).toEqual(['Closure Remarks', DEFAULT_CLOSURE_REMARKS]);
    expect(t[1].rows[t[1].rows.length - 1]).toEqual(['Closure Remarks', 'Patched in v2.1']);
    expect(t[0].rows).toHaveLength(5); // 4 template rows + exactly one
    expect(t[0].rows.flat().join()).not.toContain('Patched');
    expect(t[0].xml.match(/<w:jc w:val="center"\/>/g)!.length).toBe(10); // every row keeps the alignment...
    expect(t[0].xml.match(/<w:b\/>/g)!.length).toBe(10); // ...and bold of the template cells
  });

  it('adds nothing when the project is not Compliant (no closureRemarks on the finding)', async () => {
    const t = await tables([finding('A'), finding('B')]);
    expect(t.every((x) => x.rows.length === 4 && !x.rows.flat().includes('Closure Remarks'))).toBe(true);
  });

  it('default sentence is exactly the specified text', () => {
    expect(DEFAULT_CLOSURE_REMARKS).toBe('During revalidation this vulnerability was fixed hence marked as closed by default.');
  });
});
