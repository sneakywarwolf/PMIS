import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../reports/storage.service';
import { AuditService } from '../../audit/audit.service';
import { ProjectsService } from '../projects.service';
import { SITE_MAP_MAX_BYTES } from '../../common/site-map-import.util';
import { parseSiteMapInThread } from './site-map-worker';
import { SITE_MAP_IMPORT_QUEUE, SiteMapImportJobData } from './site-map-import.types';

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** An import still "running" after this long is treated as dead, so a crashed worker cannot block the project forever. */
const STALE_MS = 30 * 60 * 1000;
const PROGRESS_EVERY_MS = 1000;
const PREVIEW_ROWS = 500;
const select = {
  id: true, projectId: true, fileName: true, status: true, totalRows: true, processedRows: true, importedRows: true,
  duplicateRows: true, rejectedRows: true, rejections: true, error: true, createdAt: true, startedAt: true, finishedAt: true,
} satisfies Prisma.SiteMapImportSelect;

@Injectable()
export class SiteMapImportService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SiteMapImportService.name);

  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
    private audit: AuditService,
    private projects: ProjectsService,
    @InjectQueue(SITE_MAP_IMPORT_QUEUE) private queue: Queue<SiteMapImportJobData>,
  ) {}

  /** After a restart (or a Redis flush) an import whose job no longer exists would stay "running" forever: fail it so it can be retried. */
  async onApplicationBootstrap() {
    try {
      const open = await this.prisma.siteMapImport.findMany({ where: { status: { in: ['QUEUED', 'PROCESSING'] } }, select: { id: true } });
      for (const { id } of open) {
        if (!(await this.queue.getJob(id))) await this.fail(id, 'The import was interrupted (the server restarted). Retry it.');
      }
    } catch (e: any) {
      this.logger.warn(`Site Map import recovery skipped: ${e?.message}`);
    }
  }

  private activeImport(projectId: string) {
    return this.prisma.siteMapImport.findFirst({
      where: { projectId, status: { in: ['QUEUED', 'PROCESSING'] }, createdAt: { gt: new Date(Date.now() - STALE_MS) } },
      select: { id: true },
    });
  }

  async enqueue(projectId: string, file: Express.Multer.File | undefined, user: User) {
    await this.projects.assertSiteMapAccess(projectId, user);
    if (!file?.buffer?.length) throw new BadRequestException('No file uploaded, or the file is empty.');
    const name = (file.originalname || '').toLowerCase();
    const xlsx = name.endsWith('.xlsx');
    if (!xlsx && !name.endsWith('.csv')) throw new BadRequestException('Only .csv and .xlsx files are allowed.');
    if (file.buffer.subarray(0, 4).equals(ZIP_MAGIC) !== xlsx) throw new BadRequestException('File content does not match its extension.');
    if (file.buffer.length > SITE_MAP_MAX_BYTES) throw new BadRequestException(`File is too large. Maximum upload size is ${SITE_MAP_MAX_BYTES / (1024 * 1024)}MB.`);
    if (await this.activeImport(projectId)) throw new ConflictException('A Site Map import is already running for this project. Wait for it to finish.');

    const row = await this.prisma.siteMapImport.create({ data: { projectId, uploadedById: user.id, fileName: file.originalname.slice(0, 255) }, select: { id: true } });
    const key = `site-map-imports/${projectId}/${row.id}.${xlsx ? 'xlsx' : 'csv'}`;
    try {
      await this.storage.uploadFile(key, file.buffer, 'application/octet-stream');
      await this.prisma.siteMapImport.update({ where: { id: row.id }, data: { storageKey: key } });
      await this.add(row.id);
    } catch (e) {
      await this.prisma.siteMapImport.delete({ where: { id: row.id } }).catch(() => undefined);
      await this.storage.deleteFile(key).catch(() => undefined);
      throw e;
    }
    return this.get(projectId, row.id);
  }

  private add(importId: string, attempt = 0) {
    return this.queue.add('import', { importId }, { jobId: attempt ? `${importId}-r${attempt}` : importId, removeOnComplete: 100, removeOnFail: 100 });
  }

  /** The newest import of a project, for the status panel. */
  async latest(projectId: string, user: User) {
    await this.projects.assertSiteMapAccess(projectId, user);
    const row = await this.prisma.siteMapImport.findFirst({ where: { projectId }, orderBy: { createdAt: 'desc' }, select });
    return { import: row };
  }

  async get(projectId: string, importId: string) {
    const row = await this.prisma.siteMapImport.findFirst({ where: { id: importId, projectId }, select });
    if (!row) throw new NotFoundException('Import not found');
    return row;
  }

  async retry(projectId: string, importId: string, user: User) {
    await this.projects.assertSiteMapAccess(projectId, user);
    const row = await this.prisma.siteMapImport.findFirst({ where: { id: importId, projectId } });
    if (!row) throw new NotFoundException('Import not found');
    if (row.status !== 'FAILED' || !row.storageKey) throw new BadRequestException('Only a failed import whose file is still stored can be retried.');
    if (await this.activeImport(projectId)) throw new ConflictException('A Site Map import is already running for this project.');
    await this.prisma.siteMapImport.update({ where: { id: importId }, data: { status: 'QUEUED', error: null, processedRows: 0, totalRows: null, finishedAt: null } });
    await this.add(importId, row.attempts);
    return this.get(projectId, importId);
  }

  /** Runs in the queue worker. Idempotent: a repeat run replaces the Site Map with the same rows, never adds to it. */
  async process(importId: string) {
    const row = await this.prisma.siteMapImport.findUnique({ where: { id: importId } });
    if (!row || row.status === 'COMPLETED' || !row.storageKey) return;
    const key = row.storageKey;
    await this.prisma.siteMapImport.update({ where: { id: importId }, data: { status: 'PROCESSING', startedAt: new Date(), attempts: { increment: 1 }, error: null } });
    try {
      let buffer: Buffer | null = await this.storage.getFile(key);
      // A cheap estimate of the row count (line breaks) for a CSV, so the UI can show a percentage while the file is read.
      let lines = 0;
      for (let i = buffer.indexOf(10); i >= 0; i = buffer.indexOf(10, i + 1)) lines++;
      const estimate = row.fileName.toLowerCase().endsWith('.csv') ? Math.max(0, lines) : null;
      await this.prisma.siteMapImport.update({ where: { id: importId }, data: { totalRows: estimate } });

      let last = 0;
      const result = await parseSiteMapInThread(buffer, row.fileName, (processed) => {
        const now = Date.now();
        if (now - last < PROGRESS_EVERY_MS) return;
        last = now;
        void this.prisma.siteMapImport.update({ where: { id: importId }, data: { processedRows: processed } }).catch(() => undefined);
      });
      buffer = null;

      // The only write to the project: one statement, after the whole file was read and validated. A failed import never reaches it.
      await this.prisma.$transaction([
        this.prisma.project.update({ where: { id: row.projectId }, data: { siteMap: result.rows as unknown as Prisma.InputJsonValue } }),
        this.prisma.siteMapImport.update({
          where: { id: importId },
          data: {
            status: 'COMPLETED', finishedAt: new Date(), totalRows: result.processed, processedRows: result.processed, importedRows: result.rows.length,
            duplicateRows: result.duplicates, rejectedRows: result.rejected, rejections: result.errors.slice(0, 50) as unknown as Prisma.InputJsonValue, storageKey: null,
          },
        }),
      ]);
      await this.storage.deleteFile(key).catch((e) => this.logger.warn(`Could not remove Site Map upload ${key}: ${e?.message}`));
      await this.audit.log({
        actorId: row.uploadedById, action: 'SITE_MAP_IMPORTED', targetType: 'PROJECT', targetId: row.projectId,
        details: { importId, rowsImported: result.rows.length, rejected: result.rejected },
      } as any).catch(() => undefined);
    } catch (e: any) {
      // The reason is stored for the user; the file is kept so the import can be retried. File content is never logged.
      const message = String(e?.message ?? 'Import failed').slice(0, 500);
      this.logger.warn(`Site Map import ${importId} failed: ${message}`);
      await this.fail(importId, message);
    }
  }

  private fail(importId: string, error: string) {
    return this.prisma.siteMapImport.update({ where: { id: importId }, data: { status: 'FAILED', error, finishedAt: new Date() } }).catch(() => undefined);
  }

  /** The first rows of a project's Site Map for display; the full list can be 100k rows and is never sent with the project. */
  static preview(siteMap: unknown) {
    const rows = Array.isArray(siteMap) ? siteMap : [];
    return { siteMap: rows.slice(0, PREVIEW_ROWS), siteMapCount: rows.length };
  }
}
