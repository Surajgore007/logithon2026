> **Historical.** This file describes the earlier "Softlink" marketplace phase. The current product scope is the Shipment Control Room pilot; see README.md.

# Audit of LogiConnect, the prototype that Softlink replaces

**Date:** 2026-12-12
**Method:**
- Ran the existing checks: typecheck and the 19-step `npm run smoke`.
- Started the app on its own ports with a fresh database.
- Drove it with Playwright (Chromium 160). Five roles (exporter, forwarder, customs broker, transporter, admin) each visited 12 list pages, 3 detail pages and the shipment tabs, on desktop (1366×860) and mobile (Pixel 7). That is 148 page loads.
- Captured console errors, page errors, failed `/api` calls, horizontal overflow and screenshots.
- Read the code to check the business rules.

The previous summary of this project said "everything works". This audit treats that claim as unverified.

## 1. What works (verified by running it)

| Area | Evidence |
|---|---|
| Typecheck (server and client) | `tsc --noEmit` passes |
| Smoke test, 19 flows over real HTTP | 19 passed, 0 failed |
| All pages load for every role, desktop and mobile | 148 page loads with 0 console errors, 0 page errors, 0 failed API calls and 0 horizontal overflow. Non-admins are redirected away from `/admin`, which is correct. |
| Directory filters and an explainable match score | The smoke test passes, and screenshots show the reasons behind each score |
| RFQ: invite, quote, compare, award (creates the shipment and its tasks) | Smoke test, plus request-detail screenshots |
| Completing a task completes its milestone | Smoke test |
| Document versioning, restricted sharing, approve/reject | Smoke test |
| API keys, HMAC-signed webhooks, CSV dry run, guest link | Smoke test |
| Realtime invalidation over Socket.IO | The "Live updates on" indicator is visible |

## 2. What is broken or wrong

**Security and permissions**

| # | Finding | Severity |
|---|---|---|
| B1 | **The transporter sees the commercial invoice value** ("Invoice value $64,000") on the shipment overview. No field-level permission for commercial data exists. | High: data leak |
| B2 | Providers can open "Request a service" (`/requests/new`) and "New shipment". The server rejects the request, but the UI offers a dead path. | Medium |
| B3 | A JWT lasts 7 days, with no refresh token, revocation or logout on the server. | High |
| B4 | No rate limiting, security headers, CSRF strategy or lockout after failed logins. | High |
| B5 | Uploads check the file extension only, not the actual file content. There is no malware-scan hook. | Medium |

**Business rules**

| # | Finding | Severity |
|---|---|---|
| B6 | Milestone status has no state machine. Any milestone can be marked `done` in any order, so "Delivered" before "Departed" is accepted. | High: logic |
| B7 | Task, quote and request statuses are checked only partly, with ad-hoc `if`s in each service and no central transition table. | Medium |
| B8 | Money is stored as SQLite `REAL` floats in quotes, quote lines and invoice value. | Medium |
| B9 | No optimistic concurrency: two partners editing a shipment overwrite each other. There's no idempotency on POSTs either, so a double click creates two quotes or messages. | Medium |

**Usability, operations and accessibility**

| # | Finding | Severity |
|---|---|---|
| B10 | Every delay alert goes to every partner on the shipment. The server log shows the transporter and shipping line being paged about a customs broker's milestone. | Medium: alert fatigue |
| B11 | `npm run seed -- --reset` fails with `EPERM` on Windows while the server is running, because the database file is locked. | Low |
| B12 | Tabs have no `role="tab"` and aria attributes, so screen readers can't identify them. | Low: accessibility |

## 3. What is missing (against the Softlink brief)

**Accounts**
- Email verification, password reset, MFA, team invites
- KYC fields with format checks (GSTIN, IEC, PAN, CHA licence)
- Consent and data export/deletion under India's DPDP rules

**Platform**
- PostgreSQL, an ORM and migrations; Docker Compose
- A background job queue with retries
- A storage interface with an S3 driver
- Email, SMS and WhatsApp adapters, with a dev outbox visible in the UI
- An AI adapter with a rule-based fallback

**Directory and planning**
- Intent search ("2 tonnes of spices from Panvel to Dubai")
- Service Gap Radar and the Logistics Team Builder
- Invitations to existing partners
- Ratings limited to completed shipments; this is partly enforced today

**Shipment workspace**
- Master Shipment Profile change history
- Separate FCL/LCL plans and Incoterm-aware ownership
- Task dependencies and accept/decline
- Cutoffs: SI, VGM, gate-in, documents
- Promise Ledger, Verified Handover and Deadlock Breaker
- Replacing a partner or revoking their access

**Documents**
- Required documents that depend on cargo and destination, and that can be edited
- Expiring document links
- Field extraction confirmed by a person
- Cross-document mismatch check
- Information Gap Engine

**Communication and exceptions**
- An exception entity with a type, severity, owner and resolution log
- Notification preferences
- Email alerts
- Escalation

**Integrations and admin**
- Versioned OpenAPI docs and Excel import
- ICEGATE, ULIP and carrier-tracking adapter interfaces
- Buyer read-only link
- Admin: disputes, job and webhook failure views, user management

**Quality and tooling**
- No unit test framework, lint, Playwright e2e or CI
- No i18n

## 4. What is unrealistic for Indian export practice

| # | Finding |
|---|---|
| U1 | **No VGM milestone, document or cutoff for sea freight.** SOLAS VGM is mandatory before loading, and Indian ports refuse gate-in or loading without it. |
| U2 | **Sea plans don't distinguish FCL and LCL.** LCL cargo is delivered to a CFS and consolidated; the exporter doesn't pick up an empty container. |
| U3 | **Ownership ignores the Incoterm.** "Delivered to consignee" is assigned to the forwarder even under FOB, CFR and CIF, where the seller's obligation ends at loading or on board. |
| U4 | **The e-way bill is required only for road shipments.** It applies to the inland movement to the port or ICD for any mode, subject to the value threshold and exemptions. |
| U5 | **The certificate of origin, insurance certificate (CIF/CIP), phytosanitary certificate (plant products) and MSDS/DG declaration (hazardous) are never required automatically.** |
| U6 | **There are no cutoffs.** Missing the SI, VGM or CY/gate-in cutoff is the most common cause of rollover, and the app can't warn about it. |
| U7 | **"Verified" is a single admin toggle.** Nothing records what was checked or how. The UI badge reads as if the government verified the company. |
| U8 | **Shipment status is derived only from milestone flags.** There is no explicit booked or arrived state, and cancelling is allowed after departure. |
| U9 | **Seed dates are generated at seed time**, but milestones were planned "today 05:20", so a fresh database shows 2 delayed milestones and 23 alerts within a minute. That is noisy and confusing for a demo. |

## 5. What to keep

These will be ported, not rewritten:
- The matching engine design: weighted, explainable, with collaborative affinity
- The vocabularies (cities, ports, lanes, cargo types)
- The domain-event fan-out idea
- Webhook HMAC signing
- The CSV header aliasing
- The guest-link concept
- The React component library (`ui.tsx`) and the overall visual design, which screenshots show is clean and consistent
- The page structure
