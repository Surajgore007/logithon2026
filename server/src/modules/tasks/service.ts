import { all, get, insert, newId, now, run, tx, updateById, type Row } from '../../db';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { publish } from '../../lib/events';
import { requireShipmentOwner, shipmentAccess, shipmentOrgIds } from '../shipments/access';
import { updateMilestone } from '../shipments/service';
import { ensureShipmentConversation } from '../messages/service';
import { categoryLabel, OPEN_TASK_STATUSES, type TaskPriority, type TaskStatus } from '../../../../shared/constants';

export interface TaskInput {
  title: string;
  description?: string | null;
  category?: string | null;
  assignee_org_id: string;
  milestone_code?: string | null;
  priority?: TaskPriority;
  due_at?: string | null;
}

const withNames = (where: string) =>
  `SELECT t.*, o.name AS assignee_name, s.ref AS shipment_ref, s.title AS shipment_title, s.exporter_org_id,
          e.name AS exporter_name
     FROM tasks t JOIN shipments s ON s.id = t.shipment_id
     LEFT JOIN organizations o ON o.id = t.assignee_org_id
     LEFT JOIN organizations e ON e.id = s.exporter_org_id
    WHERE ${where}`;

export function getTask(id: string) {
  const t = get(withNames('t.id = ?'), id);
  if (!t) throw notFound('Task');
  return t;
}

/** Internal: create a task without permission checks (used by quote award automation). */
export function insertTask(actor: Actor, shipmentId: string, input: TaskInput) {
  const id = newId('tsk');
  const ts = now();
  insert('tasks', {
    id,
    shipment_id: shipmentId,
    title: input.title,
    description: input.description ?? null,
    category: input.category ?? null,
    assignee_org_id: input.assignee_org_id,
    milestone_code: input.milestone_code ?? null,
    priority: input.priority ?? 'normal',
    due_at: input.due_at ?? null,
    status: 'assigned',
    created_by_org: actor.orgId,
    created_by_label: actor.label,
    created_at: ts,
    updated_at: ts,
  });
  return id;
}

function announceAssigned(actor: Actor, shipment: Row, taskId: string) {
  const t = getTask(taskId);
  publish({
    type: 'task.assigned',
    actor,
    shipmentId: shipment.id,
    summary: `Task "${t.title}" assigned to ${t.assignee_name}`,
    audienceOrgIds: shipmentOrgIds(shipment.id),
    notify: {
      orgIds: [t.assignee_org_id],
      title: `New task on ${shipment.ref}: ${t.title}`,
      body: t.due_at ? `Due ${new Date(t.due_at).toLocaleDateString('en-IN')}. Please acknowledge.` : 'Please acknowledge.',
      link: `/shipments/${shipment.id}?tab=tasks`,
      severity: t.priority === 'urgent' ? 'warning' : 'info',
    },
    data: { task_id: t.id, ref: shipment.ref, title: t.title, assignee_org_id: t.assignee_org_id, due_at: t.due_at, milestone_code: t.milestone_code },
  });
}

export function createTask(actor: Actor, shipmentIdOrRef: string, input: TaskInput) {
  const { shipment } = requireShipmentOwner(shipmentIdOrRef, actor);
  const assignee = get<{ id: string; type: string }>('SELECT id, type FROM organizations WHERE id = ?', input.assignee_org_id);
  if (!assignee) throw notFound('Assignee organisation');
  if (input.milestone_code && !get('SELECT 1 FROM milestones WHERE shipment_id = ? AND code = ?', shipment.id, input.milestone_code)) {
    throw badRequest('Unknown milestone for this shipment');
  }
  const id = tx(() => {
    // Assigning work makes the provider a party of the shipment, so it can see the workspace.
    if (assignee.type === 'provider') {
      run(
        'INSERT OR IGNORE INTO shipment_parties (shipment_id, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
        shipment.id,
        assignee.id,
        input.category ?? 'freight_forwarder',
        actor.label,
        now(),
      );
      ensureShipmentConversation(shipment.id);
    }
    return insertTask(actor, shipment.id, input);
  });
  announceAssigned(actor, shipment, id);
  return getTask(id);
}

export interface TaskFilters {
  scope?: 'assigned_to_me' | 'created_by_me' | 'all';
  status?: string;
  shipmentId?: string;
}

export function listTasks(actor: Actor, f: TaskFilters = {}) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.scope === 'assigned_to_me') {
    where.push('t.assignee_org_id = ?');
    params.push(actor.orgId);
  } else if (f.scope === 'created_by_me') {
    where.push('s.exporter_org_id = ?');
    params.push(actor.orgId);
  } else if (!actor.isAdmin) {
    where.push('(t.assignee_org_id = ? OR s.exporter_org_id = ?)');
    params.push(actor.orgId, actor.orgId);
  }
  if (f.status === 'open') where.push(`t.status IN ('assigned','acknowledged','in_progress','blocked')`);
  else if (f.status === 'overdue') {
    where.push(`t.status IN ('assigned','acknowledged','in_progress','blocked') AND t.due_at < ?`);
    params.push(now());
  } else if (f.status) {
    where.push('t.status = ?');
    params.push(f.status);
  }
  if (f.shipmentId) {
    where.push('t.shipment_id = ?');
    params.push(f.shipmentId);
  }
  return all(
    `${withNames(where.length ? where.join(' AND ') : '1=1')}
     ORDER BY CASE t.status WHEN 'blocked' THEN 0 WHEN 'assigned' THEN 1 WHEN 'acknowledged' THEN 2 WHEN 'in_progress' THEN 3 ELSE 4 END,
              COALESCE(t.due_at, '9999') LIMIT 500`,
    ...params,
  );
}

export interface TaskPatch {
  status?: TaskStatus;
  blocked_reason?: string | null;
  title?: string;
  description?: string | null;
  priority?: TaskPriority;
  due_at?: string | null;
  assignee_org_id?: string;
  note?: string | null;
}

const ASSIGNEE_TRANSITIONS: Record<string, TaskStatus[]> = {
  assigned: ['acknowledged', 'in_progress', 'blocked', 'completed'],
  acknowledged: ['in_progress', 'blocked', 'completed'],
  in_progress: ['blocked', 'completed'],
  blocked: ['in_progress', 'completed'],
  completed: ['in_progress'],
  cancelled: [],
};

export function updateTask(actor: Actor, taskId: string, patch: TaskPatch) {
  const t = getTask(taskId);
  const access = shipmentAccess(t.shipment_id, actor);
  const isAssignee = t.assignee_org_id === actor.orgId;
  const isOwner = access.isOwner || actor.isAdmin;
  if (!isOwner && !isAssignee) throw forbidden('Only the exporter or the assigned partner can update this task');

  const ownerOnly = ['title', 'description', 'priority', 'due_at', 'assignee_org_id'] as const;
  if (!isOwner && ownerOnly.some((k) => patch[k] !== undefined)) throw forbidden('Only the exporter can edit task details');
  if (patch.status && !isOwner && !ASSIGNEE_TRANSITIONS[t.status]?.includes(patch.status)) {
    throw badRequest(`Cannot move a task from ${t.status} to ${patch.status}`);
  }
  if (patch.status === 'blocked' && !patch.blocked_reason) throw badRequest('Please give a reason when marking a task as blocked');

  const ts = now();
  const values: Row = {
    title: patch.title,
    description: patch.description,
    priority: patch.priority,
    due_at: patch.due_at,
    assignee_org_id: patch.assignee_org_id,
    status: patch.status,
    blocked_reason: patch.status === 'blocked' ? patch.blocked_reason : patch.status ? null : undefined,
    updated_at: ts,
  };
  if (patch.status === 'acknowledged' || (patch.status && !t.acknowledged_at && patch.status !== 'cancelled')) values.acknowledged_at = t.acknowledged_at ?? ts;
  if (patch.status === 'completed') values.completed_at = ts;
  if (patch.status && patch.status !== 'completed') values.completed_at = null;
  updateById('tasks', taskId, values);

  // Completing a task tied to a milestone completes the milestone (with the assignee as author).
  if (patch.status === 'completed' && t.milestone_code) {
    const m = get<{ status: string }>('SELECT status FROM milestones WHERE shipment_id = ? AND code = ?', t.shipment_id, t.milestone_code);
    if (m && m.status !== 'done') updateMilestone(actor, t.shipment_id, t.milestone_code, { status: 'done', note: patch.note ?? null });
  }

  const updated = getTask(taskId);
  const orgs = shipmentOrgIds(t.shipment_id);
  const other = isAssignee ? [t.exporter_org_id] : [t.assignee_org_id];
  if (patch.assignee_org_id && patch.assignee_org_id !== t.assignee_org_id) other.push(patch.assignee_org_id);
  const statusText = patch.status ? patch.status.replace('_', ' ') : 'updated';
  publish({
    type: 'task.updated',
    actor,
    shipmentId: t.shipment_id,
    summary: `Task "${t.title}" ${statusText}${patch.status === 'blocked' ? `: ${patch.blocked_reason}` : ''}${patch.note ? ` - ${patch.note}` : ''}`,
    audienceOrgIds: orgs,
    notify: patch.status
      ? {
          orgIds: other,
          title: `${t.shipment_ref}: "${t.title}" ${statusText}`,
          body: patch.status === 'blocked' ? `Blocked: ${patch.blocked_reason}` : `By ${actor.label}`,
          link: `/shipments/${t.shipment_id}?tab=tasks`,
          severity: patch.status === 'blocked' ? 'critical' : patch.status === 'completed' ? 'success' : 'info',
        }
      : undefined,
    data: { task_id: taskId, ref: t.shipment_ref, status: updated.status, previous_status: t.status, assignee_org_id: updated.assignee_org_id },
  });
  return updated;
}

/** Auto-generate tasks for a newly appointed provider from the milestones it owns. */
export function generateTasksForParty(actor: Actor, shipmentId: string, providerOrgId: string, category: string) {
  const ms = all<{ code: string; label: string; planned_at: string | null; status: string }>(
    `SELECT code, label, planned_at, status FROM milestones WHERE shipment_id = ? AND owner_role = ? AND status NOT IN ('done','skipped') ORDER BY seq`,
    shipmentId,
    category,
  );
  const ids: string[] = [];
  for (const m of ms) {
    const exists = get(
      `SELECT 1 FROM tasks WHERE shipment_id = ? AND milestone_code = ? AND status IN ('assigned','acknowledged','in_progress','blocked')`,
      shipmentId,
      m.code,
    );
    if (exists) continue;
    ids.push(
      insertTask(actor, shipmentId, {
        title: m.label,
        description: `Complete "${m.label}" and update the milestone. Upload any supporting documents.`,
        category,
        assignee_org_id: providerOrgId,
        milestone_code: m.code,
        due_at: m.planned_at,
      }),
    );
  }
  return ids;
}

export function announceGeneratedTasks(actor: Actor, shipment: Row, providerOrgId: string, category: string, count: number) {
  if (!count) return;
  publish({
    type: 'task.assigned',
    actor,
    shipmentId: shipment.id,
    summary: `${count} ${categoryLabel(category)} task${count > 1 ? 's' : ''} assigned automatically`,
    audienceOrgIds: shipmentOrgIds(shipment.id),
    notify: {
      orgIds: [providerOrgId],
      title: `${count} new task${count > 1 ? 's' : ''} on ${shipment.ref}`,
      body: 'Please review and acknowledge your assigned activities.',
      link: `/shipments/${shipment.id}?tab=tasks`,
    },
    data: { ref: shipment.ref, assignee_org_id: providerOrgId, count },
  });
}

export const isOpen = (status: string) => OPEN_TASK_STATUSES.includes(status as TaskStatus);
