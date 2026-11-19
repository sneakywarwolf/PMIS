import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  NmapPortRecord, mergePortRecords, nmapPortsFromNessus, parseNmapXml, parseNmapText, portIds, portKey, withPortIds,
} from './nmap-parser.util';
import { updatePortResults } from './port-results.store';
import { ProjectsService } from '../projects/projects.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ProjectPurgeService } from './project-purge.service';

const rec = (ip: string, port: string, protocol: string, service = '', status = 'open'): NmapPortRecord => ({ ip, port, protocol, service, status });
const keys = (r: NmapPortRecord[]) => r.map((x) => `${x.ip}|${x.port}|${x.protocol}`);

// The example of the requirement, as the two sources would extract it.
const NMAP = [rec('192.168.1.10', '80', 'tcp', 'http'), rec('192.168.1.10', '443', 'tcp', 'https'), rec('192.168.1.10', '53', 'udp', 'domain')];
const NESSUS_FINDINGS = [
  { affected: ['192.168.1.10:80/tcp', '192.168.1.11:80/tcp', '192.168.1.11'], services: { '192.168.1.10:80/tcp': 'www', '192.168.1.11:80/tcp': 'www' } },
];

describe('port identity', () => {
  it('normalizes host, port and protocol before comparing', () => {
    expect(portKey(rec(' 192.168.001.010 ', '080', 'TCP'))).toBe('192.168.1.10|80|tcp');
    expect(portKey(rec('Host.Example.COM', '443', ' tcp '))).toBe('host.example.com|443|tcp');
  });
  it('is null when host, port or protocol is missing or invalid', () => {
    expect(portKey(rec('', '80', 'tcp'))).toBeNull();
    expect(portKey(rec('10.0.0.1', '', 'tcp'))).toBeNull();
    expect(portKey(rec('10.0.0.1', '80', ''))).toBeNull();
    expect(portKey(rec('10.0.0.1', '0', 'tcp'))).toBeNull();
    expect(portKey(rec('10.0.0.1', '70000', 'tcp'))).toBeNull();
    expect(portKey(rec('10.0.0.1', 'http', 'tcp'))).toBeNull();
  });
});

describe('mergePortRecords', () => {
  it('the requirement example: Nmap + Nessus give exactly four unique ports', () => {
    const afterNmap = mergePortRecords([], NMAP, 'Nmap').records;
    const merged = mergePortRecords(afterNmap, nmapPortsFromNessus(NESSUS_FINDINGS), 'Nessus');
    expect(keys(merged.records).sort()).toEqual(['192.168.1.10|443|tcp', '192.168.1.10|53|udp', '192.168.1.10|80|tcp', '192.168.1.11|80|tcp']);
    expect(merged.added).toBe(1);
    expect(merged.merged).toBe(1);
  });

  it('identical rows from several files appear once (Nmap x2, Nessus x2)', () => {
    let r = mergePortRecords([], NMAP, 'Nmap').records;
    r = mergePortRecords(r, NMAP, 'Nmap').records;
    const n = nmapPortsFromNessus(NESSUS_FINDINGS);
    r = mergePortRecords(r, n, 'Nessus').records;
    r = mergePortRecords(r, n, 'Nessus').records;
    expect(r).toHaveLength(4);
  });

  it('never merges different ports, different hosts, or TCP with UDP; the service name alone is no identity', () => {
    const r = mergePortRecords([], [
      rec('10.0.0.1', '80', 'tcp', 'http'), rec('10.0.0.1', '8080', 'tcp', 'http'), // same service, different port
      rec('10.0.0.2', '80', 'tcp', 'http'),                                          // same port, other host
      rec('10.0.0.1', '80', 'udp', 'http'),                                          // same port, other protocol
    ], 'Nmap');
    expect(r.records).toHaveLength(4);
    expect(r.merged).toBe(0);
  });

  it('rows with incomplete identity are kept, never merged away', () => {
    const r = mergePortRecords([], [rec('10.0.0.1', '', 'tcp', 'x'), rec('10.0.0.1', '', 'tcp', 'x'), rec('', '80', 'tcp'), rec('10.0.0.1', '80', '')], 'Nmap');
    expect(r.records).toHaveLength(4);
  });

  it('keeps what each source said: blanks are filled, conflicts keep the first value and both stay on record', () => {
    const nmap = mergePortRecords([], [rec('10.0.0.1', '80', 'tcp', 'http', 'filtered')], 'Nmap').records;
    const r = mergePortRecords(nmap, [rec('10.0.0.1', '80', 'tcp', 'www', 'open')], 'Nessus').records[0];
    expect(r.service).toBe('http'); // not overwritten
    expect(r.status).toBe('filtered');
    expect(r.sources).toEqual(['Nmap', 'Nessus']);
    expect(r.bySource).toEqual({ Nmap: { service: 'http', status: 'filtered' }, Nessus: { service: 'www', status: 'open' } });

    const blank = mergePortRecords(mergePortRecords([], [rec('10.0.0.1', '22', 'tcp', '')], 'Nessus').records, [rec('10.0.0.1', '22', 'tcp', 'ssh')], 'Nmap').records[0];
    expect(blank.service).toBe('ssh'); // complementary: filled from the other source
    expect(blank.sources).toEqual(['Nessus', 'Nmap']);
  });

  it('folds duplicates that are already stored, without losing distinct rows, and does not modify its inputs', () => {
    const existing = [rec('10.0.0.1', '80', 'tcp', 'http'), rec('10.0.0.1', '80', 'tcp', ''), rec('10.0.0.1', '81', 'tcp')];
    const copy = JSON.stringify(existing);
    const r = mergePortRecords(existing, [], 'Nmap');
    expect(r.records).toHaveLength(2);
    expect(JSON.stringify(existing)).toBe(copy);
  });

  it('a repeat upload of already stored ports adds nothing', () => {
    const stored = mergePortRecords([], NMAP, 'Nmap').records;
    const again = mergePortRecords(stored, NMAP, 'Nmap');
    expect(again.added).toBe(0);
    expect(again.records).toHaveLength(3);
  });

  it('parsers feed the same merge: an Nmap XML and an Nmap text file of the same scan are one set', () => {
    const xml = '<nmaprun><host><address addr="10.0.0.5" addrtype="ipv4"/><ports><port protocol="tcp" portid="22"><state state="open"/><service name="ssh"/></port></ports></host></nmaprun>';
    const text = 'Nmap scan report for 10.0.0.5\nPORT   STATE SERVICE\n22/tcp open  ssh\n';
    const r = mergePortRecords(mergePortRecords([], parseNmapXml(xml), 'Nmap').records, parseNmapText(text), 'Nmap');
    expect(r.records).toHaveLength(1);
  });
});

describe('nmapPortsFromNessus', () => {
  it('maps host:port/proto with service, skips host-only entries, does not itself drop repeats', () => {
    const r = nmapPortsFromNessus([{ affected: ['10.0.0.1:443/tcp', '10.0.0.2'] }, { affected: ['10.0.0.1:443/tcp', 'fe80::1:53/udp'], services: { 'fe80::1:53/udp': 'dns' } }]);
    expect(r.map((x) => `${x.ip}|${x.port}|${x.protocol}|${x.service}`)).toEqual(['10.0.0.1|443|tcp|', '10.0.0.1|443|tcp|', 'fe80::1|53|udp|dns']);
  });
});

describe('port ids', () => {
  it('are the identity key; incomplete rows get a content id with an occurrence number', () => {
    const list = [rec('10.0.0.1', '80', 'tcp'), rec('10.0.0.1', '', 'tcp', 'x'), rec('10.0.0.1', '', 'tcp', 'x')];
    expect(portIds(list)).toEqual(['10.0.0.1|80|tcp', 'raw:10.0.0.1||tcp|x|open', 'raw:10.0.0.1||tcp|x|open#1']);
    expect(withPortIds(list).map((x) => x.id)).toEqual(portIds(list));
    expect(withPortIds(null)).toEqual([]);
  });
});

// ─── service level: locking, deletion, authorization, audit ───

function makePrisma(initial: NmapPortRecord[], subType = 'NETWORK') {
  const state = { ports: initial as NmapPortRecord[] | null };
  let lock = Promise.resolve();
  const prisma: any = {
    state,
    project: {
      findUnique: jest.fn(async ({ select }: any) => (select?.nmapPorts ? { nmapPorts: state.ports } : { id: 'p1', subType, testerId: 't1', tlId: 'tl1', tester: { assignedTlId: 'tl1' }, tl: { id: 'tl1' } })),
      update: jest.fn(async ({ data }: any) => { state.ports = data.nmapPorts; }),
    },
    $queryRaw: jest.fn(async () => []),
    // The row lock: a transaction waits for the previous one to finish, as FOR UPDATE does.
    $transaction: jest.fn(async (cb: any) => {
      const run = lock.then(() => cb(prisma));
      lock = run.then(() => undefined, () => undefined);
      return run;
    }),
  };
  return prisma;
}

describe('updatePortResults: concurrent writers', () => {
  it('two simultaneous imports of overlapping ports leave no duplicate and lose nothing', async () => {
    const prisma = makePrisma([]);
    const slow = (incoming: NmapPortRecord[], source: 'Nmap' | 'Nessus') =>
      updatePortResults(prisma, 'p1', (cur) => ({ next: mergePortRecords(cur, incoming, source).records, result: null }));
    await Promise.all([slow(NMAP, 'Nmap'), slow(nmapPortsFromNessus(NESSUS_FINDINGS), 'Nessus'), slow(NMAP, 'Nmap')]);
    expect(keys(prisma.state.ports).sort()).toEqual(['192.168.1.10|443|tcp', '192.168.1.10|53|udp', '192.168.1.10|80|tcp', '192.168.1.11|80|tcp']);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3); // the project row is locked every time
  });
});

describe('ProjectsService port results', () => {
  const user = (role: UserRole, id: string) => ({ id, role } as any);
  let prisma: any;
  let audit: { log: jest.Mock };
  let service: ProjectsService;

  async function setup(initial: NmapPortRecord[], subType = 'NETWORK') {
    prisma = makePrisma(initial, subType);
    audit = { log: jest.fn() };
    const mod = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: audit },
        { provide: SettingsService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: ProjectPurgeService, useValue: {} },
      ],
    }).compile();
    service = mod.get(ProjectsService);
  }
  const stored = () => mergePortRecords([], [...NMAP, ...nmapPortsFromNessus(NESSUS_FINDINGS)], 'Nmap').records;
  const admin = user(UserRole.ADMIN, 'a1');

  it('deletes one port result and only that one (same host keeps its others)', async () => {
    await setup(stored());
    const r = await service.deletePortResults('p1', ['192.168.1.10|443|tcp'], admin, 'ip', 'ua');
    expect(r).toEqual({ deleted: 1, remaining: 3 });
    expect(keys(prisma.state.ports).sort()).toEqual(['192.168.1.10|53|udp', '192.168.1.10|80|tcp', '192.168.1.11|80|tcp']);
  });

  it('deletes several selected results in one write and keeps the unselected ones', async () => {
    await setup(stored());
    await service.deletePortResults('p1', ['192.168.1.10|443|tcp', '192.168.1.11|80|tcp'], admin, 'ip', 'ua');
    expect(prisma.project.update).toHaveBeenCalledTimes(1);
    expect(keys(prisma.state.ports).sort()).toEqual(['192.168.1.10|53|udp', '192.168.1.10|80|tcp']);
  });

  it('select all deletes everything that was listed', async () => {
    await setup(stored());
    const all = portIds(prisma.state.ports);
    const r = await service.deletePortResults('p1', all, admin, 'ip', 'ua');
    expect(r.remaining).toBe(0);
    expect(prisma.state.ports).toEqual([]);
  });

  it('is all-or-nothing: an id that no longer exists fails the whole request and removes nothing', async () => {
    await setup(stored());
    await expect(service.deletePortResults('p1', ['192.168.1.10|443|tcp', '9.9.9.9|1|tcp'], admin, 'ip', 'ua')).rejects.toThrow(NotFoundException);
    expect(prisma.project.update).not.toHaveBeenCalled();
    expect(prisma.state.ports).toHaveLength(4);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('a failing write leaves the stored list as it was (no partial result) and is not audited', async () => {
    await setup(stored());
    prisma.project.update.mockRejectedValueOnce(new Error('db down'));
    await expect(service.deletePortResults('p1', ['192.168.1.10|443|tcp'], admin, 'ip', 'ua')).rejects.toThrow('db down');
    expect(prisma.state.ports).toHaveLength(4);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('records the acting user, project and every deleted id in the audit log', async () => {
    await setup(stored());
    await service.deletePortResults('p1', ['192.168.1.10|443|tcp', '192.168.1.11|80|tcp'], admin, '1.2.3.4', 'jest');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'a1', targetType: 'PROJECT', targetId: 'p1', ipAddress: '1.2.3.4',
      details: expect.objectContaining({ portResultsDeleted: ['192.168.1.10|443|tcp', '192.168.1.11|80|tcp'], deletedCount: 2 }),
    }));
  });

  it('rejects an empty selection and a non-Network project', async () => {
    await setup(stored());
    await expect(service.deletePortResults('p1', [], admin, 'ip', 'ua')).rejects.toThrow(BadRequestException);
    await setup(stored(), 'WEB');
    await expect(service.deletePortResults('p1', ['x'], admin, 'ip', 'ua')).rejects.toThrow(BadRequestException);
  });

  it('enforces project access: a tester or team lead outside the project cannot delete (individual or bulk)', async () => {
    await setup(stored());
    await expect(service.deletePortResults('p1', ['192.168.1.10|443|tcp'], user(UserRole.TESTER, 'someone-else'), 'ip', 'ua')).rejects.toThrow(ForbiddenException);
    await expect(service.deletePortResults('p1', portIds(prisma.state.ports), user(UserRole.TEAM_LEAD, 'other-tl'), 'ip', 'ua')).rejects.toThrow(ForbiddenException);
    expect(prisma.state.ports).toHaveLength(4);
  });

  it('only the port list is written: no finding or scope table is touched', async () => {
    await setup(stored());
    await service.deletePortResults('p1', ['192.168.1.10|443|tcp'], admin, 'ip', 'ua');
    expect(Object.keys(prisma.project.update.mock.calls[0][0].data)).toEqual(['nmapPorts']);
    expect(prisma.finding).toBeUndefined();
  });

  it('a deleted port does not come back on the next read of the project, and a repeat import re-adds it only once', async () => {
    await setup(stored());
    await service.deletePortResults('p1', ['192.168.1.10|443|tcp'], admin, 'ip', 'ua');
    expect(keys(prisma.state.ports)).not.toContain('192.168.1.10|443|tcp');
    const again = mergePortRecords(prisma.state.ports, [rec('192.168.1.10', '443', 'tcp', 'https')], 'Nmap');
    expect(again.added).toBe(1);
    expect(again.records.filter((x) => portKey(x) === '192.168.1.10|443|tcp')).toHaveLength(1);
  });
});
