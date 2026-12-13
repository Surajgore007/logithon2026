import { matchCorroborations } from './trust';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { integrationSubscriptionSchema } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { exportShipments, externalEvents, integrationSubscriptions } from '../../db/schema';
import { hmacSha256, safeEqual } from '../../lib/crypto';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { logger } from '../../lib/logger';
import { exporterShipment, recordEvent, type Principal } from './context';

/**
 * External logistics integrations. Honest by design:
 * - Only providers whose credentials are present in the environment are "configured".
 * - The DCSA Track & Trace adapter follows the public DCSA standard but has NOT been tested
 *   against a live carrier; it reports that status in the UI.
 * - The signed inbound webhook lets any system that can POST JSON push events, verified with an
 *   HMAC secret held in the environment.
 * - Government systems (ICEGATE, DGFT, ULIP) are listed with their access requirements only.
 * Events received this way are labelled "external provider reported" – never "verified".
 */
type Exporter = Extract<Principal, { type: 'exporter' }>;

const env = (k: string) => (process.env[k] ?? '').trim();
const WEBHOOK_TOLERANCE_MS = 5 * 60_000;

export type ProviderInfo = {
  id: string;
  name: string;
  category: 'carrier_tracking' | 'inbound_webhook' | 'government' | 'carrier_api';
  status: 'configured' | 'not_configured' | 'not_integrated' | 'requires_registration';
  liveTested: boolean;
  referenceTypes: string[];
  description: string;
  requirements: string;
  sources: string[];
};

export function providers(): ProviderInfo[] {
  return [
    {
      id: 'webhook', name: 'Signed inbound webhook', category: 'inbound_webhook',
      status: env('INTEGRATION_WEBHOOK_SECRET') ? 'configured' : 'not_configured', liveTested: false, referenceTypes: ['booking', 'bill_of_lading', 'container', 'awb'],
      description: 'Any partner or provider system that can send an HTTPS POST can push shipment events for a followed reference. Requests are verified with an HMAC-SHA256 signature and a timestamp, and deduplicated by event id.',
      requirements: 'Set INTEGRATION_WEBHOOK_SECRET on the server and share it with the sending system out of band.',
      sources: [],
    },
    {
      id: 'dcsa_tnt', name: 'DCSA Track & Trace (ocean carriers)', category: 'carrier_tracking',
      status: env('DCSA_TNT_BASE_URL') && env('DCSA_TNT_API_KEY') ? 'configured' : 'not_configured', liveTested: false, referenceTypes: ['booking', 'bill_of_lading', 'container'],
      description: 'Adapter for carriers that publish the DCSA Track & Trace events API. Pulls events by carrier booking reference, transport document reference or container number. Built from the public standard; not yet tested against a live carrier.',
      requirements: 'Each carrier issues its own credentials after developer registration (often tied to a customer code). Set DCSA_TNT_BASE_URL and DCSA_TNT_API_KEY.',
      sources: ['https://developer.dcsa.org/explore-apis/track-and-trace', 'https://developer.maersk.com/support/getting-started-api'],
    },
    {
      id: 'carrier_direct', name: 'Carrier direct APIs (e.g. Maersk, MSC)', category: 'carrier_api', status: 'requires_registration', liveTested: false, referenceTypes: [],
      description: 'Carriers offer their own developer portals. Access requires app registration and consumer keys linked to a customer account.',
      requirements: 'Commercial relationship with the carrier and approved developer access.',
      sources: ['https://developer.maersk.com/support/faqs', 'https://www.maersk.com/digital-solutions/data-integrations/api'],
    },
    {
      id: 'icegate', name: 'ICEGATE (Indian Customs)', category: 'government', status: 'not_integrated', liveTested: false, referenceTypes: [],
      description: 'No public third-party API was found. Shipping Bill filing and status are available to registered users through the ICEGATE portal / EDI. CargoSync keeps the Customs Broker-reported workflow with evidence uploads.',
      requirements: 'Registered ICEGATE user access; any system integration would need authorisation from CBIC.',
      sources: ['https://www.icegate.gov.in/'],
    },
    {
      id: 'dgft', name: 'DGFT services (IEC and others)', category: 'government', status: 'not_integrated', liveTested: false, referenceTypes: [],
      description: 'No official public developer API from DGFT was found. IEC is entered by the exporter and shown as self-declared. Third-party verification vendors exist but were not integrated.',
      requirements: 'An official DGFT interface or a contracted verification provider.',
      sources: ['https://www.dgft.gov.in/'],
    },
    {
      id: 'ulip', name: 'ULIP (Unified Logistics Interface Platform)', category: 'government', status: 'not_integrated', liveTested: false, referenceTypes: [],
      description: 'ULIP exposes logistics data APIs to approved organisations only.',
      requirements: 'Registration on the ULIP portal, use-case review, NDA and due diligence before API access is granted.',
      sources: ['https://goulip.in/'],
    },
  ];
}

function provider(id: string) {
  const p = providers().find((x) => x.id === id);
  if (!p) throw badRequest('Unknown provider');
  return p;
}

export async function listSubscriptions(e: Exporter, shipmentId?: string) {
  const rows = await db()
    .select({ sub: integrationSubscriptions, ref: exportShipments.ref })
    .from(integrationSubscriptions)
    .innerJoin(exportShipments, eq(exportShipments.id, integrationSubscriptions.shipmentId))
    .where(shipmentId ? and(eq(integrationSubscriptions.orgId, e.orgId), eq(integrationSubscriptions.shipmentId, shipmentId)) : eq(integrationSubscriptions.orgId, e.orgId))
    .orderBy(desc(integrationSubscriptions.createdAt));
  const ids = rows.map((r) => r.sub.id);
  const events = ids.length ? await db().select().from(externalEvents).where(inArray(externalEvents.subscriptionId, ids)).orderBy(desc(externalEvents.receivedAt)) : [];
  return rows.map((r) => ({ ...r.sub, shipmentRef: r.ref, eventCount: events.filter((x) => x.subscriptionId === r.sub.id).length, latestEvent: events.find((x) => x.subscriptionId === r.sub.id) ?? null }));
}

export async function integrationOverview(e: Exporter) {
  return { providers: providers(), subscriptions: await listSubscriptions(e) };
}

export async function subscribe(e: Exporter, shipmentId: string, input: z.infer<typeof integrationSubscriptionSchema>) {
  const p = provider(input.provider);
  if (p.status !== 'configured') throw new AppError(409, 'provider_not_configured', `${p.name} is not configured on this server. ${p.requirements}`);
  if (!p.referenceTypes.includes(input.referenceType)) throw badRequest(`${p.name} does not support that reference type`);
  return tx(async () => {
    await exporterShipment(e, shipmentId);
    const ref = input.reference.toUpperCase().replace(/\s+/g, '');
    const [dup] = await db().select().from(integrationSubscriptions).where(and(eq(integrationSubscriptions.shipmentId, shipmentId), eq(integrationSubscriptions.provider, p.id), eq(integrationSubscriptions.referenceType, input.referenceType), eq(integrationSubscriptions.reference, ref)));
    if (dup) {
      if (dup.status === 'active') throw conflict('This reference is already being followed');
      const [u] = await db().update(integrationSubscriptions).set({ status: 'active', lastError: null }).where(eq(integrationSubscriptions.id, dup.id)).returning();
      return u!;
    }
    const [s] = await db().insert(integrationSubscriptions).values({ id: newId('isub'), shipmentId, orgId: e.orgId, provider: p.id, referenceType: input.referenceType, reference: ref, createdBy: e.userId }).returning();
    await recordEvent(e, { shipmentId, eventType: 'integration.subscribed', summary: `Following ${input.referenceType.replace(/_/g, ' ')} ${ref} with ${p.name}`, source: 'exporter_entered' });
    return s!;
  });
}

export async function pauseSubscription(e: Exporter, id: string) {
  const [s] = await db().select().from(integrationSubscriptions).where(eq(integrationSubscriptions.id, id));
  if (!s || s.orgId !== e.orgId) throw notFound('Integration');
  const [u] = await db().update(integrationSubscriptions).set({ status: 'paused' }).where(eq(integrationSubscriptions.id, id)).returning();
  return u!;
}

type Incoming = { id: string; type: string; description: string; location?: string | null; occurredAt?: string | null; payload?: unknown };

/** Stores external events once (provider + id), and adds each new one to the shipment timeline. */
export async function ingestEvents(sub: typeof integrationSubscriptions.$inferSelect, items: Incoming[]) {
  let created = 0;
  for (const it of items) {
    const inserted = await tx(async () => {
      const [row] = await db()
        .insert(externalEvents)
        .values({
          id: newId('xev'), subscriptionId: sub.id, shipmentId: sub.shipmentId, provider: sub.provider, dedupeKey: it.id, eventType: it.type, description: it.description.slice(0, 300),
          location: it.location ?? null, occurredAt: it.occurredAt ? new Date(it.occurredAt) : null, payload: (it.payload ?? null) as never,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return false;
      await recordEvent(
        null,
        { shipmentId: sub.shipmentId, eventType: 'external.event', summary: `${provider(sub.provider).name}: ${row.description}${row.location ? ` – ${row.location}` : ''}`, source: 'external_provider', occurredAt: row.occurredAt ?? undefined },
      );
      return true;
    });
    if (inserted) created++;
  }
  await db().update(integrationSubscriptions).set({ lastSyncAt: new Date(), lastError: null, status: 'active' }).where(eq(integrationSubscriptions.id, sub.id));
  if (created) await matchCorroborations(sub.shipmentId);
  return { received: items.length, created, duplicates: items.length - created };
}

// ── inbound webhook ──
export const webhookBodySchema = z.object({
  subscriptionId: z.string().min(4).max(60),
  events: z.array(z.object({
    id: z.string().min(1).max(120),
    type: z.string().min(1).max(60),
    description: z.string().min(1).max(300),
    location: z.string().max(160).optional().nullable(),
    occurredAt: z.string().datetime({ offset: true }).optional().nullable(),
  })).min(1).max(100),
});

export function verifyWebhookSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined, now = Date.now()) {
  const secret = env('INTEGRATION_WEBHOOK_SECRET');
  if (!secret) throw new AppError(503, 'not_configured', 'Inbound webhooks are not configured on this server');
  const tsNum = Number(timestamp);
  if (!timestamp || !Number.isFinite(tsNum) || Math.abs(now - tsNum * 1000) > WEBHOOK_TOLERANCE_MS) throw new AppError(401, 'bad_timestamp', 'Missing or stale timestamp');
  const expected = hmacSha256(secret, `${timestamp}.${rawBody}`);
  if (!signature || !safeEqual(signature.replace(/^sha256=/, ''), expected)) throw new AppError(401, 'bad_signature', 'Signature does not match');
}

export async function receiveWebhook(body: unknown) {
  const b = webhookBodySchema.parse(body);
  const [sub] = await db().select().from(integrationSubscriptions).where(eq(integrationSubscriptions.id, b.subscriptionId));
  if (!sub || sub.provider !== 'webhook' || sub.status !== 'active') throw notFound('Subscription');
  return ingestEvents(sub, b.events);
}

// ── DCSA Track & Trace pull ──
async function pullDcsa(sub: typeof integrationSubscriptions.$inferSelect): Promise<Incoming[]> {
  const base = env('DCSA_TNT_BASE_URL').replace(/\/$/, '');
  const param = sub.referenceType === 'booking' ? 'carrierBookingReference' : sub.referenceType === 'bill_of_lading' ? 'transportDocumentReference' : 'equipmentReference';
  const res = await fetch(`${base}/events?${param}=${encodeURIComponent(sub.reference)}`, { headers: { Accept: 'application/json', 'API-Key': env('DCSA_TNT_API_KEY') }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 429) throw new Error('Rate limited by the provider – will retry on the next sync');
  if (!res.ok) throw new Error(`Provider returned HTTP ${res.status}`);
  const data = (await res.json()) as Array<Record<string, unknown>>;
  if (!Array.isArray(data)) throw new Error('Unexpected response format');
  return data.slice(0, 200).map((ev) => {
    const kind = String(ev.eventType ?? 'EVENT');
    const code = String(ev.transportEventTypeCode ?? ev.equipmentEventTypeCode ?? ev.shipmentEventTypeCode ?? '');
    const loc = (ev.eventLocation as { locationName?: string; UNLocationCode?: string } | undefined) ?? undefined;
    return {
      id: String(ev.eventID ?? `${kind}-${code}-${ev.eventDateTime}`),
      type: `${kind}${code ? `:${code}` : ''}`,
      description: `${kind.toLowerCase()} event ${code}`.trim() + (ev.eventClassifierCode ? ` (${String(ev.eventClassifierCode)})` : ''),
      location: loc?.locationName ?? loc?.UNLocationCode ?? null,
      occurredAt: ev.eventDateTime ? String(ev.eventDateTime) : null,
      payload: ev,
    };
  });
}

export async function syncSubscription(sub: typeof integrationSubscriptions.$inferSelect) {
  if (sub.provider !== 'dcsa_tnt') return { skipped: true, reason: 'This provider pushes events; there is nothing to pull.' };
  if (provider('dcsa_tnt').status !== 'configured') throw new AppError(409, 'provider_not_configured', 'DCSA Track & Trace is not configured on this server');
  try {
    return await ingestEvents(sub, await pullDcsa(sub));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'sync failed';
    await db().update(integrationSubscriptions).set({ lastSyncAt: new Date(), lastError: msg, status: 'error' }).where(eq(integrationSubscriptions.id, sub.id));
    throw new AppError(502, 'sync_failed', msg);
  }
}

export async function syncNow(e: Exporter, id: string) {
  const [s] = await db().select().from(integrationSubscriptions).where(eq(integrationSubscriptions.id, id));
  if (!s || s.orgId !== e.orgId) throw notFound('Integration');
  return syncSubscription(s);
}

/** Scheduler rule: pull active DCSA subscriptions; failures are recorded on the subscription. */
export async function syncAllDue() {
  if (provider('dcsa_tnt').status !== 'configured') return 0;
  const subs = await db().select().from(integrationSubscriptions).where(and(eq(integrationSubscriptions.provider, 'dcsa_tnt'), inArray(integrationSubscriptions.status, ['active', 'error'])));
  let n = 0;
  for (const s of subs) {
    if (s.lastSyncAt && Date.now() - +s.lastSyncAt < 30 * 60_000) continue;
    try {
      await syncSubscription(s);
      n++;
    } catch (err) {
      logger.warn({ subscriptionId: s.id, err: err instanceof Error ? err.message : err }, 'integration sync failed');
    }
  }
  return n;
}
