import { and, eq, inArray } from 'drizzle-orm';
import { MilestoneStatus, OPEN_TASK, isStatusMilestone, roleLabel, type MilestoneStatus as MStatus } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { cutoffs, milestones, organizations, promises, shipmentParties, tasks } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { publish } from '../../platform/events';
import { postSystemMessage } from '../messaging/service';
import { getAccess, requireActive } from './access';
import { deriveStatus } from './plan';
import { orgsForRole } from './repository';

export interface MilestoneUpdate {
  status: MStatus;
  actualAt?: string | null;
  note?: string | null;
  location?: string | null;
  reason?: string | null;
}

/**
 * Update a milestone. Rules:
 *  - the owner role's partner(s) or the exporter may update it (the exporter acting for an
 *    offline partner is recorded as such in the audit log);
 *  - transitions follow the milestone state machine;
 *  - `done` requires every prerequisite milestone done or skipped (export order);
 *  - `skipped` only for buyer-side milestones, and only by the exporter;
 *  - linked open tasks, commitments and cutoffs are settled in the same transaction.
 */
export async function updateMilestone(actor: Actor, milestoneId: string, input: MilestoneUpdate) {
  return tx(async () => {
    const [m] = await db().select().from(milestones).where(eq(milestones.id, milestoneId)).for('update');
    if (!m) throw notFound('Milestone');
    const a = await getAccess(actor, m.shipmentId);
    if (actor.kind !== 'system') requireActive(a);
    const s = a.shipment;
    if (['cancelled', 'closed'].includes(s.status)) throw conflict(`This shipment is ${s.status}`);
    const isOwner = a.roles.includes(m.ownerRole);
    if (!a.isExporter && !isOwner && actor.kind !== 'system') throw forbidden(`Only the ${roleLabel(m.ownerRole)} or the exporter can update "${m.label}"`);
    if (input.status === m.status && !input.note && !input.location) return m;
    if (input.status !== m.status) MilestoneStatus.assert(m.status as MStatus, input.status);
    if (input.status === 'skipped') {
      if (!a.isExporter) throw forbidden('Only the exporter can skip a step');
      if (isStatusMilestone(m)) throw badRequest(`"${m.label}" sets the shipment status, so it cannot be skipped – mark it done when it happens, even if the buyer arranged it`);
      if (m.responsibility !== 'buyer' && !input.reason) throw badRequest('Give a reason for skipping a step that is your responsibility');
    }
    if (m.status === 'done' && input.status === 'in_progress') {
      if (!a.isExporter) throw forbidden('Only the exporter can re-open a completed step');
      if (!input.reason) throw badRequest('Give a reason for re-opening this step');
    }
    if (input.status === 'blocked' && !input.reason) throw badRequest('Say what is blocking this step');

    const all = await db().select().from(milestones).where(eq(milestones.shipmentId, m.shipmentId));
    let actualAt: Date | null = m.actualAt;
    if (input.status === 'done') {
      const missing = m.after
        .map((code) => all.find((x) => x.code === code))
        .filter((x): x is NonNullable<typeof x> => !!x && x.status !== 'done' && x.status !== 'skipped');
      if (missing.length)
        throw conflict(`"${m.label}" cannot be completed before: ${missing.map((x) => x.label).join(', ')}`, { blockedBy: missing.map((x) => x.code) });
      actualAt = input.actualAt ? new Date(input.actualAt) : new Date();
      if (actualAt.getTime() > Date.now() + 60 * 60_000) throw badRequest('The completion time cannot be in the future');
      const latestPrereq = Math.max(0, ...m.after.map((c) => all.find((x) => x.code === c)?.actualAt?.getTime() ?? 0));
      if (latestPrereq && actualAt.getTime() < latestPrereq - 60_000) throw badRequest('The completion time is earlier than a step it depends on');
    }
    if (input.status === 'pending' || (m.status === 'done' && input.status === 'in_progress')) actualAt = null;
    // a later milestone that is already done blocks re-opening this one
    if (m.status === 'done' && input.status !== 'done') {
      const dependents = all.filter((x) => x.after.includes(m.code) && x.status === 'done');
      if (dependents.length) throw conflict(`Re-open ${dependents.map((d) => `"${d.label}"`).join(', ')} first`);
    }

    await db()
      .update(milestones)
      .set({
        status: input.status,
        actualAt,
        note: input.note ?? m.note,
        location: input.location ?? m.location,
        blockedReason: input.status === 'blocked' ? input.reason ?? null : null,
        updatedBy: actor.userId ?? actor.guest?.linkId ?? null,
        updatedAt: new Date(),
      })
      .where(eq(milestones.id, m.id));

    const notifyOrgs: string[] = [];
    if (input.status === 'done') {
      // Settle linked tasks (task ↔ milestone are completed together).
      const linked = await db().select().from(tasks).where(and(eq(tasks.milestoneId, m.id), inArray(tasks.status, OPEN_TASK)));
      for (const t of linked) {
        await db().update(tasks).set({ status: 'done', completedAt: actualAt, acceptedAt: t.acceptedAt ?? actualAt, lastActivityAt: new Date(), version: t.version + 1 }).where(eq(tasks.id, t.id));
        await settlePromisesForTask(t.id, actualAt!);
      }
      await settlePromisesForMilestone(m.id, actualAt!);
      if (m.satisfiesCutoff) {
        await db()
          .update(cutoffs)
          .set({ status: 'met', metAt: actualAt })
          .where(and(eq(cutoffs.shipmentId, m.shipmentId), eq(cutoffs.kind, m.satisfiesCutoff), inArray(cutoffs.status, ['open', 'missed'])));
      }
      // Tell the owners of steps that are now unblocked – not every partner (avoids alert fatigue).
      const unblocked = all.filter(
        (x) => x.status === 'pending' && x.after.includes(m.code) && x.after.every((c) => c === m.code || ['done', 'skipped'].includes(all.find((y) => y.code === c)?.status ?? '')),
      );
      for (const u of unblocked) notifyOrgs.push(...(u.ownerRole === 'exporter' ? [s.exporterOrgId] : await orgsForRole(s.id, u.ownerRole)));
      await postSystemMessage(s.id, `✓ ${m.label}${input.location ? ` at ${input.location}` : ''} – ${actor.kind === 'guest' ? actor.guest?.label ?? 'via link' : actor.orgName}`);
    }
    if (input.status === 'blocked') {
      notifyOrgs.push(s.exporterOrgId);
      await postSystemMessage(s.id, `⚠ ${m.label} is blocked: ${input.reason}`);
    }
    if (!a.isExporter) notifyOrgs.push(s.exporterOrgId);

    const statusChange = await deriveStatus(s.id);
    if (statusChange?.to === 'delivered') await onDelivered(s.id);

    await publish({
      type: 'milestone.updated',
      actor,
      entity: 'milestone',
      entityId: m.id,
      shipmentId: s.id,
      summary: `${m.label}: ${m.status.replace('_', ' ')} → ${input.status.replace('_', ' ')}${a.isExporter && !isOwner && m.ownerRole !== 'exporter' ? ` (updated by exporter for the ${roleLabel(m.ownerRole)})` : ''}`,
      data: { ref: s.ref, milestone: m.code, status: input.status, actualAt: actualAt?.toISOString() ?? null, location: input.location ?? null },
      notify: [
        {
          orgIds: [...new Set(notifyOrgs)].filter((o) => o !== actor.orgId),
          type: 'milestone',
          title: `${s.ref}: ${m.label} – ${input.status.replace('_', ' ')}`,
          body: input.reason ?? input.note ?? undefined,
          link: `/shipments/${s.id}?tab=plan`,
          severity: input.status === 'blocked' ? 'warning' : input.status === 'done' ? 'success' : 'info',
        },
      ],
    });
    if (statusChange) {
      await publish({
        type: 'shipment.status_changed',
        actor,
        entity: 'shipment',
        entityId: s.id,
        shipmentId: s.id,
        summary: `Shipment is now ${statusChange.to.replace('_', ' ')}`,
        data: { ref: s.ref, from: statusChange.from, to: statusChange.to },
        notify:
          statusChange.to === 'delivered'
            ? [{ orgIds: [s.exporterOrgId], type: 'milestone', title: `${s.ref} delivered – rate your partners`, body: 'Ratings from completed shipments improve partner matching for everyone.', link: `/shipments/${s.id}?tab=partners`, severity: 'success', includeActor: true }]
            : [],
      });
    }
    return (await db().select().from(milestones).where(eq(milestones.id, m.id)))[0]!;
  });
}

async function settlePromisesForTask(taskId: string, at: Date) {
  const open = await db().select().from(promises).where(and(eq(promises.taskId, taskId), eq(promises.status, 'open')));
  for (const p of open) await db().update(promises).set({ status: at <= p.dueAt ? 'kept' : 'missed', resolvedAt: at }).where(eq(promises.id, p.id));
  // missed earlier by the scheduler: record when it finally happened
  await db().update(promises).set({ resolvedAt: at }).where(and(eq(promises.taskId, taskId), eq(promises.status, 'missed')));
}
async function settlePromisesForMilestone(milestoneId: string, at: Date) {
  const open = await db().select().from(promises).where(and(eq(promises.milestoneId, milestoneId), eq(promises.status, 'open')));
  for (const p of open) await db().update(promises).set({ status: at <= p.dueAt ? 'kept' : 'missed', resolvedAt: at }).where(eq(promises.id, p.id));
}
export { settlePromisesForTask };

/** Delivery closes out the job for every active provider (feeds completed-jobs in matching). */
async function onDelivered(shipmentId: string) {
  const parties = await db().select().from(shipmentParties).where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.status, 'active')));
  for (const orgId of new Set(parties.filter((p) => p.role !== 'exporter').map((p) => p.orgId))) {
    const [o] = await db().select().from(organizations).where(eq(organizations.id, orgId));
    if (o) await db().update(organizations).set({ completedJobs: o.completedJobs + 1 }).where(eq(organizations.id, orgId));
  }
  await db().update(cutoffs).set({ status: 'met' }).where(and(eq(cutoffs.shipmentId, shipmentId), eq(cutoffs.status, 'open')));
}
