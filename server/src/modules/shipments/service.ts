import { all, get, insert, newId, nextRef, now, run, scalar, tx, updateById, type Row } from '../../db';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { publish } from '../../lib/events';
import { requireShipmentOwner, shipmentAccess, shipmentOrgIds } from './access';
import { ensureShipmentConversation, postSystemMessage } from '../messages/service';
import { documentChecklist } from '../documents/service';
import {
  MILESTONE_TEMPLATES,
  OPEN_TASK_STATUSES,
  categoryLabel,
  laneForCountry,
  type MilestoneStatus,
  type Mode,
} from '../../../../shared/constants';

const DAY = 86_400_000;
const addDays = (iso: string, days: number) => new Date(new Date(iso).getTime() + days * DAY).toISOString();

export interface ShipmentInput {
  title: string;
  mode: Mode;
  incoterm?: string | null;
  cargo_type?: string;
  commodity?: string | null;
  hs_code?: string | null;
  gross_weight_kg?: number | null;
  volume_cbm?: number | null;
  packages?: number | null;
  container_type?: string | null;
  container_count?: number | null;
  cargo_value?: number | null;
  currency?: string;
  origin_city?: string | null;
  origin_port?: string | null;
  destination_port?: string | null;
  destination_country?: string | null;
  consignee?: string | null;
  ready_date?: string | null;
  etd?: string | null;
  eta?: string | null;
  notes?: string | null;
  external_ref?: string | null;
}

// ---------- create / read ----------

export function createShipment(actor: Actor, input: ShipmentInput) {
  if (actor.orgType !== 'exporter' && !actor.isAdmin) throw forbidden('Only exporters can create shipments');
  const id = newId('shp');
  const ts = now();
  const readyDate = input.ready_date ? new Date(input.ready_date).toISOString() : addDays(ts, 7);
  tx(() => {
    insert('shipments', {
      id,
      ref: nextRef('shipments', 'SHP'),
      exporter_org_id: actor.orgId,
      ...input,
      cargo_type: input.cargo_type ?? 'general',
      currency: input.currency ?? 'USD',
      trade_lane: laneForCountry(input.destination_country),
      ready_date: readyDate,
      status: 'planning',
      created_by: actor.userId,
      created_at: ts,
      updated_at: ts,
    });
    insert('shipment_parties', { shipment_id: id, org_id: actor.orgId, role: 'exporter', added_by: actor.label, added_at: ts });
    MILESTONE_TEMPLATES[input.mode].forEach((m, i) => {
      insert('milestones', {
        id: newId('mst'),
        shipment_id: id,
        code: m.code,
        label: m.label,
        seq: (i + 1) * 10,
        owner_role: m.owner,
        status: 'pending',
        planned_at: addDays(readyDate, m.offsetDays),
        is_departure: m.departure ? 1 : 0,
        is_final: m.final ? 1 : 0,
      });
    });
    ensureShipmentConversation(id);
  });
  const s = get('SELECT * FROM shipments WHERE id = ?', id)!;
  publish({
    type: 'shipment.created',
    actor,
    shipmentId: id,
    summary: `Shipment ${s.ref} created (${input.mode}, ${input.origin_city ?? '?'} → ${input.destination_country ?? '?'})`,
    audienceOrgIds: [actor.orgId],
    data: { ref: s.ref, external_ref: s.external_ref },
  });
  return s;
}

export interface ShipmentFilters {
  status?: string;
  q?: string;
  role?: 'owner' | 'partner';
}

export function listShipments(actor: Actor, f: ShipmentFilters = {}) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (!actor.isAdmin || f.role) {
    if (f.role === 'owner') {
      where.push('s.exporter_org_id = ?');
      params.push(actor.orgId);
    } else if (f.role === 'partner') {
      where.push('s.exporter_org_id != ? AND EXISTS (SELECT 1 FROM shipment_parties p WHERE p.shipment_id = s.id AND p.org_id = ?)');
      params.push(actor.orgId, actor.orgId);
    } else {
      where.push('(s.exporter_org_id = ? OR EXISTS (SELECT 1 FROM shipment_parties p WHERE p.shipment_id = s.id AND p.org_id = ?))');
      params.push(actor.orgId, actor.orgId);
    }
  }
  if (f.status === 'active') where.push(`s.status NOT IN ('delivered','cancelled')`);
  else if (f.status) {
    where.push('s.status = ?');
    params.push(f.status);
  }
  if (f.q) {
    where.push('(s.ref LIKE ? OR s.title LIKE ? OR s.commodity LIKE ? OR s.destination_country LIKE ? OR s.external_ref LIKE ?)');
    params.push(...Array(5).fill(`%${f.q}%`));
  }
  return all(
    `SELECT s.*, o.name AS exporter_name,
            (SELECT COUNT(*) FROM milestones m WHERE m.shipment_id = s.id AND m.status IN ('done','skipped')) AS milestones_done,
            (SELECT COUNT(*) FROM milestones m WHERE m.shipment_id = s.id) AS milestones_total,
            (SELECT COUNT(*) FROM milestones m WHERE m.shipment_id = s.id AND m.status = 'delayed') AS delayed_count,
            (SELECT COUNT(*) FROM tasks t WHERE t.shipment_id = s.id AND t.status IN ('assigned','acknowledged','in_progress','blocked')) AS open_tasks,
            (SELECT label FROM milestones m WHERE m.shipment_id = s.id AND m.status NOT IN ('done','skipped') ORDER BY seq LIMIT 1) AS next_milestone
       FROM shipments s JOIN organizations o ON o.id = s.exporter_org_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY CASE s.status WHEN 'cancelled' THEN 2 WHEN 'delivered' THEN 1 ELSE 0 END, s.updated_at DESC LIMIT 500`,
    ...params,
  );
}

export function listParties(shipmentId: string) {
  return all(
    `SELECT sp.org_id, sp.role, sp.added_at, o.name, o.city, o.verification_status, o.phone, o.email
       FROM shipment_parties sp JOIN organizations o ON o.id = sp.org_id
      WHERE sp.shipment_id = ? ORDER BY CASE sp.role WHEN 'exporter' THEN 0 ELSE 1 END, sp.added_at`,
    shipmentId,
  );
}

export function listMilestones(shipmentId: string) {
  return all('SELECT * FROM milestones WHERE shipment_id = ? ORDER BY seq', shipmentId).map((m): Row => ({
    ...m,
    is_departure: !!m.is_departure,
    is_final: !!m.is_final,
  }));
}

export function getShipmentDetail(actor: Actor, idOrRef: string) {
  const access = shipmentAccess(idOrRef, actor);
  const s = access.shipment;
  const milestones = listMilestones(s.id);
  const tasks = all(
    `SELECT t.*, o.name AS assignee_name FROM tasks t LEFT JOIN organizations o ON o.id = t.assignee_org_id
      WHERE t.shipment_id = ? ORDER BY CASE t.status WHEN 'completed' THEN 1 WHEN 'cancelled' THEN 2 ELSE 0 END, t.due_at`,
    s.id,
  );
  const done = milestones.filter((m) => m.status === 'done' || m.status === 'skipped').length;
  const exporter = get('SELECT id, name, city, phone, email FROM organizations WHERE id = ?', s.exporter_org_id);
  const review = all('SELECT provider_org_id, rating FROM reviews WHERE shipment_id = ?', s.id);
  return {
    shipment: { ...s, exporter },
    access: { isOwner: access.isOwner, roles: access.roles, canWrite: access.canWrite },
    parties: listParties(s.id),
    milestones,
    tasks,
    checklist: documentChecklist(s),
    reviews: review,
    conversationId: ensureShipmentConversation(s.id),
    progress: milestones.length ? Math.round((done / milestones.length) * 100) : 0,
    stats: {
      openTasks: tasks.filter((t) => OPEN_TASK_STATUSES.includes(t.status)).length,
      overdueTasks: tasks.filter((t) => OPEN_TASK_STATUSES.includes(t.status) && t.due_at && t.due_at < now()).length,
      delayedMilestones: milestones.filter((m) => m.status === 'delayed').length,
      documents: scalar<number>(`SELECT COUNT(*) FROM documents WHERE shipment_id = ? AND status != 'superseded'`, s.id),
    },
  };
}

export function updateShipment(actor: Actor, idOrRef: string, patch: Partial<ShipmentInput> & { status?: 'cancelled' | 'planning' }) {
  const { shipment } = requireShipmentOwner(idOrRef, actor);
  const values: Row = { ...patch, updated_at: now() };
  if (patch.destination_country !== undefined) values.trade_lane = laneForCountry(patch.destination_country);
  updateById('shipments', shipment.id, values);
  const changed = Object.keys(patch).join(', ');
  publish({
    type: 'shipment.updated',
    actor,
    shipmentId: shipment.id,
    summary: patch.status === 'cancelled' ? `Shipment ${shipment.ref} cancelled` : `Shipment details updated (${changed})`,
    audienceOrgIds: shipmentOrgIds(shipment.id),
    notify:
      patch.status === 'cancelled' || patch.etd || patch.eta
        ? {
            orgIds: shipmentOrgIds(shipment.id),
            title: patch.status === 'cancelled' ? `${shipment.ref} was cancelled` : `${shipment.ref} schedule changed`,
            link: `/shipments/${shipment.id}`,
            severity: 'warning',
          }
        : undefined,
    data: { ref: shipment.ref, fields: Object.keys(patch) },
  });
  return get('SELECT * FROM shipments WHERE id = ?', shipment.id);
}

// ---------- parties ----------

export function addParty(actor: Actor, idOrRef: string, orgId: string, role: string) {
  const { shipment } = requireShipmentOwner(idOrRef, actor);
  const org = get<{ id: string; name: string; type: string }>('SELECT id, name, type FROM organizations WHERE id = ?', orgId);
  if (!org) throw notFound('Organisation');
  if (org.type !== 'provider') throw badRequest('Only logistics providers can be added as partners');
  const res = run(
    'INSERT OR IGNORE INTO shipment_parties (shipment_id, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
    shipment.id,
    orgId,
    role,
    actor.label,
    now(),
  );
  ensureShipmentConversation(shipment.id);
  if (res.changes) {
    publish({
      type: 'shipment.party_added',
      actor,
      shipmentId: shipment.id,
      summary: `${org.name} added as ${categoryLabel(role)}`,
      audienceOrgIds: shipmentOrgIds(shipment.id),
      notify: {
        orgIds: [orgId],
        title: `You were added to shipment ${shipment.ref}`,
        body: `${actor.orgName} added you as ${categoryLabel(role)} for "${shipment.title}"`,
        link: `/shipments/${shipment.id}`,
        severity: 'info',
      },
      data: { org_id: orgId, role },
    });
  }
  return listParties(shipment.id);
}

export function removeParty(actor: Actor, idOrRef: string, orgId: string, role: string) {
  const { shipment } = requireShipmentOwner(idOrRef, actor);
  if (role === 'exporter') throw badRequest('The exporter cannot be removed');
  const open = scalar<number>(
    `SELECT COUNT(*) FROM tasks WHERE shipment_id = ? AND assignee_org_id = ? AND status IN ('assigned','acknowledged','in_progress','blocked')`,
    shipment.id,
    orgId,
  );
  if (open) throw badRequest('Reassign or cancel this partner’s open tasks first');
  run('DELETE FROM shipment_parties WHERE shipment_id = ? AND org_id = ? AND role = ?', shipment.id, orgId, role);
  if (!get('SELECT 1 FROM shipment_parties WHERE shipment_id = ? AND org_id = ?', shipment.id, orgId)) {
    run(
      `DELETE FROM conversation_members WHERE org_id = ? AND conversation_id IN (SELECT id FROM conversations WHERE type = 'shipment' AND shipment_id = ?)`,
      orgId,
      shipment.id,
    );
  }
  publish({
    type: 'shipment.party_removed',
    actor,
    shipmentId: shipment.id,
    summary: `Partner removed (${categoryLabel(role)})`,
    audienceOrgIds: [...shipmentOrgIds(shipment.id), orgId],
  });
  return listParties(shipment.id);
}

// ---------- milestones ----------

export interface MilestonePatch {
  status?: MilestoneStatus;
  actual_at?: string | null;
  planned_at?: string | null;
  location?: string | null;
  note?: string | null;
}

/** Derive the shipment status from milestone progress. */
function recomputeShipmentStatus(shipmentId: string) {
  const s = get<{ status: string }>('SELECT status FROM shipments WHERE id = ?', shipmentId)!;
  if (s.status === 'cancelled') return s.status;
  const ms = all<{ status: string; is_departure: number; is_final: number }>(
    'SELECT status, is_departure, is_final FROM milestones WHERE shipment_id = ?',
    shipmentId,
  );
  const done = (m: { status: string }) => m.status === 'done';
  const next = ms.some((m) => m.is_final && done(m))
    ? 'delivered'
    : ms.some((m) => m.is_departure && done(m))
      ? 'in_transit'
      : ms.some(done)
        ? 'in_progress'
        : 'planning';
  if (next !== s.status) {
    run('UPDATE shipments SET status = ?, updated_at = ? WHERE id = ?', next, now(), shipmentId);
    if (next === 'delivered') {
      run(
        `UPDATE provider_profiles SET completed_jobs = completed_jobs + 1
          WHERE org_id IN (SELECT DISTINCT org_id FROM shipment_parties WHERE shipment_id = ? AND role != 'exporter')`,
        shipmentId,
      );
    }
  }
  return next;
}

function canUpdateMilestone(actor: Actor, access: { isOwner: boolean; roles: string[] }, milestone: Row) {
  if (access.isOwner || actor.isAdmin) return true;
  if (access.roles.includes(milestone.owner_role)) return true;
  // A provider explicitly assigned a task linked to this milestone may also update it.
  return !!get(
    'SELECT 1 FROM tasks WHERE shipment_id = ? AND milestone_code = ? AND assignee_org_id = ?',
    milestone.shipment_id,
    milestone.code,
    actor.orgId,
  );
}

export function updateMilestone(actor: Actor, shipmentIdOrRef: string, milestoneIdOrCode: string, patch: MilestonePatch) {
  const access = shipmentAccess(shipmentIdOrRef, actor);
  const s = access.shipment;
  const m = get('SELECT * FROM milestones WHERE shipment_id = ? AND (id = ? OR code = ?)', s.id, milestoneIdOrCode, milestoneIdOrCode);
  if (!m) throw notFound('Milestone');
  if (!canUpdateMilestone(actor, access, m)) {
    throw forbidden(`Only the ${categoryLabel(m.owner_role)} or the exporter can update "${m.label}"`);
  }
  const ts = now();
  let newStatus: string = m.status;
  tx(() => {
    const values: Row = { ...patch, updated_by_org: actor.orgId, updated_by_label: actor.label, source: actor.source, updated_at: ts };
    if (patch.status === 'done' && !patch.actual_at && !m.actual_at) values.actual_at = ts;
    if (patch.status === 'pending') values.actual_at = patch.actual_at ?? null;
    updateById('milestones', m.id, values);
    if (patch.status === 'done' || patch.status === 'skipped') {
      // Close the linked tasks - the work they track is done.
      run(
        `UPDATE tasks SET status = 'completed', completed_at = ?, updated_at = ?
          WHERE shipment_id = ? AND milestone_code = ? AND status IN ('assigned','acknowledged','in_progress','blocked')`,
        ts,
        ts,
        s.id,
        m.code,
      );
    }
    newStatus = recomputeShipmentStatus(s.id);
    run('UPDATE shipments SET updated_at = ? WHERE id = ?', ts, s.id);
  });

  const statusChanged = patch.status && patch.status !== m.status;
  const label = `${m.label}${patch.status ? ` → ${patch.status.replace('_', ' ')}` : ' updated'}`;
  if (statusChanged && patch.status === 'done') postSystemMessage(s.id, `✓ ${m.label}${patch.location ? ` at ${patch.location}` : ''} (by ${actor.orgName})`);
  const orgs = shipmentOrgIds(s.id);
  publish({
    type: 'milestone.updated',
    actor,
    shipmentId: s.id,
    summary: `${label}${patch.note ? ` - ${patch.note}` : ''}`,
    audienceOrgIds: orgs,
    notify: statusChanged
      ? {
          orgIds: orgs,
          title: `${s.ref}: ${label}`,
          body: patch.note ?? `Updated by ${actor.label}`,
          link: `/shipments/${s.id}`,
          severity: patch.status === 'delayed' ? 'critical' : patch.status === 'done' ? 'success' : 'info',
        }
      : undefined,
    data: { ref: s.ref, milestone: m.code, status: patch.status ?? m.status, actual_at: patch.actual_at, location: patch.location, shipment_status: newStatus },
  });
  if (newStatus !== s.status) {
    publish({
      type: 'shipment.updated',
      actor,
      shipmentId: s.id,
      summary: `Shipment status: ${s.status} → ${newStatus}`,
      audienceOrgIds: orgs,
      data: { ref: s.ref, status: newStatus },
    });
  }
  return get('SELECT * FROM milestones WHERE id = ?', m.id);
}

export function addMilestone(actor: Actor, shipmentIdOrRef: string, input: { label: string; owner_role: string; planned_at?: string | null; after_code?: string | null }) {
  const { shipment } = requireShipmentOwner(shipmentIdOrRef, actor);
  let seq = (scalar<number>('SELECT MAX(seq) FROM milestones WHERE shipment_id = ?', shipment.id) ?? 0) + 10;
  if (input.after_code) {
    const after = get<{ seq: number }>('SELECT seq FROM milestones WHERE shipment_id = ? AND code = ?', shipment.id, input.after_code);
    if (after) seq = after.seq + 1;
  }
  const code = `CUSTOM_${Date.now().toString(36).toUpperCase()}`;
  insert('milestones', {
    id: newId('mst'),
    shipment_id: shipment.id,
    code,
    label: input.label,
    seq,
    owner_role: input.owner_role,
    status: 'pending',
    planned_at: input.planned_at,
  });
  publish({
    type: 'milestone.added',
    actor,
    shipmentId: shipment.id,
    summary: `Milestone added: ${input.label}`,
    audienceOrgIds: shipmentOrgIds(shipment.id),
  });
  return listMilestones(shipment.id);
}

// ---------- activity & reviews ----------

export function listActivity(actor: Actor, shipmentIdOrRef: string) {
  const { shipment } = shipmentAccess(shipmentIdOrRef, actor);
  return all('SELECT * FROM activity WHERE shipment_id = ? ORDER BY created_at DESC LIMIT 300', shipment.id);
}

export function reviewProvider(actor: Actor, shipmentIdOrRef: string, input: { provider_org_id: string; rating: number; on_time: boolean; comment?: string }) {
  const { shipment } = requireShipmentOwner(shipmentIdOrRef, actor);
  if (shipment.status !== 'delivered') throw badRequest('You can rate partners once the shipment is delivered');
  if (!get('SELECT 1 FROM shipment_parties WHERE shipment_id = ? AND org_id = ?', shipment.id, input.provider_org_id)) {
    throw badRequest('That organisation is not a partner on this shipment');
  }
  tx(() => {
    run(
      `INSERT INTO reviews (id, shipment_id, provider_org_id, exporter_org_id, rating, on_time, comment, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (shipment_id, provider_org_id) DO UPDATE SET rating = excluded.rating, on_time = excluded.on_time, comment = excluded.comment`,
      newId('rev'),
      shipment.id,
      input.provider_org_id,
      actor.orgId,
      input.rating,
      input.on_time,
      input.comment ?? null,
      now(),
    );
    // Roll the review into the provider's performance profile (feeds Smart Matching).
    const agg = get<{ avg: number; n: number; ontime: number }>(
      'SELECT AVG(rating) AS avg, COUNT(*) AS n, AVG(on_time) AS ontime FROM reviews WHERE provider_org_id = ?',
      input.provider_org_id,
    )!;
    const base = get<{ rating: number; rating_count: number; on_time_rate: number }>(
      'SELECT rating, rating_count, on_time_rate FROM provider_profiles WHERE org_id = ?',
      input.provider_org_id,
    );
    if (base) {
      // Blend with the seeded/imported baseline so a single review does not swing the score wildly.
      const prior = Math.max(base.rating_count - agg.n, 0);
      const rating = prior ? (base.rating * prior + agg.avg * agg.n) / (prior + agg.n) : agg.avg;
      const onTime = (base.on_time_rate * 4 + agg.ontime) / 5;
      run(
        'UPDATE provider_profiles SET rating = ?, rating_count = ?, on_time_rate = ? WHERE org_id = ?',
        Math.round(rating * 100) / 100,
        prior + agg.n,
        Math.round(onTime * 1000) / 1000,
        input.provider_org_id,
      );
    }
  });
  publish({
    type: 'review.created',
    actor,
    shipmentId: shipment.id,
    summary: `Partner rated ${input.rating}★`,
    audienceOrgIds: [input.provider_org_id],
    notify: {
      orgIds: [input.provider_org_id],
      title: `${actor.orgName} rated you ${input.rating}★ for ${shipment.ref}`,
      body: input.comment ?? null,
      link: `/directory/${input.provider_org_id}`,
      severity: input.rating >= 4 ? 'success' : 'warning',
    },
  });
  return all('SELECT * FROM reviews WHERE shipment_id = ?', shipment.id);
}
