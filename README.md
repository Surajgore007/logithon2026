# CargoSync: Shipment Control Room

**One shipment, one shared record.** CargoSync is a workspace where an Indian MSME exporter and the partners they appoint work on the same shipment, instead of scattering it across calls, email and WhatsApp.

Partners need **no account**. They open a secure, shipment-specific link and confirm a one-time email code.

> **What CargoSync is not:** it does not file Shipping Bills, connect to ICEGATE, issue or verify customs decisions, or replace the Customs Broker. Customs status is what the broker reports, and is labelled that way.

## Contents
[Who does what](#who-does-what) · [Quick start](#quick-start) · [Demo](#demo-environment) · [Features](#features) · [Problem statement coverage](#problem-statement-coverage) · [Architecture](#architecture) · [Security](#security-model) · [Integrations](#integrations) · [Broker registry](#customs-broker-registry) · [Deployment](#deploying-on-vercel) · [Production blockers](#production-blockers) · [Repository notes](#repository-notes)

## Who does what

| Role | Access | Does |
|---|---|---|
| Exporter | Registered account | Creates the shipment once, uploads documents, checks the broker, invites partners |
| Customs Broker | Link + email code | Reviews shared documents, requests information, reports Shipping Bill, assessment, examination, queries and LEO with evidence |
| Road transporter | Link + email code | Accepts the job, proposes pickup, gives vehicle details, reports progress, hands over |
| Forwarder / carrier | Link + email code | Accepts, records the booking, reports milestones, uploads transport documents |
| Importer | Read-only link | Tracks what the exporter chooses to show |

```mermaid
flowchart LR
  E[Exporter] --> S[(Shared shipment record)]
  CB[Customs Broker] <--> S
  T[Transporter] <--> S
  F[Forwarder / carrier] <--> S
  S --> I[Importer: read only]
```

Every action records who did it, when, and its source, such as *Entered by exporter*, *Broker reported* or *Document uploaded by broker*.

## Quick start

Requires **Node.js 22.5 or later** (tested on 24). The database is embedded PGlite, so nothing else needs installing.

```bash
npm install
cp server/.env.example server/.env    # optional in development; defaults work
npm run dev                           # API on :4000, web app on http://localhost:5173
```

The app starts **empty**. Register an exporter account at `/register`.

Without `SMTP_URL`, development sends no email. Invitation links and one-time codes appear in the **development outbox** at `http://localhost:5173/dev-outbox`. In production that page returns 404, and invitations are refused until SMTP is configured.

### Import the Customs Broker registry

```bash
npm run registry:import -w server
```

To import a page saved by hand:

```bash
npm run registry:import -w server -- --file page.html --url https://mumbaicustomszone1.gov.in/notice/cbpublicnotice --title "CB Public Notices" --retrieved 2026-12-12
```

### Checks

```bash
npm run typecheck -w shared && npm run typecheck -w server && npm run typecheck -w web
npm test          # shared logic + server API tests (incl. 13 control-room security/flow checks)
npm run build     # production web build
```

## Demo environment

A separate tenant, **Ramganga Metal Crafts** (a fictional brassware MSME in Moradabad), holds 14 shipments spread over the last 12 months: 9 completed, 1 in transit, 1 arrived by air, 1 in processing with a rolled-over booking, 1 newly created and 1 draft.

```bash
cd server
npm run demo:seed            # once; running it again does nothing
npm run demo:links           # fresh partner and importer links for open assignments
npm run demo:reset -- --yes  # delete the demo tenant only (refused in production)
```

- Set `DEMO_ENABLED=true`. Demo logins are refused when it is false (the production default).
- Sign in: `imran.siddiqui@ramganga-demo.invalid` / `Ramganga@Demo2026` (override with `DEMO_PASSWORD`).
- With embedded PGlite, stop the API before running these commands.
- Seeding sends no email or codes. Seeded partner links create no sessions and show as "shared manually".
- All names, `.invalid` emails, `+91 00000…` phone numbers and `DEMO` references are fictional. No GSTIN or IEC is stored.
- Dates are relative to the seeding day, so the in-transit shipment stays current.
- `AUTO_SEED=true` (never in production) runs the same seed at server start.

## Features

### Exporter and Customs Broker
The exporter registers, enters the shipment once, uploads documents, checks the broker against an imported registry snapshot and invites them. The broker sees only that shipment and the documents marked as shared.

### Road transporter (`/transport-invite`)
- Accept or reject (with a reason), or ask for clarification.
- Propose a pickup for the exporter to confirm or change.
- Give vehicle and driver details; changes need a reason and keep history.
- Record progress with both event time and entry time; corrections are added, not overwritten.
- Upload versioned documents, report issues, send messages and record handover.
- The exporter acknowledges, disputes or resolves the handover. A dispute blocks completion, and a POD upload alone is not an acknowledgement.
- Sees pickup, delivery, cargo, packages and weight, **never invoice values**.
- The Customs Broker gets a read-only transport summary only if the exporter shares it.
- **Not built:** GPS or telematics, E-Way Bill or LR generation, government checks of vehicles or drivers.

### Forwarder / carrier (`/forwarder-invite`)
- The exporter states whether the party is forwarder/NVOCC, carrier or both.
- Booking versions are append-only.
- Milestones run booking → gate-in → loaded → departed → arrived → delivered. Departure needs a booking, and arrival needs a departure.
- Uploads are limited by mode and role (HBL, MBL or sea waybill for sea; HAWB or MAWB for air).

### Importer tracking (`/track`)
A read-only link. The exporter chooses what is visible and can preview it. Commercial values, contacts, remarks and downloads are never exposed. Regenerating or disabling the link kills the old one.

### Insights (`/insights`)
Performance figures computed from recorded data only. Averages need at least 3 observations; otherwise the page says "not enough data".

## Problem statement coverage

| Expected solution | Pilot status |
|---|---|
| Collaborative shipment workspace | Built |
| Secure document sharing | Built |
| Status and milestone updates | Built for broker, transporter and forwarder |
| Communication and notifications | Partly: information requests, transporter messages and issues, email invitations and codes |
| API and system connectivity | Partly: signed webhook and DCSA adapter (untested against a live carrier) |
| Provider discovery, service requests, smart matching | Not in the pilot. Earlier modules exist but are not mounted |
| Warehouse partner role | Not built |

## Architecture

**Stack:** Express 5, Drizzle, PGlite (development) or PostgreSQL (production); React 19, Vite, Tailwind, TanStack Query. Exporters have one Messages inbox across shipments; document attachments open through short-lived, access-checked links. In development and on long-running deployments built with `VITE_REALTIME_ENABLED=true`, authenticated Socket.IO pushes conversation updates; 15-second polling remains as a fallback, including on serverless deployments.

| Part | Where |
|---|---|
| Shared vocabulary and Zod validation | `shared/src/controlroom.ts` |
| Exporter API `/api/cr/*`, broker access `/api/broker-access/*`, broker API `/api/broker/*`, signed files `/api/files/:token` | `server/src/modules/controlroom/routes.ts` |
| Business rules | `server/src/modules/controlroom/service.ts` |
| Invitations, codes, broker sessions | `server/src/modules/controlroom/broker-access.ts` |
| Forwarder access | `forwarder-access.ts` |
| Registry import and licence lookup | `server/src/modules/controlroom/registry.ts`, `server/src/scripts/registry-import.ts` |
| Migrations (additive) | `server/drizzle/` |
| Web portals | `web/src/pages/exporter`, `web/src/pages/broker`, `web/src/components/shipment.tsx` |

## Security model

**Exporters**
- Access token held in memory only, plus an HttpOnly, SameSite=Strict refresh cookie.
- Every query is scoped to the exporter's company; other companies' shipments return 404.

**Partner links**
- 32-byte random token; only its SHA-256 is stored.
- Bound to one shipment, assignment and email; expires in 7 days. Revoking or reissuing kills old links.
- The token sits in the URL fragment, so it stays out of server request lines. The page moves it to `sessionStorage` and clears the address bar.
- First use needs a 6-digit emailed code (hash stored, 10-minute life, 5 attempts). No shipment data is returned before it is verified.
- A restricted HttpOnly session follows. The broker's lasts 12 hours and is re-checked for revocation on every request. Transporters use the `sl_transport` cookie and forwarders `sl_forwarder`.
- Partners cannot use exporter endpoints.

**Files and records**
- Private storage; access is re-checked before a download link is issued.
- Links are HMAC-signed, valid 5 minutes and bound to the user or session.
- Served with `no-store`, `nosniff`, a CSP sandbox and an attachment filename.
- Type checked by magic bytes, size limited, checksums stored, old versions kept.
- A database trigger rejects UPDATE and DELETE on `shipment_events`.
- Rate limits on login, invitation, code and registry endpoints; CSRF header on state-changing calls; helmet headers. Signed-link tokens are redacted from logs.

## Integrations

See `/integrations` in the app.

- **Signed inbound webhook:** `POST /api/integrations-inbound/webhook` with `X-CargoSync-Timestamp` and `X-CargoSync-Signature` (hex HMAC-SHA256 of `timestamp.rawBody`). Needs `INTEGRATION_WEBHOOK_SECRET`. Events are de-duplicated by provider and event ID.
- **DCSA Track & Trace:** pulls `/events` by booking, B/L or container, every 30 minutes. Needs `DCSA_TNT_BASE_URL` and `DCSA_TNT_API_KEY`. Built from the public standard; **not tested against a live carrier.**
- **ICEGATE, DGFT, ULIP: not integrated.** No open third-party API was found (ULIP needs registration, use-case review and an NDA).

## Customs Broker registry

Mumbai Customs Zone-I publishes no machine-readable master list, so the registry is built from the **titles of dated public notices** ([CB Public Notices](https://mumbaicustomszone1.gov.in/notice/cbpublicnotice), [CB Suspended/Prohibited](https://mumbaicustomszone1.gov.in/notice/CBSuspendedProhibited)). Each import stores the page, its SHA-256, retrieval time and source URL.

**Development snapshot (12 Dec 2026):** 351 notice rows, 104 distinct licence numbers, latest notice 07 Dec 2026.

**Limits**
- 213 notice titles have no licence number. They are marked `needs_review` and show only as "matched by name only". No manual review has been done.
- Notice PDFs are not parsed. CBLMS is not used (it requires name, PAN and a CAPTCHA).
- A match reads *"Registry record matched – snapshot dated …"*, never "verified".
- A show-cause notice is not a suspension. No adverse notice does not prove a licence is active. "No match" does not mean invalid.
- The exporter must acknowledge a non-match or adverse result before assigning the broker, and this is recorded.
- Snapshots older than `REGISTRY_STALE_DAYS` (30) show "may be outdated". Re-import regularly.

## Deploying on Vercel

`vercel.json` serves the web app as static files and the API as one serverless function (`api/index.mjs`, built from `server/src/vercel.ts` by `npm run build:vercel`). Migrations run on the first request after a deploy.

| Variable | Notes |
|---|---|
| `DATABASE_URL` | Required. For Supabase, use the **pooled** string (port 6543). |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Required. Vercel has no persistent disk. |
| `JWT_SECRET` | Required, at least 32 random characters. |
| `PUBLIC_URL` | `https://logithon2026.vercel.app` (used in links and emails). |
| `CORS_ORIGINS` | Same as `PUBLIC_URL`. |
| `SMTP_URL`, `MAIL_FROM`, `MAIL_OVERRIDE_TO` | Resend settings. Partner codes need working email. |
| `CRON_SECRET` | Random value, sent by Vercel Cron to `/api/cron/tick`. |
| `GROQ_API_KEY` | Optional AI readiness assistant; rule-based fallback without it. |

**Limits:** queued jobs run only when cron fires (once a day on Hobby), there is no WebSocket realtime, and rate limits apply per function instance.

**Demo on the deployed site:** set `DEMO_ENABLED=true` in Vercel, then seed once from your machine using the **same** `DATABASE_URL` and `S3_*` values:

```bash
DEMO_ENABLED=true npm run demo:seed -w server
```

## Production blockers

Resolve these before a real MSME uses CargoSync.

- [ ] **Email:** set `SMTP_URL` and `MAIL_FROM`.
- [ ] **Database:** managed PostgreSQL with daily backups and point-in-time recovery. Roll back by restoring a backup.
- [ ] **Storage:** private S3 bucket with public access blocked, versioning and lifecycle backups.
- [ ] **HTTPS:** set `NODE_ENV=production`, `PUBLIC_URL` and `CORS_ORIGINS`, and serve over TLS.
- [ ] **Secrets:** set a strong `JWT_SECRET`.
- [ ] **Registry:** import on production, schedule it, and assign someone to review the `needs_review` notices.
- [ ] **Malware scanning:** set `CLAMAV_HOST`, or disclose that files are "not scanned".
- [ ] **Legal:** review the privacy notice and data retention and deletion. No DPDP compliance is claimed.
- [ ] **Operations:** monitor `/healthz` and `/readyz`, ship logs, and staff support.

## Repository notes

- Earlier marketplace modules (directory, quotes, Team Builder, partner API) remain in `server/src/modules` but are **not mounted** (see `server/src/app.ts`). `AUDIT.md` and `PLAN.md` describe that phase.
- `npm run seed -w server` loads demo marketplace data. It never runs automatically (`AUTO_SEED` is off by default and ignored in production). Do not run it against a database with real users.
- `server/data/` may hold databases from earlier runs (an old LogiConnect SQLite file and a PGlite folder). They are git-ignored; inspect before deleting.
- The `transporter_profiles` and `transporter_fleet` tables are unused.
