import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import {
  CUSTODY_ACTIONS, CUSTODY_PARTY_LABELS, CUSTODY_STATES, custodyResolutionLabel, verificationStatus,
  type CustodyDecisionInput, type CustodyInitiateInput, type CustodyPartyType, type GeoInput,
} from '@softlink/shared';
import type { z } from 'zod';
import type { custodyResolveSchema, custodyRespondSchema } from '@softlink/shared';
import { db, tx } from '../../db/client';
import {
  crDocuments, custodyActions, custodyHandovers, exportShipments, forwarderAssignments, organizations, transportAssignments, transportMilestones, warehouseAssignments,
} from '../../db/schema';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { actorLabel, exporterShipment, recordEvent, type EventInput, type ForwarderPrincipal, type Principal, type TransporterPrincipal, type WarehousePrincipal } from './context';

/**
 * Digital custody handover engine.
 *
 * One record per physical transfer of cargo between two parties. The sender reports it; only the receiving party
 * can acknowledge, acknowledge with a discrepancy, or dispute it – in its own workspace. When the receiver is not on
 * CargoSync, the exporter decides on its behalf and that is recorded as such. Nothing (an upload, an OTP, a timer)
 * completes a handover implicitly. Every action is appended to custody_actions, which the database refuses to edit.
 */

type Exporter = Extract<Principal, { type: 'exporter' }>;
export type CustodyParty = Exporter | TransporterPrincipal | WarehousePrincipal | ForwarderPrincipal;
type Handover = typeof custodyHandovers.$inferSelect;
type Action = typeof custodyActions.$inferSelect;
type PartnerType = 'transporter' | 'warehouse' | 'forwarder';

const PARTNER_TABLES = {
  transporter: { table: transportAssignments, name: transportAssignments.businessName, docCol: crDocuments.transportAssignmentId },
  warehouse: { table: warehouseAssignments, name: warehouseAssignments.facilityName, docCol: crDocuments.warehouseAssignmentId },
  forwarder: { table: forwarderAssignments, name: forwarderAssignments.companyName, docCol: crDocuments.forwarderAssignmentId },
} as const;

const isPartner = (t: string): t is PartnerType => t === 'transporter' || t === 'warehouse' || t === 'forwarder';
const label = (p: CustodyParty) => actorLabel(p);

const SOURCE: Record<string, { reported: EventInput['source']; evidence: EventInput['source'] }> = {
  exporter: { reported: 'exporter_entered', evidence: 'exporter_entered' },
  transporter: { reported: 'transporter_reported', evidence: 'transporter_evidence' },
  warehouse: { reported: 'warehouse_reported', evidence: 'warehouse_evidence' },
  forwarder: { reported: 'forwarder_reported', evidence: 'forwarder_evidence' },
};

// ═════════════════════════════ access helpers ═════════════════════════════

async function partnerAssignment(type: PartnerType, id: string) {
  const t = PARTNER_TABLES[type];
  const [a] = await db()
    .select({ id: t.table.id, shipmentId: t.table.shipmentId, status: t.table.status, name: t.name })
    .from(t.table)
    .where(eq(t.table.id, id));
  return a ?? null;
}

/** The current accepted partner of a type on a shipment (the only one a handover can be addressed to). */
async function acceptedPartner(type: PartnerType, shipmentId: string) {
  const t = PARTNER_TABLES[type];
  const [a] = await db()
    .select({ id: t.table.id, status: t.table.status, name: t.name })
    .from(t.table)
    .where(and(eq(t.table.shipmentId, shipmentId), eq(t.table.status, 'accepted')))
    .orderBy(desc(t.table.createdAt))
    .limit(1);
  return a ?? null;
}

/** Confirms the actor may act on the shipment and returns its shipment id. Partners must hold an accepted (or completed) assignment. */
async function actorShipment(p: CustodyParty, shipmentId: string, statuses: string[] = ['accepted']) {
  if (p.type === 'exporter') {
    const s = await exporterShipment(p, shipmentId);
    if (s.status === 'cancelled') throw conflict('This shipment is cancelled');
    return s.id;
  }
  if (p.shipmentId !== shipmentId) throw notFound('Shipment');
  const a = await partnerAssignment(p.type, p.assignmentId);
  if (!a || a.shipmentId !== shipmentId) throw notFound('Shipment');
  if (!statuses.includes(a.status)) throw conflict('Your assignment on this shipment is not active, so this action is not available.');
  return shipmentId;
}

/** Loads a handover the actor is a party to (sender, receiver, or the exporter who owns the shipment). Anything else is 404. */
async function handoverFor(p: CustodyParty, handoverId: string, opts: { lock?: boolean } = {}): Promise<Handover> {
  const q = db().select().from(custodyHandovers).where(or(eq(custodyHandovers.id, handoverId), eq(custodyHandovers.legacyId, handoverId)));
  const [h] = opts.lock ? await q.for('update') : await q;
  if (!h) throw notFound('Handover');
  if (p.type === 'exporter') {
    await exporterShipment(p, h.shipmentId);
    return h;
  }
  if (h.shipmentId !== p.shipmentId || !isPartyTo(p, h)) throw notFound('Handover');
  return h;
}

const isSender = (p: CustodyParty, h: Handover) =>
  p.type === 'exporter' ? h.fromType === 'exporter' : h.fromType === p.type && h.fromAssignmentId === p.assignmentId;
const isReceiver = (p: CustodyParty, h: Handover) =>
  p.type === 'exporter' ? h.toType === 'exporter' : h.toType === p.type && h.toAssignmentId === p.assignmentId;
const isPartyTo = (p: CustodyParty, h: Handover) => isSender(p, h) || isReceiver(p, h);

/** Who records the receiver's decision: the receiving partner itself, or the exporter for a receiver not on CargoSync. */
const canDecide = (p: CustodyParty, h: Handover) => isReceiver(p, h) || (p.type === 'exporter' && h.toType === 'external');
/** A discrepancy is closed by the receiver of record, or by the exporter when the exporter was not the sender. Never by the sender alone. */
const canResolve = (p: CustodyParty, h: Handover) => canDecide(p, h) || (p.type === 'exporter' && h.fromType !== 'exporter');

/** Documents an actor may attach: only its own uploads on this shipment. */
async function ownDocs(p: CustodyParty, shipmentId: string, ids: string[]) {
  if (!ids.length) return [];
  const unique = [...new Set(ids)];
  const rows = await db().select().from(crDocuments).where(and(inArray(crDocuments.id, unique), eq(crDocuments.shipmentId, shipmentId)));
  for (const id of unique) {
    const d = rows.find((r) => r.id === id);
    const mine = d && (p.type === 'exporter' ? d.uploaderType === 'exporter' : d[`${p.type === 'transporter' ? 'transport' : p.type}AssignmentId` as 'transportAssignmentId'] === p.assignmentId);
    if (!d || !mine) throw badRequest('Attach only documents you uploaded to this shipment');
    if (d.status === 'superseded') throw badRequest('Attach the current version of the document');
  }
  return unique;
}

function geoCols(g: GeoInput | undefined) {
  if (!g) return { lat: null, lng: null, accuracyM: null, locationSource: null, locationCapturedAt: null };
  return { lat: g.lat, lng: g.lng, accuracyM: g.accuracyM != null ? Math.round(g.accuracyM) : null, locationSource: g.source, locationCapturedAt: new Date(g.capturedAt) };
}
export const geoColumns = geoCols;

function checkReportedTime(d: Date) {
  if (Number.isNaN(+d)) throw badRequest('Enter a valid date and time');
  if (+d > Date.now() + 10 * 60_000) throw badRequest('The handover time cannot be in the future');
}

const newRef = () => `HO-${new Date().getUTCFullYear().toString().slice(2)}-${randomBytes(4).toString('hex').toUpperCase()}`;

async function appendAction(h: Handover, p: CustodyParty, action: keyof typeof CUSTODY_ACTIONS, extra: Partial<typeof custodyActions.$inferInsert> = {}) {
  await db().insert(custodyActions).values({
    id: newId('cact'), handoverId: h.id, shipmentId: h.shipmentId, actorType: p.type, actorId: p.type === 'exporter' ? p.userId : p.assignmentId,
    actorName: label(p), action, ...extra,
  });
}

async function event(p: CustodyParty, h: Handover, e: Omit<EventInput, 'shipmentId' | 'newValue'> & { newValue?: Record<string, unknown> }) {
  const assignmentId = p.type === 'exporter' ? (h.fromAssignmentId ?? h.toAssignmentId) : p.assignmentId;
  return recordEvent(p, { ...e, shipmentId: h.shipmentId, newValue: { handoverId: h.id, handoverRef: h.ref, assignmentId, toAssignmentId: h.toAssignmentId, ...(e.newValue ?? {}) } });
}

const partyText = (type: string, name: string, org?: string | null) => `${name}${org && org !== name ? ` (${org})` : ''}${type === 'external' ? ' – not on CargoSync' : ''}`;

// ═════════════════════════════ actions ═════════════════════════════

/** Sender reports a physical transfer. The record starts and stays "awaiting receiver acknowledgement" until the receiver acts. */
export async function initiateHandover(p: CustodyParty, shipmentId: string, input: CustodyInitiateInput) {
  return tx(async () => {
    await actorShipment(p, shipmentId);
    const [ship] = await db().select().from(exportShipments).where(eq(exportShipments.id, shipmentId)).for('update');
    if (!ship) throw notFound('Shipment');
    if (ship.status === 'completed') throw conflict('This shipment is completed');

    if (input.idempotencyKey) {
      const [dup] = await db()
        .select({ id: custodyActions.handoverId })
        .from(custodyActions)
        .where(and(eq(custodyActions.shipmentId, shipmentId), eq(custodyActions.action, 'initiated'), eq(custodyActions.idempotencyKey, input.idempotencyKey)));
      if (dup) return (await db().select().from(custodyHandovers).where(eq(custodyHandovers.id, dup.id)))[0]!;
    }

    const handedAt = new Date(input.handedAt);
    checkReportedTime(handedAt);

    // Resolve the receiving party.
    let toAssignmentId: string | null = null;
    let toName = input.toName ?? '';
    let toOrg = input.toOrg ?? null;
    if (isPartner(input.toType)) {
      const a = await acceptedPartner(input.toType, shipmentId);
      if (!a) throw conflict(`There is no accepted ${CUSTODY_PARTY_LABELS[input.toType].toLowerCase()} on this shipment. Choose "Receiver not on CargoSync" or invite one first.`);
      if (p.type !== 'exporter' && p.assignmentId === a.id) throw badRequest('You cannot hand cargo over to yourself');
      toAssignmentId = a.id;
      toOrg = a.name;
      if (!toName) toName = a.name;
    } else if (input.toType === 'exporter') {
      if (p.type === 'exporter') throw badRequest('Choose who receives the cargo');
      const [org] = await db().select({ name: organizations.name }).from(organizations).where(eq(organizations.id, ship.orgId));
      toName = toName || org?.name || 'Exporter';
      toOrg = org?.name ?? null;
    } else {
      if (p.type === 'exporter') throw badRequest('A handover from the exporter must go to a partner on CargoSync, who acknowledges it in their own workspace');
      if (!toName || toName.length < 2) throw badRequest('Enter the name of the person receiving the cargo');
    }

    if (p.type === 'transporter') {
      const pickedUp = await db().select({ id: transportMilestones.id }).from(transportMilestones).where(and(eq(transportMilestones.assignmentId, p.assignmentId), eq(transportMilestones.type, 'picked_up'))).limit(1);
      const received = await db().select({ id: custodyHandovers.id }).from(custodyHandovers)
        .where(and(eq(custodyHandovers.toAssignmentId, p.assignmentId), inArray(custodyHandovers.state, ['acknowledged', 'acknowledged_with_discrepancy']))).limit(1);
      if (!pickedUp.length && !received.length) throw conflict('Record the cargo pickup before the handover');
    }

    const fromAssignmentId = p.type === 'exporter' ? null : p.assignmentId;
    const [open] = await db().select({ id: custodyHandovers.id }).from(custodyHandovers).where(and(
      eq(custodyHandovers.shipmentId, shipmentId), eq(custodyHandovers.fromType, p.type), fromAssignmentId ? eq(custodyHandovers.fromAssignmentId, fromAssignmentId) : sql`${custodyHandovers.fromAssignmentId} is null`,
      eq(custodyHandovers.toType, input.toType), eq(custodyHandovers.state, 'pending'),
    ));
    if (open) throw conflict('A handover to this receiver is already awaiting acknowledgement. Cancel it first if it was wrong.');

    const docs = await ownDocs(p, shipmentId, input.documentIds);
    const fromName = p.type === 'exporter' ? p.orgName : ((await partnerAssignment(p.type, p.assignmentId))?.name ?? p.orgName);
    const [h] = await db().insert(custodyHandovers).values({
      id: newId('cho'), ref: newRef(), shipmentId, fromType: p.type, fromAssignmentId, fromName, toType: input.toType, toAssignmentId, toName, toOrg,
      location: input.location, handedAt, packages: input.packages ?? null, packageType: input.packageType, quantity: input.quantity ?? null, quantityUnit: input.quantityUnit,
      vehicleRegNo: input.vehicleRegNo, containerNo: input.containerNo?.replace(/\s/g, '') ?? null, sealNo: input.sealNo, condition: input.condition, remarks: input.remarks,
      documentIds: docs, ...geoCols(input.geo), createdByName: label(p),
    }).returning();
    await appendAction(h!, p, 'initiated', { remarks: input.remarks, documentIds: docs, idempotencyKey: input.idempotencyKey ?? null, detail: { declaredPackages: input.packages ?? null } });
    const pkgs = input.packages != null ? `, ${input.packages} ${input.packageType ?? 'packages'}` : '';
    await event(p, h!, {
      eventType: 'custody.handover_reported',
      summary: `${CUSTODY_PARTY_LABELS[p.type]} reported handing cargo to ${partyText(input.toType, toName, toOrg)} at ${input.location}${pkgs} – awaiting receiver acknowledgement`,
      source: docs.length ? SOURCE[p.type]!.evidence : SOURCE[p.type]!.reported,
      occurredAt: handedAt,
      documentId: docs[0] ?? null,
      remarks: input.remarks,
      exporterActionRequired: input.toType === 'external' || input.toType === 'exporter',
    });
    return h!;
  });
}

/** The receiving party's independent decision. Locked row + state check makes double submits and races safe. */
export async function decideHandover(p: CustodyParty, handoverId: string, input: CustodyDecisionInput) {
  return tx(async () => {
    const h = await handoverFor(p, handoverId, { lock: true });
    if (input.idempotencyKey) {
      const [dup] = await db().select({ id: custodyActions.id }).from(custodyActions).where(and(eq(custodyActions.handoverId, h.id), eq(custodyActions.idempotencyKey, input.idempotencyKey)));
      if (dup) return h;
    }
    if (!canDecide(p, h)) throw conflict(isSender(p, h) ? 'The sender cannot acknowledge its own handover. The receiving party must do it.' : 'Only the receiving party can respond to this handover.');
    if (h.state !== 'pending') throw conflict(`This handover is already “${CUSTODY_STATES[h.state as keyof typeof CUSTODY_STATES] ?? h.state}”.`);
    await actorShipment(p, h.shipmentId, ['accepted', 'completed']);

    const receivedPackages = input.receivedPackages ?? (input.decision === 'accept' ? h.packages : null);
    if (input.decision === 'accept') {
      if (input.receivedPackages != null && h.packages != null && input.receivedPackages !== h.packages)
        throw badRequest(`You received ${input.receivedPackages} but ${h.packages} were declared. Use “Accept with discrepancy”.`);
      if (input.receivedSealNo && h.sealNo && input.receivedSealNo !== h.sealNo) throw badRequest('The seal number differs from the declared one. Use “Accept with discrepancy”.');
    }
    const docs = await ownDocs(p, h.shipmentId, input.documentIds);
    const state = input.decision === 'accept' ? 'acknowledged' : input.decision === 'accept_with_discrepancy' ? 'acknowledged_with_discrepancy' : 'disputed';
    const onBehalf = p.type === 'exporter' && h.toType === 'external';
    const now = new Date();
    const [u] = await db().update(custodyHandovers).set({
      state, discrepancyStatus: state === 'acknowledged' ? 'none' : 'open', receivedPackages, receivedQuantity: input.receivedQuantity ?? null,
      receivedCondition: input.receivedCondition, receivedSealNo: input.receivedSealNo, decisionRemarks: input.remarks, decidedByType: p.type, decidedByName: label(p),
      decidedOnBehalf: onBehalf, decidedAt: now, updatedAt: now, version: h.version + 1,
    }).where(and(eq(custodyHandovers.id, h.id), eq(custodyHandovers.state, 'pending'))).returning();
    if (!u) throw conflict('This handover was answered by someone else just now. Reload to see the result.');
    const action = input.decision === 'accept' ? 'accepted' : input.decision === 'accept_with_discrepancy' ? 'accepted_with_discrepancy' : 'disputed';
    await appendAction(h, p, action, {
      onBehalf, receivedPackages, remarks: input.remarks, documentIds: docs, idempotencyKey: input.idempotencyKey ?? null,
      detail: { geo: input.geo ?? null, receivedCondition: input.receivedCondition, receivedSealNo: input.receivedSealNo, receivedQuantity: input.receivedQuantity ?? null },
    });
    const who = onBehalf ? `${label(p)} on behalf of ${h.toName}` : label(p);
    const diff = h.packages != null && receivedPackages != null && receivedPackages !== h.packages ? ` – ${receivedPackages} received of ${h.packages} declared` : '';
    await event(p, u, {
      eventType: `custody.${action}`,
      summary: {
        accepted: `${h.ref}: ${who} acknowledged taking over the cargo from ${h.fromName}`,
        accepted_with_discrepancy: `${h.ref}: ${who} took over the cargo from ${h.fromName} and reported a discrepancy${diff}`,
        disputed: `${h.ref}: ${who} disputed the handover from ${h.fromName}${diff}`,
      }[action],
      source: action === 'accepted' ? 'receiving_party_ack' : 'handover_disputed',
      documentId: docs[0] ?? null,
      remarks: input.remarks,
      exporterActionRequired: action !== 'accepted',
      newValue: { state, receivedPackages },
    });
    return u;
  });
}

/** Either party (or the exporter) adds a response or evidence to an open discrepancy. Never edits earlier entries. */
export async function respondHandover(p: CustodyParty, handoverId: string, input: z.infer<typeof custodyRespondSchema>) {
  return tx(async () => {
    const h = await handoverFor(p, handoverId, { lock: true });
    if (input.idempotencyKey) {
      const [dup] = await db().select({ id: custodyActions.id }).from(custodyActions).where(and(eq(custodyActions.handoverId, h.id), eq(custodyActions.idempotencyKey, input.idempotencyKey)));
      if (dup) return h;
    }
    if (h.discrepancyStatus !== 'open' && h.state !== 'pending') throw conflict('There is no open discrepancy on this handover');
    await actorShipment(p, h.shipmentId, ['accepted', 'completed']);
    const docs = await ownDocs(p, h.shipmentId, input.documentIds);
    const action = isSender(p, h) ? 'sender_response' : isReceiver(p, h) ? 'receiver_response' : 'exporter_note';
    await appendAction(h, p, action, { remarks: input.remarks, documentIds: docs, idempotencyKey: input.idempotencyKey ?? null });
    const [u] = await db().update(custodyHandovers).set({ updatedAt: new Date(), version: h.version + 1 }).where(eq(custodyHandovers.id, h.id)).returning();
    await event(p, h, {
      eventType: 'custody.response',
      summary: `${h.ref}: ${CUSTODY_ACTIONS[action]} – ${label(p)}`,
      source: docs.length ? SOURCE[p.type]!.evidence : SOURCE[p.type]!.reported,
      documentId: docs[0] ?? null,
      remarks: input.remarks,
    });
    return u!;
  });
}

/** Closes a discrepancy. The original decision, quantities and every response stay on record. */
export async function resolveHandover(p: CustodyParty, handoverId: string, input: z.infer<typeof custodyResolveSchema>) {
  return tx(async () => {
    const h = await handoverFor(p, handoverId, { lock: true });
    if (input.idempotencyKey) {
      const [dup] = await db().select({ id: custodyActions.id }).from(custodyActions).where(and(eq(custodyActions.handoverId, h.id), eq(custodyActions.idempotencyKey, input.idempotencyKey)));
      if (dup) return h;
    }
    if (h.discrepancyStatus !== 'open') throw conflict(h.discrepancyStatus === 'resolved' ? 'This discrepancy is already resolved' : 'There is no open discrepancy on this handover');
    if (!canResolve(p, h)) throw conflict('Only the receiving party or the exporter can resolve this discrepancy. As the sender, add a response instead.');
    await actorShipment(p, h.shipmentId, ['accepted', 'completed']);
    const now = new Date();
    const [u] = await db().update(custodyHandovers).set({
      discrepancyStatus: 'resolved', resolutionOutcome: input.outcome, resolutionRemarks: input.remarks, resolvedByName: label(p), resolvedAt: now, updatedAt: now, version: h.version + 1,
    }).where(and(eq(custodyHandovers.id, h.id), eq(custodyHandovers.discrepancyStatus, 'open'))).returning();
    if (!u) throw conflict('This discrepancy was resolved by someone else just now');
    await appendAction(h, p, 'resolved', { remarks: input.remarks, idempotencyKey: input.idempotencyKey ?? null, detail: { outcome: input.outcome } });
    await event(p, u, {
      eventType: 'custody.resolved',
      summary: `${h.ref}: discrepancy resolved by ${label(p)} – ${custodyResolutionLabel(input.outcome)}`,
      // A resolution by the receiving side that confirms receipt is the receiver's acknowledgement; anything else is that party's report.
      source: canDecide(p, h) && input.outcome !== 'returned_to_sender' ? 'receiving_party_ack' : p.type === 'exporter' ? 'exporter_entered' : SOURCE[p.type]!.reported,
      remarks: input.remarks,
      newValue: { outcome: input.outcome },
    });
    return u;
  });
}

/** The sender withdraws a report that the receiver has not answered yet (e.g. entered by mistake). The record stays. */
export async function cancelHandover(p: CustodyParty, handoverId: string, reason: string) {
  return tx(async () => {
    const h = await handoverFor(p, handoverId, { lock: true });
    if (!isSender(p, h)) throw conflict('Only the sender can cancel a handover report');
    if (h.state !== 'pending') throw conflict('The receiver has already responded, so this handover can no longer be cancelled');
    const now = new Date();
    const [u] = await db().update(custodyHandovers).set({ state: 'cancelled', updatedAt: now, version: h.version + 1 }).where(and(eq(custodyHandovers.id, h.id), eq(custodyHandovers.state, 'pending'))).returning();
    if (!u) throw conflict('The receiver responded just now. Reload to see the result.');
    await appendAction(h, p, 'cancelled', { remarks: reason });
    await event(p, u, { eventType: 'custody.cancelled', summary: `${h.ref}: handover report cancelled by the sender (${label(p)})`, source: p.type === 'exporter' ? 'exporter_entered' : SOURCE[p.type]!.reported, remarks: reason });
    return u;
  });
}

// ═════════════════════════════ read model ═════════════════════════════

export type HandoverView = Awaited<ReturnType<typeof viewsFor>>[number];

async function viewsFor(rows: Handover[], viewer: CustodyParty) {
  if (!rows.length) return [];
  const actions = await db().select().from(custodyActions).where(inArray(custodyActions.handoverId, rows.map((r) => r.id))).orderBy(custodyActions.createdAt);
  const docIds = [...new Set([...rows.flatMap((r) => r.documentIds), ...actions.flatMap((a) => a.documentIds)])];
  const docs = docIds.length
    ? await db().select({ id: crDocuments.id, title: crDocuments.title, docType: crDocuments.docType, uploaderName: crDocuments.uploaderName, sha256: crDocuments.sha256, status: crDocuments.status }).from(crDocuments).where(inArray(crDocuments.id, docIds))
    : [];
  return rows.map((h) => buildView(h, actions.filter((a) => a.handoverId === h.id), docs, viewer));
}

function buildView(h: Handover, actions: Action[], docs: { id: string; title: string; docType: string; uploaderName: string; status: string }[], viewer: CustodyParty) {
  const evidenceIds = [...new Set([...h.documentIds, ...actions.flatMap((a) => a.documentIds)])];
  const acknowledged = h.state === 'acknowledged' || h.state === 'acknowledged_with_discrepancy';
  const statements: string[] = [`Handed over by ${h.fromName} (${CUSTODY_PARTY_LABELS[h.fromType as CustodyPartyType] ?? h.fromType}) – reported ${h.packages != null ? `${h.packages} ${h.packageType ?? 'packages'}` : 'without a package count'}.`];
  if (h.state === 'pending') statements.push(`Awaiting acknowledgement from ${partyText(h.toType, h.toName, h.toOrg)}.`);
  if (acknowledged) statements.push(`Taken over by ${partyText(h.toType, h.toName, h.toOrg)}${h.decidedOnBehalf ? `; recorded by ${h.decidedByName} on the receiver's behalf` : ''}.`);
  if (h.state === 'acknowledged') statements.push(h.packages != null ? 'Both parties acknowledged the declared quantity.' : 'Both parties acknowledged the handover.');
  if (h.state === 'acknowledged_with_discrepancy') statements.push(`Receiver reported a discrepancy${h.receivedPackages != null && h.packages != null ? `: ${h.receivedPackages} received of ${h.packages} declared` : ''}.`);
  if (h.state === 'disputed') statements.push(`Receiver disputed the handover${h.receivedPackages != null && h.packages != null ? ` (${h.receivedPackages} of ${h.packages} declared)` : ''}.`);
  if (h.discrepancyStatus === 'resolved') statements.push(`Resolved: ${custodyResolutionLabel(h.resolutionOutcome)} – by ${h.resolvedByName}.`);
  if (h.state === 'cancelled') statements.push('The sender cancelled this report before the receiver answered.');
  const open = h.discrepancyStatus === 'open';
  return {
    ...h,
    stateLabel: CUSTODY_STATES[h.state as keyof typeof CUSTODY_STATES] ?? h.state,
    fromLabel: CUSTODY_PARTY_LABELS[h.fromType as CustodyPartyType] ?? h.fromType,
    toLabel: CUSTODY_PARTY_LABELS[h.toType as CustodyPartyType] ?? h.toType,
    statements,
    verification: {
      status: verificationStatus({ evidence: evidenceIds.length, acknowledgedBy: acknowledged ? h.decidedByName : null, disputed: open || (h.state === 'disputed' && h.discrepancyStatus !== 'resolved') }),
      evidence: evidenceIds.length,
      acknowledgedBy: acknowledged ? h.decidedByName : null,
      onBehalf: h.decidedOnBehalf,
      // Custody handovers have no external source today: acknowledgement by both parties is not independent proof.
      independent: null,
    },
    evidence: evidenceIds.map((id) => docs.find((d) => d.id === id)).filter(Boolean),
    actions: actions.map((a) => ({ id: a.id, action: a.action, label: CUSTODY_ACTIONS[a.action as keyof typeof CUSTODY_ACTIONS] ?? a.action, actorType: a.actorType, actorName: a.actorName, onBehalf: a.onBehalf, receivedPackages: a.receivedPackages, remarks: a.remarks, documentIds: a.documentIds, at: a.createdAt })),
    viewerRole: isSender(viewer, h) ? 'sender' : isReceiver(viewer, h) ? 'receiver' : viewer.type === 'exporter' ? 'exporter' : 'none',
    can: {
      decide: h.state === 'pending' && canDecide(viewer, h),
      decideOnBehalf: h.state === 'pending' && viewer.type === 'exporter' && h.toType === 'external',
      respond: open,
      resolve: open && canResolve(viewer, h),
      cancel: h.state === 'pending' && isSender(viewer, h),
    },
  };
}

export async function listShipmentHandovers(p: Exporter, shipmentId: string) {
  await exporterShipment(p, shipmentId);
  const rows = await db().select().from(custodyHandovers).where(eq(custodyHandovers.shipmentId, shipmentId)).orderBy(desc(custodyHandovers.handedAt), desc(custodyHandovers.createdAt));
  return viewsFor(rows, p);
}

/** A partner sees only handovers it sends or receives. */
export async function listPartnerHandovers(p: Exclude<CustodyParty, Exporter>) {
  const rows = await db().select().from(custodyHandovers).where(and(
    eq(custodyHandovers.shipmentId, p.shipmentId),
    or(and(eq(custodyHandovers.fromType, p.type), eq(custodyHandovers.fromAssignmentId, p.assignmentId)), and(eq(custodyHandovers.toType, p.type), eq(custodyHandovers.toAssignmentId, p.assignmentId))),
  )).orderBy(desc(custodyHandovers.handedAt), desc(custodyHandovers.createdAt));
  return viewsFor(rows, p);
}

/** Views for one partner assignment, as the exporter or that partner sees them (used inside the assignment detail payloads). */
export async function assignmentHandovers(viewer: CustodyParty, type: PartnerType, assignmentId: string) {
  const rows = await db().select().from(custodyHandovers).where(or(
    and(eq(custodyHandovers.fromType, type), eq(custodyHandovers.fromAssignmentId, assignmentId)),
    and(eq(custodyHandovers.toType, type), eq(custodyHandovers.toAssignmentId, assignmentId)),
  )).orderBy(desc(custodyHandovers.handedAt), desc(custodyHandovers.createdAt));
  return viewsFor(rows, viewer);
}

/** Raw rows sent by one partner assignment, newest first (completion rules). */
export async function outgoingHandovers(type: PartnerType, assignmentId: string) {
  return db().select().from(custodyHandovers).where(and(eq(custodyHandovers.fromType, type), eq(custodyHandovers.fromAssignmentId, assignmentId))).orderBy(desc(custodyHandovers.createdAt));
}

/** A handover that let custody pass: acknowledged, or disputed and then resolved as transferred. */
export const custodyPassed = (h: Handover) =>
  h.state === 'acknowledged' || h.state === 'acknowledged_with_discrepancy' || (h.state === 'disputed' && h.discrepancyStatus === 'resolved' && h.resolutionOutcome !== 'returned_to_sender');

/** What stops the shipment from being closed: handovers still pending, and discrepancies still open. */
export async function custodyBlockers(shipmentId: string) {
  const rows = await db().select({ state: custodyHandovers.state, discrepancyStatus: custodyHandovers.discrepancyStatus }).from(custodyHandovers).where(eq(custodyHandovers.shipmentId, shipmentId));
  return { pending: rows.filter((r) => r.state === 'pending').length, openDiscrepancies: rows.filter((r) => r.discrepancyStatus === 'open').length };
}

/** True when a document is evidence on a handover the partner sends or receives – so both sides can open it. */
export async function custodyEvidenceVisible(type: PartnerType, assignmentId: string, documentId: string) {
  const rows = await db().select({ id: custodyActions.id }).from(custodyActions).innerJoin(custodyHandovers, eq(custodyHandovers.id, custodyActions.handoverId)).where(and(
    sql`${documentId} = any(${custodyActions.documentIds})`,
    or(and(eq(custodyHandovers.fromType, type), eq(custodyHandovers.fromAssignmentId, assignmentId)), and(eq(custodyHandovers.toType, type), eq(custodyHandovers.toAssignmentId, assignmentId))),
  )).limit(1);
  return rows.length > 0;
}
