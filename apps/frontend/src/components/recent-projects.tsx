'use client';

import { projectLabel } from '@/lib/project-label';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Pin, PinOff } from 'lucide-react';
import { api, useAuth } from '@/contexts/auth-context';
import { pinnedIds, recentIds, sortByUse, togglePin, RECENT_CHANGED } from '@/lib/recent-projects';

type Row = { id: string; name: string; clientName: string; scope: string | null };

/** Pinned and recently opened projects. Names come from /projects/search, so a project the user lost access to disappears. */
export function RecentProjects() {
  const { user } = useAuth();
  const [projects, setProjects] = useState<Row[]>([]);
  const [, setChanged] = useState(0);

  useEffect(() => {
    if (!user) return;
    api.get('/projects/search').then((r) => setProjects(r.data)).catch(() => {});
    const refresh = () => setChanged((n) => n + 1);
    window.addEventListener(RECENT_CHANGED, refresh);
    return () => window.removeEventListener(RECENT_CHANGED, refresh);
  }, [user?.id]);

  if (!user || typeof window === 'undefined') return null;
  const pins = pinnedIds(user.id);
  const recent = recentIds(user.id);
  const shown = sortByUse(projects.filter((p) => pins.includes(p.id) || recent.includes(p.id)), pins, recent);
  if (!shown.length) return null;

  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Pinned and recent projects">
      <span className="text-xs text-gray-500">Pinned and recent</span>
      {shown.map((p) => {
        const pinned = pins.includes(p.id);
        return (
          <span key={p.id} className={`flex items-center rounded-lg border ${pinned ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-gray-700'}`}>
            <Link href={`/dashboard/projects/${p.id}`} className="max-w-[16rem] truncate px-3 py-1.5 text-sm text-gray-200 hover:text-white">
              {p.name}{!p.name.toLowerCase().includes(p.clientName.toLowerCase()) && <span className="text-gray-500"> · {p.clientName}</span>}
            </Link>
            <button type="button" onClick={() => togglePin(user.id, p.id)} title={pinned ? 'Unpin' : 'Pin'} aria-label={`${pinned ? 'Unpin' : 'Pin'} ${projectLabel(p)}`}
              className="px-2 py-1.5 text-gray-500 hover:text-white">
              {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
            </button>
          </span>
        );
      })}
    </div>
  );
}
