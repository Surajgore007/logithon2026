# Shipment Control Room

A shared workspace for one Indian MSME exporter and the Customs Broker they appoint, one shipment at a time.

- The **exporter** registers, enters the shipment once, uploads documents, checks the broker against an imported public registry snapshot and invites them.
- The **Customs Broker** opens a secure, shipment-specific link without creating an account. They confirm a one-time email code, then:
  - review the shared documents
  - request information
  - report customs progress (Shipping Bill, assessment, examination, queries, LEO) with evidence

Every action is recorded with who did it, when, and its source: *Entered by exporter*, *Broker reported* or *Document uploaded by broker*.

**What it is not:** it does not file Shipping Bills, connect to ICEGATE, issue or verify customs decisions, or replace the Customs Broker. Customs status is what the broker reports, labelled as such.

## Run locally

Requires Node.js 22.5 or later (tested on 24). The database is embedded PGlite, so nothing else needs installing.

```bash
npm install
cp server/.env.example server/.env    # optional for development; defaults work
npm run dev                           # API on :4000, web app on http://localhost:5173
```

The app starts **empty**: no demo shipments, companies or brokers. Register an exporter account at `/register`.

Without `SMTP_URL`, nothing is emailed in development. Invitation links and one-time codes are written to the **development outbox** at `http://localhost:5173/dev-outbox`, which shows them so the broker flow can be tested. In production that page returns 404 and invitations are refused until SMTP is configured.

### Import the Customs Broker registry

```bash
npm run registry:import -w server
```

This fetches the official public notice indexes of Mumbai Customs Zone-I and imports them into the database:
- [CB Public Notices](https://mumbaicustomszone1.gov.in/notice/cbpublicnotice)
- [CB Suspended/Prohibited](https://mumbaicustomszone1.gov.in/notice/CBSuspendedProhibited)

For each source it stores the original page, its SHA-256, the retrieval time and the source URL. To import a page saved by hand:

```bash
npm run registry:import -w server -- --file page.html --url https://mumbaicustomszone1.gov.in/notice/cbpublicnotice --title "CB Public Notices" --retrieved 2026-12-12
```

Re-run it regularly. Lookups show "may be outdated" once the snapshot is older than `REGISTRY_STALE_DAYS` (30).

### Checks

```bash
npm run typecheck -w shared && npm run typecheck -w server && npm run typecheck -w web
npm test                 # shared logic + server API tests (incl. 13 control-room security/flow checks)
npm run build            # production web build
```

## How it works

| Part | Where |
|---|---|
| Shared vocabulary and validation (Zod): fields, document types, milestones, registry texts | `shared/src/controlroom.ts` |
| Exporter API `/api/cr/*`, broker access `/api/broker-access/*`, broker API `/api/broker/*`, signed files `/api/files/:token` | `server/src/modules/controlroom/routes.ts` |
| Business rules: shipments, versioning, documents, milestones, requests, timeline | `server/src/modules/controlroom/service.ts` |
| Invitation, one-time code, broker session | `server/src/modules/controlroom/broker-access.ts` |
| Registry import, notice classification, licence lookup | `server/src/modules/controlroom/registry.ts`, `server/src/scripts/registry-import.ts` |
| Tables (additive migration) | `server/drizzle/0001_control_room.sql` |
| Exporter portal and broker workspace | `web/src/pages/exporter`, `web/src/pages/broker`, `web/src/components/shipment.tsx` |

Stack: Express 5 + Drizzle (PGlite in development, PostgreSQL via `DATABASE_URL` in production), React 19 + Vite + Tailwind + TanStack Query. The browser polls every 15 seconds, so each side sees the other's updates without reloading.

### Security model
- **Exporters.** Access token in memory only, plus an HttpOnly, SameSite=Strict refresh cookie. Every query is scoped to the exporter's company, and other companies' shipments return 404.
- **Invitations.** A 32-byte random token, of which only the SHA-256 is stored. It is bound to one shipment, one assignment and one email address, with a 7-day expiry. Revoking it, or issuing a new one, invalidates the old links. The token travels in the URL fragment, so it is never sent to the server in a request line. The page moves it to sessionStorage and removes it from the address bar.
- **Broker sign-in.** First use requires a 6-digit code emailed to the invited address. Only its hash is stored, it lasts 10 minutes and allows 5 attempts. After that the broker gets an HttpOnly session cookie (12 h) that is re-checked against revocation on every request. No shipment data is returned before the code is verified.
- **Brokers see only** the shipment on their invitation and the documents the exporter marked as shared. They cannot use exporter endpoints.
- **Files** are in private storage. The server issues a download link only after re-checking access. The link is HMAC-signed, valid for 5 minutes and bound to the same user or broker session. Files are served with `no-store`, `nosniff`, a CSP sandbox and an attachment filename. File type is checked by magic bytes against the extension, and size is limited. Checksums are stored. Replaced files are kept as earlier versions, never overwritten. Signed-link tokens are redacted from request logs.
- The `shipment_events` table has a database trigger that rejects UPDATE and DELETE.
- Rate limits apply to login, invitation and code endpoints and to registry lookups. Every state-changing call requires a CSRF header, and security headers are set via helmet.

## Road transporter workspace (magic link, no account)

- **No transporter accounts.** The exporter generates a link from the shipment's *Transportation / Road logistics* section and shares it, by copying it or by the email the platform sends. The transporter opens `/transport-invite#<token>`, confirms a 6-digit code emailed to the invited address, and gets a restricted session cookie (`sl_transport`, HttpOnly, SameSite=Strict) bound to that one assignment. This is the same flow as the Customs Broker's.
- **The link:** the token is stored only as a SHA-256 hash, and it sits in the URL fragment, so it never reaches server logs; it is removed from the address bar once read.
  - The link expires after 7 days.
  - *Regenerate* issues a new link, and older links and their sessions stop working.
  - *Revoke & withdraw* ends access.
  - Status shown to the exporter: link generated / emailed / shared manually / opened / accepted / rejected / expired / withdrawn.
  - Generating a link needs email delivery (SMTP, or the dev outbox in development), because the code must reach the transporter.
- **What the transporter can do:**
  - accept or reject the assignment (with a reason), or ask for clarification
  - propose a pickup, which the exporter confirms or asks to change; history is kept
  - give vehicle and driver details; a change needs a reason and is kept in the history
  - record progress updates, which store when the event happened as well as when it was entered, and are corrected only by adding a correction
  - upload transport documents with versioning
  - report issues, send messages and record the handover
- **Handover:** the exporter acknowledges, disputes or resolves it. A disputed handover blocks completion, and a POD upload is not an acknowledgement.
- **What the transporter sees:** only its own assignment. That means pickup, delivery and cargo description, packages and weight, but no invoice values. Of the exporter's documents, it sees only those the exporter explicitly shares with it.
- **Customs Broker:** sees a read-only transport summary only when the exporter shares it, and sees a transport document only if the exporter shares that document.
- **Not built:** GPS tracking, telematics, E-Way Bill or LR generation, and any government verification of vehicles or drivers. The `transporter_profiles` and `transporter_fleet` tables from an earlier iteration are unused.

## Freight forwarder / carrier, importer tracking, insights and integrations

**Forwarder / carrier** (`/forwarder-invite`, `/forwarder`): same link → emailed 6-digit code → restricted session model as the other partners (`forwarder-access.ts`, cookie `sl_forwarder`). The exporter states whether the party acts as forwarder/NVOCC, carrier, or both, and its responsibilities. The partner accepts/rejects, records the booking (append-only versions; a change needs a reason), reports milestones (booking → gate-in → loaded → departed → arrived → delivered; departure needs a booking, arrival needs a departure; idempotent), and uploads only the document types that fit the mode and role (HBL/MBL/sea waybill for sea, HAWB/MAWB for air). Exporter documents reach the forwarder only through "Share with forwarder". Everything is labelled *Forwarder / carrier reported* or *Evidence attached*.

**Importer tracking** (`/track#token`): a separate read-only link, not a partner session. Only the token hash is stored; regenerating or disabling it invalidates the old link. The exporter chooses what is visible (milestones, schedule, exceptions, cargo, document names, partner names) and can preview it. Commercial values, contacts, remarks and downloads are never exposed.

**Insights** (`/insights`): operations and partner performance computed from recorded rows only. Averages need at least 3 observations; below that the UI says "not enough data". Metric definitions are shown next to the numbers.

**Integrations** (`/integrations`):
- *Signed inbound webhook*: `POST /api/integrations-inbound/webhook` with `X-CargoSync-Timestamp` and `X-CargoSync-Signature` = hex HMAC-SHA256 of `timestamp.rawBody`. Needs `INTEGRATION_WEBHOOK_SECRET`. Events are deduplicated by provider + event id.
- *DCSA Track & Trace adapter*: pulls `/events` by booking, B/L or container reference. Needs `DCSA_TNT_BASE_URL` and `DCSA_TNT_API_KEY`; the scheduler syncs every 30 minutes. **Built from the public standard; not tested against a live carrier.**
- *Government systems*: ICEGATE, DGFT and ULIP are listed as **not integrated**. No open third-party API was found (ULIP needs registration, use-case review and an NDA). Customs progress stays Customs Broker-reported with evidence.

Migration `0005_forwarder_tracking_integrations.sql` is additive only.

## Customs Broker registry: what the data is

- **Source.** Mumbai Customs Zone-I publishes **no machine-readable master list** of brokers; its "List of CB" page holds only a few notices. The registry is therefore built from the **titles of dated public notices** (suspension, continuation, revocation of suspension, validity extension, show-cause, adjudication, and so on).
- **What was imported during development** (one scratch database, 12 Dec 2026):
  - 351 notice rows from the two indexes above
  - **104 distinct licence numbers**
  - latest notice dated 07 Dec 2026
- **Notices without a licence number.** 213 notice titles give no licence number. They are kept with status `needs_review` and shown only as "matched by name only".
- **Manual review.** None has been done.
- **Not parsed.** The notice PDFs themselves are not parsed; only the index titles are.
- **CBLMS** requires name and PAN plus a CAPTCHA, so it is not used.
- **How results are worded.**
  - A match is shown as *"Registry record matched – snapshot dated …"* with the required disclaimer, never as "verified".
  - A show-cause notice is not treated as a suspension.
  - The absence of an adverse notice is not presented as proof that a licence is active.
  - "No match" never means invalid.
  - The exporter must acknowledge any non-match or adverse result before assigning the broker, and that acknowledgement is recorded.

## Before a real MSME uses it (production blockers)

1. **SMTP**: set `SMTP_URL` and `MAIL_FROM`. Without email, brokers cannot receive codes; production refuses invitations.
2. **PostgreSQL**: set `DATABASE_URL` to a managed database with automated daily backups and point-in-time recovery. Migrations run on startup; roll back by restoring a backup, because migrations are additive.
3. **Private object storage**: set the `S3_*` variables for a bucket that blocks public access, with versioning and lifecycle backups. Local disk is for development only.
4. **HTTPS domain**: set `NODE_ENV=production`, `PUBLIC_URL` and `CORS_ORIGINS`, and serve behind TLS so that cookies are `Secure`.
5. **`JWT_SECRET`**: at least 32 random characters. The server refuses to start in production without it.
6. **Registry**: run `registry:import` on the production database and schedule it (for example weekly). Decide who reviews the 213 `needs_review` notices.
7. **Malware scanning**: set `CLAMAV_HOST`, or accept and disclose that files are "not scanned".
8. **Legal review**: of the privacy notice and of your data-retention and deletion process. No DPDP compliance is claimed.
9. **Operations**: monitoring of `/healthz` and `/readyz`, log shipping (structured JSON logs without document contents or tokens), and someone to answer support requests.

## Repository notes

- The earlier marketplace modules (directory, quotes, Team Builder, partner API) are still in `server/src/modules`. They are **not mounted** in the pilot (see `server/src/app.ts`). `AUDIT.md` and `PLAN.md` describe that earlier phase.
- `npm run seed -w server` loads clearly marked demo marketplace data into a database. It never runs automatically (`AUTO_SEED` is off by default and ignored in production), and demo logins are blocked in production. Do not run it against a database holding real users.
- `server/data/` may contain databases from earlier development runs (the old LogiConnect SQLite file and a PGlite folder possibly holding demo marketplace records). They were not deleted. Inspect them and remove them yourself if they hold nothing you need; they are git-ignored.

## Demo environment (one fictional exporter, ~1 year of use)

A separate demo tenant – *Ramganga Metal Crafts*, a fictional brassware MSME in Moradabad – with 14 shipments spread
irregularly over the last 12 months (9 completed, 1 in transit, 1 arrived by air, 1 in processing with a rolled-over booking,
1 newly created, 1 draft). Everything is created through the normal services, so the dashboard, shipment list, control rooms,
partner records, Insights and importer tracking all read the same rows.

```
cd server
npm run demo:seed            # once; running it again does nothing
npm run demo:links           # fresh partner / importer links for open assignments (normal one-time-code flow)
npm run demo:reset -- --yes  # delete the demo tenant only (refused in production)
```

- Requires `DEMO_ENABLED=true`. Demo logins are refused whenever it is false (the default in production).
- Sign in: `imran.siddiqui@ramganga-demo.invalid` / `Ramganga@Demo2026` (override with `DEMO_PASSWORD`).
- Stop the API before running these commands when using embedded PGlite.
- Seeding sends nothing: no email, OTP or outbox row. Seeded partner links create no sessions and are recorded as "shared manually".
- All names, `.invalid` emails, `+91 00000…` phone numbers and DEMO-prefixed references (SB, LEO, LR, B/L) are fictional.
  No GSTIN or IEC is stored. Customs updates are labelled broker-reported; nothing claims ICEGATE verification.
- Dates are relative to the day of seeding, so the "in transit" shipment stays current.
- `AUTO_SEED=true` (never in production) runs the same idempotent seed at server start.

## Deploying on Vercel

`vercel.json` deploys the web app as static files and the whole API as one serverless function (`api/index.mjs`, built from `server/src/vercel.ts` by `npm run build:vercel`). Database migrations run automatically on the first request after a deploy.

Set these in Vercel → Project → Settings → Environment Variables (Production):

| Variable | Notes |
|---|---|
| `DATABASE_URL` | Required. Supabase Postgres – use the **pooled** connection string (port 6543) for serverless. |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Required. Vercel has no persistent disk, so documents must go to S3-compatible storage (e.g. Supabase Storage). |
| `JWT_SECRET` | Required, long random value. The server refuses to start in production without it. |
| `PUBLIC_URL` | Your Vercel URL, e.g. `https://cargosync.vercel.app` (used in invitation links and emails). |
| `CORS_ORIGINS` | Same as `PUBLIC_URL`. |
| `SMTP_URL`, `MAIL_FROM`, `MAIL_OVERRIDE_TO` | Existing Resend settings, unchanged. Partner OTP codes need working email in production. |
| `GROQ_API_KEY` | Optional (AI readiness assistant; rule-based fallback without it). |
| `CRON_SECRET` | Random value. Vercel Cron sends it to `/api/cron/tick`, which runs queued jobs and the scheduler. |

Limits on Vercel: there is no always-on worker, so queued jobs run when the cron fires (Hobby plan: once a day; Pro: set a shorter schedule in `vercel.json`). WebSocket realtime is not available; the web app refreshes by polling. Rate limits are per function instance. Demo mode is off in production by default. To show the one-year demo tenant on the deployed site: (1) set `DEMO_ENABLED=true` in Vercel (otherwise demo logins are refused), and (2) seed it once from your machine with the **same** `DATABASE_URL` and `S3_*` values as Vercel, so the demo documents land in the shared bucket: `DEMO_ENABLED=true npm run demo:seed -w server`. Seeding is idempotent; `npm run demo:reset -w server -- --yes` removes only the demo tenant.
