import { z } from 'zod';
import { geoSchema } from './custody';

/**
 * Freight Forwarder / Carrier partner – shared vocabulary and validation.
 * A forwarder (or NVOCC) arranges carriage and may issue house documents (HBL / HAWB);
 * the carrier (shipping line / airline) performs carriage and issues master documents (MBL / MAWB).
 * They are not always the same organisation, so the assignment records which role the party plays.
 * Everything entered here is "forwarder reported" unless a document is attached as evidence.
 */

export const FORWARDER_ASSIGNMENT_STATUSES = {
  invited: 'Invitation sent',
  awaiting_response: 'Awaiting response',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  completed: 'Completed',
} as const;
export const ACTIVE_FORWARDER_STATUSES = ['invited', 'awaiting_response', 'accepted'] as const;

export const FORWARDER_ROLES = [
  { id: 'forwarder', label: 'Freight forwarder / NVOCC', hint: 'Arranges carriage with a carrier; may issue house documents (HBL / HAWB).' },
  { id: 'carrier', label: 'Carrier (shipping line / airline)', hint: 'Performs the main carriage; issues master documents (MBL / MAWB).' },
  { id: 'forwarder_and_carrier', label: 'Forwarder that is also the carrier', hint: 'One organisation books and carries.' },
] as const;
export type ForwarderRole = (typeof FORWARDER_ROLES)[number]['id'];
export const FORWARDER_ROLE_IDS = FORWARDER_ROLES.map((r) => r.id) as unknown as readonly [ForwarderRole, ...ForwarderRole[]];
export const forwarderRoleLabel = (id?: string | null) => FORWARDER_ROLES.find((r) => r.id === id)?.label ?? id ?? '';

/** What the exporter expects this party to do. Several may apply. */
export const FORWARDER_SCOPES = [
  { id: 'booking', label: 'Space booking with the carrier' },
  { id: 'documentation', label: 'Transport documentation (B/L / AWB)' },
  { id: 'origin_handling', label: 'Origin handling / terminal delivery' },
  { id: 'main_carriage', label: 'Main carriage (ocean / air)' },
  { id: 'destination_coordination', label: 'Destination coordination' },
] as const;
export const FORWARDER_SCOPE_IDS = FORWARDER_SCOPES.map((s) => s.id) as unknown as readonly [string, ...string[]];
export const forwarderScopeLabel = (id: string) => FORWARDER_SCOPES.find((s) => s.id === id)?.label ?? id;

export const FORWARDER_MILESTONES = [
  { id: 'booking_requested', label: 'Booking requested with carrier', modes: ['sea', 'air', 'road', 'other'] },
  { id: 'booking_confirmed', label: 'Booking confirmed', modes: ['sea', 'air', 'road', 'other'] },
  { id: 'cargo_received', label: 'Cargo received by forwarder / carrier', modes: ['sea', 'air', 'road', 'other'] },
  { id: 'gated_in_terminal', label: 'Gated in at port / terminal', modes: ['sea', 'air'] },
  { id: 'loaded', label: 'Loaded on vessel / aircraft', modes: ['sea', 'air'] },
  { id: 'departed', label: 'Departed', modes: ['sea', 'air', 'road', 'other'] },
  { id: 'transshipment', label: 'Transshipment', modes: ['sea', 'air'] },
  { id: 'arrived_destination', label: 'Arrived at destination port / airport', modes: ['sea', 'air', 'road', 'other'] },
  { id: 'delivered_destination', label: 'Delivered / released at destination', modes: ['sea', 'air', 'road', 'other'] },
  { id: 'delay_reported', label: 'Delay or rollover reported', modes: ['sea', 'air', 'road', 'other'] },
] as const;
export type ForwarderMilestoneId = (typeof FORWARDER_MILESTONES)[number]['id'];
export const FORWARDER_MILESTONE_IDS = FORWARDER_MILESTONES.map((m) => m.id) as unknown as readonly [ForwarderMilestoneId, ...ForwarderMilestoneId[]];
export const forwarderMilestoneLabel = (id: string) => FORWARDER_MILESTONES.find((m) => m.id === id)?.label ?? id;

/** Documents follow the mode and who issues them – none is forced. */
export const FORWARDER_DOC_TYPES = [
  { id: 'booking_confirmation', label: 'Booking confirmation', modes: ['sea', 'air', 'road', 'other'], issuer: 'either' },
  { id: 'hbl', label: 'House Bill of Lading (HBL)', modes: ['sea'], issuer: 'forwarder' },
  { id: 'mbl', label: 'Master Bill of Lading (MBL)', modes: ['sea'], issuer: 'carrier' },
  { id: 'seaway_bill', label: 'Sea Waybill', modes: ['sea'], issuer: 'either' },
  { id: 'hawb', label: 'House Air Waybill (HAWB)', modes: ['air'], issuer: 'forwarder' },
  { id: 'mawb', label: 'Master Air Waybill (MAWB)', modes: ['air'], issuer: 'carrier' },
  { id: 'draft_bl', label: 'Draft B/L or AWB for approval', modes: ['sea', 'air'], issuer: 'either' },
  { id: 'arrival_notice', label: 'Arrival notice', modes: ['sea', 'air', 'road', 'other'], issuer: 'either' },
  { id: 'forwarder_other', label: 'Other shipping document', modes: ['sea', 'air', 'road', 'other'], issuer: 'either' },
] as const;
export const FORWARDER_DOC_TYPE_IDS = FORWARDER_DOC_TYPES.map((d) => d.id) as unknown as readonly [string, ...string[]];
export const forwarderDocLabel = (id: string) => FORWARDER_DOC_TYPES.find((d) => d.id === id)?.label ?? id;
/** Document types that make sense for a mode and role (role 'forwarder' does not issue master documents, a pure carrier does not issue house documents). */
export function forwarderDocTypesFor(mode: string | null | undefined, role: string) {
  const m = mode ?? 'sea';
  return FORWARDER_DOC_TYPES.filter((d) => (d.modes as readonly string[]).includes(m) && (d.issuer === 'either' || role === 'forwarder_and_carrier' || d.issuer === (role === 'carrier' ? 'carrier' : 'forwarder')));
}

const opt = (max = 200) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31').optional().nullable().or(z.literal('').transform(() => null));
const isoTs = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date and time')
  .transform((s) => new Date(s));

export const forwarderInviteSchema = z.object({
  companyName: z.string().trim().min(2, 'Enter the company name').max(160),
  contactName: z.string().trim().min(2, 'Enter the contact person').max(120),
  email: z.string().trim().email('Enter a valid email address').max(200),
  mobile: opt(30),
  role: z.enum(FORWARDER_ROLE_IDS).default('forwarder'),
  scope: z.array(z.enum(FORWARDER_SCOPE_IDS)).min(1, 'Choose at least one responsibility').max(5),
  carrierName: opt(160),
  bookingInstructions: opt(2000),
  deliveryMode: z.enum(['email', 'copy_only']).default('email'),
});

export const forwarderRespondSchema = z
  .object({ decision: z.enum(['accept', 'reject']), reason: opt(500) })
  .refine((v) => v.decision === 'accept' || (v.reason && v.reason.length >= 3), { path: ['reason'], message: 'Give a short reason for rejecting the assignment' });

/** A booking record is append-only: every change creates a new version that supersedes the previous one. */
export const forwarderBookingSchema = z.object({
  bookingRef: z.string().trim().min(2, 'Enter the booking reference').max(60),
  carrierName: opt(160),
  vesselName: opt(120),
  voyageNo: opt(40),
  flightNo: opt(40),
  portOfLoading: opt(120),
  portOfDischarge: opt(120),
  etd: date,
  eta: date,
  cutoffAt: opt(40),
  containerInfo: opt(200),
  remarks: opt(1000),
  changeReason: opt(500),
});

export const forwarderMilestoneSchema = z.object({
  type: z.enum(FORWARDER_MILESTONE_IDS),
  occurredAt: isoTs.optional(),
  location: opt(160),
  remarks: opt(1000),
  documentId: opt(60),
  geo: geoSchema,
  idempotencyKey: opt(80),
});

export const forwarderMessageSchema = z.object({
  body: z.string().trim().min(1, 'Write a message').max(4000),
  kind: z.enum(['message', 'clarification']).default('message'),
});

// ── importer tracking ──
export const TRACKING_SHARE_OPTIONS = [
  { id: 'milestones', label: 'Shipment milestones (pickup, customs, departure, arrival)', default: true },
  { id: 'schedule', label: 'Vessel / flight and estimated departure & arrival', default: true },
  { id: 'exceptions', label: 'Delays and open exceptions', default: true },
  { id: 'cargo', label: 'Cargo description, packages and weight', default: true },
  { id: 'documents', label: 'Names of documents you choose below (no download)', default: false },
  { id: 'partners', label: 'Names of logistics partners (no contact details)', default: false },
] as const;
export type TrackingShareKey = (typeof TRACKING_SHARE_OPTIONS)[number]['id'];
export const trackingSettingsSchema = z.object({
  share: z.object({
    milestones: z.boolean(),
    schedule: z.boolean(),
    exceptions: z.boolean(),
    cargo: z.boolean(),
    documents: z.boolean(),
    partners: z.boolean(),
  }),
  documentIds: z.array(z.string().max(60)).max(50).default([]),
  importerName: opt(160),
  expiresInDays: z.number().int().min(1).max(180).default(60),
});

// ── integrations ──
export const integrationSubscriptionSchema = z.object({
  provider: z.string().trim().min(2).max(40),
  referenceType: z.enum(['booking', 'bill_of_lading', 'container', 'awb']),
  reference: z.string().trim().min(3, 'Enter the reference').max(60),
});
