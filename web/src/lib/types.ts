export interface Shipment {
  id: string;
  ref: string;
  orgId: string;
  status: 'draft' | 'active' | 'completed' | 'cancelled';
  poRef: string | null;
  mode: 'sea' | 'air' | 'road' | 'other' | null;
  originCountry: string | null;
  destCountry: string | null;
  dispatchPlace: string | null;
  loadingPort: string | null;
  destPort: string | null;
  cargoReadyDate: string | null;
  targetShipDate: string | null;
  goodsDescription: string | null;
  hsCode: string | null;
  hsNeedsConfirmation: boolean;
  quantity: number | null;
  quantityUnit: string | null;
  packages: number | null;
  packageType: string | null;
  grossWeightKg: number | null;
  netWeightKg: number | null;
  dimensions: string | null;
  volumeCbm: number | null;
  currency: string | null;
  valueMinor: number | string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  goodsOriginCountry: string | null;
  incoterm: string | null;
  incotermPlace: string | null;
  otherTerms: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  activatedAt?: string | null;
}

export interface ShipmentListItem extends Shipment {
  openRequests: number;
  correctionsRequested: number;
  documents: number;
  broker: string | null;
  customs: { type: string; status: string; label: string }[];
  lastEvent: { summary: string; at: string; actor_role: string } | null;
}

export interface Doc {
  id: string;
  groupId: string;
  version: number;
  docType: string;
  typeLabel: string;
  title: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  uploaderType: 'exporter' | 'broker' | 'transporter' | 'warehouse' | 'forwarder';
  sharedWithTransporter?: boolean;
  sharedWithWarehouse?: boolean;
  sharedWithForwarder?: boolean;
  uploaderName: string;
  sharedWithBroker: boolean;
  status: string;
  statusNote: string | null;
  statusBy: string | null;
  statusAt: string | null;
  supersededById: string | null;
  scanStatus: string;
  createdAt: string;
}

export interface Milestone {
  type: string;
  label: string;
  help: string;
  states: Record<string, string>;
  status: string;
  statusLabel: string;
  reference: string | null;
  eventDate: string | null;
  remarks: string | null;
  evidenceDocId: string | null;
  evidenceException: string | null;
  source: string | null;
  updatedByName: string | null;
  updatedAt: string | null;
  version: number;
}

export interface RequestMessage {
  id: string;
  authorType: 'exporter' | 'broker';
  authorName: string;
  body: string;
  documentId: string | null;
  createdAt: string;
}
export interface InfoRequest {
  id: string;
  kind: 'info_request' | 'customs_query';
  category: string;
  title: string;
  details: string;
  requiredAction: string | null;
  dateReceived: string | null;
  responseDeadline: string | null;
  attachmentDocId: string | null;
  status: 'open' | 'responded' | 'broker_reviewing' | 'resolved';
  createdByName: string;
  createdAt: string;
  resolvedAt: string | null;
  resolution: string | null;
  messages: RequestMessage[];
}

export interface ShipmentEvent {
  id: string;
  at: string;
  actorType: 'exporter' | 'broker' | 'system';
  actorName: string;
  actorRole: string;
  eventType: string;
  summary: string;
  prevValue: unknown;
  newValue: unknown;
  source: string;
  documentId: string | null;
  documentTitle: string | null;
  remarks: string | null;
  exporterActionRequired: boolean;
  brokerActionRequired: boolean;
}

export interface RegistryEventView {
  type: string;
  label: string;
  adverse: boolean;
  matchedBy: 'licence' | 'name';
  date: string | null;
  noticeNo: string | null;
  subject: string;
  documentUrl: string | null;
  commissionerate: string;
  reviewStatus: string;
  snapshotRetrievedAt: string | null;
  sourceUrl: string | null;
}
export interface RegistryStatus {
  populated: boolean;
  stale: boolean;
  latestRetrievedAt: string | null;
  latestNoticeDate: string | null;
  brokers: number;
  sources: { title: string; url: string; retrievedAt: string; publishedDate: string | null; importStatus: string; notes: string | null; commissionerate: string }[];
}
export interface LookupResult {
  outcome: 'matched' | 'adverse' | 'no_match' | 'not_populated';
  licenceNorm: string;
  stale: boolean;
  message: string;
  disclaimer?: string;
  staleMessage?: string | null;
  brokers?: { id: string; licence: string; name: string; commissionerate: string; reviewStatus: string }[];
  events?: RegistryEventView[];
  nameMatchedEvents?: RegistryEventView[];
  status: RegistryStatus;
}

export interface Invitation {
  state: 'not_sent' | 'sent' | 'accepted' | 'expired' | 'revoked';
  delivery: string | null;
  sentAt: string | null;
  expiresAt: string | null;
  firstAcceptedAt: string | null;
  lastOpenedAt: string | null;
}
export interface BrokerView {
  id: string;
  businessName: string;
  licence: string;
  contactName: string;
  email: string;
  mobile: string | null;
  station: string | null;
  registryOutcome?: string;
  registrySnapshot?: { checkedAt: string; outcome: string; stale: boolean; message: string; events: RegistryEventView[]; nameMatchedEvents: RegistryEventView[] };
  assignedAt: string;
  invitation?: Invitation | null;
}

export interface ActionItem {
  kind: 'request' | 'document' | 'change';
  id: string;
  text: string;
}

export interface BrokerTransportSummary {
  transporter: string;
  status: string;
  deliveryLocation: string;
  milestones: { label: string; occurredAt: string; location: string | null; source: string }[];
  handover: { receiverName: string; receiverOrg: string | null; location: string; handedAt: string; packages: number | null; state: string; stateLabel: string; receivedPackages: number | null; discrepancyStatus: string } | null;
}

export interface ShipmentDetail {
  shipment: Shipment;
  exporterName: string;
  transport?: BrokerTransportSummary | null;
  missing: { requiredToCreate: string[]; beforeFiling: string[] };
  documents: Doc[];
  milestones: Milestone[];
  requests: InfoRequest[];
  events: ShipmentEvent[];
  pendingChanges: { id: string; changes: Record<string, [unknown, unknown]>; createdAt: string; actorName: string }[];
  broker: BrokerView | null;
  previousBrokers: { businessName: string; contactName: string; licence: string; revokedAt: string | null; reason: string | null }[];
  actions: { exporter: ActionItem[]; broker: ActionItem[] };
}

export interface PlatformStatus {
  environment: 'production' | 'development';
  email: 'smtp' | 'dev_outbox' | string;
  storage: string;
  malwareScanning: string;
  inviteDelivery: boolean;
  icegate: string;
}

export type Viewer = 'exporter' | 'broker';
