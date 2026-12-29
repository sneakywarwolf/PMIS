import { UserRole } from '@prisma/client';
import { FindingsService } from './findings.service';

describe('finding search', () => {
  const findMany = jest.fn().mockResolvedValue([
    { id: 'f1', projectId: 'p1', project: { clientName: 'Acme' }, vulnerability: null, projectVulnerability: { name: 'SQL Injection', severity: 'High' } },
  ]);
  const service = Object.assign(Object.create(FindingsService.prototype), { prisma: { finding: { findMany } } }) as FindingsService;
  beforeEach(() => findMany.mockClear());

  it('looks only in projects the caller may open', async () => {
    await service.search('sql', { id: 'u1', role: UserRole.TESTER } as any);
    expect(findMany.mock.calls[0][0].where.project).toEqual({ testerId: 'u1' });
    await service.search('sql', { id: 'u2', role: UserRole.TEAM_LEAD } as any);
    expect(findMany.mock.calls[1][0].where.project).toEqual({ OR: [{ tlId: 'u2' }, { tester: { assignedTlId: 'u2' } }] });
  });

  it('returns the name from either source, and nothing for a very short or non-text query', async () => {
    await expect(service.search(' sql ', { role: UserRole.ADMIN } as any)).resolves.toEqual([
      { id: 'f1', projectId: 'p1', clientName: 'Acme', name: 'SQL Injection', severity: 'High' },
    ]);
    findMany.mockClear();
    await expect(service.search('a', {} as any)).resolves.toEqual([]);
    await expect(service.search(['sql'], {} as any)).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
