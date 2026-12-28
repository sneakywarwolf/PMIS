# PMIS desktop edition (proof of concept)

A single-user build of PMIS for Windows, then Linux. It builds from a copy of `../apps` and never edits it.

**This is not an installer yet.** The proof of concept answers one question: can the unchanged backend run on a bundled
PostgreSQL, without Redis or S3, and produce a Word report?

```bash
npm ci
npm run assemble   # copy the repository to .build/, apply the overlay, compile, swap the shim packages (--test runs PMIS's tests)
npm test           # unit checks for the shims and storage file names
npm run smoke      # PostgreSQL, migrations, seed, API, template, project, finding with evidence, report
```

Needs Node 22 and internet access to the npm registry, `cdn.sheetjs.com` and the Prisma engine host. On Linux,
PostgreSQL refuses to run as root.

## Report parity

Reports and template mapping must match the Docker product. `test/scenario.mjs` runs one fixed set of actions over the API
(template upload, field mapping, projects, findings with evidence, Word report, Excel report, Issue Log).
`.github/workflows/desktop-poc.yml` runs it against both the desktop build and `docker compose`, and `test/compare.mjs`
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
| `runtime/postgres.mjs` | Starts and stops the bundled PostgreSQL |

After reviewing an upstream change to a replaced file, run `npm run assemble -- --update-lock`.

## Not done yet

Electron shell, installer and signing, the web interface, removal of the unused modules, sign-in without a login screen,
backup and upgrade. The API still has its normal login, and every module is still registered.

The PostgreSQL binaries come from the third-party `@embedded-postgres` npm packages (labelled beta). Decide before a
release whether to keep them or ship the official binaries with a verified checksum.
