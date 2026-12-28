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
});
