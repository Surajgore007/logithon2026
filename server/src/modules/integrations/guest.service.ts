import crypto from 'node:crypto';
import { all, get, insert, newId, now, run } from '../../db';
import { forbidden, HttpError, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { config } from '../../config';
import { publish } from '../../lib/events';
import { requireShipmentOwner } from '../shipments/access';
import { getTask, updateTask, type TaskPatch } from '../tasks/service';
import { updateMilestone, type MilestonePatch } from '../shipments/service';
import { addDocument, type UploadedFile } from '../documents/service';

/**
 * Assisted workflow for partners that are not (yet) on the platform or have no system integration:
 * the exporter generates a secure, expiring link for one task and shares it by WhatsApp / SMS / email.
 * The holder can acknowledge the task, update its status and milestone, and upload documents -
 * all recorded against the assignee organisation with source = 'guest'.
 */
const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export function createGuestLink(actor: Actor, taskId: string, input: { contact_label?: string | null; expires_in_days?: number }) {
  const task = getTask(taskId);
  requireShipmentOwner(task.shipment_id, actor);
  if (!task.assignee_org_id) throw new HttpError(400, 'Task has no assignee');
  const token = crypto.randomBytes(24).toString('base64url');
  const days = Math.min(Math.max(input.expires_in_days ?? 14, 1), 60);
  insert('guest_links', {
    id: newId('gst'),
    token_hash: hash(token),
    task_id: task.id,
    shipment_id: task.shipment_id,
    org_id: task.assignee_org_id,
    contact_label: input.contact_label ?? null,
    created_by_label: actor.label,
    created_at: now(),
    expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
  });
  publish({
    type: 'guest_link.created',
    actor,
    shipmentId: task.shipment_id,
    summary: `Secure update link created for "${task.title}"${input.contact_label ? ` (sent to ${input.contact_label})` : ''}`,
    audienceOrgIds: [],
  });
  const url = `${config.publicUrl}/guest/${token}`;
  const message = `${actor.orgName} has assigned you "${task.title}" for shipment ${task.shipment_ref}. Acknowledge and update it here: ${url}`;
  return { url, expires_in_days: days, share: { whatsapp: `https://wa.me/?text=${encodeURIComponent(message)}`, message } };
}

export function listGuestLinks(actor: Actor, taskId: string) {
  const task = getTask(taskId);
  requireShipmentOwner(task.shipment_id, actor);
  return all(
    'SELECT id, contact_label, created_by_label, created_at, expires_at, last_used_at, revoked_at FROM guest_links WHERE task_id = ? ORDER BY created_at DESC',
    taskId,
  );
}

export function revokeGuestLink(actor: Actor, linkId: string) {
  const link = get('SELECT * FROM guest_links WHERE id = ?', linkId);
  if (!link) throw notFound('Link');
  requireShipmentOwner(link.shipment_id, actor);
  run('UPDATE guest_links SET revoked_at = ? WHERE id = ?', now(), linkId);
}

/** Resolve a token into a scoped actor acting for the assignee organisation. */
export function resolveGuest(token: string) {
  const link = get('SELECT * FROM guest_links WHERE token_hash = ?', hash(token));
  if (!link || link.revoked_at) throw new HttpError(404, 'This link is invalid or has been revoked');
  if (link.expires_at < now()) throw new HttpError(410, 'This link has expired. Ask the exporter for a new one.');
  run('UPDATE guest_links SET last_used_at = ? WHERE id = ?', now(), link.id);
  const org = get<{ id: string; name: string; type: 'provider' | 'exporter' }>('SELECT id, name, type FROM organizations WHERE id = ?', link.org_id)!;
  const actor: Actor = {
    userId: null,
    orgId: org.id,
    orgType: org.type,
    orgName: org.name,
    label: `${link.contact_label ?? org.name} (${org.name}, via secure link)`,
    source: 'guest',
    isAdmin: false,
  };
  return { link, actor };
}

export function guestView(token: string) {
  const { link, actor } = resolveGuest(token);
  const task = getTask(link.task_id);
  const shipment = get(
    `SELECT s.ref, s.title, s.mode, s.commodity, s.origin_city, s.origin_port, s.destination_port, s.destination_country,
            s.container_type, s.container_count, s.gross_weight_kg, s.packages, s.ready_date, s.etd, s.status, o.name AS exporter_name, o.phone AS exporter_phone
       FROM shipments s JOIN organizations o ON o.id = s.exporter_org_id WHERE s.id = ?`,
    link.shipment_id,
  );
  const milestone = task.milestone_code
    ? get('SELECT code, label, status, planned_at, actual_at, location FROM milestones WHERE shipment_id = ? AND code = ?', link.shipment_id, task.milestone_code)
    : null;
  const documents = all(
    `SELECT id, doc_type, title, file_name, created_at FROM documents WHERE shipment_id = ? AND uploaded_by_org = ? AND status != 'superseded' ORDER BY created_at DESC`,
    link.shipment_id,
    actor.orgId,
  );
  return {
    actingAs: actor.orgName,
    expiresAt: link.expires_at,
    task: {
      id: task.id,
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      due_at: task.due_at,
      blocked_reason: task.blocked_reason,
    },
    shipment,
    milestone,
    documents,
  };
}

export function guestUpdateTask(token: string, patch: Pick<TaskPatch, 'status' | 'blocked_reason' | 'note'>) {
  const { link, actor } = resolveGuest(token);
  return updateTask(actor, link.task_id, patch);
}

export function guestUpdateMilestone(token: string, patch: MilestonePatch) {
  const { link, actor } = resolveGuest(token);
  const task = getTask(link.task_id);
  if (!task.milestone_code) throw forbidden('This task is not linked to a milestone');
  return updateMilestone(actor, link.shipment_id, task.milestone_code, patch);
}

export function guestUpload(token: string, file: UploadedFile, docType: string) {
  const { link, actor } = resolveGuest(token);
  return addDocument(actor, link.shipment_id, file, { doc_type: docType, task_id: link.task_id });
}
