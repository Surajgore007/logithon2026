import { and, desc, eq, isNull } from 'drizzle-orm';
import { db, tx } from '../../db/client';
import { auditLog, consents, dataRequests, notifications, organizations, sessions, users } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';

/**
 * DPDP Act 2023 support for individuals (data principals):
 *  - see and download the personal data Softlink holds about them,
 *  - withdraw optional consents,
 *  - ask for erasure. Erasure anonymises the person (name, email, phone, MFA, sessions) and keeps
 *    business records (shipments, documents, audit entries) that the company must retain under
 *    customs/GST record-keeping rules – see DECISIONS.md (D-18). An admin completes the request.
 */
export async function myData(actor: Actor) {
  const [u] = await db().select().from(users).where(eq(users.id, actor.userId!));
  if (!u) throw notFound('User');
  const [org] = await db().select({ name: organizations.name }).from(organizations).where(eq(organizations.id, u.orgId));
  return {
    exportedAt: new Date().toISOString(),
    profile: { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, company: org?.name, locale: u.locale, timezone: u.timezone, emailVerifiedAt: u.emailVerifiedAt, mfaEnabled: u.mfaEnabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt },
    notificationPrefs: u.notificationPrefs,
    consents: await db().select().from(consents).where(eq(consents.userId, u.id)),
    sessions: await db().select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt, revokedAt: sessions.revokedAt, userAgent: sessions.userAgent, ip: sessions.ip }).from(sessions).where(eq(sessions.userId, u.id)).orderBy(desc(sessions.createdAt)).limit(100),
    activity: await db().select({ at: auditLog.at, action: auditLog.action, summary: auditLog.summary }).from(auditLog).where(eq(auditLog.actorUserId, u.id)).orderBy(desc(auditLog.at)).limit(1000),
    notifications: await db().select({ title: notifications.title, createdAt: notifications.createdAt }).from(notifications).where(eq(notifications.userId, u.id)).orderBy(desc(notifications.createdAt)).limit(500),
    requests: await db().select().from(dataRequests).where(eq(dataRequests.userId, u.id)),
  };
}

export async function listConsents(actor: Actor) {
  return db().select().from(consents).where(eq(consents.userId, actor.userId!)).orderBy(desc(consents.grantedAt));
}

export async function setMarketingConsent(actor: Actor, granted: boolean) {
  return tx(async () => {
    const [current] = await db().select().from(consents).where(and(eq(consents.userId, actor.userId!), eq(consents.purpose, 'marketing'), isNull(consents.withdrawnAt)));
    if (granted && !current) await db().insert(consents).values({ id: newId('cns'), userId: actor.userId!, purpose: 'marketing', version: '2026-12' });
    if (!granted && current) await db().update(consents).set({ withdrawnAt: new Date() }).where(eq(consents.id, current.id));
    await publish({ type: 'consent.changed', actor, entity: 'user', entityId: actor.userId!, summary: `${granted ? 'Gave' : 'Withdrew'} consent for product updates` });
    return { ok: true, marketing: granted };
  });
}

export async function requestDeletion(actor: Actor, note?: string | null) {
  const [open] = await db().select().from(dataRequests).where(and(eq(dataRequests.userId, actor.userId!), eq(dataRequests.kind, 'delete'), eq(dataRequests.status, 'pending')));
  if (open) throw conflict('You already asked for deletion – we will email you when it is done');
  const [u] = await db().select().from(users).where(eq(users.id, actor.userId!));
  if (u?.role === 'owner') {
    const others = await db().select({ id: users.id }).from(users).where(and(eq(users.orgId, u.orgId), eq(users.role, 'owner'), eq(users.status, 'active')));
    if (others.length <= 1) throw badRequest('You are the only owner of your company. Make someone else an owner first, or ask support to close the company account.');
  }
  const [r] = await db().insert(dataRequests).values({ id: newId('dsr'), userId: actor.userId!, kind: 'delete', note: note ?? null }).returning();
  await publish({ type: 'privacy.delete_requested', actor, entity: 'user', entityId: actor.userId!, summary: 'Asked for their personal data to be erased' });
  return r!;
}

/** Admin completes an erasure: anonymise the person, keep business records. */
export async function completeDeletion(admin: Actor, requestId: string) {
  return tx(async () => {
    const [r] = await db().select().from(dataRequests).where(eq(dataRequests.id, requestId)).for('update');
    if (!r || r.kind !== 'delete') throw notFound('Request');
    if (r.status !== 'pending') throw conflict('Already processed');
    const anon = `deleted-${r.userId.slice(-8)}@erased.invalid`;
    await db()
      .update(users)
      .set({ name: 'Deleted user', email: anon, phone: null, passwordHash: null, mfaSecret: null, mfaEnabled: false, status: 'deleted', notificationPrefs: null, updatedAt: new Date() })
      .where(eq(users.id, r.userId));
    await db().update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, r.userId));
    await db().delete(notifications).where(eq(notifications.userId, r.userId));
    await db().update(auditLog).set({ actorLabel: 'Deleted user', ip: null }).where(eq(auditLog.actorUserId, r.userId));
    await db().update(dataRequests).set({ status: 'completed', processedAt: new Date(), processedBy: admin.userId }).where(eq(dataRequests.id, r.id));
    await publish({ type: 'privacy.deleted', actor: admin, entity: 'user', entityId: r.userId, summary: 'Erased personal data of a user (business records kept)' });
    return { ok: true };
  });
}
