import { z } from 'zod';

/**
 * Shipment Control Room – shared vocabulary and validation for the exporter portal and the
 * Customs Broker workspace. Labels are written for a small-business owner, not a customs expert.
 */

export const CR_MODES = [
  { id: 'sea', label: 'Sea' },
  { id: 'air', label: 'Air' },
  { id: 'road', label: 'Road (land border)' },
  { id: 'other', label: 'Other' },
] as const;
export const CR_MODE_IDS = ['sea', 'air', 'road', 'other'] as const;
export type CrMode = (typeof CR_MODE_IDS)[number];

export const CR_INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'] as const;
export const CR_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'JPY', 'CNY', 'SGD', 'AUD', 'CAD', 'SAR', 'CHF'] as const;
export const CR_PACKAGE_TYPES = ['Cartons', 'Bags', 'Pallets', 'Crates', 'Drums', 'Bales', 'Bundles', 'Cases', 'Rolls', 'Pieces', 'Other'] as const;

// ── documents ──
export const CR_DOC_TYPES = [
  { id: 'commercial_invoice', label: 'Commercial Invoice', by: 'exporter' },
  { id: 'packing_list', label: 'Packing List', by: 'exporter' },
  { id: 'invoice_cum_packing_list', label: 'Commercial Invoice cum Packing List', by: 'exporter' },
  { id: 'purchase_order', label: 'Purchase Order', by: 'exporter' },
  { id: 'certificate_of_origin', label: 'Certificate of Origin', by: 'exporter' },
  { id: 'product_certificate', label: 'Product certificate / permit', by: 'exporter' },
  { id: 'client_authorisation', label: 'Client authorisation (for Customs Broker)', by: 'either' },
  { id: 'shipping_bill_checklist', label: 'Shipping Bill checklist', by: 'broker' },
  { id: 'shipping_bill', label: 'Shipping Bill / filing acknowledgement', by: 'broker' },
  { id: 'customs_query_document', label: 'Customs query / requirement document', by: 'broker' },
  { id: 'examination_report', label: 'Examination record', by: 'broker' },
  { id: 'leo_copy', label: 'Let Export Order (LEO) copy', by: 'broker' },
  { id: 'transport_document', label: 'Transport document (B/L, AWB, LR)', by: 'either' },
  { id: 'other', label: 'Other supporting document', by: 'either' },
  { id: 'lorry_receipt', label: 'Lorry Receipt (LR) / Goods Receipt', by: 'transporter' },
  { id: 'eway_bill', label: 'E-Way Bill', by: 'transporter' },
  { id: 'pickup_receipt', label: 'Pickup receipt', by: 'transporter' },
  { id: 'delivery_challan', label: 'Delivery challan', by: 'transporter' },
  { id: 'proof_of_delivery', label: 'Proof of Delivery (POD)', by: 'transporter' },
  { id: 'weighment_slip', label: 'Weighment slip', by: 'transporter' },
  { id: 'vehicle_document', label: 'Vehicle-related document', by: 'transporter' },
  { id: 'transport_other', label: 'Other transport document', by: 'transporter' },
] as const;
export const CR_DOC_TYPE_IDS = CR_DOC_TYPES.map((d) => d.id) as unknown as readonly [string, ...string[]];
export const crDocLabel = (id: string) => CR_DOC_TYPES.find((d) => d.id === id)?.label ?? id;
/** Documents that are shared with the broker by default (the exporter can untick before upload). */
export const CR_SHARE_BY_DEFAULT = ['commercial_invoice', 'packing_list', 'invoice_cum_packing_list'];

export const CR_DOC_STATUSES = {
  uploaded: 'Uploaded',
  awaiting_review: 'Awaiting broker review',
  reviewed: 'Reviewed by broker',
  correction_requested: 'Correction requested',
  accepted: 'Accepted for broker processing',
  superseded: 'Superseded by a newer version',
} as const;
export type CrDocStatus = keyof typeof CR_DOC_STATUSES;

// ── customs progress (all broker-reported) ──
export const CUSTOMS_MILESTONES = [
  {
    id: 'doc_review',
    label: 'Document review',
    help: 'The broker checks the documents and details you shared.',
    initial: 'not_started',
    states: { not_started: 'Not started', in_progress: 'In progress', completed: 'Completed', correction_required: 'Correction required' },
  },
  {
    id: 'sb_filing',
    label: 'Shipping Bill filing',
    help: 'The broker files the Shipping Bill through the authorised customs process (e.g. ICEGATE) and records the number here.',
    initial: 'not_started',
    states: { not_started: 'Not started', preparing: 'Preparing', filed: 'Filed', correction_required: 'Correction required' },
  },
  {
    id: 'assessment',
    label: 'Customs assessment',
    help: 'Reported only if applicable. Not every shipment needs officer assessment.',
    initial: 'not_reported',
    states: { not_reported: 'Not yet reported', pending: 'Pending', in_progress: 'In progress', completed: 'Completed', query_raised: 'Query raised', not_applicable: 'Not applicable' },
  },
  {
    id: 'examination',
    label: 'Customs examination',
    help: 'Conditional. Many shipments are not selected for examination.',
    initial: 'not_reported',
    states: { not_reported: 'Not reported', not_required: 'Not required / not selected', required: 'Required', scheduled: 'Scheduled / pending', completed: 'Completed' },
  },
  {
    id: 'leo',
    label: 'Let Export Order (LEO)',
    help: 'Issued by Customs. The broker marks it issued only with the LEO document.',
    initial: 'pending',
    states: { pending: 'Pending', issued: 'Issued', follow_up_required: 'Correction / follow-up required' },
  },
] as const;
export type CustomsMilestoneId = (typeof CUSTOMS_MILESTONES)[number]['id'];
export const CUSTOMS_MILESTONE_IDS = CUSTOMS_MILESTONES.map((m) => m.id) as unknown as readonly [CustomsMilestoneId, ...CustomsMilestoneId[]];
export const milestoneDef = (id: string) => CUSTOMS_MILESTONES.find((m) => m.id === id);
export const milestoneStateLabel = (id: string, state: string) => (milestoneDef(id)?.states as Record<string, string> | undefined)?.[state] ?? state;

// ── broker information requests and customs queries ──
export const CR_REQUEST_CATEGORIES = [
  { id: 'missing_document', label: 'Missing document' },
  { id: 'corrected_invoice', label: 'Corrected invoice' },
  { id: 'corrected_packing_list', label: 'Corrected packing list' },
  { id: 'goods_description', label: 'Clarify goods description' },
  { id: 'quantity_weight', label: 'Clarify quantity or weight' },
  { id: 'hs_code', label: 'Confirm HS code' },
  { id: 'exporter_info', label: 'Exporter information' },
  { id: 'other', label: 'Other information' },
] as const;
export const CR_REQUEST_CATEGORY_IDS = CR_REQUEST_CATEGORIES.map((c) => c.id) as unknown as readonly [string, ...string[]];
export const CR_REQUEST_STATUSES = { open: 'Open', responded: 'Exporter responded', broker_reviewing: 'Broker reviewing', resolved: 'Resolved' } as const;

export const BROKER_PERMISSIONS = ['view_shared_documents', 'review_documents', 'request_information', 'update_customs_progress', 'upload_documents'] as const;

export const EVENT_SOURCES = {
  exporter_entered: 'Entered by exporter',
  broker_reported: 'Broker reported',
  broker_document: 'Document uploaded by broker',
  transporter_reported: 'Transporter reported',
  transporter_evidence: 'Evidence attached by transporter',
  receiving_party_ack: 'Receiving party acknowledged',
  system: 'System',
} as const;

// ── validation ──
const opt = (max = 200) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const optNum = (max: number) => z.number().min(0).max(max).optional().nullable();
const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
  .optional()
  .nullable()
  .or(z.literal('').transform(() => null));

export const crShipmentFields = z.object({
  poRef: opt(80),
  mode: z.enum(CR_MODE_IDS).optional().nullable(),
  originCountry: opt(80),
  destCountry: opt(80),
  dispatchPlace: opt(200),
  loadingPort: opt(120),
  destPort: opt(120),
  cargoReadyDate: dateStr,
  targetShipDate: dateStr,
  goodsDescription: opt(1000),
  hsCode: z
    .string()
    .trim()
    .regex(/^\d{4,8}$/, 'HS code should be 4 to 8 digits (or leave it blank and tick "needs broker confirmation")')
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
  hsNeedsConfirmation: z.boolean().optional(),
  quantity: optNum(1e9),
  quantityUnit: opt(30),
  packages: z.number().int().min(0).max(1_000_000).optional().nullable(),
  packageType: opt(40),
  grossWeightKg: optNum(1e8),
  netWeightKg: optNum(1e8),
  dimensions: opt(300),
  volumeCbm: optNum(1e6),
  currency: z.enum(CR_CURRENCIES).optional().nullable(),
  valueMinor: z.number().int().min(0).max(9e15).optional().nullable(),
  invoiceNo: opt(60),
  invoiceDate: dateStr,
  goodsOriginCountry: opt(80),
  incoterm: z.enum(CR_INCOTERMS).optional().nullable(),
  incotermPlace: opt(120),
  otherTerms: opt(1000),
});
export type CrShipmentFields = z.infer<typeof crShipmentFields>;
export const crShipmentPatch = crShipmentFields.partial().extend({ version: z.number().int().min(1) });

/** What the exporter must, should or may fill in – shown on the shipment page. */
export const CR_FIELD_GROUPS = {
  requiredToCreate: ['goodsDescription', 'destCountry', 'mode'],
  beforeFiling: ['hsCode', 'packages', 'packageType', 'grossWeightKg', 'currency', 'valueMinor', 'invoiceNo', 'invoiceDate', 'loadingPort', 'incoterm', 'quantity'],
  conditional: ['netWeightKg', 'dimensions', 'volumeCbm', 'goodsOriginCountry', 'incotermPlace'],
  optional: ['poRef', 'dispatchPlace', 'destPort', 'cargoReadyDate', 'targetShipDate', 'otherTerms', 'quantityUnit'],
} as const;
export const CR_FIELD_LABELS: Record<string, string> = {
  poRef: 'Buyer purchase order reference', mode: 'Transport mode', originCountry: 'Country of origin', destCountry: 'Destination country',
  dispatchPlace: 'Place of dispatch', loadingPort: 'Port / airport of loading', destPort: 'Destination port / airport', cargoReadyDate: 'Cargo-ready date',
  targetShipDate: 'Target shipment date', goodsDescription: 'Goods description', hsCode: 'HS code', hsNeedsConfirmation: 'HS code needs broker confirmation',
  quantity: 'Quantity', quantityUnit: 'Quantity unit', packages: 'Number of packages', packageType: 'Package type', grossWeightKg: 'Gross weight (kg)',
  netWeightKg: 'Net weight (kg)', dimensions: 'Dimensions', volumeCbm: 'Volume (CBM)', currency: 'Currency', valueMinor: 'Commercial value',
  invoiceNo: 'Invoice number', invoiceDate: 'Invoice date', goodsOriginCountry: 'Country of origin of goods', incoterm: 'Incoterms rule',
  incotermPlace: 'Incoterm named place / port', otherTerms: 'Other trade terms',
};

export function crMissing(s: Record<string, unknown>) {
  const empty = (k: string) => s[k] === null || s[k] === undefined || s[k] === '';
  return {
    requiredToCreate: CR_FIELD_GROUPS.requiredToCreate.filter(empty),
    beforeFiling: CR_FIELD_GROUPS.beforeFiling.filter((k) => (k === 'hsCode' ? empty('hsCode') && !s.hsNeedsConfirmation : empty(k))),
  };
}

export const crDocumentMeta = z.object({
  docType: z.enum(CR_DOC_TYPE_IDS),
  title: opt(200),
  sharedWithBroker: z.preprocess((v) => v === true || v === 'true', z.boolean()),
  replacesDocumentId: opt(40),
  requestId: opt(40),
});

export const brokerDetailsSchema = z.object({
  businessName: z.string().trim().min(2, 'Enter the broker business name').max(200),
  licenceNo: z.string().trim().min(2, 'Enter the Customs Broker licence number').max(40),
  contactName: z.string().trim().min(2, 'Enter the contact person').max(120),
  email: z.email('Enter a valid email').max(200).transform((v) => v.toLowerCase()),
  mobile: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid mobile number').optional().nullable().or(z.literal('').transform(() => null)),
  station: opt(120),
  acknowledgeRegistryResult: z.boolean().optional(),
});

export const brokerRequestSchema = z.object({
  kind: z.enum(['info_request', 'customs_query']),
  category: z.enum(CR_REQUEST_CATEGORY_IDS).or(z.literal('customs_query')),
  title: z.string().trim().min(3, 'Give the request a short title').max(200),
  details: z.string().trim().min(3, 'Explain what is needed').max(4000),
  requiredAction: opt(1000),
  dateReceived: dateStr,
  responseDeadline: dateStr,
  attachmentDocId: opt(40),
});
export const requestReplySchema = z.object({ body: z.string().trim().min(1, 'Write a response').max(4000), documentId: opt(40) });
export const requestStatusSchema = z.object({ status: z.enum(['open', 'broker_reviewing', 'resolved']), note: opt(2000) });

export const customsMilestoneUpdateSchema = z.object({
  status: z.string().min(1),
  reference: opt(60),
  eventDate: dateStr,
  remarks: opt(2000),
  evidenceDocId: opt(40),
  evidenceException: opt(1000),
  version: z.number().int().min(1).optional(),
});

export const docReviewSchema = z.object({
  status: z.enum(['awaiting_review', 'reviewed', 'correction_requested', 'accepted']),
  note: opt(2000),
});

export const companySchema = z.object({
  name: z.string().trim().min(2).max(200),
  contactName: z.string().trim().min(2).max(120),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number').optional().nullable().or(z.literal('').transform(() => null)),
  contactEmail: z.email().optional().nullable().or(z.literal('').transform(() => null)),
  address: opt(500),
  city: opt(80),
  state: opt(80),
  iec: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/, 'IEC is 10 letters or digits').optional().nullable().or(z.literal('').transform(() => null)),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9A-Z]{15}$/, 'GSTIN is 15 characters').optional().nullable().or(z.literal('').transform(() => null)),
});

export const REGISTRY_DISCLAIMER =
  'Matched against an imported snapshot of publicly available CBIC / Customs records. This is not a live government verification. Confirm current licence status and applicable operating permissions with the relevant Customs authority before engagement.';
export const REGISTRY_NO_MATCH = 'No matching record was found in the currently imported dataset. This does not automatically mean that the Customs Broker is invalid.';
export const REGISTRY_STALE = 'Registry information may be outdated. Manual confirmation is required.';

/** Licence numbers are compared after removing formatting only: "CB No. 11/1708" → "11/1708". */
export function normaliseLicence(raw: string): string {
  const s = raw.toUpperCase().replace(/\s+/g, ' ').trim();
  const m = /(\d{1,3})\s*[/\\-]\s*(\d{1,6})(?!\d)/.exec(s);
  if (m) return `${Number(m[1])}/${Number(m[2])}`;
  return s.replace(/[^A-Z0-9/]/g, '');
}
