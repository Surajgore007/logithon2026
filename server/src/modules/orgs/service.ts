import bcrypt from 'bcryptjs';
import { all, get, insert, newId, now, parseJson, run, scalar, tx, updateById, type Row } from '../../db';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { publish } from '../../lib/events';
import { notifyOrgs } from '../notifications/service';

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

const LIST_FIELDS = ['categories', 'modes', 'trade_lanes', 'cargo_types', 'ports', 'service_states', 'certifications'] as const;

export function parseProfile(row: Row | undefined): ProviderProfile | null {
  if (!row) return null;
  const p: Row = { ...row };
  for (const f of LIST_FIELDS) p[f] = parseJson<string[]>(row[f], []);
  p.api_enabled = !!row.api_enabled;
  delete p.org_id;
  return p as ProviderProfile;
}

export function getOrg(id: string) {
  const org = get('SELECT * FROM organizations WHERE id = ?', id);
  if (!org) throw notFound('Organisation');
  return org;
}

export function orgWithProfile(id: string): Row {
  const org = getOrg(id);
  const profile = org.type === 'provider' ? parseProfile(get('SELECT * FROM provider_profiles WHERE org_id = ?', id)) : null;
  return { ...org, verified: org.verification_status === 'verified', profile };
}

export interface OrgUpdate {
  name?: string;
  legal_name?: string | null;
  gstin?: string | null;
  iec?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  description?: string | null;
  profile?: Partial<Omit<ProviderProfile, 'rating' | 'rating_count' | 'completed_jobs' | 'on_time_rate'>>;
}

export function updateOrg(actor: Actor, orgId: string, input: OrgUpdate) {
  if (actor.orgId !== orgId && !actor.isAdmin) throw forbidden();
  const org = getOrg(orgId);
  tx(() => {
    const { profile, ...fields } = input;
    updateById('organizations', orgId, fields);
    if (profile && org.type === 'provider') {
      const values: Row = { ...profile };
      if ('api_enabled' in values) values.api_enabled = values.api_enabled ? 1 : 0;
      updateById('provider_profiles', orgId, values, 'org_id');
    }
  });
  return orgWithProfile(orgId);
}

// ---------- directory ----------

export interface DirectoryFilters {
  q?: string;
  category?: string;
  city?: string;
  state?: string;
  lane?: string;
  cargo?: string;
  mode?: string;
  port?: string;
  verified?: boolean;
  sort?: 'rating' | 'name' | 'jobs' | 'response';
}

/** The public directory of providers. Filtering on JSON list columns uses SQLite's json_each. */
export function listProviders(f: DirectoryFilters) {
  const where: string[] = [`o.type = 'provider'`];
  const params: unknown[] = [];
  const jsonHas = (col: string, value: string) => {
    where.push(`EXISTS (SELECT 1 FROM json_each(p.${col}) WHERE value = ?)`);
    params.push(value);
  };
  if (f.q) {
    where.push(`(o.name LIKE ? OR o.description LIKE ? OR o.city LIKE ?)`);
    params.push(`%${f.q}%`, `%${f.q}%`, `%${f.q}%`);
  }
  if (f.category) jsonHas('categories', f.category);
  if (f.lane) jsonHas('trade_lanes', f.lane);
  if (f.cargo) jsonHas('cargo_types', f.cargo);
  if (f.mode) jsonHas('modes', f.mode);
  if (f.port) jsonHas('ports', f.port);
  if (f.city) {
    where.push('o.city = ?');
    params.push(f.city);
  }
  if (f.state) {
    where.push(`(o.state = ? OR EXISTS (SELECT 1 FROM json_each(p.service_states) WHERE value = ?))`);
    params.push(f.state, f.state);
  }
  if (f.verified) where.push(`o.verification_status = 'verified'`);
  const order =
    f.sort === 'name' ? 'o.name ASC'
    : f.sort === 'jobs' ? 'p.completed_jobs DESC'
    : f.sort === 'response' ? 'p.avg_response_hours ASC'
    : `(o.verification_status = 'verified') DESC, p.rating DESC, p.rating_count DESC`;
  const rows = all(
    `SELECT o.*, p.* FROM organizations o JOIN provider_profiles p ON p.org_id = o.id
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 200`,
    ...params,
  );
  return rows.map(toDirectoryEntry);
}

export function toDirectoryEntry(row: Row) {
  return {
    id: row.id ?? row.org_id,
    name: row.name,
    city: row.city,
    state: row.state,
    description: row.description,
    verified: row.verification_status === 'verified',
    verification_status: row.verification_status,
    profile: parseProfile(row)!,
  };
}

export function providerDetail(id: string) {
  const org = orgWithProfile(id);
  if (org.type !== 'provider') throw notFound('Provider');
  const reviews = all(
    `SELECT r.rating, r.on_time, r.comment, r.created_at, o.name AS exporter_name, s.ref AS shipment_ref
       FROM reviews r JOIN organizations o ON o.id = r.exporter_org_id JOIN shipments s ON s.id = r.shipment_id
      WHERE r.provider_org_id = ? ORDER BY r.created_at DESC LIMIT 20`,
    id,
  );
  const stats = {
    active_shipments: scalar<number>(
      `SELECT COUNT(DISTINCT sp.shipment_id) FROM shipment_parties sp JOIN shipments s ON s.id = sp.shipment_id
        WHERE sp.org_id = ? AND s.status NOT IN ('delivered','cancelled')`,
      id,
    ),
    quotes_submitted: scalar<number>('SELECT COUNT(*) FROM quotes WHERE provider_org_id = ?', id),
    quotes_won: scalar<number>(`SELECT COUNT(*) FROM quotes WHERE provider_org_id = ? AND status = 'accepted'`, id),
  };
  return { ...org, reviews, stats };
}

// ---------- verification ----------

export function requestVerification(actor: Actor) {
  const org = getOrg(actor.orgId);
  if (org.verification_status === 'verified') throw badRequest('Already verified');
  if (!org.gstin && !org.iec) throw badRequest('Add your GSTIN or IEC to your profile before requesting verification');
  run(`UPDATE organizations SET verification_status = 'pending' WHERE id = ?`, actor.orgId);
  const admins = all<{ id: string }>(`SELECT id FROM organizations WHERE type = 'admin'`).map((o) => o.id);
  notifyOrgs(admins, {
    type: 'verification.requested',
    title: `${org.name} requested verification`,
    body: `GSTIN ${org.gstin ?? '-'} · IEC ${org.iec ?? '-'}`,
    link: '/admin',
    severity: 'info',
  });
  return orgWithProfile(actor.orgId);
}

export function setVerification(actor: Actor, orgId: string, status: 'verified' | 'rejected' | 'unverified', note?: string) {
  if (!actor.isAdmin) throw forbidden();
  getOrg(orgId);
  run(
    'UPDATE organizations SET verification_status = ?, verified_at = ? WHERE id = ?',
    status,
    status === 'verified' ? now() : null,
    orgId,
  );
  publish({
    type: 'org.verification',
    actor,
    summary: `Verification status changed to ${status}`,
    audienceOrgIds: [orgId],
    notify: {
      orgIds: [orgId],
      title: status === 'verified' ? 'Your organisation is now verified' : `Verification ${status}`,
      body: note ?? null,
      link: '/settings',
      severity: status === 'verified' ? 'success' : 'warning',
    },
    noActivity: true,
  });
  return orgWithProfile(orgId);
}

export function listOrgsForAdmin(filter: { status?: string; type?: string }) {
  const where: string[] = [`type != 'admin'`];
  const params: unknown[] = [];
  if (filter.status) {
    where.push('verification_status = ?');
    params.push(filter.status);
  }
  if (filter.type) {
    where.push('type = ?');
    params.push(filter.type);
  }
  return all(
    `SELECT o.*, (SELECT COUNT(*) FROM users u WHERE u.org_id = o.id) AS user_count
       FROM organizations o WHERE ${where.join(' AND ')}
      ORDER BY CASE verification_status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC`,
    ...params,
  );
}

// ---------- team ----------

export function listTeam(actor: Actor) {
  return all('SELECT id, name, email, role, phone, title, created_at, last_login_at FROM users WHERE org_id = ? ORDER BY created_at', actor.orgId);
}

export function addTeamMember(actor: Actor, input: { name: string; email: string; password: string; title?: string; phone?: string }) {
  const me = get<{ role: string }>('SELECT role FROM users WHERE id = ?', actor.userId);
  if (me?.role !== 'owner' && !actor.isAdmin) throw forbidden('Only the account owner can add team members');
  if (get('SELECT 1 FROM users WHERE email = ?', input.email)) throw conflict('A user with this email already exists');
  const id = newId('usr');
  insert('users', {
    id,
    org_id: actor.orgId,
    name: input.name,
    email: input.email.toLowerCase(),
    password_hash: bcrypt.hashSync(input.password, 10),
    role: 'member',
    title: input.title,
    phone: input.phone,
    created_at: now(),
  });
  return get('SELECT id, name, email, role, phone, title, created_at FROM users WHERE id = ?', id);
}
