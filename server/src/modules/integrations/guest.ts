import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { TaskStatus, modeLabel, portName, type TaskStatus as TStatus } from '@softlink/shared';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { milestones, organizations, shareLinks, shipmentHistory, shipments, tasks } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { postSystemMessage } from '../messaging/service';
import { getAccess, requireActive, requireExporter } from '../shipments/access';
import { transitionTask } from '../tasks/service';

/**
 * Expiring no-login links:
 *  - task link: a truck driver (or any offline partner staff) opens it on a phone to accept, start,
 *    finish or report a problem on ONE task, add a note and upload photos. Created by the task's
 *    assignee or the exporter. Actions are recorded as "<label> (via <company>)".
 *  - buyer link: a read-only tracking page for the overseas buyer – milestones and dates only,
 *    no prices, no documents.
 * Tokens are random 256-bit values stored as SHA-256 hashes; links can be revoked at any time.
 */
export async function createTaskLink(actor: Actor, taskId: string, input: { expiresInHours: number; label?: string | null }) {
  const [t] = await db().select().from(tasks).where(eq(tasks.id, taskId));
  if (!t) throw notFound('Task');
  const a = await getAccess(actor, t.shipmentId);
  requireActive(a);
  if (!a.isExporter && actor.orgId !== t.assigneeOrgId) throw forbidden('Only the assigned company or the exporter can share this task');
  if (t.status === 'done' || t.status === 'cancelled') throw badRequest('This task is already closed');
  return issue(actor, 'task', t.id, t.shipmentId, input.expiresInHours, input.label ?? 'Driver');
}

export async function createBuyerLink(actor: Actor, shipmentId: string, input: { expiresInHours: number; label?: string | null }) {
  const a = await getAccess(actor, shipmentId);
  requireExporter(a);
  return issue(actor, 'buyer', shipmentId, shipmentId, input.expiresInHours, input.label ?? a.shipment.buyerName);
}

async function issue(actor: Actor, kind: 'task' | 'buyer', targetId: string, shipmentId: string, hours: number, label: string) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  const [l] = await db().insert(shareLinks).values({ id: newId('lnk'), kind, targetId, shipmentId, tokenHash: sha256(token), label, createdBy: actor.userId ?? 'api', createdByOrgId: actor.orgId!, expiresAt }).returning();
  await publish({ type: 'link.created', actor, entity: kind, entityId: targetId, shipmentId, summary: `Created a ${hours}h no-login ${kind === 'task' ? 'task' : 'buyer tracking'} link for ${label}` });
  return { id: l!.id, url: `${config.publicUrl}/${kind === 'task' ? 'g' : 'track'}/${token}`, expiresAt, label };
}

export async function listLinks(actor: Actor, shipmentId: string) {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const rows = await db().select().from(shareLinks).where(and(eq(shareLinks.shipmentId, shipmentId), eq(shareLinks.createdByOrgId, actor.orgId!))).orderBy(desc(shareLinks.createdAt));
  return rows.map(({ tokenHash: _t, ...r }) => ({ ...r, active: !r.revokedAt && r.expiresAt > new Date() }));
}

export async function revokeLink(actor: Actor, id: string) {
  const [l] = await db().select().from(shareLinks).where(eq(shareLinks.id, id));
  if (!l || l.createdByOrgId !== actor.orgId) throw notFound('Link');
  await db().update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, id));
  await publish({ type: 'link.revoked', actor, entity: l.kind, entityId: l.targetId, shipmentId: l.shipmentId, summary: `Revoked the no-login link for ${l.label ?? l.kind}` });
  return { ok: true };
}

/** Resolve a token into a guest Actor (or throw 410 for expired/revoked links). */
export async function guestActor(token: string, ip?: string): Promise<Actor> {
  const [l] = await db().select().from(shareLinks).where(and(eq(shareLinks.tokenHash, sha256(token)), isNull(shareLinks.revokedAt), gt(shareLinks.expiresAt, new Date())));
  if (!l || (l.kind !== 'task' && l.kind !== 'buyer')) throw new AppError(410, 'link_expired', 'This link has expired or was switched off. Ask the sender for a new one.');
  const [org] = await db().select({ name: organizations.name, kind: organizations.kind }).from(organizations).where(eq(organizations.id, l.createdByOrgId));
  await db().update(shareLinks).set({ useCount: l.useCount + 1, lastUsedAt: new Date() }).where(eq(shareLinks.id, l.id));
  return {
    kind: 'guest',
    source: 'guest',
    userId: null,
    userName: l.label ?? 'Guest',
    orgId: l.createdByOrgId,
    orgName: org?.name ?? '',
    orgKind: (org?.kind as never) ?? null,
    orgRole: null,
    isPlatformAdmin: false,
    guest: { linkId: l.id, kind: l.kind, targetId: l.targetId, shipmentId: l.shipmentId, label: l.label },
    ip,
  };
}

export async function guestView(actor: Actor) {
  const g = actor.guest!;
  const [s] = await db().select().from(shipments).where(eq(shipments.id, g.shipmentId));
  if (!s) throw notFound('Shipment');
  const ms = await db().select().from(milestones).where(eq(milestones.shipmentId, s.id)).orderBy(asc(milestones.seq));
  const route = { origin: `${s.originCity} (${portName(s.originPort)})`, destination: [s.destCity, s.destPort, s.destCountry].filter(Boolean).join(', ') };
  if (g.kind === 'buyer') {
    return {
      kind: 'buyer' as const,
      shipment: { ref: s.ref, title: s.title, status: s.status, mode: modeLabel(s.mode), ...route, etd: s.etd, eta: s.eta, vesselOrFlight: s.vesselOrFlight, blNo: s.blNo, containerNos: s.containerNos, exporter: actor.orgName },
      milestones: ms.filter((m) => m.status !== 'skipped').map((m) => ({ label: m.label, status: m.status, plannedAt: m.plannedAt, actualAt: m.actualAt, location: m.location })),
      label: g.label,
    };
  }
  const [t] = await db().select().from(tasks).where(eq(tasks.id, g.targetId));
  if (!t) throw notFound('Task');
  const next = TaskStatus.next(t.status as TStatus);
  return {
    kind: 'task' as const,
    task: { id: t.id, title: t.title, description: t.description, status: t.status, dueAt: t.dueAt, blockedReason: t.blockedReason },
    shipment: { ref: s.ref, title: s.title, mode: modeLabel(s.mode), ...route, pickupAddress: s.pickupAddress, packages: s.packages, packageType: s.packageType, grossWeightKg: s.grossWeightKg, containerNos: s.containerNos, vehicleNo: s.vehicleNo, cargoReadyDate: s.cargoReadyDate },
    actions: {
      accept: t.status === 'assigned',
      start: t.status === 'assigned' || next.includes('in_progress'),
      done: !['done', 'cancelled', 'declined'].includes(t.status),
      blocked: next.includes('blocked') || t.status === 'assigned',
    },
    company: actor.orgName,
    label: g.label,
  };
}

/** One tap on the phone may need several state steps (e.g. "done" on a not-yet-accepted task). */
export async function guestUpdate(actor: Actor, input: { action: 'accept' | 'start' | 'done' | 'blocked' | 'note'; note?: string | null; location?: string | null; vehicleNo?: string | null }) {
  const g = actor.guest!;
  if (g.kind !== 'task') throw forbidden('This link is read-only');
  return tx(async () => {
    const [t] = await db().select().from(tasks).where(eq(tasks.id, g.targetId));
    if (!t) throw notFound('Task');
    if (input.vehicleNo) {
      const [s] = await db().select().from(shipments).where(eq(shipments.id, t.shipmentId)).for('update');
      if (s && s.vehicleNo !== input.vehicleNo) {
        await db().update(shipments).set({ vehicleNo: input.vehicleNo.toUpperCase(), version: s.version + 1, updatedAt: new Date() }).where(eq(shipments.id, s.id));
        await db().insert(shipmentHistory).values({ id: newId('shh'), shipmentId: s.id, version: s.version + 1, changes: { vehicleNo: [s.vehicleNo, input.vehicleNo.toUpperCase()] }, source: 'guest', actorOrgId: actor.orgId });
      }
    }
    const path: Record<string, TStatus[]> = {
      accept: ['accepted'],
      start: t.status === 'assigned' ? ['accepted', 'in_progress'] : t.status === 'blocked' || t.status === 'accepted' ? ['in_progress'] : [],
      done: t.status === 'assigned' ? ['accepted', 'done'] : t.status === 'blocked' ? ['in_progress', 'done'] : ['done'],
      blocked: t.status === 'assigned' ? ['accepted', 'blocked'] : ['blocked'],
      note: [],
    };
    if (input.action === 'blocked' && !input.note) throw badRequest('Say what the problem is');
    for (const to of path[input.action]!) {
      const cur = (await db().select({ status: tasks.status }).from(tasks).where(eq(tasks.id, t.id)))[0]!.status;
      if (cur === to) continue;
      await transitionTask(actor, t.id, { to, reason: to === 'blocked' ? input.note : null });
    }
    const where = input.location ? ` at ${input.location}` : '';
    const msg = input.action === 'note' ? input.note : input.note ? `${input.note}${where}` : input.location ? `Location: ${input.location}` : null;
    if (msg || input.vehicleNo) await postSystemMessage(t.shipmentId, `${g.label ?? 'Driver'} (${actor.orgName}) on "${t.title}": ${[msg, input.vehicleNo ? `vehicle ${input.vehicleNo.toUpperCase()}` : null].filter(Boolean).join(' · ')}`);
    return guestView(actor);
  });
}
