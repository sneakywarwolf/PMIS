/**
 * Runs against a real PostgreSQL database, because the guarantees tested here (all-or-nothing imports, one
 * request per name, isolation between projects) are transactional. Skipped unless PMIS_TEST_DATABASE_URL points
 * at a database with the migrations applied; it creates its own rows (unique per run) and removes them again.
 *
 *   PMIS_TEST_DATABASE_URL=postgresql://postgres:pw@localhost:55432/pmis npx jest project-findings.integration
 */
import { PrismaClient, UserRole, VulnerabilityStatus } from '@prisma/client';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { VulnerabilitiesService } from '../vulnerabilities/vulnerabilities.service';
import { FindingsService } from './findings.service';
import { ReportsService } from '../reports/reports.service';
import { withVulnerability } from '../common/finding-vulnerability.util';
import { ProjectFindingsService, PROJECT_IMPORT_HEADERS } from './project-findings.service';

const URL = process.env.PMIS_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;

d('project-only findings (real database)', () => {
  const run = `t${Date.now().toString(36)}`;
  let prisma: PrismaClient;
  let findings: FindingsService;
  let svc: ProjectFindingsService;
  let vulns: VulnerabilitiesService;
  let admin: any, tl: any, tester: any, otherTester: any, avp: any;
  let projA: any, projB: any, projOther: any, projAvp: any;
  const created = { userIds: [] as string[], projectIds: [] as string[] };

  const settings: any = { get: async () => ({ settings: { workflow: { severityColors: { Critical: '', High: '', Medium: '', Low: '', Info: '' } } } }) };
  const goodFields = (name: string, extra: any = {}) => ({
    name, severity: 'High', cvssScore: 7.5, cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H',
    description: 'Description', impact: 'Impact', remediation: 'Fix', references: 'https://example.test', cveId: 'CVE-2024-12345', cweId: 'CWE-79', ...extra,
  });
  const n = (s: string) => `${run} ${s}`;
  const vulnCount = (where: any = {}) => prisma.vulnerability.count({ where: { name: { startsWith: run }, ...where } });
  const findingCount = (projectId: string) => prisma.finding.count({ where: { projectId } });

  const HEAD = 'S.No,Name,Severity,CVSS,CVSS-VEC,Description,Impact,Remediation,Reference,CVE ID,CWE ID';
  const csvRow = (i: number, name: string, over: Record<number, string> = {}) => {
    const cols = [String(i), name, 'High', '7.5', 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H', 'He said "hi", ok', 'Impact', 'Fix', 'https://x.test', 'CVE-2024-1234', 'CWE-79'];
    Object.entries(over).forEach(([k, v]) => (cols[Number(k)] = v));
    return cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(',');
  };
  const csvFile = (rows: string[], head = HEAD, name = 'f.csv'): any => ({ originalname: name, buffer: Buffer.from([head, ...rows].join('\n')) });
  const xlsxBuffer = (aoa: any[][], mutate?: (ws: XLSX.WorkSheet) => void) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    mutate?.(ws);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Findings');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    const audit = new AuditService(prisma as any);
    vulns = new VulnerabilitiesService(prisma as any, new NotificationsService(prisma as any), audit);
    findings = new FindingsService(prisma as any, audit, {} as any);
    svc = new ProjectFindingsService(prisma as any, audit, settings, vulns, findings);

    const mkUser = async (role: UserRole, name: string, extra: any = {}) => {
      const u = await prisma.user.create({ data: { username: `${run}-${name}`, email: `${run}-${name}@example.test`, passwordHash: 'x', role, ...extra } });
      created.userIds.push(u.id);
      return u;
    };
    admin = await mkUser(UserRole.ADMIN, 'admin');
    avp = await mkUser(UserRole.AVP, 'avp');
    tl = await mkUser(UserRole.TEAM_LEAD, 'tl');
    tester = await mkUser(UserRole.TESTER, 'tester', { assignedTlId: tl.id });
    otherTester = await mkUser(UserRole.TESTER, 'other', { assignedTlId: tl.id });
    const mkProject = async (name: string, testerId: string, subType: any = 'WEB', tlId: string = tl.id) => {
      const p = await prisma.project.create({ data: { name: `${run}-${name}`, clientName: 'c', startDate: new Date(), testerId, tlId, subType } });
      created.projectIds.push(p.id);
      return p;
    };
    projA = await mkProject('A', tester.id);
    projB = await mkProject('B', tester.id, 'NETWORK');
    projOther = await mkProject('Other', otherTester.id);
    projAvp = await mkProject('Avp', tester.id, 'WEB', avp.id);
  });

  afterAll(async () => {
    const pids = created.projectIds;
    await prisma.pocStep.deleteMany({ where: { finding: { projectId: { in: pids } } } });
    await prisma.finding.deleteMany({ where: { projectId: { in: pids } } });
    await prisma.projectVulnerability.deleteMany({ where: { projectId: { in: pids } } });
    await prisma.project.deleteMany({ where: { id: { in: pids } } });
    await prisma.notification.deleteMany({ where: { OR: [{ userId: { in: created.userIds } }, { message: { contains: run } }] } }).catch(() => undefined);
    await prisma.auditLog.deleteMany({ where: { actorId: { in: created.userIds } } });
    await prisma.vulnerability.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    await prisma.$disconnect();
  });

  describe('Delete all PT findings', () => {
    it('deletes PT findings (manual, imported, from the Vulnerability DB) and nothing else', async () => {
      const proj = await prisma.project.create({ data: { name: `${run}-ptdel`, clientName: 'c', startDate: new Date(), testerId: tester.id, tlId: tl.id, subType: 'NETWORK' } });
      created.projectIds.push(proj.id);
      const other = await prisma.project.create({ data: { name: `${run}-ptdel-other`, clientName: 'c', startDate: new Date(), testerId: tester.id, tlId: tl.id, subType: 'NETWORK' } });
      created.projectIds.push(other.id);
      await svc.createManual({ projectId: proj.id, ...goodFields(n('pd-manual')), syncVulnDb: false }, tester, 'ip', 'ua');
      await svc.importFindings(proj.id, csvFile([csvRow(1, n('pd-imp1')), csvRow(2, n('pd-imp2'))]), tester, 'ip', 'ua');
      await svc.importFindings(other.id, csvFile([csvRow(1, n('pd-other'))]), tester, 'ip', 'ua');
      const gv = await prisma.vulnerability.create({ data: { name: `zz-${run}-pd-db`, severity: 'High', description: 'd', impact: 'i', remediation: 'r', references: 'ref', category: 'NETWORK', status: VulnerabilityStatus.APPROVED, isActive: true } as any });
      const dbf = await prisma.finding.create({ data: { projectId: proj.id, vulnId: gv.id, testerNotes: '', evidencePaths: [], createdById: tester.id } });
      const nessusRec = await prisma.projectVulnerability.create({ data: { projectId: proj.id, source: 'nessus', sourceKey: n('pd-nessus'), name: n('pd-nessus'), severity: 'High', description: 'd', impact: 'i', remediation: 'r', references: 'ref' } });
      const va = await prisma.finding.create({ data: { projectId: proj.id, projectVulnId: nessusRec.id, testerNotes: '', evidencePaths: [], createdById: tester.id } });

      expect((await findings.countNessusFindings(proj.id, tester, 'pt')).count).toBe(4);
      // A tester who did not create them (and so cannot see them) deletes nothing.
      await expect(findings.removeAllNessusFindings(proj.id, otherTester, 'ip', 'ua', 'pt')).rejects.toBeDefined();
      const out = await findings.removeAllNessusFindings(proj.id, tester, 'ip', 'ua', 'pt');
      expect(out.deleted).toBe(4);
      expect(await prisma.finding.findUnique({ where: { id: va.id } })).not.toBeNull(); // the VA finding stays
      expect(await prisma.finding.findUnique({ where: { id: dbf.id } })).toBeNull();
      expect(await prisma.vulnerability.findUnique({ where: { id: gv.id } })).not.toBeNull(); // the library entry stays
      expect(await prisma.projectVulnerability.count({ where: { projectId: proj.id, source: { in: ['manual', 'import'] } } })).toBe(0);
      expect(await prisma.projectVulnerability.count({ where: { projectId: proj.id, source: 'nessus' } })).toBe(1);
      expect(await findingCount(other.id)).toBe(1); // another project is untouched
      expect((await findings.removeAllNessusFindings(proj.id, tester, 'ip', 'ua', 'pt')).deleted).toBe(0); // repeating deletes nothing
      const logs = await prisma.auditLog.findMany({ where: { actorId: tester.id, targetId: proj.id } });
      expect(logs.some((l) => JSON.stringify(l.details).includes('bulkDeletePtFindings'))).toBe(true);
      await prisma.vulnerability.delete({ where: { id: gv.id } });
    });
  });

  describe('Add Manually', () => {
    it('Sync Vuln DB OFF: creates the finding in this project only, with no database entry or request', async () => {
      const name = n('off');
      const res = await svc.createManual({ projectId: projA.id, ...goodFields(name), syncVulnDb: false }, tester, 'ip', 'ua');
      expect(res.sync).toEqual({ status: 'not_requested' });
      expect(res.finding.findingType).toBe('PT');
      expect(res.finding.vulnerability.name).toBe(name);
      expect(await vulnCount()).toBe(0);
      const rec = await prisma.projectVulnerability.findFirst({ where: { name } });
      expect(rec).toMatchObject({ projectId: projA.id, source: 'manual' });
      // not visible in the global DB, nor in other projects
      expect((await vulns.findAll(name, undefined, undefined, UserRole.ADMIN)).length).toBe(0);
      expect(await findingCount(projOther.id)).toBe(0);
      expect((await findings.findByProject(projB.id, admin)).some((f: any) => f.vulnerability.name === name)).toBe(false);
    });

    it('Sync Vuln DB ON (the default): finding is usable at once; a separate PENDING request is created, never published', async () => {
      const name = n('on');
      const res = await svc.createManual({ projectId: projA.id, ...goodFields(name) }, tester, 'ip', 'ua');
      expect(res.sync.status).toBe('requested');
      const found = await findings.findOne(res.finding.id, tester);
      expect(found.vulnerability.name).toBe(name);
      const pending = await prisma.vulnerability.findMany({ where: { name } });
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ status: VulnerabilityStatus.PENDING, requestedById: tester.id, category: 'APPLICATION_API' });
      // unapproved: invisible to testers' search, visible to the approvers' list
      expect((await vulns.findAll(name, undefined, undefined, UserRole.TESTER)).length).toBe(0);
      expect((await vulns.findAll(name, undefined, undefined, UserRole.ADMIN)).length).toBe(1);
      // the project finding does not point at the global record
      expect(found.vulnId).toBeNull();
    });

    it('maps a Network project to the Network category', async () => {
      const name = n('net');
      await svc.createManual({ projectId: projB.id, ...goodFields(name) }, tester, 'ip', 'ua');
      expect((await prisma.vulnerability.findFirst({ where: { name } }))?.category).toBe('NETWORK');
    });

    it('rejection and approval of the database request leave the project finding untouched', async () => {
      const name = n('review');
      const res = await svc.createManual({ projectId: projA.id, ...goodFields(name) }, tester, 'ip', 'ua');
      const req = (await prisma.vulnerability.findFirst({ where: { name } }))!;
      await vulns.reject(req.id, admin.id);
      let f = await findings.findOne(res.finding.id, tester);
      expect(f.vulnerability.name).toBe(name);
      expect((await prisma.vulnerability.findUnique({ where: { id: req.id } }))?.status).toBe('REJECTED');
      // A decided request stays decided.
      await expect(vulns.approve(req.id, admin.id)).rejects.toThrow(/already been reviewed/);

      const approved = n('review-ok');
      const second = await svc.createManual({ projectId: projA.id, ...goodFields(approved) }, tester, 'ip', 'ua');
      await vulns.approve((await prisma.vulnerability.findFirst({ where: { name: approved } }))!.id, admin.id);
      f = await findings.findOne(second.finding.id, tester);
      expect(f.vulnerability.name).toBe(approved);
      expect(f.projectScoped).toBe(true);
    });

    it('a retry does not create a second finding or a second database request', async () => {
      const name = n('retry');
      await svc.createManual({ projectId: projA.id, ...goodFields(name) }, tester, 'ip', 'ua');
      await expect(svc.createManual({ projectId: projA.id, ...goodFields(name.toUpperCase().replace(run.toUpperCase(), run)) }, tester, 'ip', 'ua')).rejects.toBeInstanceOf(ConflictException);
      expect(await prisma.finding.count({ where: { projectId: projA.id, projectVulnerability: { name } } })).toBe(1);
      expect(await vulnCount({ name })).toBe(1);
    });

    it('the same vulnerability added in a second project makes no duplicate request', async () => {
      const name = n('twoprojects');
      await svc.createManual({ projectId: projA.id, ...goodFields(name) }, tester, 'ip', 'ua');
      const second = await svc.createManual({ projectId: projB.id, ...goodFields(name) }, tester, 'ip', 'ua');
      expect(second.sync.status).toBe('already_pending');
      expect(await vulnCount({ name })).toBe(1);
    });

    it('a failing database request never blocks or undoes the project finding', async () => {
      const name = n('fail');
      const spy = jest.spyOn(vulns, 'createRequest').mockRejectedValueOnce(new Error('db down'));
      const res = await svc.createManual({ projectId: projA.id, ...goodFields(name) }, tester, 'ip', 'ua');
      spy.mockRestore();
      expect(res.sync.status).toBe('failed');
      expect((await findings.findOne(res.finding.id, tester)).vulnerability.name).toBe(name);
      expect(await vulnCount({ name })).toBe(0);
    });

    it('validates on the server: required fields, severity, CVSS, ids; nothing is saved', async () => {
      const before = await findingCount(projA.id);
      const bad = [
        { ...goodFields(n('v1')), name: '' },
        { ...goodFields(n('v2')), severity: 'Catastrophic' },
        { ...goodFields(n('v3')), cvssScore: 11 },
        { ...goodFields(n('v4')), cvssVector: 'nope' },
        { ...goodFields(n('v5')), cveId: 'CVE-1' },
        { ...goodFields(n('v6')), impact: '' },
      ];
      for (const b of bad) await expect(svc.createManual({ projectId: projA.id, ...b }, tester, 'ip', 'ua')).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.createManual({ projectId: projA.id, ...goodFields(n('v7')), syncVulnDb: 'yes' }, tester, 'ip', 'ua')).rejects.toBeInstanceOf(BadRequestException);
      expect(await findingCount(projA.id)).toBe(before);
      expect(await prisma.vulnerability.count({ where: { name: { in: ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'].map(n) } } })).toBe(0);
    });

    it('keeps role and project authorization: another tester cannot add to this project', async () => {
      await expect(svc.createManual({ projectId: projA.id, ...goodFields(n('rbac')) }, otherTester, 'ip', 'ua')).rejects.toBeInstanceOf(ForbiddenException);
      expect(await prisma.projectVulnerability.count({ where: { name: n('rbac') } })).toBe(0);
    });

    it('an AVP who has access may add the finding but cannot ask for a database entry', async () => {
      const res = await svc.createManual({ projectId: projAvp.id, ...goodFields(n('avp')) }, avp, 'ip', 'ua');
      expect(res.sync.status).toBe('not_permitted');
      expect(await findingCount(projAvp.id)).toBe(1);
      expect(await vulnCount({ name: n('avp') })).toBe(0);
      // and an AVP without access to the project is refused outright
      await expect(svc.createManual({ projectId: projA.id, ...goodFields(n('avp2')) }, avp, 'ip', 'ua')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('a manual finding is a PT finding that needs Steps and PoC (VA exemption does not apply)', async () => {
      const res = await svc.createManual({ projectId: projB.id, ...goodFields(n('pt')), syncVulnDb: false }, tester, 'ip', 'ua');
      const f = await findings.findOne(res.finding.id, tester);
      expect(f.findingType).toBe('PT');
      expect(f.pocReadiness).toBe('both_missing');
    });
  });

  describe('Import Project Findings', () => {
    it('imports a CSV as project-only findings: no global entry, no approval request, quotes preserved', async () => {
      const vBefore = await prisma.vulnerability.count();
      const names = [n('i1'), n('i2'), n('i3')];
      const out = await svc.importFindings(projA.id, csvFile(names.map((x, i) => csvRow(i + 1, x))), tester, 'ip', 'ua');
      expect(out).toMatchObject({ created: 3, skipped: [] });
      expect(out).not.toHaveProperty('sync');
      expect(await prisma.vulnerability.count()).toBe(vBefore);
      const recs = await prisma.projectVulnerability.findMany({ where: { name: { in: names } } });
      expect(recs).toHaveLength(3);
      expect(recs.every((r) => r.source === 'import' && r.projectId === projA.id)).toBe(true);
      expect(recs[0].description).toBe('He said "hi", ok');
      expect((await findings.findByProject(projOther.id, admin)).length).toBe(0);
    });

    it('preview writes nothing and reports new / duplicate / invalid rows', async () => {
      const before = await findingCount(projA.id);
      const file = csvFile([csvRow(1, n('p-new')), csvRow(2, n('i1')), csvRow(3, n('p-bad'), { 2: 'Nope' })]);
      const pv = await svc.previewImport(projA.id, file, tester);
      expect(pv).toMatchObject({ total: 3, newCount: 1, duplicateCount: 1, invalidCount: 1, canImport: false });
      expect(pv.rows.find((r) => r.row === 4)?.errors?.[0]).toMatch(/Severity/);
      expect(await findingCount(projA.id)).toBe(before);
    });

    it('rejects invalid files without creating partial records', async () => {
      const before = await findingCount(projA.id);
      const recs = await prisma.projectVulnerability.count({ where: { projectId: projA.id } });
      const file = csvFile([csvRow(1, n('ok-1')), csvRow(2, n('bad-2'), { 3: '99' }), csvRow(3, n('ok-3'))]);
      await expect(svc.importFindings(projA.id, file, tester, 'ip', 'ua')).rejects.toBeInstanceOf(BadRequestException);
      expect(await findingCount(projA.id)).toBe(before);
      expect(await prisma.projectVulnerability.count({ where: { projectId: projA.id } })).toBe(recs);
    });

    it('is all-or-nothing even when the database refuses a row part-way through', async () => {
      // An orphaned record (no finding) holds the key of row 2, so the insert of row 2 fails after row 1 succeeded.
      await prisma.projectVulnerability.create({ data: { projectId: projA.id, source: 'import', sourceKey: `name:${n('atomic-2').toLowerCase()}`, classification: 'PT Finding', name: n('atomic-2'), severity: 'High', description: 'd', impact: 'i', remediation: 'r', references: 'x' } });
      const before = await findingCount(projA.id);
      const recs = await prisma.projectVulnerability.count({ where: { projectId: projA.id } });
      const file = csvFile([csvRow(1, n('atomic-1')), csvRow(2, n('atomic-2')), csvRow(3, n('atomic-3'))]);
      await expect(svc.importFindings(projA.id, file, tester, 'ip', 'ua')).rejects.toBeInstanceOf(ConflictException);
      expect(await findingCount(projA.id)).toBe(before);
      expect(await prisma.projectVulnerability.count({ where: { projectId: projA.id } })).toBe(recs);
    });

    it('does not duplicate on a repeat import, and says nothing was imported', async () => {
      const file = csvFile([csvRow(1, n('rep-1')), csvRow(2, n('rep-2'))]);
      await svc.importFindings(projA.id, file, tester, 'ip', 'ua');
      const again = csvFile([csvRow(1, n('rep-1')), csvRow(2, n('rep-2'))]);
      await expect(svc.importFindings(projA.id, again, tester, 'ip', 'ua')).rejects.toThrow(/Nothing to import/);
      const mixed = csvFile([csvRow(1, n('rep-1')), csvRow(2, n('rep-3'))]);
      const out = await svc.importFindings(projA.id, mixed, tester, 'ip', 'ua');
      expect(out.created).toBe(1);
      expect(out.skipped).toEqual([{ row: 2, name: n('rep-1'), reason: 'Already in this project' }]);
    });

    it('rejects duplicate rows inside the file, wrong or missing headers, empty and extra-column files', async () => {
      const dup = csvFile([csvRow(1, n('d1')), csvRow(2, n('D1'), { 3: '9.0' })]); // same name, conflicting CVSS: refused, not merged
      await expect(svc.importFindings(projA.id, dup, tester, 'ip', 'ua')).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.previewImport(projA.id, csvFile([csvRow(1, n('h'))], HEAD.replace('Impact', 'Effect')), tester)).rejects.toThrow(/Invalid CSV format/);
      await expect(svc.previewImport(projA.id, csvFile([csvRow(1, n('h'))], HEAD.replace(',CWE ID', '')), tester)).rejects.toThrow(/missing header/);
      await expect(svc.previewImport(projA.id, csvFile([]), tester)).rejects.toThrow(/no data rows/);
      await expect(svc.previewImport(projA.id, { originalname: 'e.csv', buffer: Buffer.alloc(0) } as any, tester)).rejects.toThrow(/empty/);
      const wide = svc.previewImport(projA.id, csvFile([csvRow(1, n('w')) + ',extra']), tester);
      expect((await wide).rows[0].status).toBe('invalid');
    });

    it('validates the real file type, not the extension', async () => {
      const xlsx = xlsxBuffer([HEAD.split(','), ['1', n('x-type'), 'High', 7.5, '', 'd', 'i', 'r', 'ref', '', '']]);
      await expect(svc.previewImport(projA.id, { originalname: 'findings.csv', buffer: xlsx } as any, tester)).rejects.toThrow(/does not match .csv/);
      await expect(svc.previewImport(projA.id, { originalname: 'findings.xlsx', buffer: Buffer.from('a,b\n1,2') } as any, tester)).rejects.toThrow(/not a valid .xlsx/);
      await expect(svc.previewImport(projA.id, { originalname: 'findings.txt', buffer: Buffer.from('x') } as any, tester)).rejects.toThrow(/Only .csv and .xlsx/);
    });

    it('imports an .xlsx workbook the same way', async () => {
      const buf = xlsxBuffer([HEAD.split(','), ['1', n('xl-1'), 'Medium', 5, '', 'd', 'i', 'r', 'ref', '', ''], ['2', n('xl-2'), 'Low', '', '', 'd', 'i', 'r', 'ref', 'CVE-2023-0001', '']]);
      const out = await svc.importFindings(projA.id, { originalname: 'f.xlsx', buffer: buf } as any, tester, 'ip', 'ua');
      expect(out.created).toBe(2);
      expect((await prisma.projectVulnerability.findFirst({ where: { name: n('xl-1') } }))).toMatchObject({ source: 'import', severity: 'Medium', cvssScore: 5 });
    });

    it('rejects workbooks with formulas, macros or embedded objects (never executed)', async () => {
      const withFormula = xlsxBuffer([HEAD.split(','), ['1', n('f-1'), 'High', '', '', 'd', 'i', 'r', 'ref', '', '']], (ws) => { ws.F2 = { t: 'n', f: '1+1', v: 2 }; });
      await expect(svc.previewImport(projA.id, { originalname: 'f.xlsx', buffer: withFormula } as any, tester)).rejects.toThrow(/formulas are not allowed/);
      const zip = await JSZip.loadAsync(xlsxBuffer([HEAD.split(','), ['1', n('m-1'), 'High', '', '', 'd', 'i', 'r', 'ref', '', '']]));
      zip.file('xl/vbaProject.bin', 'macro');
      const macro = (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
      await expect(svc.previewImport(projA.id, { originalname: 'm.xlsx', buffer: macro } as any, tester)).rejects.toThrow(/macros|embedded/);
      expect(await prisma.projectVulnerability.count({ where: { name: { in: [n('f-1'), n('m-1')] } } })).toBe(0);
    });

    it('enforces the size and row limits', async () => {
      await expect(svc.previewImport(projA.id, { originalname: 'big.csv', buffer: Buffer.alloc(100 * 1024 * 1024 + 1, 97) } as any, tester)).rejects.toThrow(/too large.*100MB/);
      const rows = Array.from({ length: 10001 }, (_, i) => `${i},${n('r' + i)},High,,,d,i,r,ref,,`);
      await expect(svc.previewImport(projA.id, { originalname: 'rows.csv', buffer: Buffer.from([HEAD, ...rows].join('\n')) } as any, tester)).rejects.toThrow(/more than the limit of 10,000 rows/);
    });

    it('keeps project authorization for imports', async () => {
      await expect(svc.importFindings(projA.id, csvFile([csvRow(1, n('auth'))]), otherTester, 'ip', 'ua')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('offers a sample file with the exact expected headers', () => {
      expect(svc.getSampleCsv().split('\n')[0]).toBe(PROJECT_IMPORT_HEADERS.join(','));
    });

    it('stores Affected Instances from the new 4th column on the finding, one entry per line, and leaves blanks empty', async () => {
      const head = PROJECT_IMPORT_HEADERS.join(',');
      const row = (name: string, inst: string) => `1,${name},High,"${inst}",7.5,,d,i,r,ref,,`;
      const file = csvFile([row(n('ai-1'), ['10.0.0.1', ' https://a.test/x ', '10.0.0.2'].join(String.fromCharCode(10))), row(n('ai-2'), '')], head);
      const out = await svc.importFindings(projA.id, file, tester, 'ip', 'ua');
      expect(out.created).toBe(2);
      const rows = await prisma.finding.findMany({ where: { projectId: projA.id, projectVulnerability: { name: { startsWith: n('ai-') } } }, include: { projectVulnerability: true }, orderBy: { createdAt: 'asc' } });
      const by = Object.fromEntries(rows.map((f) => [f.projectVulnerability!.name, f]));
      expect(by[n('ai-1')].affectedInstances).toEqual(['10.0.0.1', 'https://a.test/x', '10.0.0.2']);
      expect(by[n('ai-1')].projectVulnerability!.cvssScore).toBe(7.5);
      expect(by[n('ai-2')].affectedInstances).toEqual([]);
    });

    it('merges rows with the same name into one finding with all instances and POC/Results, in one transaction', async () => {
      const head = PROJECT_IMPORT_HEADERS.join(',');
      const r = (name: string, inst: string, poc: string) => `1,${name},High,${inst},7.5,,d,i,r,ref,,,"${poc}"`;
      const file = csvFile([r(n('g-sql'), '10.0.0.1', 'proof 1'), r(n('g-sql').toUpperCase(), '10.0.0.2', 'proof 2'), r(n('g-xss'), 'app.test', 'xss proof')], head);
      const pv = await svc.previewImport(projA.id, file, tester);
      expect(pv).toMatchObject({ total: 2, sourceRowCount: 3, mergedCount: 1, newCount: 2, canImport: true });
      const g = pv.rows.find((x) => x.merged)!;
      expect(g).toMatchObject({ sourceRowCount: 2, affectedInstances: ['10.0.0.1', '10.0.0.2'] });
      expect(g.sources).toHaveLength(2);
      const before = await findingCount(projA.id);
      const out = await svc.importFindings(projA.id, file, tester, 'ip', 'ua');
      expect(out).toMatchObject({ created: 2, sourceRows: 3 });
      expect(await findingCount(projA.id)).toBe(before + 2);
      const f = await prisma.finding.findFirstOrThrow({ where: { projectId: projA.id, projectVulnerability: { name: n('g-sql') } } });
      expect(f.affectedInstances).toEqual(['10.0.0.1', '10.0.0.2']);
      expect(f.proofOfConcept).toContain('proof 1');
      expect(f.proofOfConcept).toContain('proof 2');
      expect(f.proofOfConcept).toContain('10.0.0.2');
      const again = await svc.previewImport(projA.id, file, tester);
      expect(again).toMatchObject({ newCount: 0, duplicateCount: 2 });
    });

    it('an unticked group is left out whole; a conflicting group blocks the import', async () => {
      const head = PROJECT_IMPORT_HEADERS.join(',');
      const r = (name: string, inst: string, sev = 'High') => `1,${name},${sev},${inst},7.5,,d,i,r,ref,,,`;
      const file = csvFile([r(n('s-a'), 'h1'), r(n('s-a'), 'h2'), r(n('s-b'), 'h3')], head);
      const pv = await svc.previewImport(projA.id, file, tester);
      const a = pv.rows.find((x) => x.merged)!;
      const out = await svc.importFindings(projA.id, file, tester, 'ip', 'ua', [a.row]);
      expect(out).toMatchObject({ created: 1, sourceRows: 1 });
      expect(await prisma.finding.count({ where: { projectId: projA.id, projectVulnerability: { name: n('s-a') } } })).toBe(0);
      const bad = csvFile([r(n('c-a'), 'h1'), `1,${n('c-a')},High,h2,9.0,,d,i,r,ref,,,`], head); // same name, different CVSS: still an error
      const cp = await svc.previewImport(projA.id, bad, tester);
      expect(cp.invalidCount).toBe(1);
      expect(cp.rows[0].errors!.join()).toMatch(/Conflicting CVSS/);
      await expect(svc.importFindings(projA.id, bad, tester, 'ip', 'ua')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('severity conflicts: dropdown options in the preview, a choice is required, validated server-side, saved on the one finding', async () => {
      const head = PROJECT_IMPORT_HEADERS.join(',');
      const r = (name: string, inst: string, sev: string) => `1,${name},${sev},${inst},7.5,,d,i,r,ref,,,`;
      const file = csvFile([
        r(n('sv-a'), 'h1', 'High'), r(n('sv-a'), 'h2', 'critical'), r(n('sv-a'), 'h3', ' Medium '), r(n('sv-a'), 'h4', 'HIGH'), // three distinct levels
        r(n('sv-b'), 'b1', 'Low'), r(n('sv-b'), 'b2', 'Info'), // an independent conflict
        r(n('sv-same'), 's1', 'High'), r(n('sv-same'), 's2', 'high'), // same level, different spelling: no conflict
        r(n('sv-solo'), 'x', 'Low'),
      ], head);
      const pv = await svc.previewImport(projA.id, file, tester);
      const row = (name: string) => pv.rows.find((x) => x.name === n(name))!;
      expect(row('sv-a')).toMatchObject({ severity: 'Critical', defaultSeverity: 'Critical', status: 'new', severityOptions: ['Critical', 'High', 'Medium'], sourceRowCount: 4 });
      expect(row('sv-b')).toMatchObject({ severityOptions: ['Low', 'Info'], defaultSeverity: 'Low' }); // the higher one is the default
      expect(row('sv-same')).toMatchObject({ severity: 'High' });
      expect(row('sv-same').severityOptions).toBeUndefined();
      expect(row('sv-solo')).toMatchObject({ severity: 'Low' });
      expect(row('sv-solo').severityOptions).toBeUndefined();
      expect(pv).toMatchObject({ invalidCount: 0, canImport: true });
      const before = await findingCount(projA.id);
      // a severity that is not among the group's own severities, or an unknown level: refused, nothing saved
      const pick = (o: Record<string, string>, ex: number[] = []) => svc.importFindings(projA.id, file, tester, 'ip', 'ua', ex, o);
      await expect(pick({ [row('sv-a').row]: 'Low', [row('sv-b').row]: 'Info' })).rejects.toThrow(/sv-a/);
      await expect(pick({ [row('sv-b').row]: 'Medium' })).rejects.toThrow(/sv-b/);
      await expect(pick({ [row('sv-a').row]: 'Bogus', [row('sv-b').row]: 'Info' })).rejects.toBeInstanceOf(BadRequestException);
      expect(await findingCount(projA.id)).toBe(before);
      // sv-a: no choice sent -> the highest (Critical). sv-b: the user picked the lower one (Info) over the default.
      const out = await pick({ [row('sv-b').row]: 'info' });
      expect(out).toMatchObject({ created: 4, sourceRows: 9 });
      const sev = async (name: string) => (await prisma.projectVulnerability.findFirstOrThrow({ where: { projectId: projA.id, name: n(name) } })).severity;
      expect([await sev('sv-a'), await sev('sv-b'), await sev('sv-same'), await sev('sv-solo')]).toEqual(['Critical', 'Info', 'High', 'Low']);
      const a = await prisma.finding.findFirstOrThrow({ where: { projectId: projA.id, projectVulnerability: { name: n('sv-a') } } });
      expect(a.affectedInstances).toEqual(['h1', 'h2', 'h3', 'h4']);
      // an unticked conflicting entry needs no choice; the audit trail keeps what was chosen from what
      const f2 = csvFile([r(n('sv-c'), 'h1', 'High'), r(n('sv-c'), 'h2', 'Low'), r(n('sv-d'), 'd', 'Low')], head);
      const c = (await svc.previewImport(projA.id, f2, tester)).rows.find((x) => x.name === n('sv-c'))!;
      expect((await svc.importFindings(projA.id, f2, tester, 'ip', 'ua', [c.row])).created).toBe(1);
    });

    it('imports several files as one import, merging same-name rows across them', async () => {
      const head = PROJECT_IMPORT_HEADERS.join(',');
      const r = (name: string, inst: string) => `1,${name},High,${inst},7.5,,d,i,r,ref,,,`;
      const a = csvFile([r(n('mf-a'), 'h1'), r(n('mf-b'), 'b1')], head, 'a.csv');
      const b = csvFile([r(n('mf-a'), 'h2'), r(n('mf-c'), 'c1')], head, 'b.csv');
      const pv = await svc.previewImport(projA.id, [a, b], tester);
      expect(pv).toMatchObject({ total: 3, sourceRowCount: 4, mergedCount: 1, canImport: true });
      const out = await svc.importFindings(projA.id, [a, b], tester, 'ip', 'ua');
      expect(out).toMatchObject({ created: 3, sourceRows: 4 });
      const f = await prisma.finding.findFirstOrThrow({ where: { projectId: projA.id, projectVulnerability: { name: n('mf-a') } } });
      expect(f.affectedInstances).toEqual(['h1', 'h2']);
    });

    it('preview shows the parsed POC/Results; the saved value is the same one and reaches the report data; a big import is complete', async () => {
      const head = PROJECT_IMPORT_HEADERS.join(',');
      const r = (name: string, inst: string, poc: string) => `1,${name},High,${inst},7.5,,d,i,r,ref,,,"${poc}"`;
      const rows = [r(n('e-sql'), '10.0.0.1', 'proof A'), r(n('E-SQL'), '10.0.0.2', 'proof B'), r(n('e-solo'), 'h', 'only one'), r(n('e-none'), 'h', '')];
      for (let i = 0; i < 1500; i++) rows.push(r(n(`e-bulk${i}`), `b${i}`, `poc ${i}`)); // goes through the bulk insert path
      const file = csvFile(rows, head);
      const pv = await svc.previewImport(projA.id, file, tester);
      const byName = (name: string) => pv.rows.find((x) => x.name.toLowerCase() === n(name).toLowerCase())!;
      expect(byName('e-sql').poc).toBe(['10.0.0.1', 'proof A', '', '10.0.0.2', 'proof B'].join(String.fromCharCode(10)));
      expect(byName('e-solo').poc).toBe('only one');
      expect(byName('e-none').poc).toBe('');
      expect(pv.maxRowsPerFile).toBe(10000);
      const before = await findingCount(projA.id);
      await svc.importFindings(projA.id, file, tester, 'ip', 'ua');
      expect(await findingCount(projA.id)).toBe(before + 1503);
      const saved = await prisma.finding.findFirstOrThrow({ where: { projectId: projA.id, projectVulnerability: { name: n('e-sql') } }, include: { vulnerability: true, projectVulnerability: true, pocSteps: true } });
      expect(saved.proofOfConcept).toBe(byName('e-sql').poc); // what the preview showed is what was saved
      expect(saved.affectedInstances).toEqual(['10.0.0.1', '10.0.0.2']);
      const bulk = await prisma.finding.findFirstOrThrow({ where: { projectId: projA.id, projectVulnerability: { name: n('e-bulk1499') } } });
      expect(bulk).toMatchObject({ proofOfConcept: 'poc 1499', affectedInstances: ['b1499'], status: 'DRAFT', createdById: tester.id });
      // The report reads it through the existing finding data: {Fix POC Snapshot} text and {Affected Instances}.
      const data = (ReportsService.prototype as any).toFindingData(withVulnerability(saved), 1, []);
      expect(data.pocText).toContain('proof B');
      expect(data.affectedInstances).toBe('10.0.0.1' + String.fromCharCode(10) + '10.0.0.2');
    }, 120000);

    it('a file over the limit writes nothing at all', async () => {
      const before = await findingCount(projA.id);
      const vbefore = await prisma.projectVulnerability.count({ where: { projectId: projA.id } });
      const rows = Array.from({ length: 10001 }, (_, i) => `${i},${n('over' + i)},High,,,d,i,r,ref,,`);
      await expect(svc.importFindings(projA.id, csvFile(rows), tester, 'ip', 'ua')).rejects.toThrow(/10,001 data rows/);
      expect(await findingCount(projA.id)).toBe(before);
      expect(await prisma.projectVulnerability.count({ where: { projectId: projA.id } })).toBe(vbefore);
    }, 60000);

    it('imported findings are PT findings and show up only in this project', async () => {
      const list = await findings.findByProject(projA.id, tester);
      const imported = list.filter((f: any) => f.projectVulnerability === undefined && f.vulnerability.name.startsWith(n('i')));
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.every((f: any) => f.findingType === 'PT' && f.classification === null)).toBe(true);
      expect((await findings.findByProject(projB.id, admin)).some((f: any) => f.vulnerability.name === n('i1'))).toBe(false);
    });
  });

  describe('Multiple PoCs per step', () => {
    const key = (s: string) => `poc/00000000-0000-4000-8000-${Buffer.from(`${run}${s}`).toString('hex').slice(-12).padStart(12, '0')}_${s}.png`;
    let findingId: string;
    beforeAll(async () => {
      const res = await svc.createManual({ projectId: projA.id, ...goodFields(n('poc')), syncVulnDb: false }, tester, 'ip', 'ua');
      findingId = res.finding.id;
    });

    it('stores several PoCs on one step and keeps their order after reload', async () => {
      const keys = ['a', 'b', 'c'].map(key);
      const step = await findings.addPocStep(findingId, { stepNo: 1, description: 'Step', imagePaths: keys }, tester);
      expect([step.imagePath, ...step.extraImagePaths]).toEqual(keys);
      const reloaded = await findings.findOne(findingId, tester);
      const s = reloaded.pocSteps[0];
      expect([s.imagePath, ...s.extraImagePaths]).toEqual(keys);
      // reorder + remove one
      const next = [keys[2], keys[0]];
      await findings.updatePocStep(findingId, step.id, { imagePaths: next }, tester);
      const again = (await findings.findOne(findingId, tester)).pocSteps[0];
      expect([again.imagePath, ...again.extraImagePaths]).toEqual(next);
      expect(again.description).toBe('Step');
    });

    it('still accepts the older single imagePath, and a single PoC per step keeps working', async () => {
      const one = key('single');
      const step = await findings.addPocStep(findingId, { stepNo: 2, description: 'Legacy', imagePath: one }, tester);
      expect(step).toMatchObject({ imagePath: one, extraImagePaths: [] });
      const replaced = await findings.updatePocStep(findingId, step.id, { imagePath: key('single2') }, tester);
      expect(replaced).toMatchObject({ imagePath: key('single2'), extraImagePaths: [] });
      const f = await findings.findOne(findingId, tester);
      expect(f.pocReadiness).toBe('ready');
    });

    it('never lets evidence be shared: a PoC attached elsewhere is refused', async () => {
      const other = await svc.createManual({ projectId: projA.id, ...goodFields(n('poc2')), syncVulnDb: false }, tester, 'ip', 'ua');
      await expect(findings.addPocStep(other.finding.id, { stepNo: 1, description: 's', imagePaths: [key('c')] }, tester)).rejects.toThrow(/already attached/);
      await expect(findings.addPocStep(findingId, { stepNo: 3, description: 's', imagePaths: [key('dup'), key('dup')] }, tester)).rejects.toThrow(/twice/);
      await expect(findings.addPocStep(findingId, { stepNo: 3, description: 's', imagePaths: ['../../etc/passwd'] }, tester)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('does not let a different tester modify the finding\'s PoCs', async () => {
      await expect(findings.addPocStep(findingId, { stepNo: 9, description: 's' }, otherTester)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
