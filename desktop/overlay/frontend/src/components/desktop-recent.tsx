'use client';

// Desktop edition only: hands the pinned and recent projects to the shell for the Windows taskbar.
import { projectLabel } from '@/lib/project-label';
import { useEffect } from 'react';
import { api, useAuth } from '@/contexts/auth-context';
import { pinnedIds, recentIds, sortByUse, RECENT_CHANGED } from '@/lib/recent-projects';

export function DesktopRecent() {
  const { user } = useAuth();

  useEffect(() => {
    const bridge = (window as any).pmisDesktop;
    if (!user || !bridge?.setRecent) return;
    const send = async () => {
      const pins = pinnedIds(user.id);
      const recent = recentIds(user.id);
      const { data } = await api.get('/projects/search');
      const shown = sortByUse<any>(data.filter((p: any) => pins.includes(p.id) || recent.includes(p.id)), pins, recent);
      await bridge.setRecent(shown.map((p: any) => ({ id: p.id, title: projectLabel(p) })));
    };
    const refresh = () => { send().catch(() => {}); };
    refresh();
    window.addEventListener(RECENT_CHANGED, refresh);
    return () => window.removeEventListener(RECENT_CHANGED, refresh);
  }, [user?.id]);

  return null;
}
