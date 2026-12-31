import * as fs from 'fs';
import * as path from 'path';
import * as argon2 from 'argon2';
import { DEFAULT_USERS, hashDefaultPasswords, loadDefaultVulnerabilities } from './defaults';

const seed = fs.readFileSync(path.resolve(__dirname, '../../../prisma/seed.ts'), 'utf-8');

describe('reset defaults stay in sync with prisma/seed.ts', () => {
  it.each(DEFAULT_USERS.map((u) => [u.username, u]))('account %s matches the seed', (_name, u: any) => {
    expect(seed).toContain(`username: '${u.username}'`);
    expect(seed).toContain(`email: '${u.email}'`);
    // Admin has no password in the repository; only the demo users do.
    if (u.demoPassword) expect(seed).toContain(`'${u.demoPassword}'`);
    expect(seed).toContain(`role: UserRole.${u.role}`);
  });

  it('testers are under the team lead in both', () => {
    expect(DEFAULT_USERS.filter((u) => u.underTeamLead).map((u) => u.username)).toEqual(['tester1', 'tester2']);
    expect(seed.match(/assignedTlId: tl\.id/g)).toHaveLength(2);
  });

  it('keeps one entry per name (first wins), exactly like the seed', () => {
    const raw: { name: string }[] = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../prisma/vulnerabilities.json'), 'utf-8'));
    const firstByName = new Map<string, number>();
    raw.forEach((v, i) => firstByName.has(v.name) || firstByName.set(v.name, i));

    const loaded = loadDefaultVulnerabilities();
    expect(loaded).toHaveLength(firstByName.size);
    expect(new Set(loaded.map((v) => v.name)).size).toBe(loaded.length);
    expect(loaded.map((v) => v.name)).toEqual([...firstByName.keys()]);
    expect(seed).toContain('where: { name: vuln.name }'); // the seed's dedupe rule this mirrors
  });

  it('the vulnerability dataset loads and every entry has the required fields', () => {
    const vulns = loadDefaultVulnerabilities();
    expect(vulns.length).toBeGreaterThan(100);
    for (const v of vulns) {
      for (const k of ['name', 'severity', 'description', 'impact', 'remediation', 'references'] as const) {
        expect(typeof v[k]).toBe('string');
      }
    }
    // The seed reads the same file.
    expect(seed).toContain("'vulnerabilities.json'");
  });
});

// New installations get the library from the seed file, existing ones from a migration: both must be the same.
describe('the default vulnerability library', () => {
  const library = loadDefaultVulnerabilities();
  const sql = fs.readFileSync(path.resolve(__dirname, '../../../prisma/migrations/20261231000100_replace_vulnerability_library/migration.sql'), 'utf-8');

  it('has unique names, a known severity and category, and a score that matches it', () => {
    const band = (score: number) => (score === 0 ? 'Info' : score < 4 ? 'Low' : score < 7 ? 'Medium' : score < 9 ? 'High' : 'Critical');
    expect(new Set(library.map((v) => v.name.toLowerCase())).size).toBe(library.length);
    for (const v of library) {
      expect(v.severity).toBe(band(v.cvssScore!));
      expect(['APPLICATION_API', 'NETWORK']).toContain(v.category);
      expect(v.cveId === null || /^CVE-\d{4}-\d+$/.test(v.cveId!)).toBe(true);
    }
  });

  it('is what the replacing migration inserts', () => {
    expect(sql.match(/^\('libv119_\d{4}',/gm)).toHaveLength(library.length);
    const quoted = (v: string) => `'${v.replace(/'/g, "''")}'`;
    for (const v of library) {
      for (const value of [v.name, v.severity, v.description, v.impact, v.remediation, v.references, v.category]) expect(sql).toContain(quoted(value));
    }
  });
});

// A reset must not put a password that anyone can read in the repository back onto an installation.
describe('passwords of the restored accounts', () => {
  jest.setTimeout(60_000);
  const published = ['Admin@1234567890!', 'Tl@1234567890!', 'Tester@1234567890!'];
  const matchesPublished = async (hash: string) => (await Promise.all(published.map((p) => argon2.verify(hash, p)))).some(Boolean);

  it('are random without ADMIN_PASSWORD or SEED_DEMO, and returned to be shown once', async () => {
    const { hashes, generated } = await hashDefaultPasswords({});
    expect(Object.keys(generated).sort()).toEqual(['admin', 'teamlead', 'tester1', 'tester2']);
    expect(new Set(Object.values(generated)).size).toBe(4);
    for (const username of Object.keys(generated)) {
      expect(await argon2.verify(hashes[username], generated[username])).toBe(true);
      expect(await matchesPublished(hashes[username])).toBe(false);
    }
  });

  it('use ADMIN_PASSWORD for admin, without echoing it', async () => {
    const { hashes, generated } = await hashDefaultPasswords({ ADMIN_PASSWORD: 'Chosen-Passw0rd!x1' });
    expect(await argon2.verify(hashes.admin, 'Chosen-Passw0rd!x1')).toBe(true);
    expect(generated.admin).toBeUndefined();
  });

  it('use the demo passwords only with SEED_DEMO=true, and never for admin', async () => {
    const { hashes, generated } = await hashDefaultPasswords({ SEED_DEMO: 'true' });
    expect(await argon2.verify(hashes.teamlead, 'Tl@1234567890!')).toBe(true);
    expect(await argon2.verify(hashes.tester1, 'Tester@1234567890!')).toBe(true);
    expect(await matchesPublished(hashes.admin)).toBe(false);
    expect(Object.keys(generated)).toEqual(['admin']);
  });
});
