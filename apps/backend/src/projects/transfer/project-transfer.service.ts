import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ComplianceType, FindingStatus, ProjectStatus, ReportFormat, TemplateCategory, TemplateSubType, User, VulnerabilityCategory } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { asksAboutAiFeatures } from '../../common/ai-features';
import { assertCan, permissionRules } from '../../common/permissions';
import { VULN_INCLUDE } from '../../common/finding-vulnerability.util';
import { sniffImageType } from '../../common/upload-security.util';
import { StorageService } from '../../reports/storage.service';
import { assertValidClassification, eligibleForProject } from '../../reports/template-subtypes';
import { ProjectsService } from '../projects.service';
import {
  DATE_FIELDS, JSON_FIELDS, PackagedFinding, ProjectPackage, TEXT_FIELDS, Vuln, readPackage, writePackage,
} from './project-package';

const PASSPHRASE_MIN = 8;
const SAME_AS_LIBRARY = ['name', 'severity', 'cvssScore', 'cvssVector', 'description', 'impact', 'remediation', 'references', 'cveId', 'cweId'] as const;

type Actor = { ipAddress: string; userAgent: string };

const oneOf = <T extends Record<string, string>>(values: T, v: string | null, what: string): T[keyof T] => {
  if (!v || !Object.values(values).includes(v)) throw new BadRequestException(`Not a valid project file (${what}).`);
  return v as T[keyof T];
};

@Injectable()
export class ProjectTransferService {
  private readonly logger = new Logger(ProjectTransferService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async export(projectId: string, passphrase: unknown, user: User, actor: Actor) {
    assertCan(user, 'findings.view');
    if (passphrase && (typeof passphrase !== 'string' || passphrase.length < PASSPHRASE_MIN)) {
      throw new BadRequestException(`Use a passphrase of at least ${PASSPHRASE_MIN} characters, or none.`);
    }
    // The same access rule as opening the project.
    await this.projects.findOne(projectId, user);
    const project: any = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { findings: { include: { ...VULN_INCLUDE, pocSteps: { orderBy: { stepNo: 'asc' } } }, orderBy: { createdAt: 'asc' } } },
    });

    const images = new Map<string, Buffer>();
    const names = new Map<string, string>();
    const pack = async (storageKey: string) => {
      let name = names.get(storageKey);
      if (!name) {
        name = `files/${names.size + 1}`;
        names.set(storageKey, name);
        const bytes = await this.storage.getFile(storageKey).catch(() => {
          throw new BadRequestException('A PoC image of this project is missing from storage, so it cannot be exported completely.');
        });
        images.set(name, bytes);
      }
      return name;
    };

    const findings: PackagedFinding[] = [];
    for (const f of project.findings) {
      const v = f.vulnerability ?? f.projectVulnerability;
      const evidence: string[] = [];
      for (const k of f.evidencePaths) evidence.push(await pack(k));
      const steps = [];
      for (const s of f.pocSteps) {
        const stepImages: string[] = [];
        for (const k of [s.imagePath, ...s.extraImagePaths].filter(Boolean)) stepImages.push(await pack(k as string));
        steps.push({ stepNo: s.stepNo, description: s.description, images: stepImages });
      }
      findings.push({
        vulnerability: {
          name: v.name, severity: v.severity, cvssScore: v.cvssScore, cvssVector: v.cvssVector, cvssVectorSource: v.cvssVectorSource ?? null,
          description: v.description, impact: v.impact, remediation: v.remediation, references: v.references, cveId: v.cveId, cweId: v.cweId,
          category: f.vulnerability?.category ?? null,
          projectOnly: f.projectVulnerability
            ? { source: f.projectVulnerability.source, sourceKey: f.projectVulnerability.sourceKey, classification: f.projectVulnerability.classification }
            : null,
        },
        testerNotes: f.testerNotes, status: f.status, affectedInstances: f.affectedInstances, authenticationType: f.authenticationType,
        proofOfConcept: f.proofOfConcept, vulnerabilityDependency: f.vulnerabilityDependency, reportStatus: f.reportStatus,
        closureRemarks: f.closureRemarks, cvssScoreOverride: f.cvssScoreOverride, cvssVectorOverride: f.cvssVectorOverride,
        createdAt: f.createdAt.toISOString(), evidence, steps,
      });
    }

    const data: ProjectPackage = { project: {}, findings };
    for (const k of [...TEXT_FIELDS, ...JSON_FIELDS, 'status', 'complianceType', 'category', 'subType', 'totalScopeCount', 'reportVersionCounter', 'aiFeatures']) data.project[k] = project[k];
    for (const k of DATE_FIELDS) data.project[k] = project[k]?.toISOString() ?? null;

    const file = await writePackage(data, images, (passphrase as string) || undefined);
    await this.audit.log({ actorId: user.id, action: 'PROJECT_EXPORTED', targetType: 'PROJECT', targetId: projectId, details: { encrypted: Boolean(passphrase), findings: findings.length }, ...actor });
    const safe = `${project.clientName} ${project.name}`.replace(/[^A-Za-z0-9._ -]+/g, '_').trim().slice(0, 100);
    return { file, fileName: `${safe || 'project'}.pmisproject` };
  }

  async import(file: Buffer | undefined, passphrase: unknown, user: User, actor: Actor) {
    // Importing creates findings, so it needs that permission as well as creating projects.
    assertCan(user, 'findings.add');
    if (!file) throw new BadRequestException('Choose a .pmisproject file.');
    const { data, images } = await readPackage(file, typeof passphrase === 'string' ? passphrase : undefined);
    const p = data.project;
    const category = oneOf(TemplateCategory, p.category, 'category');
    const subType = oneOf(TemplateSubType, p.subType, 'testing type');
    assertValidClassification(category, subType);
    let status = oneOf(ProjectStatus, p.status, 'status');
    const complianceType = p.complianceType ? oneOf(ComplianceType, p.complianceType, 'compliance type') : null;
    for (const f of data.findings) oneOf(FindingStatus, f.status, 'finding status');
    // The file is the sender's word. A role that may not approve findings gets drafts, as when it adds them itself.
    if (!permissionRules.can(user.role, 'findings.change_status')) {
      for (const f of data.findings) f.status = FindingStatus.DRAFT;
      status = data.findings.length ? ProjectStatus.IN_PROGRESS : ProjectStatus.NOT_STARTED;
    }

    // Store the images first, under new names; they are removed again if the project cannot be created.
    const keys = new Map<string, string>();
    try {
      for (const [name, bytes] of images) {
        const type = sniffImageType(bytes);
        if (!type) throw new BadRequestException('Not a valid project file: an attachment is not an image.');
        const storageKey = `poc/${randomUUID()}_imported.${type === 'image/jpeg' ? 'jpg' : type.slice(6)}`;
        await this.storage.uploadFile(storageKey, bytes, type);
        keys.set(name, storageKey);
      }

      const template = await this.prisma.reportTemplate.findFirst({
        where: { isActive: true, category, ...eligibleForProject(category, subType), reportFormat: ReportFormat.WORD },
        orderBy: { effectiveFrom: 'desc' },
      });

      const project = await this.prisma.$transaction(async (tx) => {
        const fields: any = {
          category, subType, status, complianceType, totalScopeCount: p.totalScopeCount, reportVersionCounter: p.reportVersionCounter ?? 0,
          aiFeatures: asksAboutAiFeatures(subType) && p.aiFeatures,
          testerId: user.id, tlId: user.assignedTlId || user.id, templateId: template?.id,
        };
        for (const k of TEXT_FIELDS) fields[k] = p[k];
        for (const k of DATE_FIELDS) if (p[k]) fields[k] = new Date(p[k]);
        for (const k of JSON_FIELDS) if (p[k] !== null) fields[k] = p[k];
        const created = await tx.project.create({ data: fields });

        const own = new Map<string, string>();
        let n = 0;
        for (const f of data.findings) {
          const link = await this.vulnerabilityFor(tx, created.id, f.vulnerability, own, ++n);
          await tx.finding.create({
            data: {
              projectId: created.id, ...link, createdById: user.id, createdAt: new Date(f.createdAt),
              testerNotes: f.testerNotes, status: f.status as FindingStatus, affectedInstances: f.affectedInstances,
              authenticationType: f.authenticationType, proofOfConcept: f.proofOfConcept, vulnerabilityDependency: f.vulnerabilityDependency,
              reportStatus: f.reportStatus, closureRemarks: f.closureRemarks, cvssScoreOverride: f.cvssScoreOverride,
              cvssVectorOverride: f.cvssVectorOverride, evidencePaths: f.evidence.map((i) => keys.get(i)!),
              pocSteps: {
                create: f.steps.map((s) => ({
                  stepNo: s.stepNo, description: s.description,
                  imagePath: s.images[0] ? keys.get(s.images[0])! : null, extraImagePaths: s.images.slice(1).map((i) => keys.get(i)!),
                })),
              },
            },
          });
        }
        return created;
      }, { timeout: 120_000 });

      await this.audit.log({ actorId: user.id, action: 'PROJECT_IMPORTED', targetType: 'PROJECT', targetId: project.id, details: { findings: data.findings.length }, ...actor });
      return { id: project.id, name: project.name, findings: data.findings.length, images: keys.size };
    } catch (error) {
      for (const storageKey of keys.values()) {
        await this.storage.deleteFile(storageKey).catch(() => this.logger.warn(`Could not remove ${storageKey} after a failed import`));
      }
      throw error;
    }
  }

  /**
   * The library entry, only when it says exactly what the exported finding said; otherwise a copy that belongs to the
   * imported project. An import never adds to or changes the shared Vulnerability DB, which has its own approval.
   */
  private async vulnerabilityFor(tx: any, projectId: string, v: Vuln, own: Map<string, string>, n: number) {
    if (!v.projectOnly) {
      const where: any = { status: 'APPROVED', isActive: true };
      for (const k of SAME_AS_LIBRARY) where[k] = v[k];
      if (v.category) where.category = oneOf(VulnerabilityCategory, v.category, 'vulnerability category');
      const found = await tx.vulnerability.findFirst({ where, select: { id: true } });
      if (found) return { vulnId: found.id };
    }
    // 'import' is how PMIS already marks a project's own PT finding; a scan import keeps its own source.
    const only = v.projectOnly ?? { source: 'import', sourceKey: `transfer:${n}`, classification: 'PT Finding' };
    const unique = `${only.source}\u0000${only.sourceKey}`;
    let id = own.get(unique);
    if (!id) {
      const { projectOnly: _o, category: _c, ...fields } = v;
      id = (await tx.projectVulnerability.create({ data: { projectId, ...fields, ...only }, select: { id: true } })).id as string;
      own.set(unique, id);
    }
    return { projectVulnId: id };
  }
}
