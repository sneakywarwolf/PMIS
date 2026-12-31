# Changelog

## 1.1.16

- New: project cards show findings by severity and the days left.
- New: **Ctrl+K** also runs commands: New project, Add finding, Generate report and, on desktop, Back up now.
- New: findings are added and edited in a side panel that lists the project's findings, says whether steps and PoC are added, and accepts screenshots by drag and drop.
- Change: the finding panel shows PoC steps first, with screenshot thumbnails that enlarge; the CVSS override, dependency and closure remarks are under **More details**.
- Change: a project card says how many findings still need steps or PoC and keeps **Report** off until they have them.
- Desktop: the Back button is a compact arrow beside the PMIS name in the menu.
- Import Project has its own icon, different from Project Export.
- Security: resetting users no longer restores passwords that are published in this repository. `admin` gets `ADMIN_PASSWORD` or a random password; the demo accounts get the demo passwords only with `SEED_DEMO=true`. Random passwords are printed once.
- Security: a sign-in, token refresh or password change still in progress during an admin password reset or a deactivation no longer keeps a session. Deactivating an account ends its sessions.
- Security: an evidence image can only be attached to the finding that owns it, and deleting a project or findings keeps files that something else still uses.
- Security: testers can no longer add, change or delete PoC steps once a finding leaves Draft, including through a Nessus re-import.
- Security: approving or rejecting works only on a pending vulnerability request, so a published entry can no longer be withdrawn that way.
- Security: crafted feed text can no longer stall the backend; a feed item with a link over 2,048 characters is skipped.
- Security: sign-in lock-out answers the same for real and unknown emails; the heavy-route rate limit can no longer be skipped by changing the path's case or adding a slash.
- Security: `users.edit` alone can no longer activate or deactivate accounts; a Tester allowed to list users sees their own team only; edits can be proposed only on published library entries; arcade endpoints require `quiz.play`; another team's completion stats no longer include project names; open easter-egg admin connections are rechecked.
- Security: CSV exports quote a bare carriage return, and report placeholders inside finding or scan text are printed instead of expanded.
- Desktop security: restoring a backup keeps this computer's database settings; each service must prove it is the one PMIS started; an update installed from a file runs a private, re-verified copy. Restore only backups you trust.
- Security: a feed server replying with an invalid status no longer stops the backend.
- Security: crafted Nmap text, CSV and `.xlsx` uploads can no longer stall or crash the backend. A first sheet whose values span more than 200 columns or 2,000,000 cells is refused.
- New: **Approve all drafts** in *Reports > Browse Templates*, with a review of which to approve and what each would replace. A template that fails validation stays a draft.
- Desktop: PMIS starts faster. Database preparation is skipped when nothing changed, the API and web interface start together, and a progress bar moves while it starts.

## 1.1.15

- New: **ASV** reporting. Upload the Qualys PCI scan CSV on the project, then generate the Executive or the Technical report. Severity, Pass/Fail (CVSS 4.0 and above, or Qualys `PCI Vuln`), counts, the pie chart and Compliance Status come from the scan. The Executive and Technical reports of one scan carry the same document version.
- New (ASV): an optional Qualys PCI Technical Report PDF adds each host's applicable patches to Host Comments and fills Part 3b and 3c. It is accepted only if its hosts, not-active hosts, failing count and date match the CSV. Both uploads say what file they expect and why one was refused. Parts 2, 3a, 3b and 3c can be previewed on the project.
- New (ASV): Detailed Findings run host by host, with the IP above each host's findings. Part 3a lists each vulnerability once with all its components. Host Comments lists the fixes for each failing host. Severity shows as coloured badges. Hosts that did not answer the scan are listed as not active (`{ASV Inactive Hosts}`). Qualys HTML layout tags are stripped.
- New (ASV): the scan's ports are added to Port Results, combined with Nmap imports without duplicates. The Version column prints the Nmap version or N/A (re-import older Nmap results).
- Change (ASV): ASV projects no longer ask for Testing Limitation.
- Docs: the site's Overview and Installation pages show the one-step desktop installers.
- New: ASV report templates. Upload a `.docx` whose file name contains `Executive-Report` or `Technical-Report`; one of each stays active. New placeholders start with `ASV `; existing placeholders are unchanged.
- Fix: a Word text box holding a placeholder is no longer lost on generation.
- Migrations `asv_reporting` and `asv_pdf` (additive). Docker and desktop apply them on start; from source, run `db:migrate`.

## 1.1.14

- Security: the backend's `js-yaml` is updated to 4.3.3 ([GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j), resource exhaustion).

## 1.1.13

- Fix: creating a finding without tester notes (through the API) returned a server error.
- New: a warning when a finding's affected instances are not in the project's scope: on the project, on the finding and on the project's card. Hosts and IP addresses are compared (with wildcards, address blocks and ranges); paths and ports are not.
- Fix: loading a page while over the request limit, or during a server error, sent a signed-in user to the login page.
- Fix (desktop): settings are written so that a half-written file can never reset them.
- Desktop: the window has a smallest size; team features a single user has no use for (role under the name, Team Lead filter, role colours) are gone; the menu shows when the data was last backed up, with *Back up now*.
- Desktop (Windows): while an update installs, a small window says so instead of nothing being on screen.
- Fix: Ctrl+K did not find a project by its application name when it had a scope. Projects are now shown as *Application · Client* there and under *Pinned and recent*.
- New: the server edition also asks before you leave a page, reload or close it with typed changes that were not saved.
- Fix: severity badges are solid, with black or white text, so that Critical can be read.
- Fix: form fields are linked to their labels, each menu entry is one `Tab` stop, and *Skip to content* passes the menu.

## 1.1.12

- Change: Bulk upload has a redesigned card: a drop area for the `.zip`, select all or none, a filter for files that still need types, clearer rows and a result summary with failures first.
- Change: the Projects button is now **Import Project**, and only PMIS project files (`.pmisproject`) are accepted.
- Change: on *Upload Template*, bulk upload sits beside the single upload on wide windows instead of below it.

## 1.1.11

- New: **Import and approve all** for bulk template upload, with a review first: approve, keep as draft or leave out each file, and keep or replace the template it would supersede. It replaces the *Activate templates that pass validation* tick box.
- New (desktop): when a newer version exists, About has an **Update now** button with a menu: download now and install when PMIS is closed, or schedule a date and time. A waiting update can be cancelled, and its signature is checked again before it is installed.
- Change: *Check for updates* only checks. Where a server has an updater configured, PMIS asks before starting the update; it used to schedule it at once.
- Change: About says plainly when a server cannot install updates itself, and the documentation explains how to upgrade a Docker installation.

## 1.1.10

- Fix (desktop): before closing to install an update, PMIS says that it starts again by itself. Opened while still installing on Windows, it says so instead of naming a missing file.
- Change: **ASV** is offered as a Compliance Category, for Network testing only. NPCI is hidden for now; existing NPCI projects and templates keep working.
- Change: the AI tick box has a new look.
- Change: the AI tick box reads *Application has AI features*, with examples of what counts as AI.
- Change: pointing at a project card now highlights only its border, not the whole card.
- Fix: About showed *Up to date / idle* while offering a newer version.
- Change: release notes and the change log on About are formatted instead of showing Markdown marks.
- New (desktop): About shows the progress of an update download and install, which only the window title did before.

## 1.1.9 (2026-12-30)

- Change: **new default Vulnerability Library** of 349 entries (240 Application/API, 109 Network) with CVSS vectors and CWE IDs. **It replaces the library in existing installations on upgrade**: the entries in use before are retired, including edited and own entries; findings and reports that use them are unchanged, and requests waiting for approval are kept.
- Fix: saving an edit of a project that has no end date was refused ("endDate must be a valid ISO 8601 date string").
- New: **AI Features** tick box on Web, API, Mobile and Thick Client projects, and the conditional block `{#AI}...{/AI}` for Word templates: its content is printed only when the box is ticked. Network and SCR projects are not asked and never print it. Existing projects start unticked. It is carried by project export and import.
- Fix: the new default severity colours and date formats of 1.1.8 did not appear on an installation that had saved any setting before, because saving stored every default. A one-time database migration moves values still equal to an old default; a colour or format that was chosen stays.
- Change: the report generation date (`{Month DD, YYYY}` in templates) is now YYYY-MM-DD by default, like 2026-10-05. A format other than the old default that was chosen in Settings > Formatting stays.
- New: project cards show the compliance and testing type and the date range, say why *Report* is unavailable, and keep *Delete* in a menu; the list can be sorted; a project can be opened from the keyboard.
- Change: the project under the pointer on the Projects page is clearly highlighted, in the theme's accent colour, in grid and table view.
- New: **search and filters in Reports > Browse Templates**: search by name, Compliance Type, Testing Type, Word or Excel, and Active or Draft, and filter by testing type and status. Each template is titled by what it is for, with its name below.
- Fix: **bulk template import shows live progress**: the upload percentage, how many templates are done and which one is being checked, and a result that stays. It is still shown after leaving the Reports page and coming back.
- Fix: the calendar button in date fields was nearly invisible on the dark themes. It is now drawn in each theme's accent colour.
- New (desktop, Windows): uninstalling can also delete all PMIS data, settings included. It asks, keeps the data by default, and never deletes during an update or a repair.
- Security: updated dependencies with published advisories: `ws`, `engine.io`, `engine.io-client`, `socket.io-adapter`, `axios`, `semver` and Next.js (15.5.31).
- Security: the backend image no longer contains npm, whose bundled `tar` has published advisories. Inside the container use `prisma` and `node` directly, not `npm` or `npx`.
- Security: an encrypted project file must carry a full-length authentication tag.

## 1.1.8 (2026-12-29)

- New: **Desktop edition** (single user, no Docker), Windows first. Built from the same code as the server product, with a bundled PostgreSQL, local file storage and no login screen. Linux (.deb, AppImage) packages are built and tested in CI. macOS is not released.
  - Report Contacts page (Tester, Team Lead, Manager/AVP); settings and pages that have no meaning for one user are left out, including Logout, the inactivity sign-out and the retention periods; nothing is deleted by age.
  - Manual or automatic (daily, weekly) encrypted backup and restore; database health and storage check; diagnostic log export with addresses, passwords and tokens removed.
  - Signed in-app updates and updates from a file (Windows and Linux; a `.deb` update is verified again as root), database copy before an upgrade, repair by reinstalling.
  - Fix: on Windows, the database could fail to start after a restore and leave PMIS waiting. The start now has a time limit and is retried.
  - Fix: on Linux, a backup, restore or close could wait without end for the web interface to stop. It is now ended after 10 seconds.
  - Fix: closing PMIS while it was still starting could leave its database running, so that the next start failed.
  - Download folder, open reports after saving, remembered window size, Back button, keyboard shortcuts, drag-and-drop, warning before closing during a report or import, disk space checks.
- New: **Bulk upload of report templates** from a .zip (Reports > Upload Template): Compliance Type and Testing Type are read from file and folder names, shown for correction, then imported as drafts or activated. The page shows progress and says what was imported and what failed, with the reason.
- Database: one new migration (project export and import audit events), applied automatically.
- Fix: **upgrading a database created before 1.1.3** (including 1.1.2 and earlier releases) was refused. The older migrations are shipped again, applied automatically, and the upgrade check compares against the baseline schema instead of the newest one.
- Fix: About no longer calls a build that is newer than the latest release "up to date", or shows that older release's notes; it shows the change log instead.
- Change: error pop-ups stay on screen longer.
- Change (desktop): about 7,000 files the app never reads are left out of the installer, and only the English Electron language pack is shipped, so it is smaller (the Windows installer went from about 262 MB to 243 MB) and quicker to install.
- New (desktop): asks before leaving a page or closing with typed changes that were not saved; offers "Show in folder" after saving a file; a new installation shows what it needs before its first report.
- New (desktop): a right-click menu (cut, copy, paste, copy or save an image) with English (US and UK) spelling suggestions from dictionaries in the package, so nothing is downloaded; a progress bar for update downloads, backup and restore; `.pmisproject` and `.pmisbackup` files open in PMIS from the file manager, asking before anything is imported or replaced; on Windows, pinned and recent projects in the taskbar menu (they show client names; Preferences turns it off).
- New: **export and import a project**, to hand an engagement with its findings and PoC images to another PMIS. The `.pmisproject` file can be encrypted with a passphrase. The importer becomes the tester; vulnerabilities that differ from the local Vulnerability DB are copied into the project, never into the DB. Generated reports and change history are not included.
- Security: a project file cannot set statuses the importer's role may not set (without *Change finding status*, imported findings are drafts), and a small file that unpacks into far too much data is refused before it is read.
- Fix: exporting a project with many images took over a minute; images are no longer compressed a second time.
- Fix (desktop): when the database port is taken, PMIS says so instead of only that the database did not start.
- Fix: a project with a large Site Map (over 5 MB of rows) could be exported but not imported.
- New: Ctrl+K also searches findings (name, CVE, CWE, notes), only in projects you may open.
- New: pinned and recently opened projects are listed above the project list and first in Ctrl+K. They are remembered in each browser.
- Change: default severity colours are now Critical `#C00000`, High `#FF0000`, Medium `#FFC000`, Low `#FFFF00`, Informational `#92D050` (badges, charts and the Severity cell in reports). Colours an Admin has saved in Settings > Workflow are kept.
- New (desktop, Windows and Linux): a button beside each severity colour picks a colour from anywhere on the screen.
- Change: default date formats. `{Report Date}` (also used in report and Issue Log file names) is now DD-MM-YYYY instead of YYYY-MM-DD, and `{End Date}` is now "October 29, 2026" instead of DD-MM-YYYY. A format an Admin has saved in Settings > Formatting is kept.

## 1.1.7 (Unreleased)

- Change: ASV removed from all selectors and rejected by the server for now (enum value kept).
- New: **NPCI** compliance type, independent of PCI / VAPT / Cert-In, with the same Testing Types (Web, API, Mobile, Thick Client, Network, SCR). Available in project create/edit and template upload. Migration `npci_compliance_type` (additive).
- Change: **Cert-In templates are per Testing Type** (Web, API, Mobile, Thick Client, Network, SCR); the generic `Application` umbrella is gone from upload and matching. Existing Cert-In `Application` templates are kept and listed but no longer selected: re-upload them under the right Testing Type (nothing is guessed). Template matching is exact on Compliance Type + Testing Type + format, with no cross-compliance fallback; the server rejects invalid combinations; editing a project's Compliance Type moves its template category with it.
- New: conditional blocks `{#internal}` / `{#external}` (Scope Exposure) and `{#blackbox}` / `{#greybox}` (Testing Approach). A missing value keeps none. `{Black Box/Grey Box}` is unchanged.
- Fix: deleting a project now also removes its stored Site Map upload files.

## 1.1.6 (Unreleased)

- Fix: **SCR Site Map uploads of any realistic size.** The import is queued (existing Redis/BullMQ) and parsed in a worker thread with its own heap cap, one at a time, so the API stays responsive. The project's Site Map is replaced only after the whole file is read and validated; a failed import keeps the previous one and can be retried. The fixed 20,000-row cap is now `SITE_MAP_MAX_ROWS` (default 100,000). The SCR page shows status, progress, rejected rows and a Retry button; the project payload carries only the first 500 Site Map rows plus a count. Migration `site_map_imports`.
- Fix: **PCI / VAPT SCR "Summary of Findings"** was left as placeholders: summary tables without a score column (Likelihood | Impact | Severity | Status) are now recognised and numbered. Likelihood and Impact come from the risk matrix for any finding; only the Severity cell is colour-coded.
- Fix: detail finding tables no longer get a mismatched grid when the template uses percentage widths.
- Fix: `.fpr` archives with many bundled source files (limit 5,000 -> 200,000 entries).
- Fix: date-picker calendar icon visible on dark themes.

## 1.1.5 (Unreleased)

- New: **Port Results are deduplicated and can be deleted.** Nmap and Nessus ports go through one merge (host + port + protocol, normalized): the same port from either scan, or a repeat upload, appears once; different ports, hosts, TCP/UDP are never merged; each source's service/status is kept. Imports run under a project lock. Delete one or several selected ports (confirmation, all-or-nothing, audited; new permission *Delete Port Results*). The section is collapsed by default.
- New: **a Nessus import also adds its ports (with service names)** to the project's port table used by the report.
- New: **Closure Remarks** per finding for Compliant projects (editable by the tester; default sentence otherwise) as a last row of each finding table. Migration `finding_closure_remarks`.
- New: **Line of Code (LOC)** field for SCR projects and the `{LOC}` placeholder. Migration `project_loc`.
- New: Start Date in the project edit form (assigned tester); End Date cannot be before Start Date; project dates no longer shift a day.
- New: **Apply to Finding** in the CVSS calculator saves the score and vector at once.
- New: PoC steps for SCR findings, printed in the "Code Snippet:" row of SCR templates.
- New: Network Scope list is collapsible. Pending Approval marks a request whose name already exists in the Vulnerability DB.
- Fix: conditional blocks (`{#x}...{/x}`) are removed cleanly in every position (shared paragraphs, across cells and rows); a malformed block now fails with a clear message instead of leaving markers. Affected Instances print one per line; SCR reports print at most 20 references per finding; the Table of Contents drops entries of removed sections (page numbers are recalculated by Word on open).
- Changed: report file names carry the version as `v1.0`, `v1.1`...; the version is assigned under a project lock.

## 1.1.4 (Unreleased)
- Improved: **a Severity conflict between rows with the same Name is chosen in the import preview.** Instead of refusing the file, the entry shows a dropdown with the distinct severities found in its rows (spelling and case ignored); the **highest severity is selected by default** (Medium for Low vs Medium) and you can change it; the server checks any choice is one of those severities, and the chosen severity is saved on the single finding (and used by lists, filters, dashboards and reports). The chosen and original severities are recorded in the import's audit entry. Conflicts in other fields (CVSS, Description, CVE ...) still block the import as before.
- Improved: **a PT finding imported with POC/Results can be reported without Steps and screenshots.** The imported text counts as its evidence (the report prints it in the PoC snapshot cell), so the finding no longer blocks Generate Report. Findings without POC/Results, and findings picked from the Vulnerability DB, are judged exactly as before. Opening a finding (VA or PT list) now shows its **POC/Results** when it has one.
- New: **Delete All PT Findings** button on the project's Findings tab, beside Delete All VA Findings. It deletes every PT finding of the project (picked from the Vulnerability DB, added manually or imported from a file) with its POC steps and screenshots, after a confirmation; VA findings, the Vulnerability DB, other projects and reports are untouched, and a Tester only deletes their own. New permission *Delete all PT findings of a project* (Settings > RBAC; on by default for every role, like Delete All VA Findings).
- New: **Settings > Attachments > Maximum Rows Per Import File** (Admin only; 100 to 50,000, default 10,000). Source rows are counted per file before rows with the same Name are merged; a file over the limit is refused whole, with the limit and the row count found, and nothing is saved. The files of one import together are also limited to 50,000 rows. Other roles no longer receive this setting from `GET /settings`.
- Improved: **imports of many rows are about 20x faster** (bulk inserts: 10,000 rows in ~4 s instead of ~79 s; 50,000 in ~21 s, measured). A 20,000-row import used to run past the 120 s transaction limit and fail.
- Fix: the Import Project Findings preview now shows the parsed **POC/Results** as its last column (the real value, with *Show full* for long text) instead of a fixed label.
- New: **Import Project Findings accepts several files at once** (up to 10, each up to 10,000 rows; the limit was 5,000). The files are checked together as one import and rows with the same Name are merged across files; the preview shows `file, row N` for each source row, and an error names the file it is in.
- New: **Import Project Findings: `POC/Results` column and automatic grouping.** `POC/Results` is the new last column; its text is stored on the finding and printed in the existing `{Fix POC Snapshot}` cell for a step that has no screenshot (the same place scan output already uses). Rows in one file with the same Name (spaces and case ignored) now become one finding: Affected Instances are combined and every POC/Results is kept, headed by its instances. If the merged rows disagree on Severity, CVSS, Description or another value, the preview flags the conflict and nothing is imported until the file is fixed; before, a repeated name was an error. The preview shows *Merged — N rows* (click it to see the original rows) and a tick box per finding; an unticked finding is left out whole. Files without these columns still import.
- New: **Import Project Findings has an optional `Affected Instances` column** (the 4th column, before CVSS; one host or URL per line inside the cell). It fills the finding's Affected Instances, so the existing `{Affected Instances}` report placeholders pick it up in Word and Excel. Files in the earlier 11-column layout are still accepted. The sample file and the *i* tooltip show the new header row.

## 1.1.3 (Unreleased)
- Fix: **the default vulnerability library no longer comes back on restart.** The backend container runs the seed on every start, and the seed re-created any default entry whose name was missing, so entries an Admin had deleted, renamed, or replaced with a bulk upload reappeared after a restart or an upgrade. The default library is now loaded only while the library is empty (a first install); after that it belongs to the Admins and is left as it is. The admin account is still created only if missing, and demo data is unchanged.
- Fix: **an exported vulnerability library can be uploaded again.** The CSV export wrote the column header `References` while the upload (and the sample file) use `Reference`, so a file exported from PMIS was refused. The export now writes the same header row as the sample file, and files exported by earlier versions are still accepted. The upload rules are otherwise unchanged: header names and order are exact, and every entry needs a reference (6 of the shipped default entries have none, so an unedited export of a fresh install stops at the first of them with a message naming the row).
- New: **temporarily locked accounts and lock settings.** Admins see every temporarily locked account at the top of *User Management* (name, email, role, reason, lock start, scheduled unlock time and a live countdown) and can *Unlock User* after a confirmation; the unlock removes only the lock, so the password and every other check still apply. *Settings > Security* has two new settings, *Failed Sign-ins Before a Lock* (3 to 20, default 5) and *Lock Duration* (1 to 240 minutes, default 15); they apply to later locks, and accounts that are already locked keep their unlock time. Installs that set `MAX_LOGIN_ATTEMPTS` keep that value until an Admin saves the setting. The lock is a server-side record with a server-generated expiry (it survives restarts, and expires by itself with nobody signed in); the lock decision no longer depends on a counter checked before the slow password test, so parallel guesses cannot get past the limit (at most the configured number of password checks run). Audit log: *account locked*, *lock expired*, *account unlocked* (and the settings change as before). One additive migration (three audit actions). The lock and unlock routes are Admin-only and cannot be delegated in *Settings > RBAC*.
- Security audit (full report: `SECURITY-AUDIT-REPORT.md`). **Action needed on upgrade: add `REDIS_PASSWORD` to `.env`** (`openssl rand -hex 32`); Redis now requires a password and `docker compose up` stops with a clear message until it is set. Other changes: a user with delegated user-management rights can no longer create, promote, reset or deactivate Admin accounts or touch other teams (they manage only Testers assigned to them); `DELETE /projects/:id` applies team scoping when delegated; login no longer reveals which accounts exist (timing and lock message); uploaded .docx/.xlsx files are checked against their real decompressed size; the vulnerability library ignores unexpected fields (status, requestedById and so on) in create, edit and request bodies; answering the daily quiz no longer returns whether the answer was correct before the reveal; Redis token revocation uses SCAN instead of KEYS; the backend and frontend containers run with no capabilities, no privilege escalation and a read-only root filesystem; `docker-compose.dev.yml` publishes its ports on 127.0.0.1 only; all GitHub Actions are pinned to commit SHAs and the gitleaks download is checksum-verified; the `qs` dependency is pinned to a patched version; the vulnerability CSV export neutralises formulas in the severity column. Second-round items: the rate limit can no longer be dodged with a forged `X-Forwarded-For` (the frontend appends the real peer address and the backend trusts one hop; set `TRUST_PROXY_HOPS=2` behind one reverse proxy or tunnel, see the Deployment guide); changing a password now ends the old session (a stolen access token stops working) and signs the person in again on a new one; a refresh token can be redeemed once, even by simultaneous requests; page scripts now need a per-request nonce, so injected inline scripts and `onclick`/`onerror` attributes are refused, and the CSP no longer allows `ws:`/`wss:` in production; `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` are `same-origin`; the frontend image uses Next's standalone output (418 MB instead of 1.89 GB) and no longer contains npm; Postgres, Redis and RustFS drop all Linux capabilities (Redis now runs as the `redis` user); memory limits on the backend, frontend and Redis; npm is pinned in the images; `file-type` and `uuid` advisories cleared; optional restricted database user (`apps/backend/database/restricted-user.sql`). Third round: **NestJS 11** (from 10; with Express 5), which clears the last 6 `npm audit` advisories (production audit: 0 vulnerabilities in both apps); `style-src` no longer allows `'unsafe-inline'` for `<style>` elements (only for `style=""` attributes) and the fallback CSP no longer allows inline scripts; `Cross-Origin-Embedder-Policy: credentialless` (the page is now cross-origin isolated); security headers on socket.io responses; every container, including PostgreSQL, Redis and RustFS, runs with a read-only root filesystem. Fourth round (deep review): attaching a library entry to a finding now respects the library's visibility rules (before, another tester's pending request could be read that way); tag-stripping in Fortify imports is linear (a hostile file could block the server for minutes); template upload and report generation validate category, activity type, report format and dates (400 instead of 500); findings and library entries validate types, sizes and the CVSS range; settings reject inherited property names; JWT: no default secret, HS256 only, refresh tokens are never accepted as access tokens, and the dev example secrets are refused in production; the activity feed returns only who, what and when to non-Admins; a password change must differ from the current password; usernames and emails are unique ignoring case.
- Database: the 61 incremental migrations are replaced by one verified baseline migration (`20261107000000_baseline`) ahead of the first production release; every later change is a new numbered migration. A new startup check (`npm run db:migrate`, used by Docker and all start/setup scripts) recognises databases created before the baseline and records it as applied **without running it** only if the full old history is present and the schema matches exactly; anything else stops the backend with an explanation and changes nothing. `setup.bat`/`setup.sh` no longer fall back to `prisma migrate dev`. The baseline's checksum is pinned by a test. Procedures (new migrations, backups, rollback) are in `apps/backend/database/README.md`. Databases at an older release must first be upgraded with the release that still has the individual migrations.
- New: **Cyberdigest** (left menu), a verified daily cybersecurity digest. It ingests The Hacker News, BleepingComputer, Cyber Security News, PortSwigger and Cloudflare feeds, checks every cited CVE against CVE.org and the NVD, and syncs the CISA KEV catalog. Each item shows its source and verification status; anything unsupported is withheld or labelled, never shown as fact. News is "attributed reporting" until an Admin verifies it; a confirmed zero-day needs dated primary evidence and a recorded Admin approval (KEV, headlines, proofs of concept and missing patches never confirm one). No AI model is used. The daily digest is built and published automatically after the configured time (default 08:00 Asia/Kolkata) once its checks pass, with job locks, retries with backoff, catch-up after restarts, retention, a "previous digest, N hours old" fallback, in-app notifications, correction flags and Admin alerts for failing sources and jobs. **Administrators control everything; every other role is read-only** (enforced by the server, not part of RBAC). An Admin-only Administration tab has two separate switches (available to non-admins; processing pipeline), schedule, time zone, coverage, retention, an approved-link-hostname list and an "add a news feed" action. Links are validated centrally (https, exact approved hostnames, no redirects/proxies), feed fetches are checked against the connected IP address (SSRF/DNS-rebinding), and the CSP no longer allows remote images. CERT-In is not covered (it has no machine-readable feed). Two new notification types. Additive migrations only. See the User Guide and `CYBERDIGEST-SECURITY-AUDIT.md`.
- Word templates: new optional `{#web}...{/web}` (Web Application and API), `{#mobile}...{/mobile}` and `{#tc}...{/tc}` (Thick Client) blocks, same markers and formatting handling as `{#VA}` / `{#PT}`. `{#network}` is now kept for any Network project, not only Cert-In. Platform blocks follow the project's Testing Type (Platform); all are optional.
- Templates: when a new template is activated and replaces an old one, the old one is now always deleted (file and field mappings included) instead of staying as an inactive copy in Browse Templates. Reports already generated keep their files; they only lose the link to the template that made them.
- Fix: in SCR (Fortify) reports each reference ([1], [2], [3] ...) now starts on its own line in Word; before, the whole list ran together on one line.
- Security scan fixes: the backend no longer uses the `minio` client library (its `decode-uri-component` dependency had a high-severity advisory). File storage now goes through the AWS S3 client against the same RustFS store; the `MINIO_*` settings, bucket and stored files are unchanged. The backend image also replaces the `undici` bundled inside npm with the patched 6.29.1. The backend `npm audit` and image scan pass at the high/critical level again.
- Security scan fixes: the frontend pins `follow-redirects` to 1.16.2 (1.16.1 now has a high-severity advisory), and the frontend image gets the same bundled-npm `undici` patch as the backend image.
- Repository: the local design and review notes in `docs/` are no longer tracked by Git (the folder is ignored).

## 1.1.2 (2026-10-30)
- Word templates: `{#network}...{/network}` and `{#SCR}...{/SCR}` blocks (same markers as `{#VA}` / `{#PT}`). `{#network}` is kept only for a Cert-In + Network project, `{#SCR}` only for an SCR project (Cert-In, PCI or VAPT), and each is removed for every other project. Both are optional: a template without them generates normally, and a block with a missing closing marker is logged and left as it is, never an error.
- SCR projects have three new project fields: Code Location (`{Code Location}`), Scanning System Username (`{system username}`) and Scanning System Hostname (`{system hostname}`). They show only for SCR, are saved per project, and fill the placeholders from that project's own values (blank when empty). They are in the parameter registry, so Admin template mapping can use them. On SCR projects the Application Name and Scope boxes show SCR-specific hint text. One additive migration.
- Cert-In now has SCR as its own template Activity Type (Network, Application, SCR). A Cert-In SCR project uses only a Cert-In SCR template, for Word and Excel, and never falls back to the Application template; with none active, report generation says an SCR template is needed. Application keeps serving every other non-Network project. No data is migrated, and existing Application templates and projects are untouched.
- Fortify findings in SCR projects get `{Likelihood}` and `{Impact}` (Low, Medium or High) from the Overall Risk Severity matrix, derived from each finding's severity (Critical: High/High, High: Medium/High, Medium: Medium/Medium, Low: Low/Medium, Info: Low/Low as Likelihood/Impact) and following a severity change. For these findings `{Impact}` is the matrix level and `{Vulnerability Impact}` stays the narrative text; every other finding and project keeps `{Impact}` as the narrative text. A severity the matrix does not support leaves both blank (and cannot be imported).
- Reports: the SCR Site Map fills a table containing `{Directory Name}` and `{File Name}`, one row per uploaded file (a single empty row when there is no Site Map).
- The Reports item in the menu (and the dashboard shortcut) is now for Admins only by default. A new RBAC feature, Open the Reports page (Settings > RBAC > Reports), lets an Admin switch it on for AVP, Team Lead or Tester. Generating, downloading and listing reports from a project do not depend on it.
- Project details of an SCR project show the imported Site Map (Directory Name, File Name) directly below Tools Used. Nothing is shown when no Site Map has been uploaded.
- Settings > Formatting > Additional date placeholder formats: a drop-down for `{Start Date}`, `{End Date}` and the Report Generation Date (`{Month DD, YYYY}`), controlling how each prints in reports. The defaults are what reports printed before (Start and Generation Date "October 05, 2026", End Date DD-MM-YYYY), so nothing changes until an Admin changes them; `{Report Date}` keeps its own setting.
- Reports & Templates: the separate Generate Report tab is gone; reports are generated from the project page. The page opens on Browse Templates.
- SCR projects no longer show Testing Approach and Types of Login System (create, edit and project details). Saved values are kept.
- SCR projects ask for the SHA-1 value (create, view and edit), like Mobile and Thick Client projects; `{SHA-1}` is filled in reports.
- `{End Date}` in reports prints as DD-MM-YYYY (one of the formats in Settings > Formatting) instead of "October 29, 2026".
- Adding or editing POC steps now shows a warning: make sure no sensitive information is included in screenshots/steps.
- Security: Fortify merges also require ownership for testers; Fortify parsing limits text per element and in total, and upload slots are taken before the file is received; CWE extraction cannot be slowed by crafted text.

## 1.1.1 (2026-10-29)
- SCR (Secure Code Review) is a new Testing Type (Platform). SCR projects use the same project fields as Cert-In Application projects, and the Compliance Category is not changed. For PCI and VAPT, SCR is an Activity Type of its own when uploading a template; Cert-In still offers only Network and Application, and an SCR project there uses an Application template.
- SCR projects get a Fortify button next to Nessus's place on the Findings page. It reads a Fortify `.fpr`, or an FVDL `.xml` / `.fvdl`, shows every finding for review, and imports only the ones selected, into that project only (nothing goes to the Vulnerability DB or approvals). Fields follow the `FPR-to-XLSXV2.0` script: name, severity, description, impact (Abstract), remediation, numbered references, CVE / CWE and code locations (path:line), plus the first data-flow trace as the finding's evidence. Instances suppressed in an `.fpr` are left out (not possible for `.xml` / `.fvdl`). Fortify supplies no CVSS, so none is set. **Delete All Fortify Findings** removes a project's Fortify findings in one step.
- SCR projects also get a Site Map button: upload a `.csv` or `.xlsx` with the header row `Directory Name`, `File Name`. A new upload replaces the previous one.
- Settings > Attachments lists the SCR Fortify import formats (`.fpr`, `.xml`, `.fvdl`): 500 MB by default, up to 1 GB. New permissions: Import Fortify results, Delete all Fortify findings.
- SCR reports leave the CVSS score and CVSS vector placeholders empty.
- Reports: a finding with no Steps or PoC prints a bold "POC:" followed by "Observe the Screenshot." where "Step 1" was, and any scan output (Nessus plugin output, Fortify trace) is shown in the snapshot cell as plain text. An empty `{Fix POC Snapshot}` stays blank instead of "N/A".
- Reports: a project whose status is In Progress now prints Non-Compliant in generated file names and the Issue Log file name too, as it already did in the report body.
- Template upload: Activity Type is a single-select drop-down instead of a multi-select.
- Hover tips throughout PMIS now appear after one second.
- Fix: the live upload / processing bar no longer moves sideways. It is one fixed track: uploading grows the fill from the real byte count, processing fills it with moving stripes inside it; progress never steps backwards on late updates, and the text below keeps its height between phases.
- Security: Fortify merges respect the draft-only rule for testers; Fortify parsing is bounded (findings, text kept, two files at a time); Fortify and Site Map uploads count as heavy routes for rate limiting.
- Database: two additive migrations (`SCR` Activity Type, Site Map column).
- Nessus CSV imports are more forgiving. A stray control character in plugin output (escape sequences from banners and prompts are common in big scans) no longer makes the whole file unreadable: it is replaced by a space. Files saved with semicolons or tabs between columns, or as UTF-16 text, are read too. A file with binary data at its start is still refused, now with a clearer message.
- Failed uploads say what happened: a dropped connection with how much had been sent, the server stopping after the whole file had arrived, a gateway timeout (502/503/504), or a size limit on the way (413), instead of one generic message. The Nessus dialog has a Try again button.
- Big uploads show live status. The Nessus import and Import Project Findings dialogs now show a progress bar with percent, size sent, speed and time left while the file uploads, then "the server is processing the file" with a moving bar and a running clock, so it is clear the application is working and has not stopped. The same status shows while the selected findings are created.
- Fix: if the permissions of the signed-in role cannot be loaded (a temporary error, or a backend older than the front end), the menu and pages now retry and then fall back to the shipped defaults for the role, instead of hiding every feature and sending people to the Unauthorized page. The server still enforces the real rules. Settings > RBAC says so when the backend does not send its feature list.
- Settings > RBAC (new tab): the Admin switches each feature on or off per role (AVP, Team Lead, Tester). It lists 60 features in 10 groups, including Manage quiz questions, Upload report templates, Reset passwords (temporary password), Create users, Delete projects and the Vulnerability DB approvals. Admins always have every feature (locked on); Settings itself is not listed and stays Admin only. The defaults are the rules PMIS already had, so nothing changes until an Admin changes it. The server enforces the switches on every request, and menus, pages and buttons follow them.
- Fix: the off position of the sliding switches (Sync Vuln DB, Notifications, RBAC) was drawn in the theme's accent colour in some themes; it is now grey so on and off are easy to tell apart.
- Reports: when a role may not download reports, history and status no longer include download links.
- Documentation: Backup and restore now covers all three data stores (PostgreSQL, RustFS files, Redis) plus `.env`, with tested commands for each. The MinIO to RustFS migration section was removed from the deployment page and README.
- About: a glass-style Documentation button opens https://sneakywarwolf.github.io/PMIS/ in a new tab.
- Version: the version on the About page now follows the release automatically. The release workflow also writes the tag into each app's `package.json` before building, and when you build from source with `docker compose build`, `PMIS_VERSION` in `.env` (for example `1.0.10`) is passed to the backend as `APP_VERSION`. Images built before this change still report `1.0.0`; install the next release once and it will show the right number from then on.
- Settings: every setting now has an effect; none is display-only.
  - Application Name, Logo and Favicon (upload a PNG, JPEG, GIF, WebP or ICO up to 150 KB) set the browser tab title and icon, the sidebar and the login page. The `APP_NAME` environment variable is no longer used for the About page.
  - Table Density changes the row spacing of every table. Default Pagination Size pages the Projects, Vulnerability DB and Users lists (viewers can pick another size for their view).
  - Date Format, Time Format and Number Format Locale apply to every date, time and number shown.
  - Severity Labels are shown everywhere in the app and printed in Word, Excel and Issue Log reports; Severity Colors are used for badges, charts and the heatmap. The stored severity value does not change.
  - Storage and Database quotas are enforced: uploads that would pass the storage quota are refused, and while the database is at its quota, requests that create or change data are refused with HTTP 507 (viewing, deleting, sign-in and Settings still work so space can be freed).
- Tests: a settings audit fails the build if a setting is added that nothing reads.
- Import Project Findings: an "i" beside the button lists the accepted file types, size and row limits, and the exact header row with which columns are required.
- Settings > Attachments now lists every accepted upload format (20, in 8 groups) with its own size limit, which the Admin can change (each format has a highest value; the findings import cannot go above 100 MB). Limits are enforced on every upload and apply at once. The defaults are the limits that applied before.
- Settings > Notifications: the Admin can switch each of the 13 notification types on or off for AVP, Team Lead and Tester. Admins always receive every notification and that cannot be changed. This replaces the old, unused "default enabled types" list.
- Settings change history shows the person's name, username and role.
- Add Finding: Import Project Findings moved into the dialog, beside Add Manually (both styled like Cancel and Continue). Imported findings are PT findings, which in a Network project means they are listed under PT Findings. Sync Vuln DB is now a sliding switch.
- Activity log (dashboard): each entry shows the person's name, their role in brackets, what they did, and the date and time to the second. It is now visible to Admins only; the API refuses everyone else.
- Nessus CSV import now reads the Plugin Output column (per host and port, like a .nessus file), so `{VA Output}` and the finding's evidence are filled for CSV imports. A CWE listed only in the XREF column is picked up as the CWE ID.
- Reports: a project whose saved status is In Progress now prints `{Project Status}` / `{Compliance Status}` as Non-Compliant on the red background, in Word and Excel, like a Non-Compliant project. File names and report eligibility are unchanged.
- Notifications: a new-vulnerability request now opens the Pending Approval tab, focused on that request. Older unread requests open it too.
- Security: a Vulnerability DB record that is pending, rejected or deactivated, and its audit history, can no longer be read by id by Testers other than the requester.
- Updates: the About page shows the version of the running image. The release workflow now sets `APP_VERSION` in the backend image; before, every build showed the `package.json` version (1.0.0). Release metadata from GitHub is validated.
- Signing out or switching accounts clears the settings and live-user count the previous account had loaded.
- Add Finding > Add Manually: create a finding for a vulnerability that is not in the Vulnerability DB. With Sync Vuln DB on (default) a separate approval request is also sent; the project finding is unaffected by the decision. With it off the finding stays in the project only.
- Import Project Findings: add findings from a .csv or .xlsx file (up to 100 MB, 5,000 rows) with preview and all-or-nothing validation. They stay in the project and are never synced to the Vulnerability DB.
- A step can now hold several PoC screenshots, kept in order and printed in order in the report. Every PoC image in the Word report has a black border.
- Issue Log CSV: the header row is written without surrounding quotation marks.
- Nessus imports accept `.nessus` and `.csv` files up to 500 MB. The file is read while it uploads and is never stored; only the findings you import are saved. Behind your own reverse proxy, raise its body limit to at least 512 MB (the docs example is updated).

## 1.0.10 (2026-10-25)
- The RustFS web console is disabled in the production compose file (`RUSTFS_CONSOLE_ENABLE=false`); PMIS uses only the S3 API. The docs explain how to check this.
- Documentation: the Report Engine spec (`docs/REPORT-ENGINE-SPEC.md`) now lists what changed since the original draft (automatic document versioning, Excel for Network projects, queued generation, signed downloads, automatic template selection, generation gate, Client SPOC, Issue Log).
- Reset-database messages now say "object storage" instead of MinIO.

## 1.0.9 (2026-10-25)
- Object storage is now RustFS (S3-compatible) instead of MinIO. The MINIO_IMAGE setting is gone.
- Docker images are now built natively for linux/amd64 and linux/arm64, instead of emulating arm64.
- Security: the Docker images were rebuilt to fix Docker Scout findings (backend dev dependencies pruned, Alpine packages and npm upgraded, dependency audit fixes).

## 1.0.8 (2026-10-24)
- Security: patched dependencies; images on Node 22.
- Report templates: activating a template replaces the previous one atomically under a lock, and replaced templates that existing reports refer to are kept.
- Documentation: the documentation site and README were rebuilt and checked against the report code. Corrected: Word placeholders do not need yellow highlighting, and the template activation behaviour.
- Documentation site: dark mode, search, contents sidebar, copy buttons, parameter table for every mappable report placeholder, glossary, error finder, architecture and report-flow diagrams, and a link checker and search index in CI.
- Installation page: two self-contained routes (build from GitHub, or pull from Docker Hub) with troubleshooting. Header has GitHub, LinkedIn and theme buttons.

## 1.0.7 (2026-10-24)
- CI: the security workflow runs Trivy from a digest-pinned container image.

## 1.0.6 (2026-10-24)
- Documentation: GitHub Pages site published from `site/` (overview, user guide, reports, security, deployment, API pages); README trimmed to point to it. The Pages workflow is named `github-webpage` and deploys on pushes to master.
- Setup scripts and `.env.example` updated.

## 1.0.5 (2026-10-24, includes 1.0.2 to 1.0.5)
- Reports: Network projects can use Excel templates (templates are marked Word or Excel); VA and PT findings are in separate tables with severity charts per group; `{VA Output}` is filled; `{#VA}` / `{#PT}` blocks follow the Network Activity Type; `{Project Status}` / `{Compliance Status}` print Compliant / Non-Compliant with a green / red background; `{Client SPOC ...}` placeholders; no double underscore in a file name when a value is empty; Nessus stock disclaimers are stripped from VA descriptions.
- Network Excel reports repeat rows per scope entry, port and finding; `{VA Output}` maps to Nessus plugin output.
- Network Word reports start Scope and Detail Findings on a new page.
- Network VA findings hide the PoC steps section.
- Report templates are selected automatically from category and Testing Type.
- Templates: several Activity Types in one template, category filter buttons, Word or Excel type.
- Network projects: Network Scope import (.txt, .csv, .xlsx) with an info tooltip for the supported formats, Nmap Ports, Network Activity Type (VA / PT / VAPT), bulk delete of Nessus VA findings, a caution under Testing Limitation, and VA / PT filters.
- Nessus import: plugin output becomes the PoC with an "Observe the output." step; the scan's CVSS vector is kept (or a candidate is calculated); CVSS vectors are shown without the version prefix.
- Reports can be generated when the project has findings or is Compliant; downloads are served through the API with signed, expiring links; one generation at a time per project.
- Vulnerability bulk upload: Replace or Merge mode, and repeated names in the file can be resolved by choosing which version to keep.
- Projects: completed projects can be edited with change history; long values wrap; optional Client SPOC fields for Cert-IN projects.
- Dashboard: live user count beside System Online, with a scoped list of active and idle users (default inactivity threshold 2 minutes).
- Quiz: every question still inside its 24-hour answer window is shown; late answers are unscored; revealed questions get Recently Revealed cards and notifications.
- Updates: an Admin's "Check for updates" starts the update when a newer version exists. The application is named PMIS - Project Management for Information Security.
- Security: stricter file and storage-key checks for evidence and templates, DOCX package validation, CSV / XLSX parser limits, CSRF origin check, security headers and CSP, report, retention and activity endpoints scoped to the team, sessions revoked on admin password reset, Swagger off and HSTS in production, rate limits on heavy endpoints, `POST /auth/refresh` without a cookie returns 401, and a security CI workflow (tests, dependency audit, gitleaks, semgrep, trivy, SBOM).

## 1.0.1 (2026-10-09 to 2026-10-14)
- About page with version, release notes and admin-scheduled updates; update source defaults to `sneakywarwolf/PMIS`; forced version checks are rate limited.
- Nessus import for VA findings on Network projects: summary counts, findings with a CVSS score preselected, informational plugins listed separately, findings kept in the project only.
- Project reassignment: an Admin can pick any tester, a Team Lead only within the team, and the new tester is notified.
- Production hardening: production builds in `start.bat`, scripts wait for healthy containers before migrating, configurable API proxy.

## 1.0.0 (2026-10-08)
- First public release.
