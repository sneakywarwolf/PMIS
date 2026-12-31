'use client';

// Desktop edition only: the window has no browser toolbar.
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';

export function DesktopBackButton({ slim = false }: { slim?: boolean }) {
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
      title="Back"
      // With the menu open it sits at the end of the logo row; on the icon rail it is a row like the links under it.
      className={`group grid shrink-0 place-items-center rounded-lg text-gray-300 transition-colors hover:bg-emerald-500/10 hover:text-emerald-300 disabled:pointer-events-none disabled:opacity-30 ${
        slim ? 'h-10 w-full' : 'ml-auto h-9 w-9 border border-cyber-border bg-white/5 hover:border-emerald-500/40'
      }`}
    >
      <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" />
    </button>
  );
}
