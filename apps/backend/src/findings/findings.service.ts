import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { VULN_INCLUDE, withVulnerability, bySeverityScore, PROJECT_ONLY_SOURCES } from '../common/finding-vulnerability.util';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { User, UserRole, FindingStatus, ProjectStatus, Prisma } from '@prisma/client';
import { resolveCvssVector } from '../common/cvss-vector.util';
import { findingPocReadiness } from '../common/poc-validation.util';
import { NESSUS_POC_MAX, parseNessusFile } from '../common/nessus-parser.util';
import { nmapPortsFromNessus, mergePortRecords } from '../common/nmap-parser.util';
import { updatePortResults } from '../common/port-results.store';
import type { ScanUpload } from '../common/nessus-upload.storage';
import { assertPocKey, assertPocKeys } from '../common/upload-security.util';
import { splitPocImagePaths, pocStepImagePaths } from '../common/poc-images.util';
import { StorageService } from '../reports/storage.service';
import { permissionRules } from '../common/permissions';
import { assertFindingInput } from '../common/finding-input.util';

/** new: can be imported · duplicate: this project already has it (same Nessus plugin or same name) · merge: same plugin already imported, but this file adds affected hosts */
// 'refresh' = already imported, but its plugin output was not captured then (older import): the same file can add it.
export type NessusImportStatus = 'new' | 'duplicate' | 'refresh' | 'merge';

import { projectAccessWhere } from '../common/project-access';
/** Matches no stored step: a step being created excludes none. */
const NEW_STEP = 'new';

@Injectable()
export class FindingsService {
  constructor(
    private prisma: PrismaService,
    private auditService: AuditService,
    private storage: StorageService,
  ) {}

  /** Findings matching a text, only from projects the caller may open (Ctrl+K). */
  async search(query: unknown, user: User) {
    const q = typeof query === 'string' ? query.trim().slice(0, 100) : '';
    if (q.length < 2) return [];
    const contains = { contains: q, mode: 'insensitive' as const };
    const named = { OR: [{ name: contains }, { cveId: contains }, { cweId: contains }] };
    const rows = await this.prisma.finding.findMany({
      where: {
        project: projectAccessWhere(user),
        OR: [{ vulnerability: named }, { projectVulnerability: named }, { testerNotes: contains }, { affectedInstances: { has: q } }],
      },
      select: {
        id: true, projectId: true,
        project: { select: { clientName: true } },
        vulnerability: { select: { name: true, severity: true } },
        projectVulnerability: { select: { name: true, severity: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });
    return rows.map((r) => ({
      id: r.id, projectId: r.projectId, clientName: r.project.clientName,
      name: (r.vulnerability ?? r.projectVulnerability)?.name ?? '', severity: (r.vulnerability ?? r.projectVulnerability)?.severity ?? '',
    }));
  }

  async checkProjectAccess(projectId: string, user: User) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { tester: true, tl: true },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    if (user.role === UserRole.ADMIN) return project;
    if (user.role === UserRole.TEAM_LEAD || user.role === UserRole.AVP) {
      if (project.tlId === user.id || project.tester.assignedTlId === user.id) {
        return project;
      }
    }
    if (user.role === UserRole.TEAM_LEAD) {
      if (project.tlId === user.id || project.tester.assignedTlId === user.id) {
        return project;
      }
    }
    if (user.role === UserRole.TESTER && project.testerId === user.id) {
      return project;
    }

    throw new ForbiddenException('Access denied to this project');
  }

  // ─── Nessus import (VA findings for Network projects) ───
  // Imported findings are PROJECT-SCOPED: each becomes a ProjectVulnerability owned by this
  // project plus a normal Finding pointing at it. Nothing is written to, or matched against, the
  // global Vulnerability DB, so no library entries or approvals are involved and other projects
  // never see these records. The Finding itself goes through `create()` (access checks, tester
  // ownership, DRAFT status, audit) like any other finding.

  private static readonly NESSUS_FILL = 'Not provided by Nessus.';

  /** Findings a scan re-import by this user may change. */
  private editableBy(user: User) {
    return user.role === UserRole.TESTER ? { status: FindingStatus.DRAFT } : {};
  }

  private async nessusPlan(projectId: string, file: Express.Multer.File | undefined, user: User) {
    const project = await this.checkProjectAccess(projectId, user);
    if (project.subType !== 'NETWORK') {
      throw new BadRequestException('Nessus import is only available for Network projects');
    }
    if (user.role === UserRole.TESTER && project.testerId !== user.id) {
      throw new ForbiddenException('Cannot add findings to this project');
    }
    // An uploaded .nessus arrives already parsed (streamed, never kept); a .csv or a plain buffer is parsed here.
    const parsed = (file as ScanUpload | undefined)?.scan ?? parseNessusFile(file);

    // Duplicate = same Nessus plugin already imported here, or a finding with the same name already in this project.
    const [scoped, existing] = await Promise.all([
      this.prisma.projectVulnerability.findMany({
        where: { projectId, source: 'nessus' },
        select: { sourceKey: true, findings: { ...(user.role === UserRole.TESTER && { where: this.editableBy(user) }), select: { proofOfConcept: true, affectedInstances: true } } },
      }),
      this.prisma.finding.findMany({
        where: { projectId },
        select: { vulnerability: { select: { name: true } }, projectVulnerability: { select: { name: true } } },
      }),
    ]);
    const imported = new Set(scoped.map((v) => v.sourceKey));
    const lacksOutput = new Set(scoped.filter((v) => (v.findings ?? []).some((f) => !f.proofOfConcept)).map((v) => v.sourceKey));
    const knownHosts = new Map<string, Set<string>>();
    for (const v of scoped) {
      const set = knownHosts.get(v.sourceKey!) ?? new Set<string>();
      (v.findings ?? []).forEach((f) => (f.affectedInstances ?? []).forEach((h) => set.add(h)));
      if ((v.findings ?? []).length > 0) knownHosts.set(v.sourceKey!, set); // a record whose finding was deleted has nothing to merge into
    }
    const names = new Set(existing.map((f) => (f.vulnerability ?? f.projectVulnerability)!.name.trim().toLowerCase()));

    const items = parsed.map((item) => ({
      ...item,
      status: (imported.has(item.key)
        ? (knownHosts.has(item.key) && item.affected.some((h) => !knownHosts.get(item.key)!.has(h)) ? 'merge'
          : item.pluginOutputs.length > 0 && lacksOutput.has(item.key) ? 'refresh' : 'duplicate')
        : names.has(item.name.trim().toLowerCase()) ? 'duplicate' : 'new') as NessusImportStatus,
    }));
    return { items, exposure: project.externalInternal };
  }

  async previewNessus(projectId: string, file: Express.Multer.File | undefined, user: User) {
    const { items, exposure } = await this.nessusPlan(projectId, file, user);
    // Plugin outputs can be large and are not shown in the preview.
    return { items: items.map(({ pluginOutputs, services, ...rest }) => rest), exposure };
  }

  static readonly NESSUS_POC_STEP = 'Observe the output.';
  private static readonly NESSUS_POC_MAX = NESSUS_POC_MAX;

  /** Plugin output as captured; with several hosts each block is headed by its host:port. Null when the scan has none. */
  static nessusPocText(outputs: { at: string; text: string }[]): string | null {
    if (!outputs.length) return null;
    const text = outputs.length === 1 ? outputs[0].text : outputs.map((o) => `[${o.at}]\n${o.text}`).join('\n\n');
    // ponytail: hard cap keeps one chatty plugin from bloating the DB and the report; marked, never silent.
    return text.length > FindingsService.NESSUS_POC_MAX ? text.slice(0, FindingsService.NESSUS_POC_MAX) + '\n[output truncated]' : text;
  }

  /**
   * Older imports kept no plugin output. For a finding already imported from the same plugin, add the
   * output as its PoC and the single 'Observe the output.' step. Only findings with no PoC yet are touched,
   * only those two things are written, and an existing step is never duplicated or changed.
   */
  private async addNessusOutput(projectId: string, sourceKey: string, poc: string, user: User, ipAddress: string, userAgent: string) {
    const records = await this.prisma.projectVulnerability.findMany({
      where: { projectId, source: 'nessus', sourceKey },
      select: { findings: { where: { projectId, ...this.editableBy(user) }, select: { id: true, proofOfConcept: true, pocSteps: { select: { id: true } } } } },
    });
    for (const finding of records.flatMap((r) => r.findings)) {
      if (finding.proofOfConcept) continue;
      await this.prisma.finding.update({ where: { id: finding.id }, data: { proofOfConcept: poc } });
      if (finding.pocSteps.length === 0) {
        await this.prisma.pocStep.create({ data: { findingId: finding.id, stepNo: 1, description: FindingsService.NESSUS_POC_STEP } });
      }
      await this.auditService.log({
        actorId: user.id,
        action: 'PROJECT_UPDATED',
        targetType: 'FINDING',
        targetId: finding.id,
        ipAddress,
        userAgent,
        details: { nessusOutputAdded: true },
      });
    }
  }

  /**
   * Same plugin imported from another scan: add the hosts the finding doesn't have yet (union, nothing
   * removed or reordered) and, if the finding has no plugin output yet, the output too. Everything else on the
   * finding is left alone.
   */
  private async mergeNessusInstances(projectId: string, item: { key: string; affected: string[]; pluginOutputs: { at: string; text: string }[] }, user: User, ipAddress: string, userAgent: string) {
    const records = await this.prisma.projectVulnerability.findMany({
      where: { projectId, source: 'nessus', sourceKey: item.key },
      select: { findings: { where: { projectId, ...this.editableBy(user) }, select: { id: true, affectedInstances: true } } },
    });
    for (const finding of records.flatMap((r) => r.findings)) {
      const added = item.affected.filter((h) => !finding.affectedInstances.includes(h));
      if (added.length === 0) continue;
      await this.prisma.finding.update({ where: { id: finding.id }, data: { affectedInstances: [...finding.affectedInstances, ...added] } });
      await this.auditService.log({
        actorId: user.id,
        action: 'PROJECT_UPDATED',
        targetType: 'FINDING',
        targetId: finding.id,
        ipAddress,
        userAgent,
        details: { nessusInstancesAdded: added },
      });
    }
    if (item.pluginOutputs.length > 0) {
      await this.addNessusOutput(projectId, item.key, FindingsService.nessusPocText(item.pluginOutputs)!, user, ipAddress, userAgent);
    }
  }

  async importNessus(
    projectId: string,
    file: Express.Multer.File | undefined,
    selected: string[],
    user: User,
    ipAddress: string,
    userAgent: string,
  ) {
    if (selected.length === 0) throw new BadRequestException('Select at least one finding to import');
    const { items, exposure } = await this.nessusPlan(projectId, file, user);
    const byKey = new Map(items.map((i) => [i.key, i]));
    const result = {
      created: [] as { key: string; name: string; findingId: string }[],
      skipped: [] as { key: string; name: string; reason: string }[],
      failed: [] as { key: string; name: string; error: string }[],
      refreshed: [] as { key: string; name: string }[],
      merged: [] as { key: string; name: string }[],
    };

    for (const key of new Set(selected)) {
      const item = byKey.get(key);
      if (!item) {
        result.failed.push({ key, name: key, error: 'Not found in the uploaded file' });
        continue;
      }
      if (item.status === 'duplicate') {
        result.skipped.push({ key, name: item.name, reason: 'Already in this project' });
        continue;
      }
      if (item.status === 'merge') {
        try {
          await this.mergeNessusInstances(projectId, item, user, ipAddress, userAgent);
          result.merged.push({ key, name: item.name });
        } catch (e: any) {
          result.failed.push({ key, name: item.name, error: e.message || 'Merge failed' });
        }
        continue;
      }
      if (item.status === 'refresh') {
        try {
          await this.addNessusOutput(projectId, item.key, FindingsService.nessusPocText(item.pluginOutputs)!, user, ipAddress, userAgent);
          result.refreshed.push({ key, name: item.name });
        } catch (e: any) {
          result.failed.push({ key, name: item.name, error: e.message || 'Update failed' });
        }
        continue;
      }
      let projectVulnId: string | undefined;
      try {
        const fill = FindingsService.NESSUS_FILL;
        // The score is kept as imported; only a missing vector is derived (see cvss-vector.util).
        const resolved = resolveCvssVector({ score: item.cvssScore, version: item.cvssVersion, existingVector: item.cvssVector, exposure });
        const record = await this.prisma.projectVulnerability.create({
          data: {
            projectId,
            source: 'nessus',
            classification: 'VA Finding',
            sourceKey: item.key,
            name: item.name,
            severity: item.severity,
            cvssScore: item.cvssScore,
            cvssVector: resolved.vector,
            cvssVectorSource: resolved.source,
            description: item.description || fill,
            impact: item.impact || fill,
            remediation: item.remediation || fill,
            references: item.references || fill,
            cveId: item.cveId,
            cweId: item.cweId,
          },
        });
        projectVulnId = record.id;
        const poc = FindingsService.nessusPocText(item.pluginOutputs);
        const finding = await this.create(
          { projectId, projectVulnId, testerNotes: 'Imported from Nessus.', affectedInstances: item.affected, proofOfConcept: poc ?? undefined },
          user,
          ipAddress,
          userAgent,
        );
        // Only when the scan has plugin output: one testing step pointing at it. No output, no step, nothing invented.
        if (poc) await this.prisma.pocStep.create({ data: { findingId: finding.id, stepNo: 1, description: FindingsService.NESSUS_POC_STEP } });
        result.created.push({ key, name: item.name, findingId: finding.id });
      } catch (e: any) {
        // Don't leave an orphaned project record behind if the finding could not be created.
        if (projectVulnId) await this.prisma.projectVulnerability.deleteMany({ where: { id: projectVulnId } });
        result.failed.push({ key, name: item.name, error: e.message || 'Import failed' });
      }
    }
    // The scan's ports feed the same table as an Nmap import (used by the report's port sheet); repeats are skipped.
    // (merged by host + port + protocol with whatever Nmap or an earlier import already put there)
    const incoming = nmapPortsFromNessus(items);
    const ports = await updatePortResults(this.prisma, projectId, (current) => {
      const m = mergePortRecords(current, incoming, 'Nessus');
      return { next: incoming.length ? m.records : null, result: { added: m.added, merged: m.merged } };
    });
    return { ...result, portsAdded: ports.added, portsAlreadyListed: ports.merged };
  }

  /**
   * The Nessus-imported VA findings of one project, identified by the project-scoped record's source
   * (never by name or severity). A tester can only touch findings they created, as with single delete.
   */
  private nessusFindingsWhere(projectId: string, user: User, source = 'nessus'): Prisma.FindingWhereInput {
    // 'pt': every PT finding, i.e. picked from the Vulnerability DB, added manually or imported from a file (never a scan import).
    if (source === 'pt') {
      return {
        projectId,
        OR: [{ vulnId: { not: null } }, { projectVulnerability: { is: { projectId, source: { in: PROJECT_ONLY_SOURCES } } } }],
        ...(user.role === UserRole.TESTER && { createdById: user.id }),
      };
    }
    return {
      projectId,
      projectVulnerability: { is: { projectId, source } },
      ...(user.role === UserRole.TESTER && { createdById: user.id }),
    };
  }

  async countNessusFindings(projectId: string, user: User, source = 'nessus') {
    await this.checkProjectAccess(projectId, user);
    return { count: await this.prisma.finding.count({ where: this.nessusFindingsWhere(projectId, user, source) }) };
  }

  /**
   * Deletes every Nessus-imported VA finding of this project in one transaction (project row locked, so
   * two bulk deletes can't interleave): the findings (their PoC steps cascade), then their now-unused
   * project-scoped vulnerability records. PT findings, the global Vulnerability DB, other projects, Nmap data,
   * scope and reports are never selected. Stored PoC/evidence files are removed after the commit, and only
   * those no remaining finding still points at. Repeating the call deletes nothing and returns 0.
   */
  // `source` is 'nessus' (default), 'fortify' (the same bulk delete for the other scan import) or 'pt' (all PT findings).
  async removeAllNessusFindings(projectId: string, user: User, ipAddress: string, userAgent: string, source = 'nessus') {
    await this.checkProjectAccess(projectId, user);

    const { deleted, files } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`;
      const targets = await tx.finding.findMany({
        where: this.nessusFindingsWhere(projectId, user, source),
        select: { id: true, evidencePaths: true, pocSteps: { select: { imagePath: true, extraImagePaths: true } } },
      });
      if (targets.length === 0) return { deleted: 0, files: [] as string[] };

      const ids = targets.map((f) => f.id);
      const candidates = [...new Set(targets.flatMap((f) => [...f.evidencePaths, ...f.pocSteps.flatMap(pocStepImagePaths)]))];

      const result = await tx.finding.deleteMany({ where: { id: { in: ids } } });
      // Records left without any finding (this delete, or an interrupted earlier import) go too; ones still in use stay.
      await tx.projectVulnerability.deleteMany({ where: { projectId, source: source === 'pt' ? { in: PROJECT_ONLY_SOURCES } : source, findings: { none: {} } } });

      // Only files nothing else references are safe to remove.
      const stillUsed = new Set<string>();
      if (candidates.length) {
        const [steps, evidence] = await Promise.all([
          tx.pocStep.findMany({
            where: { OR: [{ imagePath: { in: candidates } }, { extraImagePaths: { hasSome: candidates } }] },
            select: { imagePath: true, extraImagePaths: true },
          }),
          tx.finding.findMany({ where: { evidencePaths: { hasSome: candidates } }, select: { evidencePaths: true } }),
        ]);
        steps.forEach((s) => pocStepImagePaths(s).forEach((p) => stillUsed.add(p)));
        evidence.forEach((f) => f.evidencePaths.forEach((p) => stillUsed.add(p)));
      }

      await this.auditService.log({
        actorId: user.id,
        action: 'PROJECT_UPDATED',
        targetType: 'PROJECT',
        targetId: projectId,
        ipAddress,
        userAgent,
        details: { [source === 'fortify' ? 'bulkDeleteFortifyFindings' : source === 'pt' ? 'bulkDeletePtFindings' : 'bulkDeleteNessusFindings']: true, deletedCount: result.count },
      });
      return { deleted: result.count, files: candidates.filter((p) => !stillUsed.has(p)) };
    });

    // Best effort after commit: a storage hiccup must not undo or fail a completed delete.
    for (const path of files) {
      try {
        await this.storage.deleteFile(path);
      } catch {
        // ponytail: orphaned file stays in storage; no retry queue.
      }
    }
    return { deleted };
  }

  async findByProject(projectId: string, user: User) {
    const project = await this.checkProjectAccess(projectId, user);

    const findings = await this.prisma.finding.findMany({
      where: { projectId },
      include: {
        ...VULN_INCLUDE,
        pocSteps: {
          orderBy: { stepNo: 'asc' },
        },
      },
    });

    return findings.map(withVulnerability).sort(bySeverityScore).map((f) => { const pocReadiness = findingPocReadiness(f, project.subType); return { ...f, pocComplete: pocReadiness === 'ready', pocReadiness }; });
  }

  /**
   * The key of a screenshot the caller may see: one this finding refers to, in a project the caller can open. A key alone
   * is never enough, so this cannot be used to read another project's evidence.
   */
  async pocImageKey(findingId: string, key: unknown, user: User): Promise<string> {
    const finding = await this.prisma.finding.findUnique({
      where: { id: findingId },
      select: { projectId: true, evidencePaths: true, pocSteps: { select: { imagePath: true, extraImagePaths: true } } },
    });
    if (!finding) throw new NotFoundException('Finding not found');
    await this.checkProjectAccess(finding.projectId, user);
    const own = [...finding.evidencePaths, ...finding.pocSteps.flatMap(pocStepImagePaths)];
    if (typeof key !== 'string' || !own.includes(key)) throw new NotFoundException('Screenshot not found');
    return key;
  }

  async findOne(id: string, user: User) {
    const finding = await this.prisma.finding.findUnique({
      where: { id },
      include: {
        ...VULN_INCLUDE,
        project: { include: { tester: true, tl: true } },
        pocSteps: {
          orderBy: { stepNo: 'asc' },
        },
      },
    });

    if (!finding) {
      throw new NotFoundException('Finding not found');
    }

    await this.checkProjectAccess(finding.projectId, user);
    const shaped = withVulnerability(finding);
    const pocReadiness = findingPocReadiness(shaped, finding.project.subType);
    return { ...shaped, pocComplete: pocReadiness === 'ready', pocReadiness };
  }

  async create(data: {
    projectId: string;
    vulnId?: string;
    // Set instead of vulnId for project-scoped records (scan imports); never both.
    projectVulnId?: string;
    testerNotes: string;
    evidencePaths?: string[];
    affectedInstances?: string[];
    authenticationType?: string;
    proofOfConcept?: string;
    vulnerabilityDependency?: string;
    reportStatus?: string;
    cvssScoreOverride?: number;
    cvssVectorOverride?: string;
  }, user: User, ipAddress: string, userAgent: string) {
    assertFindingInput(data);
    const project = await this.checkProjectAccess(data.projectId, user);

    if (user.role === UserRole.TESTER && project.testerId !== user.id) {
      throw new ForbiddenException('Cannot add findings to this project');
    }

    // A finding has exactly one vulnerability source, and a project-scoped record must belong to this project
    // (the request body is client-controlled, so never trust a projectVulnId from it).
    if (!data.vulnId === !data.projectVulnId) {
      throw new BadRequestException('Provide exactly one of vulnId or projectVulnId');
    }
    if (data.vulnId) {
      // Same visibility rule as the library itself (VulnerabilitiesService.visibleVuln): a pending, rejected or retired entry
      // belongs to whoever requested it and to reviewers. Without this check, attaching its id to a finding returned its content.
      const vuln = typeof data.vulnId === 'string'
        ? await this.prisma.vulnerability.findUnique({ where: { id: data.vulnId }, select: { status: true, isActive: true, requestedById: true } })
        : null;
      const published = vuln?.status === 'APPROVED' && vuln.isActive;
      if (!vuln || (!published && vuln.requestedById !== user.id && !permissionRules.can(user.role, 'vulns.review_requests'))) {
        throw new NotFoundException('Vulnerability not found');
      }
    }
    if (data.projectVulnId) {
      const owned = await this.prisma.projectVulnerability.findFirst({
        where: { id: data.projectVulnId, projectId: data.projectId },
        select: { id: true },
      });
      if (!owned) throw new ForbiddenException('Invalid project vulnerability');
    }

    const evidencePaths = data.evidencePaths ? assertPocKeys(data.evidencePaths) : [];
    await this.assertEvidenceUnused(evidencePaths);

    const finding = await this.prisma.finding.create({
      data: {
        projectId: data.projectId,
        vulnId: data.vulnId,
        projectVulnId: data.projectVulnId,
        // Free text the database requires: a request without it is a finding without notes, not a server error.
        testerNotes: data.testerNotes ?? '',
        evidencePaths,
        affectedInstances: data.affectedInstances || [],
        authenticationType: data.authenticationType,
        proofOfConcept: data.proofOfConcept,
        vulnerabilityDependency: data.vulnerabilityDependency,
        reportStatus: data.reportStatus || 'Open',
        cvssScoreOverride: data.cvssScoreOverride,
        cvssVectorOverride: data.cvssVectorOverride,
        createdById: user.id,
        status: FindingStatus.DRAFT,
      },
      include: { ...VULN_INCLUDE, pocSteps: true },
    });

    // Auto-update project status: NOT_STARTED -> IN_PROGRESS
    if (project.status === ProjectStatus.NOT_STARTED) {
      await this.prisma.project.update({
        where: { id: data.projectId },
        data: { status: ProjectStatus.IN_PROGRESS },
      });
    }

    await this.auditService.log({
      actorId: user.id,
      action: 'PROJECT_UPDATED',
      targetType: 'FINDING',
      targetId: finding.id,
      ipAddress,
      userAgent,
      details: { projectId: data.projectId, vulnId: data.vulnId },
    });

    return withVulnerability(finding);
  }

  /** A tester may edit what they created, and every finding of a project assigned to them (whoever added it). */
  private testerOwns(finding: { createdById: string; project?: { testerId: string | null } | null }, user: User) {
    return finding.createdById === user.id || finding.project?.testerId === user.id;
  }

  /** A tester edits a finding, its PoC steps included, only while it is their own and still a draft. */
  private assertMayEdit(finding: { createdById: string; status: FindingStatus; project?: { testerId: string | null } | null }, user: User) {
    if (user.role === UserRole.TESTER && (!this.testerOwns(finding, user) || finding.status !== FindingStatus.DRAFT)) {
      throw new ForbiddenException('Cannot edit this finding');
    }
  }

  async update(id: string, data: any, user: User, ipAddress: string, userAgent: string) {
    assertFindingInput(data);
    const finding = await this.prisma.finding.findUnique({
      where: { id },
      include: { project: { include: { tester: true } } },
    });

    if (!finding) {
      throw new NotFoundException('Finding not found');
    }

    await this.checkProjectAccess(finding.projectId, user);

    this.assertMayEdit(finding, user);

    if (data.status !== undefined) {
      if (!Object.values(FindingStatus).includes(data.status)) throw new BadRequestException('Invalid status');
      if (!permissionRules.can(user.role, 'findings.change_status')) throw new ForbiddenException('Your role cannot change finding status');
    }

    const evidencePaths = data.evidencePaths === undefined ? undefined : assertPocKeys(data.evidencePaths);
    if (evidencePaths) await this.assertEvidenceUnused(evidencePaths, { findingId: id });

    const updated = await this.prisma.finding.update({
      where: { id },
      data: {
        ...(data.testerNotes !== undefined && { testerNotes: data.testerNotes }),
        ...(evidencePaths && { evidencePaths }),
        ...(data.affectedInstances !== undefined && { affectedInstances: data.affectedInstances }),
        ...(data.authenticationType !== undefined && { authenticationType: data.authenticationType }),
        ...(data.proofOfConcept !== undefined && { proofOfConcept: data.proofOfConcept }),
        ...(data.vulnerabilityDependency !== undefined && { vulnerabilityDependency: data.vulnerabilityDependency }),
        ...(data.reportStatus !== undefined && { reportStatus: data.reportStatus }),
        // Blank = no remark of its own: the report then prints the default closure sentence.
        ...(data.closureRemarks !== undefined && { closureRemarks: String(data.closureRemarks ?? '').trim() || null }),
        ...(data.cvssScoreOverride !== undefined && { cvssScoreOverride: data.cvssScoreOverride }),
        ...(data.cvssVectorOverride !== undefined && { cvssVectorOverride: data.cvssVectorOverride }),
        ...(data.status !== undefined && { status: data.status }),
      },
      include: { ...VULN_INCLUDE, pocSteps: true },
    });

    await this.auditService.log({
      actorId: user.id,
      action: 'PROJECT_UPDATED',
      targetType: 'FINDING',
      targetId: id,
      ipAddress,
      userAgent,
      details: data,
    });

    return withVulnerability(updated);
  }

  async remove(id: string, user: User, ipAddress: string, userAgent: string) {
    const finding = await this.prisma.finding.findUnique({
      where: { id },
      include: { project: true },
    });

    if (!finding) {
      throw new NotFoundException('Finding not found');
    }

    await this.checkProjectAccess(finding.projectId, user);

    if (user.role === UserRole.TESTER && finding.createdById !== user.id) {
      throw new ForbiddenException('Cannot delete this finding');
    }

    await this.prisma.finding.delete({ where: { id } });
    // A project-scoped vulnerability record only exists for its finding; drop it so the import can be redone.
    if (finding.projectVulnId) await this.prisma.projectVulnerability.deleteMany({ where: { id: finding.projectVulnId, projectId: finding.projectId } });

    await this.auditService.log({
      actorId: user.id,
      action: 'PROJECT_UPDATED',
      targetType: 'FINDING',
      targetId: id,
      ipAddress,
      userAgent,
      details: { deleted: true },
    });

    return { message: 'Finding deleted successfully' };
  }

  /**
   * An evidence file belongs to one finding, and a PoC image to one step of it. Refuse a key that anything else already
   * uses: otherwise someone who knows another project's key could export or delete that file through their own finding.
   */
  private async assertEvidenceUnused(paths: string[], own: { findingId?: string; stepId?: string } = {}) {
    if (paths.length === 0) return;
    // Saving a step: every other step counts. Saving a finding's own list: its steps may hold the same files.
    const otherStep = own.stepId ? { id: { not: own.stepId } } : own.findingId ? { findingId: { not: own.findingId } } : {};
    const [step, finding] = await Promise.all([
      this.prisma.pocStep.findFirst({
        where: { ...otherStep, OR: [{ imagePath: { in: paths } }, { extraImagePaths: { hasSome: paths } }] },
        select: { id: true },
      }),
      this.prisma.finding.findFirst({
        where: { ...(own.findingId && { id: { not: own.findingId } }), evidencePaths: { hasSome: paths } },
        select: { id: true },
      }),
    ]);
    if (step) throw new BadRequestException('A PoC image is already attached to another step.');
    if (finding) throw new BadRequestException('An evidence file is already attached to another finding.');
  }

  async addPocStep(findingId: string, data: { stepNo: number; description: string; imagePath?: string; imagePaths?: string[] }, user: User) {
    const finding = await this.prisma.finding.findUnique({
      where: { id: findingId },
      include: { project: true },
    });

    if (!finding) {
      throw new NotFoundException('Finding not found');
    }

    await this.checkProjectAccess(finding.projectId, user);

    this.assertMayEdit(finding, user);

    // `imagePaths` is the ordered list of PoCs; `imagePath` (one PoC) is still accepted as before.
    const images = data.imagePaths !== undefined
      ? splitPocImagePaths(data.imagePaths)
      : { imagePath: data.imagePath ? assertPocKey(data.imagePath) : null, extraImagePaths: [] as string[] };
    await this.assertEvidenceUnused([images.imagePath, ...images.extraImagePaths].filter((p): p is string => !!p), { findingId, stepId: NEW_STEP });

    return this.prisma.pocStep.create({
      data: {
        findingId,
        stepNo: data.stepNo,
        description: data.description,
        imagePath: images.imagePath ?? undefined,
        extraImagePaths: images.extraImagePaths,
      },
    });
  }

  async updatePocStep(findingId: string, stepId: string, data: { stepNo?: number; description?: string; imagePath?: string; imagePaths?: string[] }, user: User) {
    const finding = await this.prisma.finding.findUnique({
      where: { id: findingId },
      include: { project: true },
    });

    if (!finding) {
      throw new NotFoundException('Finding not found');
    }

    await this.checkProjectAccess(finding.projectId, user);
    this.assertMayEdit(finding, user);

    const step = await this.prisma.pocStep.findUnique({ where: { id: stepId } });
    if (!step || step.findingId !== findingId) {
      throw new NotFoundException('POC step not found');
    }

    // `imagePaths` replaces the whole ordered list (add, remove or reorder PoCs); a single `imagePath` keeps its
    // old meaning of "replace the first PoC" and leaves the others where they are.
    let images: { imagePath: string | null; extraImagePaths: string[] } | undefined;
    if (data.imagePaths !== undefined) {
      images = splitPocImagePaths(data.imagePaths);
    } else if (data.imagePath != null) {
      images = { imagePath: assertPocKey(data.imagePath), extraImagePaths: step.extraImagePaths };
    }
    if (images) {
      await this.assertEvidenceUnused([images.imagePath, ...images.extraImagePaths].filter((p): p is string => !!p), { findingId, stepId });
    }

    return this.prisma.pocStep.update({
      where: { id: stepId },
      data: {
        ...(data.stepNo !== undefined && { stepNo: data.stepNo }),
        ...(data.description !== undefined && { description: data.description }),
        ...(images && { imagePath: images.imagePath, extraImagePaths: images.extraImagePaths }),
      },
    });
  }

  async removePocStep(findingId: string, stepId: string, user: User) {
    const finding = await this.prisma.finding.findUnique({
      where: { id: findingId },
      include: { project: true },
    });

    if (!finding) {
      throw new NotFoundException('Finding not found');
    }

    await this.checkProjectAccess(finding.projectId, user);
    this.assertMayEdit(finding, user);

    const step = await this.prisma.pocStep.findUnique({ where: { id: stepId } });
    if (!step || step.findingId !== findingId) {
      throw new NotFoundException('POC step not found');
    }

    await this.prisma.pocStep.delete({ where: { id: stepId } });
    return { message: 'POC step deleted' };
  }
}
