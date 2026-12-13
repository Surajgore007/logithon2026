import { sql } from 'drizzle-orm';
import {
  bigint, boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { PartyPermissions } from '@softlink/shared';

/**
 * Softlink data model (PostgreSQL). Conventions:
 *  - text primary keys with a readable prefix (org_, usr_, shp_ ...), generated in app code
 *  - timestamptz everywhere (UTC); money as bigint minor units + currency
 *  - `version` on aggregates that several companies edit (optimistic concurrency)
 *  - `is_demo` marks demo rows so production can refuse demo logins
 */
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow().$defaultFn(() => new Date());
const updated = () => ts('updated_at').notNull().defaultNow().$defaultFn(() => new Date());
const money = (name: string) => bigint(name, { mode: 'number' });
const textArr = (name: string) => text(name).array().notNull().default(sql`'{}'::text[]`);

// ───────────────────────────── identity ─────────────────────────────
export const organizations = pgTable('organizations', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // exporter | provider | platform
  name: text('name').notNull(),
  description: text('description'),
  city: text('city'),
  state: text('state'),
  country: text('country').notNull().default('India'),
  phone: text('phone'),
  website: text('website'),
  contactEmail: text('contact_email'),
  address: text('address'),
  categories: textArr('categories'),
  modes: textArr('modes'),
  ports: textArr('ports'),
  statesCovered: textArr('states_covered'),
  tradeLanes: textArr('trade_lanes'),
  cargoTypes: textArr('cargo_types'),
  certifications: textArr('certifications'),
  yearsInBusiness: integer('years_in_business'),
  fleetSize: integer('fleet_size'),
  warehouseSqft: integer('warehouse_sqft'),
  capacityStatus: text('capacity_status').notNull().default('available'),
  gstin: text('gstin'),
  pan: text('pan'),
  iec: text('iec'),
  chaLicence: text('cha_licence'),
  kycStatus: text('kyc_status').notNull().default('unsubmitted'),
  kycNote: text('kyc_note'),
  kycReviewedAt: ts('kyc_reviewed_at'),
  kycReviewedBy: text('kyc_reviewed_by'),
  ratingAvg: real('rating_avg').notNull().default(0),
  ratingCount: integer('rating_count').notNull().default(0),
  onTimeRate: real('on_time_rate'),
  completedJobs: integer('completed_jobs').notNull().default(0),
  responseHours: real('response_hours'),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: created(),
  updatedAt: updated(),
  deletedAt: ts('deleted_at'),
}, (t) => [index('org_kind_idx').on(t.kind), index('org_kyc_idx').on(t.kycStatus)]);

/** One row per identifier check; records *how* it was checked so the UI never over-claims. */
export const kycChecks = pgTable('kyc_checks', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  field: text('field').notNull(),
  value: text('value').notNull(),
  method: text('method').notNull(), // format | official_api | manual_document
  ok: boolean('ok').notNull(),
  message: text('message').notNull(),
  checkedAt: created(),
});

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  email: text('email').notNull(),
  name: text('name').notNull(),
  phone: text('phone'),
  passwordHash: text('password_hash'),
  role: text('role').notNull().default('staff'), // owner | admin | staff | viewer
  status: text('status').notNull().default('active'), // active | invited | disabled | deleted
  emailVerifiedAt: ts('email_verified_at'),
  mfaSecret: text('mfa_secret'),
  mfaEnabled: boolean('mfa_enabled').notNull().default(false),
  locale: text('locale').notNull().default('en'),
  timezone: text('timezone').notNull().default('Asia/Kolkata'),
  notificationPrefs: jsonb('notification_prefs').$type<Record<string, { inApp: boolean; email: boolean; sms: boolean; whatsapp: boolean }>>(),
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: ts('locked_until'),
  lastLoginAt: ts('last_login_at'),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [uniqueIndex('users_email_uq').on(t.email), index('users_org_idx').on(t.orgId)]);

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id),
  tokenHash: text('token_hash').notNull(),
  family: text('family').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  userAgent: text('user_agent'),
  ip: text('ip'),
  createdAt: created(),
}, (t) => [uniqueIndex('sessions_token_uq').on(t.tokenHash), index('sessions_user_idx').on(t.userId)]);

/** Single-use tokens: email verification, password reset, team invite, MFA challenge. */
export const authTokens = pgTable('auth_tokens', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id),
  kind: text('kind').notNull(),
  tokenHash: text('token_hash').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: created(),
}, (t) => [uniqueIndex('auth_tokens_hash_uq').on(t.tokenHash)]);

export const consents = pgTable('consents', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id),
  purpose: text('purpose').notNull(), // platform_terms | marketing
  version: text('version').notNull(),
  grantedAt: created(),
  withdrawnAt: ts('withdrawn_at'),
});

export const dataRequests = pgTable('data_requests', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id),
  kind: text('kind').notNull(), // export | delete
  status: text('status').notNull().default('pending'), // pending | completed | rejected
  note: text('note'),
  createdAt: created(),
  processedAt: ts('processed_at'),
  processedBy: text('processed_by'),
});

/** Invitations to bring a provider that is not yet on Softlink. */
export const partnerInvites = pgTable('partner_invites', {
  id: text('id').primaryKey(),
  fromOrgId: text('from_org_id').notNull().references(() => organizations.id),
  email: text('email').notNull(),
  companyName: text('company_name').notNull(),
  category: text('category').notNull(),
  message: text('message'),
  shipmentId: text('shipment_id'),
  tokenHash: text('token_hash').notNull(),
  status: text('status').notNull().default('sent'), // sent | joined | expired
  joinedOrgId: text('joined_org_id'),
  createdAt: created(),
  expiresAt: ts('expires_at').notNull(),
});

// ───────────────────────────── RFQ ─────────────────────────────
export const serviceRequests = pgTable('service_requests', {
  id: text('id').primaryKey(),
  ref: text('ref').notNull(),
  exporterOrgId: text('exporter_org_id').notNull().references(() => organizations.id),
  shipmentId: text('shipment_id'),
  teamPlanId: text('team_plan_id'),
  category: text('category').notNull(),
  title: text('title').notNull(),
  details: text('details'),
  mode: text('mode'),
  cargoType: text('cargo_type').notNull().default('general'),
  commodity: text('commodity'),
  originCity: text('origin_city'),
  originState: text('origin_state'),
  originPort: text('origin_port'),
  destCountry: text('dest_country'),
  destPort: text('dest_port'),
  tradeLane: text('trade_lane'),
  incoterm: text('incoterm'),
  grossWeightKg: doublePrecision('gross_weight_kg'),
  volumeCbm: doublePrecision('volume_cbm'),
  packages: integer('packages'),
  containers: jsonb('containers').$type<{ type: string; count: number }[]>().notNull().default([]),
  hazardous: boolean('hazardous').notNull().default(false),
  cargoReadyDate: ts('cargo_ready_date'),
  quoteDeadline: ts('quote_deadline').notNull(),
  visibility: text('visibility').notNull().default('invited'),
  status: text('status').notNull().default('open'),
  awardedQuoteId: text('awarded_quote_id'),
  createdBy: text('created_by').notNull(),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [uniqueIndex('req_ref_uq').on(t.ref), index('req_exporter_idx').on(t.exporterOrgId), index('req_status_idx').on(t.status, t.category)]);

export const requestInvites = pgTable('request_invites', {
  requestId: text('request_id').notNull().references(() => serviceRequests.id),
  orgId: text('org_id').notNull().references(() => organizations.id),
  status: text('status').notNull().default('invited'),
  matchScore: integer('match_score'),
  matchReasons: jsonb('match_reasons').$type<string[]>(),
  declineReason: text('decline_reason'),
  invitedAt: created(),
  respondedAt: ts('responded_at'),
}, (t) => [primaryKey({ columns: [t.requestId, t.orgId] }), index('invites_org_idx').on(t.orgId)]);

export const quotes = pgTable('quotes', {
  id: text('id').primaryKey(),
  requestId: text('request_id').notNull().references(() => serviceRequests.id),
  providerOrgId: text('provider_org_id').notNull().references(() => organizations.id),
  version: integer('version').notNull().default(1),
  status: text('status').notNull().default('submitted'),
  currency: text('currency').notNull(),
  totalMinor: money('total_minor').notNull(),
  validUntil: ts('valid_until').notNull(),
  transitDays: integer('transit_days'),
  inclusions: textArr('inclusions'),
  exclusions: textArr('exclusions'),
  notes: text('notes'),
  rejectReason: text('reject_reason'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
  decidedAt: ts('decided_at'),
}, (t) => [index('quotes_req_idx').on(t.requestId), index('quotes_provider_idx').on(t.providerOrgId)]);

export const quoteItems = pgTable('quote_items', {
  id: text('id').primaryKey(),
  quoteId: text('quote_id').notNull().references(() => quotes.id),
  description: text('description').notNull(),
  quantity: doublePrecision('quantity').notNull(),
  unit: text('unit').notNull(),
  unitPriceMinor: money('unit_price_minor').notNull(),
  amountMinor: money('amount_minor').notNull(),
  seq: integer('seq').notNull(),
});

export const teamPlans = pgTable('team_plans', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull(),
  exporterOrgId: text('exporter_org_id').notNull(),
  proposal: jsonb('proposal').$type<unknown>().notNull(),
  status: text('status').notNull().default('draft'), // draft | sent
  sentAt: ts('sent_at'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
});

// ───────────────────────────── shipments ─────────────────────────────
export const shipments = pgTable('shipments', {
  id: text('id').primaryKey(),
  ref: text('ref').notNull(), // ShipID, e.g. SL-26-00042
  exporterOrgId: text('exporter_org_id').notNull().references(() => organizations.id),
  title: text('title').notNull(),
  status: text('status').notNull().default('planning'),
  mode: text('mode').notNull(),
  incoterm: text('incoterm').notNull(),
  buyerName: text('buyer_name').notNull(),
  buyerAddress: text('buyer_address'),
  buyerEmail: text('buyer_email'),
  consigneeName: text('consignee_name'),
  consigneeAddress: text('consignee_address'),
  poNumber: text('po_number'),
  invoiceNo: text('invoice_no'),
  commodity: text('commodity').notNull(),
  hsCode: text('hs_code'),
  cargoType: text('cargo_type').notNull().default('general'),
  hazardous: boolean('hazardous').notNull().default(false),
  unNumber: text('un_number'),
  temperature: text('temperature'),
  originCity: text('origin_city').notNull(),
  originState: text('origin_state'),
  pickupAddress: text('pickup_address'),
  originPort: text('origin_port').notNull(),
  destCountry: text('dest_country').notNull(),
  destPort: text('dest_port'),
  destCity: text('dest_city'),
  tradeLane: text('trade_lane'),
  packages: integer('packages'),
  packageType: text('package_type'),
  grossWeightKg: doublePrecision('gross_weight_kg'),
  netWeightKg: doublePrecision('net_weight_kg'),
  volumeCbm: doublePrecision('volume_cbm'),
  containers: jsonb('containers').$type<{ type: string; count: number }[]>().notNull().default([]),
  invoiceValueMinor: money('invoice_value_minor'),
  invoiceCurrency: text('invoice_currency'),
  paymentTerms: text('payment_terms'),
  cargoReadyDate: ts('cargo_ready_date'),
  etd: ts('etd'),
  eta: ts('eta'),
  vesselOrFlight: text('vessel_or_flight'),
  voyageNo: text('voyage_no'),
  bookingNo: text('booking_no'),
  blNo: text('bl_no'),
  containerNos: textArr('container_nos'),
  vehicleNo: text('vehicle_no'),
  sbNo: text('sb_no'),
  sbDate: ts('sb_date'),
  leoDate: ts('leo_date'),
  notes: text('notes'),
  cancelReason: text('cancel_reason'),
  version: integer('version').notNull().default(1),
  createdBy: text('created_by').notNull(),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: created(),
  updatedAt: updated(),
  deliveredAt: ts('delivered_at'),
  closedAt: ts('closed_at'),
}, (t) => [uniqueIndex('shp_ref_uq').on(t.ref), index('shp_exporter_idx').on(t.exporterOrgId, t.status)]);

/** Master Shipment Profile change history. */
export const shipmentHistory = pgTable('shipment_history', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  version: integer('version').notNull(),
  changes: jsonb('changes').$type<Record<string, [unknown, unknown]>>().notNull(),
  source: text('source').notNull(),
  actorUserId: text('actor_user_id'),
  actorOrgId: text('actor_org_id'),
  createdAt: created(),
}, (t) => [index('shp_hist_idx').on(t.shipmentId)]);

export const shipmentParties = pgTable('shipment_parties', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  orgId: text('org_id').notNull().references(() => organizations.id),
  role: text('role').notNull(),
  status: text('status').notNull().default('invited'),
  permissions: jsonb('permissions').$type<PartyPermissions>().notNull(),
  sourceQuoteId: text('source_quote_id'),
  invitedBy: text('invited_by'),
  message: text('message'),
  joinedAt: ts('joined_at'),
  endedAt: ts('ended_at'),
  endReason: text('end_reason'),
  replacedByPartyId: text('replaced_by_party_id'),
  createdAt: created(),
}, (t) => [index('parties_shp_idx').on(t.shipmentId), index('parties_org_idx').on(t.orgId, t.status)]);

export const milestones = pgTable('milestones', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  code: text('code').notNull(),
  label: text('label').notNull(),
  seq: integer('seq').notNull(),
  ownerRole: text('owner_role').notNull(),
  responsibility: text('responsibility').notNull().default('seller'),
  after: textArr('after_codes'),
  status: text('status').notNull().default('pending'),
  plannedAt: ts('planned_at'),
  actualAt: ts('actual_at'),
  location: text('location'),
  note: text('note'),
  blockedReason: text('blocked_reason'),
  isDeparture: boolean('is_departure').notNull().default(false),
  isArrival: boolean('is_arrival').notNull().default(false),
  isFinal: boolean('is_final').notNull().default(false),
  isBooking: boolean('is_booking').notNull().default(false),
  satisfiesCutoff: text('satisfies_cutoff'),
  updatedBy: text('updated_by'),
  updatedAt: updated(),
}, (t) => [uniqueIndex('ms_shp_code_uq').on(t.shipmentId, t.code), index('ms_status_idx').on(t.status, t.plannedAt)]);

export const cutoffs = pgTable('cutoffs', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  kind: text('kind').notNull(),
  dueAt: ts('due_at').notNull(),
  ownerRole: text('owner_role').notNull(),
  status: text('status').notNull().default('open'),
  metAt: ts('met_at'),
  source: text('source').notNull().default('default'), // default | carrier | manual
  note: text('note'),
  warnedHours: integer('warned_hours').array().notNull().default(sql`'{}'::integer[]`),
}, (t) => [uniqueIndex('cutoff_shp_kind_uq').on(t.shipmentId, t.kind)]);

export const tasks = pgTable('tasks', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  milestoneId: text('milestone_id'),
  title: text('title').notNull(),
  description: text('description'),
  assigneeOrgId: text('assignee_org_id').notNull().references(() => organizations.id),
  assigneeRole: text('assignee_role').notNull(),
  priority: text('priority').notNull().default('normal'),
  status: text('status').notNull().default('assigned'),
  dueAt: ts('due_at'),
  blockedReason: text('blocked_reason'),
  /** What the task is waiting for (task | query | info_request | document | milestone) – feeds the Deadlock Breaker. */
  blockedOnType: text('blocked_on_type'),
  blockedOnId: text('blocked_on_id'),
  declineReason: text('decline_reason'),
  createdBy: text('created_by').notNull(),
  createdByOrgId: text('created_by_org_id').notNull(),
  acceptedAt: ts('accepted_at'),
  startedAt: ts('started_at'),
  completedAt: ts('completed_at'),
  lastActivityAt: ts('last_activity_at').notNull().defaultNow().$defaultFn(() => new Date()),
  version: integer('version').notNull().default(1),
  createdAt: created(),
}, (t) => [index('tasks_shp_idx').on(t.shipmentId), index('tasks_assignee_idx').on(t.assigneeOrgId, t.status)]);

export const taskDependencies = pgTable('task_dependencies', {
  taskId: text('task_id').notNull().references(() => tasks.id),
  dependsOnTaskId: text('depends_on_task_id').notNull().references(() => tasks.id),
}, (t) => [primaryKey({ columns: [t.taskId, t.dependsOnTaskId] })]);

/** Promise Ledger: who committed to what, by when, and whether it was kept. */
export const promises = pgTable('promises', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  orgId: text('org_id').notNull().references(() => organizations.id),
  userId: text('user_id'),
  taskId: text('task_id'),
  milestoneId: text('milestone_id'),
  statement: text('statement').notNull(),
  dueAt: ts('due_at').notNull(),
  status: text('status').notNull().default('open'),
  source: text('source').notNull(), // task_accept | quote | cutoff | manual
  resolvedAt: ts('resolved_at'),
  createdAt: created(),
}, (t) => [index('promises_shp_idx').on(t.shipmentId), index('promises_open_idx').on(t.status, t.dueAt)]);

/** Verified Handover: both sides confirm quantity and condition. */
export const handovers = pgTable('handovers', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  milestoneId: text('milestone_id'),
  fromOrgId: text('from_org_id').notNull(),
  toOrgId: text('to_org_id').notNull(),
  location: text('location').notNull(),
  packages: integer('packages').notNull(),
  grossWeightKg: doublePrecision('gross_weight_kg'),
  sealNo: text('seal_no'),
  containerNo: text('container_no'),
  condition: text('condition').notNull(),
  notes: text('notes'),
  photoDocumentIds: textArr('photo_document_ids'),
  status: text('status').notNull().default('pending'),
  packagesReceived: integer('packages_received'),
  receivedCondition: text('received_condition'),
  receiverNote: text('receiver_note'),
  createdBy: text('created_by').notNull(),
  confirmedBy: text('confirmed_by'),
  confirmedAt: ts('confirmed_at'),
  createdAt: created(),
}, (t) => [index('handover_shp_idx').on(t.shipmentId)]);

export const exceptions = pgTable('exceptions', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  type: text('type').notNull(),
  severity: text('severity').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  ownerOrgId: text('owner_org_id'),
  status: text('status').notNull().default('open'),
  source: text('source').notNull(), // user | system
  dedupeKey: text('dedupe_key'),
  raisedByOrgId: text('raised_by_org_id'),
  raisedByUserId: text('raised_by_user_id'),
  related: jsonb('related').$type<Record<string, string>>(),
  escalationLevel: integer('escalation_level').notNull().default(0),
  createdAt: created(),
  updatedAt: updated(),
  resolvedAt: ts('resolved_at'),
}, (t) => [uniqueIndex('exc_dedupe_uq').on(t.dedupeKey), index('exc_shp_idx').on(t.shipmentId, t.status)]);

export const exceptionEvents = pgTable('exception_events', {
  id: text('id').primaryKey(),
  exceptionId: text('exception_id').notNull().references(() => exceptions.id),
  action: text('action').notNull(),
  note: text('note'),
  actorUserId: text('actor_user_id'),
  actorOrgId: text('actor_org_id'),
  createdAt: created(),
}, (t) => [index('exc_ev_idx').on(t.exceptionId)]);

// ───────────────────────────── documents ─────────────────────────────
export const documents = pgTable('documents', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  groupId: text('group_id').notNull(),
  version: integer('version').notNull().default(1),
  docType: text('doc_type').notNull(),
  title: text('title').notNull(),
  filename: text('filename').notNull(),
  mime: text('mime').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull(),
  uploadedByOrgId: text('uploaded_by_org_id').notNull(),
  uploadedByUserId: text('uploaded_by_user_id'),
  uploadSource: text('upload_source').notNull().default('ui'),
  status: text('status').notNull().default('uploaded'),
  reviewNote: text('review_note'),
  reviewedBy: text('reviewed_by'),
  reviewedAt: ts('reviewed_at'),
  visibility: text('visibility').notNull().default('all_parties'),
  visibleRoles: textArr('visible_roles'),
  visibleOrgIds: textArr('visible_org_ids'),
  scanStatus: text('scan_status').notNull().default('not_scanned'),
  extraction: jsonb('extraction').$type<{ mode: string; fields: Record<string, unknown>; confidence?: Record<string, number>; at: string } | null>(),
  extractionStatus: text('extraction_status').notNull().default('none'), // none | suggested | confirmed
  confirmedFields: jsonb('confirmed_fields').$type<Record<string, unknown> | null>(),
  confirmedBy: text('confirmed_by'),
  createdAt: created(),
}, (t) => [index('docs_shp_idx').on(t.shipmentId, t.docType), index('docs_group_idx').on(t.groupId)]);

export const documentRequirements = pgTable('document_requirements', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  docType: text('doc_type').notNull(),
  ownerRole: text('owner_role').notNull(),
  required: boolean('required').notNull().default(true),
  reason: text('reason').notNull(),
  neededBefore: text('needed_before'),
  source: text('source').notNull().default('rule'), // rule | user
  waived: boolean('waived').notNull().default(false),
  waivedReason: text('waived_reason'),
  updatedBy: text('updated_by'),
}, (t) => [uniqueIndex('docreq_shp_type_uq').on(t.shipmentId, t.docType)]);

/** Expiring no-login links: document download, task update (driver), buyer tracking. */
export const shareLinks = pgTable('share_links', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // document | task | buyer
  targetId: text('target_id').notNull(),
  shipmentId: text('shipment_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  label: text('label'),
  createdBy: text('created_by').notNull(),
  createdByOrgId: text('created_by_org_id').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  lastUsedAt: ts('last_used_at'),
  useCount: integer('use_count').notNull().default(0),
  createdAt: created(),
}, (t) => [uniqueIndex('links_hash_uq').on(t.tokenHash)]);

/** Information Gap Engine: one question per shipment+field, many askers, one answer. */
export const infoRequests = pgTable('info_requests', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  fieldKey: text('field_key').notNull(),
  question: text('question').notNull(),
  status: text('status').notNull().default('open'),
  answer: text('answer'),
  answeredBy: text('answered_by'),
  answeredAt: ts('answered_at'),
  sharedWithRoles: textArr('shared_with_roles'),
  createdAt: created(),
}, (t) => [index('info_shp_idx').on(t.shipmentId, t.fieldKey, t.status)]);

export const infoRequestAskers = pgTable('info_request_askers', {
  infoRequestId: text('info_request_id').notNull().references(() => infoRequests.id),
  orgId: text('org_id').notNull(),
  userId: text('user_id'),
  question: text('question').notNull(),
  askedAt: created(),
}, (t) => [primaryKey({ columns: [t.infoRequestId, t.orgId] })]);

// ───────────────────────────── communication ─────────────────────────────
export const conversations = pgTable('conversations', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // shipment | task | request | direct
  shipmentId: text('shipment_id'),
  taskId: text('task_id'),
  requestId: text('request_id'),
  title: text('title'),
  createdAt: created(),
  lastMessageAt: ts('last_message_at'),
}, (t) => [index('conv_shp_idx').on(t.shipmentId), index('conv_task_idx').on(t.taskId), index('conv_req_idx').on(t.requestId)]);

export const conversationMembers = pgTable('conversation_members', {
  conversationId: text('conversation_id').notNull().references(() => conversations.id),
  orgId: text('org_id').notNull(),
  lastReadAt: ts('last_read_at'),
}, (t) => [primaryKey({ columns: [t.conversationId, t.orgId] })]);

export const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().references(() => conversations.id),
  senderUserId: text('sender_user_id'),
  senderOrgId: text('sender_org_id'),
  senderLabel: text('sender_label'),
  kind: text('kind').notNull().default('text'), // text | system
  body: text('body').notNull(),
  clientId: text('client_id'),
  createdAt: created(),
}, (t) => [index('msg_conv_idx').on(t.conversationId, t.createdAt), uniqueIndex('msg_client_uq').on(t.conversationId, t.clientId)]);

export const queries = pgTable('queries', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  taskId: text('task_id'),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  raisedByOrgId: text('raised_by_org_id').notNull(),
  raisedByUserId: text('raised_by_user_id'),
  ownerOrgId: text('owner_org_id').notNull(),
  status: text('status').notNull().default('open'),
  dueAt: ts('due_at'),
  createdAt: created(),
  resolvedAt: ts('resolved_at'),
}, (t) => [index('queries_shp_idx').on(t.shipmentId, t.status), index('queries_owner_idx').on(t.ownerOrgId, t.status)]);

export const queryReplies = pgTable('query_replies', {
  id: text('id').primaryKey(),
  queryId: text('query_id').notNull().references(() => queries.id),
  orgId: text('org_id').notNull(),
  userId: text('user_id'),
  body: text('body').notNull(),
  createdAt: created(),
});

export const notifications = pgTable('notifications', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id),
  type: text('type').notNull(),
  severity: text('severity').notNull().default('info'),
  title: text('title').notNull(),
  body: text('body'),
  link: text('link'),
  shipmentId: text('shipment_id'),
  readAt: ts('read_at'),
  createdAt: created(),
}, (t) => [index('notif_user_idx').on(t.userId, t.readAt, t.createdAt)]);

/** Every outgoing email/SMS/WhatsApp. Without provider keys they stay here as the dev outbox. */
export const outbox = pgTable('outbox', {
  id: text('id').primaryKey(),
  channel: text('channel').notNull(),
  to: text('to').notNull(),
  subject: text('subject'),
  body: text('body').notNull(),
  status: text('status').notNull(), // dev_outbox | sent | failed | skipped
  provider: text('provider').notNull(),
  error: text('error'),
  userId: text('user_id'),
  createdAt: created(),
}, (t) => [index('outbox_created_idx').on(t.createdAt)]);

// ───────────────────────────── reviews, disputes, audit ─────────────────────────────
export const reviews = pgTable('reviews', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => shipments.id),
  fromOrgId: text('from_org_id').notNull(),
  toOrgId: text('to_org_id').notNull(),
  rating: integer('rating').notNull(),
  onTime: boolean('on_time').notNull(),
  comment: text('comment'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex('review_uq').on(t.shipmentId, t.fromOrgId, t.toOrgId), index('review_to_idx').on(t.toOrgId)]);

export const disputes = pgTable('disputes', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id'),
  raisedByOrgId: text('raised_by_org_id').notNull(),
  againstOrgId: text('against_org_id').notNull(),
  subject: text('subject').notNull(),
  description: text('description').notNull(),
  status: text('status').notNull().default('open'),
  resolution: text('resolution'),
  handledBy: text('handled_by'),
  createdAt: created(),
  updatedAt: updated(),
});

export const auditLog = pgTable('audit_log', {
  id: text('id').primaryKey(),
  at: created(),
  actorUserId: text('actor_user_id'),
  actorOrgId: text('actor_org_id'),
  actorLabel: text('actor_label'),
  source: text('source').notNull(), // ui | api | import | guest | system
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id'),
  shipmentId: text('shipment_id'),
  summary: text('summary'),
  data: jsonb('data').$type<Record<string, unknown>>(),
  ip: text('ip'),
}, (t) => [index('audit_shp_idx').on(t.shipmentId, t.at), index('audit_at_idx').on(t.at), index('audit_org_idx').on(t.actorOrgId, t.at)]);

// ───────────────────────────── jobs & integrations ─────────────────────────────
export const jobs = pgTable('jobs', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  status: text('status').notNull().default('queued'), // queued | running | done | failed | dead
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  runAt: ts('run_at').notNull().defaultNow().$defaultFn(() => new Date()),
  lockedAt: ts('locked_at'),
  lockedBy: text('locked_by'),
  lastError: text('last_error'),
  idempotencyKey: text('idempotency_key'),
  createdAt: created(),
  finishedAt: ts('finished_at'),
}, (t) => [index('jobs_ready_idx').on(t.status, t.runAt), uniqueIndex('jobs_idem_uq').on(t.idempotencyKey)]);

/** Keys for scheduler conditions already acted on (so a reminder fires once). */
export const schedulerMarks = pgTable('scheduler_marks', {
  key: text('key').primaryKey(),
  createdAt: created(),
});

export const apiKeys = pgTable('api_keys', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  keyHash: text('key_hash').notNull(),
  scopes: textArr('scopes'),
  createdBy: text('created_by').notNull(),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
  createdAt: created(),
}, (t) => [uniqueIndex('apikey_hash_uq').on(t.keyHash)]);

export const webhooks = pgTable('webhooks', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  url: text('url').notNull(),
  description: text('description'),
  events: textArr('events'),
  secret: text('secret').notNull(),
  active: boolean('active').notNull().default(true),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  createdAt: created(),
});

export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: text('id').primaryKey(),
  webhookId: text('webhook_id').notNull().references(() => webhooks.id),
  eventId: text('event_id').notNull(),
  event: text('event').notNull(),
  payload: jsonb('payload').$type<unknown>().notNull(),
  status: text('status').notNull().default('pending'), // pending | delivered | failed | dead
  attempts: integer('attempts').notNull().default(0),
  responseStatus: integer('response_status'),
  error: text('error'),
  createdAt: created(),
  deliveredAt: ts('delivered_at'),
}, (t) => [uniqueIndex('wh_delivery_uq').on(t.webhookId, t.eventId), index('wh_status_idx').on(t.status)]);

/** Idempotency for API POSTs (Idempotency-Key header) and inbound events (carrier webhooks). */
export const idempotencyKeys = pgTable('idempotency_keys', {
  key: text('key').primaryKey(), // scope:orgOrUser:key
  status: integer('status').notNull(),
  response: jsonb('response').$type<unknown>(),
  createdAt: created(),
});

export const imports = pgTable('imports', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  kind: text('kind').notNull(), // shipments | milestones
  filename: text('filename').notNull(),
  storageKey: text('storage_key').notNull(),
  headers: textArr('headers'),
  suggestedMapping: jsonb('suggested_mapping').$type<Record<string, string | null>>(),
  mapping: jsonb('mapping').$type<Record<string, string | null>>(),
  status: text('status').notNull().default('uploaded'), // uploaded | previewed | completed | failed
  totalRows: integer('total_rows').notNull().default(0),
  summary: jsonb('summary').$type<Record<string, unknown>>(),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
});

export const counters = pgTable('counters', {
  name: text('name').primaryKey(),
  value: integer('value').notNull().default(0),
});


// ═════════════════════════════ Shipment Control Room (exporter ↔ customs broker) ═════════════════════════════
// Separate from the marketplace `shipments` table: a control-room shipment can be a draft with most
// fields unknown, and creates no plans, cutoffs or document checklists by itself.

export const exportShipments = pgTable('export_shipments', {
  id: text('id').primaryKey(),
  ref: text('ref').notNull(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  status: text('status').notNull().default('draft'), // draft | active | completed | cancelled
  poRef: text('po_ref'),
  mode: text('mode'), // sea | air | road | other
  originCountry: text('origin_country').notNull().default('India'),
  destCountry: text('dest_country'),
  dispatchPlace: text('dispatch_place'),
  loadingPort: text('loading_port'),
  destPort: text('dest_port'),
  cargoReadyDate: text('cargo_ready_date'), // YYYY-MM-DD as entered (a calendar date, not an instant)
  targetShipDate: text('target_ship_date'),
  goodsDescription: text('goods_description'),
  hsCode: text('hs_code'),
  hsNeedsConfirmation: boolean('hs_needs_confirmation').notNull().default(false),
  quantity: doublePrecision('quantity'),
  quantityUnit: text('quantity_unit'),
  packages: integer('packages'),
  packageType: text('package_type'),
  grossWeightKg: doublePrecision('gross_weight_kg'),
  netWeightKg: doublePrecision('net_weight_kg'),
  dimensions: text('dimensions'),
  volumeCbm: doublePrecision('volume_cbm'),
  currency: text('currency'),
  valueMinor: money('value_minor'),
  invoiceNo: text('invoice_no'),
  invoiceDate: text('invoice_date'),
  goodsOriginCountry: text('goods_origin_country'),
  incoterm: text('incoterm'),
  incotermPlace: text('incoterm_place'),
  otherTerms: text('other_terms'),
  version: integer('version').notNull().default(1),
  createdBy: text('created_by').notNull(),
  activatedAt: ts('activated_at'),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [uniqueIndex('xshp_ref_uq').on(t.ref), index('xshp_org_idx').on(t.orgId, t.status)]);

/** Every change to shipment information after creation; the original values are kept. */
export const exportShipmentRevisions = pgTable('export_shipment_revisions', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  version: integer('version').notNull(),
  changes: jsonb('changes').$type<Record<string, [unknown, unknown]>>().notNull(),
  actorName: text('actor_name').notNull(),
  actorUserId: text('actor_user_id'),
  brokerReviewNeeded: boolean('broker_review_needed').notNull().default(false),
  brokerAcknowledgedAt: ts('broker_acknowledged_at'),
  brokerAcknowledgedBy: text('broker_acknowledged_by'),
  createdAt: created(),
}, (t) => [index('xrev_shp_idx').on(t.shipmentId, t.version)]);

export const crDocuments = pgTable('cr_documents', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  groupId: text('group_id').notNull(),
  version: integer('version').notNull().default(1),
  docType: text('doc_type').notNull(),
  title: text('title').notNull(),
  filename: text('filename').notNull(),
  mime: text('mime').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull(),
  uploaderType: text('uploader_type').notNull(), // exporter | broker
  uploaderId: text('uploader_id').notNull(), // user id or broker assignment id
  uploaderName: text('uploader_name').notNull(),
  sharedWithBroker: boolean('shared_with_broker').notNull().default(false),
  sharedWithTransporter: boolean('shared_with_transporter').notNull().default(false),
  sharedWithWarehouse: boolean('shared_with_warehouse').notNull().default(false),
  transportAssignmentId: text('transport_assignment_id'),
  warehouseAssignmentId: text('warehouse_assignment_id'),
  sharedWithForwarder: boolean('shared_with_forwarder').notNull().default(false),
  forwarderAssignmentId: text('forwarder_assignment_id'),
  status: text('status').notNull().default('uploaded'), // uploaded | awaiting_review | reviewed | correction_requested | accepted | superseded
  statusNote: text('status_note'),
  statusBy: text('status_by'),
  statusAt: ts('status_at'),
  supersededById: text('superseded_by_id'),
  scanStatus: text('scan_status').notNull().default('not_scanned'),
  createdAt: created(),
}, (t) => [index('crdoc_shp_idx').on(t.shipmentId), index('crdoc_group_idx').on(t.groupId)]);

export const brokerAssignments = pgTable('broker_assignments', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  businessName: text('business_name').notNull(),
  licenceRaw: text('licence_raw').notNull(),
  licenceNorm: text('licence_norm').notNull(),
  contactName: text('contact_name').notNull(),
  email: text('email').notNull(),
  mobile: text('mobile'),
  station: text('station'),
  registryOutcome: text('registry_outcome').notNull(), // matched | adverse | no_match | stale | not_populated
  registryBrokerId: text('registry_broker_id'),
  registrySnapshot: jsonb('registry_snapshot').$type<Record<string, unknown>>(),
  status: text('status').notNull().default('active'), // active | revoked
  createdBy: text('created_by').notNull(),
  createdAt: created(),
  revokedAt: ts('revoked_at'),
  revokedBy: text('revoked_by'),
  revokeReason: text('revoke_reason'),
}, (t) => [index('bassign_shp_idx').on(t.shipmentId), uniqueIndex('bassign_one_active_uq').on(t.shipmentId).where(sql`status = 'active'`)]);

export const brokerInvitations = pgTable('broker_invitations', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => brokerAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  tokenHash: text('token_hash').notNull(),
  email: text('email').notNull(),
  role: text('role').notNull().default('customs_broker'),
  permissions: jsonb('permissions').$type<string[]>().notNull(),
  expiresAt: ts('expires_at').notNull(),
  delivery: text('delivery').notNull(), // email_sent | email_failed | dev_outbox | link_copied
  createdBy: text('created_by').notNull(),
  createdAt: created(),
  firstOpenedAt: ts('first_opened_at'),
  acceptedAt: ts('accepted_at'),
  revokedAt: ts('revoked_at'),
  otpHash: text('otp_hash'),
  otpExpiresAt: ts('otp_expires_at'),
  otpAttempts: integer('otp_attempts').notNull().default(0),
  otpSentAt: ts('otp_sent_at'),
}, (t) => [uniqueIndex('binv_token_uq').on(t.tokenHash), index('binv_assign_idx').on(t.assignmentId)]);

export const brokerSessions = pgTable('broker_sessions', {
  id: text('id').primaryKey(),
  invitationId: text('invitation_id').notNull().references(() => brokerInvitations.id),
  assignmentId: text('assignment_id').notNull().references(() => brokerAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  tokenHash: text('token_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  lastSeenAt: ts('last_seen_at'),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: created(),
}, (t) => [uniqueIndex('bsess_token_uq').on(t.tokenHash)]);

export const customsMilestones = pgTable('customs_milestones', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  type: text('type').notNull(), // doc_review | sb_filing | assessment | examination | leo
  status: text('status').notNull(),
  reference: text('reference'),
  eventDate: text('event_date'),
  remarks: text('remarks'),
  evidenceDocId: text('evidence_doc_id'),
  evidenceException: text('evidence_exception'),
  source: text('source'), // broker_reported | broker_document
  updatedByName: text('updated_by_name'),
  updatedAt: ts('updated_at'),
  version: integer('version').notNull().default(1),
}, (t) => [uniqueIndex('cms_shp_type_uq').on(t.shipmentId, t.type)]);

export const customsRequests = pgTable('customs_requests', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  assignmentId: text('assignment_id').notNull().references(() => brokerAssignments.id),
  kind: text('kind').notNull(), // info_request | customs_query
  category: text('category').notNull(),
  title: text('title').notNull(),
  details: text('details').notNull(),
  requiredAction: text('required_action'),
  dateReceived: text('date_received'),
  responseDeadline: text('response_deadline'),
  attachmentDocId: text('attachment_doc_id'),
  status: text('status').notNull().default('open'), // open | responded | broker_reviewing | resolved
  createdByName: text('created_by_name').notNull(),
  createdAt: created(),
  updatedAt: updated(),
  resolvedAt: ts('resolved_at'),
  resolution: text('resolution'),
}, (t) => [index('creq_shp_idx').on(t.shipmentId, t.status)]);

export const customsRequestMessages = pgTable('customs_request_messages', {
  id: text('id').primaryKey(),
  requestId: text('request_id').notNull().references(() => customsRequests.id),
  authorType: text('author_type').notNull(), // exporter | broker
  authorName: text('author_name').notNull(),
  body: text('body').notNull(),
  documentId: text('document_id'),
  createdAt: created(),
}, (t) => [index('creqmsg_req_idx').on(t.requestId)]);

/** Append-only shipment timeline. A database trigger rejects UPDATE and DELETE (see migration 0001). */
export const shipmentEvents = pgTable('shipment_events', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  at: created(),
  occurredAt: ts('occurred_at'),
  actorType: text('actor_type').notNull(), // exporter | broker | system
  actorId: text('actor_id'),
  actorName: text('actor_name').notNull(),
  actorRole: text('actor_role').notNull(),
  eventType: text('event_type').notNull(),
  summary: text('summary').notNull(),
  prevValue: jsonb('prev_value'),
  newValue: jsonb('new_value'),
  source: text('source').notNull(), // exporter_entered | broker_reported | broker_document | system
  documentId: text('document_id'),
  remarks: text('remarks'),
  exporterActionRequired: boolean('exporter_action_required').notNull().default(false),
  brokerActionRequired: boolean('broker_action_required').notNull().default(false),
}, (t) => [index('sev_shp_idx').on(t.shipmentId, t.at)]);

// ── Customs Broker registry (snapshots of official public notices) ──
export const registrySources = pgTable('registry_sources', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // notice_index_page | notice_document
  url: text('url').notNull(),
  title: text('title').notNull(),
  commissionerate: text('commissionerate').notNull(),
  publishedDate: text('published_date'),
  retrievedAt: ts('retrieved_at').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key'),
  importStatus: text('import_status').notNull(), // parsed | partially_parsed | failed
  reviewStatus: text('review_status').notNull().default('not_reviewed'), // not_reviewed | reviewed
  notes: text('notes'),
  createdAt: created(),
}, (t) => [index('regsrc_url_idx').on(t.url)]);

export const registryBrokers = pgTable('registry_brokers', {
  id: text('id').primaryKey(),
  licenceRaw: text('licence_raw').notNull(),
  licenceNorm: text('licence_norm').notNull(),
  name: text('name'),
  commissionerate: text('commissionerate').notNull(),
  firstSourceId: text('first_source_id').notNull(),
  lastImportedAt: ts('last_imported_at').notNull(),
  reviewStatus: text('review_status').notNull().default('auto_extracted'), // auto_extracted | confirmed | rejected
}, (t) => [uniqueIndex('regbrk_lic_uq').on(t.licenceNorm, t.commissionerate)]);

export const registryEvents = pgTable('registry_events', {
  id: text('id').primaryKey(),
  brokerId: text('broker_id'),
  licenceNorm: text('licence_norm'),
  brokerNameRaw: text('broker_name_raw'),
  eventType: text('event_type').notNull(),
  eventDate: text('event_date'),
  noticeNo: text('notice_no'),
  subject: text('subject').notNull(),
  documentUrl: text('document_url'),
  indexSourceId: text('index_source_id').notNull(),
  commissionerate: text('commissionerate').notNull(),
  reviewStatus: text('review_status').notNull().default('auto_extracted'),
  extractionNote: text('extraction_note'),
  createdAt: created(),
}, (t) => [index('regev_lic_idx').on(t.licenceNorm), uniqueIndex('regev_notice_uq').on(t.commissionerate, t.subject, t.eventDate)]);

// ══════════════════════ Road transporter (Milestone 3) ══════════════════════
/** Extra business details for a transporter organisation (organizations.kind = provider, category transporter). All self-declared. */
export const transporterProfiles = pgTable('transporter_profiles', {
  orgId: text('org_id').primaryKey().references(() => organizations.id),
  tradingName: text('trading_name'),
  businessType: text('business_type'),
  pincode: text('pincode'),
  registrationDetails: text('registration_details'),
  operatingRegions: text('operating_regions'),
  services: text('services'),
  vehicleCategories: text('vehicle_categories'),
  cargoCategories: text('cargo_categories'),
  operatingHours: text('operating_hours'),
  emergencyContact: text('emergency_contact'),
  updatedAt: updated(),
});

export const transporterFleet = pgTable('transporter_fleet', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  category: text('category').notNull(),
  bodyType: text('body_type'),
  capacity: text('capacity'),
  regNo: text('reg_no'),
  ownership: text('ownership').notNull(), // owned | third_party
  availability: text('availability').notNull().default('available'),
  region: text('region'),
  temperatureControlled: boolean('temperature_controlled').notNull().default(false),
  specialHandling: text('special_handling'),
  createdAt: created(),
}, (t) => [index('tfleet_org_idx').on(t.orgId)]);

export const transportAssignments = pgTable('transport_assignments', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  exporterOrgId: text('exporter_org_id').notNull().references(() => organizations.id),
  transporterOrgId: text('transporter_org_id').references(() => organizations.id), // set when a transporter account redeems the invitation
  status: text('status').notNull().default('invited'),
  businessName: text('business_name').notNull(),
  contactName: text('contact_name').notNull(),
  email: text('email').notNull(),
  mobile: text('mobile'),
  pickupAddress: text('pickup_address').notNull(),
  deliveryLocation: text('delivery_location').notNull(),
  pickupDate: text('pickup_date'),
  pickupWindow: text('pickup_window'),
  expectedDeliveryDate: text('expected_delivery_date'),
  handlingInstructions: text('handling_instructions'),
  vehicleRequirements: text('vehicle_requirements'),
  specialInstructions: text('special_instructions'),
  responseDeadline: text('response_deadline'),
  shareWithBroker: boolean('share_with_broker').notNull().default(false),
  responseNote: text('response_note'),
  respondedByName: text('responded_by_name'),
  respondedAt: ts('responded_at'),
  closedReason: text('closed_reason'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
  updatedAt: updated(),
  version: integer('version').notNull().default(1),
}, (t) => [
  index('tasg_shp_idx').on(t.shipmentId),
  index('tasg_torg_idx').on(t.transporterOrgId, t.status),
  uniqueIndex('tasg_one_active_uq').on(t.shipmentId).where(sql`status in ('invited','awaiting_response','accepted')`),
]);

export const transportInvitations = pgTable('transport_invitations', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  tokenHash: text('token_hash').notNull(),
  email: text('email').notNull(),
  expiresAt: ts('expires_at').notNull(),
  delivery: text('delivery').notNull().default('pending'),
  redeemedAt: ts('redeemed_at'),
  redeemedBy: text('redeemed_by'),
  revokedAt: ts('revoked_at'),
  createdAt: created(),
  firstOpenedAt: ts('first_opened_at'),
  otpHash: text('otp_hash'),
  otpExpiresAt: ts('otp_expires_at'),
  otpAttempts: integer('otp_attempts').notNull().default(0),
  otpSentAt: ts('otp_sent_at'),
}, (t) => [uniqueIndex('tinv_hash_uq').on(t.tokenHash), index('tinv_asg_idx').on(t.assignmentId)]);

/** Restricted transporter session (cookie), created after the emailed code is verified; bound to one assignment. */
export const transportSessions = pgTable('transport_sessions', {
  id: text('id').primaryKey(),
  invitationId: text('invitation_id').notNull().references(() => transportInvitations.id),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  tokenHash: text('token_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  lastSeenAt: ts('last_seen_at'),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: created(),
}, (t) => [uniqueIndex('tsess_token_uq').on(t.tokenHash)]);

export const transportSchedules = pgTable('transport_schedules', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  pickupDate: text('pickup_date').notNull(),
  timeWindow: text('time_window').notNull(),
  address: text('address').notNull(),
  contactName: text('contact_name'),
  contactPhone: text('contact_phone'),
  instructions: text('instructions'),
  loadingDuration: text('loading_duration'),
  status: text('status').notNull().default('proposed'), // proposed | confirmed | change_requested | superseded
  proposedByName: text('proposed_by_name').notNull(),
  responseNote: text('response_note'),
  respondedByName: text('responded_by_name'),
  respondedAt: ts('responded_at'),
  createdAt: created(),
}, (t) => [index('tsch_asg_idx').on(t.assignmentId)]);

export const transportVehicles = pgTable('transport_vehicles', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  regNo: text('reg_no').notNull(),
  vehicleType: text('vehicle_type'),
  category: text('category').notNull(),
  capacity: text('capacity'),
  ownership: text('ownership').notNull(),
  driverName: text('driver_name').notNull(),
  driverPhone: text('driver_phone').notNull(),
  driverLicence: text('driver_licence'),
  plannedDate: text('planned_date'),
  plannedRoute: text('planned_route'),
  changeReason: text('change_reason'),
  replacedAt: ts('replaced_at'),
  createdByName: text('created_by_name').notNull(),
  createdAt: created(),
}, (t) => [index('tveh_asg_idx').on(t.assignmentId)]);

/** Reported milestones. Rows are never edited: a correction is a new row pointing at the one it corrects. */
export const transportMilestones = pgTable('transport_milestones', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  type: text('type').notNull(),
  occurredAt: ts('occurred_at').notNull(),
  recordedAt: created(),
  location: text('location'),
  remarks: text('remarks'),
  packages: integer('packages'),
  condition: text('condition'),
  documentId: text('document_id'),
  source: text('source').notNull(), // transporter_reported | transporter_evidence
  correctsId: text('corrects_id'),
  correctionReason: text('correction_reason'),
  recordedByName: text('recorded_by_name').notNull(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  accuracyM: integer('accuracy_m'),
  locationSource: text('location_source'), // device | user — never treated as GPS verification
  locationCapturedAt: ts('location_captured_at'),
}, (t) => [index('tms_asg_idx').on(t.assignmentId)]);

export const transportHandovers = pgTable('transport_handovers', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  receiverName: text('receiver_name').notNull(),
  receiverOrg: text('receiver_org'),
  location: text('location').notNull(),
  handedAt: ts('handed_at').notNull(),
  packages: integer('packages'),
  condition: text('condition'),
  remarks: text('remarks'),
  documentId: text('document_id'),
  recordedByName: text('recorded_by_name').notNull(),
  ackStatus: text('ack_status').notNull().default('awaiting'), // awaiting | acknowledged | disputed | resolved
  ackByName: text('ack_by_name'),
  ackAt: ts('ack_at'),
  ackNote: text('ack_note'),
  createdAt: created(),
}, (t) => [index('thand_asg_idx').on(t.assignmentId)]);

export const transportIssues = pgTable('transport_issues', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  category: text('category').notNull(),
  description: text('description').notNull(),
  severity: text('severity').notNull().default('medium'),
  impact: text('impact'),
  proposedResolution: text('proposed_resolution'),
  documentId: text('document_id'),
  status: text('status').notNull().default('open'),
  reportedByType: text('reported_by_type').notNull(), // exporter | transporter
  reportedByName: text('reported_by_name').notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [index('tiss_asg_idx').on(t.assignmentId)]);

export const transportMessages = pgTable('transport_messages', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => transportAssignments.id),
  issueId: text('issue_id'),
  kind: text('kind').notNull().default('message'), // message | clarification | status
  authorType: text('author_type').notNull(),
  authorName: text('author_name').notNull(),
  body: text('body').notNull(),
  createdAt: created(),
}, (t) => [index('tmsg_asg_idx').on(t.assignmentId)]);

// ── Warehouse / CFS Partner Workspace ────────────────────────────────────

export const warehouseAssignments = pgTable('warehouse_assignments', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  exporterOrgId: text('exporter_org_id').notNull().references(() => organizations.id),
  status: text('status').notNull().default('invited'), // invited | awaiting_response | accepted | rejected | withdrawn | expired | cancelled | completed
  facilityName: text('facility_name').notNull(),
  contactName: text('contact_name').notNull(),
  email: text('email').notNull(),
  mobile: text('mobile'),
  facilityAddress: text('facility_address').notNull(),
  expectedArrivalDate: text('expected_arrival_date'),
  expectedPackages: integer('expected_packages'),
  responsibility: text('responsibility').notNull().default('both'), // staging | stuffing | both | receiving_only
  stuffingLocation: text('stuffing_location').notNull().default('cfs'), // cfs | factory | not_applicable
  handlingInstructions: text('handling_instructions'),
  responseNote: text('response_note'),
  respondedByName: text('responded_by_name'),
  respondedAt: ts('responded_at'),
  closedReason: text('closed_reason'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [index('wasg_shp_idx').on(t.shipmentId), index('wasg_org_idx').on(t.exporterOrgId)]);

export const warehouseInvitations = pgTable('warehouse_invitations', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => warehouseAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull(),
  delivery: text('delivery').notNull(), // email_sent | email_failed | dev_outbox | link_copied
  expiresAt: ts('expires_at').notNull(),
  firstOpenedAt: ts('first_opened_at'),
  otpHash: text('otp_hash'),
  otpExpiresAt: ts('otp_expires_at'),
  otpAttempts: integer('otp_attempts').notNull().default(0),
  otpSentAt: ts('otp_sent_at'),
  firstAcceptedAt: ts('first_accepted_at'),
  revokedAt: ts('revoked_at'),
  linkSharedAt: ts('link_shared_at'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex('winv_token_uq').on(t.tokenHash), index('winv_asg_idx').on(t.assignmentId)]);

export const warehouseSessions = pgTable('warehouse_sessions', {
  id: text('id').primaryKey(),
  invitationId: text('invitation_id').notNull().references(() => warehouseInvitations.id),
  assignmentId: text('assignment_id').notNull().references(() => warehouseAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  tokenHash: text('token_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  lastSeenAt: ts('last_seen_at'),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: created(),
}, (t) => [uniqueIndex('wsess_token_uq').on(t.tokenHash)]);

export const warehouseMilestones = pgTable('warehouse_milestones', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => warehouseAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  type: text('type').notNull(),
  occurredAt: ts('occurred_at').notNull(),
  recordedAt: created(),
  packagesConfirmed: integer('packages_confirmed'),
  discrepancyCount: integer('discrepancy_count'),
  condition: text('condition'),
  containerNo: text('container_no'),
  sealNo: text('seal_no'),
  remarks: text('remarks'),
  documentId: text('document_id'),
  idempotencyKey: text('idempotency_key'),
  source: text('source').notNull(), // warehouse_reported | warehouse_evidence
  recordedByName: text('recorded_by_name').notNull(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  accuracyM: integer('accuracy_m'),
  locationSource: text('location_source'), // device | user — never treated as GPS verification
  locationCapturedAt: ts('location_captured_at'),
}, (t) => [index('wms_asg_idx').on(t.assignmentId)]);

export const warehouseHandovers = pgTable('warehouse_handovers', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => warehouseAssignments.id),
  receiverName: text('receiver_name').notNull(),
  receiverOrg: text('receiver_org'),
  handedAt: ts('handed_at').notNull(),
  packages: integer('packages'),
  condition: text('condition'),
  containerNo: text('container_no'),
  sealNo: text('seal_no'),
  remarks: text('remarks'),
  documentId: text('document_id'),
  recordedByName: text('recorded_by_name').notNull(),
  ackStatus: text('ack_status').notNull().default('awaiting'), // awaiting | acknowledged | disputed | resolved
  ackByName: text('ack_by_name'),
  ackAt: ts('ack_at'),
  ackNote: text('ack_note'),
  createdAt: created(),
}, (t) => [index('whand_asg_idx').on(t.assignmentId)]);

export const warehouseMessages = pgTable('warehouse_messages', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => warehouseAssignments.id),
  kind: text('kind').notNull().default('message'), // message | clarification
  authorType: text('author_type').notNull(),
  authorName: text('author_name').notNull(),
  body: text('body').notNull(),
  createdAt: created(),
}, (t) => [index('wmsg_asg_idx').on(t.assignmentId)]);

// ── Freight Forwarder / Carrier Partner Workspace ────────────────────────

export const forwarderAssignments = pgTable('forwarder_assignments', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  exporterOrgId: text('exporter_org_id').notNull(),
  status: text('status').notNull().default('invited'),
  companyName: text('company_name').notNull(),
  contactName: text('contact_name').notNull(),
  email: text('email').notNull(),
  mobile: text('mobile'),
  role: text('role').notNull(), // forwarder | carrier | forwarder_and_carrier
  scope: jsonb('scope').$type<string[]>().notNull(),
  carrierName: text('carrier_name'),
  bookingInstructions: text('booking_instructions'),
  responseNote: text('response_note'),
  respondedByName: text('responded_by_name'),
  respondedAt: ts('responded_at'),
  closedReason: text('closed_reason'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
  updatedAt: ts('updated_at').notNull().defaultNow().$defaultFn(() => new Date()),
}, (t) => [
  index('fasg_ship_idx').on(t.shipmentId),
  uniqueIndex('fasg_one_active_uq').on(t.shipmentId).where(sql`status in ('invited','awaiting_response','accepted')`),
]);

export const forwarderInvitations = pgTable('forwarder_invitations', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => forwarderAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull(),
  delivery: text('delivery').notNull(),
  expiresAt: ts('expires_at').notNull(),
  firstOpenedAt: ts('first_opened_at'),
  otpHash: text('otp_hash'),
  otpExpiresAt: ts('otp_expires_at'),
  otpAttempts: integer('otp_attempts').notNull().default(0),
  otpSentAt: ts('otp_sent_at'),
  firstAcceptedAt: ts('first_accepted_at'),
  revokedAt: ts('revoked_at'),
  linkSharedAt: ts('link_shared_at'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex('finv_token_uq').on(t.tokenHash), index('finv_asg_idx').on(t.assignmentId)]);

export const forwarderSessions = pgTable('forwarder_sessions', {
  id: text('id').primaryKey(),
  invitationId: text('invitation_id').notNull().references(() => forwarderInvitations.id),
  assignmentId: text('assignment_id').notNull().references(() => forwarderAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  tokenHash: text('token_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  lastSeenAt: ts('last_seen_at'),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: created(),
}, (t) => [uniqueIndex('fsess_token_uq').on(t.tokenHash)]);

/** Append-only booking versions: a change is a new row that supersedes the previous one. */
export const forwarderBookings = pgTable('forwarder_bookings', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => forwarderAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  version: integer('version').notNull(),
  bookingRef: text('booking_ref').notNull(),
  carrierName: text('carrier_name'),
  vesselName: text('vessel_name'),
  voyageNo: text('voyage_no'),
  flightNo: text('flight_no'),
  portOfLoading: text('port_of_loading'),
  portOfDischarge: text('port_of_discharge'),
  etd: text('etd'),
  eta: text('eta'),
  cutoffAt: text('cutoff_at'),
  containerInfo: text('container_info'),
  remarks: text('remarks'),
  changeReason: text('change_reason'),
  recordedByName: text('recorded_by_name').notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex('fbook_ver_uq').on(t.assignmentId, t.version)]);

export const forwarderMilestones = pgTable('forwarder_milestones', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => forwarderAssignments.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  type: text('type').notNull(),
  occurredAt: ts('occurred_at').notNull(),
  recordedAt: created(),
  location: text('location'),
  remarks: text('remarks'),
  documentId: text('document_id'),
  idempotencyKey: text('idempotency_key'),
  source: text('source').notNull(), // forwarder_reported | forwarder_evidence
  recordedByName: text('recorded_by_name').notNull(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  accuracyM: integer('accuracy_m'),
  locationSource: text('location_source'), // device | user — never treated as GPS verification
  locationCapturedAt: ts('location_captured_at'),
}, (t) => [index('fms_asg_idx').on(t.assignmentId), uniqueIndex('fms_idem_uq').on(t.assignmentId, t.idempotencyKey)]);

export const forwarderMessages = pgTable('forwarder_messages', {
  id: text('id').primaryKey(),
  assignmentId: text('assignment_id').notNull().references(() => forwarderAssignments.id),
  kind: text('kind').notNull().default('message'),
  authorType: text('author_type').notNull(),
  authorName: text('author_name').notNull(),
  body: text('body').notNull(),
  createdAt: created(),
}, (t) => [index('fmsg_asg_idx').on(t.assignmentId)]);

// ── Importer read-only tracking ──────────────────────────────────────────

/** A read-only link for the overseas buyer. Separate from partner sessions; no operational access. */
export const trackingLinks = pgTable('tracking_links', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  exporterOrgId: text('exporter_org_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  importerName: text('importer_name'),
  share: jsonb('share').$type<Record<string, boolean>>().notNull(),
  documentIds: jsonb('document_ids').$type<string[]>().notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  lastViewedAt: ts('last_viewed_at'),
  viewCount: integer('view_count').notNull().default(0),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex('trk_token_uq').on(t.tokenHash), index('trk_ship_idx').on(t.shipmentId)]);

// ── External integrations ────────────────────────────────────────────────

/** A shipment reference the exporter asked us to follow with an external provider. */
export const integrationSubscriptions = pgTable('integration_subscriptions', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  orgId: text('org_id').notNull(),
  provider: text('provider').notNull(),
  referenceType: text('reference_type').notNull(),
  reference: text('reference').notNull(),
  status: text('status').notNull().default('active'), // active | paused | error
  lastSyncAt: ts('last_sync_at'),
  lastError: text('last_error'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex('isub_uq').on(t.shipmentId, t.provider, t.referenceType, t.reference)]);

/** Events received from external providers (pulled or pushed). Deduplicated by provider + external id. */
export const externalEvents = pgTable('external_events', {
  id: text('id').primaryKey(),
  subscriptionId: text('subscription_id').references(() => integrationSubscriptions.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  provider: text('provider').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  eventType: text('event_type').notNull(),
  description: text('description').notNull(),
  location: text('location'),
  occurredAt: ts('occurred_at'),
  payload: jsonb('payload'),
  receivedAt: created(),
}, (t) => [uniqueIndex('xev_dedupe_uq').on(t.provider, t.dedupeKey), index('xev_ship_idx').on(t.shipmentId)]);


// ── Trust, evidence & digital custody ────────────────────────────────────
/**
 * One physical transfer of cargo custody between two parties on a shipment.
 * Only the receiving party (or the exporter on behalf of a receiver who is not
 * on CargoSync) can move it out of `pending`. Every action is also written to
 * the append-only custody_actions table.
 */
export const custodyHandovers = pgTable('custody_handovers', {
  id: text('id').primaryKey(),
  ref: text('ref').notNull(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  fromType: text('from_type').notNull(), // exporter | transporter | warehouse | forwarder
  fromAssignmentId: text('from_assignment_id'),
  fromName: text('from_name').notNull(),
  toType: text('to_type').notNull(), // exporter | transporter | warehouse | forwarder | external
  toAssignmentId: text('to_assignment_id'),
  toName: text('to_name').notNull(),
  toOrg: text('to_org'),
  location: text('location'),
  handedAt: ts('handed_at').notNull(),
  packages: integer('packages'),
  packageType: text('package_type'),
  quantity: doublePrecision('quantity'),
  quantityUnit: text('quantity_unit'),
  vehicleRegNo: text('vehicle_reg_no'),
  containerNo: text('container_no'),
  sealNo: text('seal_no'),
  condition: text('condition'),
  remarks: text('remarks'),
  documentIds: text('document_ids').array().notNull().default(sql`'{}'::text[]`),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  accuracyM: integer('accuracy_m'),
  locationSource: text('location_source'), // device | user — never treated as GPS verification
  locationCapturedAt: ts('location_captured_at'),
  state: text('state').notNull().default('pending'),
  discrepancyStatus: text('discrepancy_status').notNull().default('none'), // none | open | resolved
  receivedPackages: integer('received_packages'),
  receivedQuantity: doublePrecision('received_quantity'),
  receivedCondition: text('received_condition'),
  receivedSealNo: text('received_seal_no'),
  decisionRemarks: text('decision_remarks'),
  decidedByType: text('decided_by_type'),
  decidedByName: text('decided_by_name'),
  decidedOnBehalf: boolean('decided_on_behalf').notNull().default(false),
  decidedAt: ts('decided_at'),
  resolutionOutcome: text('resolution_outcome'),
  resolutionRemarks: text('resolution_remarks'),
  resolvedByName: text('resolved_by_name'),
  resolvedAt: ts('resolved_at'),
  legacyTable: text('legacy_table'),
  legacyId: text('legacy_id'),
  version: integer('version').notNull().default(1),
  createdByName: text('created_by_name').notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [
  index('cho_ship_idx').on(t.shipmentId),
  index('cho_from_idx').on(t.fromAssignmentId),
  index('cho_to_idx').on(t.toAssignmentId),
  uniqueIndex('cho_ref_uq').on(t.ref),
  uniqueIndex('cho_legacy_uq').on(t.legacyTable, t.legacyId),
]);

/** Append-only history of every custody action (initiate, decide, respond, resolve, cancel). */
export const custodyActions = pgTable('custody_actions', {
  id: text('id').primaryKey(),
  handoverId: text('handover_id').notNull().references(() => custodyHandovers.id),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  actorType: text('actor_type').notNull(),
  actorId: text('actor_id'),
  actorName: text('actor_name').notNull(),
  onBehalf: boolean('on_behalf').notNull().default(false),
  action: text('action').notNull(),
  receivedPackages: integer('received_packages'),
  remarks: text('remarks'),
  documentIds: text('document_ids').array().notNull().default(sql`'{}'::text[]`),
  detail: jsonb('detail'),
  idempotencyKey: text('idempotency_key'),
  createdAt: created(),
}, (t) => [index('cact_ho_idx').on(t.handoverId), uniqueIndex('cact_idem_uq').on(t.handoverId, t.idempotencyKey)]);

/** Results of the deterministic consistency rules. Derived data: replaced on every evaluation. */
export const verificationChecks = pgTable('verification_checks', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  ruleId: text('rule_id').notNull(),
  outcome: text('outcome').notNull(),
  subjectType: text('subject_type').notNull(),
  subjectId: text('subject_id'),
  message: text('message').notNull(),
  detail: jsonb('detail'),
  evaluatedAt: ts('evaluated_at').notNull(),
}, (t) => [index('vchk_ship_idx').on(t.shipmentId)]);

/**
 * A partner-reported milestone matched against an event received from an
 * authenticated external provider feed. Only the server-side matcher writes
 * these; no API accepts them from a client.
 */
export const externalCorroborations = pgTable('external_corroborations', {
  id: text('id').primaryKey(),
  shipmentId: text('shipment_id').notNull().references(() => exportShipments.id),
  subjectTable: text('subject_table').notNull(),
  subjectId: text('subject_id').notNull(),
  externalEventId: text('external_event_id').notNull(),
  provider: text('provider').notNull(),
  outcome: text('outcome').notNull(), // consistent | conflicting
  detail: jsonb('detail'),
  checkedAt: created(),
}, (t) => [index('xcor_ship_idx').on(t.shipmentId), uniqueIndex('xcor_uq').on(t.subjectTable, t.subjectId, t.externalEventId)]);
