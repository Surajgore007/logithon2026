import { and, eq, inArray } from 'drizzle-orm';
import {
  buildPlan, DEFAULT_CUTOFFS, documentRequirements, estimateDates, ShipmentStatus, type Incoterm, type Mode,
  type ShipmentStatus as SStatus,
} from '@softlink/shared';
import { db } from '../../db/client';
import { cutoffs, documentRequirements as docReqTable, milestones, shipments } from '../../db/schema';
import { newId } from '../../lib/ids';
import type { ShipmentRow } from './repository';

const invoiceInrMinor = (s: ShipmentRow) => (s.invoiceCurrency === 'INR' ? s.invoiceValueMinor : null);

/** Creates milestones, cutoffs and the document checklist for a new shipment. */
export async function createPlan(s: ShipmentRow) {
  const plan = buildPlan(s.mode as Mode, s.incoterm as Incoterm, { cargoReadyDate: iso(s.cargoReadyDate), etd: iso(s.etd), eta: iso(s.eta) });
  await db().insert(milestones).values(
    plan.map((m) => ({
      id: newId('ms'),
      shipmentId: s.id,
      code: m.code,
      label: m.label,
      seq: m.seq,
      ownerRole: m.owner,
      responsibility: m.responsibility,
      after: m.after,
      plannedAt: m.plannedAt ? new Date(m.plannedAt) : null,
      isDeparture: !!m.departure,
      isArrival: !!m.arrival,
      isFinal: !!m.final,
      isBooking: !!m.booking,
      satisfiesCutoff: m.satisfiesCutoff ?? null,
    })),
  );
  await syncCutoffs(s);
  const reqs = documentRequirements({
    mode: s.mode as Mode,
    incoterm: s.incoterm as Incoterm,
    cargoType: s.cargoType,
    hazardous: s.hazardous,
    destCountry: s.destCountry,
    invoiceValueInrMinor: invoiceInrMinor(s),
    commodity: s.commodity,
  });
  if (reqs.length)
    await db()
      .insert(docReqTable)
      .values(reqs.map((r) => ({ id: newId('drq'), shipmentId: s.id, docType: r.type, ownerRole: r.owner, required: r.required, reason: r.reason, neededBefore: r.neededBefore ?? null })))
      .onConflictDoNothing();
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Default cutoffs follow ETD; cutoffs entered from the carrier booking (source != default) are never overwritten. */
export async function syncCutoffs(s: ShipmentRow) {
  const est = estimateDates(s.mode as Mode, { cargoReadyDate: iso(s.cargoReadyDate), etd: iso(s.etd), eta: iso(s.eta) });
  if (!est.etd) return;
  const etd = new Date(est.etd).getTime();
  const existing = await db().select().from(cutoffs).where(eq(cutoffs.shipmentId, s.id));
  for (const def of DEFAULT_CUTOFFS[s.mode as Mode]) {
    const dueAt = new Date(etd - def.hoursBeforeEtd * 3600_000);
    const cur = existing.find((c) => c.kind === def.kind);
    if (!cur) {
      await db().insert(cutoffs).values({ id: newId('cut'), shipmentId: s.id, kind: def.kind, dueAt, ownerRole: def.owner, source: 'default' });
    } else if (cur.source === 'default' && cur.status === 'open' && cur.dueAt.getTime() !== dueAt.getTime()) {
      await db().update(cutoffs).set({ dueAt, warnedHours: [] }).where(eq(cutoffs.id, cur.id));
    }
  }
}

/** When ETD/ETA/ready date change, move planned dates of milestones that have not happened yet. */
export async function replan(s: ShipmentRow) {
  const plan = buildPlan(s.mode as Mode, s.incoterm as Incoterm, { cargoReadyDate: iso(s.cargoReadyDate), etd: iso(s.etd), eta: iso(s.eta) });
  const rows = await db().select().from(milestones).where(and(eq(milestones.shipmentId, s.id), inArray(milestones.status, ['pending', 'in_progress', 'blocked'])));
  for (const r of rows) {
    const p = plan.find((x) => x.code === r.code);
    if (!p) continue;
    const plannedAt = p.plannedAt ? new Date(p.plannedAt) : null;
    await db().update(milestones).set({ plannedAt, responsibility: p.responsibility }).where(eq(milestones.id, r.id));
  }
  await syncCutoffs(s);
}

/**
 * Shipment status follows milestones: booking → booked, departure → in transit, arrival → arrived,
 * final → delivered. Moves along the state machine one valid step at a time; never moves backwards
 * past departure (a re-opened milestone after sailing does not "un-sail" the shipment).
 */
export async function deriveStatus(shipmentId: string): Promise<{ from: SStatus; to: SStatus } | null> {
  const [s] = await db().select().from(shipments).where(eq(shipments.id, shipmentId));
  if (!s || s.status === 'cancelled' || s.status === 'closed') return null;
  const ms = await db().select().from(milestones).where(eq(milestones.shipmentId, shipmentId));
  const done = (f: (m: (typeof ms)[number]) => boolean) => ms.some((m) => f(m) && m.status === 'done');
  const target: SStatus = done((m) => m.isFinal)
    ? 'delivered'
    : done((m) => m.isArrival)
      ? 'arrived'
      : done((m) => m.isDeparture)
        ? 'in_transit'
        : done((m) => m.isBooking)
          ? 'booked'
          : 'planning';
  const from = s.status as SStatus;
  if (from === target) return null;
  const path = findPath(from, target);
  if (!path) return null;
  await db()
    .update(shipments)
    .set({ status: target, updatedAt: new Date(), deliveredAt: target === 'delivered' ? new Date() : s.deliveredAt })
    .where(eq(shipments.id, shipmentId));
  return { from, to: target };
}

function findPath(from: SStatus, to: SStatus): SStatus[] | null {
  const queue: SStatus[][] = [[from]];
  const seen = new Set<SStatus>([from]);
  while (queue.length) {
    const path = queue.shift()!;
    const last = path[path.length - 1]!;
    if (last === to) return path;
    for (const n of ShipmentStatus.next(last)) {
      if (n === 'cancelled' || n === 'closed' || seen.has(n)) continue;
      seen.add(n);
      queue.push([...path, n]);
    }
  }
  return null;
}
