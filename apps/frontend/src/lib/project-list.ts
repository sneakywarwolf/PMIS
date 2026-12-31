/** What the Projects page shows and how it is ordered. Kept apart from the page so it can be tested. */
export const PROJECT_SORTS = [
  ['newest', 'Newest first'],
  ['start', 'Start date'],
  ['client', 'Client A–Z'],
  ['name', 'Application A–Z'],
  ['status', 'Status'],
] as const;
export type ProjectSort = (typeof PROJECT_SORTS)[number][0];

const STATUS_ORDER = ['NOT_STARTED', 'IN_PROGRESS', 'AWAITING_REVIEW', 'COMPLETED'];
const TYPE_LABELS: Record<string, string> = {
  WEB: 'Web', API: 'API', MOBILE: 'Mobile', THICK_CLIENT: 'Thick Client', NETWORK: 'Network', SCR: 'SCR', APPLICATION: 'Application', CERT_IN: 'Cert-In',
};

type Sortable = { name: string; clientName: string; status: string; startDate: string };

/** 'newest' keeps the order the server sends (newest created first); ties keep it too. */
export function sortProjects<T extends Sortable>(projects: T[], sort: ProjectSort): T[] {
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  const by: Record<ProjectSort, ((a: T, b: T) => number) | null> = {
    newest: null,
    start: (a, b) => Date.parse(b.startDate) - Date.parse(a.startDate),
    client: (a, b) => text(a.clientName, b.clientName) || text(a.name, b.name),
    name: (a, b) => text(a.name, b.name) || text(a.clientName, b.clientName),
    status: (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status),
  };
  const compare = by[sort];
  return compare ? [...projects].sort(compare) : projects;
}

export const typeLabel = (value: string) => TYPE_LABELS[value] ?? value;

/** The compliance type and testing type of a project, as shown on its card. */
export const projectTypes = (p: { complianceType?: string | null; category?: string | null; subType?: string | null }) =>
  [p.complianceType || p.category, p.subType].filter((v): v is string => Boolean(v)).map(typeLabel);

/** Why a report cannot be generated yet, or null when it can. */
export const reportBlockedReason = (p: { _count?: { findings: number }; complianceStatus?: string | null; findingsNotReady?: number }) => {
  if (!(p._count?.findings ?? 0) && p.complianceStatus !== 'Compliant') return 'Add a finding, or set the status to Compliant, to generate a report.';
  const n = p.findingsNotReady ?? 0;
  return n ? `${n} finding${n === 1 ? ' needs' : 's need'} steps or PoC before a report.` : null;
};
