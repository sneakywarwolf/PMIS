# PMIS desktop edition

A single-user build of PMIS for Windows, then Linux. It builds from a copy of `../apps` and never edits it.

`shell/` is the Windows app: it starts the bundled services, signs in as the local Administrator and shows PMIS. The
installer is per-user and **unsigned**, so Windows SmartScreen warns on first run ("More info", then "Run anyway").

```bash
npm ci
npm run assemble   # copy the repository to .build/, apply the overlay, compile, swap the shim packages (--test runs PMIS's tests)
npm test           # unit checks for the shims and storage file names
npm run smoke      # PostgreSQL, migrations, seed, API, the report scenario
npm run stage      # build the web interface and lay out .build/stage
cd shell && npm ci && npx electron-builder --win   # the installer (on Windows), in .build/dist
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
| `overlay/` | Files added to, or replacing files in, the copy. Today: local-disk storage |
| `overlay.lock.json` | Hash of each upstream file the overlay replaces. The build stops if one changes |
| `shims/` | Stand-ins for `ioredis`, `bullmq` and `@nestjs/bullmq`, swapped in after compiling |
| `runtime/loopback.cjs` | Makes the API listen on 127.0.0.1 only |
| `runtime/stack.mjs` | Starts database, API and web interface for the app |
| `shell/` | Electron window, updater and installer configuration |
| `runtime/postgres.mjs` | Starts and stops the bundled PostgreSQL |

After reviewing an upstream change to a replaced file, run `npm run assemble -- --update-lock`.

## Contacts on reports

Reports print three contacts. **Tester** is you (your Profile). Add the **Team Lead** and **AVP** under Users: the newest
active Team Lead is used automatically, and the AVP is that Team Lead's Manager. These entries are contact details only;
they cannot sign in. Your own email address is edited under Users (it starts as `admin@vapt.local`). The rules are in
`runtime/contacts.cjs`.

## Releases and updates

Pushing a tag `vX.Y.Z` builds the installer and attaches it to the GitHub release (`desktop-release.yml`). An installed app
offers an update at start-up and from **About > Check for updates**, and installs it only if it is signed with your key.

Set up once, on your own machine:

```bash
cd desktop
node scripts/update-keygen.mjs ~/pmis-update.key
git add shell/update-key.pub
```

Commit the public key before the first release: apps built without it never update themselves.

Then, for each release, either:

- **Sign yourself (recommended).** Download the installer from the release, run
  `node scripts/update-manifest.mjs PMIS-Setup-X.Y.Z.exe ~/pmis-update.key`, and upload `PMIS-update.json` and
  `PMIS-update.json.sig` to the release. A compromised GitHub account cannot then push code to installed apps.
- **Let CI sign.** Store the private key as the repository secret `DESKTOP_UPDATE_KEY`. Nothing to do per release, but anyone
  who can change workflows in the repository can sign.

## Backup and restore

**File > Back up…** writes the database and all stored files to one `.pmisbackup`, encrypted with a passphrase of at least 12
characters (AES-256-GCM, scrypt). **File > Restore…** replaces the current data with a backup, on this or another computer; a
backup from a newer version is refused. The data it replaces is kept in `%LOCALAPPDATA%\PMIS\backups\before-restore-…`
until you delete it. A lost passphrase cannot be recovered.

## Data

Each Windows user's database, files and logs are in `%LOCALAPPDATA%\PMIS`. Uninstalling keeps them. The database password is
encrypted with the Windows credential store; the database and files themselves are not encrypted, so use BitLocker.

## Not done yet

The Linux package, an application icon, and a native ARM64 build (Windows on ARM runs the
x64 app under emulation). Before an upgrade the database is copied to `%LOCALAPPDATA%\PMIS\backups`; to restore such a copy, replace `pgdata` with it by hand. The unused modules are hidden but still present in the API.

PostgreSQL comes from the third-party `@embedded-postgres` npm packages (labelled beta). Decide before a release whether to
keep them or ship the official binaries with a verified checksum.
