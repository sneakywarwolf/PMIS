# PMIS-Project Management for Information Security

A self-hosted, role-based web application for Vulnerability Assessment & Penetration Testing (VAPT) teams: engagements, findings and evidence (from a shared vulnerability library, entered by hand, or imported from CSV/Excel), scan imports, Word/Excel report generation, and project export/import between installations.

**Documentation: https://sneakywarwolf.github.io/PMIS/**

> PMIS is for **Authorized Security Vendors and Service Providers only**. It stores sensitive client and vulnerability data; you are responsible for lawful use and for protecting that data. The software is provided as is, without warranty.

## Which one do you need?

| | **[Desktop app](#desktop-app-no-docker)** | **[Server (Docker)](#server-quick-start-docker)** |
| --- | --- | --- |
| For | One person on one computer | A team |
| Setup | Run an installer | Docker, secrets, HTTPS |
| Sign-in and roles | No login | Accounts, roles, approvals, dashboards |
| Data | Stays on your computer | Shared on your server |

**Working alone? You don't need Docker.** **[⬇ Download the desktop app](https://github.com/sneakywarwolf/PMIS/releases/latest)** (Windows or Linux).

## Desktop app (no Docker)

1. Open the [latest release](https://github.com/sneakywarwolf/PMIS/releases/latest).
2. Download the file for your computer and run it:

| Computer | File |
| --- | --- |
| Windows (x64, also runs on ARM) | `PMIS-Setup-<version>.exe` |
| Ubuntu or Debian | `PMIS-<version>-linux-amd64.deb` or `-arm64.deb` |
| Other Linux | `PMIS-<version>-linux-x86_64.AppImage` or `-arm64.AppImage` |

The installers are not code-signed, so Windows SmartScreen warns: choose **More info**, then **Run anyway**. Keep about 3 GB free.

It is built from the same code as the server and produces the same reports for the cases CI compares. It includes encrypted backup and restore, signed updates (now, when you close PMIS, or at a time you choose), and project export/import to and from a server. Uninstalling keeps your data unless you choose to delete it (Windows). Windows x64 is the primary target; the Linux packages are built and tested in CI but have not been run on real machines. macOS is not released.

More: [desktop guide](https://sneakywarwolf.github.io/PMIS/desktop.html) · [building and releasing](desktop/README.md) · [release notes](release-notes/v1.1.16.md) · [changelog](CHANGELOG.md).

## Server quick start (Docker)

Requires Docker with Compose v2, Git and OpenSSL. Full guide, Windows commands and troubleshooting: [Installation](https://sneakywarwolf.github.io/PMIS/installation.html).

```bash
git clone https://github.com/sneakywarwolf/PMIS.git
cd PMIS
cp .env.example .env

# 1. Fill the five required secrets with random values
for k in POSTGRES_PASSWORD MINIO_ROOT_PASSWORD REDIS_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET; do
  sed -i.bak "s|^$k=CHANGE_ME|$k=$(openssl rand -hex 32)|" .env
done; rm -f .env.bak

# 2. Build and start
docker compose up -d --build

# 3. When `docker compose ps` shows the backend healthy, get the first admin password
docker compose logs backend | grep "First login"
```

Open http://localhost:3000, sign in as `admin` with that password, and set a new one when prompted. There is no fixed default password. Before other people use PMIS, put it behind HTTPS and complete the [production checklist](https://sneakywarwolf.github.io/PMIS/deployment.html#checklist).

**Prebuilt images:** instead of building, you can pull `sneakywarwolf/pmis-backend` and `sneakywarwolf/pmis-frontend` from Docker Hub with no source checkout: download `docker-compose.yml` and `.env.example`, set the secrets, then run `docker pull sneakywarwolf/pmis-frontend:latest`, `docker pull sneakywarwolf/pmis-backend:latest`, `docker compose pull` and `docker compose up -d --no-build`. Full commands: [Install from Docker Hub](https://sneakywarwolf.github.io/PMIS/installation.html#dockerhub). The `latest` images follow the newest release. Use v1.1.14 or later: earlier images carry dependency advisories that it fixes.

## Upgrading a Docker installation

A standard Docker installation does not update itself from the About page. [Back up](https://sneakywarwolf.github.io/PMIS/deployment.html#backup), then on the host:

```bash
# Prebuilt images: set PMIS_VERSION in .env to the new release if you pin it, then
docker compose pull
docker compose up -d --no-build

# Built from source:
git pull
docker compose up -d --build
```

Database migrations run when the backend starts. See [Upgrading](https://sneakywarwolf.github.io/PMIS/deployment.html#upgrade).

## Repository layout

| Path | Contents |
|---|---|
| `apps/backend/` | NestJS API and Prisma schema |
| `apps/frontend/` | Next.js web interface |
| `desktop/` | Desktop edition: builds from a copy of `apps/` without changing it |
| `release-notes/` | Text of each release |
| `docker-compose.yml` | Production stack (only the web port is published) |
| `docker-compose.dev.yml` | Local development infrastructure, with fixed local-only credentials. Never use it in production |
| `docs/` | Design and review documents |
| `site/` | Source of the documentation website |

## Reports and templates

Reports are filled from your own Word templates (and Excel templates for Network projects). A project's template is chosen automatically from its compliance category (VAPT, PCI, CERT-In or ASV) and Testing Type. Many templates can be uploaded at once from a `.zip`; the types are read from the file and folder names and can be corrected before importing. The documentation lists every supported placeholder, how names are matched, and the tables and rows that repeat: [Reports](https://sneakywarwolf.github.io/PMIS/reports.html). Word placeholders are detected from their literal `{…}` text, so no highlighting is needed.

ASV projects work differently: upload the Qualys PCI scan CSV (and optionally the PCI Technical Report PDF of the same scan), preview the results, and generate the Executive or Technical report: [ASV projects](https://sneakywarwolf.github.io/PMIS/user-guide.html#asv).

Conditional blocks print content only when it applies, for example by Testing Type, Testing Approach, or `{#AI}…{/AI}` when a project is ticked as having AI features.

PMIS ships with a vulnerability library of 349 entries (Application/API and Network), with CVSS vectors and CWE IDs, which Admins can edit or replace.

## Finding your way around

Ctrl+K searches pages, projects and findings you may open; pinned and recent projects come first. The project list can be sorted, and *Reports > Browse Templates* can be searched and filtered. A project can be exported as a `.pmisproject` file (optionally encrypted) and imported into another PMIS: [User Guide](https://sneakywarwolf.github.io/PMIS/user-guide.html#projects).

## Cyberdigest

A verified daily cybersecurity digest for the team (left menu). It collects news from six security feeds, checks every CVE against CVE.org and the NVD, and syncs the CISA KEV catalog; each item shows its source and verification status, and unsupported claims are withheld or labelled. No AI model is used. The digest is built and published automatically every day (default `08:00` Asia/Kolkata) once its checks pass; Administrators control the module, schedule, sources and approved link hostnames from its Administration tab, and every other role is read-only. Optional environment settings: `NVD_API_KEY`, `CYBERDIGEST_REQUIRE_SECOND_APPROVER=1` (first-run seeds: `CYBERDIGEST_DIGEST_TIME`, `CYBERDIGEST_DIGEST_MODE`). Security findings: [CYBERDIGEST-SECURITY-AUDIT.md](CYBERDIGEST-SECURITY-AUDIT.md). Details: [User Guide](https://sneakywarwolf.github.io/PMIS/user-guide.html#cyberdigest).

## Links

- [Documentation site](https://sneakywarwolf.github.io/PMIS/) (source in `site/`; update it together with any user-visible change)

- [Security policy](SECURITY.md): report vulnerabilities privately, not in public issues
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE)
