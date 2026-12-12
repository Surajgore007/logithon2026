import crypto from 'node:crypto';
import { all, get, run, insert, newId, now, parseJson, updateById } from '../../db';
import { badRequest, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { WEBHOOK_EVENTS } from '../../../../shared/constants';

interface WebhookRow {
  id: string;
  org_id: string;
  url: string;
  secret: string;
  events: string;
  active: number;
}

const MAX_ATTEMPTS = 3;

export const sign = (secret: string, body: string) =>
  'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

async function attempt(hook: WebhookRow, event: string, body: string, attemptNo: number) {
  const started = Date.now();
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await fetch(hook.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'LogiConnect-Webhooks/1.0',
        'x-logiconnect-event': event,
        'x-logiconnect-signature': sign(hook.secret, body),
        'x-logiconnect-delivery': `${attemptNo}`,
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    status = res.status;
    if (!res.ok) error = `HTTP ${res.status}`;
  } catch (e) {
    error = (e as Error).message;
  }
  const success = !error;
  insert('webhook_deliveries', {
    id: newId('whd'),
    webhook_id: hook.id,
    event,
    payload: body,
    status_code: status,
    success: success ? 1 : 0,
    attempt: attemptNo,
    error,
    duration_ms: Date.now() - started,
    created_at: now(),
  });
  run(
    `UPDATE webhooks SET last_status = ?, last_delivery_at = ?, failure_count = CASE WHEN ? THEN 0 ELSE failure_count + 1 END WHERE id = ?`,
    status,
    now(),
    success ? 1 : 0,
    hook.id,
  );
  if (!success && attemptNo < MAX_ATTEMPTS) {
    // Exponential backoff: 5s, 25s. A durable queue would replace this in production.
    setTimeout(() => void attempt(hook, event, body, attemptNo + 1), 5000 * 5 ** (attemptNo - 1)).unref();
  }
  return { success, status, error };
}

/** Fire-and-forget delivery of an event to every subscribed webhook of the given organisations. */
export function deliverWebhooks(orgIds: string[], event: string, data: unknown) {
  const unique = [...new Set(orgIds.filter(Boolean))];
  if (!unique.length) return;
  const hooks = all<WebhookRow>(
    `SELECT * FROM webhooks WHERE active = 1 AND org_id IN (${unique.map(() => '?').join(',')})`,
    ...unique,
  );
  for (const hook of hooks) {
    const events = parseJson<string[]>(hook.events, ['*']);
    if (!events.includes('*') && !events.includes(event)) continue;
    const body = JSON.stringify({ id: newId('evt'), event, created_at: now(), org_id: hook.org_id, data });
    void attempt(hook, event, body, 1);
  }
}

// ---------- management API ----------

const publicHook = (h: WebhookRow) => ({
  ...h,
  events: parseJson<string[]>(h.events, []),
  active: !!h.active,
  secret: `${h.secret.slice(0, 10)}…`,
});

function validate(url: string, events: string[]) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error();
  } catch {
    throw badRequest('Webhook URL must be a valid http(s) URL');
  }
  const bad = events.filter((e) => e !== '*' && !(WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (bad.length) throw badRequest(`Unknown events: ${bad.join(', ')}`);
}

export function listWebhooks(actor: Actor) {
  return all<WebhookRow>('SELECT * FROM webhooks WHERE org_id = ? ORDER BY created_at DESC', actor.orgId).map(publicHook);
}

export function createWebhook(actor: Actor, input: { url: string; events: string[] }) {
  validate(input.url, input.events);
  const secret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
  const id = newId('whk');
  insert('webhooks', { id, org_id: actor.orgId, url: input.url, secret, events: input.events, active: 1, created_at: now() });
  // The full secret is only returned once.
  return { ...publicHook(get<WebhookRow>('SELECT * FROM webhooks WHERE id = ?', id)!), secret };
}

function own(actor: Actor, id: string) {
  const hook = get<WebhookRow>('SELECT * FROM webhooks WHERE id = ? AND org_id = ?', id, actor.orgId);
  if (!hook) throw notFound('Webhook');
  return hook;
}

export function updateWebhook(actor: Actor, id: string, input: { url?: string; events?: string[]; active?: boolean }) {
  const hook = own(actor, id);
  validate(input.url ?? hook.url, input.events ?? parseJson(hook.events, []));
  updateById('webhooks', id, { url: input.url, events: input.events, active: input.active === undefined ? undefined : input.active ? 1 : 0 });
  return publicHook(own(actor, id));
}

export function deleteWebhook(actor: Actor, id: string) {
  own(actor, id);
  run('DELETE FROM webhooks WHERE id = ?', id);
}

export async function testWebhook(actor: Actor, id: string) {
  const hook = own(actor, id);
  const body = JSON.stringify({ id: newId('evt'), event: 'ping', created_at: now(), org_id: hook.org_id, data: { message: 'Test delivery from LogiConnect' } });
  return attempt(hook, 'ping', body, MAX_ATTEMPTS); // single attempt, no retries
}

export function listDeliveries(actor: Actor, id: string) {
  own(actor, id);
  return all('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 50', id);
}
