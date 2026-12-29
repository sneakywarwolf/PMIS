import { NotificationsService } from '../notifications/notifications.service';
import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRole, ProjectStatus } from '@prisma/client';
import { ProjectsService } from './projects.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { ProjectPurgeService } from '../common/project-purge.service';

function project(overrides: any = {}) {
  return {
    id: 'p1',
    testerId: 'tester-1',
    tlId: 'tl-1',
    status: ProjectStatus.IN_PROGRESS,
    startDate: new Date('2026-01-01T00:00:00.000Z'),
    tester: { id: 'tester-1', assignedTlId: 'tl-1' },
    tl: { id: 'tl-1' },
    ...overrides,
  };
}

function actor(role: UserRole, id: string) {
  return { id, role } as any;
}

describe('ProjectsService.update — start date editing', () => {
  let service: ProjectsService;
  let prisma: { project: { findUnique: jest.Mock; update: jest.Mock } };
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    prisma = {
      project: { findUnique: jest.fn(), update: jest.fn() },
    };
    audit = { log: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: audit },
        { provide: SettingsService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: ProjectPurgeService, useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(ProjectsService);
  });

  it('rejects a start date edit from a non-tester (e.g. TL)', async () => {
    prisma.project.findUnique.mockResolvedValue(project());

    await expect(
      service.update('p1', { startDate: '2026-02-01' } as any, actor(UserRole.TEAM_LEAD, 'tl-1'), '1.2.3.4', 'jest'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('sets startDateChangedAt when the assigned tester actually changes the start date', async () => {
    prisma.project.findUnique.mockResolvedValue(project());
    prisma.project.update.mockResolvedValue({ id: 'p1' });

    await service.update('p1', { startDate: '2026-02-01' } as any, actor(UserRole.TESTER, 'tester-1'), '1.2.3.4', 'jest');

    const updateArg = prisma.project.update.mock.calls[0][0];
    expect(updateArg.data.startDateChangedAt).toBeInstanceOf(Date);
  });

  it('does not set startDateChangedAt when the tester resubmits the same start date', async () => {
    prisma.project.findUnique.mockResolvedValue(project());
    prisma.project.update.mockResolvedValue({ id: 'p1' });

    await service.update('p1', { startDate: '2026-01-01' } as any, actor(UserRole.TESTER, 'tester-1'), '1.2.3.4', 'jest');

    const updateArg = prisma.project.update.mock.calls[0][0];
    expect(updateArg.data.startDateChangedAt).toBeUndefined();
  });

  it('rejects an end date before the start date, also against the stored one when only one is sent', async () => {
    prisma.project.findUnique.mockResolvedValue(project({ endDate: new Date('2026-03-01T00:00:00.000Z') }));
    const tester = actor(UserRole.TESTER, 'tester-1');
    await expect(service.update('p1', { endDate: '2025-12-31' } as any, tester, 'ip', 'jest')).rejects.toThrow(BadRequestException);
    await expect(service.update('p1', { startDate: '2026-04-01' } as any, tester, 'ip', 'jest')).rejects.toThrow(BadRequestException);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('allows the same day, and an unrelated edit keeps both dates untouched', async () => {
    prisma.project.findUnique.mockResolvedValue(project({ endDate: new Date('2026-03-01T00:00:00.000Z') }));
    prisma.project.update.mockResolvedValue({ id: 'p1' });
    const tester = actor(UserRole.TESTER, 'tester-1');
    await service.update('p1', { endDate: '2026-01-01' } as any, tester, 'ip', 'jest');
    await service.update('p1', { clientName: 'X' } as any, tester, 'ip', 'jest');
    const data = prisma.project.update.mock.calls[1][0].data;
    expect(data).not.toHaveProperty('startDate');
    expect(data).not.toHaveProperty('endDate');
  });
});

describe('ProjectsService.remove', () => {
  let service: ProjectsService;
  let audit: { log: jest.Mock };
  let projectPurge: { loadPurgeableProject: jest.Mock; purgeProject: jest.Mock };
  let prisma: any;
  const admin = { id: 'admin-1', role: 'ADMIN' } as any;

  beforeEach(async () => {
    audit = { log: jest.fn() };
    projectPurge = { loadPurgeableProject: jest.fn(), purgeProject: jest.fn() };
    prisma = { project: { findUnique: jest.fn().mockResolvedValue({ id: 'p1', testerId: 't1', tlId: 'tl1', tester: { assignedTlId: 'tl1' } }) } };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: audit },
        { provide: SettingsService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: ProjectPurgeService, useValue: projectPurge },
      ],
    }).compile();
    service = moduleRef.get(ProjectsService);
  });

  it('purges the project and logs a PROJECT_DELETED audit entry', async () => {
    projectPurge.loadPurgeableProject.mockResolvedValue({ id: 'p1' });
    projectPurge.purgeProject.mockResolvedValue({ filesDeleted: 3 });

    const result = await service.remove('p1', admin, '1.2.3.4', 'jest');

    expect(projectPurge.purgeProject).toHaveBeenCalledWith({ id: 'p1' });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'admin-1', action: 'PROJECT_DELETED', targetId: 'p1', details: { filesDeleted: 3 } }),
    );
    expect(result.filesDeleted).toBe(3);
  });

  it('throws NotFoundException when the project does not exist', async () => {
    prisma.project.findUnique.mockResolvedValue(null);

    await expect(service.remove('missing', admin, '1.2.3.4', 'jest')).rejects.toThrow('Project not found');
    expect(projectPurge.purgeProject).not.toHaveBeenCalled();
  });

  // "Delete projects" is delegable in Settings > RBAC; it must stay inside the caller's own team.
  it.each([
    [{ id: 'tl-other', role: 'TEAM_LEAD' }],
    [{ id: 'avp-other', role: 'AVP' }],
    [{ id: 't9', role: 'TESTER' }],
  ])('refuses to delete a project outside the caller scope (%p)', async (actor) => {
    await expect(service.remove('p1', actor as any, '1.2.3.4', 'jest')).rejects.toThrow('Access denied');
    expect(projectPurge.purgeProject).not.toHaveBeenCalled();
  });

  it('lets a Team Lead delete a project of their own team', async () => {
    projectPurge.loadPurgeableProject.mockResolvedValue({ id: 'p1' });
    projectPurge.purgeProject.mockResolvedValue({ filesDeleted: 0 });
    await expect(service.remove('p1', { id: 'tl1', role: 'TEAM_LEAD' } as any, 'ip', 'ua')).resolves.toBeDefined();
  });
});

describe('ProjectsService.update — completed projects', () => {
  let service: ProjectsService;
  let prisma: any;
  let audit: { log: jest.Mock };
  const done = (o: any = {}) => project({ status: ProjectStatus.COMPLETED, name: 'Old', clientName: 'Acme', scope: 'S', location: null, customFieldValues: { a: '1' }, endDate: new Date('2026-03-01T00:00:00.000Z'), generatedAt: new Date('2026-02-01'), ...o });
  const tester = { id: 'tester-1', role: UserRole.TESTER, username: 'tess', fullName: null } as any;

  beforeEach(async () => {
    prisma = {
      project: { findUnique: jest.fn(), update: jest.fn(async ({ data }) => ({ id: 'p1', name: data.name ?? 'Old', ...data })), },
      projectChange: { createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn(),
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    audit = { log: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: audit },
        { provide: NotificationsService, useValue: {} },
        { provide: ProjectPurgeService, useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(ProjectsService);
  });

  const edit = (dto: any, who = tester) => {
    prisma.project.findUnique.mockResolvedValue(done());
    return service.update('p1', dto, who, '1.2.3.4', 'jest');
  };

  it('lets the owning tester edit, records only real changes with old/new values and the actor', async () => {
    await edit({ name: 'New', clientName: 'Acme', scope: 'S', location: '', endDate: '2026-03-01', customFieldValues: { a: '2' } });

    const data = prisma.project.update.mock.calls[0][0].data;
    expect(data).toEqual({ name: 'New', customFieldValues: { a: '2' } });
    const rows = prisma.projectChange.createMany.mock.calls[0][0].data;
    expect(rows.map((r: any) => [r.field, r.oldValue, r.newValue])).toEqual([
      ['name', 'Old', 'New'],
      ['customFieldValues.a', '1', '2'],
    ]);
    expect(rows[0]).toMatchObject({ projectId: 'p1', projectName: 'New', changedById: 'tester-1', changedByName: 'tess' });
  });

  it('never touches status, completion date or reports, and a no-op save writes nothing', async () => {
    await edit({ name: 'New' });
    const data = prisma.project.update.mock.calls[0][0].data;
    for (const k of ['status', 'generatedAt', 'reportDocxPath', 'reportPdfPath']) expect(data).not.toHaveProperty(k);

    prisma.project.update.mockClear();
    prisma.projectChange.createMany.mockClear();
    await edit({ name: 'Old', clientName: 'Acme', scope: 'S', location: '', endDate: '2026-03-01', customFieldValues: { a: '1' } });
    expect(prisma.project.update).not.toHaveBeenCalled();
    expect(prisma.projectChange.createMany).not.toHaveBeenCalled();
  });

  it('keeps a chronological row per edit instead of overwriting earlier history', async () => {
    await edit({ name: 'B' });
    await edit({ name: 'C' });
    expect(prisma.projectChange.createMany).toHaveBeenCalledTimes(2);
  });

  it('still denies users without access, including direct API calls', async () => {
    await expect(edit({ name: 'X' }, { id: 'other', role: UserRole.TESTER } as any)).rejects.toThrow(ForbiddenException);
    await expect(edit({ name: 'X' }, { id: 'tl-9', role: UserRole.TEAM_LEAD } as any)).rejects.toThrow(ForbiddenException);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('records nothing and uses no transaction for a project that is not completed', async () => {
    prisma.project.findUnique.mockResolvedValue(project());
    prisma.project.update.mockResolvedValue({ id: 'p1' });
    await service.update('p1', { name: 'New' } as any, tester, '1.2.3.4', 'jest');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.projectChange.createMany).not.toHaveBeenCalled();
    expect(prisma.project.update.mock.calls[0][0].data).toEqual({ name: 'New' });
  });

  it('Client SPOC fields save on a normal project and are change-tracked on a completed one', async () => {
    const dto = { clientSpocName: 'Priya', clientSpocDesignation: 'CISO', clientSpocEmail: 'p@acme.com' };

    prisma.project.findUnique.mockResolvedValue(project());
    prisma.project.update.mockResolvedValue({ id: 'p1' });
    await service.update('p1', dto as any, tester, '1.2.3.4', 'jest');
    expect(prisma.project.update.mock.calls[0][0].data).toEqual(dto);
    expect(prisma.projectChange.createMany).not.toHaveBeenCalled();

    prisma.project.update.mockClear();
    prisma.project.findUnique.mockResolvedValue(done({ clientSpocName: 'Priya', clientSpocDesignation: null, clientSpocEmail: null }));
    await service.update('p1', dto as any, tester, '1.2.3.4', 'jest');
    expect(prisma.project.update.mock.calls[0][0].data).toEqual({ clientSpocDesignation: 'CISO', clientSpocEmail: 'p@acme.com' }); // unchanged name not written
    const rows = prisma.projectChange.createMany.mock.calls[0][0].data;
    expect(rows.map((r: any) => [r.field, r.oldValue, r.newValue])).toEqual([
      ['clientSpocDesignation', expect.anything(), 'CISO'],
      ['clientSpocEmail', expect.anything(), 'p@acme.com'],
    ]);
  });

  it('shows change history to leads/admins only', async () => {
    prisma.project.findUnique.mockResolvedValue({ ...done(), tester: { assignedTlId: 'tl-1' }, tl: {}, findings: [] });
    const asLead: any = await service.findOne('p1', { id: 'tl-1', role: UserRole.TEAM_LEAD } as any);
    expect(asLead.changes).toEqual([]);
    expect(prisma.projectChange.findMany).toHaveBeenCalledTimes(1);
    const asTester: any = await service.findOne('p1', tester);
    expect(asTester).not.toHaveProperty('changes');
    expect(prisma.projectChange.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectsService — report template is selected automatically', () => {
  let service: ProjectsService;
  let prisma: { project: { create: jest.Mock; update: jest.Mock; findUnique: jest.Mock }; reportTemplate: { findFirst: jest.Mock } };

  beforeEach(async () => {
    prisma = {
      project: { create: jest.fn().mockResolvedValue({ id: 'p1', name: 'n', clientName: 'c' }), update: jest.fn(), findUnique: jest.fn() },
      reportTemplate: { findFirst: jest.fn() },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: { log: jest.fn() } },
        { provide: SettingsService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: ProjectPurgeService, useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(ProjectsService);
  });

  const dto = (over: object = {}) => ({ name: 'n', clientName: 'c', category: 'CERT_IN', subType: 'WEB', complianceType: 'CERT_IN', startDate: '2026-01-01', ...over }) as any;

  // Network and SCR projects are never asked about AI features, so they never hold them.
  it.each([['WEB', true], ['API', true], ['MOBILE', true], ['THICK_CLIENT', true], ['NETWORK', false], ['SCR', false]])('%s keeps a ticked AI Features box: %s', async (subType, kept) => {
    await service.create(dto({ subType, aiFeatures: true }), 'tester-1', 'tl-1', 'ip', 'ua');
    expect(prisma.project.create.mock.calls[0][0].data.aiFeatures).toBe(kept);
    const update = (service as any).buildUpdateData({ aiFeatures: true }, { subType, startDate: new Date() });
    expect(update.aiFeatures).toBe(kept);
  });

  it('AI Features is off unless ticked, and an edit that leaves it out does not change it', async () => {
    await service.create(dto(), 'tester-1', 'tl-1', 'ip', 'ua');
    expect(prisma.project.create.mock.calls[0][0].data.aiFeatures).toBe(false);
    expect((service as any).buildUpdateData({ aiFeatures: false }, { subType: 'WEB', startDate: new Date() }).aiFeatures).toBe(false);
    expect((service as any).buildUpdateData({ name: 'x' }, { subType: 'WEB', startDate: new Date() })).not.toHaveProperty('aiFeatures');
  });

  it('Cert-In Web: the lookup is exact (no Application umbrella); the template found is saved on the project', async () => {
    prisma.reportTemplate.findFirst.mockResolvedValue({ id: 'app-tpl' });
    await service.create(dto(), 'tester-1', 'tl-1', 'ip', 'ua');
    const where = prisma.reportTemplate.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({ isActive: true, category: 'CERT_IN', reportFormat: 'WORD' });
    expect(JSON.stringify(where)).not.toContain('APPLICATION');
    expect(prisma.project.create.mock.calls[0][0].data.templateId).toBe('app-tpl');
  });

  it('Network and PCI/VAPT never match the Application template', async () => {
    prisma.reportTemplate.findFirst.mockResolvedValue({ id: 't' });
    await service.create(dto({ subType: 'NETWORK' }), 'tester-1', 'tl-1', 'ip', 'ua');
    await service.create(dto({ category: 'PCI', complianceType: 'PCI' }), 'tester-1', 'tl-1', 'ip', 'ua');
    for (const call of prisma.reportTemplate.findFirst.mock.calls) expect(JSON.stringify(call[0].where)).not.toContain('APPLICATION');
  });

  it('NPCI projects look up NPCI templates only; mismatched or invalid classification is rejected', async () => {
    prisma.reportTemplate.findFirst.mockResolvedValue(null);
    await service.create(dto({ category: 'NPCI', complianceType: 'NPCI', subType: 'THICK_CLIENT' }), 'tester-1', 'tl-1', 'ip', 'ua');
    expect(prisma.reportTemplate.findFirst.mock.calls[0][0].where).toMatchObject({ category: 'NPCI' });
    await expect(service.create(dto({ complianceType: 'PCI' }), 'tester-1', 'tl-1', 'ip', 'ua')).rejects.toThrow('must match');
    await expect(service.create(dto({ subType: 'APPLICATION' }), 'tester-1', 'tl-1', 'ip', 'ua')).rejects.toThrow('Testing Type');
  });

  it('editing the Compliance Type moves the template category with it', async () => {
    prisma.project.findUnique.mockResolvedValue(project({ subType: 'WEB' }));
    await service.update('p1', { complianceType: 'NPCI' } as any, actor(UserRole.ADMIN, 'a1'), 'ip', 'ua');
    expect(prisma.project.update.mock.calls[0][0].data).toMatchObject({ complianceType: 'NPCI', category: 'NPCI' });
  });

  it('resending an unchanged Compliance Type does not re-categorise a legacy project', async () => {
    prisma.project.findUnique.mockResolvedValue(project({ subType: 'WEB', category: 'PCI', complianceType: 'VAPT' }));
    await service.update('p1', { complianceType: 'VAPT', name: 'x' } as any, actor(UserRole.ADMIN, 'a1'), 'ip', 'ua');
    expect(prisma.project.update.mock.calls[0][0].data).not.toHaveProperty('category');
  });

  it('a template id sent by a client is ignored on create and on update; no match leaves the project without one', async () => {
    prisma.reportTemplate.findFirst.mockResolvedValue(null);
    await service.create(dto({ templateId: 'chosen-by-user' }), 'tester-1', 'tl-1', 'ip', 'ua');
    expect(prisma.project.create.mock.calls[0][0].data.templateId).toBeUndefined();

    prisma.project.findUnique.mockResolvedValue(project());
    await service.update('p1', { templateId: 'chosen-by-user', name: 'x' } as any, actor(UserRole.ADMIN, 'a1'), 'ip', 'ua');
    expect(prisma.project.update.mock.calls[0][0].data).not.toHaveProperty('templateId');
  });
});
