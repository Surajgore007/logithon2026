# LogiConnect: digital logistics collaboration platform

LogiConnect is a single workspace where MSME exporters and their logistics partners work on the same shipment. Partners include freight forwarders, customs brokers (CHA), transporters, shipping lines, warehouses, insurers, inspection agencies and packers. It replaces the email, phone and WhatsApp chains used today with:

- a shared shipment record
- milestones, tasks and documents
- realtime notifications
- integration paths for partners with and without software

## Quick start

Requires Node.js 22.5 or later (tested on 24). Nothing native is compiled; the database is the built-in `node:sqlite`.

```bash
npm install          # installs server + client workspaces
npm run dev          # API on :4000, web app on http://localhost:5173
```

On first start the server seeds demo data. Every demo account uses the password `demo1234`:

| Role | Login |
|---|---|
| Exporter (textiles, Tiruppur) | `priya@shreetextiles.in` |
| Exporter (brassware, Moradabad) | `arjun@moradabadbrass.in` |
| Exporter (engineering, Pune) | `neha@puneprecision.in` |
| Freight forwarder | `ops@coromandel.example.in`, `ops@oceanic.example.in` |
| Customs broker | `ops@chennaicha.example.in`, `ops@swift.example.in` |
| Transporter | `ops@kaveri.example.in`, `ops@western.example.in` |
| Platform admin | `admin@logiconnect.in` |

There are also two demo integrations:

- **Partner API key** (Swift Customs): `lck_demo_swift_customs_0000000000000001`
- **Guest link** (border transporter on SHP-2026-0005): http://localhost:5173/guest/demo-transporter-link

Other commands:

```bash
npm run seed -- --reset   # wipe server/data and reseed
npm run smoke             # end-to-end API test against a throwaway database (19 flows)
npm run typecheck         # server + client
npm run build && npm start  # production: the API serves client/dist on :4000
```

Configuration lives in `server/.env`; see [server/.env.example](server/.env.example).

## How the solution maps to the problem statement

| Requirement | Where it lives |
|---|---|
| **Service provider discovery** | Partner directory with filters (service, state, port, lane, cargo, mode, verified), provider profiles with capabilities, certifications, track record and reviews. Admins verify organisations (GSTIN/IEC) for the trust badge. |
| **Digital service requests** | Exporters raise requests for any service category, either standalone or linked to a shipment. They can invite specific providers or open the request to the marketplace. Providers quote with line items, validity and terms, and can revise, withdraw or decline. Exporters compare quotes and award one. |
| **Smart partner matching** | `server/src/modules/matching/engine.ts`. An explainable multi-factor ranking model combines service and mode fit, haversine distance to the origin, port and state coverage, trade-lane experience, cargo capability (DG, reefer, pharma…), performance (ratings, on-time rate, response time), trust (verification, certifications, tenure), and collaborative signals (wins on this lane by other exporters, past work with this exporter). Every score comes with reasons and warnings. Ratings exporters give after delivery feed back into the profile. |
| **Collaborative shipment workspace** | Each shipment gets milestones from a mode template (sea, air or road), each owned by a partner role. Partners join the shipment, and awarding a quote auto-assigns that role's milestones as tasks. The workspace also has party management, coverage gaps, progress tracking and a full audit trail. |
| **Document connectivity** | A per-mode required-document checklist shows who owes what. Documents can be shared with all parties or restricted to chosen partners. Each upload is versioned with a SHA-256 fingerprint, and exporters approve or reject them with a reason. |
| **Status & milestone updates** | Partners update the milestones they own, acknowledge, start, complete or block tasks, upload documents and raise queries. Completing a task completes its milestone, and shipment status is derived from milestones. |
| **Communication & notifications** | A channel per shipment, Q&A threads per request, direct messages, and *queries* that stay open until resolved. In-app notifications arrive over websockets, and outbound channels (email/WhatsApp) are pluggable. A scheduler raises de-duplicated reminders and exceptions: unacknowledged tasks, tasks due soon or overdue, delayed milestones, missing documents near departure, expiring quotes, and unawarded requests. |
| **API & system connectivity** | A partner REST API (`/api/v1`) with scoped API keys and HMAC-signed webhooks with retries and a delivery log. CSV imports for shipments, milestones, tasks and providers recognise header aliases (so Tally or Excel exports map automatically) and support dry-run validation. Partners with no system get **secure guest links** to acknowledge, update and upload from a phone without an account. |

## Architecture

```
shared/constants.ts        domain vocabulary (categories, modes, milestone templates, doc rules, lanes, ports)
server/src
  main.ts → server.ts      boot: schema, optional seed, HTTP + Socket.IO, scheduler
  app.ts                   Express app, route mounting, static client in production
  config.ts                env configuration
  db/                      node:sqlite wrapper (tx, afterCommit, helpers), schema + migrations, seed
  lib/
    actor.ts               the Actor every service call runs as (ui | api | import | guest | system)
    auth.ts                JWT for users, API keys for systems, scopes
    events.ts              domain event bus → activity log, notifications, realtime, webhooks
    realtime.ts            Socket.IO rooms (user:, org:)
    channels.ts            pluggable outbound notification channels
    csv.ts, http.ts, errors.ts
  modules/<domain>/
    service.ts             business rules and authorisation (no HTTP here)
    routes.ts              thin HTTP layer: zod validation → service call
  modules/integrations/    api keys, webhooks, imports, guest links, public API v1
  jobs/scheduler.ts        reminder & exception rules
  scripts/smoke.ts         end-to-end test
client/src
  context/                 auth session, realtime socket (events, toasts, unread badge)
  hooks/useApi.ts          fetch + auto-refresh on matching realtime events
  components/              UI kit, layout, chat, task list, provider card
  pages/                   dashboard, directory, requests, shipments workspace, tasks, messages, integrations, settings, admin, guest
```

### Design decisions you can build on

- **One service layer, many entry points.** The web UI, partner API, CSV imports, guest links and scheduler all call the same service functions with an `Actor`. Permissions, audit trail, notifications and webhooks therefore behave the same however a change arrives. To add a new channel (an EDI or email-parsing gateway, a WhatsApp bot), construct an `Actor` with a new `source` and call the services.
- **Event bus with after-commit fan-out.** Services call `publish()`. Side effects run only after the database transaction commits, so a rolled-back change never sends a notification or webhook. Subscribing new behaviour (e.g. analytics, SLA tracking) means extending `lib/events.ts`.
- **Realtime as invalidation.** Sockets carry small "changed" events and screens refetch over REST. Authorisation stays in one place, and the client stays simple.
- **Swappable pieces.** `matching/engine.ts` keeps its weights in one table, ready to replace with a trained model on quote-acceptance data. `lib/channels.ts` takes SMTP or WhatsApp Business adapters. Moving to Postgres means swapping `db/index.ts` (`all/get/run/tx`) plus the few SQLite JSON queries (`json_each`). Webhook retries use timers, and a durable queue (BullMQ, SQS) can replace them.
- **Data model.** organizations, provider_profiles, users, shipments, shipment_parties, milestones, tasks, documents (+ document_shares, versioned via group_id), service_requests, request_invites, quotes, conversations, messages, notifications, activity, reviews, api_keys, webhooks, webhook_deliveries, imports, guest_links. See `server/src/db/schema.ts`.

## Suggested next steps

- Email/WhatsApp delivery adapters in `lib/channels.ts`, plus per-user notification preferences.
- Connectors for ICEGATE (shipping bill / LEO status), carrier track & trace APIs, and e-way bill, pushing into `updateMilestone` with `source: 'api'`.
- Object storage (S3/GCS) for documents behind `documents/service.ts`, plus virus scanning.
- Password reset and invitations by email, SSO, and fine-grained roles within an organisation.
- Rate-card based instant quotes, and analytics on lane costs and partner SLA performance.
