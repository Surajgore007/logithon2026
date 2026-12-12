import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIVE_WAREHOUSE_STATUSES, WAREHOUSE_DOC_TYPE_IDS, warehouseHandoverSchema, warehouseInviteSchema,
  warehouseMessageSchema, warehouseMilestoneLabel, warehouseMilestoneSchema, warehouseResponsibilityLabel,
} from '@softlink/shared';
import { config } from '../../config';
import { afterCommit, db, tx } from '../../db/client';
import {
  crDocuments, exportShipments, warehouseAssignments, warehouseHandovers, warehouseInvitations,
  warehouseMessages, warehouseMilestones, warehouseSessions,
} from '../../db/schema';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { channelModes, send } from '../../platform/channels';
import { scanBuffer } from '../../platform/scanner';
import { storage } from '../../platform/storage';
import { exporterShipment, recordEvent, safeFilename, verifyFileType, type Principal, type WarehousePrincipal } from './context';
import { inviteDeliveryAvailable } from './service';

type Exporter = Extract<Principal, { type: 'exporter' }>;
type Party = Exporter | WarehousePrincipal;

const label = (p: Party) => (p.type === 'warehouse' ? `${p.name} (${p.orgName})` : `${p.name} (${p.orgName})`);

function requireStatus(a: typeof warehouseAssignments.$inferSelect, ...allowed: string[]) {
  if (!allowed.includes(a.status)) throw conflict(`This action is not available while the assignment is ${a.status.replace('_', ' ')}`);
}

async function assignmentFor(p: Party, assignmentId: string, opts: { lock?: boolean } = {}) {
  if (p.type === 'warehouse' && p.assignmentId !== assignmentId) throw notFound('Warehouse assignment');
  const q = db().select().from(warehouseAssignments).where(eq(warehouseAssignments.id, assignmentId));
  const [a] = opts.lock ? await q.for('update') : await q;
  if (!a) throw notFound('Warehouse assignment');
  if (p.type === 'exporter' && a.exporterOrgId !== p.orgId) throw notFound('Warehouse assignment');
  if (p.type === 'warehouse' && a.shipmentId !== p.shipmentId) throw notFound('Warehouse assignment');
  return a;
}

async function warehouseDocOnAssignment(a: typeof warehouseAssignments.$inferSelect, docId: string) {
  const [d] = await db().select().from(crDocuments).where(and(eq(crDocuments.id, docId), eq(crDocuments.shipmentId, a.shipmentId)));
  if (!d || d.warehouseAssignmentId !== a.id) throw badRequest('Attach a document uploaded for this warehouse assignment');
  return d;
}

async function revokeAllTokens(assignmentId: string) {
  const now = new Date();
  await db().update(warehouseInvitations).set({ revokedAt: now }).where(and(eq(warehouseInvitations.assignmentId, assignmentId), isNull(warehouseInvitations.revokedAt)));
  await db().update(warehouseSessions).set({ revokedAt: now }).where(and(eq(warehouseSessions.assignmentId, assignmentId), isNull(warehouseSessions.revokedAt)));
}

async function issueInvitation(
  e: Exporter,
  a: typeof warehouseAssignments.$inferSelect,
  s: { ref: string; goodsDescription: string | null },
  deliveryMode: 'email' | 'copy_only',
) {
  await revokeAllTokens(a.id);
  const rawToken = randomToken(32);
  const expiresAt = new Date(Date.now() + config.brokerInviteDays * 86_400_000);
  const link = `${config.publicUrl}/warehouse-invite#${rawToken}`;
  const mode = channelModes().email;
  let delivery: string = deliveryMode === 'copy_only' ? 'link_copied' : mode === 'dev_outbox' ? 'dev_outbox' : 'email_sent';
  const [inv] = await db()
    .insert(warehouseInvitations)
    .values({
      id: newId('winv'),
      assignmentId: a.id,
      shipmentId: a.shipmentId,
      email: a.email,
      tokenHash: sha256(rawToken),
      delivery,
      expiresAt,
      linkSharedAt: deliveryMode === 'copy_only' ? new Date() : null,
      createdBy: e.userId,
    })
    .returning();

  if (deliveryMode === 'email') {
    afterCommit(async () => {
      try {
        await send('email', {
          to: a.email,
          subject: `Warehouse / CFS assignment for shipment ${s.ref} (${e.orgName})`,
          body:
            `${e.orgName} has invited ${a.facilityName} to coordinate receiving, ${warehouseResponsibilityLabel(a.responsibility).toLowerCase()} and handover for shipment ${s.ref}` +
            `${s.goodsDescription ? ` (${s.goodsDescription.slice(0, 120)})` : ''}.\n\n` +
            `Open this shipment-specific link and confirm the one-time code sent to ${a.email} (no account required):\n${link}\n\n` +
            `The link is valid until ${expiresAt.toDateString()}.`,
        });
      } catch {
        await db().update(warehouseInvitations).set({ delivery: 'email_failed' }).where(eq(warehouseInvitations.id, inv!.id));
      }
    });
  }
  return { inv: inv!, link };
}

function invitationState(inv: typeof warehouseInvitations.$inferSelect | undefined, aStatus: string) {
  if (!inv) return null;
  if (aStatus === 'withdrawn' || inv.revokedAt) return 'revoked';
  if (inv.expiresAt < new Date()) return 'expired';
  if (aStatus === 'accepted') return 'accepted';
  if (aStatus === 'rejected') return 'rejected';
  if (inv.firstAcceptedAt) return 'redeemed';
  if (inv.firstOpenedAt) return 'opened';
  if (inv.linkSharedAt || inv.delivery === 'link_copied') return 'shared_manually';
  return inv.delivery;
}

// ═════════════════════════════ Exporter-side Warehouse management ═════════════════════════════

export async function shipmentWarehouse(e: Exporter, shipmentId: string) {
  await exporterShipment(e, shipmentId);
  const rows = await db().select().from(warehouseAssignments).where(eq(warehouseAssignments.shipmentId, shipmentId)).orderBy(desc(warehouseAssignments.createdAt));
  const active = rows.find((r) => (ACTIVE_WAREHOUSE_STATUSES as readonly string[]).includes(r.status)) ?? rows[0] ?? null;
  if (!active) return { active: null, history: [], inviteDeliveryAvailable: inviteDeliveryAvailable() };
  const detail = await warehouseAssignmentDetail(e, active.id);
  const history = rows
    .filter((r) => r.id !== active.id)
    .map((r) => ({ id: r.id, facilityName: r.facilityName, status: r.status, respondedAt: r.respondedAt, responseNote: r.responseNote, closedReason: r.closedReason, createdAt: r.createdAt }));
  return { active: detail, history, inviteDeliveryAvailable: inviteDeliveryAvailable() };
}

export async function inviteWarehouse(e: Exporter, shipmentId: string, input: z.infer<typeof warehouseInviteSchema>) {
  if (!inviteDeliveryAvailable()) {
    throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so the warehouse cannot receive its one-time verification code.');
  }
  return tx(async () => {
    const s = await exporterShipment(e, shipmentId, { lock: true });
    if (s.status !== 'active') throw badRequest('Create the shipment first before inviting a Warehouse / CFS partner');
    const existing = await db().select().from(warehouseAssignments).where(eq(warehouseAssignments.shipmentId, shipmentId));
    const current = existing.find((r) => (ACTIVE_WAREHOUSE_STATUSES as readonly string[]).includes(r.status));
    if (current) throw conflict('This shipment already has an active Warehouse / CFS assignment. Withdraw it before inviting another facility.');

    const [a] = await db()
      .insert(warehouseAssignments)
      .values({
        id: newId('wasg'),
        shipmentId,
        exporterOrgId: e.orgId,
        status: 'invited',
        facilityName: input.facilityName,
        contactName: input.contactName,
        email: input.email.toLowerCase(),
        mobile: input.mobile ?? null,
        facilityAddress: input.facilityAddress,
        expectedArrivalDate: input.expectedArrivalDate ?? null,
        expectedPackages: input.expectedPackages ?? null,
        responsibility: input.responsibility,
        stuffingLocation: input.stuffingLocation,
        handlingInstructions: input.handlingInstructions ?? null,
        createdBy: e.userId,
      })
      .returning();

    const { inv, link } = await issueInvitation(e, a!, s, input.deliveryMode);
    await recordEvent(e, {
      shipmentId,
      eventType: 'warehouse.invited',
      summary: `Invited Warehouse / CFS ${a!.facilityName} (${warehouseResponsibilityLabel(a!.responsibility)})`,
      source: 'exporter_entered',
      newValue: { assignmentId: a!.id, facilityName: a!.facilityName, responsibility: a!.responsibility },
    });
    return { assignment: a!, invitation: { id: inv.id, expiresAt: inv.expiresAt, delivery: inv.delivery, state: invitationState(inv, a!.status) }, inviteLink: link };
  });
}

export async function reissueWarehouseInvitation(e: Exporter, assignmentId: string) {
  if (!inviteDeliveryAvailable()) throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server.');
  return tx(async () => {
    const a = await assignmentFor(e, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response', 'accepted');
    const [s] = await db().select({ ref: exportShipments.ref, goodsDescription: exportShipments.goodsDescription }).from(exportShipments).where(eq(exportShipments.id, a.shipmentId));
    const { inv, link } = await issueInvitation(e, a, s!, 'email');
    await recordEvent(e, {
      shipmentId: a.shipmentId,
      eventType: 'warehouse.invitation_reissued',
      summary: `Reissued Warehouse / CFS invitation link for ${a.facilityName} (older links revoked)`,
      source: 'exporter_entered',
    });
    return { invitation: { id: inv.id, expiresAt: inv.expiresAt, delivery: inv.delivery, state: invitationState(inv, a.status) }, inviteLink: link };
  });
}

export async function markWarehouseLinkShared(e: Exporter, assignmentId: string) {
  return tx(async () => {
    const a = await assignmentFor(e, assignmentId, { lock: true });
    const [inv] = await db().select().from(warehouseInvitations).where(and(eq(warehouseInvitations.assignmentId, a.id), isNull(warehouseInvitations.revokedAt))).orderBy(desc(warehouseInvitations.createdAt));
    if (!inv) throw badRequest('No active invitation link');
    if (!inv.linkSharedAt) await db().update(warehouseInvitations).set({ linkSharedAt: new Date() }).where(eq(warehouseInvitations.id, inv.id));
    return { ok: true };
  });
}

export async function revokeWarehouseAssignment(e: Exporter, assignmentId: string, reason: string) {
  return tx(async () => {
    const a = await assignmentFor(e, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response', 'accepted');
    await revokeAllTokens(a.id);
    const [updated] = await db()
      .update(warehouseAssignments)
      .set({ status: 'withdrawn', closedReason: reason, updatedAt: new Date() })
      .where(eq(warehouseAssignments.id, a.id))
      .returning();
    await recordEvent(e, {
      shipmentId: a.shipmentId,
      eventType: 'warehouse.withdrawn',
      summary: `Withdrew Warehouse / CFS access for ${a.facilityName}`,
      source: 'exporter_entered',
      remarks: reason,
    });
    return updated!;
  });
}

export async function setDocWarehouseSharing(e: Exporter, documentId: string, shared: boolean) {
  return tx(async () => {
    const [d] = await db().select().from(crDocuments).where(eq(crDocuments.id, documentId)).for('update');
    if (!d) throw notFound('Document');
    await exporterShipment(e, d.shipmentId);
    if (d.uploaderType !== 'exporter') throw badRequest('Warehouse-uploaded documents are already visible to the warehouse');
    const [updated] = await db().update(crDocuments).set({ sharedWithWarehouse: shared }).where(eq(crDocuments.id, d.id)).returning();
    await recordEvent(e, {
      shipmentId: d.shipmentId,
      eventType: shared ? 'warehouse.document_shared' : 'warehouse.document_unshared',
      summary: shared ? `Shared ${d.title} (v${d.version}) with Warehouse / CFS` : `Removed Warehouse / CFS access to ${d.title}`,
      source: 'exporter_entered',
      documentId: d.id,
    });
    return updated!;
  });
}

// ═════════════════════════════ Shared Assignment Detail (Scoped) ═════════════════════════════

export async function warehouseAssignmentDetail(p: Party, assignmentId: string) {
  const a = await assignmentFor(p, assignmentId);
  const [s] = await db()
    .select({
      id: exportShipments.id,
      ref: exportShipments.ref,
      mode: exportShipments.mode,
      originCountry: exportShipments.originCountry,
      destCountry: exportShipments.destCountry,
      dispatchPlace: exportShipments.dispatchPlace,
      loadingPort: exportShipments.loadingPort,
      destPort: exportShipments.destPort,
      goodsDescription: exportShipments.goodsDescription,
      packages: exportShipments.packages,
      packageType: exportShipments.packageType,
      grossWeightKg: exportShipments.grossWeightKg,
      volumeCbm: exportShipments.volumeCbm,
      dimensions: exportShipments.dimensions,
      cargoReadyDate: exportShipments.cargoReadyDate,
      targetShipDate: exportShipments.targetShipDate,
    })
    .from(exportShipments)
    .where(eq(exportShipments.id, a.shipmentId));

  const [invs, milestones, handovers, messages, allDocs] = await Promise.all([
    db().select().from(warehouseInvitations).where(eq(warehouseInvitations.assignmentId, a.id)).orderBy(desc(warehouseInvitations.createdAt)),
    db().select().from(warehouseMilestones).where(eq(warehouseMilestones.assignmentId, a.id)).orderBy(desc(warehouseMilestones.occurredAt)),
    db().select().from(warehouseHandovers).where(eq(warehouseHandovers.assignmentId, a.id)).orderBy(desc(warehouseHandovers.createdAt)),
    db().select().from(warehouseMessages).where(eq(warehouseMessages.assignmentId, a.id)).orderBy(desc(warehouseMessages.createdAt)),
    db().select().from(crDocuments).where(eq(crDocuments.shipmentId, a.shipmentId)).orderBy(desc(crDocuments.createdAt)),
  ]);

  const docs = allDocs
    .filter((d) => d.warehouseAssignmentId === a.id || (d.uploaderType === 'exporter' && d.sharedWithWarehouse))
    .map((d) => ({
      id: d.id,
      groupId: d.groupId,
      version: d.version,
      docType: d.docType,
      title: d.title,
      filename: d.filename,
      mime: d.mime,
      sizeBytes: d.sizeBytes,
      uploaderType: d.uploaderType,
      uploaderName: d.uploaderName,
      status: d.status,
      scanStatus: d.scanStatus,
      createdAt: d.createdAt,
      warehouseAssignmentId: d.warehouseAssignmentId,
    }));

  const latestInv = invs[0];
  return {
    assignment: a,
    shipment: s!,
    invitation: latestInv
      ? { id: latestInv.id, email: latestInv.email, expiresAt: latestInv.expiresAt, delivery: latestInv.delivery, state: invitationState(latestInv, a.status), firstOpenedAt: latestInv.firstOpenedAt, firstAcceptedAt: latestInv.firstAcceptedAt }
      : null,
    milestones,
    handovers,
    messages,
    documents: docs,
  };
}

// ═════════════════════════════ Warehouse Partner Actions ═════════════════════════════

export async function respondToWarehouseAssignment(w: WarehousePrincipal, assignmentId: string, decision: 'accept' | 'reject', reason: string | null) {
  return tx(async () => {
    const a = await assignmentFor(w, assignmentId, { lock: true });
    requireStatus(a, 'invited', 'awaiting_response');
    const status = decision === 'accept' ? 'accepted' : 'rejected';
    const [updated] = await db()
      .update(warehouseAssignments)
      .set({ status, responseNote: reason ?? null, respondedByName: w.name, respondedAt: new Date(), updatedAt: new Date() })
      .where(eq(warehouseAssignments.id, a.id))
      .returning();
    await recordEvent(w, {
      shipmentId: a.shipmentId,
      eventType: decision === 'accept' ? 'warehouse.accepted' : 'warehouse.rejected',
      summary: decision === 'accept' ? `Warehouse / CFS ${a.facilityName} accepted the assignment` : `Warehouse / CFS ${a.facilityName} rejected the assignment`,
      source: 'warehouse_reported',
      remarks: reason ?? null,
      exporterActionRequired: decision === 'reject',
    });
    return updated!;
  });
}

export async function recordWarehouseMilestone(w: WarehousePrincipal, assignmentId: string, input: z.infer<typeof warehouseMilestoneSchema>) {
  return tx(async () => {
    const a = await assignmentFor(w, assignmentId, { lock: true });
    requireStatus(a, 'accepted');

    if (input.idempotencyKey) {
      const [dup] = await db()
        .select()
        .from(warehouseMilestones)
        .where(and(eq(warehouseMilestones.assignmentId, a.id), eq(warehouseMilestones.idempotencyKey, input.idempotencyKey)));
      if (dup) return dup;
    }

    const recentWindow = new Date(Date.now() - 10_000);
    const [recent] = await db()
      .select()
      .from(warehouseMilestones)
      .where(and(eq(warehouseMilestones.assignmentId, a.id), eq(warehouseMilestones.type, input.type), gte(warehouseMilestones.recordedAt, recentWindow)))
      .orderBy(desc(warehouseMilestones.recordedAt));
    if (recent && (recent.remarks ?? null) === (input.remarks ?? null) && (recent.packagesConfirmed ?? null) === (input.packagesConfirmed ?? null)) {
      return recent;
    }

    const doc = input.documentId ? await warehouseDocOnAssignment(a, input.documentId) : null;
    const source = doc ? 'warehouse_evidence' : 'warehouse_reported';
    const [m] = await db()
      .insert(warehouseMilestones)
      .values({
        id: newId('wms'),
        assignmentId: a.id,
        shipmentId: a.shipmentId,
        type: input.type,
        occurredAt: input.occurredAt ?? new Date(),
        packagesConfirmed: input.packagesConfirmed ?? null,
        discrepancyCount: input.discrepancyCount ?? null,
        condition: input.condition ?? null,
        containerNo: input.containerNo ?? null,
        sealNo: input.sealNo ?? null,
        remarks: input.remarks ?? null,
        documentId: doc?.id ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        source,
        recordedByName: label(w),
      })
      .returning();

    const extra: string[] = [];
    if (input.packagesConfirmed != null) extra.push(`${input.packagesConfirmed} pkgs`);
    if (input.condition) extra.push(input.condition.replace('_', ' '));
    if (input.containerNo) extra.push(`Container ${input.containerNo}`);
    if (input.sealNo) extra.push(`Seal ${input.sealNo}`);

    await recordEvent(w, {
      shipmentId: a.shipmentId,
      eventType: `warehouse.milestone.${input.type}`,
      summary: `${warehouseMilestoneLabel(input.type)}${extra.length ? ` (${extra.join(', ')})` : ''}`,
      source,
      occurredAt: input.occurredAt ?? null,
      documentId: doc?.id ?? null,
      remarks: input.remarks ?? null,
      exporterActionRequired: input.type === 'shortage_damage_reported',
    });
    return m!;
  });
}

export async function recordWarehouseHandover(w: WarehousePrincipal, assignmentId: string, input: z.infer<typeof warehouseHandoverSchema>) {
  return tx(async () => {
    const a = await assignmentFor(w, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const doc = input.documentId ? await warehouseDocOnAssignment(a, input.documentId) : null;
    const [h] = await db()
      .insert(warehouseHandovers)
      .values({
        id: newId('whnd'),
        assignmentId: a.id,
        receiverName: input.receiverName,
        receiverOrg: input.receiverOrg ?? null,
        handedAt: input.handedAt ?? new Date(),
        packages: input.packages ?? null,
        condition: input.condition ?? null,
        containerNo: input.containerNo ?? null,
        sealNo: input.sealNo ?? null,
        remarks: input.remarks ?? null,
        documentId: doc?.id ?? null,
        recordedByName: label(w),
        ackStatus: 'awaiting',
      })
      .returning();
    await recordEvent(w, {
      shipmentId: a.shipmentId,
      eventType: 'warehouse.handover_reported',
      summary: `Warehouse reported cargo handover to ${input.receiverName}${input.receiverOrg ? ` (${input.receiverOrg})` : ''} – awaiting acknowledgement`,
      source: doc ? 'warehouse_evidence' : 'warehouse_reported',
      occurredAt: input.handedAt ?? null,
      documentId: doc?.id ?? null,
      remarks: input.remarks ?? null,
      exporterActionRequired: true,
    });
    return h!;
  });
}

export async function ackWarehouseHandover(e: Exporter, assignmentId: string, handoverId: string, decision: 'acknowledge' | 'dispute' | 'resolve', note: string | null) {
  return tx(async () => {
    const a = await assignmentFor(e, assignmentId, { lock: true });
    const [h] = await db().select().from(warehouseHandovers).where(and(eq(warehouseHandovers.id, handoverId), eq(warehouseHandovers.assignmentId, a.id))).for('update');
    if (!h) throw notFound('Handover');
    if (decision === 'resolve' && h.ackStatus !== 'disputed') throw conflict('Only a disputed handover can be marked resolved');
    if ((decision === 'acknowledge' || decision === 'dispute') && h.ackStatus !== 'awaiting') throw conflict('This handover has already been responded to');

    const ackStatus = decision === 'acknowledge' ? 'acknowledged' : decision === 'dispute' ? 'disputed' : 'resolved';
    const [updated] = await db()
      .update(warehouseHandovers)
      .set({ ackStatus, ackByName: label(e), ackAt: new Date(), ackNote: note ?? null })
      .where(eq(warehouseHandovers.id, h.id))
      .returning();

    await recordEvent(e, {
      shipmentId: a.shipmentId,
      eventType: `warehouse.handover_${ackStatus}`,
      summary:
        ackStatus === 'acknowledged'
          ? `Receiving party acknowledged warehouse handover (${h.receiverName})`
          : ackStatus === 'disputed'
            ? `Warehouse handover disputed by exporter`
            : `Warehouse handover dispute resolved`,
      source: ackStatus === 'disputed' ? 'handover_disputed' : 'receiving_party_ack',
      remarks: note ?? null,
    });
    return updated!;
  });
}

export async function completeWarehouseAssignment(w: WarehousePrincipal, assignmentId: string) {
  return tx(async () => {
    const a = await assignmentFor(w, assignmentId, { lock: true });
    requireStatus(a, 'accepted');
    const handovers = await db().select().from(warehouseHandovers).where(eq(warehouseHandovers.assignmentId, a.id));
    if (handovers.some((h) => h.ackStatus === 'disputed')) throw conflict('A handover is currently disputed. Resolve the dispute before completing.');
    const [updated] = await db().update(warehouseAssignments).set({ status: 'completed', updatedAt: new Date() }).where(eq(warehouseAssignments.id, a.id)).returning();
    await recordEvent(w, {
      shipmentId: a.shipmentId,
      eventType: 'warehouse.completed',
      summary: `Warehouse / CFS ${a.facilityName} marked assignment completed`,
      source: 'warehouse_reported',
    });
    return updated!;
  });
}

// ═════════════════════════════ Private Documents & Messages ═════════════════════════════

export async function uploadWarehouseDocument(
  w: WarehousePrincipal,
  assignmentId: string,
  file: { buffer: Buffer; originalname: string; size: number },
  meta: { docType: string; title?: string | null; replacesDocumentId?: string | null },
) {
  if (!(WAREHOUSE_DOC_TYPE_IDS as readonly string[]).includes(meta.docType)) throw badRequest('Choose a warehouse document category');
  if (!file.size) throw badRequest('The file is empty');
  if (file.size > config.maxUploadBytes) throw new AppError(413, 'too_large', `File is larger than ${config.maxUploadBytes / 1048576} MB`);
  const filename = safeFilename(file.originalname);
  const mime = await verifyFileType(file.buffer, filename);
  const scan = await scanBuffer(file.buffer);
  if (scan === 'infected') throw badRequest('This file was flagged by the malware scanner and was not stored');

  return tx(async () => {
    const a = await assignmentFor(w, assignmentId, { lock: true });
    requireStatus(a, 'accepted', 'completed');
    let groupId = newId('dgrp');
    let version = 1;
    let replaced: typeof crDocuments.$inferSelect | undefined;
    if (meta.replacesDocumentId) {
      [replaced] = await db().select().from(crDocuments).where(and(eq(crDocuments.id, meta.replacesDocumentId), eq(crDocuments.warehouseAssignmentId, a.id))).for('update');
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
        id,
        shipmentId: a.shipmentId,
        groupId,
        version,
        docType: meta.docType,
        title: meta.title || filename,
        filename,
        mime,
        sizeBytes: file.size,
        sha256: sha256(file.buffer),
        storageKey: key,
        uploaderType: 'warehouse',
        uploaderId: a.id,
        uploaderName: label(w),
        sharedWithBroker: false,
        sharedWithTransporter: false,
        sharedWithWarehouse: true,
        warehouseAssignmentId: a.id,
        status: 'uploaded',
        scanStatus: scan,
      })
      .returning();
    if (replaced) await db().update(crDocuments).set({ status: 'superseded', supersededById: id }).where(eq(crDocuments.id, replaced.id));
    await recordEvent(w, {
      shipmentId: a.shipmentId,
      eventType: 'warehouse.document_uploaded',
      summary: `Warehouse uploaded ${d!.title} (v${d!.version})`,
      source: 'warehouse_evidence',
      documentId: d!.id,
    });
    return d!;
  });
}

export async function docForWarehouse(w: WarehousePrincipal, documentId: string) {
  const [d] = await db().select().from(crDocuments).where(eq(crDocuments.id, documentId));
  if (!d || d.shipmentId !== w.shipmentId) throw notFound('Document');
  const ok = d.warehouseAssignmentId === w.assignmentId || (d.uploaderType === 'exporter' && d.sharedWithWarehouse);
  if (!ok) throw notFound('Document');
  return d;
}

export async function postWarehouseMessage(p: Party, assignmentId: string, input: z.infer<typeof warehouseMessageSchema>) {
  return tx(async () => {
    const a = await assignmentFor(p, assignmentId);
    requireStatus(a, 'invited', 'awaiting_response', 'accepted', 'completed');
    const [m] = await db()
      .insert(warehouseMessages)
      .values({ id: newId('wmsg'), assignmentId: a.id, kind: input.kind, authorType: p.type, authorName: label(p), body: input.body })
      .returning();
    await recordEvent(p, {
      shipmentId: a.shipmentId,
      eventType: 'warehouse.message',
      summary: `${p.type === 'warehouse' ? 'Warehouse / CFS' : 'Exporter'} sent a ${input.kind === 'clarification' ? 'clarification request' : 'message'}`,
      source: p.type === 'warehouse' ? 'warehouse_reported' : 'exporter_entered',
      remarks: input.body,
      exporterActionRequired: p.type === 'warehouse' && input.kind === 'clarification',
    });
    return m!;
  });
}
