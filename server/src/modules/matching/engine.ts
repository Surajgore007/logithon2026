import { and, arrayContains, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  CITY_COORDS, INDIAN_PORTS, cargoLabel, laneForCountry, laneLabel, modeLabel, portName, type MatchCriteriaInput,
} from '@softlink/shared';
import { db } from '../../db/client';
import { organizations, quotes, serviceRequests, shipmentParties, shipments } from '../../db/schema';

/**
 * Smart Partner Matching – an explainable weighted model. Each factor scores 0..1 and carries
 * human-readable reasons, so exporters see *why* a provider is suggested.
 *
 *   service      offers the category and supports the transport mode
 *   location     distance to cargo origin (haversine), port and state coverage
 *   lane         experience on the destination trade lane (domestic services are lane-agnostic)
 *   cargo        handles the cargo type (DG, reefer, pharma …)
 *   performance  ratings from *completed* shipments, on-time rate, response time
 *   trust        KYC reviewed by Softlink admin, certifications, years in business
 *   affinity     collaborative signal: chosen by other exporters on this lane; past work with you
 * Availability ("full") is a multiplier, not a factor, so a great but fully booked provider drops.
 * Weights live in one table so they can be replaced by a learned model without changing callers.
 */
export const WEIGHTS = { service: 15, location: 20, lane: 15, cargo: 15, performance: 20, trust: 10, affinity: 5 } as const;
type Factor = keyof typeof WEIGHTS;
type OrgRow = typeof organizations.$inferSelect;

export interface MatchResult {
  provider: DirectoryEntry;
  score: number;
  breakdown: Record<Factor, number>;
  reasons: string[];
  warnings: string[];
  distanceKm: number | null;
  costRange: CostRange | null;
}
export interface CostRange {
  currency: string;
  lowMinor: number;
  highMinor: number;
  samples: number;
  basis: 'this_provider' | 'lane_average';
}

export type DirectoryEntry = ReturnType<typeof toDirectoryEntry>;
export function toDirectoryEntry(o: OrgRow) {
  return {
    id: o.id,
    name: o.name,
    description: o.description,
    city: o.city,
    state: o.state,
    categories: o.categories,
    modes: o.modes,
    ports: o.ports,
    statesCovered: o.statesCovered,
    tradeLanes: o.tradeLanes,
    cargoTypes: o.cargoTypes,
    certifications: o.certifications,
    yearsInBusiness: o.yearsInBusiness,
    fleetSize: o.fleetSize,
    warehouseSqft: o.warehouseSqft,
    capacityStatus: o.capacityStatus,
    kycStatus: o.kycStatus,
    ratingAvg: o.ratingAvg,
    ratingCount: o.ratingCount,
    onTimeRate: o.onTimeRate,
    completedJobs: o.completedJobs,
    responseHours: o.responseHours,
    website: o.website,
    isDemo: o.isDemo,
  };
}

const toRad = (d: number) => (d * Math.PI) / 180;
export function haversineKm(a: [number, number], b: [number, number]) {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export interface Signals {
  laneWins: Map<string, number>;
  exporterHistory: Map<string, number>;
  costs: Map<string, { currency: string; totals: number[] }>;
  laneCosts: { currency: string; totals: number[] } | null;
}

const DOMESTIC = new Set(['customs_broker', 'transporter', 'warehouse', 'packaging', 'inspection']);

export function scoreProvider(o: OrgRow, c: MatchCriteriaInput, lane: string | null, s: Signals, exporterOrgId?: string | null): MatchResult {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const b: Record<Factor, number> = { service: 0, location: 0, lane: 0, cargo: 0, performance: 0, trust: 0, affinity: 0 };

  // service
  if (c.mode) {
    if (o.modes.includes(c.mode)) {
      b.service = 1;
      reasons.push(`Handles ${modeLabel(c.mode).toLowerCase()}`);
    } else if (o.modes.length) {
      b.service = 0.3;
      warnings.push(`Does not list ${modeLabel(c.mode).toLowerCase()}`);
    } else b.service = 0.6;
  } else b.service = 1;

  // location
  let distanceKm: number | null = null;
  const origin = c.originCity ? CITY_COORDS[c.originCity] : undefined;
  const home = o.city ? CITY_COORDS[o.city] : undefined;
  if (origin && home) distanceKm = Math.round(haversineKm(origin, home));
  const servesPort = !!c.originPort && o.ports.includes(c.originPort);
  const portState = INDIAN_PORTS.find((p) => p.code === c.originPort)?.state;
  const originState = c.originState ?? null;
  const servesState = !!originState && (o.state === originState || o.statesCovered.includes(originState));
  let loc = 0.15;
  if (distanceKm !== null) {
    loc = distanceKm < 40 ? 1 : distanceKm < 150 ? 0.85 : distanceKm < 400 ? 0.6 : distanceKm < 900 ? 0.35 : 0.15;
    if (distanceKm < 150) reasons.push(distanceKm < 40 ? `Based in ${c.originCity}` : `${distanceKm} km from ${c.originCity}`);
  }
  if (servesState) loc = Math.max(loc, 0.75);
  if (servesPort) {
    loc = Math.max(loc, 0.9);
    reasons.push(`Works at ${portName(c.originPort)}`);
  } else if (c.originPort && (c.category === 'customs_broker' || c.category === 'freight_forwarder')) {
    loc = Math.min(loc, portState && o.state === portState ? 0.6 : 0.35);
    warnings.push(`Not listed at ${portName(c.originPort)}`);
  }
  if (servesState && (distanceKm === null || distanceKm >= 150)) reasons.push(`Covers ${originState}`);
  if (!c.originCity && !c.originPort && !originState) loc = 0.6;
  b.location = loc;

  // lane
  if (lane) {
    if (o.tradeLanes.includes(lane)) {
      b.lane = 1;
      reasons.push(`Experience on ${laneLabel(lane)} lane`);
    } else if (DOMESTIC.has(c.category)) b.lane = 0.7;
    else {
      b.lane = 0.15;
      warnings.push(`No listed experience to ${laneLabel(lane)}`);
    }
  } else b.lane = 0.6;

  // cargo
  const cargo = c.cargoType ?? 'general';
  if (o.cargoTypes.includes(cargo)) {
    b.cargo = 1;
    if (cargo !== 'general') reasons.push(`Handles ${cargoLabel(cargo).toLowerCase()}`);
  } else if (cargo === 'general') b.cargo = 0.8;
  else {
    b.cargo = 0;
    warnings.push(`Does not list ${cargoLabel(cargo).toLowerCase()}`);
  }

  // performance – ratings only exist from completed shipments
  const rating = o.ratingCount ? o.ratingAvg / 5 : 0.6;
  const onTime = o.onTimeRate ?? 0.8;
  const rh = o.responseHours ?? 12;
  const resp = rh <= 2 ? 1 : rh <= 6 ? 0.8 : rh <= 24 ? 0.55 : 0.25;
  b.performance = 0.45 * rating + 0.35 * onTime + 0.2 * resp;
  if (o.ratingCount >= 2 && o.ratingAvg >= 4.3) reasons.push(`Rated ${o.ratingAvg.toFixed(1)}★ on ${o.ratingCount} completed shipments`);
  else if (o.ratingCount && o.ratingAvg < 3.5) warnings.push(`Rated ${o.ratingAvg.toFixed(1)}★ on ${o.ratingCount} shipments`);
  if (o.onTimeRate != null && o.onTimeRate >= 0.92 && o.ratingCount >= 2) reasons.push(`${Math.round(o.onTimeRate * 100)}% on time`);
  if (rh <= 4) reasons.push(`Usually replies within ${Math.max(1, Math.round(rh))}h`);
  if (!o.ratingCount) warnings.push('No ratings yet');

  // trust
  const reviewed = o.kycStatus === 'approved';
  const certs = Math.min(o.certifications.length, 3) / 3;
  const tenure = Math.min(o.yearsInBusiness ?? 0, 15) / 15;
  b.trust = (reviewed ? 0.6 : 0) + 0.25 * certs + 0.15 * tenure;
  if (reviewed) reasons.push('Business details reviewed by Softlink');
  else warnings.push('Business details not yet reviewed');
  const aeo = o.certifications.find((x) => x.startsWith('AEO'));
  if (aeo) reasons.push(`${aeo} certified`);

  // affinity
  const wins = s.laneWins.get(o.id) ?? 0;
  const history = exporterOrgId ? s.exporterHistory.get(o.id) ?? 0 : 0;
  b.affinity = Math.min(1, wins * 0.25 + history * 0.4);
  if (history) reasons.push(`Completed ${history} shipment${history > 1 ? 's' : ''} with you`);
  else if (wins) reasons.push(`Chosen ${wins}× by exporters on this lane`);

  let score = 0;
  for (const k of Object.keys(WEIGHTS) as Factor[]) score += WEIGHTS[k] * b[k];
  if (o.capacityStatus === 'full') {
    score *= 0.7;
    warnings.push('Reports no capacity right now');
  } else if (o.capacityStatus === 'limited') {
    score *= 0.92;
    warnings.push('Limited capacity this week');
  } else reasons.push('Has capacity now');

  const breakdown = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v * WEIGHTS[k as Factor])])) as Record<Factor, number>;
  return { provider: toDirectoryEntry(o), score: Math.round(score), breakdown, reasons, warnings, distanceKm, costRange: costRangeFor(o.id, s) };
}

function quantile(sorted: number[], q: number) {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo));
}
function costRangeFor(orgId: string, s: Signals): CostRange | null {
  const own = s.costs.get(orgId);
  const src = own && own.totals.length >= 2 ? { ...own, basis: 'this_provider' as const } : s.laneCosts && s.laneCosts.totals.length >= 2 ? { ...s.laneCosts, basis: 'lane_average' as const } : null;
  if (!src) return null;
  const sorted = [...src.totals].sort((a, b) => a - b);
  return { currency: src.currency, lowMinor: quantile(sorted, 0.25), highMinor: quantile(sorted, 0.75), samples: sorted.length, basis: src.basis };
}

export async function loadSignals(category: string, lane: string | null, exporterOrgId?: string | null): Promise<Signals> {
  const laneWins = new Map<string, number>();
  const costs = new Map<string, { currency: string; totals: number[] }>();
  let laneCosts: Signals['laneCosts'] = null;
  if (lane) {
    const wins = await db()
      .select({ org: quotes.providerOrgId, n: sql<number>`count(*)::int` })
      .from(quotes)
      .innerJoin(serviceRequests, eq(serviceRequests.id, quotes.requestId))
      .where(and(eq(quotes.status, 'accepted'), eq(serviceRequests.tradeLane, lane), eq(serviceRequests.category, category)))
      .groupBy(quotes.providerOrgId);
    for (const w of wins) laneWins.set(w.org, w.n);
  }
  // indicative costs from quotes in this category (+lane), excluding withdrawn/superseded
  const qs = await db()
    .select({ org: quotes.providerOrgId, currency: quotes.currency, total: quotes.totalMinor, lane: serviceRequests.tradeLane })
    .from(quotes)
    .innerJoin(serviceRequests, eq(serviceRequests.id, quotes.requestId))
    .where(and(eq(serviceRequests.category, category), inArray(quotes.status, ['submitted', 'accepted', 'rejected', 'expired'])));
  const relevant = qs.filter((q) => !lane || DOMESTIC.has(category) || q.lane === lane);
  const currencyCount = new Map<string, number>();
  for (const q of relevant) currencyCount.set(q.currency, (currencyCount.get(q.currency) ?? 0) + 1);
  const main = [...currencyCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (main) {
    laneCosts = { currency: main, totals: relevant.filter((q) => q.currency === main).map((q) => q.total) };
    for (const q of relevant.filter((x) => x.currency === main)) {
      const e = costs.get(q.org) ?? { currency: main, totals: [] };
      e.totals.push(q.total);
      costs.set(q.org, e);
    }
  }
  const exporterHistory = new Map<string, number>();
  if (exporterOrgId) {
    const hist = await db()
      .select({ org: shipmentParties.orgId, n: sql<number>`count(distinct ${shipmentParties.shipmentId})::int` })
      .from(shipmentParties)
      .innerJoin(shipments, eq(shipments.id, shipmentParties.shipmentId))
      .where(and(eq(shipments.exporterOrgId, exporterOrgId), inArray(shipments.status, ['delivered', 'closed']), sql`${shipmentParties.role} <> 'exporter'`))
      .groupBy(shipmentParties.orgId);
    for (const h of hist) exporterHistory.set(h.org, h.n);
  }
  return { laneWins, exporterHistory, costs, laneCosts };
}

export async function matchProviders(c: MatchCriteriaInput & { excludeOrgIds?: string[] }, exporterOrgId?: string | null) {
  const lane = c.tradeLane ?? laneForCountry(c.destCountry) ?? null;
  const originState = c.originState ?? (c.originCity ? null : null);
  const rows = await db()
    .select()
    .from(organizations)
    .where(and(eq(organizations.kind, 'provider'), isNull(organizations.deletedAt), arrayContains(organizations.categories, [c.category]), c.verifiedOnly ? eq(organizations.kycStatus, 'approved') : undefined));
  const signals = await loadSignals(c.category, lane, exporterOrgId);
  const exclude = new Set(c.excludeOrgIds ?? []);
  const results = rows
    .filter((r) => !exclude.has(r.id))
    .map((r) => scoreProvider(r, { ...c, originState }, lane, signals, exporterOrgId))
    .sort((a, b) => b.score - a.score || b.provider.ratingAvg - a.provider.ratingAvg)
    .slice(0, c.limit ?? 10);
  return { criteria: { ...c, tradeLane: lane }, results };
}
