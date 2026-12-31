/** The same rule the server uses (backend common/poc-validation.util.ts), applied to the steps as typed. */
export type Readiness = 'ready' | 'steps_missing' | 'poc_missing' | 'both_missing';

export const READINESS: Record<Readiness, { title: string; help: string }> = {
  ready: { title: 'Steps and PoC added', help: 'This finding is ready for the report.' },
  steps_missing: { title: 'Steps missing', help: 'Every step needs a description.' },
  poc_missing: { title: 'PoC missing', help: 'Every step needs a screenshot.' },
  both_missing: { title: 'Steps and PoC missing', help: 'Add a step with a description and a screenshot.' },
};

export function readinessOf(steps: { description?: string | null; imagePath?: string | null }[]): Readiness {
  const described = steps.length > 0 && steps.every((s) => !!s.description?.trim());
  const pictured = steps.length > 0 && steps.every((s) => !!s.imagePath?.trim());
  if (described && pictured) return 'ready';
  if (!described && !pictured) return 'both_missing';
  return described ? 'poc_missing' : 'steps_missing';
}
