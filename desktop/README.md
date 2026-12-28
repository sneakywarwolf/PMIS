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
| `shell/` | Electron window and installer configuration |
| `runtime/postgres.mjs` | Starts and stops the bundled PostgreSQL |

After reviewing an upstream change to a replaced file, run `npm run assemble -- --update-lock`.

## Data

Each Windows user's database, files and logs are in `%LOCALAPPDATA%\PMIS`. Uninstalling keeps them. The database password is
encrypted with the Windows credential store; the database and files themselves are not encrypted, so use BitLocker.

## Not done yet

Installing updates from the About page (it only reports them), publishing releases, backup and restore, a back-up before
upgrade migrations, the Linux package, and an application icon. The unused modules are hidden but still present in the API.

PostgreSQL comes from the third-party `@embedded-postgres` npm packages (labelled beta). Decide before a release whether to
keep them or ship the official binaries with a verified checksum.
