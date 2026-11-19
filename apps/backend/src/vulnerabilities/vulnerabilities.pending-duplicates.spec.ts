import { VulnerabilitiesService } from './vulnerabilities.service';

const svc = (rows: any[], same: any[]) => {
  const prisma: any = { vulnerability: { findMany: jest.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce(same) } };
  return { service: new (VulnerabilitiesService as any)(prisma, {}, {}) as VulnerabilitiesService, prisma };
};

describe('Pending approval: duplicate name marker', () => {
  const pending = (id: string, name: string) => ({ id, name, status: 'PENDING', severity: 'High', requestedBy: null });

  it('marks a request whose name already exists (ignoring case and spaces), listing the other records', async () => {
    const { service } = svc(
      [pending('n1', 'SQL Injection')],
      [{ id: 'a1', name: ' sql injection ', status: 'APPROVED', severity: 'Critical' }, { id: 'n1', name: 'SQL Injection', status: 'PENDING', severity: 'High' }],
    );
    const [row] = (await service.findPending()) as any[];
    expect(row.duplicates).toEqual([{ id: 'a1', status: 'APPROVED', severity: 'Critical' }]); // never itself
  });

  it('a request with a unique name has no duplicates; a name that only partly matches is not one', async () => {
    const { service } = svc([pending('n1', 'XSS')], [{ id: 'a1', name: 'Reflected XSS', status: 'APPROVED', severity: 'Low' }]);
    expect(((await service.findPending()) as any[])[0].duplicates).toEqual([]);
  });

  it('two pending requests of one name mark each other; nothing is blocked', async () => {
    const { service } = svc([pending('n1', 'CSRF'), pending('n2', 'csrf')], [{ id: 'n1', name: 'CSRF', status: 'PENDING', severity: 'High' }, { id: 'n2', name: 'csrf', status: 'PENDING', severity: 'High' }]);
    const rows = (await service.findPending()) as any[];
    expect(rows.map((r) => r.duplicates.map((d: any) => d.id))).toEqual([['n2'], ['n1']]);
  });

  it('no pending requests: no second query', async () => {
    const { service, prisma } = svc([], []);
    expect(await service.findPending()).toEqual([]);
    expect(prisma.vulnerability.findMany).toHaveBeenCalledTimes(1);
  });
});
