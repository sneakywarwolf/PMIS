/**
 * What approving (activating) the files of a bulk upload would do, worked out before anything is sent. The rule is the
 * server's: a template replaces whatever is active for the same compliance type, format and Testing Type; a replaced
 * template is deleted, unless it also serves other Testing Types, which it keeps.
 */
export type Upload = { path: string; reportFormat: string; category: string | null; subTypes: string[] };
export type Active = { name: string; category: string; reportFormat: string; subType: string; extraSubTypes?: string[] | null; variant?: string | null };
export type Choice = 'approve' | 'draft' | 'skip' | '';
export type Row = {
  path: string;
  /** Existing templates that approving this file changes. `keeps` is empty when the template would be deleted. */
  replaces: { name: string; loses: string[]; keeps: string[] }[];
  /** Other files of this upload that would replace this one, or be replaced by it. */
  rivals: string[];
};

// ASV keeps an Executive and a Technical template active side by side; the server tells them apart by file name.
const variantOf = (u: Upload) => (u.category !== 'ASV' ? null : /executive[\s_-]*report/i.test(u.path) ? 'EXECUTIVE' : /technical[\s_-]*report/i.test(u.path) ? 'TECHNICAL' : null);

const overlaps = (a: Upload, b: Upload) => a.category === b.category && variantOf(a) === variantOf(b) && a.reportFormat === b.reportFormat && a.subTypes.some((s) => b.subTypes.includes(s));

export function planApproval(uploads: Upload[], active: Active[]): Row[] {
  return uploads.map((upload) => ({
    path: upload.path,
    replaces: active
      .filter((t) => t.category === upload.category && t.reportFormat === upload.reportFormat && (t.variant ?? null) === variantOf(upload))
      .map((t) => {
        const covered = [t.subType, ...(t.extraSubTypes ?? [])];
        return { name: t.name, loses: covered.filter((s) => upload.subTypes.includes(s)), keeps: covered.filter((s) => !upload.subTypes.includes(s)) };
      })
      .filter((t) => t.loses.length > 0),
    rivals: uploads.filter((other) => other.path !== upload.path && overlaps(upload, other)).map((other) => other.path),
  }));
}

/** New templates are approved unless told otherwise; anything that would delete or clash waits for an answer. */
export const startingChoices = (rows: Row[]): Record<string, Choice> =>
  Object.fromEntries(rows.map((r) => [r.path, r.replaces.length || r.rivals.length ? '' : 'approve']));

/** Choosing to approve one of several rivals keeps the others as drafts. */
export function choose(rows: Row[], choices: Record<string, Choice>, path: string, choice: Choice): Record<string, Choice> {
  const next = { ...choices, [path]: choice };
  if (choice === 'approve') {
    for (const rival of rows.find((r) => r.path === path)?.rivals ?? []) if (next[rival] === 'approve' || !next[rival]) next[rival] = 'draft';
  }
  return next;
}

export const decided = (rows: Row[], choices: Record<string, Choice>) =>
  rows.every((r) => choices[r.path] && !(choices[r.path] === 'approve' && r.rivals.some((o) => choices[o] === 'approve')))
  && rows.some((r) => choices[r.path] !== 'skip');
