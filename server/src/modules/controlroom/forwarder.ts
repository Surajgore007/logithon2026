import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIVE_FORWARDER_STATUSES, FORWARDER_DOC_TYPE_IDS, forwarderBookingSchema, forwarderDocLabel, forwarderDocTypesFor, forwarderInviteSchema,
  forwarderMessageSchema, forwarderMilestoneLabel, forwarderMilestoneSchema, forwarderRoleLabel,
} from '@softlink/shared';
import { config } from '../../config';
import { afterCommit, db, tx } from '../../db/client';
import {
  crDocuments, exportShipments, forwarderAssignments, forwarderBookings, forwarderInvitations, forwarderMessages, forwarderMilestones, forwarderSessions,
} from '../../db/schema';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { channelModes, send } from '../../platform/channels';
import { scanBuffer } from '../../platform/scanner';
import { storage } from '../../platform/storage';
import { exporterShipment, recordEvent, safeFilename, verifyFileType, type ForwarderPrincipal, type Principal } from './context';
import { inviteDeliveryAvailable } from './service';

/**
 * Freight Forwarder / Carrier collaboration. Same partner-access model as the Customs Broker,
 * Transporter and Warehouse: shipment-specific magic link → emailed one-time code → restricted session.
 * Bookings and milestones are append-only; every update is labelled "forwarder reported" unless
 * a document is attached as evidence. Nothing here is carrier- or system-verified.
 */
type Exporter = Extract<Principal, { type: 'exporter' }>;
type Party = Exporter | ForwarderPrincipal;
type Assignment = typeof forwarderAssignments.$inferSelect;

const label = (p: Party) => `${p.name} (${p.orgName})`;
const ACTIVE = ACTIVE_FORWARDER_STATUSES as readonly string[];

function requireStatus(a: Assignment, ...allowed: string[]) {
  if (!allowed.includes(a.status)) throw conflict(`This action is not available while the assignment is ${a.status.replace('_', ' ')}`);
}

async function assignmentFor(p: Party, assignmentId: string, opts: { lock?: boolean } = {}) {
  if (p.type === 'forwarder' && p.assignmentId !== assignmentId) throw notFound('Forwarder assignment');
  const q = db().select().from(forwarderAssignments).where(eq(forwarderAssignments.id, assignmentId));
  const [a] = opts.lock ? await q.for('update') : await q;
  if (!a) throw notFound('Forwarder assignment');
  if (p.type === 'exporter' && a.exporterOrgId !== p.orgId) throw notFound('Forwarder assignment');
  if (p.type === 'forwarder' && a.shipmentId !== p.shipmentId) throw notFound('Forwarder assignment');
  return a;
}

async function revokeAllTokens(assignmentId: string) {
  const now = new Date();
  await db().update(forwarderInvitations).set({ revokedAt: now }).where(and(eq(forwarderInvitations.assignmentId, assignmentId), isNull(forwarderInvitations.revokedAt)));
  await db().update(forwarderSessions).set({ revokedAt: now }).where(and(eq(forwarderSessions.assignmentId, assignmentId), isNull(forwarderSessions.revokedAt)));
}

async function issueInvitation(e: Exporter, a: Assignment, ref: string, deliveryMode: 'email' | 'copy_only') {
  await revokeAllTokens(a.id);
  const rawToken = randomToken(32);
  const expiresAt = new Date(Date.now() + config.brokerInviteDays * 86_400_000);
  const link = `${config.publicUrl}/forwarder-invite#${rawToken}`;
  const delivery = deliveryMode === 'copy_only' ? 'link_copied' : channelModes().email === 'dev_outbox' ? 'dev_outbox' : 'email_sent';
  const [inv] = await db()
    .insert(forwarderInvitations)
    .values({ id: newId('finv'), assignmentId: a.id, shipmentId: a.shipmentId, email: a.email, tokenHash: sha256(rawToken), delivery, expiresAt, linkSharedAt: deliveryMode === 'copy_only' ? new Date() : null, createdBy: e.userId })
    .returning();
  if (deliveryMode === 'email') {
    afterCommit(async () => {
      try {
        await send('email', {
          to: a.email,
          subject: `Freight booking request for shipment ${ref} (${e.orgName})`,
          body:
            `${e.orgName} has invited ${a.companyName} as ${forwarderRoleLabel(a.role)} for shipment ${ref}.\n\n` +
            `Open this shipment-specific link and confirm the one-time code sent to ${a.email} (no account required):\n${link}\n\n` +
            `The link is valid until ${expiresAt.toDateString()}.`,
        });
      } catch {
        await db().update(forwarderInvitations).set({ delivery: 'email_failed' }).where(eq(forwarderInvitations.id, inv!.id));
      }
    });
  }
  return { inv: inv!, link };
}

function invitationState(inv: typeof forwarderInvitations.$inferSelect | undefined, aStatus: string) {
  if (!inv) return null;
  if (aStatus === 'withdrawn' || inv.revokedAt) return 'revoked';
  if (inv.expiresAt < new Date() && !inv.firstAcceptedAt) return 'expired';
  if (aStatus === 'accepted' || aStatus === 'completed') return aStatus;
  if (aStatus === 'rejected') return 'rejected';
  if (inv.firstAcceptedAt) return 'redeemed';
  if (inv.firstOpenedAt) return 'opened';
  if (inv.linkSharedAt || inv.delivery === 'link_copied') return 'shared_manually';
  return inv.delivery;
}

// ═════════════════════════════ exporter side ═════════════════════════════

export async function shipmentForwarder(e: Exporter, shipmentId: string) {
  await exporterShipment(e, shipmentId);
  const rows = await db().select().from(forwarderAssignments).where(eq(forwarderAssignments.shipmentId, shipmentId)).orderBy(desc(forwarderAssignments.createdAt));
  const current = rows.find((r) => ACTIVE.includes(r.status) || r.status === 'completed') ?? null;
  return {
    active: current ? await forwarderAssignmentDetail(e, current.id) : null,
    history: rows.filter((r) => r.id !== current?.id).map((r) => ({ id: r.id, companyName: r.companyName, role: r.role, status: r.status, responseNote: r.responseNote, closedReason: r.closedReason, createdAt: r.createdAt, updatedAt: r.updatedAt })),
    inviteDeliveryAvailable: inviteDeliveryAvailable(),
  };
}

export async function inviteForwarder(e: Exporter, shipmentId: string, input: z.infer<typeof forwarderInviteSchema>) {
  if (!inviteDeliveryAvailable()) throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so the forwarder cannot receive its one-time verification code.');
  return tx(async () => {
    const s = await exporterShipment(e, shipmentId, { lock: true });
    if (s.status !== 'active') throw badRequest('Create the shipment first before inviting a forwarder or carrier');
    const existing = await db().select({ status: forwarderAssignments.status }).from(forwarderAssignments).where(eq(forwarderAssignments.shipmentId, shipmentId));
    if (existing.some((r) => ACTIVE.includes(r.status))) throw conflict('This shipment already has an active forwarder / carrier assignment. Withdraw it before inviting another.');
    const [a] = await db()
      .insert(forwarderAssignments)
      .values({
        id: newId('fasg'), shipmentId, exporterOrgId: e.orgId, companyName: input.companyName, contactName: input.contactName, email: input.email.toLowerCase(), mobile: input.mobile,
        role: input.role, scope: input.scope, carrierName: input.carrierName, bookingInstructions: input.bookingInstructions, createdBy: e.userId,
      })
      .returning();
    const { inv, link } = await issueInvitation(e, a!, s.ref, input.deliveryMode);
    await recordEvent(e, {
      shipmentId, eventType: 'forwarder.invited', summary: `Invited ${forwarderRoleLabel(a!.role)}: ${a!.companyName}`, source: 'exporter_entered',
      newValue: { assignmentId: a!.id, role: a!.role, scope: a!.scope },
    });
    return { assignment: a!, invitation: { id: inv.id, expiresAt: inv.expiresAt, delivery: inv.delivery, state: invitationState(inv, a!.status) }, inviteLink: link };
  });
}

export async function reissueForwarderInvitation(e: Exporter, assignmentId: string) {
  if (!inviteDeliveryAvailable()) throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server.');
  return tx(async () => {
    const a = await assignmentFor(e, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response', 'accepted');
    const [s] = await db().select({ ref: exportShipments.ref }).from(exportShipments).where(eq(exportShipments.id, a.shipmentId));
    const { inv, link } = await issueInvitation(e, a, s!.ref, 'email');
    await recordEvent(e, { shipmentId: a.shipmentId, eventType: 'forwarder.invitation_reissued', summary: `Reissued forwarder / carrier link for ${a.companyName} (older links revoked)`, source: 'exporter_entered' });
    return { invitation: { id: inv.id, expiresAt: inv.expiresAt, delivery: inv.delivery, state: invitationState(inv, a.status) }, inviteLink: link };
  });
}

export async function markForwarderLinkShared(e: Exporter, assignmentId: string) {
  const a = await assignmentFor(e, assignmentId);
  const [inv] = await db().select().from(forwarderInvitations).where(and(eq(forwarderInvitations.assignmentId, a.id), isNull(forwarderInvitations.revokedAt))).orderBy(desc(forwarderInvitations.createdAt));
  if (!inv) throw badRequest('No active invitation link');
  if (!inv.linkSharedAt) await db().update(forwarderInvitations).set({ linkSharedAt: new Date() }).where(eq(forwarderInvitations.id, inv.id));
  return { ok: true };
}

export async function withdrawForwarder(e: Exporter, assignmentId: string, reason: string) {
  return tx(async () => {
    const a = await assignmentFor(e, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response', 'accepted');
    await revokeAllTokens(a.id);
    const [u] = await db().update(forwarderAssignments).set({ status: 'withdrawn', closedReason: reason, updatedAt: new Date() }).where(eq(forwarderAssignments.id, a.id)).returning();
    await recordEvent(e, { shipmentId: a.shipmentId, eventType: 'forwarder.withdrawn', summary: `Withdrew forwarder / carrier access for ${a.companyName}`, source: 'exporter_entered', remarks: reason });
    return u!;
  });
}

export async function setDocForwarderSharing(e: Exporter, documentId: string, shared: boolean) {
  return tx(async () => {
    const [d] = await db().select().from(crDocuments).where(eq(crDocuments.id, documentId)).for('update');
    if (!d) throw notFound('Document');
    await exporterShipment(e, d.shipmentId);
    if (d.uploaderType !== 'exporter') throw badRequest('Only your own documents can be shared with the forwarder');
    if (d.sharedWithForwarder === shared) return d;
    const [u] = await db().update(crDocuments).set({ sharedWithForwarder: shared }).where(eq(crDocuments.id, d.id)).returning();
    await recordEvent(e, {
      shipmentId: d.shipmentId, eventType: shared ? 'forwarder.document_shared' : 'forwarder.document_unshared',
      summary: shared ? `Shared ${d.title} (v${d.version}) with the forwarder / carrier` : `Removed forwarder / carrier access to ${d.title}`, source: 'exporter_entered', documentId: d.id,
    });
    return u!;
  });
}

// ═════════════════════════════ shared detail (scoped) ═════════════════════════════

export async function forwarderAssignmentDetail(p: Party, assignmentId: string) {
  const a = await assignmentFor(p, assignmentId);
  const [s] = await db()
    .select({
      id: exportShipments.id, ref: exportShipments.ref, mode: exportShipments.mode, originCountry: exportShipments.originCountry, destCountry: exportShipments.destCountry,
      dispatchPlace: exportShipments.dispatchPlace, loadingPort: exportShipments.loadingPort, destPort: exportShipments.destPort, goodsDescription: exportShipments.goodsDescription,
      hsCode: exportShipments.hsCode, packages: exportShipments.packages, packageType: exportShipments.packageType, grossWeightKg: exportShipments.grossWeightKg, volumeCbm: exportShipments.volumeCbm,
      dimensions: exportShipments.dimensions, incoterm: exportShipments.incoterm, incotermPlace: exportShipments.incotermPlace, cargoReadyDate: exportShipments.cargoReadyDate, targetShipDate: exportShipments.targetShipDate,
    })
    .from(exportShipments)
    .where(eq(exportShipments.id, a.shipmentId));
  const [invs, bookings, milestones, messages, allDocs] = await Promise.all([
    db().select().from(forwarderInvitations).where(eq(forwarderInvitations.assignmentId, a.id)).orderBy(desc(forwarderInvitations.createdAt)),
    db().select().from(forwarderBookings).where(eq(forwarderBookings.assignmentId, a.id)).orderBy(desc(forwarderBookings.version)),
    db().select().from(forwarderMilestones).where(eq(forwarderMilestones.assignmentId, a.id)).orderBy(desc(forwarderMilestones.occurredAt)),
    db().select().from(forwarderMessages).where(eq(forwarderMessages.assignmentId, a.id)).orderBy(desc(forwarderMessages.createdAt)),
    db().select().from(crDocuments).where(eq(crDocuments.shipmentId, a.shipmentId)).orderBy(desc(crDocuments.createdAt)),
  ]);
  const documents = allDocs
    .filter((d) => d.forwarderAssignmentId === a.id || (d.uploaderType === 'exporter' && d.sharedWithForwarder))
    .map((d) => ({
      id: d.id, groupId: d.groupId, version: d.version, docType: d.docType, typeLabel: forwarderDocLabel(d.docType), title: d.title, filename: d.filename, mime: d.mime, sizeBytes: d.sizeBytes,
      uploaderType: d.uploaderType, uploaderName: d.uploaderName, status: d.status, scanStatus: d.scanStatus, createdAt: d.createdAt, sharedWithBroker: d.sharedWithBroker, forwarderAssignmentId: d.forwarderAssignmentId,
    }));
  const inv = invs[0];
  return {
    assignment: a,
    shipment: s!,
    invitation: inv && p.type === 'exporter'
      ? { id: inv.id, email: inv.email, expiresAt: inv.expiresAt, delivery: inv.delivery, state: invitationState(inv, a.status), firstOpenedAt: inv.firstOpenedAt, firstAcceptedAt: inv.firstAcceptedAt }
      : null,
    booking: bookings[0] ?? null,
    bookingHistory: bookings.slice(1),
    milestones,
    messages,
    documents,
    allowedDocTypes: forwarderDocTypesFor(s!.mode, a.role).map((d) => ({ id: d.id, label: d.label })),
  };
}

// ═════════════════════════════ forwarder / carrier actions ═════════════════════════════

export async function respondToForwarderAssignment(f: ForwarderPrincipal, assignmentId: string, decision: 'accept' | 'reject', reason: string | null) {
  return tx(async () => {
    const a = await assignmentFor(f, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response');
    const status = decision === 'accept' ? 'accepted' : 'rejected';
    const [u] = await db().update(forwarderAssignments).set({ status, responseNote: reason, respondedByName: f.name, respondedAt: new Date(), updatedAt: new Date() }).where(eq(forwarderAssignments.id, a.id)).returning();
    await recordEvent(f, {
      shipmentId: a.shipmentId, eventType: `forwarder.${status}`, summary: `${a.companyName} ${status} the ${forwarderRoleLabel(a.role).toLowerCase()} assignment`,
      source: 'forwarder_reported', remarks: reason, exporterActionRequired: decision === 'reject',
    });
    return u!;
  });
}

export async function recordForwarderBooking(f: ForwarderPrincipal, assignmentId: string, input: z.infer<typeof forwarderBookingSchema>) {
  return tx(async () => {
    const a = await assignmentFor(f, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const [prev] = await db().select().from(forwarderBookings).where(eq(forwarderBookings.assignmentId, a.id)).orderBy(desc(forwarderBookings.version)).limit(1);
    if (prev && !input.changeReason) throw badRequest('Give the reason for changing the booking (e.g. rollover, vessel change)');
    if (input.etd && input.eta && input.eta < input.etd) throw badRequest('The estimated arrival cannot be before the estimated departure');
    const [b] = await db().insert(forwarderBookings).values({ id: newId('fbk'), assignmentId: a.id, shipmentId: a.shipmentId, version: (prev?.version ?? 0) + 1, ...input, recordedByName: label(f) }).returning();
    const what = [input.carrierName, input.vesselName && `${input.vesselName}${input.voyageNo ? ` / ${input.voyageNo}` : ''}`, input.flightNo && `flight ${input.flightNo}`, input.etd && `ETD ${input.etd}`, input.eta && `ETA ${input.eta}`].filter(Boolean).join(' · ');
    await recordEvent(f, {
      shipmentId: a.shipmentId, eventType: prev ? 'forwarder.booking_changed' : 'forwarder.booking_recorded',
      summary: `${prev ? 'Booking updated' : 'Booking recorded'}: ${input.bookingRef}${what ? ` (${what})` : ''}`, source: 'forwarder_reported',
      remarks: input.changeReason ?? input.remarks, prevValue: prev ? { bookingRef: prev.bookingRef, etd: prev.etd, eta: prev.eta, vessel: prev.vesselName, flight: prev.flightNo } : null,
      newValue: { assignmentId: a.id, bookingId: b!.id, version: b!.version }, exporterActionRequired: !!prev,
    });
    return b!;
  });
}

export async function recordForwarderMilestone(f: ForwarderPrincipal, assignmentId: string, input: z.infer<typeof forwarderMilestoneSchema>) {
  return tx(async () => {
    const a = await assignmentFor(f, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    if (input.idempotencyKey) {
      const [dup] = await db().select().from(forwarderMilestones).where(and(eq(forwarderMilestones.assignmentId, a.id), eq(forwarderMilestones.idempotencyKey, input.idempotencyKey)));
      if (dup) return dup;
    }
    const occurredAt = input.occurredAt ?? new Date();
    if (occurredAt.getTime() > Date.now() + 10 * 60_000) throw badRequest('The event time cannot be in the future');
    const existing = await db().select({ type: forwarderMilestones.type }).from(forwarderMilestones).where(eq(forwarderMilestones.assignmentId, a.id));
    const has = (t: string) => existing.some((m) => m.type === t);
    if (['departed', 'arrived_destination', 'delivered_destination'].includes(input.type) && !(await db().select({ id: forwarderBookings.id }).from(forwarderBookings).where(eq(forwarderBookings.assignmentId, a.id)).limit(1)).length)
      throw conflict('Record the booking before reporting departure or arrival');
    if (input.type === 'arrived_destination' && !has('departed')) throw conflict('Report the departure before the arrival');
    if (input.type === 'delivered_destination' && !has('arrived_destination')) throw conflict('Report the arrival before delivery at destination');
    let docId: string | null = null;
    if (input.documentId) {
      const [d] = await db().select().from(crDocuments).where(and(eq(crDocuments.id, input.documentId), eq(crDocuments.forwarderAssignmentId, a.id)));
      if (!d) throw badRequest('Attach a document uploaded for this assignment');
      docId = d.id;
    }
    const source = docId ? 'forwarder_evidence' : 'forwarder_reported';
    const [m] = await db()
      .insert(forwarderMilestones)
      .values({ id: newId('fms'), assignmentId: a.id, shipmentId: a.shipmentId, type: input.type, occurredAt, location: input.location, remarks: input.remarks, documentId: docId, idempotencyKey: input.idempotencyKey, source, recordedByName: label(f) })
      .returning();
    await recordEvent(f, {
      shipmentId: a.shipmentId, eventType: `forwarder.milestone.${input.type}`, summary: `${forwarderMilestoneLabel(input.type)}${input.location ? ` – ${input.location}` : ''}`,
      source, occurredAt, documentId: docId, remarks: input.remarks, newValue: { assignmentId: a.id, milestoneId: m!.id }, exporterActionRequired: input.type === 'delay_reported',
    });
    return m!;
  });
}

export async function completeForwarderAssignment(f: ForwarderPrincipal, assignmentId: string) {
  return tx(async () => {
    const a = await assignmentFor(f, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const ms = await db().select({ type: forwarderMilestones.type }).from(forwarderMilestones).where(eq(forwarderMilestones.assignmentId, a.id));
    if (!ms.some((m) => m.type === 'departed')) throw conflict('Report the departure before completing the assignment');
    const [u] = await db().update(forwarderAssignments).set({ status: 'completed', updatedAt: new Date() }).where(eq(forwarderAssignments.id, a.id)).returning();
    await recordEvent(f, { shipmentId: a.shipmentId, eventType: 'forwarder.completed', summary: `${a.companyName} marked the forwarder / carrier assignment completed`, source: 'forwarder_reported' });
    return u!;
  });
}

export async function uploadForwarderDocument(
  f: ForwarderPrincipal,
  assignmentId: string,
  file: { buffer: Buffer; originalname: string; size: number },
  meta: { docType: string; title?: string | null; replacesDocumentId?: string | null },
) {
  if (!(FORWARDER_DOC_TYPE_IDS as readonly string[]).includes(meta.docType)) throw badRequest('Choose a shipping document type');
  if (!file.size) throw badRequest('The file is empty');
  if (file.size > config.maxUploadBytes) throw new AppError(413, 'too_large', `File is larger than ${config.maxUploadBytes / 1048576} MB`);
  const filename = safeFilename(file.originalname);
  const mime = await verifyFileType(file.buffer, filename);
  const scan = await scanBuffer(file.buffer);
  if (scan === 'infected') throw badRequest('This file was flagged by the malware scanner and was not stored');
  return tx(async () => {
    const a = await assignmentFor(f, assignmentId, { lock: true });
    requireStatus(a, 'accepted', 'completed');
    const [s] = await db().select({ mode: exportShipments.mode }).from(exportShipments).where(eq(exportShipments.id, a.shipmentId));
    if (!forwarderDocTypesFor(s!.mode, a.role).some((d) => d.id === meta.docType)) throw badRequest('That document type does not apply to this shipment mode or your role');
    let groupId = newId('dgrp');
    let version = 1;
    let replaced: typeof crDocuments.$inferSelect | undefined;
    if (meta.replacesDocumentId) {
      [replaced] = await db().select().from(crDocuments).where(and(eq(crDocuments.id, meta.replacesDocumentId), eq(crDocuments.forwarderAssignmentId, a.id))).for('update');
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
        id, shipmentId: a.shipmentId, groupId, version, docType: replaced?.docType ?? meta.docType, title: meta.title || replaced?.title || forwarderDocLabel(meta.docType), filename, mime, sizeBytes: file.size,
        sha256: sha256(file.buffer), storageKey: key, uploaderType: 'forwarder', uploaderId: a.id, uploaderName: label(f), sharedWithBroker: replaced?.sharedWithBroker ?? false,
        sharedWithTransporter: false, sharedWithWarehouse: false, sharedWithForwarder: true, forwarderAssignmentId: a.id, status: 'uploaded', scanStatus: scan,
      })
      .returning();
    if (replaced) await db().update(crDocuments).set({ status: 'superseded', supersededById: id }).where(eq(crDocuments.id, replaced.id));
    await recordEvent(f, { shipmentId: a.shipmentId, eventType: 'forwarder.document_uploaded', summary: `Forwarder / carrier uploaded ${d!.title}${version > 1 ? ` (v${version})` : ''}`, source: 'forwarder_evidence', documentId: d!.id });
    return d!;
  });
}

/** A forwarder may open its own uploads and exporter documents explicitly shared with it – nothing else. */
export async function docForForwarder(f: ForwarderPrincipal, documentId: string) {
  const [d] = await db().select().from(crDocuments).where(eq(crDocuments.id, documentId));
  if (!d || d.shipmentId !== f.shipmentId) throw notFound('Document');
  const ok = d.forwarderAssignmentId === f.assignmentId || (d.uploaderType === 'exporter' && d.sharedWithForwarder);
  if (!ok) throw notFound('Document');
  return d;
}

export async function postForwarderMessage(p: Party, assignmentId: string, input: z.infer<typeof forwarderMessageSchema>) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId);
    requireStatus(a, 'invited', 'awaiting_response', 'accepted', 'completed');
    const [m] = await db().insert(forwarderMessages).values({ id: newId('fmsg'), assignmentId: a.id, kind: input.kind, authorType: p.type, authorName: label(p), body: input.body }).returning();
    await recordEvent(p, {
      shipmentId: a.shipmentId, eventType: 'forwarder.message',
      summary: `${p.type === 'forwarder' ? 'Forwarder / carrier' : 'Exporter'} sent a ${input.kind === 'clarification' ? 'clarification request' : 'message'}`,
      source: p.type === 'forwarder' ? 'forwarder_reported' : 'exporter_entered', remarks: input.body, exporterActionRequired: p.type === 'forwarder' && input.kind === 'clarification',
    });
    return m!;
  });
}
