'use client';

// Desktop edition only: take a colour from anywhere on the screen.
import { Pipette } from 'lucide-react';

export function ScreenColorButton({ label, onPick }: { label: string; onPick: (color: string) => void }) {
  const pick = async () => {
    try {
      const color = await (window as any).pmisDesktop?.pickColor();
      if (color) onPick(color);
    } catch {
      (window as any).pmisToast?.('The screen could not be captured.', 'error');
    }
  };
  return (
    <button type="button" onClick={pick} title="Pick a colour from anywhere on the screen" aria-label={`Pick the ${label} colour from the screen`}
      className="shrink-0 rounded-lg border border-gray-700 p-2 text-gray-400 transition-all hover:bg-white/5 hover:text-white">
      <Pipette className="w-4 h-4" />
    </button>
  );
}
