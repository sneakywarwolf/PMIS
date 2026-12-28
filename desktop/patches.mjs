// Small edits to the copy of apps/ for things that only need a line or two, so no whole file has to be replaced. Every
// `find` must occur exactly once: when PMIS changes that code, the build stops here instead of silently doing nothing.
const settingsTab = (id) => ({ file: 'apps/frontend/src/app/dashboard/settings/page.tsx', find: new RegExp(`^  \\{ id: '${id}', label: .*\\n`, 'm'), replace: '' });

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

  // About: a build can be newer than the newest published release, and there is no server-side updater to schedule.
  {
    file: 'apps/frontend/src/app/dashboard/about/page.tsx',
    find: "{latest.available ? '— update available' : '— you are up to date'}",
    replace: "{latest.available ? '— update available' : latest.version === status.version ? '— you are up to date' : '— your version is newer than the latest published release'}",
  },
  {
    file: 'apps/frontend/src/app/dashboard/about/page.tsx',
    find: /\{isAdmin && \((?=\s*<div className="space-y-3 rounded-lg border border-gray-800 p-4">\s*<h2[^>]*>Schedule update)/,
    replace: '{isAdmin && status.updaterConfigured && (',
  },
];

export function applyPatches(patches, read, write) {
  for (const { file, find, replace } of patches) {
    const text = read(file).replace(/\r\n/g, '\n');
    const count = typeof find === 'string' ? text.split(find).length - 1 : [...text.matchAll(new RegExp(find.source, `${find.flags}g`))].length;
    if (count !== 1) throw new Error(`Desktop patch for ${file} expects ${find} once, found it ${count} times. PMIS changed: update desktop/patches.mjs.`);
    write(file, text.replace(find, () => replace));
  }
}
