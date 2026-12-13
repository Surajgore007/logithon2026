import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client';
import {
  brokerAssignments, brokerInvitations, crDocuments, customsMilestones, customsRequests, exportShipments, forwarderAssignments, forwarderBookings, forwarderMilestones,
  shipmentEvents, transportAssignments, custodyHandovers, transportIssues, transportMilestones, warehouseAssignments, warehouseMilestones,
} from '../../db/schema';
import type { Principal } from './context';

/**
 * Operational analytics and partner performance for one exporter organisation. Every number is
 * computed from recorded rows and timestamps. Averages need at least MIN_SAMPLE observations;
 * below that the API returns `null` with the observation count so the UI can say "not enough data".
 * Partner-reported times are what the partner entered – they are not independent proof.
 */
type Exporter = Extract<Principal, { type: 'exporter' }>;
export const MIN_SAMPLE = 3;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RESPONSE_SLA_HOURS = 48;

export const analyticsFilterSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  destination: z.string().max(80).optional(),
  mode: z.enum(['sea', 'air', 'road', 'other']).optional(),
  status: z.enum(['draft', 'active', 'completed', 'cancelled']).optional(),
  partner: z.string().max(200).optional(),
  exception: z.enum(['partner_unresponsive', 'unacknowledged_handover', 'dispute', 'transport_issue', 'customs_request', 'overdue', 'missing_info', 'delay']).optional(),
});
export type AnalyticsFilter = z.infer<typeof analyticsFilterSchema>;

export function stat(values: number[]) {
  const n = values.length;
  if (n < MIN_SAMPLE) return { n, avg: null as number | null, median: null as number | null, insufficient: true };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const median = n % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const round = (v: number) => Math.round(v * 10) / 10;
  return { n, avg: round(values.reduce((a, b) => a + b, 0) / n), median: round(median), insufficient: false };
}
const t = (v: Date | string | null | undefined) => (v ? new Date(v).getTime() : null);
const today = () => new Date().toISOString().slice(0, 10);

async function loadOrg(orgId: string) {
  const shipments = await db().select().from(exportShipments).where(eq(exportShipments.orgId, orgId));
  const ids = shipments.map((s) => s.id);
  if (!ids.length) return { shipments, ids, b: [], binv: [], ta: [], wa: [], fa: [], tm: [], wm: [], fm: [], cm: [], cr: [], ch: [] as (typeof custodyHandovers.$inferSelect)[], ti: [], fb: [], docs: [] };
  const [b, ta, wa, fa, tm, wm, fm, cm, cr, ti, fb, docs] = await Promise.all([
    db().select().from(brokerAssignments).where(inArray(brokerAssignments.shipmentId, ids)),
    db().select().from(transportAssignments).where(inArray(transportAssignments.shipmentId, ids)),
    db().select().from(warehouseAssignments).where(inArray(warehouseAssignments.shipmentId, ids)),
    db().select().from(forwarderAssignments).where(inArray(forwarderAssignments.shipmentId, ids)),
    db().select().from(transportMilestones).where(inArray(transportMilestones.shipmentId, ids)),
    db().select().from(warehouseMilestones).where(inArray(warehouseMilestones.shipmentId, ids)),
    db().select().from(forwarderMilestones).where(inArray(forwarderMilestones.shipmentId, ids)),
    db().select().from(customsMilestones).where(inArray(customsMilestones.shipmentId, ids)),
    db().select().from(customsRequests).where(inArray(customsRequests.shipmentId, ids)),
    db().select().from(transportIssues).where(inArray(transportIssues.shipmentId, ids)),
    db().select().from(forwarderBookings).where(inArray(forwarderBookings.shipmentId, ids)).orderBy(desc(forwarderBookings.version)),
    db().select({ id: crDocuments.id, shipmentId: crDocuments.shipmentId, uploaderType: crDocuments.uploaderType, uploaderId: crDocuments.uploaderId, createdAt: crDocuments.createdAt }).from(crDocuments).where(inArray(crDocuments.shipmentId, ids)),
  ]);
  const binv = b.length ? await db().select().from(brokerInvitations).where(inArray(brokerInvitations.assignmentId, b.map((x) => x.id))) : [];
  const ch = await db().select().from(custodyHandovers).where(inArray(custodyHandovers.shipmentId, ids));
  return { shipments, ids, b, binv, ta, wa, fa, tm, wm, fm, cm, cr, ch, ti, fb, docs };
}
type Data = Awaited<ReturnType<typeof loadOrg>>;

/** Every partner assignment of the organisation in one shape. */
function partnerAssignments(d: Data) {
  const firstInv = (aid: string) => d.binv.filter((i) => i.assignmentId === aid).sort((a, b) => +a.createdAt - +b.createdAt)[0];
  return [
    ...d.b.map((a) => {
      const inv = firstInv(a.id);
      return { kind: 'broker' as const, id: a.id, shipmentId: a.shipmentId, name: a.businessName, email: a.email.toLowerCase(), status: a.status === 'revoked' ? 'withdrawn' : inv?.acceptedAt ? 'accepted' : 'invited', createdAt: a.createdAt, respondedAt: inv?.acceptedAt ?? null };
    }),
    ...d.ta.map((a) => ({ kind: 'transporter' as const, id: a.id, shipmentId: a.shipmentId, name: a.businessName, email: a.email.toLowerCase(), status: a.status, createdAt: a.createdAt, respondedAt: a.respondedAt })),
    ...d.wa.map((a) => ({ kind: 'warehouse' as const, id: a.id, shipmentId: a.shipmentId, name: a.facilityName, email: a.email.toLowerCase(), status: a.status, createdAt: a.createdAt, respondedAt: a.respondedAt })),
    ...d.fa.map((a) => ({ kind: 'forwarder' as const, id: a.id, shipmentId: a.shipmentId, name: a.companyName, email: a.email.toLowerCase(), status: a.status, createdAt: a.createdAt, respondedAt: a.respondedAt })),
  ];
}

type Attention = { shipmentId: string; ref: string; category: string; title: string; detail: string; since: Date | string | null };

function attentionItems(d: Data): Attention[] {
  const ref = (id: string) => d.shipments.find((s) => s.id === id)?.ref ?? '';
  const out: Attention[] = [];
  const now = Date.now();
  for (const p of partnerAssignments(d)) {
    if (['invited', 'awaiting_response'].includes(p.status) && now - +p.createdAt > RESPONSE_SLA_HOURS * HOUR)
      out.push({ shipmentId: p.shipmentId, ref: ref(p.shipmentId), category: 'partner_unresponsive', title: `${p.name} has not responded`, detail: `Invited ${Math.floor((now - +p.createdAt) / DAY)} day(s) ago as ${p.kind}`, since: p.createdAt });
  }
  for (const h of d.ch) {
    const yours = h.toType === 'external' || h.toType === 'exporter';
    if (h.state === 'pending')
      out.push({ shipmentId: h.shipmentId, ref: ref(h.shipmentId), category: 'unacknowledged_handover', title: yours ? 'Handover awaiting your acknowledgement' : `Handover awaiting acknowledgement by ${h.toName}`, detail: `${h.ref}: reported by ${h.fromName}`, since: h.createdAt });
    if (h.discrepancyStatus === 'open')
      out.push({ shipmentId: h.shipmentId, ref: ref(h.shipmentId), category: 'dispute', title: h.state === 'disputed' ? 'Handover disputed and unresolved' : 'Handover received with an open discrepancy', detail: `${h.ref}: ${h.decisionRemarks ?? `${h.fromName} → ${h.toName}`}`, since: h.decidedAt ?? h.createdAt });
  }
  for (const m of d.wm) if (m.type === 'shortage_damage_reported') out.push({ shipmentId: m.shipmentId, ref: ref(m.shipmentId), category: 'dispute', title: 'Shortage or damage reported at warehouse', detail: m.remarks ?? 'Reported by warehouse / CFS', since: m.occurredAt });
  for (const i of d.ti) if (!['resolved', 'closed'].includes(i.status)) out.push({ shipmentId: i.shipmentId, ref: ref(i.shipmentId), category: 'transport_issue', title: `Transport issue: ${i.category.replace(/_/g, ' ')}`, detail: i.description.slice(0, 160), since: i.createdAt });
  for (const r of d.cr) if (r.status === 'open') out.push({ shipmentId: r.shipmentId, ref: ref(r.shipmentId), category: 'customs_request', title: r.kind === 'customs_query' ? `Customs query: ${r.title}` : `Broker request: ${r.title}`, detail: r.requiredAction ?? r.details.slice(0, 160), since: r.createdAt });
  for (const m of d.fm) if (m.type === 'delay_reported') out.push({ shipmentId: m.shipmentId, ref: ref(m.shipmentId), category: 'delay', title: 'Delay reported by forwarder / carrier', detail: m.remarks ?? '', since: m.occurredAt });
  const latestBooking = new Map<string, (typeof d.fb)[number]>();
  for (const b of d.fb) if (!latestBooking.has(b.assignmentId)) latestBooking.set(b.assignmentId, b);
  const todayStr = today();
  for (const s of d.shipments.filter((x) => x.status === 'active')) {
    const fms = d.fm.filter((m) => m.shipmentId === s.id);
    const departed = fms.some((m) => m.type === 'departed');
    const arrived = fms.some((m) => m.type === 'arrived_destination');
    const fa = d.fa.find((a) => a.shipmentId === s.id && ['accepted', 'completed'].includes(a.status));
    const bk = fa ? latestBooking.get(fa.id) : undefined;
    if (bk?.etd && bk.etd < todayStr && !departed) out.push({ shipmentId: s.id, ref: s.ref, category: 'overdue', title: 'Departure overdue', detail: `Recorded ETD ${bk.etd}; no departure reported`, since: bk.etd });
    if (bk?.eta && bk.eta < todayStr && departed && !arrived) out.push({ shipmentId: s.id, ref: s.ref, category: 'overdue', title: 'Arrival overdue', detail: `Recorded ETA ${bk.eta}; no arrival reported`, since: bk.eta });
    if (!bk && s.targetShipDate && s.targetShipDate < todayStr && !departed) out.push({ shipmentId: s.id, ref: s.ref, category: 'overdue', title: 'Target shipment date passed', detail: `Your target date was ${s.targetShipDate}; no departure reported`, since: s.targetShipDate });
    const missing = [!s.goodsDescription && 'goods description', !s.hsCode && 'HS code', !s.packages && 'package count', !s.grossWeightKg && 'gross weight', !s.invoiceNo && 'invoice number', !d.docs.some((x) => x.shipmentId === s.id && x.uploaderType === 'exporter') && 'documents'].filter(Boolean);
    if (missing.length) out.push({ shipmentId: s.id, ref: s.ref, category: 'missing_info', title: 'Shipment information incomplete', detail: `Missing: ${missing.join(', ')}`, since: s.activatedAt ?? s.createdAt });
  }
  return out.sort((a, b) => (t(a.since) ?? 0) - (t(b.since) ?? 0));
}

function applyFilter(d: Data, f: AnalyticsFilter): Data {
  const partnerShip = f.partner ? new Set(partnerAssignments(d).filter((p) => p.email === f.partner!.toLowerCase()).map((p) => p.shipmentId)) : null;
  const keep = d.shipments.filter((s) => {
    const c = (s.activatedAt ?? s.createdAt).toISOString().slice(0, 10);
    if (f.from && c < f.from) return false;
    if (f.to && c > f.to) return false;
    if (f.destination && (s.destCountry ?? '').toLowerCase() !== f.destination.toLowerCase()) return false;
    if (f.mode && s.mode !== f.mode) return false;
    if (f.status && s.status !== f.status) return false;
    if (partnerShip && !partnerShip.has(s.id)) return false;
    return true;
  });
  const ids = new Set(keep.map((s) => s.id));
  const by = <T extends { shipmentId: string }>(rows: T[]) => rows.filter((r) => ids.has(r.shipmentId));
  const ta = by(d.ta);
  const wa = by(d.wa);
  const b = by(d.b);
  return {
    shipments: keep, ids: [...ids], b, binv: d.binv.filter((i) => b.some((x) => x.id === i.assignmentId)), ta, wa, fa: by(d.fa), tm: by(d.tm), wm: by(d.wm), fm: by(d.fm), cm: by(d.cm), cr: by(d.cr),
    ch: by(d.ch), ti: by(d.ti), fb: by(d.fb), docs: by(d.docs),
  };
}

export async function operationalAnalytics(e: Exporter, f: AnalyticsFilter) {
  const all = await loadOrg(e.orgId);
  const d = applyFilter(all, f);
  const count = <K extends string>(vals: K[]) => Object.entries(vals.reduce<Record<string, number>>((m, v) => ((m[v] = (m[v] ?? 0) + 1), m), {})).map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n);
  let attention = attentionItems(d);
  if (f.exception) attention = attention.filter((a) => a.category === f.exception);

  // stage durations, in days, between recorded milestones on the same shipment
  const first = (rows: { shipmentId: string; type: string; occurredAt: Date }[], sid: string, type: string) => {
    const v = rows.filter((r) => r.shipmentId === sid && r.type === type).map((r) => +r.occurredAt);
    return v.length ? Math.min(...v) : null;
  };
  const leoAt = (sid: string) => {
    const m = d.cm.find((c) => c.shipmentId === sid && c.type === 'leo' && c.status === 'issued');
    return m ? t(m.eventDate ?? m.updatedAt) : null;
  };
  const stages: Record<string, number[]> = { created_to_pickup: [], pickup_to_leo: [], leo_to_departure: [], departure_to_arrival: [] };
  for (const s of d.shipments) {
    const created = +(s.activatedAt ?? s.createdAt);
    const pickup = first(d.tm, s.id, 'picked_up');
    const leo = leoAt(s.id);
    const dep = first(d.fm, s.id, 'departed');
    const arr = first(d.fm, s.id, 'arrived_destination');
    const push = (k: string, a: number | null, b: number | null) => { if (a != null && b != null && b >= a) stages[k]!.push((b - a) / DAY); };
    push('created_to_pickup', created, pickup);
    push('pickup_to_leo', pickup, leo);
    push('leo_to_departure', leo, dep);
    push('departure_to_arrival', dep, arr);
  }
  const stageStats = Object.entries(stages).map(([key, v]) => ({ key, ...stat(v) }));
  const longStages = stageStats.filter((s) => !s.insufficient && s.median != null).flatMap((s) => {
    const v = stages[s.key]!;
    const p = s.median! * 2;
    return v.filter((x) => x > p && x > 2).length ? [{ key: s.key, median: s.median, slowCount: v.filter((x) => x > p && x > 2).length }] : [];
  });

  const pa = partnerAssignments(d);
  const responseHours = pa.filter((p) => p.respondedAt).map((p) => (+p.respondedAt! - +p.createdAt) / HOUR);
  const events = d.ids.length
    ? await db().select({ id: shipmentEvents.id, shipmentId: shipmentEvents.shipmentId, at: shipmentEvents.at, summary: shipmentEvents.summary, actorRole: shipmentEvents.actorRole, source: shipmentEvents.source })
        .from(shipmentEvents).where(inArray(shipmentEvents.shipmentId, d.ids)).orderBy(desc(shipmentEvents.at)).limit(15)
    : [];
  const ref = (id: string) => d.shipments.find((s) => s.id === id)?.ref ?? '';

  return {
    filters: f,
    filterOptions: {
      destinations: [...new Set(all.shipments.map((s) => s.destCountry).filter(Boolean))].sort(),
      partners: [...new Map(partnerAssignments(all).map((p) => [p.email, { email: p.email, name: p.name }])).values()].sort((a, b) => a.name.localeCompare(b.name)),
    },
    totals: {
      total: d.shipments.length,
      draft: d.shipments.filter((s) => s.status === 'draft').length,
      active: d.shipments.filter((s) => s.status === 'active').length,
      completed: d.shipments.filter((s) => s.status === 'completed').length,
      cancelled: d.shipments.filter((s) => s.status === 'cancelled').length,
      needingAttention: new Set(attention.map((a) => a.shipmentId)).size,
    },
    byMode: count(d.shipments.map((s) => s.mode ?? 'not set')),
    byDestination: count(d.shipments.map((s) => s.destCountry ?? 'not set')).slice(0, 10),
    stageDurationsDays: stageStats,
    longStages,
    partnerResponseHours: stat(responseHours),
    pendingPartnerResponses: pa.filter((p) => ['invited', 'awaiting_response'].includes(p.status)).length,
    openBrokerRequests: d.cr.filter((r) => r.status === 'open').length,
    unacknowledgedHandovers: d.ch.filter((h) => h.state === 'pending').length,
    disputes: d.ch.filter((h) => h.discrepancyStatus === 'open').length,
    openTransportIssues: d.ti.filter((i) => !['resolved', 'closed'].includes(i.status)).length,
    attention,
    recentActivity: events.map((ev) => ({ ...ev, ref: ref(ev.shipmentId) })),
    minSample: MIN_SAMPLE,
    definitions: {
      stageDurationsDays: 'Days between the first recorded milestone of each stage on the same shipment (exporter activation → cargo picked up → LEO reported issued → departure reported → arrival reported). Only shipments with both timestamps count.',
      partnerResponseHours: 'Hours from invitation to the partner accepting or rejecting (Customs Broker: to first accepting the link).',
      partner_unresponsive: `No response ${RESPONSE_SLA_HOURS} hours after the invitation.`,
      overdue: 'A recorded ETD/ETA or your target shipment date has passed without the matching milestone being reported.',
    },
  };
}

export async function partnerPerformance(e: Exporter, f: Pick<AnalyticsFilter, 'from' | 'to'>) {
  const d = applyFilter(await loadOrg(e.orgId), f);
  const groups = new Map<string, ReturnType<typeof partnerAssignments>>();
  for (const p of partnerAssignments(d)) {
    const k = `${p.kind}|${p.email}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const rows = [...groups.values()].map((list) => {
    const p0 = list[list.length - 1]!;
    const ids = new Set(list.map((p) => p.id));
    const response = list.filter((p) => p.respondedAt).map((p) => (+p.respondedAt! - +p.createdAt) / HOUR);
    const ms =
      p0.kind === 'transporter' ? d.tm.filter((m) => ids.has(m.assignmentId))
      : p0.kind === 'warehouse' ? d.wm.filter((m) => ids.has(m.assignmentId))
      : p0.kind === 'forwarder' ? d.fm.filter((m) => ids.has(m.assignmentId))
      : [];
    const entryLag = ms.map((m) => Math.max(0, (+m.recordedAt - +m.occurredAt) / HOUR));
    const handovers = d.ch.filter((h) => h.fromType === p0.kind && h.fromAssignmentId && ids.has(h.fromAssignmentId) && h.state !== 'cancelled');
    const ack = handovers.filter((h) => h.decidedAt).map((h) => (+h.decidedAt! - +h.createdAt) / HOUR);
    const docs = d.docs.filter((x) => ids.has(x.uploaderId)).length;
    const accepted = list.filter((p) => ['accepted', 'completed'].includes(p.status)).length;
    return {
      kind: p0.kind, name: p0.name, email: p0.email,
      assigned: list.length,
      accepted,
      rejected: list.filter((p) => p.status === 'rejected').length,
      completed: list.filter((p) => p.status === 'completed').length,
      withdrawn: list.filter((p) => ['withdrawn', 'cancelled'].includes(p.status)).length,
      pending: list.filter((p) => ['invited', 'awaiting_response'].includes(p.status)).length,
      responseHours: stat(response),
      updateEntryLagHours: stat(entryLag),
      milestonesReported: ms.length,
      milestonesWithEvidence: ms.filter((m) => m.documentId).length,
      handoversReported: handovers.length,
      handoverAckHours: stat(ack),
      disputes: handovers.filter((h) => h.state === 'disputed' || h.state === 'acknowledged_with_discrepancy').length,
      documentsUploaded: docs,
      enoughData: list.length >= MIN_SAMPLE,
    };
  });
  return {
    partners: rows.sort((a, b) => b.assigned - a.assigned || a.name.localeCompare(b.name)),
    minSample: MIN_SAMPLE,
    definitions: {
      responseHours: 'Hours from the invitation to the partner accepting or rejecting.',
      updateEntryLagHours: 'Hours between the time a partner says an event happened and when they recorded it. Lower means more timely updates. Partner-reported, not independently verified.',
      handoverAckHours: 'Hours from a reported handover to the receiving party\'s decision (accept, accept with discrepancy, or dispute) – this reflects the receiver as much as the partner.',
      disputes: 'Handovers sent by this partner that the receiver disputed or accepted with a discrepancy (including later resolved ones).',
      note: `Averages need at least ${MIN_SAMPLE} observations. Partners differ in responsibility and shipment complexity, so compare partners of the same type only.`,
    },
  };
}
