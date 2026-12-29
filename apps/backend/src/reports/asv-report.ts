// Scan + project -> what the Word engine needs for an ASV report. New placeholders all start with "ASV ".
import { ReportVariant } from '@prisma/client';
import { LINE_SEP } from '../common/nessus-text.util';
import type { FieldRule, FindingData } from './docx-manipulator.service';
import { AsvFinding, classify, Scan, Severity, severityOf } from './asv-scan';

export const asvVariantFromName = (name: string): ReportVariant | null =>
  /executive[\s_-]*report/i.test(name) ? 'EXECUTIVE' : /technical[\s_-]*report/i.test(name) ? 'TECHNICAL' : null;

const byText = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
const top = (list: AsvFinding[]) => list.reduce<number | null>((s, f) => (f.score === null ? s : Math.max(s ?? 0, f.score)), null);
const passFail = (fail: boolean) => (fail ? 'Fail' : 'Pass');
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].join(LINE_SEP);
const groupBy = (list: AsvFinding[], key: (f: AsvFinding) => string) => {
  const groups = new Map<string, AsvFinding[]>();
  for (const f of list) groups.set(key(f), [...(groups.get(key(f)) ?? []), f]);
  return [...groups.values()];
};

/** One finding block for a group of scan rows that share a vulnerability. */
function toFinding(group: AsvFinding[], no: number, affected: string): FindingData {
  const f = group[0];
  const score = top(group);
  const fail = group.some((g) => g.fail);
  const severity = severityOf(score);
  return {
    no,
    title: f.title,
    severity,
    cvssScore: score,
    cvssVector: group.find((g) => g.score === score)?.vector || null,
    description: f.threat,
    impact: f.impact,
    remediation: f.solution,
    references: f.vendorRef,
    cveId: f.cve || null,
    cweId: null,
    affectedInstances: affected,
    authenticationType: null,
    vulnerabilityDependency: null,
    reportStatus: 'Open',
    findingType: 'VA',
    pocText: unique(group.map((g) => (group.length > 1 ? `${g.ip}: ${g.result}` : g.result))).replace(/\r?\n/g, LINE_SEP),
    pocSteps: [],
    extra: {
      asv_pass_fail: passFail(fail),
      asv_fqdn: unique(group.map((g) => g.dns)) || 'N/A',
      asv_operating_system: unique(group.map((g) => g.os)) || 'N/A',
      asv_vulnerability_type: f.type,
      asv_category: f.category || 'N/A',
    },
  };
}

const DETAIL_KEYS: [string, string][] = [
  ['asv_spoc_contact', 'phone'], ['asv_city', 'city'], ['asv_state_province', 'state'], ['asv_zip', 'zip'],
  ['asv_country', 'country'], ['asv_client_url', 'website'], ['asv_hosts_in_account', 'hostsInAccount'],
];

export function buildAsvReport(scan: Scan, project: { endDate?: Date | null; asvDetails?: unknown }, formatDate: (d: Date) => string) {
  const findings = scan.rows.map(classify).sort((a, b) => byText(a.ip, b.ip));
  const info = (f: AsvFinding) => !f.fail && !f.score;

  // Part 3a: one line per host and vulnerability, worst first within a host.
  const lines = groupBy(findings.filter((f) => !info(f)), (f) => `${f.ip}|${f.qid}`)
    .sort((a, b) => byText(a[0].ip, b[0].ip) || (top(b) ?? -1) - (top(a) ?? -1));
  const summary = lines.map((g, i) => toFinding(g, i + 1, [g[0].ip, unique(g.map((f) => f.port))].filter(Boolean).join(' ').split(LINE_SEP).join(', ')));

  // Detailed findings: one block per vulnerability, listing every affected host.
  const details = groupBy(findings, (f) => f.qid)
    .sort((a, b) => (top(b) ?? -1) - (top(a) ?? -1) || byText(a[0].title, b[0].title))
    .map((g, i) => toFinding(g, i + 1, unique(g.map((f) => [f.ip, f.port].filter(Boolean).join(' ')))));

  const hosts = groupBy(findings, (f) => f.ip);
  const components = hosts.map((g) => ({ asv_ip_and_domain: g[0].ip, asv_pass_fail: passFail(g.some((f) => f.fail)) }));
  const scope = hosts.map((g) => ({ asv_domain_name: unique(g.map((f) => f.dns)) || 'N/A', asv_associated_ips: g[0].ip }));

  const infoCount = groupBy(findings.filter(info), (f) => `${f.ip}|${f.qid}`).length;
  // Informational rows are not in Part 3a, so they are counted here; all of them pass.
  const count = (severity: Severity, failed: boolean) =>
    summary.filter((f) => f.severity === severity && f.extra!.asv_pass_fail === passFail(failed)).length +
    (severity === 'Info' && !failed ? infoCount : 0);

  const values: Record<string, string> = {};
  let pass = 0, fail = 0;
  for (const severity of ['High', 'Medium', 'Low', 'Info'] as Severity[]) {
    const failed = count(severity, true);
    const passed = count(severity, false);
    const key = `asv_${severity.toLowerCase()}`;
    values[`${key}_fail`] = String(failed);
    values[`${key}_pass`] = String(passed);
    values[`${key}_total`] = String(failed + passed);
    fail += failed;
    pass += passed;
  }
  values.asv_total_fail = values.asv_fail_count = String(fail);
  values.asv_total_pass = String(pass);
  values.asv_total_count = String(pass + fail);
  values.asv_excluded_count = String(scan.excludedCount);
  values.asv_hosts_active = String(scan.activeHosts ?? hosts.length);
  values.asv_expiry_date = project.endDate ? formatDate(new Date(project.endDate.getTime() + 90 * 86_400_000)) : 'N/A';
  const client = (project.asvDetails ?? {}) as Record<string, string | undefined>;
  for (const [placeholder, key] of DETAIL_KEYS) values[placeholder] = client[key] || 'N/A';

  const rules: FieldRule[] = Object.entries(values).map(([name, value]) => ({ match: [name], exact: true, value }));
  return {
    summary,
    details,
    rules,
    rowSets: [components, scope],
    pass,
    fail,
    complianceStatus: findings.some((f) => f.fail) ? 'Non-Compliant' : 'Compliant',
    notices: scan.notices,
    review: findings.filter((f) => f.flags.length).map((f) => ({ ip: f.ip, port: f.port, qid: f.qid, title: f.title, flags: f.flags })),
    findingCount: findings.length,
    hostCount: hosts.length,
  };
}
export type AsvReport = ReturnType<typeof buildAsvReport>;
