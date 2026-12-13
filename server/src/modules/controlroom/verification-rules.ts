import { TRANSPORT_MILESTONES, type CheckOutcome } from '@softlink/shared';

/**
 * Deterministic consistency rules. No AI, no external calls: each rule compares what different parties recorded and
 * reports an inconsistency for a person to review. "No identified inconsistency" is NOT proof that events happened.
 */

export interface RuleMilestone {
  table: 'transport_milestones' | 'warehouse_milestones' | 'forwarder_milestones';
  id: string;
  assignmentId: string;
  type: string;
  label: string;
  occurredAt: Date;
  recordedAt: Date;
  packages?: number | null;
  containerNo?: string | null;
  sealNo?: string | null;
  documentId?: string | null;
  lat?: number | null;
  lng?: number | null;
  corrected?: boolean;
}
export interface RuleHandover {
  id: string;
  ref: string;
  fromType: string;
  fromAssignmentId: string | null;
  toType: string;
  toAssignmentId: string | null;
  toName: string;
  handedAt: Date;
  state: string;
  packages: number | null;
  receivedPackages: number | null;
  quantity: number | null;
  quantityUnit: string | null;
  vehicleRegNo: string | null;
  containerNo: string | null;
  sealNo: string | null;
  receivedSealNo: string | null;
  discrepancyStatus: string;
  evidence: number;
  decidedOnBehalf: boolean;
  lat: number | null;
  lng: number | null;
}
export interface RuleInput {
  shipment: { mode: string | null; packages: number | null; quantity: number | null; quantityUnit: string | null };
  milestones: RuleMilestone[];
  handovers: RuleHandover[];
  vehicles: { assignmentId: string; regNo: string }[];
  customs: { type: string; status: string; reference: string | null; eventDate: string | null; evidenceDocId: string | null; evidenceException: string | null }[];
  docs: { id: string; sha256: string | null; docType: string; title: string; uploaderName: string; status: string }[];
  milestoneEvidence: { subjectId: string; label: string; documentId: string }[];
  corroborations: { subjectId: string; outcome: string; provider: string; detail: unknown }[];
  hasTransporter: boolean;
}
export interface Check { ruleId: string; outcome: CheckOutcome; subjectType: string; subjectId: string | null; message: string; detail?: Record<string, unknown> }

const HOUR = 3_600_000;
const norm = (v: string | null | undefined) => (v ?? '').replace(/[\s-]/g, '').toUpperCase();
const fmt = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

const TRANSPORT_ORDER: string[] = TRANSPORT_MILESTONES.map((m) => m.id);
const FORWARDER_ORDER = ['booking_requested', 'booking_confirmed', 'cargo_received', 'gated_in_terminal', 'loaded', 'departed', 'arrived_destination', 'delivered_destination'];
const WAREHOUSE_ORDER = ['arrived_facility', 'gate_in', 'cargo_received', 'stuffing_started', 'stuffing_completed'];

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

function sequence(rows: RuleMilestone[], order: string[], ruleId: string, party: string): Check[] {
  const out: Check[] = [];
  const live = rows.filter((m) => !m.corrected && order.includes(m.type));
  for (const a of live)
    for (const b of live) {
      if (a.assignmentId !== b.assignmentId) continue;
      if (order.indexOf(a.type) < order.indexOf(b.type) && +a.occurredAt > +b.occurredAt + 5 * 60_000)
        out.push({ ruleId, outcome: 'sequence_warning', subjectType: a.table, subjectId: b.id, message: `${party}: “${b.label}” is reported at ${fmt(b.occurredAt)}, before “${a.label}” at ${fmt(a.occurredAt)}.` });
    }
  return out;
}

export function evaluateRules(d: RuleInput): Check[] {
  const out: Check[] = [];
  const tm = d.milestones.filter((m) => m.table === 'transport_milestones');
  const wm = d.milestones.filter((m) => m.table === 'warehouse_milestones');
  const fm = d.milestones.filter((m) => m.table === 'forwarder_milestones');
  const live = (rows: RuleMilestone[], type: string) => rows.filter((m) => m.type === type && !m.corrected).sort((a, b) => +a.occurredAt - +b.occurredAt);
  const activeHandovers = d.handovers.filter((h) => h.state !== 'cancelled');

  // ── sequence ──
  out.push(...sequence(tm, TRANSPORT_ORDER, 'sequence.transport', 'Transporter'));
  out.push(...sequence(fm, FORWARDER_ORDER, 'sequence.forwarder', 'Forwarder / carrier'));
  out.push(...sequence(wm, WAREHOUSE_ORDER, 'sequence.warehouse', 'Warehouse / CFS'));
  for (const h of activeHandovers.filter((x) => x.fromType === 'transporter')) {
    const pick = live(tm, 'picked_up').find((m) => m.assignmentId === h.fromAssignmentId);
    if (pick && +h.handedAt < +pick.occurredAt - 5 * 60_000)
      out.push({ ruleId: 'sequence.handover_before_pickup', outcome: 'sequence_warning', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: handover time ${fmt(h.handedAt)} is earlier than the reported pickup (${fmt(pick.occurredAt)}).` });
  }
  if (d.shipment.mode === 'sea' || d.shipment.mode === 'air') {
    const leo = d.customs.find((c) => c.type === 'leo');
    const loadedOrDeparted = [...live(fm, 'loaded'), ...live(fm, 'departed')].sort((a, b) => +a.occurredAt - +b.occurredAt)[0];
    if (loadedOrDeparted) {
      if (!leo || leo.status !== 'issued')
        out.push({ ruleId: 'sequence.loading_before_leo', outcome: 'sequence_warning', subjectType: 'forwarder_milestones', subjectId: loadedOrDeparted.id, message: `“${loadedOrDeparted.label}” is reported, but the Customs Broker has not reported the Let Export Order (LEO). Export cargo is normally loaded only after LEO.` });
      else if (leo.eventDate && leo.eventDate > loadedOrDeparted.occurredAt.toISOString().slice(0, 10))
        out.push({ ruleId: 'sequence.loading_before_leo', outcome: 'sequence_warning', subjectType: 'forwarder_milestones', subjectId: loadedOrDeparted.id, message: `“${loadedOrDeparted.label}” (${loadedOrDeparted.occurredAt.toISOString().slice(0, 10)}) is dated before the broker-reported LEO date (${leo.eventDate}).` });
    }
  }
  // Warehouse receipt is not the same as transporter arrival: flag receipt reported without an acknowledged handover into the facility.
  const receipt = [...live(wm, 'gate_in'), ...live(wm, 'cargo_received')][0];
  if (receipt && d.hasTransporter) {
    const intoWarehouse = activeHandovers.filter((h) => h.toType === 'warehouse');
    if (!intoWarehouse.some((h) => h.state !== 'pending'))
      out.push({ ruleId: 'sequence.receipt_without_handover', outcome: 'manual_review', subjectType: 'warehouse_milestones', subjectId: receipt.id, message: `The warehouse reported “${receipt.label}”, but no transporter → warehouse handover has been acknowledged in CargoSync yet.` });
  }

  // ── quantity ──
  for (const h of activeHandovers) {
    // A discrepancy already resolved by the parties is shown on the handover itself; it is not re-raised here.
    if (h.discrepancyStatus !== 'resolved' && h.packages != null && h.receivedPackages != null && h.packages !== h.receivedPackages)
      out.push({ ruleId: 'quantity.handover_received', outcome: 'quantity_discrepancy', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: ${h.receivedPackages} packages received against ${h.packages} declared by the sender.`, detail: { declared: h.packages, received: h.receivedPackages } });
    if (d.shipment.packages != null && h.packages != null && h.packages !== d.shipment.packages)
      out.push({ ruleId: 'quantity.handover_vs_shipment', outcome: 'quantity_discrepancy', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: ${h.packages} packages declared, but the shipment record has ${d.shipment.packages}. This can be correct for a part shipment – please confirm.` });
    if (h.quantity != null && d.shipment.quantity != null && h.quantityUnit && d.shipment.quantityUnit && h.quantityUnit.toLowerCase() === d.shipment.quantityUnit.toLowerCase() && h.quantity !== d.shipment.quantity)
      out.push({ ruleId: 'quantity.units', outcome: 'quantity_discrepancy', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: ${h.quantity} ${h.quantityUnit} declared vs ${d.shipment.quantity} ${d.shipment.quantityUnit} on the shipment record.` });
  }
  for (const m of [...live(tm, 'picked_up'), ...live(wm, 'cargo_received'), ...live(wm, 'package_count_confirmed')])
    if (m.packages != null && d.shipment.packages != null && m.packages !== d.shipment.packages)
      out.push({ ruleId: 'quantity.milestone_vs_shipment', outcome: 'quantity_discrepancy', subjectType: m.table, subjectId: m.id, message: `“${m.label}” reports ${m.packages} packages; the shipment record has ${d.shipment.packages}.` });

  // ── identifiers ──
  for (const h of activeHandovers) {
    if (h.discrepancyStatus !== 'resolved' && h.sealNo && h.receivedSealNo && norm(h.sealNo) !== norm(h.receivedSealNo))
      out.push({ ruleId: 'identifier.seal_received', outcome: 'identifier_mismatch', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: receiver recorded seal ${h.receivedSealNo}, sender declared ${h.sealNo}.` });
    if (h.fromType === 'transporter' && h.vehicleRegNo) {
      const regs = d.vehicles.filter((v) => v.assignmentId === h.fromAssignmentId).map((v) => norm(v.regNo));
      if (regs.length && !regs.includes(norm(h.vehicleRegNo)))
        out.push({ ruleId: 'identifier.vehicle', outcome: 'identifier_mismatch', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: vehicle ${h.vehicleRegNo} is not a vehicle the transporter allocated to this job.` });
    }
    if (h.fromType === 'warehouse' && (h.containerNo || h.sealNo)) {
      const stuffed = wm.filter((m) => m.assignmentId === h.fromAssignmentId && !m.corrected && (m.containerNo || m.sealNo));
      const containers = stuffed.map((m) => norm(m.containerNo)).filter(Boolean);
      const seals = stuffed.map((m) => norm(m.sealNo)).filter(Boolean);
      if (h.containerNo && containers.length && !containers.includes(norm(h.containerNo)))
        out.push({ ruleId: 'identifier.container', outcome: 'identifier_mismatch', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: container ${h.containerNo} differs from the container the warehouse reported at stuffing (${[...new Set(containers)].join(', ')}).` });
      if (h.sealNo && seals.length && !seals.includes(norm(h.sealNo)))
        out.push({ ruleId: 'identifier.seal', outcome: 'identifier_mismatch', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: seal ${h.sealNo} differs from the seal recorded at stuffing (${[...new Set(seals)].join(', ')}).` });
    }
  }
  const sb = d.customs.find((c) => c.type === 'sb_filing');
  // Brokers often write the number with a prefix ("SB 4210337"); only the digits are checked.
  if (sb?.status === 'filed' && sb.reference && !/^\d{6,8}$/.test(sb.reference.replace(/\D/g, '')))
    out.push({ ruleId: 'identifier.shipping_bill', outcome: 'manual_review', subjectType: 'customs_milestone', subjectId: 'sb_filing', message: `Shipping Bill number “${sb.reference}” does not look like the usual 7-digit format. Please confirm it with the broker.` });

  // ── time ──
  for (const m of d.milestones.filter((x) => !x.corrected)) {
    const lag = +m.recordedAt - +m.occurredAt;
    if (lag > 72 * HOUR) out.push({ ruleId: 'time.late_entry', outcome: 'time_location_warning', subjectType: m.table, subjectId: m.id, message: `“${m.label}” was recorded ${Math.round(lag / 86_400_000)} day(s) after the time it says it happened.` });
    if (lag < -10 * 60_000) out.push({ ruleId: 'time.future', outcome: 'time_location_warning', subjectType: m.table, subjectId: m.id, message: `“${m.label}” has a reported time later than when it was recorded.` });
  }

  // ── location (only from points the user chose to capture) ──
  const points = [
    ...d.milestones.filter((m) => !m.corrected && m.lat != null && m.lng != null).map((m) => ({ id: m.id, table: m.table as string, label: m.label, at: m.occurredAt, lat: m.lat!, lng: m.lng! })),
    ...activeHandovers.filter((h) => h.lat != null && h.lng != null).map((h) => ({ id: h.id, table: 'custody_handover', label: h.ref, at: h.handedAt, lat: h.lat!, lng: h.lng! })),
  ].sort((a, b) => +a.at - +b.at);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const km = haversineKm(a, b);
    const hours = Math.max((+b.at - +a.at) / HOUR, 1 / 60);
    if (km > 50 && km / hours > 120)
      out.push({ ruleId: 'location.implausible_travel', outcome: 'time_location_warning', subjectType: b.table, subjectId: b.id, message: `“${a.label}” and “${b.label}” are ${Math.round(km)} km apart but only ${hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toFixed(1)} h`} apart in time.` });
  }

  // ── evidence ──
  const bySha = new Map<string, typeof d.docs>();
  for (const doc of d.docs.filter((x) => x.sha256 && x.status !== 'superseded')) bySha.set(doc.sha256!, [...(bySha.get(doc.sha256!) ?? []), doc]);
  for (const [, docs] of bySha) {
    const types = new Set(docs.map((x) => x.docType));
    if (docs.length > 1 && types.size > 1)
      out.push({ ruleId: 'evidence.same_file_different_type', outcome: 'conflicting_evidence', subjectType: 'document', subjectId: docs[0]!.id, message: `The same file was uploaded as different document types: ${docs.map((x) => `“${x.title}” (${x.uploaderName})`).join(', ')}.` });
  }
  const evBySha = new Map<string, Set<string>>();
  for (const e of d.milestoneEvidence) {
    const sha = d.docs.find((x) => x.id === e.documentId)?.sha256;
    if (sha) evBySha.set(sha, new Set([...(evBySha.get(sha) ?? []), e.label]));
  }
  for (const [, labels] of evBySha)
    if (labels.size > 1) out.push({ ruleId: 'evidence.reused', outcome: 'conflicting_evidence', subjectType: 'document', subjectId: null, message: `The same file is attached as evidence for different events: ${[...labels].join(', ')}.` });
  const leo = d.customs.find((c) => c.type === 'leo');
  if (leo?.status === 'issued' && !leo.evidenceDocId)
    out.push({ ruleId: 'evidence.leo_document', outcome: 'missing_evidence', subjectType: 'customs_milestone', subjectId: 'leo', message: `LEO is reported as issued without the LEO document${leo.evidenceException ? ` (broker's note: ${leo.evidenceException})` : ''}.` });
  if (sb?.status === 'filed' && !sb.reference)
    out.push({ ruleId: 'evidence.sb_reference', outcome: 'missing_evidence', subjectType: 'customs_milestone', subjectId: 'sb_filing', message: 'Shipping Bill is reported as filed without a Shipping Bill number.' });
  for (const h of activeHandovers.filter((x) => x.toType === 'external' && x.state !== 'pending' && x.evidence === 0))
    out.push({ ruleId: 'evidence.external_receiver', outcome: 'missing_evidence', subjectType: 'custody_handover', subjectId: h.id, message: `${h.ref}: delivered to ${h.toName}, who is not on CargoSync, and no proof of delivery is attached.` });
  for (const c of d.corroborations.filter((x) => x.outcome === 'conflicting'))
    out.push({ ruleId: 'evidence.external_conflict', outcome: 'conflicting_evidence', subjectType: 'forwarder_milestones', subjectId: c.subjectId, message: `An event from ${c.provider} does not match the time reported by the partner.`, detail: c.detail as Record<string, unknown> });

  if (!out.length) out.push({ ruleId: 'summary', outcome: 'ok', subjectType: 'shipment', subjectId: null, message: 'No identified inconsistency in the recorded data. This is not proof that the events happened.' });
  return out;
}
