import { FTA_COUNTRIES, modeFamily, type DocumentType, type Incoterm, type Mode, type PartyRole } from './vocab';

/**
 * Which documents a shipment needs, who produces them, and *why*. The result seeds an
 * editable per-shipment checklist: users can add documents or waive one with a reason.
 * Sources and confidence are recorded in DECISIONS.md (D-12..D-15).
 */
export interface DocRequirement {
  type: DocumentType;
  owner: PartyRole;
  required: boolean;
  reason: string;
  /** Milestone that should not be completed before this document exists (soft check). */
  neededBefore?: string;
}

export interface DocRuleInput {
  mode: Mode;
  incoterm: Incoterm;
  cargoType?: string | null;
  hazardous?: boolean;
  destCountry?: string | null;
  /** Invoice value in INR paise, if known (for the e-way bill threshold). */
  invoiceValueInrMinor?: number | null;
  commodity?: string | null;
}

/** E-way bill threshold: consignment value above ₹50,000 (CGST Rule 138). */
export const EWAY_THRESHOLD_INR_MINOR = 50_000 * 100;

const PLANT_WORDS = /spice|chilli|chili|turmeric|cumin|pepper|cardamom|rice|wheat|grain|pulse|seed|tea|coffee|fruit|vegetable|onion|grape|mango|cotton|jute|plant|flower|nut|sesame/i;

export function documentRequirements(input: DocRuleInput): DocRequirement[] {
  const family = modeFamily(input.mode);
  const reqs: DocRequirement[] = [
    { type: 'commercial_invoice', owner: 'exporter', required: true, reason: 'Needed to file the shipping bill and by the buyer to clear imports', neededBefore: 'SB_FILED' },
    { type: 'packing_list', owner: 'exporter', required: true, reason: 'Needed for customs examination and by the carrier', neededBefore: 'SB_FILED' },
    { type: 'shipping_bill', owner: 'customs_broker', required: true, reason: 'Export declaration filed with Indian Customs; LEO is granted against it', neededBefore: 'LEO_GRANTED' },
  ];

  if (family === 'sea' || family === 'air') {
    reqs.push(
      { type: 'shipping_instructions', owner: 'exporter', required: true, reason: family === 'sea' ? 'Carrier drafts the bill of lading from it' : "Shipper's letter of instruction for the air waybill", neededBefore: family === 'sea' ? 'SI_SUBMITTED' : 'AWB_ISSUED' },
      { type: 'booking_confirmation', owner: 'freight_forwarder', required: true, reason: 'Confirms space, vessel/flight and cutoffs', neededBefore: input.mode === 'sea_fcl' ? 'EMPTY_PICKED' : 'CARGO_PICKED' },
    );
  }
  if (family === 'sea') {
    reqs.push({
      type: 'vgm_declaration',
      owner: input.mode === 'sea_fcl' ? 'exporter' : 'freight_forwarder',
      required: true,
      reason: 'SOLAS: a container cannot be loaded without a verified gross mass',
      neededBefore: 'LOADED',
    });
    reqs.push({
      type: 'bill_of_lading',
      owner: input.mode === 'sea_fcl' ? 'shipping_line' : 'freight_forwarder',
      required: true,
      reason: 'Title document the buyer needs to take delivery',
    });
  }
  if (family === 'air') reqs.push({ type: 'airway_bill', owner: 'freight_forwarder', required: true, reason: 'Air transport contract and cargo receipt' });
  if (family === 'road') reqs.push({ type: 'lorry_receipt', owner: 'transporter', required: true, reason: 'Road consignment note for the cross-border leg' });

  // E-way bill: inland movement from factory to port/ICD/border, all modes.
  const value = input.invoiceValueInrMinor;
  const ewayRequired = value == null || value > EWAY_THRESHOLD_INR_MINOR;
  reqs.push({
    type: 'eway_bill',
    owner: 'exporter',
    required: ewayRequired,
    reason: ewayRequired
      ? 'Needed to move goods worth over ₹50,000 by road from your premises to the port, ICD or border'
      : 'Consignment value is under ₹50,000 – usually not needed (check state rules)',
    neededBefore: family === 'road' ? 'DISPATCHED' : input.mode === 'sea_fcl' ? 'GATE_IN' : input.mode === 'sea_lcl' ? 'CFS_RECEIVED' : 'TERMINAL_RECEIVED',
  });

  const dest = input.destCountry ?? '';
  const fta = FTA_COUNTRIES.includes(dest);
  reqs.push({
    type: 'certificate_of_origin',
    owner: 'exporter',
    required: fta,
    reason: fta
      ? `India has a trade agreement with ${dest}; a preferential certificate of origin lets your buyer claim lower duty`
      : 'Optional – add it if your buyer or letter of credit asks for one',
  });

  if (input.incoterm === 'CIF' || input.incoterm === 'CIP')
    reqs.push({ type: 'insurance_certificate', owner: 'insurance', required: true, reason: `Under ${input.incoterm} the seller must insure the cargo` });

  const plant = input.cargoType === 'agri' || input.cargoType === 'perishable' || PLANT_WORDS.test(input.commodity ?? '');
  if (plant) {
    reqs.push({ type: 'phytosanitary', owner: 'inspection', required: true, reason: 'Plant and plant products usually need a phytosanitary certificate from Plant Quarantine', neededBefore: 'LEO_GRANTED' });
    reqs.push({ type: 'fumigation_certificate', owner: 'packaging', required: false, reason: 'Needed if wooden packaging is used (ISPM-15) or the buyer asks' });
  }
  if (input.hazardous || input.cargoType === 'hazardous') {
    reqs.push({ type: 'msds', owner: 'exporter', required: true, reason: 'Carrier and terminal need the safety data sheet before accepting DG cargo', neededBefore: 'BOOKING_CONFIRMED' });
    reqs.push({ type: 'dg_declaration', owner: 'freight_forwarder', required: true, reason: 'IMDG / IATA dangerous goods declaration', neededBefore: family === 'air' ? 'AWB_ISSUED' : 'LOADED' });
  }
  return reqs;
}
