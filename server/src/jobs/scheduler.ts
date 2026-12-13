import { syncAllDue } from '../modules/controlroom/external';
import { and, eq, gt, inArray, lt } from 'drizzle-orm';
import { CUTOFF_LABELS, CUTOFF_WARNING_HOURS, CutoffStatus, docTypeLabel, type CutoffKind } from '@softlink/shared';
import { db, tx } from '../db/client';
import {
  cutoffs, documentRequirements, documents, milestones, queries, quotes, requestInvites, schedulerMarks, serviceRequests, shipments, tasks,
} from '../db/schema';
import { SYSTEM } from '../lib/actor';
import { logger } from '../lib/logger';
import { publish } from '../platform/events';
import { escalateStale, raiseSystemException, resolveSystemException } from '../modules/exceptions/service';
import { scanShipmentDeadlocks } from '../modules/intelligence/deadlock';
import { markMissedPromises } from '../modules/intelligence/workspace';
import { orgsForRole } from '../modules/shipments/repository';

/**
 * The exception engine. Runs every SCHEDULER_INTERVAL_SECONDS; each rule is idempotent:
 * reminders fire once (scheduler_marks), exceptions are de-duplicated by key and auto-resolve
 * when their condition clears. All output goes through the event bus, so in-app alerts, email
 * and webhooks behave exactly as for user actions.
 */
const H = 3600_000;
const LIVE = ['planning', 'booked', 'in_transit', 'arrived'];

/** true the first time a key is seen – makes reminders fire exactly once, across restarts and workers. */
async function once(key: string) {
  const r = await db().insert(schedulerMarks).values({ key }).onConflictDoNothing().returning({ key: schedulerMarks.key });
  return r.length > 0;
}

const hoursText = (ms: number) => (ms < H ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / H)} h`);

export async function cutoffRule(now: Date) {
  const open = await db()
    .select({ c: cutoffs, ref: shipments.ref, exporterOrgId: shipments.exporterOrgId, status: shipments.status })
    .from(cutoffs)
    .innerJoin(shipments, eq(shipments.id, cutoffs.shipmentId))
    .where(and(eq(cutoffs.status, 'open'), lt(cutoffs.dueAt, new Date(now.getTime() + 48 * H)), inArray(shipments.status, LIVE)));
  let n = 0;
  for (const { c, ref, exporterOrgId } of open) {
    const label = CUTOFF_LABELS[c.kind as CutoffKind] ?? c.kind;
    const left = c.dueAt.getTime() - now.getTime();
    const owners = c.ownerRole === 'exporter' ? [exporterOrgId] : await orgsForRole(c.shipmentId, c.ownerRole);
    if (left <= 0) {
      await tx(async () => {
        CutoffStatus.assert('open', 'missed');
        await db().update(cutoffs).set({ status: 'missed' }).where(and(eq(cutoffs.id, c.id), eq(cutoffs.status, 'open')));
        await raiseSystemException({
          shipmentId: c.shipmentId,
          type: 'cutoff_risk',
          severity: 'critical',
          title: `${label} missed on ${ref}`,
          description: 'The cutoff passed before the step was completed. Ask the carrier for a late acceptance or plan a rollover to the next sailing.',
          ownerOrgId: owners[0] ?? exporterOrgId,
          dedupeKey: `cutoff:${c.id}`,
        });
      });
      n++;
      continue;
    }
    const due = CUTOFF_WARNING_HOURS.filter((h) => left <= h * H && !c.warnedHours.includes(h));
    if (!due.length) continue;
    const h = Math.min(...due);
    await tx(async () => {
      await db().update(cutoffs).set({ warnedHours: [...c.warnedHours, ...due] }).where(eq(cutoffs.id, c.id));
      await publish({
        type: 'cutoff.warning',
        actor: SYSTEM,
        entity: 'cutoff',
        entityId: c.id,
        shipmentId: c.shipmentId,
        summary: `${label} in ${hoursText(left)} (${ref})`,
        data: { ref, kind: c.kind, dueAt: c.dueAt.toISOString(), hoursLeft: Math.round(left / H) },
        notify: [{ orgIds: [...new Set([...owners, exporterOrgId])], type: 'cutoff', title: `${label} closes in ${hoursText(left)} – ${ref}`, link: `/shipments/${c.shipmentId}?tab=plan`, severity: h <= 6 ? 'critical' : h <= 24 ? 'warning' : 'info' }],
      });
      if (h <= 6)
        await raiseSystemException({
          shipmentId: c.shipmentId,
          type: 'cutoff_risk',
          severity: 'high',
          title: `${label} closes in ${hoursText(left)} on ${ref}`,
          description: 'The step that meets this cutoff is not done yet.',
          ownerOrgId: owners[0] ?? exporterOrgId,
          dedupeKey: `cutoff:${c.id}`,
        });
    });
    n++;
  }
  // cutoffs met or extended clear their exception
  const cleared = await db().select({ id: cutoffs.id }).from(cutoffs).where(and(eq(cutoffs.status, 'met'), gt(cutoffs.metAt, new Date(now.getTime() - 7 * 24 * H))));
  for (const c of cleared) await resolveSystemException(`cutoff:${c.id}`, SYSTEM, 'Cutoff met');
  return n;
}

/** Steps that should have happened by now (6 h grace), and arrivals past ETA. */
export async function delayRule(now: Date) {
  const late = await db()
    .select({ m: milestones, ref: shipments.ref, exporterOrgId: shipments.exporterOrgId })
    .from(milestones)
    .innerJoin(shipments, eq(shipments.id, milestones.shipmentId))
    .where(and(inArray(milestones.status, ['pending', 'in_progress', 'blocked']), lt(milestones.plannedAt, new Date(now.getTime() - 6 * H)), inArray(shipments.status, LIVE)));
  let n = 0;
  const byShipment = new Map<string, typeof late>();
  for (const r of late) byShipment.set(r.m.shipmentId, [...(byShipment.get(r.m.shipmentId) ?? []), r]);
  for (const [shipmentId, rows] of byShipment) {
    // report the earliest late step only: later steps are late *because* of it
    const first = rows.sort((a, b) => a.m.seq - b.m.seq)[0]!;
    const m = first.m;
    const lateBy = now.getTime() - m.plannedAt!.getTime();
    const owners = m.ownerRole === 'exporter' ? [first.exporterOrgId] : await orgsForRole(shipmentId, m.ownerRole);
    const { created } = await raiseSystemException({
      shipmentId,
      type: 'delay',
      severity: m.isDeparture || m.isArrival || lateBy > 48 * H ? 'high' : 'medium',
      title: `${m.label} is ${hoursText(lateBy)} late on ${first.ref}`,
      description: `Planned ${m.plannedAt!.toISOString().slice(0, 16).replace('T', ' ')} UTC.${rows.length > 1 ? ` ${rows.length - 1} later step(s) are also behind plan.` : ''}${m.blockedReason ? ` Blocked: ${m.blockedReason}` : ''}`,
      ownerOrgId: owners[0] ?? first.exporterOrgId,
      dedupeKey: `delay:${shipmentId}`,
      related: { milestoneId: m.id },
    });
    if (created) n++;
  }
  // shipments whose delay exception exists but nothing is late any more
  const open = await db().select({ id: shipments.id }).from(shipments).where(inArray(shipments.status, [...LIVE, 'delivered']));
  for (const s of open) if (!byShipment.has(s.id)) await resolveSystemException(`delay:${s.id}`, SYSTEM, 'Back on plan');
  return n;
}

export async function taskReminderRule(now: Date) {
  const open = await db().select({ t: tasks, ref: shipments.ref }).from(tasks).innerJoin(shipments, eq(shipments.id, tasks.shipmentId)).where(and(inArray(tasks.status, ['assigned', 'accepted', 'in_progress']), inArray(shipments.status, LIVE)));
  let n = 0;
  for (const { t, ref } of open) {
    if (t.status === 'assigned' && now.getTime() - t.createdAt.getTime() > 24 * H && (await once(`task-unaccepted:${t.id}`))) {
      await publish({ type: 'task.reminder', actor: SYSTEM, entity: 'task', entityId: t.id, shipmentId: t.shipmentId, summary: `Reminder: "${t.title}" not accepted after 24 h`, audit: false, notify: [{ orgIds: [t.assigneeOrgId], type: 'task', title: `Please accept or decline "${t.title}" (${ref})`, link: `/tasks?task=${t.id}`, severity: 'warning' }, { orgIds: [t.createdByOrgId], type: 'task', title: `"${t.title}" is still not accepted (${ref})`, link: `/shipments/${t.shipmentId}?tab=tasks` }] });
      n++;
    }
    if (t.dueAt && t.dueAt < now && (await once(`task-overdue:${t.id}:${t.dueAt.toISOString()}`))) {
      await publish({ type: 'task.overdue', actor: SYSTEM, entity: 'task', entityId: t.id, shipmentId: t.shipmentId, summary: `Overdue: "${t.title}"`, notify: [{ orgIds: [t.assigneeOrgId, t.createdByOrgId], type: 'task', title: `Overdue: ${t.title} (${ref})`, link: `/tasks?task=${t.id}`, severity: 'warning' }] });
      n++;
    }
    if (t.dueAt && t.dueAt > now && t.dueAt.getTime() - now.getTime() < 12 * H && t.status !== 'assigned' && (await once(`task-due:${t.id}:${t.dueAt.toISOString()}`))) {
      await publish({ type: 'task.reminder', actor: SYSTEM, entity: 'task', entityId: t.id, shipmentId: t.shipmentId, summary: `Due soon: "${t.title}"`, audit: false, notify: [{ orgIds: [t.assigneeOrgId], type: 'task', title: `Due in ${hoursText(t.dueAt.getTime() - now.getTime())}: ${t.title} (${ref})`, link: `/tasks?task=${t.id}` }] });
      n++;
    }
  }
  return n;
}

export async function queryReminderRule(now: Date) {
  const late = await db().select().from(queries).where(and(eq(queries.status, 'open'), lt(queries.dueAt, now)));
  let n = 0;
  for (const q of late) {
    if (!(await once(`query-overdue:${q.id}`))) continue;
    await publish({ type: 'query.overdue', actor: SYSTEM, entity: 'query', entityId: q.id, shipmentId: q.shipmentId, summary: `Query overdue: ${q.subject}`, notify: [{ orgIds: [q.ownerOrgId], type: 'message', title: `Answer overdue: ${q.subject}`, link: `/shipments/${q.shipmentId}?tab=queries`, severity: 'warning' }] });
    n++;
  }
  return n;
}

/** Quotes that lapse and requests whose deadline passed. */
export async function rfqRule(now: Date) {
  let n = 0;
  const expiring = await db().select({ q: quotes, r: serviceRequests }).from(quotes).innerJoin(serviceRequests, eq(serviceRequests.id, quotes.requestId)).where(and(eq(quotes.status, 'submitted'), lt(quotes.validUntil, new Date(now.getTime() + 24 * H))));
  for (const { q, r } of expiring) {
    if (q.validUntil < now) {
      await db().update(quotes).set({ status: 'expired', decidedAt: now }).where(and(eq(quotes.id, q.id), eq(quotes.status, 'submitted')));
      await publish({ type: 'quote.expired', actor: SYSTEM, entity: 'quote', entityId: q.id, shipmentId: r.shipmentId, summary: `A quote on ${r.ref} expired`, orgIds: [q.providerOrgId], notify: [{ orgIds: [q.providerOrgId], type: 'rfq', title: `Your quote on ${r.ref} expired – revise it if you still want the job`, link: `/requests/${r.id}` }] });
      n++;
    } else if (r.status === 'open' && (await once(`quote-expiring:${q.id}`))) {
      await publish({ type: 'quote.expiring', actor: SYSTEM, entity: 'quote', entityId: q.id, shipmentId: r.shipmentId, summary: `A quote on ${r.ref} expires within 24 h`, audit: false, notify: [{ orgIds: [r.exporterOrgId], type: 'rfq', title: `A quote on ${r.ref} expires in ${hoursText(q.validUntil.getTime() - now.getTime())}`, link: `/requests/${r.id}`, severity: 'warning' }] });
      n++;
    }
  }
  const pastDeadline = await db().select().from(serviceRequests).where(and(eq(serviceRequests.status, 'open'), lt(serviceRequests.quoteDeadline, now)));
  for (const r of pastDeadline) {
    if (!(await once(`rfq-deadline:${r.id}`))) continue;
    const got = await db().select({ id: quotes.id }).from(quotes).where(and(eq(quotes.requestId, r.id), eq(quotes.status, 'submitted')));
    const silent = await db().select({ orgId: requestInvites.orgId }).from(requestInvites).where(and(eq(requestInvites.requestId, r.id), eq(requestInvites.status, 'invited')));
    await publish({
      type: 'request.deadline',
      actor: SYSTEM,
      entity: 'request',
      entityId: r.id,
      shipmentId: r.shipmentId,
      summary: `Quote deadline passed for ${r.ref}: ${got.length} quote(s)`,
      notify: [{ orgIds: [r.exporterOrgId], type: 'rfq', title: got.length ? `${got.length} quote(s) on ${r.ref} – time to choose` : `No quotes on ${r.ref} yet – invite more providers or extend`, link: `/requests/${r.id}`, severity: got.length ? 'info' : 'warning' }],
    });
    if (silent.length) n++;
  }
  return n;
}

/**
 * Missing documents: a required document whose "needed before" step is next in line (all its
 * prerequisites done) or planned within 48 h, and that nobody has uploaded.
 */
export async function missingDocumentRule(now: Date) {
  const live = await db().select({ id: shipments.id, ref: shipments.ref, exporterOrgId: shipments.exporterOrgId }).from(shipments).where(inArray(shipments.status, LIVE));
  if (!live.length) return 0;
  const ids = live.map((s) => s.id);
  const reqs = await db().select().from(documentRequirements).where(and(inArray(documentRequirements.shipmentId, ids), eq(documentRequirements.required, true), eq(documentRequirements.waived, false)));
  const docs = await db().select({ shipmentId: documents.shipmentId, docType: documents.docType }).from(documents).where(and(inArray(documents.shipmentId, ids), inArray(documents.status, ['uploaded', 'approved'])));
  const ms = await db().select().from(milestones).where(inArray(milestones.shipmentId, ids));
  let n = 0;
  for (const r of reqs) {
    const key = `missingdoc:${r.shipmentId}:${r.docType}`;
    if (docs.some((d) => d.shipmentId === r.shipmentId && d.docType === r.docType)) {
      await resolveSystemException(key, SYSTEM, `${docTypeLabel(r.docType)} uploaded`);
      continue;
    }
    if (!r.neededBefore) continue;
    const target = ms.find((m) => m.shipmentId === r.shipmentId && m.code === r.neededBefore);
    if (!target || target.status === 'done' || target.status === 'skipped') continue;
    const done = new Set(ms.filter((m) => m.shipmentId === r.shipmentId && (m.status === 'done' || m.status === 'skipped')).map((m) => m.code));
    const nextInLine = target.after.every((c) => done.has(c));
    const soon = target.plannedAt && target.plannedAt.getTime() - now.getTime() < 48 * H;
    if (!nextInLine && !soon) continue;
    const s = live.find((x) => x.id === r.shipmentId)!;
    const owners = r.ownerRole === 'exporter' ? [s.exporterOrgId] : await orgsForRole(r.shipmentId, r.ownerRole);
    const { created } = await raiseSystemException({
      shipmentId: r.shipmentId,
      type: 'missing_document',
      severity: target.plannedAt && target.plannedAt < now ? 'high' : 'medium',
      title: `${docTypeLabel(r.docType)} missing before "${target.label}" (${s.ref})`,
      description: r.reason,
      ownerOrgId: owners[0] ?? s.exporterOrgId,
      dedupeKey: key,
    });
    if (created) n++;
  }
  return n;
}

export async function deadlockRule() {
  const live = await db().select({ id: shipments.id }).from(shipments).where(inArray(shipments.status, LIVE));
  let n = 0;
  for (const s of live) n += await scanShipmentDeadlocks(s.id);
  return n;
}

const RULES: [string, (now: Date) => Promise<number>][] = [
  ['cutoffs', cutoffRule],
  ['delays', delayRule],
  ['tasks', taskReminderRule],
  ['queries', queryReminderRule],
  ['promises', markMissedPromises],
  ['rfq', rfqRule],
  ['documents', missingDocumentRule],
  ['escalation', escalateStale],
  ['deadlocks', () => deadlockRule()],
  ['integrations', () => syncAllDue()],
];

export async function runSchedulerOnce(now = new Date()) {
  const out: Record<string, number | string> = {};
  for (const [name, rule] of RULES) {
    try {
      out[name] = await rule(now);
    } catch (err) {
      out[name] = 'error';
      logger.error({ err, rule: name }, 'scheduler rule failed');
    }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
let running = false;
export function startScheduler(intervalMs: number) {
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runSchedulerOnce();
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), intervalMs);
  setTimeout(() => void tick(), 3_000);
}
export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

