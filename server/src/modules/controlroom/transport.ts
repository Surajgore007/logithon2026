import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  crDocLabel, TRANSPORT_ASSIGNMENT_STATUSES, TRANSPORT_DOC_TYPE_IDS, TRANSPORT_MILESTONES, transportIssueLabel, transportMilestoneLabel,
  type handoverSchema, type transportInviteSchema, type transportIssueSchema, type transportMessageSchema,
  type transportMilestoneSchema, type transportScheduleSchema, type vehicleSchema,
} from '@softlink/shared';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import {
  crDocuments, exportShipments, notifications, organizations, shipmentEvents, transportAssignments, transportHandovers,
  transportInvitations, transportIssues, transportMessages, transportMilestones, transportSchedules, transportVehicles, users,
} from '../../db/schema';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { channelModes, send } from '../../platform/channels';
import { scanBuffer } from '../../platform/scanner';
import { storage } from '../../platform/storage';
import { inviteDeliveryAvailable } from './service';
import { actorLabel, exporterShipment, maskEmail, recordEvent, safeFilename, verifyFileType, type Actor, type Principal, type TransporterPrincipal } from './context';

type Exporter = Extract<Principal, { type: 'exporter' }>;
type Party = Exporter | TransporterPrincipal;
type Assignment = typeof transportAssignments.$inferSelect;

const INVITE_DAYS = 7;
const label = (p: Actor) => actorLabel(p);

// ═════════════════════════════ access ═════════════════════════════

/** Exporter: only assignments of their own company. Transporter: only assignments bound to their organisation. Anything else is 404. */
async function assignmentFor(p: Party, id: string, opts: { lock?: boolean } = {}): Promise<Assignment> {
  const cond = p.type === 'exporter' ? eq(transportAssignments.exporterOrgId, p.orgId) : eq(transportAssignments.id, p.assignmentId);
  const q = db().select().from(transportAssignments).where(and(eq(transportAssignments.id, id), cond));
  const [a] = opts.lock ? await q.for('update') : await q;
  if (!a) throw notFound('Transport assignment');
  return a;
}

const requireStatus = (a: Assignment, ...ok: string[]) => {
  if (!ok.includes(a.status)) throw conflict(`This assignment is ${TRANSPORT_ASSIGNMENT_STATUSES[a.status as keyof typeof TRANSPORT_ASSIGNMENT_STATUSES]?.toLowerCase() ?? a.status}. That action is not possible now.`);
};

async function latestInvitation(assignmentId: string) {
  const [i] = await db().select().from(transportInvitations).where(eq(transportInvitations.assignmentId, assignmentId)).orderBy(desc(transportInvitations.createdAt)).limit(1);
  return i ?? null;
}
const effectiveStatus = (a: Assignment, inv: typeof transportInvitations.$inferSelect | null) =>
  a.status === 'invited' && inv && !inv.redeemedAt && inv.expiresAt < new Date() ? 'expired' : a.status;

async function event(p: Actor, a: Assignment, e: Omit<Parameters<typeof recordEvent>[1], 'shipmentId'>) {
  return recordEvent(p, { ...e, shipmentId: a.shipmentId, newValue: { assignmentId: a.id, ...((e.newValue as object) ?? {}) } });
}

// ═════════════════════════════ exporter actions ═════════════════════════════

export async function inviteTransporter(p: Exporter, shipmentId: string, input: z.infer<typeof transportInviteSchema>) {
  if (!inviteDeliveryAvailable())
    throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so the transporter could not receive their one-time access code. Configure SMTP before inviting transporters.');
  const token = randomToken(32);
  const r = await tx(async () => {
    const s = await exporterShipment(p, shipmentId, { lock: true });
    if (s.status !== 'active') throw conflict('Create the shipment before inviting a transporter');
    const [active] = await db().select({ id: transportAssignments.id }).from(transportAssignments).where(and(eq(transportAssignments.shipmentId, s.id), inArray(transportAssignments.status, ['invited', 'awaiting_response', 'accepted'])));
    if (active) throw conflict('A transporter is already invited or assigned. Withdraw that assignment before inviting another.');
    const [a] = await db().insert(transportAssignments).values({ id: newId('tasg'), shipmentId: s.id, exporterOrgId: p.orgId, createdBy: p.userId, ...input }).returning();
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86400_000);
    const [inv] = await db().insert(transportInvitations).values({ id: newId('tinv'), assignmentId: a!.id, tokenHash: sha256(token), email: input.email, expiresAt }).returning();
    await event(p, a!, { eventType: 'transport.invited', summary: `Transporter invitation link generated: ${input.businessName} (${input.contactName})`, source: 'exporter_entered', newValue: { pickup: input.pickupAddress, delivery: input.deliveryLocation } });
    return { a: a!, s, inv: inv!, expiresAt };
  });
  return deliverInvite(p, r.a, r.s.ref, r.inv.id, token, r.expiresAt);
}

async function deliverInvite(p: Exporter, a: Assignment, ref: string, invId: string, token: string, expiresAt: Date) {
  const link = `${config.publicUrl}/transport-invite#${token}`;
  let delivery: 'email_sent' | 'dev_outbox' | 'email_failed' = 'email_sent';
  try {
    await send('email', {
      to: a.email,
      subject: `${p.orgName} requests road transport for shipment ${ref}`,
      body: `Hello ${a.contactName},\n\n${p.name} of ${p.orgName} would like ${a.businessName} to transport cargo for export shipment ${ref}.\n\nPickup: ${a.pickupAddress}\nDelivery / handover: ${a.deliveryLocation}\n\nView the request and accept or decline (valid until ${expiresAt.toISOString().slice(0, 10)}):\n${link}\n\nSign in or create a transporter account with this email address (${a.email}) to open it.`,
    });
    delivery = channelModes().email === 'smtp' ? 'email_sent' : 'dev_outbox';
  } catch {
    delivery = 'email_failed';
  }
  await db().update(transportInvitations).set({ delivery }).where(eq(transportInvitations.id, invId));
  return { assignmentId: a.id, link, expiresAt, delivery, sentTo: maskEmail(a.email) };
}

export async function reissueInvitation(p: Exporter, assignmentId: string) {
  const token = randomToken(32);
  const r = await tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response', 'accepted');
    await db().update(transportInvitations).set({ revokedAt: new Date() }).where(and(eq(transportInvitations.assignmentId, a.id), isNull(transportInvitations.revokedAt)));
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86400_000);
    const [inv] = await db().insert(transportInvitations).values({ id: newId('tinv'), assignmentId: a.id, tokenHash: sha256(token), email: a.email, expiresAt }).returning();
    const [s] = await db().select({ ref: exportShipments.ref }).from(exportShipments).where(eq(exportShipments.id, a.shipmentId));
    await event(p, a, { eventType: 'transport.invitation_reissued', summary: `New transport link generated for ${a.businessName}; earlier links no longer work`, source: 'exporter_entered' });
    return { a, ref: s!.ref, inv: inv!, expiresAt };
  });
  return deliverInvite(p, r.a, r.ref, r.inv.id, token, r.expiresAt);
}

export async function withdrawAssignment(p: Exporter, assignmentId: string, reason: string) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response', 'accepted');
    const ms = await effectiveMilestones(a.id);
    if (ms.some((m) => m.type === 'picked_up')) throw conflict('The transporter has reported the cargo as picked up. Report an issue and agree the next steps with them instead of withdrawing.');
    const status = a.status === 'accepted' ? 'cancelled' : 'withdrawn';
    const [u] = await db().update(transportAssignments).set({ status, closedReason: reason, updatedAt: new Date(), version: a.version + 1 }).where(eq(transportAssignments.id, a.id)).returning();
    await db().update(transportInvitations).set({ revokedAt: new Date() }).where(and(eq(transportInvitations.assignmentId, a.id), isNull(transportInvitations.revokedAt)));
    await event(p, a, { eventType: `transport.${status}`, summary: `Exporter ${status === 'cancelled' ? 'cancelled' : 'withdrew'} the transport assignment with ${a.businessName}`, source: 'exporter_entered', remarks: reason });
    return u!;
  });
}

/** The exporter copied the link to share it themselves (WhatsApp, etc.) – recorded honestly as shared manually. */
export async function markLinkShared(p: Exporter, assignmentId: string) {
  const a = await assignmentFor(p, assignmentId);
  const inv = await latestInvitation(a.id);
  if (inv && !inv.revokedAt && inv.delivery !== 'email_sent') await db().update(transportInvitations).set({ delivery: 'link_copied' }).where(eq(transportInvitations.id, inv.id));
  return { ok: true };
}

export async function setShareWithBroker(p: Exporter, assignmentId: string, share: boolean) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    if (a.shareWithBroker === share) return a;
    const [u] = await db().update(transportAssignments).set({ shareWithBroker: share, updatedAt: new Date() }).where(eq(transportAssignments.id, a.id)).returning();
    await event(p, a, { eventType: 'transport.broker_sharing', summary: share ? 'Transport progress shared with the Customs Broker' : 'Transport progress no longer shared with the Customs Broker', source: 'exporter_entered' });
    return u!;
  });
}

export async function respondSchedule(p: Exporter, assignmentId: string, scheduleId: string, decision: 'confirm' | 'change', note: string | null) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const [sch] = await db().select().from(transportSchedules).where(and(eq(transportSchedules.id, scheduleId), eq(transportSchedules.assignmentId, a.id)));
    if (!sch) throw notFound('Pickup schedule');
    if (sch.status !== 'proposed') throw conflict('Only the latest proposed schedule can be confirmed or changed');
    const status = decision === 'confirm' ? 'confirmed' : 'change_requested';
    await db().update(transportSchedules).set({ status, responseNote: note, respondedByName: label(p), respondedAt: new Date() }).where(eq(transportSchedules.id, sch.id));
    await event(p, a, { eventType: `transport.pickup_${status}`, summary: decision === 'confirm' ? `Exporter confirmed pickup on ${sch.pickupDate} (${sch.timeWindow})` : `Exporter requested a change to the proposed pickup on ${sch.pickupDate}`, source: 'exporter_entered', remarks: note });
    return { ok: true };
  });
}

export async function acknowledgePickup(p: Exporter, assignmentId: string, milestoneId: string) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    const ms = await effectiveMilestones(a.id);
    const m = ms.find((x) => x.id === milestoneId && x.type === 'picked_up');
    if (!m) throw notFound('Pickup record');
    const acked = await pickupAcks(a.id);
    if (acked.includes(m.id)) return { ok: true };
    await event(p, a, { eventType: 'transport.pickup_acknowledged', summary: `Exporter acknowledged the cargo pickup reported by ${a.businessName}`, source: 'receiving_party_ack', newValue: { milestoneId: m.id } });
    return { ok: true };
  });
}

export async function ackHandover(p: Exporter, assignmentId: string, handoverId: string, decision: 'acknowledge' | 'dispute' | 'resolve', note: string | null) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    const [h] = await db().select().from(transportHandovers).where(and(eq(transportHandovers.id, handoverId), eq(transportHandovers.assignmentId, a.id))).for('update');
    if (!h) throw notFound('Handover record');
    const allowed: Record<string, string[]> = { acknowledge: ['awaiting'], dispute: ['awaiting', 'acknowledged'], resolve: ['disputed'] };
    if (!allowed[decision]!.includes(h.ackStatus)) throw conflict(`This handover is ${h.ackStatus}; it cannot be ${decision}d now`);
    const ackStatus = { acknowledge: 'acknowledged', dispute: 'disputed', resolve: 'resolved' }[decision];
    await db().update(transportHandovers).set({ ackStatus, ackByName: label(p), ackAt: new Date(), ackNote: note }).where(eq(transportHandovers.id, h.id));
    await event(p, a, {
      eventType: `transport.handover_${ackStatus}`,
      summary: { acknowledge: `Handover acknowledged by ${label(p)}`, dispute: `Handover disputed by ${label(p)}`, resolve: `Handover dispute marked resolved by ${label(p)}` }[decision],
      source: decision === 'acknowledge' ? 'receiving_party_ack' : 'exporter_entered',
      remarks: note,
      prevValue: { ackStatus: h.ackStatus },
      newValue: { handoverId: h.id, ackStatus },
    });
    return { ok: true };
  });
}

export async function setDocTransporterSharing(p: Exporter, documentId: string, shared: boolean) {
  return tx(async () => {
    const [d] = await db().select().from(crDocuments).where(eq(crDocuments.id, documentId));
    if (!d) throw notFound('Document');
    await exporterShipment(p, d.shipmentId);
    if (d.uploaderType !== 'exporter') throw conflict('Only your own uploads can be shared with the transporter');
    if (d.sharedWithTransporter === shared) return d;
    const [u] = await db().update(crDocuments).set({ sharedWithTransporter: shared }).where(eq(crDocuments.id, d.id)).returning();
    await recordEvent(p, { shipmentId: d.shipmentId, eventType: 'document.transporter_sharing', summary: `${d.title} ${shared ? 'shared with' : 'no longer shared with'} the transporter`, source: 'exporter_entered', documentId: d.id });
    return u!;
  });
}

// ═════════════════════════════ transporter actions ═════════════════════════════

export async function respondToAssignment(t: TransporterPrincipal, assignmentId: string, decision: 'accept' | 'reject', reason: string | null) {
  return tx(async () => {
    const a = await assignmentFor(t, assignmentId, { lock: true });
    requireStatus(a, 'awaiting_response');
    const status = decision === 'accept' ? 'accepted' : 'rejected';
    const [u] = await db().update(transportAssignments).set({ status, responseNote: reason, respondedByName: label(t), respondedAt: new Date(), updatedAt: new Date(), version: a.version + 1 }).where(eq(transportAssignments.id, a.id)).returning();
    await event(t, a, {
      eventType: `transport.${status}`,
      summary: decision === 'accept' ? `Transporter accepted the assignment (${t.orgName})` : `Transporter rejected the assignment (${t.orgName})`,
      source: 'transporter_reported',
      remarks: reason,
      exporterActionRequired: decision === 'reject',
    });
    return u!;
  });
}

export async function proposeSchedule(t: TransporterPrincipal, assignmentId: string, input: z.infer<typeof transportScheduleSchema>) {
  return tx(async () => {
    const a = await assignmentFor(t, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const prev = await db().update(transportSchedules).set({ status: 'superseded' }).where(and(eq(transportSchedules.assignmentId, a.id), inArray(transportSchedules.status, ['proposed', 'change_requested', 'confirmed']))).returning({ id: transportSchedules.id });
    const [s] = await db().insert(transportSchedules).values({ id: newId('tsch'), assignmentId: a.id, ...input, proposedByName: label(t) }).returning();
    await event(t, a, {
      eventType: prev.length ? 'transport.pickup_rescheduled' : 'transport.pickup_proposed',
      summary: `Transporter ${prev.length ? 'proposed a revised' : 'proposed'} pickup: ${input.pickupDate}, ${input.timeWindow}`,
      source: 'transporter_reported',
      remarks: input.instructions,
      exporterActionRequired: true,
    });
    return s!;
  });
}

export async function allocateVehicle(t: TransporterPrincipal, assignmentId: string, input: z.infer<typeof vehicleSchema>) {
  return tx(async () => {
    const a = await assignmentFor(t, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const [current] = await db().select().from(transportVehicles).where(and(eq(transportVehicles.assignmentId, a.id), isNull(transportVehicles.replacedAt)));
    if (current && !input.changeReason) throw badRequest('Give the reason for changing the vehicle or driver');
    if (current) await db().update(transportVehicles).set({ replacedAt: new Date() }).where(eq(transportVehicles.id, current.id));
    const [v] = await db().insert(transportVehicles).values({ id: newId('tveh'), assignmentId: a.id, ...input, createdByName: label(t) }).returning();
    await event(t, a, {
      eventType: current ? 'transport.vehicle_changed' : 'transport.vehicle_allocated',
      summary: current ? `Transporter changed the vehicle/driver: ${current.regNo} → ${input.regNo}` : `Transporter allocated vehicle ${input.regNo} with driver ${input.driverName}`,
      source: 'transporter_reported',
      remarks: input.changeReason,
    });
    return v!;
  });
}

type MilestoneRow = typeof transportMilestones.$inferSelect;
/** Milestones currently in force: rows that have not been corrected by a later row. */
async function effectiveMilestones(assignmentId: string): Promise<MilestoneRow[]> {
  const all = await db().select().from(transportMilestones).where(eq(transportMilestones.assignmentId, assignmentId));
  const corrected = new Set(all.map((m) => m.correctsId).filter(Boolean));
  return all.filter((m) => !corrected.has(m.id));
}
async function pickupAcks(assignmentId: string) {
  const evs = await db().select({ v: shipmentEvents.newValue }).from(shipmentEvents).where(and(eq(shipmentEvents.eventType, 'transport.pickup_acknowledged'), sql`${shipmentEvents.newValue}->>'assignmentId' = ${assignmentId}`));
  return evs.map((e) => (e.v as { milestoneId?: string })?.milestoneId).filter(Boolean) as string[];
}

function checkOccurred(at: Date) {
  if (at.getTime() > Date.now() + 10 * 60_000) throw badRequest('The event time cannot be in the future');
}

async function transporterDocOnAssignment(a: Assignment, documentId: string | null) {
  if (!documentId) return null;
  const [d] = await db().select().from(crDocuments).where(and(eq(crDocuments.id, documentId), eq(crDocuments.transportAssignmentId, a.id)));
  if (!d) throw badRequest('Attach a document uploaded to this assignment');
  if (d.status === 'superseded') throw badRequest('Attach the current version of the document');
  return d;
}

export async function recordMilestone(t: TransporterPrincipal, assignmentId: string, input: z.infer<typeof transportMilestoneSchema>) {
  return tx(async () => {
    const a = await assignmentFor(t, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const occurredAt = new Date(input.occurredAt);
    checkOccurred(occurredAt);
    const ms = await effectiveMilestones(a.id);
    let corrected: MilestoneRow | undefined;
    if (input.correctsId) {
      corrected = ms.find((m) => m.id === input.correctsId);
      if (!corrected) throw conflict('That record was already corrected or does not belong to this assignment');
      if (!input.correctionReason || input.correctionReason.length < 3) throw badRequest('Give the reason for the correction');
    } else {
      const def = TRANSPORT_MILESTONES.find((m) => m.id === input.type)!;
      const needs = def.needs as readonly string[];
      if (needs.includes('vehicle')) {
        const [v] = await db().select({ id: transportVehicles.id }).from(transportVehicles).where(and(eq(transportVehicles.assignmentId, a.id), isNull(transportVehicles.replacedAt)));
        if (!v) throw conflict('Allocate the vehicle and driver before recording the pickup');
      }
      if (needs.includes('picked_up') && !ms.some((m) => m.type === 'picked_up')) throw conflict('Record the cargo pickup first');
      if (ms.some((m) => m.type === input.type)) throw conflict(`“${def.label}” is already recorded. Use “Correct” if the details were wrong.`);
    }
    const doc = await transporterDocOnAssignment(a, input.documentId);
    const [m] = await db()
      .insert(transportMilestones)
      .values({
        id: newId('tms'), assignmentId: a.id, shipmentId: a.shipmentId, type: input.type, occurredAt, location: input.location, remarks: input.remarks, packages: input.packages ?? null,
        condition: input.condition, documentId: doc?.id ?? null, source: doc ? 'transporter_evidence' : 'transporter_reported', correctsId: corrected?.id ?? null,
        correctionReason: corrected ? input.correctionReason : null, recordedByName: label(t),
      })
      .returning();
    const lbl = transportMilestoneLabel(input.type);
    const extra = [input.packages != null ? `${input.packages} packages` : null, input.location].filter(Boolean).join(', ');
    await event(t, a, {
      eventType: corrected ? 'transport.milestone_corrected' : `transport.${input.type}`,
      summary: corrected ? `Transporter corrected “${transportMilestoneLabel(corrected.type)}”` : `Transporter reported: ${lbl}${extra ? ` (${extra})` : ''}`,
      source: doc ? 'transporter_evidence' : 'transporter_reported',
      occurredAt,
      documentId: doc?.id ?? null,
      remarks: corrected ? `Reason: ${input.correctionReason}${input.remarks ? `\n${input.remarks}` : ''}` : input.remarks,
      prevValue: corrected ? { occurredAt: corrected.occurredAt, location: corrected.location, packages: corrected.packages } : null,
      newValue: { milestoneId: m!.id, type: input.type, occurredAt, location: input.location, packages: input.packages ?? null },
    });
    return m!;
  });
}

export async function recordHandover(t: TransporterPrincipal, assignmentId: string, input: z.infer<typeof handoverSchema>) {
  return tx(async () => {
    const a = await assignmentFor(t, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const handedAt = new Date(input.handedAt);
    checkOccurred(handedAt);
    if (!(await effectiveMilestones(a.id)).some((m) => m.type === 'picked_up')) throw conflict('Record the cargo pickup before the handover');
    const [last] = await db().select().from(transportHandovers).where(eq(transportHandovers.assignmentId, a.id)).orderBy(desc(transportHandovers.createdAt)).limit(1);
    if (last && ['awaiting', 'acknowledged'].includes(last.ackStatus)) throw conflict('A handover is already recorded. If it was wrong, ask the exporter to dispute it and then record it again.');
    const doc = await transporterDocOnAssignment(a, input.documentId);
    const [h] = await db().insert(transportHandovers).values({ id: newId('thnd'), assignmentId: a.id, ...input, handedAt, packages: input.packages ?? null, documentId: doc?.id ?? null, recordedByName: label(t) }).returning();
    await event(t, a, {
      eventType: 'transport.handover_recorded',
      summary: `Transporter reported: Cargo handed over to ${input.receiverName}${input.receiverOrg ? ` (${input.receiverOrg})` : ''} at ${input.location}${input.packages != null ? `, ${input.packages} packages` : ''} – acknowledgement requested`,
      source: doc ? 'transporter_evidence' : 'transporter_reported',
      occurredAt: handedAt,
      documentId: doc?.id ?? null,
      remarks: input.remarks,
      exporterActionRequired: true,
      newValue: { handoverId: h!.id },
    });
    return h!;
  });
}

export async function completeAssignment(t: TransporterPrincipal, assignmentId: string) {
  return tx(async () => {
    const a = await assignmentFor(t, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const [last] = await db().select().from(transportHandovers).where(eq(transportHandovers.assignmentId, a.id)).orderBy(desc(transportHandovers.createdAt)).limit(1);
    if (!last || !['acknowledged', 'resolved'].includes(last.ackStatus))
      throw conflict(last?.ackStatus === 'disputed' ? 'The handover is disputed. It must be resolved before the assignment can be completed.' : 'The handover must be acknowledged before the assignment can be completed.');
    const [u] = await db().update(transportAssignments).set({ status: 'completed', updatedAt: new Date(), version: a.version + 1 }).where(eq(transportAssignments.id, a.id)).returning();
    await event(t, a, { eventType: 'transport.completed', summary: `Transport assignment completed by ${t.orgName}`, source: 'transporter_reported' });
    return u!;
  });
}

export async function uploadTransportDocument(
  t: TransporterPrincipal,
  assignmentId: string,
  file: { buffer: Buffer; originalname: string; size: number },
  meta: { docType: string; title?: string | null; replacesDocumentId?: string | null },
) {
  if (!(TRANSPORT_DOC_TYPE_IDS as readonly string[]).includes(meta.docType)) throw badRequest('Choose a transport document type');
  if (!file.size) throw badRequest('The file is empty');
  if (file.size > config.maxUploadBytes) throw new AppError(413, 'too_large', `File is larger than ${config.maxUploadBytes / 1048576} MB`);
  const filename = safeFilename(file.originalname);
  const mime = await verifyFileType(file.buffer, filename);
  const scan = await scanBuffer(file.buffer);
  if (scan === 'infected') throw badRequest('This file was flagged by the malware scanner and was not stored');
  return tx(async () => {
    const a = await assignmentFor(t, assignmentId, { lock: true });
    requireStatus(a, 'accepted', 'completed');
    let groupId = newId('dgrp');
    let version = 1;
    let replaced: typeof crDocuments.$inferSelect | undefined;
    if (meta.replacesDocumentId) {
      [replaced] = await db().select().from(crDocuments).where(and(eq(crDocuments.id, meta.replacesDocumentId), eq(crDocuments.transportAssignmentId, a.id))).for('update');
      if (!replaced) throw notFound('Document');
      if (replaced.status === 'superseded') throw conflict('That version has already been replaced');
      groupId = replaced.groupId;
      version = replaced.version + 1;
    }
    const id = newId('doc');
    const key = `cr/${a.shipmentId}/${id}`;
    await storage().put(key, file.buffer, mime);
    const [d] = await db()
      .insert(crDocuments)
      .values({
        id, shipmentId: a.shipmentId, groupId, version, docType: replaced?.docType ?? meta.docType, title: meta.title || replaced?.title || crDocLabel(meta.docType), filename, mime, sizeBytes: file.size,
        sha256: sha256(file.buffer), storageKey: key, uploaderType: 'transporter', uploaderId: t.assignmentId, uploaderName: label(t), sharedWithBroker: replaced?.sharedWithBroker ?? false,
        transportAssignmentId: a.id, status: 'uploaded', scanStatus: scan,
      })
      .returning();
    if (replaced) await db().update(crDocuments).set({ status: 'superseded', supersededById: id, statusAt: new Date() }).where(eq(crDocuments.id, replaced.id));
    await event(t, a, { eventType: replaced ? 'transport.document_version' : 'transport.document', summary: `Transporter uploaded: ${d!.title}${version > 1 ? ` (version ${version})` : ''}`, source: 'transporter_evidence', documentId: id });
    return d!;
  });
}

/** Documents a transporter may open: their own uploads on their assignments, and exporter documents explicitly shared with the transporter. */
export async function docForTransporter(t: TransporterPrincipal, documentId: string) {
  const [d] = await db().select().from(crDocuments).where(eq(crDocuments.id, documentId));
  if (!d || d.shipmentId !== t.shipmentId) throw notFound('Document');
  const ok = d.transportAssignmentId === t.assignmentId || (d.uploaderType === 'exporter' && d.sharedWithTransporter);
  if (!ok) throw notFound('Document');
  return d;
}

// ═════════════════════════════ issues and messages (both parties) ═════════════════════════════

export async function createIssue(p: Party, assignmentId: string, input: z.infer<typeof transportIssueSchema>) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    requireStatus(a, 'awaiting_response', 'accepted', 'completed');
    const doc = input.documentId ? (p.type === 'transporter' ? await transporterDocOnAssignment(a, input.documentId) : null) : null;
    const [i] = await db().insert(transportIssues).values({ id: newId('tiss'), assignmentId: a.id, shipmentId: a.shipmentId, ...input, documentId: doc?.id ?? null, reportedByType: p.type, reportedByName: label(p) }).returning();
    await event(p, a, {
      eventType: 'transport.issue',
      summary: `${p.type === 'transporter' ? 'Transporter' : 'Exporter'} reported a transport issue: ${transportIssueLabel(input.category)} (${input.severity})`,
      source: p.type === 'transporter' ? 'transporter_reported' : 'exporter_entered',
      remarks: input.description,
      documentId: doc?.id ?? null,
      exporterActionRequired: p.type === 'transporter' && input.severity !== 'low',
    });
    return i!;
  });
}

export async function setIssueStatus(p: Party, issueId: string, status: string, note: string | null) {
  return tx(async () => {
    const [i] = await db().select().from(transportIssues).where(eq(transportIssues.id, issueId)).for('update');
    if (!i) throw notFound('Issue');
    const a = await assignmentFor(p, i.assignmentId);
    if (i.status === status) return i;
    const [u] = await db().update(transportIssues).set({ status, updatedAt: new Date() }).where(eq(transportIssues.id, i.id)).returning();
    await db().insert(transportMessages).values({ id: newId('tmsg'), assignmentId: a.id, issueId: i.id, kind: 'status', authorType: p.type, authorName: label(p), body: `Status changed to ${status.replace(/_/g, ' ')}${note ? `: ${note}` : ''}` });
    await event(p, a, { eventType: 'transport.issue_status', summary: `Transport issue “${transportIssueLabel(i.category)}” marked ${status.replace(/_/g, ' ')}`, source: p.type === 'transporter' ? 'transporter_reported' : 'exporter_entered', remarks: note, prevValue: { status: i.status }, newValue: { status } });
    return u!;
  });
}

export async function postMessage(p: Party, assignmentId: string, input: z.infer<typeof transportMessageSchema>) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId, { lock: true });
    if (['withdrawn', 'cancelled', 'rejected', 'expired'].includes(a.status)) throw conflict('This assignment is closed');
    if (input.issueId) {
      const [i] = await db().select({ id: transportIssues.id }).from(transportIssues).where(and(eq(transportIssues.id, input.issueId), eq(transportIssues.assignmentId, a.id)));
      if (!i) throw notFound('Issue');
    }
    const [m] = await db().insert(transportMessages).values({ id: newId('tmsg'), assignmentId: a.id, issueId: input.issueId, kind: input.kind, authorType: p.type, authorName: label(p), body: input.body }).returning();
    if (p.type === 'transporter') {
      // Messages notify the exporter in the app; only clarification requests go on the shipment timeline.
      if (input.kind === 'clarification')
        await event(p, a, { eventType: 'transport.clarification', summary: `Transporter asked for clarification`, source: 'transporter_reported', remarks: input.body, exporterActionRequired: true });
      else await notifyExporterQuiet(a, `Message from ${p.orgName}`, input.body);
    }
    return m!;
  });
}

async function notifyExporterQuiet(a: Assignment, title: string, body: string) {
  const [s] = await db().select({ ref: exportShipments.ref }).from(exportShipments).where(eq(exportShipments.id, a.shipmentId));
  const members = await db().select({ id: users.id }).from(users).where(and(eq(users.orgId, a.exporterOrgId), eq(users.status, 'active')));
  for (const u of members)
    await db().insert(notifications).values({ id: newId('ntf'), userId: u.id, type: 'transporter', severity: 'info', title: `${s?.ref ?? ''}: ${title}`, body: body.slice(0, 300), link: `/shipments/${a.shipmentId}#transport`, shipmentId: a.shipmentId });
}

// ═════════════════════════════ read models ═════════════════════════════

const docView = (d: typeof crDocuments.$inferSelect) => ({
  id: d.id, groupId: d.groupId, version: d.version, docType: d.docType, typeLabel: crDocLabel(d.docType), title: d.title, filename: d.filename, mime: d.mime, sizeBytes: d.sizeBytes,
  uploaderType: d.uploaderType, uploaderName: d.uploaderName, sharedWithBroker: d.sharedWithBroker, status: d.status, supersededById: d.supersededById, scanStatus: d.scanStatus, createdAt: d.createdAt,
});

export async function assignmentDetail(p: Party, assignmentId: string) {
  const a = await assignmentFor(p, assignmentId);
  return buildDetail(a, p.type);
}

async function buildDetail(a: Assignment, viewer: 'exporter' | 'transporter') {
  const [inv, [s], [exp], schedules, vehicles, allMs, handovers, issues, messages, acks, events] = await Promise.all([
    latestInvitation(a.id),
    db().select().from(exportShipments).where(eq(exportShipments.id, a.shipmentId)),
    db().select({ name: organizations.name }).from(organizations).where(eq(organizations.id, a.exporterOrgId)),
    db().select().from(transportSchedules).where(eq(transportSchedules.assignmentId, a.id)).orderBy(desc(transportSchedules.createdAt)),
    db().select().from(transportVehicles).where(eq(transportVehicles.assignmentId, a.id)).orderBy(desc(transportVehicles.createdAt)),
    db().select().from(transportMilestones).where(eq(transportMilestones.assignmentId, a.id)).orderBy(transportMilestones.occurredAt),
    db().select().from(transportHandovers).where(eq(transportHandovers.assignmentId, a.id)).orderBy(desc(transportHandovers.createdAt)),
    db().select().from(transportIssues).where(eq(transportIssues.assignmentId, a.id)).orderBy(desc(transportIssues.createdAt)),
    db().select().from(transportMessages).where(eq(transportMessages.assignmentId, a.id)).orderBy(transportMessages.createdAt),
    pickupAcks(a.id),
    db().select().from(shipmentEvents).where(and(eq(shipmentEvents.shipmentId, a.shipmentId), sql`${shipmentEvents.newValue}->>'assignmentId' = ${a.id}`)).orderBy(desc(shipmentEvents.at)).limit(200),
  ]);
  const docs = await db().select().from(crDocuments).where(
    viewer === 'transporter'
      ? or(eq(crDocuments.transportAssignmentId, a.id), and(eq(crDocuments.shipmentId, a.shipmentId), eq(crDocuments.uploaderType, 'exporter'), eq(crDocuments.sharedWithTransporter, true)))!
      : eq(crDocuments.transportAssignmentId, a.id),
  ).orderBy(desc(crDocuments.createdAt));
  const correctedIds = new Set(allMs.map((m) => m.correctsId).filter(Boolean));
  const status = effectiveStatus(a, inv);
  // A transporter sees only what it needs to move the cargo: no commercial value, invoice or customs data.
  const shipment = {
    id: s!.id, ref: s!.ref, goodsDescription: s!.goodsDescription, packages: s!.packages, packageType: s!.packageType, grossWeightKg: s!.grossWeightKg, netWeightKg: s!.netWeightKg,
    volumeCbm: s!.volumeCbm, dimensions: s!.dimensions, mode: s!.mode, loadingPort: s!.loadingPort, destCountry: s!.destCountry, cargoReadyDate: s!.cargoReadyDate,
  };
  const pickedUp = allMs.some((m) => m.type === 'picked_up' && !correctedIds.has(m.id));
  const lastHandover = handovers[0];
  return {
    assignment: { ...a, status, statusLabel: TRANSPORT_ASSIGNMENT_STATUSES[status as keyof typeof TRANSPORT_ASSIGNMENT_STATUSES] ?? status },
    shipment,
    exporterName: exp?.name ?? '',
    invitation: inv && viewer === 'exporter' ? { sentAt: inv.createdAt, expiresAt: inv.expiresAt, delivery: inv.delivery, firstOpenedAt: inv.firstOpenedAt, redeemedAt: inv.redeemedAt, revokedAt: inv.revokedAt } : null,
    schedules,
    vehicles: vehicles.map((v) => ({ ...v, current: !v.replacedAt })),
    milestones: allMs.map((m) => ({ ...m, label: transportMilestoneLabel(m.type), corrected: correctedIds.has(m.id), acknowledged: acks.includes(m.id) })),
    handovers,
    issues: issues.map((i) => ({ ...i, categoryLabel: transportIssueLabel(i.category), messages: messages.filter((m) => m.issueId === i.id) })),
    messages: messages.filter((m) => !m.issueId),
    documents: docs.map(docView),
    events: events.map((e) => ({ id: e.id, at: e.at, occurredAt: e.occurredAt, actorName: e.actorName, actorRole: e.actorRole, actorType: e.actorType, summary: e.summary, source: e.source, remarks: e.remarks, documentId: e.documentId })),
    can: {
      withdraw: viewer === 'exporter' && ['invited', 'awaiting_response', 'accepted'].includes(a.status) && !pickedUp,
      reissue: viewer === 'exporter' && ['invited', 'awaiting_response', 'accepted'].includes(a.status),
      complete: viewer === 'transporter' && a.status === 'accepted' && !!lastHandover && ['acknowledged', 'resolved'].includes(lastHandover.ackStatus),
      recordHandover: viewer === 'transporter' && a.status === 'accepted' && pickedUp && (!lastHandover || ['disputed', 'resolved'].includes(lastHandover.ackStatus)),
    },
  };
}

/** Exporter view on the shipment page: current assignment in full, earlier ones as history. */
export async function shipmentTransport(p: Exporter, shipmentId: string) {
  await exporterShipment(p, shipmentId);
  const all = await db().select().from(transportAssignments).where(eq(transportAssignments.shipmentId, shipmentId)).orderBy(desc(transportAssignments.createdAt));
  const current = all.find((a) => ['invited', 'awaiting_response', 'accepted', 'completed'].includes(a.status)) ?? null;
  return {
    current: current ? await buildDetail(current, 'exporter') : null,
    history: all.filter((a) => a.id !== current?.id).map((a) => ({ id: a.id, businessName: a.businessName, contactName: a.contactName, status: a.status, statusLabel: TRANSPORT_ASSIGNMENT_STATUSES[a.status as keyof typeof TRANSPORT_ASSIGNMENT_STATUSES] ?? a.status, reason: a.closedReason ?? a.responseNote, createdAt: a.createdAt, updatedAt: a.updatedAt })),
  };
}

/** What the Customs Broker may see: a summary without vehicle or driver details, only when the exporter has shared it. */
export async function transportForBroker(shipmentId: string) {
  const [a] = await db().select().from(transportAssignments).where(and(eq(transportAssignments.shipmentId, shipmentId), eq(transportAssignments.shareWithBroker, true), inArray(transportAssignments.status, ['accepted', 'completed']))).orderBy(desc(transportAssignments.createdAt)).limit(1);
  if (!a) return null;
  const ms = await effectiveMilestones(a.id);
  const [h] = await db().select().from(transportHandovers).where(eq(transportHandovers.assignmentId, a.id)).orderBy(desc(transportHandovers.createdAt)).limit(1);
  return {
    transporter: a.businessName,
    status: TRANSPORT_ASSIGNMENT_STATUSES[a.status as keyof typeof TRANSPORT_ASSIGNMENT_STATUSES],
    deliveryLocation: a.deliveryLocation,
    milestones: ms.sort((x, y) => +x.occurredAt - +y.occurredAt).map((m) => ({ label: transportMilestoneLabel(m.type), occurredAt: m.occurredAt, location: m.location, source: m.source })),
    handover: h ? { receiverName: h.receiverName, receiverOrg: h.receiverOrg, location: h.location, handedAt: h.handedAt, packages: h.packages, ackStatus: h.ackStatus } : null,
  };
}
export async function brokerCanSeeTransportEvents(shipmentId: string) {
  return !!(await transportForBroker(shipmentId));
}
