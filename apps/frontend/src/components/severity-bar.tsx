'use client';

// A project's findings by severity, in the names and colours the Admin chose.
import { useSeverity } from '@/lib/severity';

const ORDER = ['Critical', 'High', 'Medium', 'Low', 'Info'];

export function SeverityBar({ counts = {} }: { counts?: Record<string, number> }) {
  const sev = useSeverity();
  const present = ORDER.filter((s) => counts[s] > 0);
  const text = present.map((s) => `${counts[s]} ${sev.label(s)}`).join(', ');
  return (
    <div className="mb-3">
      <div role="img" aria-label={text ? `Findings by severity: ${text}` : 'No findings yet'} className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-gray-800">
        {present.map((s) => <span key={s} style={{ flexGrow: counts[s], backgroundColor: sev.color(s) }} />)}
      </div>
      {present.length > 0 && (
        <div aria-hidden="true" className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-gray-400">
          {present.map((s) => (
            <span key={s} className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: sev.color(s) }} />
              {counts[s]} {sev.label(s)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
