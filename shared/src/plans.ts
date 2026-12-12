import type { Incoterm, Mode, PartyRole, ServiceCategory } from './vocab';

/**
 * Shipment plan templates for Indian exports.
 *
 * Every milestone names its owner role and its prerequisites (`after`). The server refuses
 * to complete a milestone until its prerequisites are done or skipped, so export order is
 * enforced: shipping bill filed → goods at port → LEO → loaded → departed → arrived → delivered.
 *
 * The Incoterm decides whose responsibility a milestone is (`responsibility`). Milestones on
 * the buyer's side are kept for visibility ("tracking") but can be skipped by the exporter and
 * do not block completion of the seller's scope. See DECISIONS.md D-07..D-10.
 */

export type Anchor = 'ready' | 'etd' | 'eta';
export interface MilestoneDef {
  code: string;
  label: string;
  owner: PartyRole;
  after: string[];
  /** Planned date = anchor + offsetHours. */
  anchor: Anchor;
  offsetHours: number;
  /** Where risk/cost transfer is measured for Incoterms. */
  stage: 'origin_pre' | 'origin_handover' | 'export_clearance' | 'main_carriage' | 'destination';
  departure?: boolean;
  arrival?: boolean;
  final?: boolean;
  booking?: boolean;
  /** Completing this milestone satisfies a cutoff of this kind. */
  satisfiesCutoff?: CutoffKind;
}

export type CutoffKind = 'si' | 'vgm' | 'gate_in' | 'docs' | 'customs';
export const CUTOFF_LABELS: Record<CutoffKind, string> = {
  si: 'Shipping instructions cutoff',
  vgm: 'VGM cutoff',
  gate_in: 'Gate-in / cargo acceptance cutoff',
  docs: 'Documents cutoff',
  customs: 'Customs clearance (LEO) cutoff',
};

const d = (h: number) => h * 24;

export const PLAN_TEMPLATES: Record<Mode, MilestoneDef[]> = {
  sea_fcl: [
    { code: 'BOOKING_CONFIRMED', label: 'Booking confirmed with carrier', owner: 'freight_forwarder', after: [], anchor: 'ready', offsetHours: -d(5), stage: 'main_carriage', booking: true },
    { code: 'EMPTY_PICKED', label: 'Empty container collected from yard', owner: 'transporter', after: ['BOOKING_CONFIRMED'], anchor: 'ready', offsetHours: -d(1), stage: 'origin_pre' },
    { code: 'STUFFED', label: 'Cargo stuffed and container sealed at factory', owner: 'exporter', after: ['EMPTY_PICKED'], anchor: 'ready', offsetHours: 0, stage: 'origin_pre' },
    { code: 'SB_FILED', label: 'Shipping bill filed on ICEGATE', owner: 'customs_broker', after: [], anchor: 'ready', offsetHours: 0, stage: 'export_clearance', satisfiesCutoff: 'docs' },
    { code: 'SI_SUBMITTED', label: 'Shipping instructions sent to carrier', owner: 'freight_forwarder', after: ['BOOKING_CONFIRMED'], anchor: 'etd', offsetHours: -d(4), stage: 'main_carriage', satisfiesCutoff: 'si' },
    { code: 'VGM_SUBMITTED', label: 'VGM (verified gross mass) submitted', owner: 'exporter', after: ['STUFFED'], anchor: 'etd', offsetHours: -d(3), stage: 'origin_handover', satisfiesCutoff: 'vgm' },
    { code: 'GATE_IN', label: 'Container gated in at port', owner: 'transporter', after: ['STUFFED'], anchor: 'etd', offsetHours: -d(3), stage: 'origin_handover', satisfiesCutoff: 'gate_in' },
    { code: 'LEO_GRANTED', label: 'Let Export Order (LEO) granted', owner: 'customs_broker', after: ['SB_FILED', 'GATE_IN'], anchor: 'etd', offsetHours: -d(2), stage: 'export_clearance', satisfiesCutoff: 'customs' },
    { code: 'LOADED', label: 'Loaded on vessel', owner: 'shipping_line', after: ['LEO_GRANTED', 'VGM_SUBMITTED'], anchor: 'etd', offsetHours: -12, stage: 'main_carriage' },
    { code: 'DEPARTED', label: 'Vessel sailed', owner: 'shipping_line', after: ['LOADED'], anchor: 'etd', offsetHours: 0, stage: 'main_carriage', departure: true },
    { code: 'BL_ISSUED', label: 'Bill of lading issued', owner: 'shipping_line', after: ['LOADED'], anchor: 'etd', offsetHours: d(2), stage: 'main_carriage' },
    { code: 'ARRIVED', label: 'Arrived at destination port', owner: 'freight_forwarder', after: ['DEPARTED'], anchor: 'eta', offsetHours: 0, stage: 'destination', arrival: true },
    { code: 'DELIVERED', label: 'Delivered to consignee', owner: 'freight_forwarder', after: ['ARRIVED'], anchor: 'eta', offsetHours: d(3), stage: 'destination', final: true },
  ],
  sea_lcl: [
    { code: 'BOOKING_CONFIRMED', label: 'LCL booking confirmed with consolidator', owner: 'freight_forwarder', after: [], anchor: 'ready', offsetHours: -d(4), stage: 'main_carriage', booking: true },
    { code: 'CARGO_PICKED', label: 'Cargo picked up from factory', owner: 'transporter', after: ['BOOKING_CONFIRMED'], anchor: 'ready', offsetHours: 0, stage: 'origin_pre' },
    { code: 'CFS_RECEIVED', label: 'Cargo received at CFS', owner: 'warehouse', after: ['CARGO_PICKED'], anchor: 'etd', offsetHours: -d(5), stage: 'origin_handover', satisfiesCutoff: 'gate_in' },
    { code: 'SB_FILED', label: 'Shipping bill filed on ICEGATE', owner: 'customs_broker', after: [], anchor: 'etd', offsetHours: -d(5), stage: 'export_clearance', satisfiesCutoff: 'docs' },
    { code: 'SI_SUBMITTED', label: 'Shipping instructions sent to consolidator', owner: 'exporter', after: ['BOOKING_CONFIRMED'], anchor: 'etd', offsetHours: -d(5), stage: 'main_carriage', satisfiesCutoff: 'si' },
    { code: 'LEO_GRANTED', label: 'Let Export Order (LEO) granted', owner: 'customs_broker', after: ['SB_FILED', 'CFS_RECEIVED'], anchor: 'etd', offsetHours: -d(4), stage: 'export_clearance', satisfiesCutoff: 'customs' },
    { code: 'CONSOLIDATED', label: 'Consolidated and stuffed at CFS', owner: 'freight_forwarder', after: ['LEO_GRANTED'], anchor: 'etd', offsetHours: -d(3), stage: 'main_carriage' },
    { code: 'VGM_SUBMITTED', label: 'VGM of consolidated container submitted', owner: 'freight_forwarder', after: ['CONSOLIDATED'], anchor: 'etd', offsetHours: -d(2), stage: 'main_carriage', satisfiesCutoff: 'vgm' },
    { code: 'LOADED', label: 'Loaded on vessel', owner: 'shipping_line', after: ['CONSOLIDATED', 'VGM_SUBMITTED'], anchor: 'etd', offsetHours: -12, stage: 'main_carriage' },
    { code: 'DEPARTED', label: 'Vessel sailed', owner: 'shipping_line', after: ['LOADED'], anchor: 'etd', offsetHours: 0, stage: 'main_carriage', departure: true },
    { code: 'BL_ISSUED', label: 'House bill of lading issued', owner: 'freight_forwarder', after: ['LOADED'], anchor: 'etd', offsetHours: d(2), stage: 'main_carriage' },
    { code: 'ARRIVED', label: 'Arrived at destination port', owner: 'freight_forwarder', after: ['DEPARTED'], anchor: 'eta', offsetHours: 0, stage: 'destination', arrival: true },
    { code: 'DELIVERED', label: 'Delivered to consignee', owner: 'freight_forwarder', after: ['ARRIVED'], anchor: 'eta', offsetHours: d(4), stage: 'destination', final: true },
  ],
  air: [
    { code: 'BOOKING_CONFIRMED', label: 'Air booking confirmed', owner: 'freight_forwarder', after: [], anchor: 'ready', offsetHours: -d(2), stage: 'main_carriage', booking: true },
    { code: 'CARGO_PICKED', label: 'Cargo picked up from factory', owner: 'transporter', after: ['BOOKING_CONFIRMED'], anchor: 'ready', offsetHours: 0, stage: 'origin_pre' },
    { code: 'TERMINAL_RECEIVED', label: 'Received at air cargo terminal', owner: 'transporter', after: ['CARGO_PICKED'], anchor: 'etd', offsetHours: -24, stage: 'origin_handover', satisfiesCutoff: 'gate_in' },
    { code: 'SB_FILED', label: 'Shipping bill filed on ICEGATE', owner: 'customs_broker', after: [], anchor: 'etd', offsetHours: -24, stage: 'export_clearance', satisfiesCutoff: 'docs' },
    { code: 'LEO_GRANTED', label: 'Let Export Order (LEO) granted', owner: 'customs_broker', after: ['SB_FILED', 'TERMINAL_RECEIVED'], anchor: 'etd', offsetHours: -12, stage: 'export_clearance', satisfiesCutoff: 'customs' },
    { code: 'AWB_ISSUED', label: 'Air waybill issued', owner: 'freight_forwarder', after: ['TERMINAL_RECEIVED'], anchor: 'etd', offsetHours: -8, stage: 'main_carriage' },
    { code: 'DEPARTED', label: 'Flight departed', owner: 'freight_forwarder', after: ['LEO_GRANTED', 'AWB_ISSUED'], anchor: 'etd', offsetHours: 0, stage: 'main_carriage', departure: true },
    { code: 'ARRIVED', label: 'Arrived at destination airport', owner: 'freight_forwarder', after: ['DEPARTED'], anchor: 'eta', offsetHours: 0, stage: 'destination', arrival: true },
    { code: 'DELIVERED', label: 'Delivered to consignee', owner: 'freight_forwarder', after: ['ARRIVED'], anchor: 'eta', offsetHours: d(2), stage: 'destination', final: true },
  ],
  road: [
    { code: 'BOOKING_CONFIRMED', label: 'Truck booked', owner: 'transporter', after: [], anchor: 'ready', offsetHours: -d(2), stage: 'main_carriage', booking: true },
    { code: 'TRUCK_LOADED', label: 'Cargo loaded on truck', owner: 'transporter', after: ['BOOKING_CONFIRMED'], anchor: 'ready', offsetHours: 0, stage: 'origin_pre' },
    { code: 'EWAY_GENERATED', label: 'E-way bill generated', owner: 'exporter', after: [], anchor: 'ready', offsetHours: 0, stage: 'origin_pre' },
    { code: 'DISPATCHED', label: 'Truck dispatched to border', owner: 'transporter', after: ['TRUCK_LOADED', 'EWAY_GENERATED'], anchor: 'ready', offsetHours: 6, stage: 'origin_pre' },
    { code: 'SB_FILED', label: 'Shipping bill filed at land customs station', owner: 'customs_broker', after: [], anchor: 'etd', offsetHours: -24, stage: 'export_clearance', satisfiesCutoff: 'docs' },
    { code: 'BORDER_ARRIVED', label: 'Reached border LCS / ICP', owner: 'transporter', after: ['DISPATCHED'], anchor: 'etd', offsetHours: -12, stage: 'origin_handover' },
    { code: 'LEO_GRANTED', label: 'Let Export Order (LEO) granted', owner: 'customs_broker', after: ['SB_FILED', 'BORDER_ARRIVED'], anchor: 'etd', offsetHours: -4, stage: 'export_clearance', satisfiesCutoff: 'customs' },
    { code: 'BORDER_CROSSED', label: 'Crossed the border', owner: 'transporter', after: ['LEO_GRANTED'], anchor: 'etd', offsetHours: 0, stage: 'main_carriage', departure: true },
    { code: 'DELIVERED', label: 'Delivered to consignee', owner: 'transporter', after: ['BORDER_CROSSED'], anchor: 'eta', offsetHours: 0, stage: 'destination', final: true, arrival: true },
  ],
};

/**
 * Where the seller's (exporter's) obligation ends under each Incoterm, expressed as the last
 * stage the seller is responsible for. Stages after it are the buyer's and become "tracking".
 */
const STAGE_ORDER = ['origin_pre', 'origin_handover', 'export_clearance', 'main_carriage', 'destination'] as const;
const SELLER_LAST_STAGE: Record<Incoterm, (typeof STAGE_ORDER)[number]> = {
  EXW: 'origin_pre',
  FCA: 'export_clearance',
  FOB: 'export_clearance',
  CFR: 'main_carriage',
  CIF: 'main_carriage',
  CPT: 'main_carriage',
  CIP: 'main_carriage',
  DAP: 'destination',
  DPU: 'destination',
  DDP: 'destination',
};

export type Responsibility = 'seller' | 'buyer';
export function milestoneResponsibility(def: MilestoneDef, incoterm: Incoterm): Responsibility {
  // Export clearance in India is filed under the exporter's IEC even under EXW (see D-08).
  if (def.stage === 'export_clearance') return 'seller';
  // Under FOB/FCA the buyer nominates the carrier, but loading at origin (FOB) is the seller's.
  if (def.code === 'LOADED' && incoterm === 'FOB') return 'seller';
  // The shipper named on the B/L (the Indian exporter, even under FOB) gives the SI and declares
  // the VGM (SOLAS VI/2) – these stay on the seller's side whoever pays for the freight (D-19).
  // Under EXW the buyer arranges carriage from the seller's premises and is usually the shipper, so the rule does not apply.
  if ((def.code === 'SI_SUBMITTED' || def.code === 'VGM_SUBMITTED') && incoterm !== 'EXW') return 'seller';
  if (def.booking && (incoterm === 'FOB' || incoterm === 'FCA' || incoterm === 'EXW')) return 'buyer';
  return STAGE_ORDER.indexOf(def.stage) <= STAGE_ORDER.indexOf(SELLER_LAST_STAGE[incoterm]) ? 'seller' : 'buyer';
}

/** Milestones that drive the shipment status: they can be completed by anyone allowed, never skipped (D-20). */
export const isStatusMilestone = (m: { booking?: boolean; departure?: boolean; arrival?: boolean; final?: boolean; isBooking?: boolean; isDeparture?: boolean; isArrival?: boolean; isFinal?: boolean }) =>
  !!(m.booking || m.departure || m.arrival || m.final || m.isBooking || m.isDeparture || m.isArrival || m.isFinal);

export interface PlannedMilestone extends MilestoneDef {
  seq: number;
  responsibility: Responsibility;
  plannedAt: string | null;
}

export interface PlanDates {
  cargoReadyDate?: string | null;
  etd?: string | null;
  eta?: string | null;
}

const addHours = (iso: string, h: number) => new Date(new Date(iso).getTime() + h * 3600_000).toISOString();

/** Typical door-to-door transit in days, used to estimate ETD/ETA when not yet known. */
export const DEFAULT_TRANSIT_DAYS: Record<Mode, { readyToEtd: number; etdToEta: number }> = {
  sea_fcl: { readyToEtd: 6, etdToEta: 24 },
  sea_lcl: { readyToEtd: 9, etdToEta: 28 },
  air: { readyToEtd: 2, etdToEta: 2 },
  road: { readyToEtd: 2, etdToEta: 2 },
};

export function estimateDates(mode: Mode, dates: PlanDates): Required<{ [K in keyof PlanDates]: string | null }> {
  const t = DEFAULT_TRANSIT_DAYS[mode];
  const ready = dates.cargoReadyDate ?? null;
  const etd = dates.etd ?? (ready ? addHours(ready, t.readyToEtd * 24) : null);
  const eta = dates.eta ?? (etd ? addHours(etd, t.etdToEta * 24) : null);
  return { cargoReadyDate: ready, etd, eta };
}

export function buildPlan(mode: Mode, incoterm: Incoterm, dates: PlanDates): PlannedMilestone[] {
  const est = estimateDates(mode, dates);
  return PLAN_TEMPLATES[mode].map((def, i) => {
    const base = def.anchor === 'ready' ? est.cargoReadyDate : def.anchor === 'etd' ? est.etd : est.eta;
    return {
      ...def,
      seq: i + 1,
      responsibility: milestoneResponsibility(def, incoterm),
      plannedAt: base ? addHours(base, def.offsetHours) : null,
    };
  });
}

/** Default cutoffs relative to ETD (hours before). Carrier/terminal specific – always editable (D-11). */
export const DEFAULT_CUTOFFS: Record<Mode, { kind: CutoffKind; hoursBeforeEtd: number; owner: PartyRole }[]> = {
  sea_fcl: [
    { kind: 'si', hoursBeforeEtd: 72, owner: 'freight_forwarder' },
    { kind: 'vgm', hoursBeforeEtd: 48, owner: 'exporter' },
    { kind: 'gate_in', hoursBeforeEtd: 36, owner: 'transporter' },
    { kind: 'customs', hoursBeforeEtd: 24, owner: 'customs_broker' },
  ],
  sea_lcl: [
    { kind: 'gate_in', hoursBeforeEtd: 120, owner: 'transporter' },
    { kind: 'si', hoursBeforeEtd: 120, owner: 'exporter' },
    { kind: 'customs', hoursBeforeEtd: 96, owner: 'customs_broker' },
  ],
  air: [
    { kind: 'gate_in', hoursBeforeEtd: 12, owner: 'transporter' },
    { kind: 'customs', hoursBeforeEtd: 8, owner: 'customs_broker' },
  ],
  road: [],
};
/** Hours before a cutoff at which an early warning is raised. */
export const CUTOFF_WARNING_HOURS = [48, 24, 6] as const;

/** Service roles a shipment needs, by mode and Incoterm; used by Team Builder and Gap Radar. */
export interface RoleNeed {
  role: ServiceCategory;
  why: string;
  /** buyer-arranged under this Incoterm: exporter may still invite the buyer's nominee. */
  buyerNominated?: boolean;
  optional?: boolean;
}

export function requiredRoles(input: { mode: Mode; incoterm: Incoterm; cargoType?: string | null; hazardous?: boolean; needsWarehouse?: boolean }): RoleNeed[] {
  const { mode, incoterm } = input;
  const plan = buildPlan(mode, incoterm, {});
  const out = new Map<ServiceCategory, RoleNeed>();
  for (const m of plan) {
    if (m.owner === 'exporter') continue;
    const role = m.owner as ServiceCategory;
    const sellerSide = m.responsibility === 'seller';
    const existing = out.get(role);
    if (existing) {
      if (sellerSide) existing.buyerNominated = false;
      continue;
    }
    out.set(role, { role, why: m.label, buyerNominated: !sellerSide });
  }
  // The shipping line is usually reached through the forwarder for MSME volumes (D-09).
  const carrier = out.get('shipping_line');
  if (carrier) {
    carrier.optional = true;
    carrier.why = 'Carrier – usually booked through your forwarder; add directly for your own contract rates';
  }
  if (incoterm === 'CIF' || incoterm === 'CIP') out.set('insurance', { role: 'insurance', why: `Seller must insure the cargo under ${incoterm}` });
  if (input.cargoType === 'agri' || input.cargoType === 'perishable')
    out.set('inspection', { role: 'inspection', why: 'Phytosanitary / quality certificate for plant and food products' });
  if (input.needsWarehouse && !out.has('warehouse'))
    out.set('warehouse', { role: 'warehouse', why: 'Storage before dispatch', optional: true });
  const whyFor: Partial<Record<ServiceCategory, string>> = {
    customs_broker: 'Files the shipping bill and gets the Let Export Order',
    transporter: 'Moves cargo from your factory to the port, CFS or border',
    freight_forwarder: 'Books space with the carrier and manages the main leg',
  };
  for (const n of out.values()) if (whyFor[n.role] && !n.optional) n.why = whyFor[n.role]!;
  return [...out.values()];
}
