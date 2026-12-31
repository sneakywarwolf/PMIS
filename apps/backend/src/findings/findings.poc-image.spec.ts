import { NotFoundException } from '@nestjs/common';
import { FindingsService } from './findings.service';

// A screenshot is shown only through a finding that refers to it, to someone who can open its project.
function setup() {
  const finding = { projectId: 'p1', evidencePaths: ['poc/ev.png'], pocSteps: [{ imagePath: 'poc/a.png', extraImagePaths: ['poc/b.png'] }] };
  const prisma: any = { finding: { findUnique: jest.fn(async ({ where }: any) => (where.id === 'f1' ? finding : null)) } };
  const svc = new FindingsService(prisma, {} as any, {} as any);
  const access = jest.spyOn(svc, 'checkProjectAccess').mockResolvedValue({} as any);
  return { svc, access };
}
const user = { id: 'u' } as any;

describe('viewing a PoC screenshot', () => {
  it.each(['poc/a.png', 'poc/b.png', 'poc/ev.png'])('gives %s of this finding, after the project check', async (key) => {
    const { svc, access } = setup();
    await expect(svc.pocImageKey('f1', key, user)).resolves.toBe(key);
    expect(access).toHaveBeenCalledWith('p1', user);
  });

  it.each([['poc/other.png'], [undefined], [['poc/a.png']], ['templates/x.docx']])('refuses %j', async (key) => {
    await expect(setup().svc.pocImageKey('f1', key, user)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses when the project check does', async () => {
    const { svc, access } = setup();
    access.mockRejectedValue(new Error('no access'));
    await expect(svc.pocImageKey('f1', 'poc/a.png', user)).rejects.toThrow('no access');
  });
});
