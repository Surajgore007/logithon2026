import { z } from 'zod';
import {
  API_SCOPES, CARGO_IDS, CATEGORY_IDS, CONTAINER_TYPES, CURRENCIES, DOC_TYPE_IDS, EXCEPTION_TYPE_IDS, INCOTERM_IDS,
  LANE_IDS, MODE_IDS, ORG_ROLES, PACKAGE_TYPES, SEVERITIES, WEBHOOK_EVENTS,
} from './vocab';

/** Request bodies shared by the API and the web forms. Error messages are written for end users. */

const trimmed = (max = 200) => z.string().trim().max(max);
const req = (label: string, max = 200) => z.string().trim().min(1, `${label} is required`).max(max);
const optText = (max = 2000) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const isoDate = z.iso.datetime({ offset: true }).or(z.iso.date()).transform((v) => (v.length === 10 ? `${v}T00:00:00.000Z` : v));
const optDate = isoDate.optional().nullable();
const email = z.email('Enter a valid email address').trim().toLowerCase().max(200);
export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200)
  .refine((p) => /[a-zA-Z]/.test(p) && /[0-9]/.test(p), 'Use letters and at least one number');
const money = z.number().int('Amount must be in minor units').min(0).max(9_000_000_000_000);
const roleId = z.enum([...CATEGORY_IDS, 'exporter'] as [string, ...string[]]);

// ---------- auth
export const registerSchema = z.object({
  orgKind: z.enum(['exporter', 'provider']),
  orgName: req('Company name'),
  name: req('Your name', 120),
  email,
  phone: trimmed(20).optional(),
  password: passwordSchema,
  city: req('City', 80),
  state: req('State', 80),
  categories: z.array(z.enum(CATEGORY_IDS)).default([]),
  consent: z.literal(true, { error: 'Please accept the privacy notice to continue' }),
  locale: z.enum(['en', 'hi', 'mr']).default('en'),
}).refine((v) => v.orgKind === 'exporter' || v.categories.length > 0, { path: ['categories'], message: 'Choose at least one service you offer' });
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({ email, password: z.string().min(1, 'Password is required').max(200) });
export const mfaVerifySchema = z.object({ mfaToken: z.string().min(10), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const mfaCodeSchema = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const tokenSchema = z.object({ token: z.string().min(10).max(200) });
export const forgotSchema = z.object({ email });
export const resetSchema = z.object({ token: z.string().min(10), password: passwordSchema });
export const acceptInviteSchema = z.object({ token: z.string().min(10), name: req('Your name', 120), password: passwordSchema, consent: z.literal(true, { error: 'Please accept the privacy notice' }) });

// ---------- organisations
export const orgProfileSchema = z.object({
  name: req('Company name').optional(),
  description: optText(2000),
  city: trimmed(80).optional(),
  state: trimmed(80).optional(),
  phone: trimmed(20).optional().nullable(),
  website: trimmed(200).optional().nullable(),
  contactEmail: email.optional().nullable(),
  categories: z.array(z.enum(CATEGORY_IDS)).optional(),
  modes: z.array(z.enum(MODE_IDS)).optional(),
  ports: z.array(trimmed(10)).optional(),
  statesCovered: z.array(trimmed(60)).optional(),
  tradeLanes: z.array(z.enum(LANE_IDS)).optional(),
  cargoTypes: z.array(z.enum(CARGO_IDS)).optional(),
  certifications: z.array(trimmed(40)).optional(),
  yearsInBusiness: z.number().int().min(0).max(150).optional().nullable(),
  fleetSize: z.number().int().min(0).max(100000).optional().nullable(),
  warehouseSqft: z.number().int().min(0).optional().nullable(),
  capacityStatus: z.enum(['available', 'limited', 'full']).optional(),
});
export const kycSchema = z.object({
  gstin: trimmed(15).optional().nullable(),
  pan: trimmed(10).optional().nullable(),
  iec: trimmed(10).optional().nullable(),
  chaLicence: trimmed(30).optional().nullable(),
});
export const teamInviteSchema = z.object({ email, name: trimmed(120).optional(), role: z.enum(ORG_ROLES).exclude(['owner']) });
export const partnerInviteSchema = z.object({
  email,
  companyName: req('Company name'),
  category: z.enum(CATEGORY_IDS),
  message: optText(1000),
  shipmentId: z.string().optional().nullable(),
});

// ---------- directory & matching
export const matchCriteriaSchema = z.object({
  category: z.enum(CATEGORY_IDS),
  mode: z.enum(MODE_IDS).optional().nullable(),
  originCity: trimmed(80).optional().nullable(),
  originState: trimmed(80).optional().nullable(),
  originPort: trimmed(10).optional().nullable(),
  destCountry: trimmed(80).optional().nullable(),
  tradeLane: z.enum(LANE_IDS).optional().nullable(),
  cargoType: z.enum(CARGO_IDS).optional().nullable(),
  verifiedOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
export type MatchCriteriaInput = z.infer<typeof matchCriteriaSchema>;
export const intentSchema = z.object({ text: req('Describe your shipment', 500) });

// ---------- shipments
export const containerSchema = z.object({ type: z.enum(CONTAINER_TYPES), count: z.number().int().min(1).max(200) });
const shipmentFields = {
  title: req('Title'),
  mode: z.enum(MODE_IDS),
  incoterm: z.enum(INCOTERM_IDS),
  buyerName: req('Buyer name'),
  buyerAddress: optText(500),
  buyerEmail: email.optional().nullable(),
  consigneeName: optText(200),
  consigneeAddress: optText(500),
  poNumber: optText(60),
  invoiceNo: optText(60),
  commodity: req('Commodity', 200),
  hsCode: z.string().trim().regex(/^\d{6,8}$/, 'HS code must be 6 or 8 digits').optional().nullable().or(z.literal('').transform(() => null)),
  cargoType: z.enum(CARGO_IDS).default('general'),
  hazardous: z.boolean().default(false),
  unNumber: z.string().trim().regex(/^(UN)?\d{4}$/i, 'UN number is 4 digits').optional().nullable().or(z.literal('').transform(() => null)),
  temperature: optText(40),
  originCity: req('Origin city', 80),
  originState: trimmed(80).optional().nullable(),
  pickupAddress: optText(500),
  originPort: req('Port of loading', 10),
  destCountry: req('Destination country', 80),
  destPort: optText(80),
  destCity: optText(80),
  packages: z.number().int().min(1).max(1_000_000).optional().nullable(),
  packageType: z.enum(PACKAGE_TYPES).optional().nullable(),
  grossWeightKg: z.number().min(0.1).max(10_000_000).optional().nullable(),
  netWeightKg: z.number().min(0).max(10_000_000).optional().nullable(),
  volumeCbm: z.number().min(0).max(100_000).optional().nullable(),
  containers: z.array(containerSchema).max(20).default([]),
  invoiceValueMinor: money.optional().nullable(),
  invoiceCurrency: z.enum(CURRENCIES).optional().nullable(),
  paymentTerms: optText(120),
  cargoReadyDate: optDate,
  etd: optDate,
  eta: optDate,
  notes: optText(4000),
};
export const shipmentCreateSchema = z.object(shipmentFields).superRefine((v, ctx) => {
  if (v.mode === 'sea_fcl' && v.containers.length === 0) ctx.addIssue({ code: 'custom', path: ['containers'], message: 'Add at least one container for a full-container shipment' });
  if (v.grossWeightKg != null && v.netWeightKg != null && v.netWeightKg > v.grossWeightKg) ctx.addIssue({ code: 'custom', path: ['netWeightKg'], message: 'Net weight cannot exceed gross weight' });
  if (v.etd && v.eta && v.eta < v.etd) ctx.addIssue({ code: 'custom', path: ['eta'], message: 'Arrival must be after departure' });
  if (v.invoiceValueMinor != null && !v.invoiceCurrency) ctx.addIssue({ code: 'custom', path: ['invoiceCurrency'], message: 'Choose the invoice currency' });
});
export type ShipmentCreateInput = z.infer<typeof shipmentCreateSchema>;
export const shipmentPatchSchema = z
  .object({
    ...Object.fromEntries(Object.entries(shipmentFields).map(([k, v]) => [k, (v as z.ZodType).optional()])),
    vesselOrFlight: optText(80),
    voyageNo: optText(40),
    bookingNo: optText(60),
    blNo: optText(60),
    containerNos: z.array(z.string().trim().regex(/^[A-Z]{4}\d{7}$/i, 'Container numbers look like ABCU1234567')).max(50).optional(),
    vehicleNo: optText(20),
    sbNo: optText(20),
    sbDate: optDate,
    leoDate: optDate,
  })
  .extend({ version: z.number().int().min(1, 'version is required') });
export type ShipmentPatchInput = z.infer<typeof shipmentPatchSchema>;

export const milestoneUpdateSchema = z.object({
  status: z.enum(['pending', 'in_progress', 'done', 'blocked', 'skipped']),
  actualAt: optDate,
  note: optText(1000),
  location: optText(120),
  reason: optText(500),
});
export const cutoffPatchSchema = z.object({ dueAt: isoDate, note: optText(300) });

export const addPartySchema = z.object({ orgId: z.string().min(1), role: z.enum(CATEGORY_IDS), message: optText(1000) });
export const respondPartySchema = z.object({ accept: z.boolean(), reason: optText(500) });
export const replacePartySchema = z.object({ newOrgId: z.string().min(1), reason: req('Reason', 500) });
export const removePartySchema = z.object({ reason: req('Reason', 500) });
export const partyPermissionsSchema = z.object({ viewCommercials: z.boolean().optional(), uploadDocuments: z.boolean().optional(), raiseQueries: z.boolean().optional() });

// ---------- tasks
export const taskCreateSchema = z.object({
  title: req('Title'),
  description: optText(2000),
  assigneeOrgId: z.string().min(1, 'Choose who should do this'),
  dueAt: optDate,
  milestoneId: z.string().optional().nullable(),
  dependsOn: z.array(z.string()).max(20).default([]),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
});
export const taskTransitionSchema = z.object({
  to: z.enum(['accepted', 'declined', 'in_progress', 'blocked', 'done', 'cancelled', 'assigned']),
  reason: optText(500),
  version: z.number().int().optional(),
});
export const promiseCreateSchema = z.object({ statement: req('What is promised', 300), dueAt: isoDate, orgId: z.string().optional() });

// ---------- handover
export const handoverCreateSchema = z.object({
  toOrgId: z.string().min(1, 'Who receives the cargo?'),
  milestoneId: z.string().optional().nullable(),
  location: req('Location', 200),
  packages: z.number().int().min(0).max(1_000_000),
  grossWeightKg: z.number().min(0).max(10_000_000).optional().nullable(),
  sealNo: optText(40),
  containerNo: optText(20),
  condition: z.enum(['good', 'damaged', 'partial']),
  notes: optText(1000),
  photoDocumentIds: z.array(z.string()).max(10).default([]),
});
export const handoverConfirmSchema = z.object({
  packagesReceived: z.number().int().min(0).max(1_000_000),
  condition: z.enum(['good', 'damaged', 'partial']),
  note: optText(1000),
});
export const handoverDisputeSchema = z.object({ note: req('Describe the problem', 1000) });

// ---------- documents
export const documentMetaSchema = z.object({
  docType: z.enum(DOC_TYPE_IDS),
  title: trimmed(200).optional(),
  visibility: z.enum(['all_parties', 'roles', 'orgs', 'private']).default('all_parties'),
  roles: z.array(roleId).default([]),
  orgIds: z.array(z.string()).default([]),
  replacesDocumentId: z.string().optional().nullable(),
});
export const documentReviewSchema = z.object({ decision: z.enum(['approved', 'rejected']), note: optText(1000) });
export const shareLinkSchema = z.object({ expiresInHours: z.number().int().min(1).max(24 * 30).default(72) });
export const extractionConfirmSchema = z.object({ fields: z.record(z.string(), z.union([z.string(), z.number(), z.null()])) });
export const requirementCreateSchema = z.object({ docType: z.enum(DOC_TYPE_IDS), owner: roleId, reason: req('Why is it needed?', 300) });
export const requirementPatchSchema = z.object({ waived: z.boolean(), reason: req('Reason', 300) });

export const INFO_FIELDS = [
  { key: 'consignee_address', label: 'Consignee address', profileField: 'consigneeAddress' },
  { key: 'buyer_address', label: 'Buyer address', profileField: 'buyerAddress' },
  { key: 'hs_code', label: 'HS code', profileField: 'hsCode' },
  { key: 'net_weight', label: 'Net weight', profileField: 'netWeightKg' },
  { key: 'gross_weight', label: 'Gross weight', profileField: 'grossWeightKg' },
  { key: 'packages', label: 'Number of packages', profileField: 'packages' },
  { key: 'invoice_value', label: 'Invoice value', profileField: null },
  { key: 'cargo_ready_date', label: 'Cargo ready date', profileField: 'cargoReadyDate' },
  { key: 'pickup_address', label: 'Pickup address', profileField: 'pickupAddress' },
  { key: 'un_number', label: 'UN number (DG)', profileField: 'unNumber' },
  { key: 'other', label: 'Other', profileField: null },
] as const;
export const infoRequestCreateSchema = z.object({
  fieldKey: z.enum(INFO_FIELDS.map((f) => f.key) as [string, ...string[]]),
  question: req('Question', 500),
});
export const infoRequestAnswerSchema = z.object({ answer: req('Answer', 2000), shareWithRoles: z.array(roleId).optional() });

// ---------- messaging
export const messageCreateSchema = z.object({ body: req('Message', 4000), clientId: z.string().max(64).optional() });
export const directConversationSchema = z.object({ orgId: z.string().min(1) });
export const queryCreateSchema = z.object({
  subject: req('Subject', 200),
  body: req('Details', 4000),
  ownerOrgId: z.string().min(1, 'Who should answer?'),
  taskId: z.string().optional().nullable(),
  dueAt: optDate,
});
export const queryReplySchema = z.object({ body: req('Reply', 4000) });

// ---------- exceptions
export const exceptionCreateSchema = z.object({
  shipmentId: z.string().min(1),
  type: z.enum(EXCEPTION_TYPE_IDS),
  severity: z.enum(SEVERITIES),
  title: req('Title'),
  description: optText(4000),
  ownerOrgId: z.string().optional().nullable(),
});
export const exceptionTransitionSchema = z.object({ to: z.enum(['acknowledged', 'resolved', 'open', 'closed']), note: optText(2000) });
export const exceptionNoteSchema = z.object({ note: req('Note', 2000) });
export const exceptionAssignSchema = z.object({ ownerOrgId: z.string().min(1) });

// ---------- RFQ
export const requestCreateSchema = z.object({
  category: z.enum(CATEGORY_IDS),
  title: req('Title'),
  details: optText(4000),
  shipmentId: z.string().optional().nullable(),
  mode: z.enum(MODE_IDS).optional().nullable(),
  cargoType: z.enum(CARGO_IDS).default('general'),
  commodity: optText(200),
  originCity: optText(80),
  originState: optText(80),
  originPort: optText(10),
  destCountry: optText(80),
  destPort: optText(80),
  incoterm: z.enum(INCOTERM_IDS).optional().nullable(),
  grossWeightKg: z.number().min(0).optional().nullable(),
  volumeCbm: z.number().min(0).optional().nullable(),
  packages: z.number().int().min(0).optional().nullable(),
  containers: z.array(containerSchema).default([]),
  hazardous: z.boolean().default(false),
  cargoReadyDate: optDate,
  quoteDeadline: isoDate,
  visibility: z.enum(['invited', 'open']).default('invited'),
  inviteOrgIds: z.array(z.string()).max(20).default([]),
});
export type RequestCreateInput = z.infer<typeof requestCreateSchema>;
export const quoteItemSchema = z.object({
  description: req('Description', 200),
  quantity: z.number().min(0.001).max(1_000_000).default(1),
  unit: trimmed(30).default('shipment'),
  unitPriceMinor: money,
});
export const quoteCreateSchema = z.object({
  currency: z.enum(CURRENCIES),
  validUntil: isoDate,
  transitDays: z.number().int().min(0).max(120).optional().nullable(),
  items: z.array(quoteItemSchema).min(1, 'Add at least one line item').max(50),
  inclusions: z.array(trimmed(200)).max(30).default([]),
  exclusions: z.array(trimmed(200)).max(30).default([]),
  notes: optText(2000),
});
export type QuoteCreateInput = z.infer<typeof quoteCreateSchema>;
export const reasonSchema = z.object({ reason: optText(500) });

// ---------- team builder
export const teamProposeSchema = z.object({ verifiedOnly: z.boolean().default(false), maxPerRole: z.number().int().min(1).max(5).default(3) });
export const teamSendSchema = z.object({
  members: z.array(z.object({ role: z.enum(CATEGORY_IDS), orgId: z.string().min(1) })).min(1, 'Pick at least one provider'),
  message: optText(2000),
  quoteDeadline: isoDate,
});

// ---------- reviews & disputes
export const reviewSchema = z.object({ orgId: z.string().min(1), rating: z.number().int().min(1).max(5), onTime: z.boolean(), comment: optText(1000) });
export const disputeCreateSchema = z.object({ againstOrgId: z.string().min(1), shipmentId: z.string().optional().nullable(), subject: req('Subject'), description: req('Description', 4000) });
export const disputeResolveSchema = z.object({ to: z.enum(['under_review', 'resolved', 'rejected']), resolution: optText(2000) });
export const kycDecisionSchema = z.object({ decision: z.enum(['approved', 'rejected']), note: optText(1000) });

// ---------- integrations
export const apiKeyCreateSchema = z.object({ name: req('Name', 80), scopes: z.array(z.enum(API_SCOPES)).min(1, 'Choose at least one permission') });
export const webhookCreateSchema = z.object({
  url: z.url('Enter a valid https URL').refine((u) => /^https?:\/\//.test(u), 'URL must start with http(s)://'),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'Choose at least one event'),
  description: optText(200),
});
export const importRunSchema = z.object({
  importId: z.string().min(1),
  mapping: z.record(z.string(), z.string().nullable()),
  dryRun: z.boolean().default(true),
});
export const guestLinkSchema = z.object({ expiresInHours: z.number().int().min(1).max(24 * 14).default(48), label: optText(80) });
export const guestUpdateSchema = z.object({
  action: z.enum(['accept', 'start', 'done', 'blocked', 'note']),
  note: optText(1000),
  location: optText(120),
  vehicleNo: optText(20),
});
export const trackingEventSchema = z.object({
  eventId: req('eventId', 100),
  shipmentRef: req('shipmentRef', 40),
  milestone: req('milestone', 40),
  occurredAt: isoDate,
  location: optText(120),
  source: optText(60),
});
export const notificationPrefsSchema = z.record(
  z.string(),
  z.object({ inApp: z.boolean(), email: z.boolean(), sms: z.boolean(), whatsapp: z.boolean() }),
);
