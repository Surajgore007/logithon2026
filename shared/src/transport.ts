import { z } from 'zod';
import { geoSchema } from './custody';

/**
 * Road transport partner – shared vocabulary and validation. Everything the transporter records is
 * "transporter reported" unless evidence is attached or a receiving party acknowledges it. Nothing
 * here is GPS-, government- or system-verified.
 */

export const TRANSPORT_ASSIGNMENT_STATUSES = {
  invited: 'Invitation sent',
  awaiting_response: 'Awaiting response',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  expired: 'Invitation expired',
  cancelled: 'Cancelled',
  completed: 'Completed',
} as const;
export type TransportAssignmentStatus = keyof typeof TRANSPORT_ASSIGNMENT_STATUSES;
export const ACTIVE_TRANSPORT_STATUSES = ['invited', 'awaiting_response', 'accepted'] as const;

/** Milestones the transporter reports directly. Acceptance, scheduling and allocation are recorded by their own actions. */
export const TRANSPORT_MILESTONES = [
  { id: 'dispatched', label: 'Vehicle dispatched / en route to pickup', needs: [] },
  { id: 'arrived_pickup', label: 'Vehicle arrived at pickup', needs: [] },
  { id: 'loading_started', label: 'Loading started', needs: [] },
  { id: 'picked_up', label: 'Cargo picked up', needs: ['vehicle'] },
  { id: 'in_transit', label: 'Transport in progress', needs: ['picked_up'] },
  { id: 'arrived_destination', label: 'Vehicle arrived at destination', needs: ['picked_up'] },
  { id: 'presented_for_handover', label: 'Cargo presented for handover', needs: ['picked_up'] },
] as const;
export type TransportMilestoneId = (typeof TRANSPORT_MILESTONES)[number]['id'];
export const TRANSPORT_MILESTONE_IDS = TRANSPORT_MILESTONES.map((m) => m.id) as unknown as readonly [TransportMilestoneId, ...TransportMilestoneId[]];
export const transportMilestoneLabel = (id: string) => TRANSPORT_MILESTONES.find((m) => m.id === id)?.label ?? id;

export const TRANSPORT_DOC_TYPES = [
  { id: 'lorry_receipt', label: 'Lorry Receipt (LR) / Goods Receipt' },
  { id: 'eway_bill', label: 'E-Way Bill (where applicable)' },
  { id: 'pickup_receipt', label: 'Pickup receipt' },
  { id: 'delivery_challan', label: 'Delivery challan' },
  { id: 'proof_of_delivery', label: 'Proof of Delivery (POD)' },
  { id: 'weighment_slip', label: 'Weighment slip' },
  { id: 'vehicle_document', label: 'Vehicle-related document' },
  { id: 'transport_other', label: 'Other transport document' },
] as const;
export const TRANSPORT_DOC_TYPE_IDS = TRANSPORT_DOC_TYPES.map((d) => d.id) as unknown as readonly [string, ...string[]];

export const VEHICLE_CATEGORIES = [
  { id: 'scv', label: 'Small commercial vehicle' },
  { id: 'lcv', label: 'Light commercial vehicle' },
  { id: 'mcv', label: 'Medium commercial vehicle' },
  { id: 'hcv', label: 'Heavy commercial vehicle' },
  { id: 'container', label: 'Container truck / trailer' },
  { id: 'reefer', label: 'Refrigerated vehicle' },
  { id: 'flatbed', label: 'Flatbed truck' },
  { id: 'other', label: 'Other' },
] as const;
export const VEHICLE_CATEGORY_IDS = VEHICLE_CATEGORIES.map((v) => v.id) as unknown as readonly [string, ...string[]];
export const vehicleCategoryLabel = (id?: string | null) => VEHICLE_CATEGORIES.find((v) => v.id === id)?.label ?? id ?? '';

export const TRANSPORT_ISSUE_CATEGORIES = [
  { id: 'vehicle_breakdown', label: 'Vehicle breakdown' },
  { id: 'driver_unavailable', label: 'Driver unavailable' },
  { id: 'pickup_delayed', label: 'Pickup delayed' },
  { id: 'cargo_not_ready', label: 'Cargo not ready' },
  { id: 'address_issue', label: 'Address or location issue' },
  { id: 'loading_delay', label: 'Loading delay' },
  { id: 'route_disruption', label: 'Route disruption' },
  { id: 'traffic_delay', label: 'Traffic-related delay' },
  { id: 'destination_unavailable', label: 'Destination unavailable' },
  { id: 'handover_refused', label: 'Handover refused' },
  { id: 'cargo_discrepancy', label: 'Cargo discrepancy' },
  { id: 'record_correction', label: 'Correction of a reported record' },
  { id: 'other', label: 'Other operational issue' },
] as const;
export const TRANSPORT_ISSUE_CATEGORY_IDS = TRANSPORT_ISSUE_CATEGORIES.map((c) => c.id) as unknown as readonly [string, ...string[]];
export const transportIssueLabel = (id: string) => TRANSPORT_ISSUE_CATEGORIES.find((c) => c.id === id)?.label ?? id;
export const TRANSPORT_ISSUE_STATUSES = { open: 'Open', under_discussion: 'Under discussion', action_required: 'Action required', resolved: 'Resolved', closed: 'Closed' } as const;
export const HANDOVER_ACK_STATUSES = { awaiting: 'Awaiting acknowledgement', acknowledged: 'Acknowledged', disputed: 'Disputed', resolved: 'Dispute resolved' } as const;
export const SCHEDULE_STATUSES = { proposed: 'Proposed by transporter', confirmed: 'Confirmed by exporter', change_requested: 'Change requested by exporter', superseded: 'Superseded' } as const;

export const TRANSPORT_SOURCES = {
  transporter_reported: 'Transporter reported',
  transporter_evidence: 'Evidence attached by transporter',
  receiving_party_ack: 'Receiving party acknowledged',
} as const;

// ── validation ──
const opt = (max = 200) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31').optional().nullable().or(z.literal('').transform(() => null));
const phone = z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number');
const instant = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date and time');

export const transportInviteSchema = z.object({
  businessName: z.string().trim().min(2, 'Enter the transporter business name').max(200),
  contactName: z.string().trim().min(2, 'Enter the contact person').max(120),
  email: z.email('Enter a valid email').max(200).transform((v) => v.toLowerCase()),
  mobile: phone.optional().nullable().or(z.literal('').transform(() => null)),
  pickupAddress: z.string().trim().min(5, 'Enter the pickup address').max(500),
  deliveryLocation: z.string().trim().min(3, 'Enter the delivery / handover location').max(500),
  pickupDate: date,
  pickupWindow: opt(120),
  expectedDeliveryDate: date,
  handlingInstructions: opt(1000),
  vehicleRequirements: opt(500),
  specialInstructions: opt(1000),
  responseDeadline: date,
});

export const transportRespondSchema = z
  .object({ decision: z.enum(['accept', 'reject']), reason: opt(1000) })
  .refine((v) => v.decision === 'accept' || (v.reason && v.reason.length >= 3), { path: ['reason'], message: 'Give a short reason for rejecting' });

export const transportScheduleSchema = z.object({
  pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the pickup date'),
  timeWindow: z.string().trim().min(2, 'Enter a time or time window').max(60),
  address: z.string().trim().min(5).max(500),
  contactName: opt(120),
  contactPhone: phone.optional().nullable().or(z.literal('').transform(() => null)),
  instructions: opt(1000),
  loadingDuration: opt(60),
});
export const scheduleResponseSchema = z
  .object({ decision: z.enum(['confirm', 'change']), note: opt(1000) })
  .refine((v) => v.decision === 'confirm' || (v.note && v.note.length >= 3), { path: ['note'], message: 'Say what needs to change' });

/** Indian registration numbers, e.g. MH 04 AB 1234 or 22 BH 1234 AA – format check only, not a government lookup. */
export const VEHICLE_REG_RE = /^([A-Z]{2}\s?\d{1,2}\s?[A-Z]{0,3}\s?\d{1,4}|\d{2}\s?BH\s?\d{4}\s?[A-Z]{1,2})$/;
export const vehicleSchema = z.object({
  regNo: z.string().trim().toUpperCase().regex(VEHICLE_REG_RE, 'Enter the registration number like MH 04 AB 1234'),
  vehicleType: opt(80),
  category: z.enum(VEHICLE_CATEGORY_IDS),
  capacity: opt(60),
  ownership: z.enum(['owned', 'third_party']),
  driverName: z.string().trim().min(2, 'Enter the driver name').max(120),
  driverPhone: phone,
  driverLicence: opt(30),
  plannedDate: date,
  plannedRoute: opt(500),
  changeReason: opt(500),
});

export const transportMilestoneSchema = z.object({
  type: z.enum(TRANSPORT_MILESTONE_IDS),
  occurredAt: instant,
  location: opt(300),
  remarks: opt(2000),
  packages: z.number().int().min(0).max(1_000_000).optional().nullable(),
  condition: opt(300),
  documentId: opt(40),
  geo: geoSchema,
  correctsId: opt(40),
  correctionReason: opt(500),
});

export const handoverSchema = z.object({
  /** Who takes custody: a partner on this shipment acknowledges in its own workspace; 'external' is acknowledged by the exporter on the receiver's behalf. */
  receiverType: z.enum(['external', 'warehouse', 'forwarder']).default('external'),
  receiverName: z.string().trim().min(2, 'Enter who received the cargo').max(120),
  receiverOrg: opt(200),
  vehicleRegNo: z.string().trim().toUpperCase().max(20).optional().nullable().transform((v) => (v ? v : null)),
  containerNo: z.string().trim().toUpperCase().max(15).optional().nullable().transform((v) => (v ? v : null)),
  sealNo: z.string().trim().toUpperCase().max(40).optional().nullable().transform((v) => (v ? v : null)),
  geo: geoSchema,
  location: z.string().trim().min(2, 'Enter the handover location').max(300),
  handedAt: instant,
  packages: z.number().int().min(0).max(1_000_000).optional().nullable(),
  condition: opt(300),
  remarks: opt(2000),
  documentId: opt(40),
});
export const handoverAckSchema = z
  .object({ decision: z.enum(['acknowledge', 'dispute', 'resolve']), note: opt(2000) })
  .refine((v) => v.decision === 'acknowledge' || (v.note && v.note.length >= 3), { path: ['note'], message: 'Explain the discrepancy or resolution' });

export const transportIssueSchema = z.object({
  category: z.enum(TRANSPORT_ISSUE_CATEGORY_IDS),
  description: z.string().trim().min(3, 'Describe the issue').max(4000),
  severity: z.enum(['low', 'medium', 'high']).default('medium'),
  impact: opt(1000),
  proposedResolution: opt(1000),
  documentId: opt(40),
});
export const transportIssueStatusSchema = z.object({ status: z.enum(['open', 'under_discussion', 'action_required', 'resolved', 'closed']), note: opt(1000) });
export const transportMessageSchema = z.object({ body: z.string().trim().min(1, 'Write a message').max(4000), issueId: opt(40), kind: z.enum(['message', 'clarification']).default('message') });

export const transporterProfileSchema = z.object({
  name: z.string().trim().min(2).max(200),
  tradingName: opt(200),
  businessType: opt(80),
  address: opt(500),
  city: opt(80),
  state: opt(80),
  pincode: z.string().trim().regex(/^\d{6}$/, 'PIN code is 6 digits').optional().nullable().or(z.literal('').transform(() => null)),
  country: opt(80),
  contactName: z.string().trim().min(2).max(120),
  contactEmail: z.email().optional().nullable().or(z.literal('').transform(() => null)),
  phone: phone.optional().nullable().or(z.literal('').transform(() => null)),
  website: opt(200),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9A-Z]{15}$/, 'GSTIN is 15 characters').optional().nullable().or(z.literal('').transform(() => null)),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN looks like ABCDE1234F').optional().nullable().or(z.literal('').transform(() => null)),
  registrationDetails: opt(300),
  operatingRegions: opt(500),
  services: opt(500),
  vehicleCategories: opt(300),
  cargoCategories: opt(300),
  operatingHours: opt(120),
  emergencyContact: opt(120),
});

export const fleetVehicleSchema = z.object({
  category: z.enum(VEHICLE_CATEGORY_IDS),
  bodyType: opt(80),
  capacity: opt(60),
  regNo: z.string().trim().toUpperCase().regex(VEHICLE_REG_RE, 'Enter the registration number like MH 04 AB 1234').optional().nullable().or(z.literal('').transform(() => null)),
  ownership: z.enum(['owned', 'third_party']),
  availability: z.enum(['available', 'busy', 'unavailable']).default('available'),
  region: opt(120),
  temperatureControlled: z.boolean().default(false),
  specialHandling: opt(200),
});
