import { all, now, run } from '../db';
import { SYSTEM_ACTOR } from '../lib/actor';
import { publish } from '../lib/events';
import { shipmentOrgIds } from '../modules/shipments/access';
import { documentChecklist } from '../modules/documents/service';
import { categoryLabel } from '../../../shared/constants';

/**
 * Reminder & exception engine. Runs periodically and raises de-duplicated notifications
 * (each rule uses a dedupe key so a user is told once per condition).
 *
 *  R1  task assigned but not acknowledged for 12h         → reminder to assignee
 *  R2  task due within 24h                                 → reminder to assignee
 *  R3  task overdue                                        → exception to exporter + assignee
 *  R4  milestone planned date passed and not done          → milestone marked delayed, exception to all parties
 *  R5  required document missing within 48h of departure   → exception to the responsible party + exporter
 *  R6  quote expires within 24h on an open request          → reminder to exporter
 *  R7  service request "needed by" passed without award     → exception to exporter
 */
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** True the first time a condition key is seen; the scheduler acts once per condition. */
function firstTime(key: string) {
  return run('INSERT OR IGNORE INTO scheduler_marks (key, created_at) VALUES (?, ?)', key, now()).changes > 0;
}

function rule(name: string, fn: () => number) {
  try {
    return fn();
  } catch (e) {
    console.error(`[scheduler] rule ${name} failed`, e);
    return 0;
  }
}

export function runScheduler() {
  const t = Date.now();
  const ts = now();
  let raised = 0;

  raised += rule('R1', () => {
    const rows = all(
      `SELECT t.*, s.ref FROM tasks t JOIN shipments s ON s.id = t.shipment_id
        WHERE t.status = 'assigned' AND t.created_at < ? AND s.status NOT IN ('delivered','cancelled')`,
      iso(t - 12 * HOUR),
    );
    for (const r of rows) {
      if (!firstTime(`task-unack:${r.id}`)) continue;
      publish({
        type: 'reminder.task_unacknowledged',
        actor: SYSTEM_ACTOR,
        shipmentId: r.shipment_id,
        summary: `Reminder: "${r.title}" not yet acknowledged`,
        audienceOrgIds: [r.assignee_org_id],
        noActivity: true,
        notify: {
          orgIds: [r.assignee_org_id],
          title: `Please acknowledge: ${r.title}`,
          body: `Shipment ${r.ref} - assigned ${new Date(r.created_at).toLocaleString('en-IN')}`,
          link: `/shipments/${r.shipment_id}?tab=tasks`,
          severity: 'warning',
          dedupeKey: `task-unack:${r.id}`,
        },
      });
    }
    return rows.length;
  });

  raised += rule('R2', () => {
    const rows = all(
      `SELECT t.*, s.ref FROM tasks t JOIN shipments s ON s.id = t.shipment_id
        WHERE t.status IN ('assigned','acknowledged','in_progress') AND t.due_at BETWEEN ? AND ?`,
      ts,
      iso(t + 24 * HOUR),
    );
    for (const r of rows) {
      if (!firstTime(`task-due:${r.id}:${r.due_at}`)) continue;
      publish({
        type: 'reminder.task_due',
        actor: SYSTEM_ACTOR,
        shipmentId: r.shipment_id,
        summary: `Task due soon: ${r.title}`,
        audienceOrgIds: [r.assignee_org_id],
        noActivity: true,
        notify: {
          orgIds: [r.assignee_org_id],
          title: `Due within 24h: ${r.title}`,
          body: `Shipment ${r.ref} · due ${new Date(r.due_at).toLocaleString('en-IN')}`,
          link: `/shipments/${r.shipment_id}?tab=tasks`,
          severity: 'info',
          dedupeKey: `task-due:${r.id}:${r.due_at}`,
        },
      });
    }
    return rows.length;
  });

  raised += rule('R3', () => {
    const rows = all(
      `SELECT t.*, s.ref, s.exporter_org_id, o.name AS assignee_name FROM tasks t JOIN shipments s ON s.id = t.shipment_id
         LEFT JOIN organizations o ON o.id = t.assignee_org_id
        WHERE t.status IN ('assigned','acknowledged','in_progress','blocked') AND t.due_at < ? AND s.status NOT IN ('delivered','cancelled')`,
      ts,
    );
    for (const r of rows) {
      if (!firstTime(`task-overdue:${r.id}:${r.due_at}`)) continue;
      publish({
        type: 'exception.raised',
        actor: SYSTEM_ACTOR,
        shipmentId: r.shipment_id,
        summary: `Overdue: "${r.title}" (${r.assignee_name})`,
        audienceOrgIds: [r.exporter_org_id, r.assignee_org_id],
        notify: {
          orgIds: [r.exporter_org_id, r.assignee_org_id],
          title: `Overdue task on ${r.ref}: ${r.title}`,
          body: `Assigned to ${r.assignee_name}, was due ${new Date(r.due_at).toLocaleString('en-IN')}`,
          link: `/shipments/${r.shipment_id}?tab=tasks`,
          severity: 'critical',
          dedupeKey: `task-overdue:${r.id}:${r.due_at}`,
        },
        data: { kind: 'task_overdue', task_id: r.id, ref: r.ref },
      });
    }
    return rows.length;
  });

  raised += rule('R4', () => {
    const rows = all(
      `SELECT m.*, s.ref FROM milestones m JOIN shipments s ON s.id = m.shipment_id
        WHERE m.status IN ('pending','in_progress') AND m.planned_at < ? AND s.status NOT IN ('delivered','cancelled')`,
      iso(t - 6 * HOUR), // 6h grace period
    );
    for (const r of rows) {
      run(`UPDATE milestones SET status = 'delayed', updated_at = ?, source = 'system' WHERE id = ?`, ts, r.id);
      if (!firstTime(`ms-delayed:${r.id}:${r.planned_at}`)) continue;
      const orgs = shipmentOrgIds(r.shipment_id);
      publish({
        type: 'exception.raised',
        actor: SYSTEM_ACTOR,
        shipmentId: r.shipment_id,
        summary: `Milestone delayed: ${r.label} (planned ${new Date(r.planned_at).toLocaleDateString('en-IN')})`,
        audienceOrgIds: orgs,
        notify: {
          orgIds: orgs,
          title: `${r.ref}: "${r.label}" is delayed`,
          body: `Planned ${new Date(r.planned_at).toLocaleString('en-IN')}. Owner: ${categoryLabel(r.owner_role)}`,
          link: `/shipments/${r.shipment_id}`,
          severity: 'critical',
          dedupeKey: `ms-delayed:${r.id}`,
        },
        data: { kind: 'milestone_delayed', milestone: r.code, ref: r.ref },
      });
    }
    return rows.length;
  });

  raised += rule('R5', () => {
    const rows = all(
      `SELECT s.*, m.planned_at AS departure_at FROM shipments s JOIN milestones m ON m.shipment_id = s.id AND m.is_departure = 1
        WHERE s.status IN ('planning','in_progress') AND m.status != 'done' AND m.planned_at BETWEEN ? AND ?`,
      ts,
      iso(t + 48 * HOUR),
    );
    let n = 0;
    for (const s of rows) {
      for (const item of documentChecklist(s).filter((c) => c.status === 'missing' || c.status === 'rejected')) {
        if (!firstTime(`doc-missing:${s.id}:${item.type}:${item.status}`)) continue;
        const responsible =
          item.responsible === 'exporter'
            ? [s.exporter_org_id]
            : all<{ org_id: string }>('SELECT org_id FROM shipment_parties WHERE shipment_id = ? AND role = ?', s.id, item.responsible).map((p) => p.org_id);
        publish({
          type: 'exception.raised',
          actor: SYSTEM_ACTOR,
          shipmentId: s.id,
          summary: `${item.label} ${item.status} with departure due ${new Date(s.departure_at).toLocaleDateString('en-IN')}`,
          audienceOrgIds: [s.exporter_org_id, ...responsible],
          noActivity: true,
          notify: {
            orgIds: [s.exporter_org_id, ...responsible],
            title: `${s.ref}: ${item.label} ${item.status === 'missing' ? 'still missing' : 'was rejected'}`,
            body: `Departure planned ${new Date(s.departure_at).toLocaleString('en-IN')}. Responsible: ${categoryLabel(item.responsible)}`,
            link: `/shipments/${s.id}?tab=documents`,
            severity: 'warning',
            dedupeKey: `doc-missing:${s.id}:${item.type}`,
          },
          data: { kind: 'document_missing', doc_type: item.type, ref: s.ref },
        });
        n++;
      }
    }
    return n;
  });

  raised += rule('R6', () => {
    const rows = all(
      `SELECT q.*, r.ref, r.exporter_org_id, r.id AS rid, o.name AS provider_name FROM quotes q
         JOIN service_requests r ON r.id = q.request_id JOIN organizations o ON o.id = q.provider_org_id
        WHERE q.status = 'submitted' AND r.status = 'open' AND q.valid_until BETWEEN ? AND ?`,
      ts,
      iso(t + 24 * HOUR),
    );
    for (const q of rows) {
      if (!firstTime(`quote-exp:${q.id}`)) continue;
      publish({
        type: 'reminder.quote_expiring',
        actor: SYSTEM_ACTOR,
        requestId: q.rid,
        summary: `Quote from ${q.provider_name} expires soon`,
        audienceOrgIds: [q.exporter_org_id],
        noActivity: true,
        notify: {
          orgIds: [q.exporter_org_id],
          title: `Quote expiring: ${q.ref}`,
          body: `${q.provider_name}'s quote is valid until ${new Date(q.valid_until).toLocaleString('en-IN')}`,
          link: `/requests/${q.rid}`,
          severity: 'warning',
          dedupeKey: `quote-exp:${q.id}`,
        },
      });
    }
    return rows.length;
  });

  raised += rule('R7', () => {
    const rows = all(`SELECT * FROM service_requests WHERE status = 'open' AND needed_by < ?`, ts);
    for (const r of rows) {
      if (!firstTime(`req-late:${r.id}`)) continue;
      publish({
        type: 'exception.raised',
        actor: SYSTEM_ACTOR,
        requestId: r.id,
        summary: `Request ${r.ref} passed its needed-by date without an award`,
        audienceOrgIds: [r.exporter_org_id],
        noActivity: true,
        notify: {
          orgIds: [r.exporter_org_id],
          title: `${r.ref} not yet awarded`,
          body: `Needed by ${new Date(r.needed_by).toLocaleDateString('en-IN')}. Review quotes or invite more providers.`,
          link: `/requests/${r.id}`,
          severity: 'critical',
          dedupeKey: `req-late:${r.id}`,
        },
      });
    }
    return rows.length;
  });

  return raised;
}

export function startScheduler(intervalMs: number) {
  const tick = () => {
    const n = runScheduler();
    if (n) console.log(`[scheduler] evaluated ${n} reminder/exception condition(s)`);
  };
  setTimeout(tick, 3000).unref();
  return setInterval(tick, intervalMs).unref();
}
