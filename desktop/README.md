# PMIS desktop edition

A single-user build of PMIS for Windows and Linux. It builds from a copy of `../apps` and never edits it.

`shell/` is the Windows app: it starts the bundled services, signs in as the local Administrator and shows PMIS. The
installer is per-user and **unsigned**, so Windows SmartScreen warns on first run ("More info", then "Run anyway").

```bash
npm ci
npm run assemble   # copy the repository to .build/, apply the overlay, compile, swap the shim packages (--test runs PMIS's tests)
npm test           # unit checks for the shims and storage file names
npm run smoke      # PostgreSQL, migrations, seed, API, the report scenario
npm run stage      # build the web interface and lay out .build/stage
cd shell && npm ci && npx electron-builder --win   # or --linux, on that system; packages land in .build/dist
```

Needs Node 22 and internet access to the npm registry, `cdn.sheetjs.com` and the Prisma engine host. On Linux,
PostgreSQL refuses to run as root.

## Report parity

Reports and template mapping must match the Docker product. `test/scenario.mjs` runs one fixed set of actions over the API
(template upload, field mapping, projects, findings with evidence, Word report, Excel report, Issue Log).
`.github/workflows/desktop-poc.yml` runs it against the desktop build, the installed Windows app and `docker compose`, and `test/compare.mjs`
fails on any difference.

Parity is shown only for what the scenario covers, with generated test templates. It does not cover real client templates,
changed Settings, scan imports (Nessus, Nmap, Fortify), SCR, or compliance types other than VAPT.

Keep the desktop API in `TZ=UTC`, as the containers are: report dates follow the process time zone.

## How it stays out of the server product

| Path | Purpose |
|---|---|
| `overlay/` | Files added to, or replacing files in, the copy: local-disk storage, Report Contacts and the desktop-only components |
| `patches.mjs` | Small edits to the copy; the build stops if PMIS changes that code |
| `overlay.lock.json` | Hash of each upstream file the overlay replaces. The build stops if one changes |
| `shims/` | Stand-ins for `ioredis`, `bullmq` and `@nestjs/bullmq`, swapped in after compiling |
| `runtime/loopback.cjs` | Makes the API listen on 127.0.0.1 only |
| `runtime/stack.mjs` | Starts database, API and web interface for the app |
| `shell/` | Electron window, updater and installer configuration |
| `runtime/postgres.mjs` | Starts and stops the bundled PostgreSQL |

The main window's only bridge to the shell is `shell/preload.cjs`; no file path or screen image crosses it.

After reviewing an upstream change to a replaced file, run `npm run assemble -- --update-lock`.

## Contacts on reports

**Report Contacts** holds the Tester (you), the Team Lead and the Manager. In PMIS the Manager and AVP are the same person,
so one entry fills both placeholders. These entries are contact details only; they cannot sign in.

## What differs from the server product

`patches.mjs` removes the Notifications, RBAC, System and Easter Egg settings tabs and the retention job (nothing is deleted
by age) and the retention periods, the Cyberdigest Verification & source health tab, Logout and the inactivity sign-out. It polls
Cyberdigest at start-up and adjusts the About page. Storage and database quotas stay at the 10 GB defaults.

## Releases and updates

Pushing a tag `vX.Y.Z` builds the installer and attaches it to the GitHub release (`desktop-release.yml`). An installed app
offers an update at start-up and from **About > Check for updates**, and installs it only if it is signed with your key.

Set up once, on your own machine:

```bash
cd desktop
node scripts/update-keygen.mjs ~/pmis-update.key
git add shell/update-key.pub
```

The public key in `shell/update-key.pub` is committed. Run the above only to replace it: installed apps accept only updates signed
with the key they were built with, so after a change they need a manual reinstall. Keep the private key backed up and out of Git.
CI signs its upgrade test with a throwaway key and restores the committed one before building the installer offered for download.

Then, for each release, either:

- **Sign yourself (recommended).** Download the installer from the release, run
  `node scripts/update-manifest.mjs <file> ~/pmis-update.key` once for the Windows installer and each `.deb` and AppImage, and
  upload the `.json` and `.json.sig` it writes. A compromised GitHub account cannot then push code to installed apps.
- **Let CI sign.** Store the private key as the repository secret `DESKTOP_UPDATE_KEY`. Nothing to do per release, but anyone
  who can change workflows in the repository can sign.

## Backup and restore

**File > Back up…** writes the database and all stored files to one `.pmisbackup`, encrypted with a passphrase of at least 12
characters (AES-256-GCM, scrypt). **File > Restore…** replaces the current data with a backup, on this or another computer; a
backup from a newer version is refused. The data it replaces is kept in `%LOCALAPPDATA%\PMIS\backups\before-restore-…`
until you delete it. A lost passphrase cannot be recovered.

## Linux

`.deb` (Ubuntu 24.04 and Debian 12, x64 and ARM64) and an AppImage. Prefer the `.deb`: it installs the sandbox profile that
Ubuntu 23.10 and later require. The system needs an unlocked secret store (GNOME Keyring or KWallet). Data is in
`~/.local/share/PMIS`.

Linux has the same features as Windows, including in-app updates (`shell/install.cjs`):

- **`.deb`:** `pkexec` runs `resources/update-helper.cjs` as root. The downloaded package sits in a folder the user can write
  to, so the helper copies it where only root can, checks signature, size and hash again with the key installed in
  `/opt/PMIS`, and installs that copy. Keep the check in the helper: without it, anything running as the user could swap the
  file and get root.
- **AppImage:** the new file is written beside the old one and renamed over it.

`test/ui.mjs` drives the installed app through every desktop feature; CI runs it on Windows x64 and ARM64, the `.deb` and
AppImage on Ubuntu x64 and ARM64, and the `.deb` on Debian 12.

Older releases with OpenSSL 1.1 (for example Ubuntu 20.04) are not supported.

## macOS

Not released. The CI and release jobs are kept but switched off (`if: false`).

## Everyday features

| Where | What |
|---|---|
| Preferences > Automatic backup | Off, daily or weekly. Runs when PMIS is closed; the newest 7 are kept. The passphrase is stored encrypted for your account |
| Preferences > Save downloads to, Open reports after saving | Download folder, and opening Word or Excel files once saved |
| Help > Database health and storage | Reads every table, looks for every stored file, shows sizes and free space |
| Help > Export diagnostic log | Logs with e-mail addresses, passwords, tokens and user names removed. Client names may remain |
| File > Install update from file | For computers without internet: `PMIS-update.json`, its `.sig` and the installer in one folder |
| Closing the window | Warns about unsaved typing, and when a report or import is still running |
| Leaving a page | Asks first if something typed was not saved |
| After saving a file | Show in folder |
| Right-click | Cut, copy, paste, undo, copy or save an image, open a link; spelling suggestions (English US and UK, from dictionaries in the package; nothing is downloaded). macOS uses its own spelling |
| Updates, backup, restore | Progress bar on the taskbar button (where the desktop shows one) and on the waiting page |
| Double-click a `.pmisproject` or `.pmisbackup` file | Opens it in PMIS, which asks for its passphrase; a restore also asks before replacing data. For an AppImage the file types work only if the desktop registers it. Do not start a second copy of an AppImage that runs with `--appimage-extract-and-run` (no FUSE): when it ends it deletes the files the first one is using |
| Windows taskbar, Start menu | Pinned and recent projects in the right-click list. The entries show client names; Preferences > Show recent projects in the taskbar turns it off |
| Projects page, new installation | Lists Report Contacts, templates and automatic backup until each is done |
| Settings > Workflow | Picks a severity colour from anywhere on the screen. A picture of each display is shown; the page receives only the clicked colour |
| Keyboard, mouse | Ctrl+K search, Ctrl+F find, Ctrl+S save, Ctrl+Shift+N new project, Ctrl+R reports, Alt+Left back; drag files onto upload pages |

The installer needs 3 GB free, and PMIS refuses uploads and report generation below 500 MB. To repair a damaged installation,
run the installer again; data is not touched.

## Data

Each Windows user's database, files and logs are in `%LOCALAPPDATA%\PMIS`. Uninstalling keeps them, unless you answer Yes when the Windows uninstaller asks whether to delete all data (the default is No; a silent uninstall needs `--delete-app-data`). Updates and repair installs never delete it. Removing a Linux package keeps the data: delete `~/.local/share/PMIS` to remove it. The database password is
encrypted with the Windows credential store; the database and files themselves are not encrypted, so use BitLocker.

## Installer contents

`scripts/stage.mjs` leaves out source maps and type declarations (not TypeScript's own library files, which the seed needs), and
`electron-builder` ships only the `en-US` language pack.

## Not done yet

A native Windows ARM64 build (Windows on ARM runs the
x64 app under emulation). Before an upgrade the database is copied to `%LOCALAPPDATA%\PMIS\backups`; to restore such a copy, replace `pgdata` with it by hand. The unused modules are hidden but still present in the API.

PostgreSQL comes from the third-party `@embedded-postgres` npm packages (labelled beta). Decide before a release whether to
keep them or ship the official binaries with a verified checksum.
