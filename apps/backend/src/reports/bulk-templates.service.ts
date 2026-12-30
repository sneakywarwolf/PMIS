import { BadRequestException, HttpException, Injectable, Logger } from '@nestjs/common';
import { ReportFormat, TemplateCategory, TemplateSubType } from '@prisma/client';
import { assertAttachmentSize } from '../common/attachment-upload';
import { BulkEntry, conflictingPaths, readTemplateBundle } from './bulk-templates';
import { ReportsService } from './reports.service';

export type BulkSelection = { path: string; category: TemplateCategory; subTypes: TemplateSubType[]; activate?: boolean };
export type BulkResult = { path: string; status: 'activated' | 'uploaded' | 'failed'; message?: string };
export type BulkProgress = { total: number; done: number; current: string | null };

// How long the progress of a finished import can still be asked for.
const PROGRESS_KEPT_MS = 10 * 60 * 1000;

/** Each template goes through the same upload (and activation) as a single one, so it is validated in the same way. */
@Injectable()
export class BulkTemplatesService {
  private readonly logger = new Logger(BulkTemplatesService.name);

  // Held in this process: it only feeds the progress bar, and the import's own answer is what counts.
  private readonly running = new Map<string, BulkProgress>();

  constructor(private readonly reports: ReportsService) {}

  /** How far an import of this user has got; null before it starts, after a while, or for someone else's. */
  progress(userId: string, progressId: string): BulkProgress | null {
    return this.running.get(`${userId}:${progressId}`) ?? null;
  }

  async preview(zip: Buffer) {
    const { entries, ignored } = await readTemplateBundle(zip);
    const conflicts = conflictingPaths(entries);
    return {
      items: entries.map(({ buffer: _buffer, ...e }) => ({ ...e, conflict: conflicts.has(e.path) })),
      ignored,
    };
  }

  async import(
    zip: Buffer,
    selections: BulkSelection[],
    options: { activate: boolean; effectiveFrom: Date },
    actor: { id: string; ipAddress: string; userAgent: string },
    progressId?: string,
  ): Promise<{ results: BulkResult[] }> {
    const byPath = new Map((await readTemplateBundle(zip)).entries.map((e) => [e.path, e]));
    const chosen = selections.map((s) => {
      const entry = byPath.get(s.path);
      if (!entry) throw new BadRequestException(`"${s.path}" is not a template in this .zip.`);
      return { ...entry, category: s.category, subTypes: s.subTypes, activate: options.activate && s.activate !== false };
    });
    const clashing = conflictingPaths(chosen.filter((c) => c.activate));
    if (clashing.size > 0) {
      throw new BadRequestException(`These files would replace each other; activate only one of them per type: ${[...clashing].join(', ')}`);
    }

    const results: BulkResult[] = [];
    const key = progressId && /^[0-9a-f-]{36}$/i.test(progressId) ? `${actor.id}:${progressId}` : null;
    const progress: BulkProgress = { total: chosen.length, done: 0, current: null };
    if (key) this.running.set(key, progress);
    try {
      for (const entry of chosen) {
        progress.current = entry.path;
        results.push(await this.one(entry as BulkEntry & BulkSelection, options, actor));
        progress.done++;
      }
    } finally {
      progress.current = null;
      if (key) setTimeout(() => this.running.delete(key), PROGRESS_KEPT_MS).unref();
    }
    return { results };
  }

  private async one(
    entry: BulkEntry & BulkSelection,
    options: { activate: boolean; effectiveFrom: Date },
    actor: { id: string; ipAddress: string; userAgent: string },
  ): Promise<BulkResult> {
    try {
      const file = { originalname: entry.fileName, buffer: entry.buffer, size: entry.buffer.length, mimetype: 'application/vnd.openxmlformats-officedocument' } as Express.Multer.File;
      assertAttachmentSize('template', file);
      const template: any = await this.reports.uploadTemplate(
        file, entry.name, entry.category, entry.subTypes[0], options.effectiveFrom, null,
        actor.id, actor.ipAddress, actor.userAgent, entry.reportFormat ?? ReportFormat.WORD, entry.subTypes.slice(1),
      );
      if (!entry.activate) return { path: entry.path, status: 'uploaded' };
      if (!template.validation?.canActivate) {
        const missing = template.validation?.missingMandatory?.join(', ');
        return { path: entry.path, status: 'uploaded', message: `Not activated: it has validation problems${missing ? ` (missing ${missing})` : ''}. Review it in Browse Templates.` };
      }
      await this.reports.activateTemplate(template.id, actor.id, actor.ipAddress, actor.userAgent);
      return { path: entry.path, status: 'activated' };
    } catch (error) {
      if (!(error instanceof HttpException)) this.logger.error(`Bulk upload of ${entry.path} failed`, (error as Error).stack);
      return { path: entry.path, status: 'failed', message: error instanceof HttpException ? error.message : 'This template could not be imported.' };
    }
  }
}
