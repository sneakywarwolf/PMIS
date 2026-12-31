import { Test } from '@nestjs/testing';
import { ProjectPurgeService } from './project-purge.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../reports/storage.service';

describe('ProjectPurgeService.purgeProject', () => {
  let service: ProjectPurgeService;
  let prisma: { project: { delete: jest.Mock }; pocStep: { findMany: jest.Mock }; finding: { findMany: jest.Mock } };
  let storage: { deleteFile: jest.Mock };

  beforeEach(async () => {
    prisma = { project: { delete: jest.fn() }, pocStep: { findMany: jest.fn().mockResolvedValue([]) }, finding: { findMany: jest.fn().mockResolvedValue([]) } };
    storage = { deleteFile: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        ProjectPurgeService,
        { provide: PrismaService, useValue: prisma },
        { provide: StorageService, useValue: storage },
      ],
    }).compile();
    service = moduleRef.get(ProjectPurgeService);
  });

  it('also deletes Site Map upload files kept after a failed import', async () => {
    await service.purgeProject({ id: 'p1', reportDocxPath: null, reportPdfPath: null, reportGenerations: [], findings: [], siteMapImports: [{ storageKey: 'site-map-imports/p1/i1.csv' }, { storageKey: null }] });
    expect(storage.deleteFile).toHaveBeenCalledWith('site-map-imports/p1/i1.csv');
    expect(storage.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('also deletes the uploaded ASV scan', async () => {
    await service.purgeProject({ id: 'p1', reportDocxPath: null, reportPdfPath: null, asvScanPath: 'asv-scans/p1/s.csv', reportGenerations: [], findings: [] });
    expect(storage.deleteFile).toHaveBeenCalledWith('asv-scans/p1/s.csv');
  });

  it('deletes every associated stored file, then the project row, and reports the count', async () => {
    const project = {
      id: 'p1',
      reportDocxPath: 'report.docx',
      reportPdfPath: null,
      reportGenerations: [{ docxPath: 'gen1.docx', pdfPath: 'gen1.pdf' }],
      findings: [{ evidencePaths: ['ev1.png'], pocSteps: [{ imagePath: 'poc1.png' }, { imagePath: null }] }],
    };

    const result = await service.purgeProject(project);

    expect(storage.deleteFile).toHaveBeenCalledWith('report.docx');
    expect(storage.deleteFile).toHaveBeenCalledWith('gen1.docx');
    expect(storage.deleteFile).toHaveBeenCalledWith('gen1.pdf');
    expect(storage.deleteFile).toHaveBeenCalledWith('ev1.png');
    expect(storage.deleteFile).toHaveBeenCalledWith('poc1.png');
    expect(storage.deleteFile).toHaveBeenCalledTimes(5);
    expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(result.filesDeleted).toBe(5);
  });

  it('also deletes every further PoC of a step that has several', async () => {
    const project = {
      id: 'p1',
      reportDocxPath: null,
      reportPdfPath: null,
      reportGenerations: [],
      findings: [{ evidencePaths: [], pocSteps: [{ imagePath: 'a.png', extraImagePaths: ['b.png', 'c.png'] }] }],
    };

    const result = await service.purgeProject(project);

    expect(storage.deleteFile.mock.calls.map((c) => c[0])).toEqual(['a.png', 'b.png', 'c.png']);
    expect(result.filesDeleted).toBe(3);
  });

  it('continues deleting the project even if a file delete throws', async () => {
    storage.deleteFile.mockRejectedValueOnce(new Error('storage unreachable'));
    const project = {
      id: 'p1',
      reportDocxPath: 'report.docx',
      reportPdfPath: null,
      reportGenerations: [],
      findings: [],
    };

    await expect(service.purgeProject(project)).resolves.toEqual({ filesDeleted: 1 });
    expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
  });
});

describe('ProjectPurgeService: a file another project also points at', () => {
  it('is kept, and everything else is deleted', async () => {
    const prisma: any = {
      project: { delete: jest.fn() },
      pocStep: { findMany: jest.fn().mockResolvedValue([{ imagePath: 'other-first.png', extraImagePaths: ['shared-step.png'] }]) },
      finding: { findMany: jest.fn().mockResolvedValue([{ evidencePaths: ['shared-evidence.png'] }]) },
    };
    const storage: any = { deleteFile: jest.fn() };
    const result = await new ProjectPurgeService(prisma, storage).purgeProject({
      id: 'p1', reportDocxPath: null, reportPdfPath: null, reportGenerations: [],
      findings: [{ evidencePaths: ['shared-evidence.png', 'own.png'], pocSteps: [{ imagePath: 'shared-step.png', extraImagePaths: [] }] }],
    });
    expect(storage.deleteFile.mock.calls).toEqual([['own.png']]);
    expect(result.filesDeleted).toBe(1);
    expect(prisma.finding.findMany.mock.calls[0][0].where.projectId).toEqual({ not: 'p1' });
  });
});
