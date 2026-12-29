import { DOMParser } from '@xmldom/xmldom';
import { DocxManipulatorService } from './docx-manipulator.service';

const JSZip = require('jszip');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const runs = (a: string[]) => `<w:p>${a.map((t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`).join('')}</w:p>`;
const cell = (c: string) => `<w:tc>${c}</w:tc>`;
const texts = (xml: string) => Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagNameNS(W, 'p')).map((x) => x.textContent).filter(Boolean).join('|');

const svc = new DocxManipulatorService();
async function render(body: string, subType: string, aiFeatures?: boolean) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  zip.file('word/header1.xml', `<?xml version="1.0"?><w:hdr xmlns:w="${W}">${p('{#AI}')}${p('HDR-ai')}${p('{/AI}')}</w:hdr>`);
  const out = await JSZip.loadAsync(await svc.generateReport(await zip.generateAsync({ type: 'nodebuffer' }), [], [], [], undefined, undefined, [], [], [], undefined,
    { projectSubType: subType, aiFeatures }));
  return { doc: texts(await out.file('word/document.xml').async('text')), hdr: texts(await out.file('word/header1.xml').async('text')) };
}

const block = p('before') + p('{#AI}') + p('AI-text') + p('{/AI}') + p('after');

describe('{#AI} conditional block', () => {
  it.each(['WEB', 'API', 'MOBILE', 'THICK_CLIENT'])('%s: kept when the project has AI features, markers gone', async (subType) => {
    expect(await render(block, subType, true)).toEqual({ doc: 'before|AI-text|after', hdr: 'HDR-ai' });
  });

  it.each([false, undefined])('removed, with its markers, when AI features are %j', async (ai) => {
    expect(await render(block, 'WEB', ai)).toEqual({ doc: 'before|after', hdr: '' });
  });

  it.each(['NETWORK', 'SCR'])('%s never prints it, whatever is stored', async (subType) => {
    expect(await render(block, subType, true)).toEqual({ doc: 'before|after', hdr: '' });
  });

  it('works inline, in any letter case, split across runs, and across table cells', async () => {
    const inline = runs(['Scope ', '{#a', 'i}', 'with AI ', '{/Ai}', 'done']);
    expect((await render(inline, 'WEB', true)).doc).toBe('Scope with AI done');
    expect((await render(inline, 'WEB', false)).doc).toBe('Scope done');
    const cells = `<w:tbl><w:tr>${cell(p('{#AI} model'))}${cell(p('prompts {/AI}'))}</w:tr></w:tbl>` + p('end');
    expect((await render(cells, 'API', true)).doc).toBe(' model|prompts |end');
    expect((await render(cells, 'API', false)).doc).toBe('end');
  });

  it('is left alone as a field, and a missing closing marker is reported like other blocks', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>${block}</w:body></w:document>`);
    const fields = await svc.extractPlaceholderFields(await zip.generateAsync({ type: 'nodebuffer' }));
    expect(JSON.stringify(fields)).not.toMatch(/"ai"/i);
    await expect(render(p('x {#AI} y'), 'WEB', true)).rejects.toThrow(/\{#AI\} near .* has no closing/);
  });
});
