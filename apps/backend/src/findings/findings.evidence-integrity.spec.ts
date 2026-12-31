import { FindingStatus, UserRole } from '@prisma/client';
import { FindingsService } from './findings.service';

// Evidence keys stay with the finding that owns them, and a tester changes PoC steps only while the finding is a draft.
const key = (name: string) => `poc/11111111-2222-3333-4444-555555555555_${name}.png`;
const tester = { id: 't1', role: UserRole.TESTER } as any;
const lead = { id: 'l1', role: UserRole.TEAM_LEAD } as any;

/** A small store that answers the reference queries the way Postgres would for these where-clauses. */
function setup(status: FindingStatus = FindingStatus.DRAFT) {
  const findings = [
    { id: 'mine', projectId: 'pA', createdById: 't1', status, evidencePaths: [] as string[], project: { testerId: 't1' } },
    { id: 'theirs', projectId: 'pB', createdById: 't2', status, evidencePaths: [key('victim-evidence')], project: { testerId: 't2' } },
  ];
  const steps = [
    { id: 's-mine', findingId: 'mine', imagePath: key('own-step'), extraImagePaths: [] as string[] },
    { id: 's-theirs', findingId: 'theirs', imagePath: key('victim-first'), extraImagePaths: [key('victim-extra')] },
  ];
  const idOk = (where: any, id: string) => where === undefined || where.not !== id;
  const prisma: any = {
    finding: {
      findUnique: jest.fn(async ({ where }: any) => findings.find((f) => f.id === where.id)),
      findFirst: jest.fn(async ({ where }: any) => findings.find((f) => idOk(where.id, f.id) && f.evidencePaths.some((p) => where.evidencePaths.hasSome.includes(p))) ?? null),
      update: jest.fn(async () => ({ vulnerability: {}, pocSteps: [] })),
    },
    pocStep: {
      findUnique: jest.fn(async ({ where }: any) => steps.find((s) => s.id === where.id)),
      findFirst: jest.fn(async ({ where }: any) => {
        const [first, extra] = where.OR;
        return steps.find((s) => idOk(where.id, s.id) && idOk(where.findingId, s.findingId)
          && (first.imagePath.in.includes(s.imagePath) || s.extraImagePaths.some((p) => extra.extraImagePaths.hasSome.includes(p)))) ?? null;
      }),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
      delete: jest.fn(async () => ({})),
    },
  };
  const svc = new FindingsService(prisma, { log: jest.fn() } as any, {} as any);
  jest.spyOn(svc, 'checkProjectAccess').mockResolvedValue({} as any);
  return { svc, prisma };
}
const update = (svc: FindingsService, data: any) => svc.update('mine', data, tester, 'ip', 'ua');

describe('evidence keys', () => {
  it.each(['victim-evidence', 'victim-first', 'victim-extra'])('a finding cannot take another finding\'s %s', async (name) => {
    const { svc, prisma } = setup();
    await expect(update(svc, { evidencePaths: [key(name)] })).rejects.toThrow(/already attached/);
    await expect(svc.addPocStep('mine', { stepNo: 2, description: 'd', imagePaths: [key(name)] }, tester)).rejects.toThrow(/already attached/);
    await expect(svc.updatePocStep('mine', 's-mine', { imagePaths: [key(name)] }, tester)).rejects.toThrow(/already attached/);
    await expect(svc.updatePocStep('mine', 's-mine', { imagePath: key(name) }, tester)).rejects.toThrow(/already attached/);
    expect(prisma.finding.update).not.toHaveBeenCalled();
    expect(prisma.pocStep.create).not.toHaveBeenCalled();
    expect(prisma.pocStep.update).not.toHaveBeenCalled();
  });

  it('a step keeps its own images, and a finding may list what its own steps hold', async () => {
    const { svc } = setup();
    await expect(svc.updatePocStep('mine', 's-mine', { imagePaths: [key('own-step'), key('new')] }, tester)).resolves.toBeDefined();
    await expect(update(svc, { evidencePaths: [key('own-step')] })).resolves.toBeDefined();
  });

  it('a second step cannot reuse the first step\'s image', async () => {
    const { svc } = setup();
    await expect(svc.addPocStep('mine', { stepNo: 2, description: 'd', imagePaths: [key('own-step')] }, tester)).rejects.toThrow(/another step/);
  });
});

describe('PoC steps after the finding leaves draft', () => {
  const calls = (svc: FindingsService, user: any) => [
    () => svc.addPocStep('mine', { stepNo: 2, description: 'd' }, user),
    () => svc.updatePocStep('mine', 's-mine', { description: 'changed after review' }, user),
    () => svc.removePocStep('mine', 's-mine', user),
  ];
  const other = Object.values(FindingStatus).filter((s) => s !== FindingStatus.DRAFT);

  it.each(other)('a tester cannot add, change or delete them when %s', async (status) => {
    const { svc, prisma } = setup(status);
    for (const call of calls(svc, tester)) await expect(call()).rejects.toThrow('Cannot edit this finding');
    expect(prisma.pocStep.create).not.toHaveBeenCalled();
    expect(prisma.pocStep.update).not.toHaveBeenCalled();
    expect(prisma.pocStep.delete).not.toHaveBeenCalled();
  });

  it('a team lead still can, and a tester still can on a draft', async () => {
    for (const call of calls(setup(other[0]).svc, lead)) await expect(call()).resolves.toBeDefined();
    for (const call of calls(setup().svc, tester)) await expect(call()).resolves.toBeDefined();
  });
});
