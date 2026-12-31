import { pocStepImagePaths } from './poc-images.util';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../reports/storage.service';

export type PurgeableProject = {
  id: string;
  reportDocxPath: string | null;
  reportPdfPath: string | null;
  asvScanPath?: string | null;
  asvPdfPath?: string | null;
  reportGenerations: { docxPath: string | null; pdfPath: string | null }[];
  /** Uploaded Site Map files kept after a failed import (for retry); optional so older callers still type-check. */
  siteMapImports?: { storageKey: string | null }[];
  findings: { evidencePaths: string[]; pocSteps: { imagePath: string | null; extraImagePaths?: string[] }[] }[];
};

/**
 * Permanently deletes a project's stored files (report docx/pdf, finding
 * evidence, PoC images) and then the Project row itself. Prisma cascade
 * removes the Finding/PocStep/ReportGeneration DB rows. Shared by the
 * retention sweep and the user-deletion cascade — callers own their own
 * audit logging, since the actor/action differ per caller.
 */
@Injectable()
export class ProjectPurgeService {
  private readonly logger = new Logger(ProjectPurgeService.name);

  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
  ) {}

  async purgeProject(project: PurgeableProject): Promise<{ filesDeleted: number }> {
    const filesToDelete: string[] = [];
    if (project.reportDocxPath) filesToDelete.push(project.reportDocxPath);
    if (project.asvScanPath) filesToDelete.push(project.asvScanPath);
    if (project.asvPdfPath) filesToDelete.push(project.asvPdfPath);
    if (project.reportPdfPath) filesToDelete.push(project.reportPdfPath);
    for (const rg of project.reportGenerations) {
      if (rg.docxPath) filesToDelete.push(rg.docxPath);
      if (rg.pdfPath) filesToDelete.push(rg.pdfPath);
    }
    for (const imp of project.siteMapImports ?? []) if (imp.storageKey) filesToDelete.push(imp.storageKey);
    for (const finding of project.findings) {
      filesToDelete.push(...finding.evidencePaths);
      for (const step of finding.pocSteps) {
        filesToDelete.push(...pocStepImagePaths(step));
      }
    }

    // Never remove a file another project also points at (keys stored before they were checked on save).
    const shared = await this.referencedElsewhere(project.id, filesToDelete);
    const doomed = filesToDelete.filter((p) => !shared.has(p));

    for (const path of doomed) {
      try {
        await this.storage.deleteFile(path);
      } catch (error) {
        this.logger.error(`Failed to delete stored file ${path} for project ${project.id}`, error as Error);
      }
    }

    await this.prisma.project.delete({ where: { id: project.id } });

    return { filesDeleted: doomed.length };
  }

  private async referencedElsewhere(projectId: string, paths: string[]): Promise<Set<string>> {
    if (paths.length === 0) return new Set();
    const elsewhere = { projectId: { not: projectId } };
    const [steps, findings] = await Promise.all([
      this.prisma.pocStep.findMany({
        where: { finding: elsewhere, OR: [{ imagePath: { in: paths } }, { extraImagePaths: { hasSome: paths } }] },
        select: { imagePath: true, extraImagePaths: true },
      }),
      this.prisma.finding.findMany({ where: { ...elsewhere, evidencePaths: { hasSome: paths } }, select: { evidencePaths: true } }),
    ]);
    return new Set([...steps.flatMap(pocStepImagePaths), ...findings.flatMap((f) => f.evidencePaths)]);
  }

  /** Fetches a project with everything purgeProject() needs, or null if it doesn't exist. */
  async loadPurgeableProject(projectId: string): Promise<PurgeableProject | null> {
    return this.prisma.project.findUnique({
      where: { id: projectId },
      include: {
        reportGenerations: true,
        siteMapImports: { select: { storageKey: true } },
        findings: { include: { pocSteps: true } },
      },
    });
  }
}
