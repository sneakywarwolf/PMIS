import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_USERS, loadDefaultVulnerabilities } from './defaults';

const seed = fs.readFileSync(path.resolve(__dirname, '../../../prisma/seed.ts'), 'utf-8');

describe('reset defaults stay in sync with prisma/seed.ts', () => {
  it.each(DEFAULT_USERS.map((u) => [u.username, u]))('account %s matches the seed', (_name, u: any) => {
    expect(seed).toContain(`username: '${u.username}'`);
    expect(seed).toContain(`email: '${u.email}'`);
    // The seed generates the admin password (or reads ADMIN_PASSWORD); only demo users have fixed ones.
    if (u.username !== 'admin') expect(seed).toContain(`'${u.password}'`);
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
