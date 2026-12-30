'use client';

// Where a finding's affected instances are not in the project's scope. The server decides which; this only shows it.
import { useState } from 'react';
import { AlertTriangle, ChevronDown, Info } from 'lucide-react';

type Finding = { id: string; outOfScope?: string[]; vulnerability: { name: string } };

export function ScopeWarning({ findings, unchecked }: { findings: Finding[]; unchecked?: boolean }) {
  const [open, setOpen] = useState(true);
  const wrong = findings.filter((f) => f.outOfScope?.length);

  if (unchecked) {
    return (
      <p className="flex items-start gap-2 rounded-lg border border-gray-700 px-3 py-2 text-xs text-gray-400">
        <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        Affected instances could not be checked against the scope: it lists no host name, IP address or URL.
      </p>
    );
  }
  if (!wrong.length) return null;
  return (
    <div role="alert" className="rounded-xl border-l-4 border border-amber-500/50 bg-amber-500/10 p-4">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60">
        <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-amber-400" />
        <span className="flex-1">
          <span className="block text-sm font-semibold text-amber-300">The scope and the vulnerability details do not match</span>
          <span className="block text-xs text-gray-300">
            {wrong.length === 1 ? '1 finding has' : `${wrong.length} findings have`} affected instances outside the project scope. Check the scope and the findings before generating a report.
          </span>
        </span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-amber-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className="mt-3 max-h-56 space-y-2 overflow-y-auto pl-8 text-xs">
          {wrong.map((f) => (
            <li key={f.id}>
              <span className="font-medium text-white">{f.vulnerability.name}</span>
              <span className="block break-all text-amber-300">{f.outOfScope!.slice(0, 10).join(', ')}{f.outOfScope!.length > 10 && ` and ${f.outOfScope!.length - 10} more`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** On a finding's own row. */
export function OutOfScopeBadge({ instances }: { instances?: string[] }) {
  if (!instances?.length) return null;
  return (
    <span title={`Not in the project scope: ${instances.slice(0, 10).join(', ')}`} className="flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">
      <AlertTriangle aria-hidden="true" className="h-3 w-3" /> Outside scope
    </span>
  );
}

/** On a project in the list. */
export function ScopeChip({ count }: { count?: number }) {
  if (!count) return null;
  return (
    <span title={`${count} finding(s) with affected instances outside the project scope`} className="flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">
      <AlertTriangle aria-hidden="true" className="h-3 w-3" /> Scope mismatch
      <span className="sr-only">: {count} finding(s)</span>
    </span>
  );
}
