import { and, eq, inArray } from 'drizzle-orm';
import {
  CHECK_OUTCOMES, CUSTOMS_MILESTONES, FORWARDER_MILESTONES, REPORTER_ROLES, TRANSPORT_MILESTONES, VERIFICATION_STATUSES, WAREHOUSE_MILESTONES, verificationStatus,
} from '@softlink/shared';
import { db, tx } from '../../db/client';
import {
  crDocuments, customsMilestones, externalCorroborations, externalEvents, forwarderAssignments, forwarderMilestones, shipmentEvents, transportAssignments,
  transportMilestones, transportVehicles, verificationChecks, warehouseAssignments, warehouseMilestones,
} from '../../db/schema';
import { newId } from '../../lib/ids';
import { exporterShipment, type Principal } from './context';
import { listShipmentHandovers } from './custody';
import { evaluateRules, type RuleMilestone } from './verification-rules';

type Exporter = Extract<Principal, { type: 'exporter' }>;

const lbl = <T extends { id: string; label: string }>(list: readonly T[], id: string) => list.find((m) => m.id === id)?.label ?? id;

// ═════════════════════════════ external corroboration ═════════════════════════════

/** Maps an event from an authenticated provider feed to the partner milestone it can corroborate. Only actual (not planned/estimated) events count. */
function corroboratingType(e: typeof externalEvents.$inferSelect): string | null {
  const payload = (e.payload ?? {}) as { eventClassifierCode?: string };
  const dcsa: Record<string, string> = { 'TRANSPORT:DEPA': 'departed', 'TRANSPORT:ARRI': 'arrived_destination', 'EQUIPMENT:LOAD': 'loaded', 'EQUIPMENT:GTIN': 'gated_in_terminal' };
  if (dcsa[e.eventType]) return payload.eventClassifierCode === 'ACT' ? dcsa[e.eventType]! : null;
  const t = e.eventType.toLowerCase();
  return ['departed', 'arrived_destination', 'loaded', 'gated_in_terminal', 'delivered_destination'].includes(t) ? t : null;
}

const CORROBORATION_WINDOW_MS = 48 * 3_600_000;

/**
 * Compares forwarder/carrier-reported milestones with events received from an authenticated provider feed (signed
 * webhook or DCSA pull). Writes a corroboration record only from those real records; nothing in the API can create one.
 */
export async function matchCorroborations(shipmentId: string) {
  const events = await db().select().from(externalEvents).where(eq(externalEvents.shipmentId, shipmentId));
  if (!events.length) return 0;
  const ms = await db().select().from(forwarderMilestones).where(eq(forwarderMilestones.shipmentId, shipmentId));
  let created = 0;
  for (const e of events) {
    const type = corroboratingType(e);
    if (!type || !e.occurredAt) continue;
    for (const m of ms.filter((x) => x.type === type)) {
      const diffH = Math.abs(+m.occurredAt - +e.occurredAt) / 3_600_000;
      const [row] = await db().insert(externalCorroborations).values({
        id: newId('xcor'), shipmentId, subjectTable: 'forwarder_milestones', subjectId: m.id, externalEventId: e.id, provider: e.provider,
        outcome: diffH * 3_600_000 <= CORROBORATION_WINDOW_MS ? 'consistent' : 'conflicting',
        detail: { providerEventType: e.eventType, providerTime: e.occurredAt, reportedTime: m.occurredAt, differenceHours: Math.round(diffH * 10) / 10, location: e.location },
      }).onConflictDoNothing().returning();
      if (row) created++;
    }
  }
  return created;
}

// ═════════════════════════════ trust view ═════════════════════════════

/**
 * Everything the exporter needs to judge a shipment's records: per milestone who reported it, when (reported vs
 * recorded), what evidence, who acknowledged it, whether an independent source corroborated it, and what is disputed;
 * plus every custody handover and the results of the consistency rules.
 */
export async function shipmentTrust(p: Exporter, shipmentId: string) {
  const s = await exporterShipment(p, shipmentId);
  await matchCorroborations(s.id);
  const [tAsg, wAsg, fAsg, tms, wms, fms, cms, docs, cors, acks, vehicles, handovers] = await Promise.all([
    db().select({ id: transportAssignments.id, name: transportAssignments.businessName }).from(transportAssignments).where(eq(transportAssignments.shipmentId, s.id)),
    db().select({ id: warehouseAssignments.id, name: warehouseAssignments.facilityName }).from(warehouseAssignments).where(eq(warehouseAssignments.shipmentId, s.id)),
    db().select({ id: forwarderAssignments.id, name: forwarderAssignments.companyName, role: forwarderAssignments.role }).from(forwarderAssignments).where(eq(forwarderAssignments.shipmentId, s.id)),
    db().select().from(transportMilestones).where(eq(transportMilestones.shipmentId, s.id)),
    db().select().from(warehouseMilestones).where(eq(warehouseMilestones.shipmentId, s.id)),
    db().select().from(forwarderMilestones).where(eq(forwarderMilestones.shipmentId, s.id)),
    db().select().from(customsMilestones).where(eq(customsMilestones.shipmentId, s.id)),
    db().select({ id: crDocuments.id, sha256: crDocuments.sha256, docType: crDocuments.docType, title: crDocuments.title, uploaderName: crDocuments.uploaderName, status: crDocuments.status }).from(crDocuments).where(eq(crDocuments.shipmentId, s.id)),
    db().select().from(externalCorroborations).where(eq(externalCorroborations.shipmentId, s.id)),
    db().select({ v: shipmentEvents.newValue, name: shipmentEvents.actorName }).from(shipmentEvents).where(and(eq(shipmentEvents.shipmentId, s.id), eq(shipmentEvents.eventType, 'transport.pickup_acknowledged'))),
    db().select({ assignmentId: transportVehicles.assignmentId, regNo: transportVehicles.regNo }).from(transportVehicles).where(inArray(transportVehicles.assignmentId, (await db().select({ id: transportAssignments.id }).from(transportAssignments).where(eq(transportAssignments.shipmentId, s.id))).map((x) => x.id).concat(['_']))),
    listShipmentHandovers(p, s.id),
  ]);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const name = (rows: { id: string; name: string }[], id: string) => rows.find((r) => r.id === id)?.name ?? '';
  const correctedT = new Set(tms.map((m) => m.correctsId).filter(Boolean));
  const ackOf = (id: string) => acks.find((a) => (a.v as { milestoneId?: string } | null)?.milestoneId === id)?.name ?? null;
  const corOf = (id: string) => cors.filter((c) => c.subjectId === id);
  const geo = (m: { lat: number | null; lng: number | null; accuracyM: number | null; locationSource: string | null; locationCapturedAt: Date | null }) =>
    m.lat != null && m.lng != null ? { lat: m.lat, lng: m.lng, accuracyM: m.accuracyM, source: m.locationSource, capturedAt: m.locationCapturedAt, note: 'Location captured when the update was submitted – not continuous tracking.' } : null;

  type Item = {
    table: string; id: string; party: string; partyName: string; reporter: string; type: string; label: string; reportedAt: Date | string | null; recordedAt: Date | null;
    location: string | null; geo: ReturnType<typeof geo>; evidence: { id: string; title: string; docType: string }[]; acknowledgedBy: string | null;
    corroboration: { provider: string; outcome: string; detail: unknown }[]; disputed: boolean; corrected: boolean; notes: string[];
  };
  const ev = (id: string | null) => (id && docById.get(id) ? [{ id, title: docById.get(id)!.title, docType: docById.get(id)!.docType }] : []);
  const items: Item[] = [
    ...tms.map((m) => ({
      table: 'transport_milestones', id: m.id, party: 'transporter', partyName: name(tAsg, m.assignmentId), reporter: REPORTER_ROLES.transporter, type: m.type, label: lbl(TRANSPORT_MILESTONES, m.type),
      reportedAt: m.occurredAt, recordedAt: m.recordedAt, location: m.location, geo: geo(m), evidence: ev(m.documentId), acknowledgedBy: m.type === 'picked_up' ? ackOf(m.id) : null,
      corroboration: [], disputed: false, corrected: correctedT.has(m.id), notes: m.correctsId ? [`Correction of an earlier record: ${m.correctionReason ?? ''}`] : [],
    })),
    ...wms.map((m) => ({
      table: 'warehouse_milestones', id: m.id, party: 'warehouse', partyName: name(wAsg, m.assignmentId), reporter: REPORTER_ROLES.warehouse, type: m.type, label: lbl(WAREHOUSE_MILESTONES, m.type),
      reportedAt: m.occurredAt, recordedAt: m.recordedAt, location: null, geo: geo(m), evidence: ev(m.documentId), acknowledgedBy: null, corroboration: [],
      disputed: m.type === 'shortage_damage_reported', corrected: false,
      notes: [m.packagesConfirmed != null ? `${m.packagesConfirmed} packages confirmed` : '', m.discrepancyCount ? `${m.discrepancyCount} packages short / damaged` : '', m.containerNo ? `Container ${m.containerNo}` : '', m.sealNo ? `Seal ${m.sealNo}` : ''].filter(Boolean),
    })),
    ...fms.map((m) => {
      const a = fAsg.find((x) => x.id === m.assignmentId);
      const c = corOf(m.id);
      return {
        table: 'forwarder_milestones', id: m.id, party: 'forwarder', partyName: a?.name ?? '', reporter: a?.role === 'carrier' ? REPORTER_ROLES.carrier : REPORTER_ROLES.forwarder, type: m.type, label: lbl(FORWARDER_MILESTONES, m.type),
        reportedAt: m.occurredAt, recordedAt: m.recordedAt, location: m.location, geo: geo(m), evidence: ev(m.documentId), acknowledgedBy: null,
        corroboration: c.map((x) => ({ provider: x.provider, outcome: x.outcome, detail: x.detail })), disputed: false, corrected: false,
        notes: m.type === 'delay_reported' ? ['Delay reported by the partner'] : [],
      };
    }),
    ...cms.filter((c) => c.updatedAt).map((c) => {
      const def = CUSTOMS_MILESTONES.find((x) => x.id === c.type);
      const state = (def?.states as Record<string, string> | undefined)?.[c.status] ?? c.status;
      const notes: string[] = [];
      if (c.type === 'sb_filing' && c.reference) notes.push(`Shipping Bill no. ${c.reference}`);
      if (c.type === 'leo' && c.status === 'issued')
        notes.push(c.evidenceDocId ? 'LEO document attached; independent Customs verification unavailable (no authorised ICEGATE integration).' : `LEO reported without the LEO document${c.evidenceException ? ` – broker's note: ${c.evidenceException}` : ''}.`);
      else if (c.evidenceException) notes.push(`Broker's note on evidence: ${c.evidenceException}`);
      return {
        table: 'customs_milestones', id: c.id, party: 'broker', partyName: c.updatedByName ?? '', reporter: REPORTER_ROLES.broker, type: c.type, label: `${def?.label ?? c.type}: ${state}`,
        reportedAt: c.eventDate, recordedAt: c.updatedAt, location: null, geo: null, evidence: ev(c.evidenceDocId), acknowledgedBy: null, corroboration: [],
        disputed: false, corrected: false, notes,
      };
    }),
  ];
  const milestones = items
    .map((i) => {
      const independent = i.corroboration.find((c) => c.outcome === 'consistent');
      const status = verificationStatus({ evidence: i.evidence.length, acknowledgedBy: i.acknowledgedBy, corroboratedBy: independent?.provider ?? null, disputed: i.disputed || i.corroboration.some((c) => c.outcome === 'conflicting') });
      return { ...i, status, statusLabel: VERIFICATION_STATUSES[status], independentSource: independent ? independent.provider : null };
    })
    .sort((a, b) => +new Date(a.reportedAt ?? a.recordedAt ?? 0) - +new Date(b.reportedAt ?? b.recordedAt ?? 0));

  // Consistency rules – derived data, re-evaluated on every read and stored with the evaluation time.
  const ruleMs: RuleMilestone[] = [
    ...tms.map((m) => ({ table: 'transport_milestones' as const, id: m.id, assignmentId: m.assignmentId, type: m.type, label: lbl(TRANSPORT_MILESTONES, m.type), occurredAt: m.occurredAt, recordedAt: m.recordedAt, packages: m.packages, documentId: m.documentId, lat: m.lat, lng: m.lng, corrected: correctedT.has(m.id) })),
    ...wms.map((m) => ({ table: 'warehouse_milestones' as const, id: m.id, assignmentId: m.assignmentId, type: m.type, label: lbl(WAREHOUSE_MILESTONES, m.type), occurredAt: m.occurredAt, recordedAt: m.recordedAt, packages: m.packagesConfirmed, containerNo: m.containerNo, sealNo: m.sealNo, documentId: m.documentId, lat: m.lat, lng: m.lng })),
    ...fms.map((m) => ({ table: 'forwarder_milestones' as const, id: m.id, assignmentId: m.assignmentId, type: m.type, label: lbl(FORWARDER_MILESTONES, m.type), occurredAt: m.occurredAt, recordedAt: m.recordedAt, documentId: m.documentId, lat: m.lat, lng: m.lng })),
  ];
  const checks = evaluateRules({
    shipment: { mode: s.mode, packages: s.packages, quantity: s.quantity, quantityUnit: s.quantityUnit },
    milestones: ruleMs,
    handovers: handovers.map((h) => ({ ...h, evidence: h.verification.evidence })),
    vehicles,
    customs: cms.map((c) => ({ type: c.type, status: c.status, reference: c.reference, eventDate: c.eventDate, evidenceDocId: c.evidenceDocId, evidenceException: c.evidenceException })),
    docs,
    milestoneEvidence: ruleMs.filter((m) => m.documentId && !m.corrected).map((m) => ({ subjectId: m.id, label: m.label, documentId: m.documentId! })),
    corroborations: cors.map((c) => ({ subjectId: c.subjectId, outcome: c.outcome, provider: c.provider, detail: c.detail })),
    hasTransporter: tAsg.length > 0,
  });
  const evaluatedAt = new Date();
  await tx(async () => {
    await db().delete(verificationChecks).where(eq(verificationChecks.shipmentId, s.id));
    await db().insert(verificationChecks).values(checks.map((c) => ({ id: newId('vchk'), shipmentId: s.id, ruleId: c.ruleId, outcome: c.outcome, subjectType: c.subjectType, subjectId: c.subjectId, message: c.message, detail: c.detail ?? null, evaluatedAt })));
  });

  const openHandovers = handovers.filter((h) => h.state === 'pending').length;
  const openDiscrepancies = handovers.filter((h) => h.discrepancyStatus === 'open').length;
  return {
    shipment: { id: s.id, ref: s.ref, mode: s.mode, packages: s.packages },
    handovers,
    milestones,
    checks: checks.map((c) => ({ ...c, outcomeLabel: CHECK_OUTCOMES[c.outcome] })),
    evaluatedAt,
    summary: {
      pendingHandovers: openHandovers,
      openDiscrepancies,
      corroborated: milestones.filter((m) => m.status === 'independently_corroborated').length,
      reportedOnly: milestones.filter((m) => m.status === 'reported').length,
      issues: checks.filter((c) => c.outcome !== 'ok').length,
    },
    independentSources: {
      customs: 'Not connected. Customs status here is as reported by the Customs Broker, with the documents they attached. CargoSync has no authorised ICEGATE access.',
      carrier: cors.length ? 'Carrier/provider events received from a configured integration are compared with partner reports.' : 'No carrier or provider events have been received for this shipment, so nothing is independently corroborated.',
      custody: 'Handovers are confirmed by the parties involved. No independent source (e.g. a terminal or e-seal system) is connected.',
    },
  };
}
