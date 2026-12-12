import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { ExceptionStatus, exceptionTypeLabel, type ExceptionStatus as XStatus } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { exceptionEvents, exceptions, shipmentParties, shipments } from '../../db/schema';
import { SYSTEM, type Actor } from '../../lib/actor';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { getAccess, requireActive } from '../shipments/access';
import { activeOrgIds, getShipment, orgNames } from '../shipments/repository';

type ExcRow = typeof exceptions.$inferSelect;

const notifySeverity = (s: string) => (s === 'critical' ? 'critical' : s === 'high' ? 'warning' : 'info') as 'critical' | 'warning' | 'info';

async function logEvent(exceptionId: string, actor: Actor, action: string, note?: string | null) {
  await db().insert(exceptionEvents).values({ id: newId('exe'), exceptionId, action, note: note ?? null, actorUserId: actor.userId, actorOrgId: actor.orgId });
}

export interface ExceptionInput {
  shipmentId: string;
  type: string;
  severity: string;
  title: string;
  description?: string | null;
  ownerOrgId?: string | null;
}

/** A person (or partner system) reports a problem on a shipment. */
export async function raiseException(actor: Actor, input: ExceptionInput) {
  return tx(async () => {
    const a = await getAccess(actor, input.shipmentId);
    if (!actor.guest) requireActive(a);
    const owner = input.ownerOrgId ?? a.shipment.exporterOrgId;
    const members = await activeOrgIds(input.shipmentId);
    if (!members.includes(owner)) throw badRequest('The owner must be a company working on this shipment');
    const [x] = await db()
      .insert(exceptions)
      .values({
        id: newId('exc'),
        shipmentId: input.shipmentId,
        type: input.type,
        severity: input.severity,
        title: input.title,
        description: input.description ?? null,
        ownerOrgId: owner,
        source: 'user',
        raisedByOrgId: actor.orgId,
        raisedByUserId: actor.userId,
      })
      .returning();
    await logEvent(x!.id, actor, 'raised', input.description);
    await announce(actor, x!, a.shipment.ref, 'raised');
    return x!;
  });
}

async function announce(actor: Actor, x: ExcRow, ref: string, verb: 'raised' | 'escalated') {
  const s = (await getShipment(x.shipmentId))!;
  const targets = [...new Set([s.exporterOrgId, x.ownerOrgId].filter(Boolean) as string[])];
  await publish({
    type: verb === 'raised' ? 'exception.raised' : 'exception.escalated',
    actor,
    entity: 'exception',
    entityId: x.id,
    shipmentId: x.shipmentId,
    summary: `${verb === 'raised' ? 'Raised' : 'Escalated'} ${exceptionTypeLabel(x.type).toLowerCase()} (${x.severity}): ${x.title}`,
    data: { ref, type: x.type, severity: x.severity, exceptionId: x.id },
    notify: [{ orgIds: targets, type: 'exception', title: `${x.severity === 'critical' ? 'Critical: ' : ''}${x.title} (${ref})`, body: x.description ?? undefined, link: `/shipments/${x.shipmentId}?tab=exceptions`, severity: notifySeverity(x.severity), includeActor: actor.kind === 'system' }],
  });
}

/**
 * Raised by the platform (scheduler, mismatch check, deadlock detector). One open exception per
 * dedupe key: repeated detection updates it rather than creating noise.
 */
export async function raiseSystemException(input: ExceptionInput & { dedupeKey: string; related?: Record<string, string> }) {
  return tx(async () => {
    const [existing] = await db().select().from(exceptions).where(eq(exceptions.dedupeKey, input.dedupeKey)).for('update');
    if (existing && (existing.status === 'open' || existing.status === 'acknowledged')) {
      if (existing.description !== (input.description ?? null) || existing.title !== input.title || existing.severity !== input.severity) {
        await db().update(exceptions).set({ title: input.title, description: input.description ?? null, severity: input.severity, updatedAt: new Date() }).where(eq(exceptions.id, existing.id));
        await logEvent(existing.id, SYSTEM, 'updated', input.description);
      }
      return { exception: existing, created: false };
    }
    if (existing?.status === 'resolved') {
      ExceptionStatus.assert('resolved', 'open');
      await db().update(exceptions).set({ status: 'open', title: input.title, description: input.description ?? null, severity: input.severity, resolvedAt: null, updatedAt: new Date() }).where(eq(exceptions.id, existing.id));
      await logEvent(existing.id, SYSTEM, 'reopened', 'The problem was detected again');
      const s = (await getShipment(input.shipmentId))!;
      await announce(SYSTEM, { ...existing, title: input.title, severity: input.severity }, s.ref, 'raised');
      return { exception: existing, created: false };
    }
    if (existing?.status === 'closed') await db().update(exceptions).set({ dedupeKey: null }).where(eq(exceptions.id, existing.id));
    const [x] = await db()
      .insert(exceptions)
      .values({
        id: newId('exc'),
        shipmentId: input.shipmentId,
        type: input.type,
        severity: input.severity,
        title: input.title,
        description: input.description ?? null,
        ownerOrgId: input.ownerOrgId ?? null,
        source: 'system',
        dedupeKey: input.dedupeKey,
        related: input.related ?? null,
      })
      .returning();
    await logEvent(x!.id, SYSTEM, 'raised', input.description);
    const s = (await getShipment(input.shipmentId))!;
    await announce(SYSTEM, x!, s.ref, 'raised');
    return { exception: x!, created: true };
  });
}

/** Auto-resolve a system exception when its condition clears (e.g. the missing document arrives). */
export async function resolveSystemException(dedupeKey: string, actor: Actor, note: string) {
  const [x] = await db().select().from(exceptions).where(eq(exceptions.dedupeKey, dedupeKey));
  if (!x || (x.status !== 'open' && x.status !== 'acknowledged')) return false;
  await db().update(exceptions).set({ status: 'resolved', resolvedAt: new Date(), updatedAt: new Date() }).where(eq(exceptions.id, x.id));
  await logEvent(x.id, actor.kind === 'system' ? SYSTEM : actor, 'resolved', note);
  await publish({ type: 'exception.resolved', actor, entity: 'exception', entityId: x.id, shipmentId: x.shipmentId, summary: `Resolved: ${x.title} – ${note}`, data: { type: x.type, exceptionId: x.id } });
  return true;
}

function serialize(x: ExcRow, names: Map<string, string>) {
  return { ...x, typeLabel: exceptionTypeLabel(x.type), ownerOrgName: x.ownerOrgId ? names.get(x.ownerOrgId) ?? null : null, raisedByOrgName: x.raisedByOrgId ? names.get(x.raisedByOrgId) ?? null : null };
}

/** Exceptions on one shipment, or – without shipmentId – on every shipment the company works on. */
export async function listExceptions(actor: Actor, f: { shipmentId?: string; status?: 'open' | 'all' } = {}) {
  let shipmentIds: string[];
  if (f.shipmentId) {
    const a = await getAccess(actor, f.shipmentId);
    requireActive(a);
    shipmentIds = [f.shipmentId];
  } else {
    if (!actor.orgId) return [];
    const own = await db().select({ id: shipments.id }).from(shipments).where(eq(shipments.exporterOrgId, actor.orgId));
    const party = await db().select({ id: shipmentParties.shipmentId }).from(shipmentParties).where(and(eq(shipmentParties.orgId, actor.orgId), eq(shipmentParties.status, 'active')));
    shipmentIds = [...new Set([...own, ...party].map((r) => r.id))];
  }
  if (!shipmentIds.length) return [];
  const where = [inArray(exceptions.shipmentId, shipmentIds)];
  if (f.status !== 'all') where.push(inArray(exceptions.status, ['open', 'acknowledged']));
  const rows = await db()
    .select({ x: exceptions, ref: shipments.ref, shipmentTitle: shipments.title })
    .from(exceptions)
    .innerJoin(shipments, eq(shipments.id, exceptions.shipmentId))
    .where(and(...where))
    .orderBy(sql`case ${exceptions.severity} when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`, desc(exceptions.createdAt))
    .limit(300);
  const names = await orgNames(rows.flatMap((r) => [r.x.ownerOrgId, r.x.raisedByOrgId].filter(Boolean) as string[]));
  return rows.map((r) => ({ ...serialize(r.x, names), ref: r.ref, shipmentTitle: r.shipmentTitle, mine: r.x.ownerOrgId === actor.orgId }));
}

export async function getException(actor: Actor, id: string) {
  const [x] = await db().select().from(exceptions).where(eq(exceptions.id, id));
  if (!x) throw notFound('Exception');
  const a = await getAccess(actor, x.shipmentId);
  requireActive(a);
  const events = await db().select().from(exceptionEvents).where(eq(exceptionEvents.exceptionId, id)).orderBy(exceptionEvents.createdAt);
  const names = await orgNames([x.ownerOrgId, x.raisedByOrgId, ...events.map((e) => e.actorOrgId)].filter(Boolean) as string[]);
  return {
    ...serialize(x, names),
    ref: a.shipment.ref,
    events: events.map((e) => ({ ...e, actorOrgName: e.actorOrgId ? names.get(e.actorOrgId) ?? null : 'Softlink' })),
    canManage: canManage(a.isExporter, actor, x),
    nextStatuses: ExceptionStatus.next(x.status as XStatus),
  };
}

const canManage = (isExporter: boolean, actor: Actor, x: ExcRow) => isExporter || (!!actor.orgId && (actor.orgId === x.ownerOrgId || actor.orgId === x.raisedByOrgId));

export async function transitionException(actor: Actor, id: string, to: XStatus, note?: string | null) {
  return tx(async () => {
    const [x] = await db().select().from(exceptions).where(eq(exceptions.id, id)).for('update');
    if (!x) throw notFound('Exception');
    const a = await getAccess(actor, x.shipmentId);
    requireActive(a);
    if (!canManage(a.isExporter, actor, x)) throw forbidden('Only the exporter, the owner or the company that raised it can change this exception');
    if (x.status === to) return { ok: true, unchanged: true };
    ExceptionStatus.assert(x.status as XStatus, to);
    if (to === 'resolved' && !note) throw badRequest('Write how it was resolved – it goes into the resolution log');
    if (to === 'closed' && !a.isExporter) throw forbidden('Only the exporter closes exceptions');
    await db()
      .update(exceptions)
      .set({ status: to, resolvedAt: to === 'resolved' ? new Date() : to === 'open' ? null : x.resolvedAt, updatedAt: new Date() })
      .where(eq(exceptions.id, id));
    await logEvent(id, actor, to, note);
    const targets = [...new Set([a.shipment.exporterOrgId, x.ownerOrgId, x.raisedByOrgId].filter(Boolean) as string[])];
    await publish({
      type: to === 'resolved' ? 'exception.resolved' : 'exception.updated',
      actor,
      entity: 'exception',
      entityId: id,
      shipmentId: x.shipmentId,
      summary: `${to === 'acknowledged' ? 'Acknowledged' : to === 'resolved' ? 'Resolved' : to === 'open' ? 'Reopened' : 'Closed'}: ${x.title}${note ? ` – ${note}` : ''}`,
      data: { ref: a.shipment.ref, type: x.type, exceptionId: id, status: to },
      notify: to === 'closed' ? [] : [{ orgIds: targets, type: 'exception', title: `${x.title}: ${to} by ${actor.orgName}`, body: note ?? undefined, link: `/shipments/${x.shipmentId}?tab=exceptions`, severity: to === 'resolved' ? 'success' : 'info' }],
    });
    return { ok: true };
  });
}

export async function addExceptionNote(actor: Actor, id: string, note: string) {
  const [x] = await db().select().from(exceptions).where(eq(exceptions.id, id));
  if (!x) throw notFound('Exception');
  const a = await getAccess(actor, x.shipmentId);
  requireActive(a);
  await logEvent(id, actor, 'note', note);
  await db().update(exceptions).set({ updatedAt: new Date() }).where(eq(exceptions.id, id));
  await publish({ type: 'exception.note', actor, entity: 'exception', entityId: id, shipmentId: x.shipmentId, summary: `Note on "${x.title}": ${note.slice(0, 120)}`, audit: true });
  return { ok: true };
}

export async function assignException(actor: Actor, id: string, ownerOrgId: string) {
  return tx(async () => {
    const [x] = await db().select().from(exceptions).where(eq(exceptions.id, id)).for('update');
    if (!x) throw notFound('Exception');
    const a = await getAccess(actor, x.shipmentId);
    if (!a.isExporter) throw forbidden('Only the exporter assigns exception owners');
    const members = await activeOrgIds(x.shipmentId);
    if (!members.includes(ownerOrgId)) throw badRequest('The owner must be a company working on this shipment');
    await db().update(exceptions).set({ ownerOrgId, updatedAt: new Date() }).where(eq(exceptions.id, id));
    const names = await orgNames([ownerOrgId]);
    await logEvent(id, actor, 'assigned', `Owner: ${names.get(ownerOrgId)}`);
    await publish({
      type: 'exception.assigned',
      actor,
      entity: 'exception',
      entityId: id,
      shipmentId: x.shipmentId,
      summary: `Assigned "${x.title}" to ${names.get(ownerOrgId)}`,
      notify: [{ orgIds: [ownerOrgId], type: 'exception', title: `You now own: ${x.title} (${a.shipment.ref})`, link: `/shipments/${x.shipmentId}?tab=exceptions`, severity: notifySeverity(x.severity) }],
    });
    return { ok: true };
  });
}

/** Scheduler: unacknowledged high/critical exceptions escalate (level 1 after 4h, level 2 after 24h). */
export async function escalateStale(now = new Date()) {
  const rows = await db()
    .select()
    .from(exceptions)
    .where(and(eq(exceptions.status, 'open'), inArray(exceptions.severity, ['high', 'critical']), or(eq(exceptions.escalationLevel, 0), eq(exceptions.escalationLevel, 1))));
  let n = 0;
  for (const x of rows) {
    const ageH = (now.getTime() - x.createdAt.getTime()) / 3600_000;
    const level = ageH >= 24 ? 2 : ageH >= 4 ? 1 : 0;
    if (level <= x.escalationLevel) continue;
    await tx(async () => {
      await db().update(exceptions).set({ escalationLevel: level, updatedAt: now }).where(eq(exceptions.id, x.id));
      await logEvent(x.id, SYSTEM, 'escalated', `Not acknowledged after ${level === 1 ? '4' : '24'} hours – escalation level ${level}`);
      const s = (await getShipment(x.shipmentId))!;
      await announce(SYSTEM, { ...x, title: `Still unacknowledged: ${x.title}`, severity: level === 2 ? 'critical' : x.severity }, s.ref, 'escalated');
    });
    n++;
  }
  return n;
}
