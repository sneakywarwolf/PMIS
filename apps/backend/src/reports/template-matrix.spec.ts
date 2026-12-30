import { TemplateCategory as C, TemplateSubType as S } from '@prisma/client';
import { assertValidClassification, eligibleForProject, isEligibleTemplate, PLATFORMS } from './template-subtypes';

// Compliance Type x Platform -> expected template. Matching is exact: a missing template is an error, never a fallback.
const tpl = (category: C, subType: S, over: object = {}) => ({ isActive: true, category, subType, extraSubTypes: [] as S[], reportFormat: 'WORD' as const, ...over });
const picks = (category: C, project: S) =>
  Object.values(S).filter((s) => isEligibleTemplate(tpl(category, s), category, project, 'WORD'));
const COMPLIANCE = [C.CERT_IN, C.PCI, C.VAPT, C.NPCI];

describe('compliance / platform -> template matrix', () => {
  it('every compliance type offers the same independent platform set, with no Application umbrella', () => {
    expect(PLATFORMS).toEqual([S.WEB, S.API, S.MOBILE, S.THICK_CLIENT, S.NETWORK, S.SCR]);
    for (const c of COMPLIANCE) {
      for (const p of PLATFORMS) expect(() => assertValidClassification(c, p)).not.toThrow();
      expect(() => assertValidClassification(c, S.APPLICATION)).toThrow();
    }
  });

  it.each(COMPLIANCE.flatMap((c) => PLATFORMS.map((p) => [c, p] as [C, S])))('%s + %s selects only its own template', (c, p) => {
    expect(picks(c, p)).toEqual([p]);
  });

  it.each(COMPLIANCE.flatMap((c) => PLATFORMS.map((p) => [c, p] as [C, S])))('%s + %s never selects another compliance type', (c, p) => {
    for (const other of COMPLIANCE.filter((o) => o !== c)) {
      expect(isEligibleTemplate(tpl(other, p), c, p, 'WORD')).toBe(false);
    }
  });

  it('ASV is for Network testing only', () => {
    expect(() => assertValidClassification(C.ASV, S.NETWORK)).not.toThrow();
    for (const p of Object.values(S).filter((p) => p !== S.NETWORK)) expect(() => assertValidClassification(C.ASV, p)).toThrow();
  });

  it('a legacy Cert-In Application template is kept but never used for Web / API / Mobile / Thick Client', () => {
    for (const p of [S.WEB, S.API, S.MOBILE, S.THICK_CLIENT]) {
      expect(isEligibleTemplate(tpl(C.CERT_IN, S.APPLICATION), C.CERT_IN, p, 'WORD')).toBe(false);
      expect(JSON.stringify(eligibleForProject(C.CERT_IN, p))).not.toContain('APPLICATION');
    }
  });

  it('an inactive template or another report format is not selected', () => {
    expect(isEligibleTemplate(tpl(C.NPCI, S.WEB, { isActive: false }), C.NPCI, S.WEB, 'WORD')).toBe(false);
    expect(isEligibleTemplate(tpl(C.NPCI, S.WEB), C.NPCI, S.WEB, 'EXCEL')).toBe(false);
  });
});
