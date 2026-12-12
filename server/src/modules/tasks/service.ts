import { and, asc, desc, eq, inArray, or } from 'drizzle-orm';
import { OPEN_TASK, TaskStatus, roleLabel, type TaskStatus as TStatus } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { milestones, promises, shipmentParties, shipments, taskDependencies, tasks } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, notFound, staleVersion } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { getAccess, requireActive } from '../shipments/access';
import { orgNames } from '../shipments/repository';
import { settlePromisesForTask, updateMilestone } from '../shipments/milestones';

type TaskRow = typeof tasks.$inferSelect;

export async function createTask(
  actor: Actor,
  shipmentId: string,
  input: { title: string; description?: string | null; assigneeOrgId: string; dueAt?: string | null; milestoneId?: string | null; dependsOn: string[]; priority: string },
) {
  return tx(async () => {
    const a = await getAccess(actor, shipmentId);
    requireActive(a);
    if (['cancelled', 'closed', 'delivered'].includes(a.shipment.status)) throw conflict(`This shipment is ${a.shipment.status}`);
    if (!a.isExporter && input.assigneeOrgId !== actor.orgId) throw forbidden('Partners can add tasks for themselves; ask the exporter to assign work to others');
    const [party] = await db()
      .select()
      .from(shipmentParties)
      .where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.orgId, input.assigneeOrgId), eq(shipmentParties.status, 'active')));
    if (!party) throw badRequest('You can only assign work to a partner who has joined this shipment');
    if (input.milestoneId) {
      const [m] = await db().select().from(milestones).where(and(eq(milestones.id, input.milestoneId), eq(milestones.shipmentId, shipmentId)));
      if (!m) throw badRequest('That step is not part of this shipment');
    }
    const deps = input.dependsOn.length ? await db().select().from(tasks).where(and(inArray(tasks.id, input.dependsOn), eq(tasks.shipmentId, shipmentId))) : [];
    if (deps.length !== input.dependsOn.length) throw badRequest('A task can only depend on other tasks of the same shipment');
    const id = newId('tsk');
    const [t] = await db()
      .insert(tasks)
      .values({
        id,
        shipmentId,
        milestoneId: input.milestoneId ?? null,
        title: input.title,
        description: input.description ?? null,
        assigneeOrgId: input.assigneeOrgId,
        assigneeRole: party.role,
        priority: input.priority,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        createdBy: actor.userId ?? 'system',
        createdByOrgId: actor.orgId ?? a.shipment.exporterOrgId,
        // tasks you create for yourself are accepted already
        status: input.assigneeOrgId === actor.orgId ? 'accepted' : 'assigned',
        acceptedAt: input.assigneeOrgId === actor.orgId ? new Date() : null,
      })
      .returning();
    if (deps.length) await db().insert(taskDependencies).values(deps.map((d) => ({ taskId: id, dependsOnTaskId: d.id })));
    await publish({
      type: 'task.assigned',
      actor,
      entity: 'task',
      entityId: id,
      shipmentId,
      summary: `Assigned "${input.title}" to the ${roleLabel(party.role)}`,
      data: { ref: a.shipment.ref, title: input.title, dueAt: input.dueAt ?? null },
      orgIds: [input.assigneeOrgId],
      notify: [{ orgIds: [input.assigneeOrgId], type: 'task', title: `New task on ${a.shipment.ref}: ${input.title}`, body: 'Please accept or decline it.', link: `/tasks?task=${id}` }],
    });
    return t!;
  });
}

/** Creates one task per milestone the role owns (seller-side steps). Dependencies mirror milestone prerequisites. */
export async function generateTasksForParty(actor: Actor, shipmentId: string, orgId: string, role: string) {
  const ms = await db().select().from(milestones).where(eq(milestones.shipmentId, shipmentId)).orderBy(asc(milestones.seq));
  const mine = ms.filter((m) => m.ownerRole === role && !['done', 'skipped'].includes(m.status));
  if (!mine.length) return [];
  const existing = await db().select().from(tasks).where(and(eq(tasks.shipmentId, shipmentId), inArray(tasks.status, OPEN_TASK)));
  const [s] = await db().select().from(shipments).where(eq(shipments.id, shipmentId));
  const created: TaskRow[] = [];
  for (const m of mine) {
    if (existing.some((t) => t.milestoneId === m.id && t.assigneeOrgId === orgId)) continue;
    const [t] = await db()
      .insert(tasks)
      .values({
        id: newId('tsk'),
        shipmentId,
        milestoneId: m.id,
        title: m.label,
        description: m.responsibility === 'buyer' ? 'Buyer-side step – update it for visibility if you handle it.' : null,
        assigneeOrgId: orgId,
        assigneeRole: role,
        dueAt: m.plannedAt,
        createdBy: actor.userId ?? 'system',
        createdByOrgId: s!.exporterOrgId,
      })
      .returning();
    created.push(t!);
  }
  // dependencies: task for milestone X depends on open tasks for X's prerequisite milestones
  const all = await db().select().from(tasks).where(and(eq(tasks.shipmentId, shipmentId), inArray(tasks.status, OPEN_TASK)));
  for (const t of created) {
    const m = ms.find((x) => x.id === t.milestoneId)!;
    const prereqIds = ms.filter((x) => m.after.includes(x.code)).map((x) => x.id);
    const depTasks = all.filter((x) => x.milestoneId && prereqIds.includes(x.milestoneId) && x.id !== t.id);
    if (depTasks.length) await db().insert(taskDependencies).values(depTasks.map((d) => ({ taskId: t.id, dependsOnTaskId: d.id }))).onConflictDoNothing();
  }
  // and later tasks of other partners that depend on these milestones
  for (const other of all.filter((x) => !created.some((c) => c.id === x.id) && x.milestoneId)) {
    const om = ms.find((x) => x.id === other.milestoneId);
    if (!om) continue;
    const prereqTaskIds = created.filter((c) => om.after.includes(ms.find((x) => x.id === c.milestoneId)?.code ?? '')).map((c) => c.id);
    if (prereqTaskIds.length) await db().insert(taskDependencies).values(prereqTaskIds.map((d) => ({ taskId: other.id, dependsOnTaskId: d }))).onConflictDoNothing();
  }
  return created;
}

async function withDetails(rows: TaskRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const deps = await db().select().from(taskDependencies).where(or(inArray(taskDependencies.taskId, ids), inArray(taskDependencies.dependsOnTaskId, ids)));
  const depIds = [...new Set(deps.map((d) => d.dependsOnTaskId))];
  const depTasks = depIds.length ? await db().select({ id: tasks.id, title: tasks.title, status: tasks.status, assigneeOrgId: tasks.assigneeOrgId }).from(tasks).where(inArray(tasks.id, depIds)) : [];
  const shipIds = [...new Set(rows.map((r) => r.shipmentId))];
  const ships = await db().select({ id: shipments.id, ref: shipments.ref, title: shipments.title }).from(shipments).where(inArray(shipments.id, shipIds));
  const names = await orgNames([...rows.map((r) => r.assigneeOrgId), ...depTasks.map((d) => d.assigneeOrgId)]);
  return rows.map((t) => {
    const dependsOn = deps.filter((d) => d.taskId === t.id).map((d) => depTasks.find((x) => x.id === d.dependsOnTaskId)!).filter(Boolean);
    const waitingOn = dependsOn.filter((d) => d.status !== 'done' && d.status !== 'cancelled');
    return {
      ...t,
      assigneeOrgName: names.get(t.assigneeOrgId) ?? null,
      shipment: ships.find((s) => s.id === t.shipmentId) ?? null,
      dependsOn: dependsOn.map((d) => ({ ...d, assigneeOrgName: names.get(d.assigneeOrgId) ?? null })),
      waitingOn: waitingOn.map((d) => d.id),
      nextStatuses: TaskStatus.next(t.status as TStatus),
      overdue: !!t.dueAt && t.dueAt.getTime() < Date.now() && OPEN_TASK.includes(t.status as TStatus),
    };
  });
}

export async function listShipmentTasks(actor: Actor, shipmentId: string) {
  await getAccess(actor, shipmentId);
  const rows = await db().select().from(tasks).where(eq(tasks.shipmentId, shipmentId)).orderBy(asc(tasks.dueAt), asc(tasks.createdAt));
  return withDetails(rows);
}

export async function listMyTasks(actor: Actor, opts: { status?: 'open' | 'done' | 'all' } = {}) {
  if (!actor.orgId) return [];
  const statusCond = opts.status === 'done' ? inArray(tasks.status, ['done', 'cancelled', 'declined']) : opts.status === 'all' ? undefined : inArray(tasks.status, OPEN_TASK);
  // tasks on shipments where my org is no longer active are not shown (access revoked)
  const activeShipIds = (await db().select({ id: shipmentParties.shipmentId }).from(shipmentParties).where(and(eq(shipmentParties.orgId, actor.orgId), eq(shipmentParties.status, 'active')))).map((r) => r.id);
  if (!activeShipIds.length) return [];
  const rows = await db()
    .select()
    .from(tasks)
    .where(and(eq(tasks.assigneeOrgId, actor.orgId), inArray(tasks.shipmentId, activeShipIds), statusCond))
    .orderBy(asc(tasks.dueAt), desc(tasks.createdAt))
    .limit(300);
  return withDetails(rows);
}

export interface TaskTransition {
  to: TStatus;
  reason?: string | null;
  version?: number;
  blockedOnType?: string | null;
  blockedOnId?: string | null;
}

export async function transitionTask(actor: Actor, taskId: string, input: TaskTransition) {
  return tx(async () => {
    const [t] = await db().select().from(tasks).where(eq(tasks.id, taskId)).for('update');
    if (!t) throw notFound('Task');
    const a = await getAccess(actor, t.shipmentId);
    if (actor.guest) {
      if (actor.guest.kind !== 'task' || actor.guest.targetId !== t.id) throw notFound('Task');
    } else requireActive(a);
    if (input.version != null && input.version !== t.version) throw staleVersion('This task');
    if (t.status === input.to) return t; // double click
    TaskStatus.assert(t.status as TStatus, input.to);
    const isAssignee = actor.orgId === t.assigneeOrgId || !!actor.guest;
    const isOwner = a.isExporter || actor.orgId === t.createdByOrgId;
    const assigneeMoves: TStatus[] = ['accepted', 'declined', 'in_progress', 'blocked', 'done'];
    if (assigneeMoves.includes(input.to) && !isAssignee && !(a.isExporter && input.to === 'done')) throw forbidden('Only the assigned partner can do that');
    if ((input.to === 'cancelled' || input.to === 'assigned') && !isOwner) throw forbidden('Only the person who assigned this task can do that');
    if ((input.to === 'declined' || input.to === 'blocked') && !input.reason) throw badRequest(input.to === 'declined' ? 'Say why you are declining' : 'Say what is blocking you');

    if (input.to === 'in_progress' || input.to === 'done') {
      const deps = await db().select({ id: tasks.id, title: tasks.title, status: tasks.status }).from(taskDependencies).innerJoin(tasks, eq(tasks.id, taskDependencies.dependsOnTaskId)).where(eq(taskDependencies.taskId, t.id));
      const open = deps.filter((d) => d.status !== 'done' && d.status !== 'cancelled');
      if (open.length) throw conflict(`Waiting for: ${open.map((d) => `"${d.title}"`).join(', ')}`, { waitingOn: open.map((d) => d.id) });
    }

    const now = new Date();
    const values: Partial<TaskRow> = { status: input.to, lastActivityAt: now, version: t.version + 1 };
    if (input.to === 'accepted') values.acceptedAt = now;
    if (input.to === 'in_progress') values.startedAt = t.startedAt ?? now;
    if (input.to === 'done') values.completedAt = now;
    if (input.to === 'declined') values.declineReason = input.reason ?? null;
    if (input.to === 'blocked') {
      values.blockedReason = input.reason ?? null;
      values.blockedOnType = input.blockedOnType ?? null;
      values.blockedOnId = input.blockedOnId ?? null;
    }
    if (input.to === 'in_progress' && t.status === 'blocked') {
      values.blockedReason = null;
      values.blockedOnType = null;
      values.blockedOnId = null;
    }

    // Completing a task linked to a milestone completes the milestone in the same transaction.
    if (input.to === 'done' && t.milestoneId) {
      const [m] = await db().select().from(milestones).where(eq(milestones.id, t.milestoneId));
      if (m && m.status !== 'done' && m.status !== 'skipped') {
        await db().update(tasks).set(values).where(eq(tasks.id, t.id));
        // the assignment itself authorises the step; prerequisites are still enforced
        await updateMilestone({ ...actor, kind: 'system' }, m.id, { status: 'done' });
      }
    }
    await db().update(tasks).set(values).where(eq(tasks.id, t.id));

    if (input.to === 'accepted' && t.dueAt) {
      await db().insert(promises).values({
        id: newId('prm'),
        shipmentId: t.shipmentId,
        orgId: t.assigneeOrgId,
        userId: actor.userId,
        taskId: t.id,
        milestoneId: t.milestoneId,
        statement: `${t.title}`,
        dueAt: t.dueAt,
        source: 'task_accept',
      });
    }
    if (input.to === 'done') await settlePromisesForTask(t.id, now);
    if (input.to === 'cancelled' || input.to === 'declined') {
      await db().update(promises).set({ status: 'cancelled', resolvedAt: now }).where(and(eq(promises.taskId, t.id), eq(promises.status, 'open')));
    }

    const s = a.shipment;
    const verb: Record<string, string> = { accepted: 'accepted', declined: 'declined', in_progress: 'started', blocked: 'is blocked on', done: 'completed', cancelled: 'cancelled', assigned: 're-assigned' };
    const toCreator = input.to !== 'assigned' && input.to !== 'cancelled';
    await publish({
      type: 'task.updated',
      actor,
      entity: 'task',
      entityId: t.id,
      shipmentId: s.id,
      summary: `${verb[input.to]} "${t.title}"${input.reason ? ` – ${input.reason}` : ''}`,
      data: { ref: s.ref, title: t.title, from: t.status, to: input.to },
      orgIds: [t.assigneeOrgId, t.createdByOrgId],
      notify: [
        {
          orgIds: (toCreator ? [t.createdByOrgId, s.exporterOrgId] : [t.assigneeOrgId]).filter((o) => o !== actor.orgId),
          type: 'task',
          title: `${actor.kind === 'guest' ? actor.guest?.label ?? 'Driver' : actor.orgName} ${verb[input.to]} "${t.title}" (${s.ref})`,
          body: input.reason ?? undefined,
          link: `/shipments/${s.id}?tab=tasks`,
          severity: input.to === 'declined' || input.to === 'blocked' ? 'warning' : 'info',
        },
      ],
    });
    return (await db().select().from(tasks).where(eq(tasks.id, t.id)))[0]!;
  });
}

export async function reassignTask(actor: Actor, taskId: string, assigneeOrgId: string) {
  return tx(async () => {
    const [t] = await db().select().from(tasks).where(eq(tasks.id, taskId)).for('update');
    if (!t) throw notFound('Task');
    const a = await getAccess(actor, t.shipmentId);
    if (!a.isExporter && actor.orgId !== t.createdByOrgId) throw forbidden('Only the person who assigned this task can re-assign it');
    TaskStatus.assert(t.status as TStatus, 'assigned');
    const [party] = await db().select().from(shipmentParties).where(and(eq(shipmentParties.shipmentId, t.shipmentId), eq(shipmentParties.orgId, assigneeOrgId), eq(shipmentParties.status, 'active')));
    if (!party) throw badRequest('Choose a partner who is on this shipment');
    await db().update(tasks).set({ status: 'assigned', assigneeOrgId, assigneeRole: party.role, declineReason: null, version: t.version + 1, lastActivityAt: new Date() }).where(eq(tasks.id, t.id));
    await publish({
      type: 'task.assigned',
      actor,
      entity: 'task',
      entityId: t.id,
      shipmentId: t.shipmentId,
      summary: `Re-assigned "${t.title}"`,
      orgIds: [assigneeOrgId],
      notify: [{ orgIds: [assigneeOrgId], type: 'task', title: `New task: ${t.title}`, link: `/tasks?task=${t.id}` }],
    });
    return { ok: true };
  });
}
