import JSZip from 'jszip';
import { UserRole } from '@prisma/client';
import { readPackage, writePackage } from './project-package';
import { ProjectTransferService } from './project-transfer.service';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const user = { id: 'u1', role: UserRole.ADMIN, assignedTlId: null } as any;
const actor = { ipAddress: 'x', userAgent: 'y' };

const vuln = { name: 'SQL Injection', severity: 'Critical', cvssScore: 9.8, cvssVector: 'AV:N', description: 'd', impact: 'i', remediation: 'r', references: 'ref', cveId: null, cweId: 'CWE-89' };
const source = {
  id: 'p1', name: 'Portal', clientName: 'Acme', category: 'VAPT', subType: 'WEB', status: 'IN_PROGRESS', complianceType: 'VAPT',
  startDate: new Date('2026-12-01T00:00:00Z'), endDate: null, startDateChangedAt: null, createdAt: new Date('2026-12-01T00:00:00Z'),
  reportVersionCounter: 2, siteMap: null, customFieldValues: { a: 'b' },
  findings: [{
    vulnerability: { ...vuln, category: 'APPLICATION_API' }, projectVulnerability: null, testerNotes: 'n', status: 'DRAFT', affectedInstances: ['/login'],
    authenticationType: null, proofOfConcept: null, vulnerabilityDependency: null, reportStatus: 'Open', closureRemarks: null,
    cvssScoreOverride: null, cvssVectorOverride: null, createdAt: new Date('2026-12-02T00:00:00Z'), evidencePaths: [],
    pocSteps: [{ stepNo: 1, description: 'step', imagePath: 'poc/a', extraImagePaths: [] }],
  }],
};

function setup(libraryHasIt: boolean) {
  const tx = {
    project: { create: jest.fn().mockResolvedValue({ id: 'new', name: 'Portal' }) },
    finding: { create: jest.fn() },
    vulnerability: { findFirst: jest.fn().mockResolvedValue(libraryHasIt ? { id: 'v1' } : null), create: jest.fn() },
    projectVulnerability: { create: jest.fn().mockResolvedValue({ id: 'pv1' }) },
  };
  const prisma = { project: { findUnique: jest.fn().mockResolvedValue(source) }, reportTemplate: { findFirst: jest.fn().mockResolvedValue(null) }, $transaction: (work: any) => work(tx) };
  const storage = { getFile: jest.fn().mockResolvedValue(png), uploadFile: jest.fn(), deleteFile: jest.fn().mockResolvedValue(undefined) };
  const projects = { findOne: jest.fn() };
  const service = new ProjectTransferService(prisma as any, projects as any, storage as any, { log: jest.fn() } as any);
  return { service, tx, storage, projects };
}

describe('project export and import', () => {
  it('carries a project, its findings and images across, encrypted, owned by the importer', async () => {
    const { service, tx, storage, projects } = setup(true);
    const { file, fileName } = await service.export('p1', 'a long passphrase', user, actor);
    expect(projects.findOne).toHaveBeenCalledWith('p1', user);
    expect(fileName).toBe('Acme Portal.pmisproject');
    expect(file.includes('SQL Injection')).toBe(false);

    await expect(service.import(file, 'the wrong one', user, actor)).rejects.toThrow('Wrong passphrase');
    await expect(service.import(file, 'a long passphrase', user, actor)).resolves.toMatchObject({ id: 'new', findings: 1, images: 1 });
    expect(tx.project.create.mock.calls[0][0].data).toMatchObject({ clientName: 'Acme', testerId: 'u1', tlId: 'u1', reportVersionCounter: 2 });
    const finding = tx.finding.create.mock.calls[0][0].data;
    expect(finding.vulnId).toBe('v1');
    expect(finding.pocSteps.create[0].imagePath).toBe(storage.uploadFile.mock.calls[0][0]);
    expect(finding.pocSteps.create[0].imagePath).toMatch(/^poc\/[0-9a-f-]{36}_imported\.png$/);
  });

  // A new finding is a draft, and only roles with findings.change_status may move it: a file must not get round that.
  it('keeps the statuses in the file only for a role that may change them', async () => {
    const approved = { ...source, status: 'COMPLETED', findings: [{ ...source.findings[0], status: 'APPROVED' }] };
    for (const [role, finding, project] of [[UserRole.TESTER, 'DRAFT', 'IN_PROGRESS'], [UserRole.TEAM_LEAD, 'APPROVED', 'COMPLETED']] as const) {
      const { service, tx } = setup(true);
      (service as any).prisma.project.findUnique.mockResolvedValue(approved);
      const who = { ...user, role };
      const { file } = await service.export('p1', undefined, who, actor);
      await service.import(file, undefined, who, actor);
      expect(tx.finding.create.mock.calls[0][0].data.status).toBe(finding);
      expect(tx.project.create.mock.calls[0][0].data.status).toBe(project);
    }
  });

  it('carries the AI Features tick, and a file made before it existed means no', async () => {
    for (const [stored, subType, expected] of [[true, 'WEB', true], [undefined, 'WEB', false], [true, 'NETWORK', false]] as const) {
      const { service, tx } = setup(true);
      (service as any).prisma.project.findUnique.mockResolvedValue({ ...source, subType, category: 'VAPT', aiFeatures: stored });
      const { file } = await service.export('p1', undefined, user, actor);
      await service.import(file, undefined, user, actor);
      expect(tx.project.create.mock.calls[0][0].data.aiFeatures).toBe(expected);
    }
  });

  it('never writes to the shared Vulnerability DB: a different or missing entry becomes a copy owned by the project', async () => {
    const { service, tx } = setup(false);
    const { file } = await service.export('p1', undefined, user, actor);
    await service.import(file, undefined, user, actor);
    expect(tx.vulnerability.create).not.toHaveBeenCalled();
    expect(tx.projectVulnerability.create.mock.calls[0][0].data).toMatchObject({ projectId: 'new', source: 'import', name: 'SQL Injection' });
    expect(tx.finding.create.mock.calls[0][0].data.projectVulnId).toBe('pv1');
  });

  it('removes the stored images when the project cannot be created', async () => {
    const { service, tx, storage } = setup(true);
    const { file } = await service.export('p1', undefined, user, actor);
    tx.finding.create.mockRejectedValue(new Error('boom'));
    await expect(service.import(file, undefined, user, actor)).rejects.toThrow('boom');
    expect(storage.deleteFile).toHaveBeenCalledWith(storage.uploadFile.mock.calls[0][0]);
  });

  it('refuses a file that is not one, holds something other than images, or points outside itself', async () => {
    const { service, storage } = setup(true);
    await expect(service.import(Buffer.from('nope'), undefined, user, actor)).rejects.toThrow('Not a PMIS project file');
    const { file } = await service.export('p1', undefined, user, actor);
    const { data } = await readPackage(file);
    await expect(service.import(await writePackage(data, new Map([['files/1', Buffer.from('<script>')]])), undefined, user, actor)).rejects.toThrow('not an image');
    expect(storage.uploadFile).not.toHaveBeenCalled();

    const zip = await JSZip.loadAsync(file);
    const json = JSON.parse(await zip.file('project.json')!.async('string'));
    json.findings[0].steps[0].images = ['../../etc/passwd'];
    zip.file('project.json', JSON.stringify(json));
    await expect(readPackage(await zip.generateAsync({ type: 'nodebuffer' }))).rejects.toThrow('image reference');
  });
});

describe('project file size limits', () => {
  const file = async (json: string) => {
    const zip = new JSZip();
    zip.file('project.json', json);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  };
  const project = (extra: object) => ({ name: 'Big', clientName: 'Acme', startDate: '2026-01-01', category: 'SCR', subType: 'SCR', status: 'IN_PROGRESS', ...extra });

  // PMIS itself takes a Site Map of 100,000 rows, so a project holding one must be able to move.
  it('accepts the largest Site Map PMIS itself accepts', async () => {
    const siteMap = Array.from({ length: 100_000 }, (_, i) => ({ directory: `src/main/java/com/example/application/module${i % 500}/service`, fileName: `ExampleServiceImplementation${i}.java` }));
    const { data } = await readPackage(await file(JSON.stringify({ format: 'pmis-project', version: 1, project: project({ siteMap }), findings: [] })));
    expect(data.project.siteMap).toHaveLength(100_000);
  }, 60_000);

  // A few hundred KB that would become tens of millions of objects, and gigabytes of memory, when parsed.
  it('refuses a small file that unpacks into far too much to read', async () => {
    const many = await file(`{"format":"pmis-project","version":1,"x":[${'{},'.repeat(4_000_000)}{}]}`);
    expect(many.length).toBeLessThan(200_000);
    await expect(readPackage(many)).rejects.toThrow('too large');
    const long = await file(`{"format":"pmis-project","version":1,"x":"${'a'.repeat(70 * 1024 * 1024)}"}`);
    await expect(readPackage(long)).rejects.toThrow('too large');
  }, 60_000);
});

// A short file must not turn into a short authentication tag, which is far easier to forge.
it('refuses an encrypted project file cut short inside its header', async () => {
  const whole = await writePackage({ project: {}, findings: [] } as any, new Map(), 'a long passphrase');
  const crypto = require('crypto');
  const spy = jest.spyOn(crypto, 'createDecipheriv');
  for (const length of [8, 24, 36, 40, 52]) {
    await expect(readPackage(whole.subarray(0, length), 'a long passphrase')).rejects.toThrow('damaged');
  }
  for (const call of spy.mock.calls) expect(call[3]).toEqual({ authTagLength: 16 });
  spy.mockRestore();
});
