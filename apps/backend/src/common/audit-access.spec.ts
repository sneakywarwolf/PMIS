import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { build, WRONG } from '../auth/lockout.test-helpers';
import { UsersService } from '../users/users.service';
import { VulnerabilitiesService } from '../vulnerabilities/vulnerabilities.service';
import { DashboardService } from '../dashboard/dashboard.service';
import { DocxManipulatorService } from '../reports/docx-manipulator.service';
import { ArcadeController } from '../quiz/arcade/arcade.controller';
import { PERMISSION_KEY } from './permissions';
import { isHeavyRoute } from './rate-limit';

jest.setTimeout(30_000);

describe('login lockout does not tell a real email from an unknown one', () => {
  const spellings = (email: string) => [email, email.replace('a', 'A'), email.replace('l', 'L'), email.replace('i', 'I'), email.replace('c', 'C'), email.toUpperCase()];
  const outcomes = async (email: string) => {
    const t = await build();
    // The real database matches emails without regard to case.
    t.prisma.user.findFirst.mockImplementation(async ({ where }: any) => t.users.find((u) => u.email === where.email.equals.toLowerCase()) ?? null);
    const seen: string[] = [];
    for (const name of spellings(email)) seen.push(await t.auth.validateUser(name, WRONG, 'ip', 'ua').then(() => 'ok', (e) => e.message));
    return seen;
  };

  it('answers every spelling of both the same way', async () => {
    expect(await outcomes('alice@x.com')).toEqual(await outcomes('alice@y.com'));
  });
});

describe('heavy-route rate limit', () => {
  it.each([
    ['POST', '/Reports/Generate'],
    ['POST', '/reports/generate/'],
    ['GET', '/reports/Issue-Log/x/'],
    ['HEAD', '/vulnerabilities/export'],
  ])('covers %s %s', (method, path) => expect(isHeavyRoute(method, path)).toBe(true));
});

describe('CSV export', () => {
  it.each([VulnerabilitiesService, UsersService])('%p quotes a bare carriage return, so it cannot start a formula row', (service: any) => {
    expect(service.prototype.escapeCsv('x\r=1+1')).toBe('"x\r=1+1"');
  });
});

describe('completion stats of another team', () => {
  it('give counts but no project names', async () => {
    const row = { id: 'p', name: 'Secret client', complianceType: 'PCI_DSS', endDate: new Date(), tlId: 'tl2', testerId: 't', status: 'COMPLETED' };
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'tl2', role: 'TEAM_LEAD' }), findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([row]) },
    };
    const service = new DashboardService(prisma);
    const theirs = await service.getTeamCompletionStats('tl2', 'month', false);
    expect(theirs.totalCompleted).toBe(1);
    expect(theirs.portfolio).toEqual([]);
    expect((await service.getTeamCompletionStats('tl2', 'month', true)).portfolio).toHaveLength(1);
  });
});

describe('user permissions', () => {
  const users = (row: any) => {
    const prisma: any = { user: { findUnique: jest.fn().mockResolvedValue(row), findMany: jest.fn().mockResolvedValue([]), update: jest.fn() } };
    return { prisma, svc: new UsersService(prisma, {} as any, {} as any, {} as any, {} as any) };
  };

  it.each([true, false])('users.edit alone cannot set isActive to %s', async (isActive) => {
    const { prisma, svc } = users({ id: 'u2', role: 'TESTER', assignedTlId: 'tl', isActive: !isActive });
    await expect(svc.update('u2', { isActive } as any, 'tl', 'ip', 'ua', 'TEAM_LEAD')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('a Tester allowed to list users sees their own team only', async () => {
    const { prisma, svc } = users({ id: 'adm', role: 'ADMIN', assignedTlId: null });
    await svc.findAll({ id: 't1', role: 'TESTER', assignedTlId: 'tl' } as any);
    expect(prisma.user.findMany.mock.calls[0][0].where.AND).toEqual({ OR: [{ id: 't1' }, { id: 'tl' }, { assignedTlId: 'tl' }] });
    await svc.findAll({ id: 't1', role: 'TESTER', assignedTlId: null } as any);
    expect(prisma.user.findMany.mock.calls[1][0].where.AND).toEqual({ id: 't1' });
    for (const assignedTlId of ['tl', null]) {
      await expect(svc.findOne('adm', { id: 't1', role: 'TESTER', assignedTlId } as any)).rejects.toBeInstanceOf(NotFoundException);
    }
  });
});

describe('proposing an edit', () => {
  it.each(['PENDING', 'REJECTED'])('is refused for a %s entry, whose content is not the caller\'s to read', async (status) => {
    const prisma: any = { vulnerability: { findUnique: jest.fn().mockResolvedValue({ id: 'v', isActive: true, status }) }, vulnerabilityChangeRequest: { create: jest.fn() } };
    const svc = new VulnerabilitiesService(prisma, {} as any, {} as any);
    await expect(svc.createChangeRequest('v', {}, 'u')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.vulnerabilityChangeRequest.create).not.toHaveBeenCalled();
  });
});

describe('arcade', () => {
  it('needs the quiz.play permission', () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, ArcadeController)).toBe('quiz.play');
  });
});

describe('report placeholders', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  it('are resolved once: a placeholder inside inserted text is printed, not expanded again', () => {
    const doc = new DOMParser().parseFromString(`<w:document xmlns:w="${W}"><w:p><w:r><w:t>{Title} then {Title}</w:t></w:r></w:p></w:document>`, 'text/xml');
    const para = doc.getElementsByTagNameNS(W, 'p')[0];
    const value = '{Title}{Title} end';
    (new (DocxManipulatorService as any)() as any).replacePlaceholdersInParagraph(para, () => value);
    expect(new XMLSerializer().serializeToString(para)).toContain(`>${value} then ${value}<`);
  });
});
