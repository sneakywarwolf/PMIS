'use client';

import { useId } from 'react';
import { Check, Sparkles } from 'lucide-react';

/** The "Application has AI features" tick box. It decides whether {#AI}...{/AI} is printed in the project's Word report. */
export function AiFeaturesField({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    // The whole card is the tick box's label. The real input stays for the keyboard and screen readers, out of sight.
    <label
      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--color-accent)] ${
        checked ? 'border-[var(--color-accent)] bg-[color-mix(in_srgb,var(--color-accent)_8%,transparent)]' : 'border-cyber-border hover:border-[var(--color-accent)]'
      }`}
    >
      <span className="relative mt-0.5 h-5 w-5 shrink-0">
        {/* Invisible, but exactly over the drawn box, so it is what a pointer lands on. */}
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-labelledby={`${id}-name`} aria-describedby={`${id}-hint`} className="absolute inset-0 z-10 m-0 h-5 w-5 cursor-pointer opacity-0" />
        <span
          aria-hidden="true"
          className={`flex h-5 w-5 items-center justify-center rounded-md border-2 transition-colors ${checked ? 'border-[var(--color-accent)] bg-[var(--color-accent)]' : 'border-gray-500'}`}
        >
          <Check className={`h-3.5 w-3.5 text-gray-900 transition-transform ${checked ? 'scale-100' : 'scale-0'}`} strokeWidth={3.5} />
        </span>
      </span>
      <span>
        <span id={`${id}-name`} className="flex items-center gap-2 text-sm font-medium text-white">
          Application has AI features
          <Sparkles aria-hidden="true" className="h-4 w-4 text-[var(--color-accent)]" />
        </span>
        <span id={`${id}-hint`} className="mt-1 block text-xs text-gray-400">
          Tick if the application uses AI, such as a chatbot, an LLM or generative AI, AI agents, RAG-based search or machine-learning models.
        </span>
      </span>
    </label>
  );
}
