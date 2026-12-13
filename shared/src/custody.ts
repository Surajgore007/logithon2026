import { z } from 'zod';

/**
 * Trust, evidence & digital custody – shared vocabulary.
 *
 * Four things are kept apart everywhere in CargoSync:
 *   reported      – an authorised party said it happened
 *   evidence      – a file or reference was supplied for the claim (not validated by CargoSync)
 *   acknowledged  – the counterparty explicitly confirmed it
 *   corroborated  – an authorised external source independently supported it (only from a real integration)
 * A dispute can sit on top of any of these. There is no shipment-level "verified" badge or trust score.
 */

// ── verification of a single milestone or handover ──
export const VERIFICATION_STATUSES = {
  reported: 'Reported',
  evidence_attached: 'Evidence attached',
  counterparty_acknowledged: 'Counterparty acknowledged',
  independently_corroborated: 'Independently corroborated',
  disputed: 'Disputed',
} as const;
export type VerificationStatus = keyof typeof VERIFICATION_STATUSES;

export interface VerificationSignals {
  /** Number of evidence items (files / references) attached. */
  evidence: number;
  /** Who explicitly acknowledged it, if anyone. */
  acknowledgedBy?: string | null;
  /** Authorised external source that corroborated it, if any. Only ever set from a real integration record. */
  corroboratedBy?: string | null;
  /** An open dispute or discrepancy exists. */
  disputed?: boolean;
}

/**
 * The headline status shown first. Signals are not a ladder: an item can be acknowledged without evidence, or
 * corroborated and disputed at once – the UI shows every signal, this only picks what to lead with.
 */
export function verificationStatus(s: VerificationSignals): VerificationStatus {
  if (s.disputed) return 'disputed';
  if (s.corroboratedBy) return 'independently_corroborated';
  if (s.acknowledgedBy) return 'counterparty_acknowledged';
  if (s.evidence > 0) return 'evidence_attached';
  return 'reported';
}

export const REPORTER_ROLES = {
  exporter: 'Exporter-entered',
  broker: 'Customs Broker-reported',
  transporter: 'Transporter-reported',
  warehouse: 'Warehouse-reported',
  forwarder: 'Freight Forwarder-reported',
  carrier: 'Carrier-reported',
  external: 'External source',
  system: 'System',
} as const;

// ── custody handovers ──
export const CUSTODY_PARTY_TYPES = ['exporter', 'transporter', 'warehouse', 'forwarder', 'external'] as const;
export type CustodyPartyType = (typeof CUSTODY_PARTY_TYPES)[number];
export const CUSTODY_PARTY_LABELS: Record<CustodyPartyType, string> = {
  exporter: 'Exporter',
  transporter: 'Transporter',
  warehouse: 'Warehouse / CFS',
  forwarder: 'Forwarder / Carrier',
  external: 'Receiver not on CargoSync',
};

export const CUSTODY_STATES = {
  pending: 'Awaiting receiver acknowledgement',
  acknowledged: 'Acknowledged by both parties',
  acknowledged_with_discrepancy: 'Received with discrepancy',
  disputed: 'Disputed by receiver',
  cancelled: 'Cancelled by sender',
} as const;
export type CustodyState = keyof typeof CUSTODY_STATES;

export const DISCREPANCY_STATUSES = { none: 'No discrepancy', open: 'Discrepancy open', resolved: 'Discrepancy resolved' } as const;

export const CUSTODY_RESOLUTION_OUTCOMES = [
  { id: 'receipt_confirmed', label: 'Receipt confirmed after review' },
  { id: 'quantity_adjusted', label: 'Received quantity accepted as final' },
  { id: 'returned_to_sender', label: 'Cargo not transferred / returned to sender' },
  { id: 'other', label: 'Other – see remarks' },
] as const;
export const CUSTODY_RESOLUTION_IDS = CUSTODY_RESOLUTION_OUTCOMES.map((o) => o.id) as unknown as readonly ['receipt_confirmed', 'quantity_adjusted', 'returned_to_sender', 'other'];
export const custodyResolutionLabel = (id?: string | null) => CUSTODY_RESOLUTION_OUTCOMES.find((o) => o.id === id)?.label ?? id ?? '';

export const CUSTODY_ACTIONS = {
  initiated: 'Handover reported by sender',
  accepted: 'Receiver acknowledged',
  accepted_with_discrepancy: 'Receiver acknowledged with discrepancy',
  disputed: 'Receiver disputed',
  sender_response: 'Sender responded',
  receiver_response: 'Receiver responded',
  exporter_note: 'Exporter added a note',
  resolved: 'Discrepancy resolved',
  cancelled: 'Cancelled by sender',
} as const;

const opt = (max = 200) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const upper = (max: number) => z.string().trim().toUpperCase().max(max).optional().nullable().transform((v) => (v ? v : null));
const instant = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date and time');
const docIds = z.array(z.string().min(4).max(60)).max(10).default([]);
const idem = z.string().trim().min(8).max(80).optional().nullable();

/** A location captured once, at the moment of an update, with the user's permission. Never continuous tracking. */
export const geoSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(100_000).optional().nullable(),
    capturedAt: instant,
    source: z.enum(['device', 'user']),
  })
  .optional()
  .nullable();
export type GeoInput = z.infer<typeof geoSchema>;

/** ISO 6346 shape (4 letters + 6–7 digits); a format check only. */
export const CONTAINER_RE = /^[A-Z]{4}\d{6,7}$/;

export const custodyInitiateSchema = z.object({
  toType: z.enum(CUSTODY_PARTY_TYPES),
  toName: opt(120),
  toOrg: opt(200),
  location: z.string().trim().min(2, 'Enter the handover location').max(300),
  handedAt: instant,
  packages: z.number().int().min(0).max(1_000_000).optional().nullable(),
  packageType: opt(40),
  quantity: z.number().min(0).max(1e9).optional().nullable(),
  quantityUnit: opt(30),
  vehicleRegNo: upper(20),
  containerNo: upper(15).refine((v) => !v || CONTAINER_RE.test(v.replace(/\s/g, '')), 'Container number looks like ABCD1234567'),
  sealNo: upper(40),
  condition: opt(300),
  remarks: opt(2000),
  documentIds: docIds,
  geo: geoSchema,
  idempotencyKey: idem,
});
export type CustodyInitiateInput = z.infer<typeof custodyInitiateSchema>;

export const custodyDecisionSchema = z
  .object({
    decision: z.enum(['accept', 'accept_with_discrepancy', 'dispute']),
    receivedPackages: z.number().int().min(0).max(1_000_000).optional().nullable(),
    receivedQuantity: z.number().min(0).max(1e9).optional().nullable(),
    receivedCondition: opt(300),
    receivedSealNo: upper(40),
    remarks: opt(2000),
    documentIds: docIds,
    geo: geoSchema,
    idempotencyKey: idem,
  })
  .refine((v) => v.decision === 'accept' || (v.remarks && v.remarks.length >= 3), { path: ['remarks'], message: 'Describe the discrepancy or the reason for the dispute' });
export type CustodyDecisionInput = z.infer<typeof custodyDecisionSchema>;

export const custodyRespondSchema = z.object({
  remarks: z.string().trim().min(3, 'Write a short response').max(2000),
  documentIds: docIds,
  idempotencyKey: idem,
});
export const custodyResolveSchema = z.object({
  outcome: z.enum(CUSTODY_RESOLUTION_IDS),
  remarks: z.string().trim().min(3, 'Explain how it was resolved').max(2000),
  idempotencyKey: idem,
});
export const custodyCancelSchema = z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(500) });

// ── deterministic consistency checks ──
export const CHECK_OUTCOMES = {
  ok: 'No identified inconsistency',
  missing_evidence: 'Missing evidence',
  sequence_warning: 'Sequence warning',
  quantity_discrepancy: 'Quantity discrepancy',
  identifier_mismatch: 'Identifier mismatch',
  time_location_warning: 'Time / location warning',
  conflicting_evidence: 'Conflicting evidence',
  manual_review: 'Manual review required',
} as const;
export type CheckOutcome = keyof typeof CHECK_OUTCOMES;
