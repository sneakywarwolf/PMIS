// Small edits to the copy of apps/ for things that only need a line or two, so no whole file has to be replaced. Every
// `find` must occur exactly once: when PMIS changes that code, the build stops here instead of silently doing nothing.
const settingsTab = (id) => ({ file: 'apps/frontend/src/app/dashboard/settings/page.tsx', find: new RegExp(`^  \\{ id: '${id}', label: .*\\n`, 'm'), replace: '' });

const LAYOUT = 'apps/frontend/src/app/dashboard/layout.tsx';
const SETTINGS = 'apps/frontend/src/app/dashboard/settings/page.tsx';
const PROJECTS = 'apps/frontend/src/app/dashboard/projects/page.tsx';
const CYBERDIGEST = 'apps/frontend/src/app/dashboard/cyberdigest/page.tsx';
const TOAST = 'apps/frontend/src/components/toast-provider.tsx';

export const PATCHES = [
  // Settings tabs that have no meaning for one local user.
  settingsTab('notifications'),
  settingsTab('rbac'),
  settingsTab('system'),
  settingsTab('easterEgg'),

  // The retention job deletes old evidence screenshots, completed projects and removed users. Each desktop installation
  // holds the only copy of its data, so nothing is ever deleted by time.
  { file: 'apps/backend/src/app.module.ts', find: /^ {4}RetentionModule,\r?\n/m, replace: '' },

  // Cyberdigest only polls while the app is open: poll what is due at start-up instead of waiting for the next tick.
  {
    file: 'apps/backend/src/cyberdigest/ingestion.service.ts',
    find: "  @Cron('*/5 * * * *')\n  async tick() {",
    replace: "  onApplicationBootstrap() {\n    setTimeout(() => void this.tick(), 5_000).unref();\n  }\n\n  @Cron('*/5 * * * *')\n  async tick() {",
  },

  // One "Report Contacts" page instead of user management and the separate profile page.
  { file: 'apps/frontend/src/app/dashboard/layout.tsx', find: /^ {2}\{ label: 'Users', href: '\/dashboard\/users', .*$/m, replace: "  { label: 'Report Contacts', href: '/dashboard/contacts', icon: Users }," },
  { file: 'apps/frontend/src/app/dashboard/layout.tsx', find: 'href="/dashboard/profile"', replace: 'href="/dashboard/contacts"' },

  // About: there is no server-side updater to schedule.
  {
    file: 'apps/frontend/src/app/dashboard/about/page.tsx',
    find: /\{isAdmin && \((?=\s*<div className="space-y-3 rounded-lg border border-gray-800 p-4">\s*<h2[^>]*>Schedule update)/,
    replace: '{isAdmin && status.updaterConfigured && (',
  },

  // Pages the desktop edition does not offer: out of the menu and the Ctrl+K search.
  ...['Dashboard', 'Quiz', 'Retention'].map((label) => ({ file: LAYOUT, find: new RegExp(`^  \\{ label: '${label}', href: .*\\n`, 'm'), replace: '' })),

  // A desktop window has no browser toolbar, so it gets a Back button: beside the name at the head of the menu, or as the
  // first row under the logo when the menu is collapsed to icons.
  { file: LAYOUT, find: '                {shortName}\n              </motion.span>\n            )}\n', replace: '                {shortName}\n              </motion.span>\n            )}\n            {!slim && <DesktopBackButton />}\n' },
  { file: LAYOUT, find: '          <nav className="flex-1 py-4 px-2 space-y-1">\n', replace: '          <nav className="flex-1 py-4 px-2 space-y-1">\n            {slim && <DesktopBackButton slim />}\n' },
  { file: LAYOUT, find: "import { useEffect", replace: "import { DesktopBackButton } from '@/components/desktop-back-button';\nimport { DesktopShortcuts } from '@/components/desktop-shortcuts';\nimport { DesktopSaved } from '@/components/desktop-saved';\nimport { DesktopRecent } from '@/components/desktop-recent';\nimport { useEffect" },
  { file: LAYOUT, find: '        <div className="flex items-center justify-end px-4 md:px-6 pt-4 gap-3">\n', replace: '        <div className="flex items-center justify-end px-4 md:px-6 pt-4 gap-3">\n          <DesktopShortcuts />\n          <DesktopSaved />\n          <DesktopRecent />\n' },

  // One person: no role under the name, no filter by Team Lead, and no colours for roles.
  { file: LAYOUT, find: "case 'ADMIN': return 'Administrator';", replace: "case 'ADMIN': return '';" },
  { file: PROJECTS, find: '        {isAdminOrAvp && (\n', replace: '        {false && isAdminOrAvp && (\n' },
  { file: SETTINGS, find: 'Branding & Role Accent Colors', replace: 'Branding' },
  { file: SETTINGS, find: '<div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">\n          {Object.keys(b.roleAccentColors)', replace: '<div className="hidden">\n          {Object.keys(b.roleAccentColors)' },
  { file: SETTINGS, find: '{Object.entries(b.roleAccentColors).map(', replace: '{Object.entries({}).map(' },

  // The last backup, and one a click away, at the foot of the menu.
  { file: LAYOUT, find: "import { useEffect", replace: "import { DesktopBackup } from '@/components/desktop-backup';\nimport { useEffect" },
  { file: LAYOUT, find: '          {/* Bottom */}\n          <div className="p-2 border-t border-cyber-border">\n', replace: '          {/* Bottom */}\n          <div className="p-2 border-t border-cyber-border">\n            {!slim && <DesktopBackup />}\n' },

  // Cyberdigest without the Verification & source health tab.
  {
    file: CYBERDIGEST,
    find: "const tabs = admin ? TABS : TABS.filter((t) => t !== 'Verification & source health' && t !== 'Administration');",
    replace: "const tabs = (admin ? TABS : TABS.filter((t) => t !== 'Administration')).filter((t) => t !== 'Verification & source health');",
  },

  // The themed pop-up everywhere the desktop user acts: in place of the browser's plain alert boxes and confirm box, and for
  // actions that only showed a line of text inside the page.
  { file: TOAST, find: "import { createContext, useCallback, useContext, useState } from 'react';", replace: "import { createContext, useCallback, useContext, useEffect, useState } from 'react';" },
  {
    file: TOAST,
    find: '  return (\n    <ToastContext.Provider',
    replace: "  useEffect(() => {\n    (window as any).pmisToast = showToast;\n    window.alert = (message?: unknown) => showToast(String(message ?? ''), 'error');\n  }, [showToast]);\n\n  return (\n    <ToastContext.Provider",
  },
  {
    file: 'apps/frontend/src/app/dashboard/reports/page.tsx',
    find: "if (!confirm(`Activate \"${template.name}\"? The current active ${template.category}/${template.subType} template will be permanently deleted (file, metadata, and mappings removed).`)) return;",
    replace: "if (!(await confirmDialog({ title: `Activate \"${template.name}\"?`, message: `The current active ${template.category}/${template.subType} template will be permanently deleted (file, metadata, and mappings removed).` }))) return;",
  },
  { file: CYBERDIGEST, find: 'setDraft({}); setMsg(ok); } catch (e) { setMsg(errMsg(e)); }', replace: "setDraft({}); setMsg(ok); toast(ok); } catch (e) { setMsg(errMsg(e)); toast(errMsg(e), 'error'); }" },
  { file: CYBERDIGEST, find: 'await fn(); setMsg(ok); } catch (e) { setMsg(errMsg(e)); }', replace: "await fn(); setMsg(ok); toast(ok); } catch (e) { setMsg(errMsg(e)); toast(errMsg(e), 'error'); }" },
  { file: CYBERDIGEST, find: 'await fn(); await loadList(); loadOne(); } catch (e) { setErr(errMsg(e)); }', replace: "await fn(); await loadList(); loadOne(); toast('Done'); } catch (e) { setErr(errMsg(e)); toast(errMsg(e), 'error'); }" },
  { file: CYBERDIGEST, find: "      await onSubmit(reason);\n      setOpen(false);", replace: "      await onSubmit(reason);\n      toast(`${label}: done`);\n      setOpen(false);" },
  { file: CYBERDIGEST, find: "const TABS = [", replace: "const toast = (message: string, type?: string) => (window as any).pmisToast?.(message, type);\nconst TABS = [" },
  {
    file: 'apps/frontend/src/app/dashboard/about/page.tsx',
    find: "if (kind === 'check') await load('check');",
    replace: "if (kind === 'check') { await load('check'); (window as any).pmisToast?.('Checked for updates', 'info'); }",
  },

  // About offers when to install a newer version, and shows how far a download has got.
  { file: 'apps/frontend/src/app/dashboard/about/page.tsx', find: "import { Markdown } from '@/components/markdown';", replace: "import { Markdown } from '@/components/markdown';\nimport { DesktopLatest, DesktopUpdate } from '@/components/desktop-update';" },
  { file: 'apps/frontend/src/app/dashboard/about/page.tsx', find: '        <dl className="divide-y divide-gray-800 text-sm">', replace: '        <DesktopUpdate />\n\n        <dl className="divide-y divide-gray-800 text-sm">' },

  { file: 'apps/frontend/src/app/dashboard/about/page.tsx', find: "{status.checkError ? 'Could not check for updates' : 'No releases found'}", replace: "{status.checkError ? <DesktopLatest otherwise=\"Could not check for updates\" /> : 'No releases found'}" },

  // Severity colours can be taken from anywhere on the screen; the window's own colour dialog cannot reach outside it.
  { file: SETTINGS, find: "import { LiveMonitor }", replace: "import { ScreenColorButton } from '@/components/desktop-screen-color';\nimport { LiveMonitor }" },
  {
    file: SETTINGS,
    find: /(severityColors: \{ \.\.\.w\.severityColors, \[sev\]: e\.target\.value \} \}\)\}\s*className="w-9 h-9 rounded cursor-pointer bg-transparent shrink-0"\s*\/>)/,
    replace: "severityColors: { ...w.severityColors, [sev]: e.target.value } })}\n                className=\"w-9 h-9 rounded cursor-pointer bg-transparent shrink-0\"\n              />\n              <ScreenColorButton label={sev} onPick={(color) => setCategory('workflow', { severityColors: { ...w.severityColors, [sev]: color } })} />",
  },

  // Nothing is deleted by age on desktop, so the retention periods must not promise it.
  {
    file: SETTINGS,
    find: /      <div[^>\n]*>\n        <h3 className="text-sm font-medium text-white mb-3">Retention &amp; Deletion<\/h3>[\s\S]*?automatically deleted\.<\/p>\n          <\/div>\n        <\/div>\n      <\/div>\n/,
    replace: '',
  },

  // There is nothing to sign out of: no Logout in the sidebar or the account menu, and no inactivity sign-out.
  { file: LAYOUT, find: /            <button\n              onClick=\{async \(\) => \{ await logout\(\); router\.push\('\/login'\); \}\}\n[\s\S]*?<\/button>\n/, replace: '' },
  { file: LAYOUT, find: /              <motion\.div initial=\{\{ opacity: 0, y: -4 \}\} animate=\{\{ opacity: 1, y: 0 \}\} transition=\{\{ delay: 0\.12 \}\}>\n                <button\n                  onClick=\{async \(\) => \{ await logout\(\);[\s\S]*?<\/motion\.div>\n/, replace: '' },
  { file: LAYOUT, find: 'const idleTimer = useIdleTimer(!!user);', replace: 'const idleTimer = useIdleTimer(false);' },

  // A new installation is shown what it still needs.
  { file: PROJECTS, find: "import { RecentProjects }", replace: "import { DesktopSetup } from '@/components/desktop-setup';\nimport { DesktopOpenFile } from '@/components/desktop-open-file';\nimport { RecentProjects }" },
  { file: PROJECTS, find: '      <RecentProjects />\n', replace: '      <DesktopOpenFile />\n      <DesktopSetup />\n      <RecentProjects />\n' },
];

export function applyPatches(patches, read, write) {
  for (const { file, find, replace } of patches) {
    const text = read(file).replace(/\r\n/g, '\n');
    const count = typeof find === 'string' ? text.split(find).length - 1 : [...text.matchAll(new RegExp(find.source, `${find.flags}g`))].length;
    if (count !== 1) throw new Error(`Desktop patch for ${file} expects ${find} once, found it ${count} times. PMIS changed: update desktop/patches.mjs.`);
    write(file, text.replace(find, () => replace));
  }
}
