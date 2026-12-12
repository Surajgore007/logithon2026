import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import { HandoverStatus, INFO_FIELDS, InfoRequestStatus, PromiseStatus, roleLabel, type HandoverStatus as HStatus } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { documents, handovers, infoRequestAskers, infoRequests, promises, shipmentParties, shipments } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { raiseSystemException } from '../exceptions/service';
import { getAccess, requireActive, requireExporter } from '../shipments/access';
import { activeOrgIds, orgNames } from '../shipments/repository';
import { patchShipment } from '../shipments/service';

// ───────────────────────────── Promise Ledger ─────────────────────────────

export async function promiseLedger(actor: Actor, shipmentId: string) {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const rows = await db().select().from(promises).where(eq(promises.shipmentId, shipmentId)).orderBy(asc(promises.dueAt));
  const names = await orgNames(rows.map((r) => r.orgId));
  const byOrg = new Map<string, { orgId: string; orgName: string; kept: number; missed: number; open: number; overdue: number }>();
  const now = Date.now();
  for (const r of rows) {
    const e = byOrg.get(r.orgId) ?? { orgId: r.orgId, orgName: names.get(r.orgId) ?? '', kept: 0, missed: 0, open: 0, overdue: 0 };
    if (r.status === 'kept') e.kept++;
    if (r.status === 'missed') e.missed++;
    if (r.status === 'open') {
      e.open++;
      if (r.dueAt.getTime() < now) e.overdue++;
    }
    byOrg.set(r.orgId, e);
  }
  return {
    promises: rows.map((r) => ({
      ...r,
      orgName: names.get(r.orgId) ?? null,
      lateByHours: r.status === 'missed' && r.resolvedAt ? Math.round((r.resolvedAt.getTime() - r.dueAt.getTime()) / 3600_000) : null,
      canSettle: r.status === 'open' && (a.isExporter || r.orgId === actor.orgId),
    })),
    summary: [...byOrg.values()].map((e) => ({ ...e, keptRate: e.kept + e.missed ? Math.round((100 * e.kept) / (e.kept + e.missed)) : null })),
  };
}

/** Record a commitment, e.g. "truck at factory by 10:00 Tuesday". The exporter may record one on a partner's behalf. */
export async function createPromise(actor: Actor, shipmentId: string, input: { statement: string; dueAt: string; orgId?: string }) {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const orgId = input.orgId ?? actor.orgId!;
  if (orgId !== actor.orgId && !a.isExporter) throw forbidden('You can only record your own company’s commitments');
  if (!(await activeOrgIds(shipmentId)).includes(orgId)) throw badRequest('That company is not working on this shipment');
  const [p] = await db()
    .insert(promises)
    .values({ id: newId('prm'), shipmentId, orgId, userId: actor.userId, statement: input.statement, dueAt: new Date(input.dueAt), source: 'manual' })
    .returning();
  const names = await orgNames([orgId]);
  await publish({
    type: 'promise.created',
    actor,
    entity: 'promise',
    entityId: p!.id,
    shipmentId,
    summary: `${names.get(orgId)} committed: ${input.statement} (by ${new Date(input.dueAt).toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
    notify: orgId !== actor.orgId ? [{ orgIds: [orgId], type: 'task', title: `${actor.orgName} recorded your commitment: ${input.statement}`, link: `/shipments/${shipmentId}?tab=promises` }] : [],
  });
  return p!;
}

export async function settlePromise(actor: Actor, promiseId: string, outcome: 'done' | 'cancelled') {
  return tx(async () => {
    const [p] = await db().select().from(promises).where(eq(promises.id, promiseId)).for('update');
    if (!p) throw notFound('Commitment');
    const a = await getAccess(actor, p.shipmentId);
    requireActive(a);
    if (outcome === 'cancelled' && !a.isExporter) throw forbidden('Only the exporter can cancel a commitment');
    if (outcome === 'done' && !a.isExporter && p.orgId !== actor.orgId) throw forbidden('Only the company that made the commitment (or the exporter) can mark it done');
    if (p.status === 'missed' && outcome === 'done') {
      await db().update(promises).set({ resolvedAt: new Date() }).where(eq(promises.id, p.id));
      return { status: 'missed', note: 'Recorded as done late – it stays missed in the ledger' };
    }
    const now = new Date();
    const to = outcome === 'cancelled' ? 'cancelled' : now <= p.dueAt ? 'kept' : 'missed';
    PromiseStatus.assert(p.status as never, to);
    await db().update(promises).set({ status: to, resolvedAt: now }).where(eq(promises.id, p.id));
    await publish({ type: 'promise.settled', actor, entity: 'promise', entityId: p.id, shipmentId: p.shipmentId, summary: `Commitment ${to}: ${p.statement}` });
    return { status: to };
  });
}

/** Scheduler: open commitments past due become "missed" and raise one exception per commitment. */
export async function markMissedPromises(now = new Date()) {
  const due = await db().select().from(promises).where(and(eq(promises.status, 'open'), lt(promises.dueAt, now)));
  for (const p of due) {
    await tx(async () => {
      await db().update(promises).set({ status: 'missed' }).where(and(eq(promises.id, p.id), eq(promises.status, 'open')));
      const names = await orgNames([p.orgId]);
      const [s] = await db().select({ exporterOrgId: shipments.exporterOrgId }).from(shipments).where(eq(shipments.id, p.shipmentId));
      await raiseSystemException({
        shipmentId: p.shipmentId,
        type: 'promise_missed',
        severity: 'medium',
        title: `${names.get(p.orgId)} missed: ${p.statement}`,
        description: `Due ${p.dueAt.toISOString().slice(0, 16).replace('T', ' ')} UTC. Recorded in the Promise Ledger.`,
        ownerOrgId: p.orgId === s!.exporterOrgId ? s!.exporterOrgId : p.orgId,
        dedupeKey: `promise:${p.id}`,
      });
    });
  }
  return due.length;
}

// ───────────────────────────── Verified Handover ─────────────────────────────

export interface HandoverInput {
  toOrgId: string;
  milestoneId?: string | null;
  location: string;
  packages: number;
  grossWeightKg?: number | null;
  sealNo?: string | null;
  containerNo?: string | null;
  condition: 'good' | 'damaged' | 'partial';
  notes?: string | null;
  photoDocumentIds: string[];
}

export async function listHandovers(actor: Actor, shipmentId: string) {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const rows = await db().select().from(handovers).where(eq(handovers.shipmentId, shipmentId)).orderBy(desc(handovers.createdAt));
  const names = await orgNames(rows.flatMap((r) => [r.fromOrgId, r.toOrgId]));
  return rows.map((h) => ({
    ...h,
    fromOrgName: names.get(h.fromOrgId) ?? null,
    toOrgName: names.get(h.toOrgId) ?? null,
    canConfirm: h.status !== 'confirmed' && h.toOrgId === actor.orgId,
    shortBy: h.packagesReceived != null ? h.packages - h.packagesReceived : null,
  }));
}

export async function createHandover(actor: Actor, shipmentId: string, input: HandoverInput) {
  return tx(async () => {
    const a = await getAccess(actor, shipmentId);
    if (!actor.guest) requireActive(a);
    const fromOrgId = actor.orgId ?? a.shipment.exporterOrgId;
    const members = await activeOrgIds(shipmentId);
    if (!members.includes(input.toOrgId)) throw badRequest('The receiver must be a company working on this shipment');
    if (input.toOrgId === fromOrgId) throw badRequest('Hand over to a different company');
    if (input.photoDocumentIds.length) {
      const docs = await db().select({ id: documents.id }).from(documents).where(and(eq(documents.shipmentId, shipmentId), inArray(documents.id, input.photoDocumentIds)));
      if (docs.length !== new Set(input.photoDocumentIds).size) throw badRequest('Photos must be uploaded to this shipment first');
    }
    const [h] = await db()
      .insert(handovers)
      .values({ id: newId('hov'), shipmentId, ...input, milestoneId: input.milestoneId ?? null, fromOrgId, createdBy: actor.userId ?? actor.guest?.linkId ?? 'api' })
      .returning();
    const names = await orgNames([fromOrgId, input.toOrgId]);
    await publish({
      type: 'handover.created',
      actor,
      entity: 'handover',
      entityId: h!.id,
      shipmentId,
      summary: `${names.get(fromOrgId)} handed over ${input.packages} package(s) to ${names.get(input.toOrgId)} at ${input.location} (${input.condition})`,
      notify: [{ orgIds: [input.toOrgId], type: 'task', title: `Confirm receipt: ${input.packages} package(s) at ${input.location} (${a.shipment.ref})`, link: `/shipments/${shipmentId}?tab=handovers`, severity: 'warning' }],
    });
    return h!;
  });
}

/**
 * The receiver confirms what actually arrived. Any shortage or damage turns the handover into a
 * dispute and raises a damage/shortage exception automatically; both sides' versions stay recorded.
 */
export async function confirmHandover(actor: Actor, handoverId: string, input: { packagesReceived: number; condition: 'good' | 'damaged' | 'partial'; note?: string | null }) {
  return tx(async () => {
    const [h] = await db().select().from(handovers).where(eq(handovers.id, handoverId)).for('update');
    if (!h) throw notFound('Handover');
    const a = await getAccess(actor, h.shipmentId);
    requireActive(a);
    if (h.toOrgId !== actor.orgId) throw forbidden('Only the receiving company can confirm a handover');
    if (h.status === 'confirmed') return h;
    const clean = input.packagesReceived === h.packages && input.condition === 'good';
    const to: HStatus = clean ? 'confirmed' : 'disputed';
    if (h.status !== to) HandoverStatus.assert(h.status as HStatus, to);
    if (!clean && !input.note) throw badRequest('Describe the shortage or damage');
    await db()
      .update(handovers)
      .set({ status: to, packagesReceived: input.packagesReceived, receivedCondition: input.condition, receiverNote: input.note ?? null, confirmedBy: actor.userId, confirmedAt: clean ? new Date() : null })
      .where(eq(handovers.id, h.id));
    const names = await orgNames([h.fromOrgId, h.toOrgId]);
    if (!clean) {
      await raiseSystemException({
        shipmentId: h.shipmentId,
        type: 'damage',
        severity: input.condition === 'damaged' ? 'high' : 'medium',
        title: `Handover at ${h.location}: ${input.packagesReceived}/${h.packages} packages received, condition ${input.condition}`,
        description: `${names.get(h.fromOrgId)} → ${names.get(h.toOrgId)}. Receiver note: ${input.note}`,
        ownerOrgId: h.fromOrgId,
        dedupeKey: `handover:${h.id}`,
      });
    }
    await publish({
      type: clean ? 'handover.confirmed' : 'handover.disputed',
      actor,
      entity: 'handover',
      entityId: h.id,
      shipmentId: h.shipmentId,
      summary: clean ? `${names.get(h.toOrgId)} confirmed receipt of ${h.packages} package(s) at ${h.location}` : `${names.get(h.toOrgId)} disputed the handover at ${h.location}: ${input.note}`,
      data: { ref: a.shipment.ref, packages: h.packages, packagesReceived: input.packagesReceived, condition: input.condition },
      notify: [{ orgIds: [h.fromOrgId, a.shipment.exporterOrgId], type: 'task', title: clean ? `Handover confirmed at ${h.location}` : `Handover disputed at ${h.location}`, link: `/shipments/${h.shipmentId}?tab=handovers`, severity: clean ? 'success' : 'warning' }],
    });
    return (await db().select().from(handovers).where(eq(handovers.id, h.id)))[0]!;
  });
}

export async function disputeHandover(actor: Actor, handoverId: string, note: string) {
  const [h] = await db().select().from(handovers).where(eq(handovers.id, handoverId));
  if (!h) throw notFound('Handover');
  return confirmHandover(actor, handoverId, { packagesReceived: h.packagesReceived ?? h.packages, condition: 'partial', note });
}

// ───────────────────────────── Information Gap Engine ─────────────────────────────

const fieldDef = (key: string) => INFO_FIELDS.find((f) => f.key === key)!;

/**
 * Partners ask for missing information. The engine first answers from the Master Shipment Profile
 * (if the asker may see it); otherwise it merges the question into the one open request for that
 * field, so the exporter is asked once and the answer goes to everyone who asked.
 */
export async function askInfo(actor: Actor, shipmentId: string, input: { fieldKey: string; question: string }) {
  return tx(async () => {
    const a = await getAccess(actor, shipmentId);
    requireActive(a);
    if (a.isExporter) throw badRequest('You are the exporter – update the shipment profile instead');
    if (!a.perms.raiseQueries) throw forbidden('You are not allowed to raise questions on this shipment');
    if (input.fieldKey === 'invoice_value' && !a.perms.viewCommercials) throw forbidden('Commercial values are not shared with your role');
    const def = fieldDef(input.fieldKey);
    const s = a.shipment as Record<string, unknown>;
    if (def.profileField && s[def.profileField] != null && s[def.profileField] !== '') {
      const v = s[def.profileField];
      return { outcome: 'answered_from_profile' as const, field: def.label, value: v instanceof Date ? v.toISOString() : v };
    }
    if (input.fieldKey !== 'other') {
      const [answered] = await db().select().from(infoRequests).where(and(eq(infoRequests.shipmentId, shipmentId), eq(infoRequests.fieldKey, input.fieldKey), eq(infoRequests.status, 'answered'))).orderBy(desc(infoRequests.answeredAt)).limit(1);
      if (answered && a.roles.some((r) => answered.sharedWithRoles.includes(r))) return { outcome: 'already_answered' as const, field: def.label, value: answered.answer, requestId: answered.id };
      const [open] = await db().select().from(infoRequests).where(and(eq(infoRequests.shipmentId, shipmentId), eq(infoRequests.fieldKey, input.fieldKey), eq(infoRequests.status, 'open')));
      if (open) {
        await db().insert(infoRequestAskers).values({ infoRequestId: open.id, orgId: actor.orgId!, userId: actor.userId, question: input.question }).onConflictDoNothing();
        await publish({ type: 'info.merged', actor, entity: 'info_request', entityId: open.id, shipmentId, summary: `${actor.orgName} also needs: ${def.label}`, audit: true });
        return { outcome: 'merged' as const, field: def.label, requestId: open.id };
      }
    }
    const [r] = await db().insert(infoRequests).values({ id: newId('inf'), shipmentId, fieldKey: input.fieldKey, question: input.question }).returning();
    await db().insert(infoRequestAskers).values({ infoRequestId: r!.id, orgId: actor.orgId!, userId: actor.userId, question: input.question });
    await publish({
      type: 'info.requested',
      actor,
      entity: 'info_request',
      entityId: r!.id,
      shipmentId,
      summary: `${actor.orgName} needs: ${def.label} – ${input.question}`,
      notify: [{ orgIds: [a.shipment.exporterOrgId], type: 'message', title: `${actor.orgName} needs ${def.label.toLowerCase()} for ${a.shipment.ref}`, body: input.question, link: `/shipments/${shipmentId}?tab=info`, severity: 'warning' }],
    });
    return { outcome: 'created' as const, field: def.label, requestId: r!.id };
  });
}

export async function listInfo(actor: Actor, shipmentId: string) {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const rows = await db().select().from(infoRequests).where(eq(infoRequests.shipmentId, shipmentId)).orderBy(desc(infoRequests.createdAt));
  const askers = rows.length ? await db().select().from(infoRequestAskers).where(inArray(infoRequestAskers.infoRequestId, rows.map((r) => r.id))) : [];
  const names = await orgNames(askers.map((x) => x.orgId));
  return rows
    .map((r) => {
      const mine = askers.filter((x) => x.infoRequestId === r.id);
      const visible = a.isExporter || mine.some((x) => x.orgId === actor.orgId) || a.roles.some((ro) => r.sharedWithRoles.includes(ro));
      if (!visible) return null;
      return {
        ...r,
        fieldLabel: fieldDef(r.fieldKey).label,
        askers: mine.map((x) => ({ orgId: x.orgId, orgName: names.get(x.orgId) ?? null, question: x.question, askedAt: x.askedAt })),
        askedTimes: mine.length,
        canAnswer: a.isExporter && r.status === 'open',
      };
    })
    .filter(Boolean);
}

export async function answerInfo(actor: Actor, requestId: string, input: { answer: string; shareWithRoles?: string[] }) {
  return tx(async () => {
    const [r] = await db().select().from(infoRequests).where(eq(infoRequests.id, requestId)).for('update');
    if (!r) throw notFound('Information request');
    const a = await getAccess(actor, r.shipmentId);
    requireExporter(a);
    if (r.status === 'answered') throw conflict('Already answered');
    InfoRequestStatus.assert(r.status as never, 'answered');
    const askers = await db().select().from(infoRequestAskers).where(eq(infoRequestAskers.infoRequestId, r.id));
    const askerRoles = (
      await db().select({ role: shipmentParties.role }).from(shipmentParties).where(and(eq(shipmentParties.shipmentId, r.shipmentId), inArray(shipmentParties.orgId, askers.map((x) => x.orgId)), eq(shipmentParties.status, 'active')))
    ).map((p) => p.role);
    const shareWith = [...new Set([...(input.shareWithRoles ?? []), ...askerRoles])];
    await db().update(infoRequests).set({ status: 'answered', answer: input.answer, answeredBy: actor.userId, answeredAt: new Date(), sharedWithRoles: shareWith }).where(eq(infoRequests.id, r.id));
    // write it back to the Master Shipment Profile so nobody has to ask again
    const def = fieldDef(r.fieldKey);
    let profileUpdated = false;
    if (def.profileField && ['consigneeAddress', 'buyerAddress', 'hsCode', 'pickupAddress', 'unNumber'].includes(def.profileField)) {
      try {
        await patchShipment(actor, r.shipmentId, { version: a.shipment.version, [def.profileField]: input.answer } as never);
        profileUpdated = true;
      } catch {
        profileUpdated = false; // invalid format for the profile field: the answer is still shared
      }
    }
    const recipients = [...new Set(askers.map((x) => x.orgId))];
    await publish({
      type: 'info.answered',
      actor,
      entity: 'info_request',
      entityId: r.id,
      shipmentId: r.shipmentId,
      summary: `Answered ${def.label} for ${recipients.length} partner(s)${profileUpdated ? ' and saved it to the shipment profile' : ''}`,
      notify: [{ orgIds: recipients, type: 'message', title: `${def.label} for ${a.shipment.ref}: ${input.answer.slice(0, 80)}`, link: `/shipments/${r.shipmentId}?tab=info` }],
    });
    return { ok: true, sharedWithRoles: shareWith.map(roleLabel), profileUpdated };
  });
}
