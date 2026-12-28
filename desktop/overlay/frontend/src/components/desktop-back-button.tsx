'use client';

// Desktop edition only: the window has no browser toolbar.
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';

export function DesktopBackButton() {
  const router = useRouter();
  const pathname = usePathname();
  const [canGoBack, setCanGoBack] = useState(false);

  useEffect(() => {
    const check = () => setCanGoBack(Boolean((window as any).navigation?.canGoBack));
    check();
    // The history entry can settle a moment after the path changes.
    const later = setTimeout(check, 300);
    return () => clearTimeout(later);
  }, [pathname]);

  return (
    <button
      type="button"
      onClick={() => ((window as any).pmisLeave ?? ((go: () => void) => go()))(() => router.back())}
      disabled={!canGoBack}
      aria-label="Back to the previous page"
      className="mr-auto flex items-center gap-2 rounded-lg border border-gray-700 px-3 py-1.5 text-sm text-gray-400 transition-all hover:bg-white/5 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <ArrowLeft className="w-4 h-4" /> Back
    </button>
  );
}
