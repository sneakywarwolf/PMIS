// One fixed set of actions over the HTTP API, run against both the desktop build and the Docker product. It returns what PMIS
// produced (template field mappings, Word report, Excel report, Issue Log) in a comparable form.
//   node test/scenario.mjs <apiBase> <outFile>      (ADMIN_PASSWORD in the environment)
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
// PMIS fills the yellow-highlighted cells of the table that names the three contacts.
const yellow = (t) => `<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>${t}</w:t></w:r>`;
const contactTable = () => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>${
  ['AVP', 'Team Lead', 'Tester'].map((role) => `<w:tr>${[`${role} Name`, 'Title', 'Contact Number', 'Email id']
    .map((c) => `<w:tc><w:p>${yellow(c)}</w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

const table = (rows) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>${
  rows.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

export async function wordTemplate() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  const body = [
    p('Report for {Client Name}'),
    p('Dates: {Start Date} to {End Date}; issued {Report Date}; version {Document Version}'),
    p('Owner: {Engagement Owner}'),
    p('{#internal}Internal scope.{/internal}{#external}External scope.{/external}'),
    p('{#AI}'), p('AI features were in scope.'), p('{/AI}'),
    table([['Vulnerability Name', 'Score Value'], ['{Vulnerability Name}', '{Score Value}']]),
    table([
      ['{Vulnerability Name}', 'CVE/CWE {CVE/CWE}'],
      ['Affected URL', '{Affected Instances}'],
      ['Description', '{Vulnerability Description}'],
      ['Remediation', '{Vulnerability Remediation}'],
      ['Reference', '{Reference Link}'],
      ['POC Reproduction Steps', '{Steps}'],
      ['POC Snapshot', '{POC Snapshot}'],
    ]),
  ].join('') + p('Contacts') + contactTable();
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function api(method, url, { json, form, raw } = {}) {
  const headers = { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
  if (json) headers['content-type'] = 'application/json';
  const res = await fetch(API + url, { method, headers, body: json ? JSON.stringify(json) : form });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
  }
  if (raw) return res;
  const text = await res.text();
  assert.ok(res.ok, `${method} ${url} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}


async function excelTemplate() {
  const zip = new JSZip();
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const head = '<?xml version="1.0" encoding="UTF-8"?>';
  const cell = (ref, v) => `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
  zip.file('[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
  zip.file('_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `${head}<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Findings" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file('xl/worksheets/sheet1.xml', `${head}<worksheet xmlns="${ns}"><sheetData><row r="1">${cell('A1', 'Client: {Client Name}')}</row><row r="2">${cell('A2', 'Vulnerability')}${cell('B2', 'Severity')}</row><row r="3">${cell('A3', '{Vulnerability Name}')}${cell('B3', '{Severity}')}</row></sheetData></worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpq8gAAAABJRU5ErkJggg==', 'base64');

/** Zip entries by name: XML as text with generated ids and file timestamps blanked, anything else as a hash. */
async function contents(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const out = {};
  for (const name of Object.keys(zip.files).sort()) {
    if (zip.files[name].dir) continue;
    out[name] = /\.(xml|rels)$/.test(name)
      ? (await zip.files[name].async('string'))
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'UUID')
        // Drawing ids are random in every generation.
        .replace(/(<wp:docPr id=")\d+/g, '$1')
        .replace(/(<dcterms:(created|modified)[^>]*>)[^<]*/g, '$1')
      : createHash('sha256').update(await zip.files[name].async('nodebuffer')).digest('hex');
  }
  return out;
}

/** A day as PMIS may print it in a report or a file name. */
const written = (day) => [
  `${String(day.getUTCDate()).padStart(2, '0')}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${day.getUTCFullYear()}`,
  day.toISOString().slice(0, 10),
  day.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: '2-digit', year: 'numeric' }),
];

/**
 * The result with the day it was made masked. Reports carry their issue date, and the runs that are compared happen on
 * separate machines at separate times: one of them after midnight is not a difference in what PMIS produces.
 */
export function withoutRunDay(result, ...days) {
  let text = JSON.stringify(result);
  for (const form of new Set(days.flatMap(written))) text = text.split(form).join('{RUN-DAY}');
  return JSON.parse(text);
}

export async function runScenario(API, adminPassword) {
  const started = new Date();
  const cookies = new Map();
  async function api(method, url, { json, form, raw } = {}) {
    const headers = { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (json) headers['content-type'] = 'application/json';
    const res = await fetch(API + url, { method, headers, body: json ? JSON.stringify(json) : form });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    if (raw) return res;
    const text = await res.text();
    assert.ok(res.ok, `${method} ${url} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  await api('POST', '/auth/login', { json: { username: 'admin', password: adminPassword } });
  await api('POST', '/auth/change-password', { json: { currentPassword: adminPassword, newPassword: `Zz9!${randomBytes(32).toString('hex')}`.slice(0, 32) } });

  async function template(file, fileName, fields) {
    const form = new FormData();
    form.set('file', new Blob([file]), fileName);
    for (const [k, v] of Object.entries({ name: fileName, category: 'VAPT', effectiveFrom: '2026-01-01', ...fields })) form.set(k, v);
    const uploaded = await api('POST', '/reports/templates', { form });
    return uploaded.template?.id ?? uploaded.id;
  }

  // Template mapping: map a placeholder PMIS does not know by name to an application parameter, then activate.
  const wordId = await template(await wordTemplate(), 'parity template.docx', { subType: 'WEB' });
  const fields = await api('GET', `/reports/templates/${wordId}/fields`);
  const list = Array.isArray(fields) ? fields : fields.fields;
  const custom = list.find((f) => /engagement/i.test(f.name));
  assert.ok(custom, 'custom placeholder not extracted');
  await api('PUT', `/reports/templates/fields/${custom.id}`, { json: { mappedParameter: 'project.clientName' } });
  await api('PUT', `/reports/templates/${wordId}/activate`);
  const mapping = (await api('GET', `/reports/templates/${wordId}/fields`));
  const excelId = await template(await excelTemplate(), 'parity template.xlsx', { subType: 'NETWORK', reportFormat: 'EXCEL' });
  await api('PUT', `/reports/templates/${excelId}/activate`);

  async function project(subType, extra = {}) {
    const created = await api('POST', '/projects', { json: {
      name: `Parity ${subType}`, clientName: 'Parity Client', startDate: '2026-01-05', endDate: '2026-01-09',
      complianceType: 'VAPT', category: 'VAPT', subType, ...extra,
    } });
    // Two severities, added lowest first, so a difference in report ordering shows up.
    for (const [name, severity] of [['Parity Low Finding', 'Low'], ['Parity High Finding', 'High']]) {
      const { finding } = await api('POST', '/findings/manual', { json: {
        projectId: created.id, name, severity, description: 'Description', impact: 'Impact', remediation: 'Remediation',
        references: 'https://example.com', affectedInstances: ['https://example.com/a', 'https://example.com/b'], syncVulnDb: false,
      } });
      const image = new FormData();
      image.set('file', new Blob([PNG], { type: 'image/png' }), 'proof.png');
      const { path: imagePath } = await api('POST', '/findings/upload-poc-image', { form: image });
      await api('POST', `/findings/${finding.id}/poc-steps`, { json: { stepNo: 1, description: `Steps for ${name}`, imagePath } });
    }
    return created;
  }

  async function report(projectId, reportFormat) {
    const queued = await api('POST', '/reports/generate', { json: { projectId, reportFormat } });
    let status;
    for (let i = 0; i < 60; i++) {
      status = await api('GET', `/reports/generate/${queued.reportId}/status`);
      if (status.status !== 'PENDING') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.equal(status.status, 'COMPLETED', status.error ?? 'still pending');
    const download = await api('GET', status.docxUrl.replace(/^\/api/, ''), { raw: true });
    assert.equal(download.status, 200);
    return { fileName: status.fileName, parts: await contents(Buffer.from(await download.arrayBuffer())) };
  }

  const web = await project('WEB', { aiFeatures: true });
  const network = await project('NETWORK');
  const word = await report(web.id, 'WORD');
  const xml = word.parts['word/document.xml'];
  for (const expected of [/AI features were in scope/, /Parity Client/, /Parity High Finding/, /Steps for Parity Low Finding/, /Owner: /]) assert.match(xml, expected);
  assert.deepEqual(xml.match(/\{[#/A-Za-z][^}<]{0,60}\}/g) ?? [], [], 'placeholders were left in the Word report');
  // Bulk upload: preview a .zip, then import and activate what it holds.
  const bundle = new JSZip();
  bundle.file('PCI/Web.docx', await wordTemplate());
  bundle.file('NPCI API.docx', await wordTemplate());
  const zipForm = async (url, fields) => {
    const form = new FormData();
    form.set('file', new Blob([await bundle.generateAsync({ type: 'nodebuffer' })]), 'templates.zip');
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return api('POST', url, { form });
  };
  const preview = await zipForm('/reports/templates/bulk/preview', {});
  const items = preview.items.map(({ path, category, subTypes }) => ({ path, category, subTypes }));
  const imported = await zipForm('/reports/templates/bulk/import', { items: JSON.stringify(items), activate: 'true', effectiveFrom: '2026-01-01' });
  assert.deepEqual(imported.results.map((r) => r.status), ['activated', 'activated'], JSON.stringify(imported));

  const result = {
    bulk: { items, results: imported.results },
    templateFields: (Array.isArray(mapping) ? mapping : mapping.fields)
      .map((f) => ({ name: f.name, normalizedName: f.normalizedName, category: f.category, mappedParameter: f.mappedParameter }))
      .sort((a, b) => a.normalizedName.localeCompare(b.normalizedName)),
    word,
    excel: await report(network.id, 'EXCEL'),
    issueLog: await api('GET', `/reports/issue-log/${web.id}`),
  };
  // Both ends of the run, for one that itself passes midnight.
  return withoutRunDay(result, started, new Date());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [apiBase, outFile] = process.argv.slice(2);
  writeFileSync(outFile, JSON.stringify(await runScenario(apiBase, process.env.ADMIN_PASSWORD), null, 2));
  console.log(`Scenario written to ${outFile}`);
}
