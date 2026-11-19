import { DOMParser } from '@xmldom/xmldom';
import { DocxManipulatorService } from './docx-manipulator.service';

const JSZip = require('jszip');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const runs = (a: string[]) => `<w:p>${a.map((t) => `<w:r><w:t>${t}</w:t></w:r>`).join('')}</w:p>`;
const tbl = (c: string) => `<w:tbl><w:tr><w:tc>${c}</w:tc></w:tr></w:tbl>`;
const NS = `xmlns:w="${W}"`;
const texts = (xml: string) => Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagNameNS(W, 'p')).map((x) => x.textContent).join('|');

// One service instance for the whole file: sequential generations must not share state.
const svc = new DocxManipulatorService();
async function render(body: string, subType: string | null, activityType: string | null = null, category = 'CERT_IN') {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`);
  zip.file('word/header1.xml', `<?xml version="1.0"?><w:hdr ${NS}>${p('{#network}')}${p('HDR-net')}${p('{/network}')}${p('{#web}')}${p('HDR-web')}${p('{/web}')}</w:hdr>`);
  const out = await svc.generateReport(await zip.generateAsync({ type: 'nodebuffer' }), [], [], [], undefined, undefined, [], [], [], undefined,
    { projectCategory: category, projectSubType: subType, activityType });
  const z = await JSZip.loadAsync(out);
  return { doc: texts(await z.file('word/document.xml').async('text')), hdr: texts(await z.file('word/header1.xml').async('text')) };
}

const block = (k: string, inner = p(`${k}-text`)) => p(`{#${k}}`) + inner + p(`{/${k}}`);
const all = ['network', 'web', 'mobile', 'tc', 'SCR'].map((k) => block(k)).join('');

describe('platform conditional blocks: regression', () => {
  it('Network report then Web report from the same template, same service: each has only its own content', async () => {
    const net = await render(all, 'NETWORK');
    const web = await render(all, 'WEB');
    const net2 = await render(all, 'NETWORK');
    expect(net.doc).toBe('network-text');
    expect(web.doc).toBe('web-text');
    expect(net2.doc).toBe('network-text');
    expect(net.hdr).toBe('HDR-net');
    expect(web.hdr).toBe('HDR-web');
  });

  it('API keeps web, drops network', async () => {
    expect((await render(all, 'API')).doc).toBe('web-text');
  });

  it.each([null, '', 'BOGUS'])('missing/unsupported platform %j keeps no platform block', async (sub) => {
    const r = await render(all, sub);
    expect(r.doc).toBe('');
    expect(r.hdr).toBe('');
  });

  it.each(['CERT_IN', 'PCI', 'VAPT'])('%s compliance type does not change platform blocks', async (c) => {
    expect((await render(all, 'WEB', null, c)).doc).toBe('web-text');
  });

  it('inline blocks, including markers split across runs, in a paragraph', async () => {
    const body = runs(['Scan ', '{#net', 'work}', 'NETONLY ', '{/ne', 'twork}', '{#web}', 'WEBONLY', '{/web}', ' done']);
    expect((await render(body, 'WEB')).doc).toBe('Scan WEBONLY done');
    expect((await render(body, 'NETWORK')).doc).toBe('Scan NETONLY  done');
  });

  it('inline block that empties a table cell keeps the cell valid', async () => {
    const out = await render(tbl(p('{#network}x{/network}')) + p('after'), 'WEB');
    expect(out.doc).toBe('|after');
  });

  it('blocks around and inside tables, several in one document', async () => {
    const body = p('a') + block('network', tbl(p('net-cell'))) + block('web', tbl(p('web-cell'))) + p('b');
    expect((await render(body, 'WEB')).doc).toBe('a|web-cell|b');
    expect((await render(body, 'NETWORK')).doc).toBe('a|net-cell|b');
  });

  it.each([
    ['VA', 'va-text'],
    ['PT', 'pt-text'],
    ['VAPT', 'va-text|pt-text'],
  ])('Network %s activity: VA/PT blocks follow the activity type', async (act, expected) => {
    const body = block('VA', p('va-text')) + block('PT', p('pt-text'));
    expect((await render(body, 'NETWORK', act)).doc).toBe(expected);
  });
});

describe('conditional blocks: markers sharing a paragraph or spanning containers', () => {
  const tc = (...c: string[]) => `<w:tc>${c.join('')}</w:tc>`;
  const tr = (...c: string[]) => `<w:tr>${c.join('')}</w:tr>`;
  const T = (...r: string[]) => `<w:tbl>${r.join('')}</w:tbl>`;
  const cases: [string, string, string, string][] = [
    // name, body, expected when kept (NETWORK), expected when dropped (WEB)
    ['marker with trailing text', p('{#network}keep') + p('mid') + p('{/network}') + p('end'), 'keep|mid|end', 'end'],
    ['closer with trailing text', p('{#network}') + p('mid') + p('{/network} tail') + p('end'), 'mid| tail|end', ' tail|end'],
    ['opener and closer in two cells', T(tr(tc(p('{#network}Hello')), tc(p('World{/network}')))) + p('end'), 'Hello|World|end', 'end'],
    ['marker table rows', T(tr(tc(p('{#network}'))), tr(tc(p('row'))), tr(tc(p('{/network}')))) + p('end'), 'row|end', 'end'],
    ['opener in a cell, closer in the body', T(tr(tc(p('{#network}'), p('x')))) + p('y') + p('{/network}') + p('end'), 'x|y|end', 'end'],
    ['markers split across formatted runs', `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{#net</w:t></w:r><w:r><w:t>work} bold</w:t></w:r></w:p>` + p('mid') + runs(['{/netw', 'ork}']) + p('end'), ' bold|mid|end', 'end'],
  ];
  it.each(cases)('%s', async (_n, body, kept, dropped) => {
    expect((await render(body, 'NETWORK')).doc).toBe(kept);
    expect((await render(body, 'WEB')).doc).toBe(dropped);
  });

  it('keeps the formatting of kept text and removes a row emptied by the exclusion', async () => {
    const xml = T(tr(tc(p('{#network}'))), tr(tc(p('row'))), tr(tc(p('{/network}')))) + `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{#network}bold{/network}</w:t></w:r></w:p>`;
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${NS}><w:body>${xml}</w:body></w:document>`);
    const out = await svc.generateReport(await zip.generateAsync({ type: 'nodebuffer' }), [], [], [], undefined, undefined, [], [], [], undefined, { projectSubType: 'NETWORK' });
    const x: string = await (await JSZip.loadAsync(out)).file('word/document.xml').async('text');
    expect(x).toContain('<w:rPr><w:b/></w:rPr>');
    expect((x.match(/<w:tr[ >]/g) || []).length).toBe(1);
  });

  it.each([['VA', 'VA'], ['PT', 'PT'], ['VA', 'PT']])('{#%s} with the activity %s and a marker sharing its paragraph', async (kind, activity) => {
    const body = p(`{#${kind}}in`) + p('{/' + kind + '}') + p('end');
    const r = await render(body, 'NETWORK', activity);
    expect(r.doc).toBe(kind === activity ? 'in|end' : 'end');
  });
});

describe('conditional blocks: malformed markers are a clear template error', () => {
  it('a backslash closer (typo) is named, not left in the report', async () => {
    await expect(render(p('{#network}') + p('x') + p('{\\network}'), 'NETWORK')).rejects.toThrow(/\{\\network\} near .* is not a valid marker/);
  });
  it('lists every unpaired marker with its surrounding text', async () => {
    await expect(render(p('{#network}Automated tests') + p('{#web}') + p('{/web}'), 'NETWORK')).rejects.toThrow(/\{#NETWORK\} near "\{#network\}Automated tests" has no closing/);
  });
});
