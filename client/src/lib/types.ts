// Response shapes returned by the API. Kept loose where the server returns joined rows.
import type { OrgType } from '@shared/constants';

export interface ProviderProfile {
  categories: string[];
  modes: string[];
  trade_lanes: string[];
  cargo_types: string[];
  ports: string[];
  service_states: string[];
  certifications: string[];
  years_in_business: number | null;
  fleet_size: number | null;
  warehouse_sqft: number | null;
  price_index: number;
  rating: number;
  rating_count: number;
  on_time_rate: number;
  avg_response_hours: number;
  completed_jobs: number;
  api_enabled: boolean;
}

export interface Org {
  id: string;
  type: OrgType;
  name: string;
  legal_name?: string | null;
  gstin?: string | null;
  iec?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string;
  description?: string | null;
  verification_status: 'unverified' | 'pending' | 'verified' | 'rejected';
  verified: boolean;
  profile: ProviderProfile | null;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'member' | 'admin';
  phone?: string | null;
  title?: string | null;
  org_id: string;
}

export interface DirectoryEntry {
  id: string;
  name: string;
  city: string | null;
  state: string | null;
  description: string | null;
  verified: boolean;
  verification_status: string;
  profile: ProviderProfile;
}

export interface MatchResult {
  provider: DirectoryEntry;
  score: number;
  breakdown: Record<string, number>;
  reasons: string[];
  warnings: string[];
  distanceKm: number | null;
}

export interface Shipment {
  id: string;
  ref: string;
  title: string;
  mode: 'sea' | 'air' | 'road';
  status: string;
  exporter_org_id: string;
  exporter_name?: string;
  incoterm?: string | null;
  cargo_type: string;
  commodity?: string | null;
  hs_code?: string | null;
  gross_weight_kg?: number | null;
  volume_cbm?: number | null;
  packages?: number | null;
  container_type?: string | null;
  container_count?: number | null;
  cargo_value?: number | null;
  currency: string;
  origin_city?: string | null;
  origin_port?: string | null;
  destination_port?: string | null;
  destination_country?: string | null;
  trade_lane?: string | null;
  consignee?: string | null;
  ready_date?: string | null;
  etd?: string | null;
  eta?: string | null;
  notes?: string | null;
  external_ref?: string | null;
  created_at: string;
  updated_at: string;
  milestones_done?: number;
  milestones_total?: number;
  delayed_count?: number;
  open_tasks?: number;
  next_milestone?: string | null;
}

export interface Milestone {
  id: string;
  code: string;
  label: string;
  seq: number;
  owner_role: string;
  status: 'pending' | 'in_progress' | 'done' | 'delayed' | 'skipped';
  planned_at: string | null;
  actual_at: string | null;
  location: string | null;
  note: string | null;
  updated_by_label: string | null;
  source: string | null;
  updated_at: string | null;
  is_departure: boolean;
  is_final: boolean;
}

export interface Task {
  id: string;
  shipment_id: string;
  shipment_ref?: string;
  shipment_title?: string;
  exporter_name?: string;
  exporter_org_id?: string;
  title: string;
  description: string | null;
  category: string | null;
  assignee_org_id: string;
  assignee_name?: string;
  milestone_code: string | null;
  status: 'assigned' | 'acknowledged' | 'in_progress' | 'completed' | 'blocked' | 'cancelled';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  due_at: string | null;
  blocked_reason: string | null;
  created_by_label: string | null;
  created_at: string;
  acknowledged_at: string | null;
  completed_at: string | null;
}

export interface Party {
  org_id: string;
  role: string;
  name: string;
  city: string | null;
  verification_status: string;
  phone: string | null;
  email: string | null;
}

export interface ChecklistItem {
  type: string;
  label: string;
  responsible: string;
  status: 'missing' | 'uploaded' | 'approved' | 'rejected';
  document_id: string | null;
}

export interface DocumentRow {
  id: string;
  shipment_id: string;
  group_id: string;
  version: number;
  doc_type: string;
  type_label: string;
  title: string;
  file_name: string;
  mime: string;
  size: number;
  sha256: string;
  visibility: 'all_parties' | 'restricted';
  status: 'shared' | 'approved' | 'rejected' | 'superseded';
  review_note: string | null;
  uploaded_by_org: string;
  uploaded_by_label: string;
  uploader_name: string;
  source: string;
  created_at: string;
  shared_with: { org_id: string; name: string }[];
}

export interface ShipmentDetail {
  shipment: Shipment & { exporter: { id: string; name: string; city: string; phone: string; email: string } };
  access: { isOwner: boolean; roles: string[]; canWrite: boolean };
  parties: Party[];
  milestones: Milestone[];
  tasks: Task[];
  checklist: ChecklistItem[];
  reviews: { provider_org_id: string; rating: number }[];
  conversationId: string;
  progress: number;
  stats: { openTasks: number; overdueTasks: number; delayedMilestones: number; documents: number };
}

export interface ServiceRequest {
  id: string;
  ref: string;
  exporter_org_id: string;
  exporter_name?: string;
  shipment_id: string | null;
  category: string;
  title: string;
  description: string | null;
  mode: string | null;
  cargo_type: string | null;
  commodity: string | null;
  origin_city: string | null;
  origin_port: string | null;
  destination_port: string | null;
  destination_country: string | null;
  trade_lane: string | null;
  gross_weight_kg: number | null;
  volume_cbm: number | null;
  container_type: string | null;
  container_count: number | null;
  needed_by: string | null;
  visibility: 'invited' | 'open';
  status: 'open' | 'awarded' | 'closed' | 'cancelled';
  created_at: string;
  invite_count?: number;
  quote_count?: number;
  best_amount?: number | null;
  invite_status?: string | null;
  match_score?: number | null;
  my_quote_id?: string | null;
  my_quote_status?: string | null;
  my_quote_amount?: number | null;
  my_quote_currency?: string | null;
}

export interface Quote {
  id: string;
  request_id: string;
  provider_org_id: string;
  provider_name?: string;
  provider_city?: string;
  verification_status?: string;
  rating?: number;
  rating_count?: number;
  on_time_rate?: number;
  match_score?: number | null;
  amount: number;
  currency: string;
  transit_days: number | null;
  valid_until: string | null;
  line_items: { description: string; amount: number }[];
  terms: string | null;
  status: 'submitted' | 'accepted' | 'rejected' | 'withdrawn';
  created_at: string;
  updated_at: string;
}

export interface Invite {
  request_id: string;
  provider_org_id: string;
  name: string;
  city: string;
  verification_status: string;
  rating: number;
  rating_count: number;
  match_score: number | null;
  match_reasons: string[];
  status: 'invited' | 'viewed' | 'declined' | 'quoted';
  invited_at: string;
}

export interface Notification {
  id: string;
  type: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export interface Conversation {
  id: string;
  type: 'shipment' | 'request' | 'direct';
  shipment_id: string | null;
  request_id: string | null;
  title: string;
  last_message_at: string | null;
  last_body: string | null;
  last_author: string | null;
  unread: number;
  open_queries: number;
  members: { id: string; name: string; type: string }[];
}

export interface Message {
  id: string;
  conversation_id: string;
  user_id: string | null;
  org_id: string | null;
  author_label: string;
  body: string;
  kind: 'message' | 'query' | 'system';
  query_status: 'open' | 'resolved' | null;
  ref_type: string | null;
  ref_id: string | null;
  resolved_by_label: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface ActivityRow {
  id: string;
  type: string;
  summary: string;
  actor_label: string;
  source: string;
  created_at: string;
}
