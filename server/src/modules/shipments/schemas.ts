import { z } from 'zod';
import { isoDate, optStr } from '../../lib/http';
import {
  CARGO_TYPES,
  CATEGORY_IDS,
  DOCUMENT_TYPES,
  MILESTONE_STATUSES,
  MODES,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from '../../../../shared/constants';

const enumOf = <T extends readonly { id: string }[]>(items: T) => z.enum(items.map((i) => i.id) as [string, ...string[]]);
const num = z.coerce.number().min(0).nullish();

export const shipmentSchema = z.object({
  title: z.string().trim().min(3).max(160),
  mode: z.enum(MODES.map((m) => m.id) as ['sea', 'air', 'road']),
  incoterm: optStr,
  cargo_type: enumOf(CARGO_TYPES).optional(),
  commodity: optStr,
  hs_code: optStr,
  gross_weight_kg: num,
  volume_cbm: num,
  packages: z.coerce.number().int().min(0).nullish(),
  container_type: optStr,
  container_count: z.coerce.number().int().min(0).nullish(),
  cargo_value: num,
  currency: z.string().trim().length(3).optional(),
  origin_city: optStr,
  origin_port: optStr,
  destination_port: optStr,
  destination_country: optStr,
  consignee: optStr,
  ready_date: isoDate.nullish(),
  etd: isoDate.nullish(),
  eta: isoDate.nullish(),
  notes: optStr,
  external_ref: optStr,
});

export const shipmentPatchSchema = shipmentSchema
  .omit({ mode: true })
  .partial()
  .extend({ status: z.enum(['cancelled', 'planning']).optional() });

export const milestonePatchSchema = z.object({
  status: z.enum(MILESTONE_STATUSES).optional(),
  actual_at: isoDate.nullish(),
  planned_at: isoDate.nullish(),
  location: optStr,
  note: optStr,
});

export const milestoneCreateSchema = z.object({
  label: z.string().trim().min(2).max(120),
  owner_role: z.enum(['exporter', ...CATEGORY_IDS] as [string, ...string[]]),
  planned_at: isoDate.nullish(),
  after_code: z.string().nullish(),
});

export const partySchema = z.object({
  org_id: z.string(),
  role: z.enum(CATEGORY_IDS as [string, ...string[]]),
});

export const taskSchema = z.object({
  title: z.string().trim().min(2).max(200),
  description: optStr,
  category: z.enum(CATEGORY_IDS as [string, ...string[]]).nullish(),
  assignee_org_id: z.string(),
  milestone_code: z.string().nullish(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  due_at: isoDate.nullish(),
});

export const taskPatchSchema = z.object({
  status: z.enum(TASK_STATUSES).optional(),
  blocked_reason: optStr,
  title: z.string().trim().min(2).max(200).optional(),
  description: optStr,
  priority: z.enum(TASK_PRIORITIES).optional(),
  due_at: isoDate.nullish(),
  assignee_org_id: z.string().optional(),
  note: optStr,
});

export const reviewSchema = z.object({
  provider_org_id: z.string(),
  rating: z.number().int().min(1).max(5),
  on_time: z.boolean(),
  comment: z.string().trim().max(1000).optional(),
});

export const documentMetaSchema = z.object({
  doc_type: z.enum(DOCUMENT_TYPES.map((d) => d.id) as [string, ...string[]]),
  title: optStr,
  visibility: z.enum(['all_parties', 'restricted']).optional(),
  task_id: z.string().nullish(),
  replaces_id: z.string().nullish(),
});
