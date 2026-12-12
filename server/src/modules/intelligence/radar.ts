import { and, eq, inArray } from 'drizzle-orm';
import { categoryLabel, requiredRoles, type CargoType, type Incoterm, type Mode } from '@softlink/shared';
import { db } from '../../db/client';
import { serviceRequests, shipmentParties, shipments } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { matchProviders } from '../matching/engine';

/**
 * Service Gap Radar. For a route (or every live shipment of the exporter) it shows, per needed
 * service, how deep the provider pool is: covered (2+ good available matches), thin (some, but
 * weak, unverified or full) or a gap (none). Gaps tell exporters whom to bring onto the platform.
 */
export interface RadarInput {
  mode: Mode;
  incoterm: Incoterm;
  cargoType: CargoType;
  originCity?: string | null;
  originState?: string | null;
  originPort?: string | null;
  destCountry?: string | null;
}

export async function radarForRoute(c: RadarInput, exporterOrgId: string | null) {
  const needs = requiredRoles({ mode: c.mode, incoterm: c.incoterm, cargoType: c.cargoType, hazardous: c.cargoType === 'hazardous' });
  const rows = [];
  for (const n of needs) {
    const { results } = await matchProviders(
      { category: n.role, mode: c.mode, originCity: c.originCity ?? null, originState: c.originState ?? null, originPort: c.originPort ?? null, destCountry: c.destCountry ?? null, cargoType: c.cargoType, limit: 50 },
      exporterOrgId,
    );
    const good = results.filter((r) => r.score >= 50);
    const available = good.filter((r) => r.provider.capacityStatus !== 'full');
    const verified = available.filter((r) => r.provider.kycStatus === 'approved');
    const status = available.length >= 2 ? 'covered' : available.length === 1 || results.length ? 'thin' : 'gap';
    rows.push({
      role: n.role,
      label: categoryLabel(n.role),
      why: n.why,
      optional: !!n.optional,
      buyerNominated: !!n.buyerNominated,
      status,
      matching: good.length,
      available: available.length,
      verified: verified.length,
      best: results[0] ? { orgId: results[0].provider.id, name: results[0].provider.name, score: results[0].score } : null,
      advice:
        status === 'covered'
          ? null
          : status === 'thin'
            ? available.length === 0
              ? 'Matching providers exist but are fully booked or weak matches – plan early'
              : 'Only one strong option – line up a backup'
            : 'Nobody on Softlink covers this yet – invite a provider you already work with',
    });
  }
  return { criteria: c, services: rows, gaps: rows.filter((r) => r.status !== 'covered' && !r.optional).length };
}

/** Radar across the exporter's live shipments: needed roles without an active partner or open request. */
export async function radarForMyShipments(actor: Actor) {
  if (!actor.orgId) return [];
  const live = await db()
    .select()
    .from(shipments)
    .where(and(eq(shipments.exporterOrgId, actor.orgId), inArray(shipments.status, ['planning', 'booked', 'in_transit'])));
  if (!live.length) return [];
  const ids = live.map((s) => s.id);
  const parties = await db().select().from(shipmentParties).where(and(inArray(shipmentParties.shipmentId, ids), inArray(shipmentParties.status, ['active', 'invited'])));
  const reqs = await db().select().from(serviceRequests).where(and(inArray(serviceRequests.shipmentId, ids), eq(serviceRequests.status, 'open')));
  return live
    .map((s) => {
      const needs = requiredRoles({ mode: s.mode as Mode, incoterm: s.incoterm as Incoterm, cargoType: s.cargoType, hazardous: s.hazardous });
      const missing = needs
        .filter((n) => !n.optional && !n.buyerNominated)
        .filter((n) => !parties.some((p) => p.shipmentId === s.id && p.role === n.role && p.status === 'active'))
        .map((n) => ({
          role: n.role,
          label: categoryLabel(n.role),
          state: parties.some((p) => p.shipmentId === s.id && p.role === n.role) ? 'invited' : reqs.some((r) => r.shipmentId === s.id && r.category === n.role) ? 'requested' : 'missing',
        }));
      return { shipmentId: s.id, ref: s.ref, title: s.title, etd: s.etd, missing };
    })
    .filter((x) => x.missing.length);
}
