/**
 * Database schema. All timestamps are ISO-8601 strings (UTC), JSON columns are TEXT.
 * Statements are idempotent so the schema can be applied on every boot.
 * For breaking changes add numbered entries to MIGRATIONS below rather than editing tables in place.
 */
export const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('exporter','provider','admin')),
  name TEXT NOT NULL,
  legal_name TEXT,
  gstin TEXT,
  iec TEXT,
  email TEXT,
  phone TEXT,
  website TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  country TEXT NOT NULL DEFAULT 'India',
  description TEXT,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','pending','verified','rejected')),
  verified_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_profiles (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  categories TEXT NOT NULL DEFAULT '[]',
  modes TEXT NOT NULL DEFAULT '[]',
  trade_lanes TEXT NOT NULL DEFAULT '[]',
  cargo_types TEXT NOT NULL DEFAULT '[]',
  ports TEXT NOT NULL DEFAULT '[]',
  service_states TEXT NOT NULL DEFAULT '[]',
  certifications TEXT NOT NULL DEFAULT '[]',
  years_in_business INTEGER,
  fleet_size INTEGER,
  warehouse_sqft INTEGER,
  price_index REAL NOT NULL DEFAULT 1.0,
  rating REAL NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  on_time_rate REAL NOT NULL DEFAULT 0.9,
  avg_response_hours REAL NOT NULL DEFAULT 12,
  completed_jobs INTEGER NOT NULL DEFAULT 0,
  api_enabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member','admin')),
  phone TEXT,
  title TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_org ON users(org_id);

CREATE TABLE IF NOT EXISTS shipments (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  exporter_org_id TEXT NOT NULL REFERENCES organizations(id),
  title TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('sea','air','road')),
  incoterm TEXT,
  cargo_type TEXT NOT NULL DEFAULT 'general',
  commodity TEXT,
  hs_code TEXT,
  gross_weight_kg REAL,
  volume_cbm REAL,
  packages INTEGER,
  container_type TEXT,
  container_count INTEGER,
  cargo_value REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  origin_city TEXT,
  origin_port TEXT,
  destination_port TEXT,
  destination_country TEXT,
  trade_lane TEXT,
  consignee TEXT,
  ready_date TEXT,
  etd TEXT,
  eta TEXT,
  status TEXT NOT NULL DEFAULT 'planning',
  notes TEXT,
  external_ref TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shipments_exporter ON shipments(exporter_org_id);

CREATE TABLE IF NOT EXISTS shipment_parties (
  shipment_id TEXT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  role TEXT NOT NULL,
  added_by TEXT,
  added_at TEXT NOT NULL,
  PRIMARY KEY (shipment_id, org_id, role)
);
CREATE INDEX IF NOT EXISTS idx_parties_org ON shipment_parties(org_id);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  shipment_id TEXT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  seq INTEGER NOT NULL,
  owner_role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  planned_at TEXT,
  actual_at TEXT,
  location TEXT,
  note TEXT,
  is_departure INTEGER NOT NULL DEFAULT 0,
  is_final INTEGER NOT NULL DEFAULT 0,
  updated_by_org TEXT,
  updated_by_label TEXT,
  source TEXT,
  updated_at TEXT,
  UNIQUE (shipment_id, code)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  shipment_id TEXT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  assignee_org_id TEXT REFERENCES organizations(id),
  milestone_code TEXT,
  status TEXT NOT NULL DEFAULT 'assigned',
  priority TEXT NOT NULL DEFAULT 'normal',
  due_at TEXT,
  blocked_reason TEXT,
  created_by_org TEXT,
  created_by_label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  acknowledged_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_shipment ON tasks(shipment_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_org_id);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  shipment_id TEXT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  doc_type TEXT NOT NULL,
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  sha256 TEXT,
  visibility TEXT NOT NULL DEFAULT 'all_parties' CHECK (visibility IN ('all_parties','restricted')),
  status TEXT NOT NULL DEFAULT 'shared' CHECK (status IN ('shared','approved','rejected','superseded')),
  review_note TEXT,
  task_id TEXT,
  uploaded_by_org TEXT NOT NULL,
  uploaded_by_label TEXT,
  source TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_shipment ON documents(shipment_id);

CREATE TABLE IF NOT EXISTS document_shares (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  PRIMARY KEY (document_id, org_id)
);

CREATE TABLE IF NOT EXISTS service_requests (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  exporter_org_id TEXT NOT NULL REFERENCES organizations(id),
  shipment_id TEXT REFERENCES shipments(id),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  mode TEXT,
  cargo_type TEXT,
  commodity TEXT,
  origin_city TEXT,
  origin_port TEXT,
  destination_port TEXT,
  destination_country TEXT,
  trade_lane TEXT,
  gross_weight_kg REAL,
  volume_cbm REAL,
  container_type TEXT,
  container_count INTEGER,
  needed_by TEXT,
  visibility TEXT NOT NULL DEFAULT 'invited' CHECK (visibility IN ('invited','open')),
  status TEXT NOT NULL DEFAULT 'open',
  awarded_quote_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS request_invites (
  request_id TEXT NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
  provider_org_id TEXT NOT NULL REFERENCES organizations(id),
  match_score REAL,
  match_reasons TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','viewed','declined','quoted')),
  invited_at TEXT NOT NULL,
  responded_at TEXT,
  PRIMARY KEY (request_id, provider_org_id)
);
CREATE INDEX IF NOT EXISTS idx_invites_provider ON request_invites(provider_org_id);

CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
  provider_org_id TEXT NOT NULL REFERENCES organizations(id),
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  transit_days INTEGER,
  valid_until TEXT,
  line_items TEXT NOT NULL DEFAULT '[]',
  terms TEXT,
  status TEXT NOT NULL DEFAULT 'submitted',
  submitted_by_label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quotes_request ON quotes(request_id);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('shipment','request','direct')),
  shipment_id TEXT,
  request_id TEXT,
  title TEXT,
  created_at TEXT NOT NULL,
  last_message_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_conv_shipment ON conversations(shipment_id);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  PRIMARY KEY (conversation_id, org_id)
);
CREATE INDEX IF NOT EXISTS idx_conv_members_org ON conversation_members(org_id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT,
  org_id TEXT,
  author_label TEXT,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message','query','system')),
  query_status TEXT,
  ref_type TEXT,
  ref_id TEXT,
  attachments TEXT NOT NULL DEFAULT '[]',
  resolved_at TEXT,
  resolved_by_label TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS conversation_reads (
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  last_read_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','success','warning','critical')),
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  dedupe_key TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_dedupe ON notifications(user_id, dedupe_key);

CREATE TABLE IF NOT EXISTS activity (
  id TEXT PRIMARY KEY,
  shipment_id TEXT,
  request_id TEXT,
  org_id TEXT,
  actor_label TEXT,
  source TEXT,
  type TEXT NOT NULL,
  summary TEXT NOT NULL,
  data TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_shipment ON activity(shipment_id, created_at);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  shipment_id TEXT NOT NULL REFERENCES shipments(id),
  provider_org_id TEXT NOT NULL REFERENCES organizations(id),
  exporter_org_id TEXT NOT NULL REFERENCES organizations(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  on_time INTEGER NOT NULL DEFAULT 1,
  comment TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (shipment_id, provider_org_id)
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT '[]',
  created_by TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '["*"]',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_status INTEGER,
  last_delivery_at TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  status_code INTEGER,
  success INTEGER NOT NULL DEFAULT 0,
  attempt INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deliveries_webhook ON webhook_deliveries(webhook_id, created_at);

CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_label TEXT,
  kind TEXT NOT NULL,
  file_name TEXT,
  total_rows INTEGER NOT NULL DEFAULT 0,
  ok_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  errors TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guest_links (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  shipment_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  contact_label TEXT,
  created_by_label TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS scheduler_marks (
  key TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
`;

/** Ordered, append-only list of migrations applied after SCHEMA. */
export const MIGRATIONS: { id: number; sql: string }[] = [];
