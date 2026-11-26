import { TemplateCategory as C, TemplateSubType as S } from '@prisma/client';
import { eligibleForProject, isEligibleTemplate, parseExtraSubTypes } from './template-subtypes';

describe('template activity types', () => {
  const t = (over: object = {}) => ({ isActive: true, category: C.CERT_IN, subType: S.APPLICATION, extraSubTypes: [] as S[], reportFormat: 'WORD', ...over });
  it('no Application umbrella: a project is matched on its own Testing Type only', () => {
    for (const c of [C.CERT_IN, C.PCI, C.VAPT, C.NPCI]) expect(eligibleForProject(c, S.WEB)).toEqual({ OR: [{ subType: S.WEB }, { extraSubTypes: { has: S.WEB } }] });
  });
  it('rejects Application (primary or extra) for PCI/VAPT/Cert-In/NPCI uploads', () => {
    for (const c of [C.PCI, C.VAPT, C.CERT_IN, C.NPCI]) {
      expect(() => parseExtraSubTypes([], S.APPLICATION, c)).toThrow();
      expect(() => parseExtraSubTypes([S.APPLICATION], S.WEB, c)).toThrow();
      expect(parseExtraSubTypes([S.API, S.NETWORK], S.WEB, c)).toEqual([S.API, S.NETWORK]);
    }
  });

  describe('isEligibleTemplate (backend re-check of a pinned template)', () => {
    it('Cert-In: each platform needs a template of its own', () => {
      expect(isEligibleTemplate(t({ subType: S.WEB }), C.CERT_IN, S.WEB, 'WORD')).toBe(true);
      expect(isEligibleTemplate(t({ subType: S.WEB }), C.CERT_IN, S.API, 'WORD')).toBe(false);
      expect(isEligibleTemplate(t(), C.CERT_IN, S.WEB, 'WORD')).toBe(false); // legacy Application template
    });
    it('PCI / VAPT: only a template covering the Testing Type itself (primary or extra)', () => {
      expect(isEligibleTemplate(t({ category: C.PCI, subType: S.WEB }), C.PCI, S.WEB, 'WORD')).toBe(true);
      expect(isEligibleTemplate(t({ category: C.PCI, subType: S.API, extraSubTypes: [S.WEB] }), C.PCI, S.WEB, 'WORD')).toBe(true);
      expect(isEligibleTemplate(t({ category: C.PCI, subType: S.APPLICATION }), C.PCI, S.WEB, 'WORD')).toBe(false);
    });
    it('rejects an inactive template, another category and another report format', () => {
      expect(isEligibleTemplate(t({ isActive: false, subType: S.WEB }), C.CERT_IN, S.WEB, 'WORD')).toBe(false);
      expect(isEligibleTemplate(t({ category: C.PCI, subType: S.WEB }), C.VAPT, S.WEB, 'WORD')).toBe(false);
      expect(isEligibleTemplate(t({ subType: S.WEB }), C.CERT_IN, S.WEB, 'EXCEL')).toBe(false);
    });
  });

  it('SCR: PCI / VAPT need an SCR template; Cert-In needs its own SCR template, never the Application one', () => {
    expect(isEligibleTemplate(t({ category: C.VAPT, subType: S.SCR }), C.VAPT, S.SCR, 'WORD')).toBe(true);
    expect(isEligibleTemplate(t({ category: C.PCI, subType: S.WEB, extraSubTypes: [S.SCR] }), C.PCI, S.SCR, 'WORD')).toBe(true);
    expect(isEligibleTemplate(t({ category: C.VAPT, subType: S.WEB }), C.VAPT, S.SCR, 'WORD')).toBe(false);
    expect(isEligibleTemplate(t({ category: C.CERT_IN, subType: S.SCR }), C.CERT_IN, S.SCR, 'WORD')).toBe(true);
    expect(isEligibleTemplate(t({ category: C.CERT_IN, subType: S.SCR }), C.CERT_IN, S.SCR, 'EXCEL')).toBe(false); // the format still has to match
    expect(isEligibleTemplate(t({ category: C.CERT_IN, subType: S.APPLICATION }), C.CERT_IN, S.SCR, 'WORD')).toBe(false); // no silent fallback
    expect(isEligibleTemplate(t({ category: C.CERT_IN, subType: S.NETWORK }), C.CERT_IN, S.SCR, 'WORD')).toBe(false);
  });

  it('Cert-In uploads accept the six platforms and refuse Application', () => {
    expect(parseExtraSubTypes(['SCR'], S.WEB, C.CERT_IN)).toEqual([S.SCR]);
    expect(parseExtraSubTypes([], S.SCR, C.CERT_IN)).toEqual([]);
    expect(() => parseExtraSubTypes([], S.APPLICATION, C.CERT_IN)).toThrow();
    expect(parseExtraSubTypes(['SCR'], S.WEB, C.VAPT)).toEqual([S.SCR]);
    expect(() => parseExtraSubTypes(['APPLICATION'], S.SCR, C.PCI)).toThrow();
  });
});
