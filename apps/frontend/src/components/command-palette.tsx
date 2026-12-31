'use client';

import { projectLabel, projectSearchText } from '@/lib/project-label';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { CornerDownLeft, DatabaseBackup, FileText, FolderOpen, FolderPlus, Plus, Search, ShieldAlert } from 'lucide-react';
import { api, useAuth } from '@/contexts/auth-context';
import { isRouteAllowed } from '@/lib/rbac';
import { useBranding } from '@/contexts/branding-context';
import { pinnedIds, recentIds, sortByUse } from '@/lib/recent-projects';

type Page = { label: string; href: string; icon: React.ElementType };
type Item = { text?: string; key: string; label: string; hint: string; href?: string; run?: () => void; icon: React.ElementType };

/**
 * ⌘K / Ctrl+K quick switcher: jump to a page or a project. Nothing here is a
 * source of truth for access: projects come from /projects/search (scoped
 * server-side by the same rules as opening a project), pages are re-checked
 * against the route RBAC, and everything is re-fetched on each open so a role
 * or assignment change shows up without a reload. The backend still enforces
 * access on every API call and the layout guards every route.
 */
export function CommandPalette({ pages, open, onOpenChange }: {
  pages: Page[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const { can } = useBranding();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [projects, setProjects] = useState<{ id: string; name: string; clientName: string; scope: string | null }[]>([]);
  const [findings, setFindings] = useState<{ id: string; projectId: string; clientName: string; name: string; severity: string }[]>([]);
  const listRef = useRef<HTMLUListElement>(null);

  // Findings are searched on the server as you type; the answer is scoped to projects you may open.
  useEffect(() => {
    const q = query.trim();
    setFindings([]);
    if (!open || q.length < 2 || !can('findings.view')) return;
    let cancelled = false;
    const later = setTimeout(() => {
      api.get('/findings/search', { params: { q } }).then((r) => { if (!cancelled) setFindings(r.data); }).catch(() => {});
    }, 250);
    return () => { cancelled = true; clearTimeout(later); };
  }, [open, query, user?.id, can]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    setProjects([]); // never show a previous fetch (or previous user's) while the fresh, permission-checked list loads
    let cancelled = false;
    if (!can('projects.view')) { setProjects([]); return; }
    api.get('/projects/search')
      .then((r) => { if (!cancelled) setProjects(r.data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, user?.id, user?.role, can]);

  const items: Item[] = useMemo(() => {
    const all: Item[] = [
      ...pages.filter((p) => isRouteAllowed(p.href, user?.role, can)).map((p) => ({ key: p.href, label: p.label, hint: 'Page', href: p.href, icon: p.icon })),
      ...sortByUse(projects, user ? pinnedIds(user.id) : [], user ? recentIds(user.id) : []).map((r) => ({ key: r.id, label: projectLabel(r), hint: r.scope || '', text: projectSearchText(r), href: `/dashboard/projects/${r.id}`, icon: FolderOpen })),
    ];
    const q = query.trim().toLowerCase();
    const matches = (i: Item) => (i.text ?? `${i.label} ${i.hint}`.toLowerCase()).includes(q);
    const matching = q ? all.filter(matches) : all;

    // Commands. Those on a project are offered for the one last used, or for every project that the words match.
    const action = (key: string, label: string, icon: React.ElementType, to: { href?: string; run?: () => void }): Item =>
      ({ key, label, hint: 'Action', icon, ...to });
    const commands: Item[] = [];
    if (can('projects.create')) commands.push(action('do-new', 'New project', FolderPlus, { href: '/dashboard/projects/new' }));
    const backUp = (window as any).pmisDesktop?.backUpNow;
    if (backUp) commands.push(action('do-backup', 'Back up now', DatabaseBackup, { run: () => (window as any).pmisDesktop.backUpNow() }));
    for (const p of sortByUse(projects, user ? pinnedIds(user.id) : [], user ? recentIds(user.id) : [])) {
      const name = projectLabel(p);
      if (can('findings.add')) commands.push(action(`do-add-${p.id}`, `Add finding to ${name}`, Plus, { href: `/dashboard/projects/${p.id}?do=add-finding` }));
      if (can('reports.generate')) commands.push(action(`do-report-${p.id}`, `Generate report for ${name}`, FileText, { href: `/dashboard/projects/${p.id}?do=report` }));
    }
    const perProject = commands.filter((c) => !['do-new', 'do-backup'].includes(c.key));
    const offered = q ? commands.filter(matches).slice(0, 8) : [...commands.filter((c) => !perProject.includes(c)), ...perProject.slice(0, 2)];
    const found: Item[] = findings.map((f) => ({ key: f.id, label: f.name, hint: `${f.severity} finding · ${f.clientName}`, href: `/dashboard/projects/${f.projectId}`, icon: ShieldAlert }));
    // With nothing typed the commands lead; while searching, the thing searched for does.
    return q ? [...matching.slice(0, 30), ...offered, ...found] : [...offered, ...matching.slice(0, 30)];
  }, [pages, projects, findings, query, user?.role, can]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = (item?: Item) => {
    if (!item) return;
    if (item.run) { onOpenChange(false); item.run(); return; }
    const href = item.href!;
    if (!isRouteAllowed(href.split('?')[0], user?.role, can)) return;
    onOpenChange(false);
    ((window as any).pmisLeave ?? ((go: () => void) => go()))(() => router.push(href));
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[150] bg-black/60 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[15vh] z-[160] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 overflow-hidden rounded-xl border border-gray-700 bg-gray-900 shadow-2xl focus:outline-none"
        >
          <Dialog.Title className="sr-only">Quick search</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-gray-700 px-4">
            <Search className="w-4 h-4 shrink-0 text-gray-500" />
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls="command-list"
              aria-activedescendant={items[active] ? `cmd-${items[active].key}` : undefined}
              aria-label="Search pages, projects and findings"
              placeholder="Search pages, projects and findings…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
                else if (e.key === 'Enter') { e.preventDefault(); go(items[active]); }
              }}
              className="w-full border-0 bg-transparent px-0 py-3 text-sm text-white placeholder:text-gray-500 focus:shadow-none focus:outline-none"
            />
            <kbd className="rounded border border-gray-700 px-1.5 py-0.5 font-mono text-[10px] text-gray-500">Esc</kbd>
          </div>

          <ul id="command-list" role="listbox" ref={listRef} className="max-h-80 overflow-y-auto p-2">
            {items.length === 0 && <li className="px-3 py-6 text-center text-sm text-gray-500">No results</li>}
            {items.map((item, i) => (
              <li
                key={item.key}
                id={`cmd-${item.key}`}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => setActive(i)}
                onClick={() => go(item)}
                className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
                  i === active ? 'bg-emerald-500/10 text-white' : 'text-gray-300'
                }`}
              >
                <item.icon className={`w-4 h-4 shrink-0 ${i === active ? 'text-emerald-400' : 'text-gray-500'}`} />
                <span className="truncate">{item.label}</span>
                <span className="ml-auto truncate text-xs text-gray-500">{item.hint}</span>
                {i === active && <CornerDownLeft className="w-3.5 h-3.5 shrink-0 text-gray-500" />}
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
