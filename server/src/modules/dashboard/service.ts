import { all, now, scalar } from '../../db';
import type { Actor } from '../../lib/actor';
import { listShipments } from '../shipments/service';

const OPEN = `('assigned','acknowledged','in_progress','blocked')`;

/** Role-specific control tower: KPIs, what needs attention, and what is coming up. */
export function dashboard(actor: Actor) {
  const ts = now();
  const in7d = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const shipments = listShipments(actor, { status: 'active' }).slice(0, 8);
  const visible = `(s.exporter_org_id = ? OR EXISTS (SELECT 1 FROM shipment_parties p WHERE p.shipment_id = s.id AND p.org_id = ?))`;

  const exceptions = all(
    `SELECT * FROM notifications WHERE user_id = ? AND severity IN ('warning','critical') AND read_at IS NULL ORDER BY created_at DESC LIMIT 8`,
    actor.userId,
  );
  const upcoming = all(
    `SELECT m.*, s.ref, s.id AS shipment_id, s.title AS shipment_title FROM milestones m JOIN shipments s ON s.id = m.shipment_id
      WHERE ${visible} AND m.status IN ('pending','in_progress','delayed') AND s.status NOT IN ('delivered','cancelled') AND m.planned_at <= ?
      ORDER BY m.planned_at LIMIT 10`,
    actor.orgId,
    actor.orgId,
    in7d,
  );

  if (actor.orgType === 'provider') {
    const myTasks = all(
      `SELECT t.*, s.ref AS shipment_ref, s.title AS shipment_title, e.name AS exporter_name FROM tasks t
         JOIN shipments s ON s.id = t.shipment_id JOIN organizations e ON e.id = s.exporter_org_id
        WHERE t.assignee_org_id = ? AND t.status IN ${OPEN} ORDER BY COALESCE(t.due_at, '9999') LIMIT 10`,
      actor.orgId,
    );
    const invitations = all(
      `SELECT r.id, r.ref, r.title, r.category, r.needed_by, r.created_at, e.name AS exporter_name, i.status AS invite_status, i.match_score
         FROM request_invites i JOIN service_requests r ON r.id = i.request_id JOIN organizations e ON e.id = r.exporter_org_id
        WHERE i.provider_org_id = ? AND i.status IN ('invited','viewed') AND r.status = 'open' ORDER BY r.created_at DESC LIMIT 8`,
      actor.orgId,
    );
    const won = scalar<number>(`SELECT COUNT(*) FROM quotes WHERE provider_org_id = ? AND status = 'accepted'`, actor.orgId);
    const decided = scalar<number>(`SELECT COUNT(*) FROM quotes WHERE provider_org_id = ? AND status IN ('accepted','rejected')`, actor.orgId);
    return {
      role: 'provider',
      kpis: {
        activeShipments: scalar<number>(
          `SELECT COUNT(DISTINCT s.id) FROM shipments s JOIN shipment_parties p ON p.shipment_id = s.id WHERE p.org_id = ? AND s.status NOT IN ('delivered','cancelled')`,
          actor.orgId,
        ),
        openTasks: scalar<number>(`SELECT COUNT(*) FROM tasks WHERE assignee_org_id = ? AND status IN ${OPEN}`, actor.orgId),
        unacknowledged: scalar<number>(`SELECT COUNT(*) FROM tasks WHERE assignee_org_id = ? AND status = 'assigned'`, actor.orgId),
        overdueTasks: scalar<number>(`SELECT COUNT(*) FROM tasks WHERE assignee_org_id = ? AND status IN ${OPEN} AND due_at < ?`, actor.orgId, ts),
        newInvitations: invitations.filter((i) => i.invite_status === 'invited').length,
        winRate: decided ? Math.round((won / decided) * 100) : null,
        openQuotes: scalar<number>(`SELECT COUNT(*) FROM quotes WHERE provider_org_id = ? AND status = 'submitted'`, actor.orgId),
      },
      myTasks,
      invitations,
      shipments,
      upcoming,
      exceptions,
    };
  }

  const pendingQuotes = all(
    `SELECT r.id, r.ref, r.title, r.category, r.needed_by,
            (SELECT COUNT(*) FROM quotes q WHERE q.request_id = r.id AND q.status = 'submitted') AS quote_count,
            (SELECT MIN(amount) FROM quotes q WHERE q.request_id = r.id AND q.status = 'submitted') AS best_amount,
            (SELECT currency FROM quotes q WHERE q.request_id = r.id AND q.status = 'submitted' ORDER BY amount LIMIT 1) AS best_currency
       FROM service_requests r WHERE r.exporter_org_id = ? AND r.status = 'open' ORDER BY r.created_at DESC LIMIT 8`,
    actor.orgId,
  );
  const attentionTasks = all(
    `SELECT t.*, s.ref AS shipment_ref, o.name AS assignee_name FROM tasks t JOIN shipments s ON s.id = t.shipment_id
       LEFT JOIN organizations o ON o.id = t.assignee_org_id
      WHERE s.exporter_org_id = ? AND (t.status = 'blocked' OR (t.status IN ${OPEN} AND t.due_at < ?))
      ORDER BY t.due_at LIMIT 8`,
    actor.orgId,
    ts,
  );
  return {
    role: 'exporter',
    kpis: {
      activeShipments: scalar<number>(`SELECT COUNT(*) FROM shipments WHERE exporter_org_id = ? AND status NOT IN ('delivered','cancelled')`, actor.orgId),
      inTransit: scalar<number>(`SELECT COUNT(*) FROM shipments WHERE exporter_org_id = ? AND status = 'in_transit'`, actor.orgId),
      openRequests: scalar<number>(`SELECT COUNT(*) FROM service_requests WHERE exporter_org_id = ? AND status = 'open'`, actor.orgId),
      quotesToReview: scalar<number>(
        `SELECT COUNT(*) FROM quotes q JOIN service_requests r ON r.id = q.request_id WHERE r.exporter_org_id = ? AND r.status = 'open' AND q.status = 'submitted'`,
        actor.orgId,
      ),
      delayedMilestones: scalar<number>(
        `SELECT COUNT(*) FROM milestones m JOIN shipments s ON s.id = m.shipment_id WHERE s.exporter_org_id = ? AND m.status = 'delayed' AND s.status NOT IN ('delivered','cancelled')`,
        actor.orgId,
      ),
      overdueTasks: scalar<number>(
        `SELECT COUNT(*) FROM tasks t JOIN shipments s ON s.id = t.shipment_id WHERE s.exporter_org_id = ? AND t.status IN ${OPEN} AND t.due_at < ?`,
        actor.orgId,
        ts,
      ),
      docsToReview: scalar<number>(
        `SELECT COUNT(*) FROM documents d JOIN shipments s ON s.id = d.shipment_id WHERE s.exporter_org_id = ? AND d.status = 'shared' AND d.uploaded_by_org != ?`,
        actor.orgId,
        actor.orgId,
      ),
      partners: scalar<number>(
        `SELECT COUNT(DISTINCT p.org_id) FROM shipment_parties p JOIN shipments s ON s.id = p.shipment_id WHERE s.exporter_org_id = ? AND p.role != 'exporter'`,
        actor.orgId,
      ),
    },
    pendingQuotes,
    attentionTasks,
    shipments,
    upcoming,
    exceptions,
  };
}
