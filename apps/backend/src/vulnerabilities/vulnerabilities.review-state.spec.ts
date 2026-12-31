import { BadRequestException } from '@nestjs/common';
import { VulnerabilitiesService } from './vulnerabilities.service';

// Approve and reject decide a pending request; they never change an entry that has already been decided.
function setup(status: string) {
  const row: any = { id: 'v1', name: 'n', status, requestedById: 'u1' };
  const prisma: any = {
    vulnerability: {
      findUnique: jest.fn(async () => ({ ...row })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.status !== row.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
  };
  const audit: any = { log: jest.fn() };
  const notifications: any = { create: jest.fn() };
  const svc = new VulnerabilitiesService(prisma, notifications, audit);
  return { svc, row, audit, notifications };
}

describe('vulnerability request review', () => {
  it.each([
    ['approve', 'APPROVED'],
    ['reject', 'REJECTED'],
  ] as const)('%s decides a pending request', async (verb, status) => {
    const t = setup('PENDING');
    await expect(t.svc[verb]('v1', 'tl')).resolves.toMatchObject({ status });
    expect(t.notifications.create).toHaveBeenCalledTimes(1);
    expect(t.audit.log).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['reject', 'APPROVED'],
    ['approve', 'REJECTED'],
    ['approve', 'APPROVED'],
  ] as const)('%s refuses an entry that is %s', async (verb, status) => {
    const t = setup(status);
    await expect(t.svc[verb]('v1', 'tl')).rejects.toBeInstanceOf(BadRequestException);
    expect(t.row.status).toBe(status);
    expect(t.notifications.create).not.toHaveBeenCalled();
    expect(t.audit.log).not.toHaveBeenCalled();
  });
});
