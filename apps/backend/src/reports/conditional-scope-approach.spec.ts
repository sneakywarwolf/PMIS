import { DOMParser } from '@xmldom/xmldom';
import { DocxManipulatorService } from './docx-manipulator.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('jszip');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const split = (...parts: string[]) => `<w:p>${parts.map((t, i) => `<w:r><w:rPr>${i % 2 ? '<w:b/>' : ''}</w:rPr><w:t>${t}</w:t></w:r>`).join('')}</w:p>`;

async function render(body: string, opts: { scopeExposure?: string | null; testingApproach?: string | null; subType?: string }) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  const out = await new DocxManipulatorService().generateReport(await zip.generateAsync({ type: 'nodebuffer' }), [], [], [], undefined, undefined, [], [], [], undefined,
    { projectCategory: 'VAPT', projectSubType: opts.subType ?? 'WEB', ...opts });
  const xml = await (await JSZip.loadAsync(out)).file('word/document.xml').async('text');
  return Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagNameNS(W, 'p')).map((x) => x.textContent).join('|');
}

const body = [p('intro'), p('{#internal}'), p('in-text'), p('{/internal}'), p('{#external}'), p('ex-text'), p('{/external}'),
  p('{#blackbox}'), p('bb-text'), p('{/blackbox}'), p('{#greybox}'), p('gb-text'), p('{/greybox}'), p('outro')].join('');

describe('Scope Exposure / Testing Approach conditional blocks', () => {
  it.each([
    ['Internal', 'Black Box', ['in-text', 'bb-text']],
    ['External', 'Grey Box', ['ex-text', 'gb-text']],
    ['Internal', 'White Box', ['in-text']],
    [null, null, []], // nothing is assumed when the value is missing
    ['Internal, External', 'Black Box/Grey Box', ['in-text', 'ex-text', 'bb-text', 'gb-text']],
  ] as [string | null, string | null, string[]][])('exposure %s + approach %s keeps %j', async (scopeExposure, testingApproach, kept) => {
    const text = await render(body, { scopeExposure, testingApproach });
    for (const k of ['in-text', 'ex-text', 'bb-text', 'gb-text']) expect(text.includes(k)).toBe(kept.includes(k));
    expect(text).toContain('intro');
    expect(text).toContain('outro');
    expect(text).not.toMatch(/\{[#/]/);
  });

  it('handles inline blocks split across runs, repeats and table cells', async () => {
    const cell = `<w:tbl><w:tr><w:tc>${split('{#ext', 'ernal}ex-cell{/exter', 'nal}')}</w:tc><w:tc>${p('{#Internal}in-cell{/Internal}')}</w:tc></w:tr></w:tbl>`;
    const text = await render([split('A {#blackb', 'ox}bb-one{/blackbox} B {#blackbox}bb-two{/blackbox} {#greybox}gb{/greybox}'), cell, p('end')].join(''), { scopeExposure: 'External', testingApproach: 'Black Box' });
    expect(text).toContain('A bb-one B bb-two');
    expect(text).toContain('ex-cell');
    expect(text).not.toMatch(/gb|in-cell|\{/);
  });

  it('is independent per call (no state left from a previous project)', async () => {
    expect(await render(body, { scopeExposure: 'Internal' })).toContain('in-text');
    expect(await render(body, { scopeExposure: 'External' })).not.toContain('in-text');
  });

  it('leaves VA/PT and platform blocks working alongside', async () => {
    const text = await render([p('{#web}'), p('web-text'), p('{/web}'), p('{#internal}'), p('in-text'), p('{/internal}')].join(''), { scopeExposure: 'Internal', subType: 'WEB' });
    expect(text).toContain('web-text');
    expect(text).toContain('in-text');
  });

  it('a closer typed as a second opener is a template error that says so', async () => {
    await expect(render([p('{#blackbox}'), p('bb-text'), p('{#blackbox}')].join(''), { testingApproach: 'Black Box' })).rejects.toThrow(/opened 2 times and never closed.*\{\/BLACKBOX\}/);
  });
});
