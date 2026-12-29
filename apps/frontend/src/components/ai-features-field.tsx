'use client';

/** The "AI Features exists" tick box. It decides whether {#AI}...{/AI} is printed in the project's Word report. */
export function AiFeaturesField({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div>
      <label className="flex items-center gap-2 text-sm text-gray-200 cursor-pointer">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-emerald-500" />
        AI Features exists
      </label>
      <p className="mt-1 text-xs text-gray-500">Tick if the application has AI features. The report then prints the template&rsquo;s <code>{'{#AI}…{/AI}'}</code> text.</p>
    </div>
  );
}
