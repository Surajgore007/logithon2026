import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { defaultPrefs, NOTIFICATION_TYPES, type NotificationType } from '@softlink/shared';
import { db } from '../../db/client';
import { notifications, shipmentParties, users } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { newId } from '../../lib/ids';
import { subscribe, type DomainEvent } from '../../platform/events';
import { emitToOrgs, emitToUsers } from '../../platform/realtime';
import { link, queueMessage } from './mailer';

type Prefs = ReturnType<typeof defaultPrefs>;

async function recipients(ev: DomainEvent, spec: NonNullable<DomainEvent['notify']>[number]) {
  const ids = new Set<string>(spec.userIds ?? []);
  const orgIds = (spec.orgIds ?? []).filter(Boolean);
  if (orgIds.length) {
    const rows = await db().select({ id: users.id }).from(users).where(and(inArray(users.orgId, orgIds), eq(users.status, 'active')));
    rows.forEach((r) => ids.add(r.id));
  }
  if (!spec.includeActor && ev.actor.userId) ids.delete(ev.actor.userId);
  if (!ids.size) return [];
  return db().select().from(users).where(inArray(users.id, [...ids]));
}

/** Fan-out of domain events to people: in-app (respecting preferences), email/SMS/WhatsApp via the queue. */
export async function dispatch(ev: DomainEvent) {
  for (const spec of ev.notify ?? []) {
    const people = await recipients(ev, spec);
    if (!people.length) continue;
    const inAppUsers: string[] = [];
    for (const u of people) {
      const prefs = (u.notificationPrefs ?? defaultPrefs()) as Prefs;
      const p = prefs[spec.type] ?? defaultPrefs()[spec.type];
      const critical = spec.severity === 'critical';
      if (p.inApp || critical) {
        await db().insert(notifications).values({
          id: newId('ntf'),
          userId: u.id,
          type: spec.type,
          severity: spec.severity ?? 'info',
          title: spec.title.slice(0, 300),
          body: spec.body?.slice(0, 1000) ?? null,
          link: spec.link ?? null,
          shipmentId: ev.shipmentId ?? null,
        });
        inAppUsers.push(u.id);
      }
      const text = `${spec.title}${spec.body ? `\n\n${spec.body}` : ''}${spec.link ? `\n\nOpen: ${link(spec.link)}` : ''}`;
      if (p.email) await queueMessage('email', u.email, `[Softlink] ${spec.title}`, `${text}\n\nYou can change which emails you get in Settings → Notifications.`, u.id, `${ev.id}:${u.id}:email`);
      if (u.phone && p.sms && (spec.severity === 'critical' || spec.severity === 'warning')) await queueMessage('sms', u.phone, '', spec.title, u.id, `${ev.id}:${u.id}:sms`);
      if (u.phone && p.whatsapp && (spec.severity === 'critical' || spec.severity === 'warning')) await queueMessage('whatsapp', u.phone, '', text, u.id, `${ev.id}:${u.id}:wa`);
    }
    emitToUsers(inAppUsers, 'notification', { title: spec.title, body: spec.body, link: spec.link, severity: spec.severity ?? 'info' });
  }
}

/** Realtime invalidation: tell every company involved which data changed. */
export async function broadcast(ev: DomainEvent) {
  const orgs = new Set<string>(ev.orgIds ?? []);
  if (ev.actor.orgId) orgs.add(ev.actor.orgId);
  if (ev.shipmentId) {
    const rows = await db().select({ orgId: shipmentParties.orgId }).from(shipmentParties).where(and(eq(shipmentParties.shipmentId, ev.shipmentId), eq(shipmentParties.status, 'active')));
    rows.forEach((r) => orgs.add(r.orgId));
  }
  emitToOrgs(orgs, 'changed', { type: ev.type, entity: ev.entity, entityId: ev.entityId, shipmentId: ev.shipmentId ?? null });
}

export function registerNotificationListeners() {
  subscribe(dispatch);
  subscribe(broadcast);
}

export async function listNotifications(actor: Actor, opts: { unread?: boolean; limit?: number } = {}) {
  const rows = await db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, actor.userId!), opts.unread ? isNull(notifications.readAt) : undefined))
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(opts.limit ?? 50, 200));
  const [{ n }] = (await db().select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, actor.userId!), isNull(notifications.readAt)))) as [{ n: number }];
  return { items: rows, unread: n };
}

export async function markRead(actor: Actor, ids: string[] | 'all') {
  await db()
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, actor.userId!), isNull(notifications.readAt), ids === 'all' ? undefined : inArray(notifications.id, ids.length ? ids : ['-'])));
  return { ok: true };
}

export async function getPrefs(actor: Actor) {
  const [u] = await db().select({ prefs: users.notificationPrefs, phone: users.phone }).from(users).where(eq(users.id, actor.userId!));
  return { prefs: { ...defaultPrefs(), ...(u?.prefs ?? {}) }, types: NOTIFICATION_TYPES, hasPhone: !!u?.phone };
}

export async function setPrefs(actor: Actor, prefs: Record<string, { inApp: boolean; email: boolean; sms: boolean; whatsapp: boolean }>) {
  const valid = new Set(NOTIFICATION_TYPES.map((t) => t.id));
  const clean = Object.fromEntries(Object.entries(prefs).filter(([k]) => valid.has(k as NotificationType)));
  const current = await getPrefs(actor);
  await db().update(users).set({ notificationPrefs: { ...current.prefs, ...clean } }).where(eq(users.id, actor.userId!));
  return getPrefs(actor);
}
