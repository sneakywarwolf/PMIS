import JSZip from 'jszip';
import { classifyTemplatePath, conflictingPaths, readTemplateBundle } from './bulk-templates';
import { BulkTemplatesService } from './bulk-templates.service';

const zipOf = async (names: string[]) => {
  const zip = new JSZip();
  for (const n of names) zip.file(n, 'x');
  return zip.generateAsync({ type: 'nodebuffer' });
};

describe('bulk template upload', () => {
  it.each([
    ['VAPT_Web.docx', 'VAPT', ['WEB']],
    ['PCI-DSS Thick Client.docx', 'PCI', ['THICK_CLIENT']],
    ['NPCI API.docx', 'NPCI', ['API']],
    ['ASV/Quarterly.docx', 'ASV', ['NETWORK']],
    ['Cert-In/Mobile.docx', 'CERT_IN', ['MOBILE']],
    ['certin_secure code review.docx', 'CERT_IN', ['SCR']],
    ['VAPT/Web and API report.docx', 'VAPT', ['WEB', 'API']],
    ['PCI/VAPT Network.xlsx', 'VAPT', ['NETWORK']], // the file name wins over the folder
    ['VAPT/sheet.xlsx', 'VAPT', ['NETWORK']],
    ['PCI VAPT Web.docx', null, ['WEB']], // two compliance types: the user decides
    ['report.docx', null, []],
  ])('reads %s', (path, category, subTypes) => {
    expect(classifyTemplatePath(path)).toEqual({ category, subTypes });
  });

  // The team's naming convention: folders per compliance type and report kind, {placeholders} in the file names.
  const tail = '{Document Version}_{Report Date}_{Compliance Status}';
  const network = '{External&Internal}_{VAPT}_{Client-Name}_{Document Version}_{Quarter}_{Report Date}_{Compliance Status}';
  it.each([
    ['CERT-IN_2026_{External&Internal}_Network-{VAPT}_{Client-Name}_{Application-Name}_{Document-Version}_{Report-Date}_{Compliance Status}.docx', 'CERT_IN', ['NETWORK']],
    ['CERT-IN_2026_API_{Client-Name}_{Application-Name}_{Document-Version}_{Report-Date}_{Compliance Status}.docx', 'CERT_IN', ['API']],
    ['CERT-IN_2026_Mobile_{Client-Name}_{Application-Name}_{Document-Version}_{Report-Date}_{Compliance Status}.docx', 'CERT_IN', ['MOBILE']],
    ['CERT-IN_2026_Thick-Client_{Client-Name}_{Application-Name}_{Document-Version}_{Report-Date}_{Compliance Status}.docx', 'CERT_IN', ['THICK_CLIENT']],
    ['CERT-IN_2026_Web_{Client-Name}_{Application-Name}_{Document-Version}_{Report-Date}_{Compliance Status}.docx', 'CERT_IN', ['WEB']],
    [`PMIS-REPORTS_TEMPLATES/PCI_Template/PCI_Network-Report/${network}.docx`, 'PCI', ['NETWORK']],
    [`PMIS-REPORTS_TEMPLATES/PCI_Template/PCI_Network-Report/${network}.xlsx`, 'PCI', ['NETWORK']],
    [`PCI_Template/PCI_Appsec-Report/App-Security-Test_{Client-Name}-{Application-Name}_PCI-Thick-Client_${tail}.docx`, 'PCI', ['THICK_CLIENT']],
    [`PCI_Template/PCI_Appsec-Report/App-Security-Test_{Client-Name}-{Application-Name}_PCI-Web_${tail}.docx`, 'PCI', ['WEB']],
    [`PCI_Template/PCI_Appsec-Report/PCI_SCR-{Client-Name}_{Application Name}_${tail}.docx`, 'PCI', ['SCR']],
    [`VAPT_Template/VAPT_Appsec-Report/App-Security-Test_{Client-Name}_{Application-Name}_Mobile_${tail}.docx`, 'VAPT', ['MOBILE']],
    [`VAPT_Template/VAPT_Appsec-Report/SCR-{Client-Name}_{Application Name}_${tail}.docx`, 'VAPT', ['SCR']],
    [`VAPT_Template/VAPT_Appsec-Report/App-Security-Test_{Client-Name}_{Application-Name}_API_${tail}.docx`, 'VAPT', ['API']],
    [`VAPT_Template/VAPT_Network-Report/${network}.docx`, 'VAPT', ['NETWORK']],
  ])('follows the naming convention: %s', (path, category, subTypes) => {
    expect(classifyTemplatePath(path)).toEqual({ category, subTypes });
  });

  it('leaves Issue Log samples out', async () => {
    const sample = 'PCI_Appsec-Report/Issue-Log_{AppSec-Activity-Type}_{Client-Name}_v0.1_QX_YYYY-MM-DD_Non-Compliant.xlsx';
    const { entries, ignored } = await readTemplateBundle(await zipOf([sample, 'PCI_Web.docx']));
    expect(entries.map((e) => e.path)).toEqual(['PCI_Web.docx']);
    expect(ignored).toEqual([sample]);
  });

  it('lists templates only, ignoring system files', async () => {
    const { entries, ignored } = await readTemplateBundle(await zipOf(['VAPT/Web.docx', 'notes.txt', '__MACOSX/VAPT/._Web.docx', 'VAPT/~$Web.docx']));
    expect(entries.map((e) => [e.path, e.name, e.reportFormat])).toEqual([['VAPT/Web.docx', 'Web', 'WORD']]);
    expect(ignored).toEqual(['notes.txt']);
  });

  it('refuses a file that is not a zip, or holds no templates', async () => {
    await expect(readTemplateBundle(Buffer.from('nope'))).rejects.toThrow('not a readable');
    await expect(readTemplateBundle(await zipOf(['a.txt']))).rejects.toThrow('no .docx');
  });

  it('flags files that would replace each other', () => {
    const t = (path: string, subTypes: any[]) => ({ path, category: 'VAPT' as const, subTypes, reportFormat: 'WORD' as const });
    expect([...conflictingPaths([t('a', ['WEB']), t('b', ['WEB', 'API']), t('c', ['MOBILE'])])]).toEqual(['a', 'b']);
  });

  it('does not treat the ASV Executive and Technical templates as replacing each other', () => {
    const t = (path: string) => ({ path, category: 'ASV' as const, subTypes: ['NETWORK' as const], reportFormat: 'WORD' as const });
    expect([...conflictingPaths([t('ASV/Executive-Report.docx'), t('ASV/Technical-Report.docx')])]).toEqual([]);
  });

  const actor = { id: 'u', ipAddress: 'i', userAgent: 'a' };
  const options = { activate: true, effectiveFrom: new Date('2026-01-01') };

  it('activates only templates that pass validation, and one failure does not stop the rest', async () => {
    const reports = {
      uploadTemplate: jest.fn(async (file: any) => {
        if (file.originalname === 'bad.docx') throw new (require('@nestjs/common').BadRequestException)('broken');
        return { id: file.originalname, validation: { canActivate: file.originalname === 'good.docx', missingMandatory: ['POC Snapshot'] } };
      }),
      activateTemplate: jest.fn(),
    };
    const service = new BulkTemplatesService(reports as any);
    const pick = (path: string, subType: string) => ({ path, category: 'VAPT' as const, subTypes: [subType as any] });
    const { results } = await service.import(await zipOf(['good.docx', 'bad.docx', 'draft.docx']), [pick('bad.docx', 'WEB'), pick('draft.docx', 'API'), pick('good.docx', 'SCR')], options, actor);
    expect(results.map((r) => r.status)).toEqual(['failed', 'uploaded', 'activated']);
    expect(results[1].message).toContain('POC Snapshot');
    expect(reports.activateTemplate).toHaveBeenCalledTimes(1);
  });

  it('refuses to activate two templates for the same type, before uploading anything', async () => {
    const reports = { uploadTemplate: jest.fn(), activateTemplate: jest.fn() };
    const service = new BulkTemplatesService(reports as any);
    const pick = (path: string) => ({ path, category: 'VAPT' as const, subTypes: ['WEB' as const] });
    await expect(service.import(await zipOf(['a.docx', 'b.docx']), [pick('a.docx'), pick('b.docx')], options, actor)).rejects.toThrow('replace each other');
    expect(reports.uploadTemplate).not.toHaveBeenCalled();
  });

  it('a file held back stays a draft, and does not count as a clash', async () => {
    const pick = (path: string) => ({ path, category: 'VAPT' as const, subTypes: ['WEB' as const] });
    const reports = { uploadTemplate: jest.fn().mockResolvedValue({ id: 't', validation: { canActivate: true } }), activateTemplate: jest.fn() };
    const service = new BulkTemplatesService(reports as any);
    const { results } = await service.import(await zipOf(['a.docx', 'b.docx']), [pick('a.docx'), { ...pick('b.docx'), activate: false }], options, actor);
    expect(results.map((r) => r.status)).toEqual(['activated', 'uploaded']);
    expect(reports.activateTemplate).toHaveBeenCalledTimes(1);
  });
});

describe('bulk import progress', () => {
  it('counts each template as it is finished, for the user who started it only', async () => {
    const id = '3f2b8c1a-0000-4000-8000-000000000001';
    const seen: unknown[] = [];
    let service: BulkTemplatesService;
    const reports = {
      uploadTemplate: jest.fn(async () => {
        seen.push({ ...service.progress('u1', id) });
        if (seen.length === 2) throw new Error('broken template');
        return { id: 't' };
      }),
    };
    service = new BulkTemplatesService(reports as any);
    const zip = await zipOf(['VAPT/API.docx', 'VAPT/Web.docx']);
    const selections = [
      { path: 'VAPT/API.docx', category: 'VAPT', subTypes: ['API'] },
      { path: 'VAPT/Web.docx', category: 'VAPT', subTypes: ['WEB'] },
    ] as any;
    expect(service.progress('u1', id)).toBeNull();
    await service.import(zip, selections, { activate: false, effectiveFrom: new Date() }, { id: 'u1', ipAddress: 'x', userAgent: 'y' }, id);
    expect(seen).toEqual([{ total: 2, done: 0, current: 'VAPT/API.docx' }, { total: 2, done: 1, current: 'VAPT/Web.docx' }]);
    // A template that fails counts as dealt with, and the finished state can still be read.
    expect(service.progress('u1', id)).toEqual({ total: 2, done: 2, current: null });
    expect(service.progress('someone-else', id)).toBeNull();
  });
});
