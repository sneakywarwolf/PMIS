import { ConflictException } from '@nestjs/common';
import { SiteMapImportService } from './site-map-import.service';

const csv = (n: number) => 'Directory Name,File Name\n' + Array.from({ length: n }, (_, i) => `/d,F${i}`).join('\n');

function make(opts: { getFile?: () => Promise<Buffer>; active?: boolean } = {}) {
  const row: any = { id: 'i1', projectId: 'p1', uploadedById: 'u1', fileName: 'a.csv', storageKey: 'k', status: 'QUEUED', attempts: 0 };
  const projectUpdate = jest.fn();
  const importUpdates: any[] = [];
  const prisma: any = {
    siteMapImport: {
      findUnique: jest.fn(async () => row),
      update: jest.fn(async ({ data }: any) => { importUpdates.push(data); Object.assign(row, data); return row; }),
      findFirst: jest.fn(async () => (opts.active ? { id: 'other' } : null)),
      create: jest.fn(async () => ({ id: 'i2' })),
      delete: jest.fn(),
    },
    project: { update: projectUpdate },
    $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
  };
  const storage: any = { getFile: opts.getFile ?? (async () => Buffer.from(csv(6000))), deleteFile: jest.fn(async () => undefined), uploadFile: jest.fn() };
  const audit: any = { log: jest.fn(async () => undefined) };
  const projects: any = { assertSiteMapAccess: jest.fn(async () => ({})) };
  const queue: any = { add: jest.fn(), getJob: jest.fn() };
  return { svc: new SiteMapImportService(prisma, storage, audit, projects, queue), prisma, storage, projectUpdate, importUpdates, row, queue };
}

describe('SiteMapImportService.process', () => {
  it('replaces the project Site Map once, after the whole file is read, and removes the stored file', async () => {
    const t = make();
    await t.svc.process('i1');
    expect(t.projectUpdate).toHaveBeenCalledTimes(1);
    expect(t.projectUpdate.mock.calls[0][0].data.siteMap).toHaveLength(6000);
    expect(t.row.status).toBe('COMPLETED');
    expect(t.row.importedRows).toBe(6000);
    expect(t.storage.deleteFile).toHaveBeenCalledWith('k');
  });
  it('a failed import leaves the project Site Map untouched and keeps the file for a retry', async () => {
    const t = make({ getFile: async () => Buffer.from('Directory,File\na,b') });
    await t.svc.process('i1');
    expect(t.projectUpdate).not.toHaveBeenCalled();
    expect(t.row.status).toBe('FAILED');
    expect(t.row.error).toMatch(/Directory Name, File Name/);
    expect(t.storage.deleteFile).not.toHaveBeenCalled();
  });
  it('a repeated run of a completed import does nothing (no duplicate work)', async () => {
    const t = make();
    t.row.status = 'COMPLETED';
    await t.svc.process('i1');
    expect(t.projectUpdate).not.toHaveBeenCalled();
  });
  it('refuses a second upload while one is running for the project', async () => {
    const t = make({ active: true });
    const file = { originalname: 'a.csv', buffer: Buffer.from(csv(3)) } as Express.Multer.File;
    await expect(t.svc.enqueue('p1', file, { id: 'u1' } as any)).rejects.toThrow(ConflictException);
    expect(t.queue.add).not.toHaveBeenCalled();
  });
});
