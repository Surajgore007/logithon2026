import { and, desc, eq, inArray } from 'drizzle-orm';
import { WEBHOOK_EVENTS, type WebhookEvent } from '@softlink/shared';
import { config } from '../../config';
import { db } from '../../db/client';
import { apiKeys, webhookDeliveries, webhooks } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { hmacSha256, randomToken, sha256 } from '../../lib/crypto';
import { badRequest, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { logger } from '../../lib/logger';
import { subscribe, type DomainEvent } from '../../platform/events';
import { enqueue, registerJob } from '../../platform/queue';
import { activeOrgIds } from '../shipments/repository';

/**
 * Outbound webhooks. Every domain event that is a public webhook event fans out to the webhooks
 * of the companies on that shipment. Delivery is a queued job (retries with backoff, idempotent
 * per webhook+event), signed with HMAC-SHA256:
 *   X-Softlink-Signature: t=<unix>,v1=hex(hmac(secret, "<t>.<body>"))
 * Receivers should reject timestamps older than 5 minutes and de-duplicate on X-Softlink-Event-Id.
 */
const MAX_ATTEMPTS = 6;
const DISABLE_AFTER = 20;

function assertSafeUrl(u: string) {
  const url = new URL(u);
  if (config.isProd && url.protocol !== 'https:') throw badRequest('Webhook URLs must use https');
  const host = url.hostname.toLowerCase();
  const privateHost = host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host) || host === '::1' || host === '[::1]';
  if (config.isProd && privateHost) throw badRequest('Webhook URLs must be public addresses');
}

export async function createWebhook(actor: Actor, input: { url: string; events: WebhookEvent[]; description?: string | null }) {
  assertSafeUrl(input.url);
  const secret = `whsec_${randomToken(24)}`;
  const [w] = await db().insert(webhooks).values({ id: newId('whk'), orgId: actor.orgId!, url: input.url, events: input.events, description: input.description ?? null, secret }).returning();
  return { ...publicWebhook(w!), secret, secretNote: 'Store this secret now – it is shown only once.' };
}

const publicWebhook = (w: typeof webhooks.$inferSelect) => ({ id: w.id, url: w.url, description: w.description, events: w.events, active: w.active, consecutiveFailures: w.consecutiveFailures, createdAt: w.createdAt });

export async function listWebhooks(actor: Actor) {
  const rows = await db().select().from(webhooks).where(eq(webhooks.orgId, actor.orgId!)).orderBy(desc(webhooks.createdAt));
  return rows.map(publicWebhook);
}

export async function updateWebhook(actor: Actor, id: string, patch: { active?: boolean; events?: WebhookEvent[] }) {
  const [w] = await db().select().from(webhooks).where(and(eq(webhooks.id, id), eq(webhooks.orgId, actor.orgId!)));
  if (!w) throw notFound('Webhook');
  await db().update(webhooks).set({ ...(patch.active != null ? { active: patch.active, consecutiveFailures: patch.active ? 0 : w.consecutiveFailures } : {}), ...(patch.events ? { events: patch.events } : {}) }).where(eq(webhooks.id, id));
  return { ok: true };
}

export async function deleteWebhook(actor: Actor, id: string) {
  const [w] = await db().select().from(webhooks).where(and(eq(webhooks.id, id), eq(webhooks.orgId, actor.orgId!)));
  if (!w) throw notFound('Webhook');
  await db().delete(webhookDeliveries).where(eq(webhookDeliveries.webhookId, id));
  await db().delete(webhooks).where(eq(webhooks.id, id));
  return { ok: true };
}

export async function listDeliveries(actor: Actor, webhookId: string) {
  const [w] = await db().select().from(webhooks).where(and(eq(webhooks.id, webhookId), eq(webhooks.orgId, actor.orgId!)));
  if (!w) throw notFound('Webhook');
  return db()
    .select({ id: webhookDeliveries.id, event: webhookDeliveries.event, eventId: webhookDeliveries.eventId, status: webhookDeliveries.status, attempts: webhookDeliveries.attempts, responseStatus: webhookDeliveries.responseStatus, error: webhookDeliveries.error, createdAt: webhookDeliveries.createdAt, deliveredAt: webhookDeliveries.deliveredAt })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, webhookId))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(100);
}

async function queueDelivery(w: typeof webhooks.$inferSelect, eventId: string, event: string, payload: unknown) {
  const [d] = await db().insert(webhookDeliveries).values({ id: newId('whd'), webhookId: w.id, eventId, event, payload }).onConflictDoNothing().returning();
  if (d) await enqueue('webhook.deliver', { deliveryId: d.id }, { idempotencyKey: `whd:${d.id}`, maxAttempts: MAX_ATTEMPTS });
  return d;
}

export async function sendTestEvent(actor: Actor, webhookId: string) {
  const [w] = await db().select().from(webhooks).where(and(eq(webhooks.id, webhookId), eq(webhooks.orgId, actor.orgId!)));
  if (!w) throw notFound('Webhook');
  const id = newId('evt');
  await queueDelivery(w, id, 'ping', { id, type: 'ping', createdAt: new Date().toISOString(), data: { message: 'Webhook test from Softlink' } });
  return { queued: true, eventId: id };
}

export async function retryDelivery(actor: Actor | null, deliveryId: string) {
  const [d] = await db().select({ d: webhookDeliveries, orgId: webhooks.orgId }).from(webhookDeliveries).innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId)).where(eq(webhookDeliveries.id, deliveryId));
  if (!d || (actor && !actor.isPlatformAdmin && d.orgId !== actor.orgId)) throw notFound('Delivery');
  await db().update(webhookDeliveries).set({ status: 'pending', error: null }).where(eq(webhookDeliveries.id, deliveryId));
  await enqueue('webhook.deliver', { deliveryId }, { idempotencyKey: `whd:${deliveryId}:retry:${Date.now()}`, maxAttempts: MAX_ATTEMPTS });
  return { queued: true };
}

export function signPayload(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${hmacSha256(secret, `${t}.${body}`)}`;
}

registerJob('webhook.deliver', async (p, job) => {
  const [row] = await db().select({ d: webhookDeliveries, w: webhooks }).from(webhookDeliveries).innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId)).where(eq(webhookDeliveries.id, String(p.deliveryId)));
  if (!row || row.d.status === 'delivered') return;
  if (!row.w.active) {
    await db().update(webhookDeliveries).set({ status: 'dead', error: 'Webhook is disabled' }).where(eq(webhookDeliveries.id, row.d.id));
    return;
  }
  const body = JSON.stringify(row.d.payload);
  let status = 0;
  let error: string | null = null;
  try {
    const res = await fetch(row.w.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Softlink-Webhooks/1', 'X-Softlink-Event': row.d.event, 'X-Softlink-Event-Id': row.d.eventId, 'X-Softlink-Delivery': row.d.id, 'X-Softlink-Signature': signPayload(row.w.secret, body) },
      body,
      signal: AbortSignal.timeout(10_000),
      redirect: 'manual',
    });
    status = res.status;
    if (!res.ok) error = `HTTP ${res.status}`;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Request failed';
  }
  const final = !!error && job.attempts >= MAX_ATTEMPTS;
  await db()
    .update(webhookDeliveries)
    .set({ attempts: job.attempts, responseStatus: status || null, error, status: error ? (final ? 'dead' : 'failed') : 'delivered', deliveredAt: error ? null : new Date() })
    .where(eq(webhookDeliveries.id, row.d.id));
  if (error) {
    const failures = row.w.consecutiveFailures + 1;
    await db().update(webhooks).set({ consecutiveFailures: failures, active: failures < DISABLE_AFTER }).where(eq(webhooks.id, row.w.id));
    throw new Error(`Webhook delivery failed: ${error}`);
  }
  if (row.w.consecutiveFailures) await db().update(webhooks).set({ consecutiveFailures: 0 }).where(eq(webhooks.id, row.w.id));
});

/** Event bus → webhooks. Payloads carry only the event's shareable data (never commercial values). */
export function registerWebhookListener() {
  subscribe(async (ev: DomainEvent) => {
    if (!(WEBHOOK_EVENTS as readonly string[]).includes(ev.type)) return;
    const orgs = new Set<string>(ev.orgIds ?? []);
    if (ev.shipmentId) for (const o of await activeOrgIds(ev.shipmentId)) orgs.add(o);
    if (ev.actor.orgId) orgs.add(ev.actor.orgId);
    if (!orgs.size) return;
    const hooks = await db().select().from(webhooks).where(and(inArray(webhooks.orgId, [...orgs]), eq(webhooks.active, true)));
    const payload = { id: ev.id, type: ev.type, createdAt: ev.at, entity: ev.entity, entityId: ev.entityId, shipmentId: ev.shipmentId ?? null, summary: ev.summary, data: ev.data ?? {}, source: ev.actor.source };
    for (const w of hooks) {
      if (!w.events.includes(ev.type)) continue;
      try {
        await queueDelivery(w, ev.id, ev.type, payload);
      } catch (err) {
        logger.error({ err, webhook: w.id }, 'could not queue webhook');
      }
    }
  });
}

// ───────────────────────────── API keys ─────────────────────────────

export async function createApiKey(actor: Actor, input: { name: string; scopes: string[] }) {
  const prefix = randomToken(6).replace(/[^a-zA-Z0-9]/g, 'x').slice(0, 8);
  const key = `sl_${prefix}_${randomToken(24)}`;
  const [k] = await db().insert(apiKeys).values({ id: newId('key'), orgId: actor.orgId!, name: input.name, prefix, keyHash: sha256(key), scopes: input.scopes, createdBy: actor.userId! }).returning();
  return { id: k!.id, name: k!.name, prefix, scopes: k!.scopes, key, keyNote: 'Copy this key now – it is shown only once.' };
}

export async function listApiKeys(actor: Actor) {
  return db()
    .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, scopes: apiKeys.scopes, lastUsedAt: apiKeys.lastUsedAt, revokedAt: apiKeys.revokedAt, createdAt: apiKeys.createdAt })
    .from(apiKeys)
    .where(eq(apiKeys.orgId, actor.orgId!))
    .orderBy(desc(apiKeys.createdAt));
}

export async function revokeApiKey(actor: Actor, id: string) {
  const [k] = await db().select().from(apiKeys).where(and(eq(apiKeys.id, id), eq(apiKeys.orgId, actor.orgId!)));
  if (!k) throw notFound('API key');
  if (!k.revokedAt) await db().update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id));
  return { ok: true };
}
