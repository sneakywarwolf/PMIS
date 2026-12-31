/**
 * What the forms offer for Compliance Category. ASV is for Network testing only. NPCI is hidden for now: it is listed only
 * where something already is NPCI, so that record still shows its own value and can be saved.
 */
export const TESTING_TYPES = ['WEB', 'API', 'MOBILE', 'THICK_CLIENT', 'NETWORK', 'SCR'];
export const testingTypesFor = (category: string): string[] => (category === 'ASV' ? ['NETWORK'] : TESTING_TYPES);

const LABELS: Record<string, string> = { VAPT: 'VAPT', PCI: 'PCI', CERT_IN: 'Cert-In', ASV: 'ASV', NPCI: 'NPCI' };

/** `subType` is that of an existing project, which cannot change; leave it out while it can still be chosen. */
export function categoryOptions(current?: string | null, subType?: string | null): [string, string][] {
  const offered = ['VAPT', 'PCI', 'CERT_IN'];
  if (current === 'ASV' || !subType || subType === 'NETWORK') offered.push('ASV');
  if (current === 'NPCI') offered.push('NPCI');
  return offered.map((value) => [value, LABELS[value]]);
}

/** Project items an ASV report never prints: its findings come from the scan CSV, and its templates have no such field. */
const ASV_HIDDEN = ['findings', 'issueLog', 'template', 'documentVersion', 'appVersion', 'qaReviewer', 'toolsUsed', 'testingEnvironment', 'testingApproach', 'scopeExposure', 'networkActivityType'] as const;
export const shows = (category: string | null | undefined, item: (typeof ASV_HIDDEN)[number]): boolean => category !== 'ASV' || !ASV_HIDDEN.includes(item);
