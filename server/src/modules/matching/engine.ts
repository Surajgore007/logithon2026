import { all, type Row } from '../../db';
import { parseProfile, toDirectoryEntry, type ProviderProfile } from '../orgs/service';
import {
  CITY_COORDS,
  INDIAN_PORTS,
  categoryLabel,
  cargoLabel,
  laneForCountry,
  laneLabel,
} from '../../../../shared/constants';

/**
 * Smart Partner Matching
 * ----------------------
 * An explainable multi-factor ranking model. Each provider gets a 0-100 score built from
 * weighted feature scores, and every feature contributes a human-readable reason so exporters
 * can see *why* a partner is recommended.
 *
 * Features (weights in WEIGHTS):
 *   service   - offers the requested category and supports the transport mode
 *   location  - proximity to cargo origin (haversine), coverage of origin state / port
 *   lane      - experience on the destination trade lane
 *   cargo     - handles the cargo type (DG, reefer, pharma, ...)
 *   performance - rating, on-time %, response time (learned from reviews & activity)
 *   trust     - verification, certifications, track record
 *   affinity  - collaborative signal: wins on this lane across all exporters, plus
 *               previous successful work with *this* exporter
 *
 * The weights are deliberately in one table so they can be tuned or replaced by a trained
 * model (e.g. gradient boosting on quote acceptance) without changing callers.
 */
export const WEIGHTS = {
  service: 15,
  location: 20,
  lane: 15,
  cargo: 15,
  performance: 20,
  trust: 10,
  affinity: 5,
} as const;

export interface MatchCriteria {
  category: string;
  mode?: string | null;
  originCity?: string | null;
  originState?: string | null;
  originPort?: string | null;
  destinationCountry?: string | null;
  tradeLane?: string | null;
  cargoType?: string | null;
  exporterOrgId?: string | null;
  verifiedOnly?: boolean;
  limit?: number;
  excludeOrgIds?: string[];
}

export interface MatchResult {
  provider: ReturnType<typeof toDirectoryEntry>;
  score: number;
  breakdown: Record<keyof typeof WEIGHTS, number>;
  reasons: string[];
  warnings: string[];
  distanceKm: number | null;
}

const toRad = (d: number) => (d * Math.PI) / 180;
export function haversineKm(a: [number, number], b: [number, number]) {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const portName = (code: string) => INDIAN_PORTS.find((p) => p.code === code)?.name ?? code;

interface Signals {
  laneWins: Map<string, number>;
  exporterHistory: Map<string, number>;
}

function loadSignals(c: MatchCriteria, lane: string | null): Signals {
  const laneWins = new Map<string, number>();
  if (lane) {
    for (const r of all<{ provider_org_id: string; n: number }>(
      `SELECT q.provider_org_id, COUNT(*) AS n FROM quotes q JOIN service_requests r ON r.id = q.request_id
        WHERE q.status = 'accepted' AND r.trade_lane = ? AND r.category = ? GROUP BY q.provider_org_id`,
      lane,
      c.category,
    ))
      laneWins.set(r.provider_org_id, r.n);
  }
  const exporterHistory = new Map<string, number>();
  if (c.exporterOrgId) {
    for (const r of all<{ org_id: string; n: number }>(
      `SELECT sp.org_id, COUNT(DISTINCT sp.shipment_id) AS n FROM shipment_parties sp
         JOIN shipments s ON s.id = sp.shipment_id
        WHERE s.exporter_org_id = ? AND s.status = 'delivered' AND sp.role != 'exporter' GROUP BY sp.org_id`,
      c.exporterOrgId,
    ))
      exporterHistory.set(r.org_id, r.n);
  }
  return { laneWins, exporterHistory };
}

function scoreProvider(row: Row, p: ProviderProfile, c: MatchCriteria, lane: string | null, s: Signals): MatchResult {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const b = { service: 0, location: 0, lane: 0, cargo: 0, performance: 0, trust: 0, affinity: 0 };

  // --- service fit
  b.service = 0.6;
  if (c.mode) {
    if (p.modes.includes(c.mode)) {
      b.service = 1;
      reasons.push(`Handles ${c.mode} shipments`);
    } else if (p.modes.length) {
      b.service = 0.3;
      warnings.push(`Does not list ${c.mode} as a supported mode`);
    }
  } else b.service = 1;

  // --- location
  let distanceKm: number | null = null;
  const origin = c.originCity ? CITY_COORDS[c.originCity] : undefined;
  const home = row.city ? CITY_COORDS[row.city] : undefined;
  if (origin && home) distanceKm = Math.round(haversineKm(origin, home));
  const servesPort = !!c.originPort && p.ports.includes(c.originPort);
  const servesState = !!c.originState && (row.state === c.originState || p.service_states.includes(c.originState));
  let loc = 0.15;
  if (distanceKm !== null) {
    loc = distanceKm < 40 ? 1 : distanceKm < 150 ? 0.85 : distanceKm < 400 ? 0.6 : distanceKm < 900 ? 0.35 : 0.15;
    if (distanceKm < 150) reasons.push(`Based ${distanceKm < 40 ? 'in' : `${distanceKm} km from`} ${c.originCity}`);
  }
  if (servesState) loc = Math.max(loc, 0.75);
  if (servesPort) {
    loc = Math.max(loc, 0.9);
    reasons.push(`Operates at ${portName(c.originPort!)}`);
  }
  if (servesState && (distanceKm === null || distanceKm >= 150)) reasons.push(`Covers ${c.originState}`);
  if (!c.originCity && !c.originPort && !c.originState) loc = 0.6;
  b.location = loc;

  // --- trade lane
  if (lane) {
    if (p.trade_lanes.includes(lane)) {
      b.lane = 1;
      reasons.push(`Experienced on ${laneLabel(lane)} lane`);
    } else if (['customs_broker', 'transporter', 'warehouse', 'packaging', 'inspection'].includes(c.category)) {
      b.lane = 0.7; // domestic services are largely lane-agnostic
    } else {
      b.lane = 0.15;
      warnings.push(`No listed experience on ${laneLabel(lane)}`);
    }
  } else b.lane = 0.6;

  // --- cargo
  const cargo = c.cargoType ?? 'general';
  if (p.cargo_types.includes(cargo)) {
    b.cargo = 1;
    if (cargo !== 'general') reasons.push(`Handles ${cargoLabel(cargo)}`);
  } else if (cargo === 'general') {
    b.cargo = 0.8;
  } else {
    b.cargo = 0;
    warnings.push(`Does not list ${cargoLabel(cargo)} capability`);
  }

  // --- performance (rating, on-time, responsiveness)
  const ratingScore = p.rating_count ? p.rating / 5 : 0.6;
  const responsiveness = p.avg_response_hours <= 2 ? 1 : p.avg_response_hours <= 6 ? 0.8 : p.avg_response_hours <= 24 ? 0.55 : 0.25;
  b.performance = 0.45 * ratingScore + 0.35 * p.on_time_rate + 0.2 * responsiveness;
  if (p.rating >= 4.5 && p.rating_count >= 3) reasons.push(`Rated ${p.rating.toFixed(1)}★ by ${p.rating_count} exporters`);
  if (p.on_time_rate >= 0.93) reasons.push(`${Math.round(p.on_time_rate * 100)}% on-time`);
  if (p.avg_response_hours <= 4) reasons.push(`Responds in ~${p.avg_response_hours}h`);

  // --- trust
  const verified = row.verification_status === 'verified';
  const certScore = Math.min(p.certifications.length, 3) / 3;
  const tenure = Math.min(p.years_in_business ?? 0, 15) / 15;
  b.trust = (verified ? 0.6 : 0) + 0.25 * certScore + 0.15 * tenure;
  if (verified) reasons.push('Verified provider');
  else warnings.push('Not yet verified');
  const aeo = p.certifications.find((x) => x.startsWith('AEO'));
  if (aeo) reasons.push(`${aeo} certified`);

  // --- affinity (collaborative filtering signals)
  const id = row.id ?? row.org_id;
  const laneWins = s.laneWins.get(id) ?? 0;
  const history = s.exporterHistory.get(id) ?? 0;
  b.affinity = Math.min(1, laneWins * 0.25 + history * 0.4);
  if (history) reasons.push(`Completed ${history} shipment${history > 1 ? 's' : ''} with you`);
  else if (laneWins) reasons.push(`Chosen ${laneWins}× by exporters on this lane`);

  let score = 0;
  for (const k of Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]) score += WEIGHTS[k] * b[k];
  const breakdown = Object.fromEntries(
    Object.entries(b).map(([k, v]) => [k, Math.round(v * WEIGHTS[k as keyof typeof WEIGHTS])]),
  ) as MatchResult['breakdown'];

  return { provider: toDirectoryEntry(row), score: Math.round(score), breakdown, reasons, warnings, distanceKm };
}

export function matchProviders(c: MatchCriteria): { criteria: MatchCriteria & { tradeLane: string | null }; results: MatchResult[] } {
  const lane = c.tradeLane ?? laneForCountry(c.destinationCountry) ?? null;
  const rows = all(
    `SELECT o.*, p.* FROM organizations o JOIN provider_profiles p ON p.org_id = o.id
      WHERE o.type = 'provider' AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = ?)
      ${c.verifiedOnly ? `AND o.verification_status = 'verified'` : ''}`,
    c.category,
  );
  const signals = loadSignals(c, lane);
  const exclude = new Set(c.excludeOrgIds ?? []);
  const results = rows
    .filter((r) => !exclude.has(r.id))
    .map((r) => scoreProvider(r, parseProfile(r)!, c, lane, signals))
    .sort((a, b) => b.score - a.score || (b.provider.profile.rating ?? 0) - (a.provider.profile.rating ?? 0))
    .slice(0, c.limit ?? 10);
  return { criteria: { ...c, tradeLane: lane }, results };
}

/** Short explanation used in notifications, e.g. "Freight Forwarder · 92% match: Operates at Nhava Sheva, ...". */
export const explain = (r: MatchResult, category: string) =>
  `${categoryLabel(category)} · ${r.score}% match${r.reasons.length ? `: ${r.reasons.slice(0, 3).join(', ')}` : ''}`;
