'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';

/** Expand/collapse control for a long Network Scope list. Pure display: the rows and their data are untouched. */
export function ScopeToggle({ open, onToggle, count }: { open: boolean; onToggle: () => void; count: number }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="mb-2 inline-flex items-center gap-1 rounded text-xs text-gray-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
    >
      <Icon className="w-3.5 h-3.5" />
      {open ? 'Collapse' : 'Expand'} scope ({count} {count === 1 ? 'entry' : 'entries'})
    </button>
  );
}
