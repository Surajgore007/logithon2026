import { z } from 'zod';
import { geoSchema } from './custody';

/**
 * Warehouse / Container Freight Station (CFS) partner – shared vocabulary and validation.
 * Everything recorded by the warehouse/CFS is labelled "warehouse reported" unless evidence is
 * attached or the receiving party acknowledges handover. Nothing is government- or system-verified.
 */

export const WAREHOUSE_ASSIGNMENT_STATUSES = {
  invited: 'Invitation sent',
  awaiting_response: 'Awaiting response',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  expired: 'Invitation expired',
  cancelled: 'Cancelled',
  completed: 'Completed',
} as const;
export type WarehouseAssignmentStatus = keyof typeof WAREHOUSE_ASSIGNMENT_STATUSES;
export const ACTIVE_WAREHOUSE_STATUSES = ['invited', 'awaiting_response', 'accepted'] as const;

export const WAREHOUSE_RESPONSIBILITIES = [
  { id: 'staging', label: 'Staging only' },
  { id: 'stuffing', label: 'Stuffing only' },
  { id: 'both', label: 'Staging & stuffing' },
  { id: 'receiving_only', label: 'Receiving & dispatch only' },
] as const;
export type WarehouseResponsibility = (typeof WAREHOUSE_RESPONSIBILITIES)[number]['id'];
export const WAREHOUSE_RESPONSIBILITY_IDS = WAREHOUSE_RESPONSIBILITIES.map((r) => r.id) as unknown as readonly [WarehouseResponsibility, ...WarehouseResponsibility[]];
export const warehouseResponsibilityLabel = (id?: string | null) => WAREHOUSE_RESPONSIBILITIES.find((r) => r.id === id)?.label ?? id ?? '';

export const WAREHOUSE_MILESTONES = [
  { id: 'arrived_facility', label: 'Cargo arrived at facility', group: 'receiving' },
  { id: 'gate_in', label: 'Gate-in reported', group: 'receiving' },
  { id: 'cargo_received', label: 'Cargo received', group: 'receiving' },
  { id: 'package_count_confirmed', label: 'Package count confirmed', group: 'receiving' },
  { id: 'condition_recorded', label: 'Cargo condition recorded', group: 'receiving' },
  { id: 'shortage_damage_reported', label: 'Shortage or damage reported', group: 'receiving' },
  { id: 'staging_started', label: 'Staging started', group: 'staging' },
  { id: 'staging_completed', label: 'Staging completed', group: 'staging' },
  { id: 'stuffing_scheduled', label: 'Stuffing scheduled', group: 'stuffing' },
  { id: 'stuffing_started', label: 'Stuffing started', group: 'stuffing' },
  { id: 'stuffing_completed', label: 'Stuffing completed', group: 'stuffing' },
] as const;
export type WarehouseMilestoneId = (typeof WAREHOUSE_MILESTONES)[number]['id'];
export const WAREHOUSE_MILESTONE_IDS = WAREHOUSE_MILESTONES.map((m) => m.id) as unknown as readonly [WarehouseMilestoneId, ...WarehouseMilestoneId[]];
export const warehouseMilestoneLabel = (id: string) => WAREHOUSE_MILESTONES.find((m) => m.id === id)?.label ?? id;

export const WAREHOUSE_DOC_TYPES = [
  { id: 'cfs_gate_in_slip', label: 'CFS Gate-In Slip' },
  { id: 'warehouse_receipt', label: 'Warehouse Receipt' },
  { id: 'cargo_condition_report', label: 'Cargo Condition Report' },
  { id: 'stuffing_report', label: 'Stuffing Report' },
  { id: 'weighment_slip', label: 'Weighment Slip' },
  { id: 'container_seal_evidence', label: 'Container / Seal Evidence' },
  { id: 'handover_receipt', label: 'Handover Receipt' },
  { id: 'warehouse_other', label: 'Other supporting document' },
] as const;
export const WAREHOUSE_DOC_TYPE_IDS = WAREHOUSE_DOC_TYPES.map((d) => d.id) as unknown as readonly [string, ...string[]];

export const CARGO_CONDITIONS = ['intact', 'minor_damage', 'damaged', 'shortage', 'wet_or_leaking', 'repacked'] as const;

export const WAREHOUSE_SOURCES = {
  warehouse_reported: 'Warehouse reported',
  warehouse_evidence: 'Evidence attached by warehouse',
  receiving_party_ack: 'Receiving party acknowledged',
  handover_disputed: 'Handover disputed',
} as const;

const opt = (max = 200) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31').optional().nullable().or(z.literal('').transform(() => null));
const isoTs = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date and time')
  .transform((s) => new Date(s));

export const warehouseInviteSchema = z.object({
  facilityName: z.string().trim().min(2, 'Enter the Warehouse / CFS name').max(160),
  contactName: z.string().trim().min(2, 'Enter the contact person name').max(120),
  email: z.string().trim().email('Enter a valid email address').max(200),
  mobile: opt(30),
  facilityAddress: z.string().trim().min(4, 'Enter the facility address').max(300),
  expectedArrivalDate: date,
  expectedPackages: z.number().int().min(1).max(1_000_000).optional().nullable(),
  responsibility: z.enum(WAREHOUSE_RESPONSIBILITY_IDS).default('both'),
  stuffingLocation: z.enum(['cfs', 'factory', 'not_applicable']).default('cfs'),
  handlingInstructions: opt(1000),
  deliveryMode: z.enum(['email', 'copy_only']).default('email'),
});

export const warehouseRespondSchema = z
  .object({
    decision: z.enum(['accept', 'reject']),
    reason: opt(500),
  })
  .refine((v) => v.decision === 'accept' || (v.reason && v.reason.length >= 3), {
    path: ['reason'],
    message: 'Give a short reason for rejecting the assignment',
  });

export const warehouseMilestoneSchema = z.object({
  type: z.enum(WAREHOUSE_MILESTONE_IDS),
  occurredAt: isoTs.optional(),
  packagesConfirmed: z.number().int().min(0).max(1_000_000).optional().nullable(),
  discrepancyCount: z.number().int().min(0).max(1_000_000).optional().nullable(),
  condition: z.enum(CARGO_CONDITIONS).optional().nullable(),
  containerNo: opt(30),
  sealNo: opt(40),
  remarks: opt(1000),
  documentId: opt(60),
  geo: geoSchema,
  idempotencyKey: opt(80),
});

export const warehouseHandoverSchema = z.object({
  /** Next party taking custody. A partner on the shipment acknowledges in its workspace; 'external' is acknowledged by the exporter. */
  receiverType: z.enum(['external', 'transporter', 'forwarder']).default('external'),
  location: opt(300),
  geo: geoSchema,
  receiverName: z.string().trim().min(2, 'Enter the receiving party name').max(120),
  receiverOrg: opt(160),
  handedAt: isoTs.optional(),
  packages: z.number().int().min(0).max(1_000_000).optional().nullable(),
  condition: opt(120),
  containerNo: opt(30),
  sealNo: opt(40),
  remarks: opt(1000),
  documentId: opt(60),
});

export const warehouseHandoverAckSchema = z
  .object({
    decision: z.enum(['acknowledge', 'dispute', 'resolve']),
    note: opt(500),
  })
  .refine((v) => v.decision === 'acknowledge' || (v.note && v.note.length >= 3), {
    path: ['note'],
    message: 'Add a short note explaining the dispute or resolution',
  });

export const warehouseMessageSchema = z.object({
  body: z.string().trim().min(1, 'Enter a message').max(2000),
  kind: z.enum(['message', 'clarification']).default('message'),
});
