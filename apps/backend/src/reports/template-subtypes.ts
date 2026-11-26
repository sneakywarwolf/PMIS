import { BadRequestException } from '@nestjs/common';
import { TemplateCategory, TemplateSubType } from '@prisma/client';

/**
 * A template's Activity Types: its primary `subType` plus any `extraSubTypes`. Templates that predate
 * multi-select have no extras, so they cover exactly the one Activity Type they always had.
 */
export const coveredSubTypes = (t: { subType: TemplateSubType; extraSubTypes?: TemplateSubType[] | null }): TemplateSubType[] => [
  t.subType,
  ...(t.extraSubTypes ?? []),
];

/** Prisma filter: templates that cover this Activity Type (as primary or extra). */
export const coversSubType = (subType: TemplateSubType) => ({ OR: [{ subType }, { extraSubTypes: { has: subType } }] });

/** Prisma filter: templates that cover at least one of these Activity Types. */
export const coversAnySubType = (subTypes: TemplateSubType[]) => ({
  OR: subTypes.flatMap((subType) => [{ subType }, { extraSubTypes: { has: subType } }]),
});

/** The Testing Types (platforms) every compliance category offers; each is its own, independently classified type. */
export const PLATFORMS: TemplateSubType[] = [
  TemplateSubType.WEB, TemplateSubType.API, TemplateSubType.MOBILE, TemplateSubType.THICK_CLIENT, TemplateSubType.NETWORK, TemplateSubType.SCR,
];

/**
 * Allowed Testing Types per category. PCI, VAPT, Cert-In and NPCI share one set; the generic `Application` umbrella is
 * not part of it (legacy Cert-In `Application` templates stay stored and listed, but are never selected). ASV is off for now:
 * it has no valid Testing Type.
 */
const ALLOWED: Record<TemplateCategory, TemplateSubType[]> = {
  [TemplateCategory.PCI]: PLATFORMS,
  [TemplateCategory.VAPT]: PLATFORMS,
  [TemplateCategory.CERT_IN]: PLATFORMS,
  [TemplateCategory.NPCI]: PLATFORMS,
  [TemplateCategory.ASV]: [], // ASV is switched off for now (enum value kept so it can return without a migration)
};

/** Rejects a compliance category / Testing Type pair the platform does not offer (server-side, whatever the UI sent). */
export function assertValidClassification(category: TemplateCategory, subType: TemplateSubType): void {
  if (!ALLOWED[category]?.includes(subType)) {
    throw new BadRequestException(`"${subType}" is not a valid Testing Type for ${category}.`);
  }
}

/**
 * Prisma filter: templates eligible for a project of this category + Testing Type. Exact match only: no `Application`
 * umbrella, no other platform, no other compliance type (the caller also filters on the category).
 */
export const eligibleForProject = (_category: TemplateCategory, subType: TemplateSubType) => coversSubType(subType);

/** The same rule as `eligibleForProject`, for a template already loaded: active, same category, Activity Type fits, right format. */
export const isEligibleTemplate = (
  t: { isActive: boolean; category: TemplateCategory; subType: TemplateSubType; extraSubTypes?: TemplateSubType[] | null; reportFormat: string },
  category: TemplateCategory,
  subType: TemplateSubType,
  reportFormat: string,
): boolean => t.isActive && t.category === category && t.reportFormat === reportFormat && coveredSubTypes(t).includes(subType);

/**
 * Validates the additional Activity Types sent with an upload: a JSON array or comma-separated list. Every value
 * must be a real Activity Type (and a Cert-In one for Cert-In templates); the primary and repeats are dropped.
 */
export function parseExtraSubTypes(raw: unknown, primary: TemplateSubType, category: TemplateCategory): TemplateSubType[] {
  const notAvailable = (v: string) => new BadRequestException(`"${v}" is not available for ${category} templates.`);
  if (!ALLOWED[category].includes(primary)) throw notAvailable(primary);
  if (raw === undefined || raw === null || raw === '') return [];
  let values: unknown[];
  if (Array.isArray(raw)) values = raw;
  else if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('[')) {
      try {
        values = JSON.parse(text);
      } catch {
        throw new BadRequestException('Activity Types must be a list of valid values.');
      }
    } else {
      values = text.split(',').map((v) => v.trim()).filter(Boolean);
    }
  } else {
    throw new BadRequestException('Activity Types must be a list of valid values.');
  }

  const valid = Object.values(TemplateSubType) as string[];
  const out: TemplateSubType[] = [];
  for (const v of values) {
    if (typeof v !== 'string' || !valid.includes(v)) {
      throw new BadRequestException(`"${String(v)}" is not a valid Activity Type.`);
    }
    if (!ALLOWED[category].includes(v as TemplateSubType)) throw notAvailable(v);
    if (v !== primary && !out.includes(v as TemplateSubType)) out.push(v as TemplateSubType);
  }
  return out;
}
