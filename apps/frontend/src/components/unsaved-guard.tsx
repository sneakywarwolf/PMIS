'use client';

// Ask before leaving a page, or closing it, with typed changes that were not saved.
import { SIGNED_OUT } from '@/lib/unsaved';
import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useConfirm } from '@/components/confirm-provider';
import { api } from '@/contexts/auth-context';

// What was typed into since the last save. An element that has left the page (dialog closed, page changed) no longer counts.
const edited = new Set<Element>();
// Requests that are not a save.
const NOT_A_SAVE = /presence|auth\/|preview|parse|export/;

export const unsaved = () => Array.from(edited).some((el) => el.isConnected);

/** Whether typing here is work that could be lost, as opposed to searching or filtering. */
function counts(el: Element) {
  if (el.matches('[data-no-dirty], [type=search], [type=file], [role=combobox], input[placeholder*="earch"]')) return false;
  if (el.matches('select, [type=checkbox], [type=radio]')) {
    return Boolean(el.closest('form, [role=dialog], .fixed.inset-0')) || window.location.pathname.startsWith('/dashboard/settings');
  }
  return el.matches('input, textarea, [contenteditable=""], [contenteditable=true]');
}

export function UnsavedGuard() {
  const router = useRouter();
  const pathname = usePathname();
  const confirm = useConfirm();

  useEffect(() => edited.clear(), [pathname]);

  useEffect(() => {
    const ask = async (go: () => void) => {
      if (unsaved()) {
        const leave = await confirm({ title: 'Leave without saving?', message: 'What you typed on this page has not been saved.', confirmLabel: 'Leave', danger: true });
        if (!leave) return;
        edited.clear();
      }
      go();
    };
    const note = (event: Event) => {
      const el = event.target as Element;
      if (event.isTrusted && el instanceof Element && counts(el)) edited.add(el);
    };
    const click = (event: MouseEvent) => {
      const link = (event.target as Element)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || !unsaved() || link.target === '_blank' || link.hasAttribute('download')) return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      ask(() => router.push(url.pathname + url.search));
    };
    const saved = api.interceptors.response.use((response) => {
      const { method = 'get', url = '' } = response.config;
      if (method.toLowerCase() !== 'get' && !NOT_A_SAVE.test(url)) edited.clear();
      return response;
    });
    // Reloading or closing a browser tab. Not in the desktop app: its window asks by itself (pmisUnsaved), and there the
    // browser's way of refusing would block it without saying anything.
    const unload = (event: BeforeUnloadEvent) => {
      if (unsaved() && !(window as any).pmisDesktop) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', unload);
    const forget = () => edited.clear();
    window.addEventListener(SIGNED_OUT, forget);
    (window as any).pmisLeave = ask;
    (window as any).pmisUnsaved = unsaved;
    window.addEventListener('input', note, true);
    window.addEventListener('change', note, true);
    window.addEventListener('click', click, true);
    return () => {
      api.interceptors.response.eject(saved);
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener(SIGNED_OUT, forget);
      window.removeEventListener('input', note, true);
      window.removeEventListener('change', note, true);
      window.removeEventListener('click', click, true);
    };
  }, [router, confirm]);

  return null;
}
