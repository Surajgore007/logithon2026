import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/client';
import { infoRequests, queries, taskDependencies, tasks } from '../../db/schema';
import { SYSTEM, type Actor } from '../../lib/actor';
import { getAccess, requireActive } from '../shipments/access';
import { getShipment, orgNames } from '../shipments/repository';
import { raiseSystemException, resolveSystemException } from '../exceptions/service';

/**
 * Deadlock Breaker. Builds a wait-for graph of open work on a shipment and finds
 *  - cycles: A waits for B … waits for A (nobody can move), and
 *  - stalls: work that has waited too long, traced to the first item that is not itself waiting,
 * then names the company that must act and what it should do.
 *
 * Edges: task → task it depends on (hard) · task → item it is declared "blocked on" (soft) ·
 * queries and information requests wait on their owner only (they are answerable now).
 */
export interface WaitNode {
  id: string;
  kind: 'task' | 'query' | 'info_request';
  label: string;
  ownerOrgId: string;
  status: string;
  lastActivityAt: Date;
  dueAt?: Date | null;
  /** [targetId, 'hard' | 'soft'] */
  waitsOn: [string, 'hard' | 'soft'][];
}

export interface Finding {
  kind: 'cycle' | 'stall';
  nodeIds: string[];
  chain: string[];
  mustActOrgId: string;
  action: string;
  waitingHours: number;
}

export const STALL_HOURS = 24;

const verbFor = (n: WaitNode) =>
  n.kind === 'query' ? `answer the query "${n.label}"` : n.kind === 'info_request' ? `answer the information request "${n.label}"` : n.status === 'assigned' ? `accept or decline "${n.label}"` : `complete "${n.label}"`;

export function detectDeadlocks(nodes: WaitNode[], now = new Date(), stallHours = STALL_HOURS): Finding[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const findings: Finding[] = [];
  const hours = (d: Date) => Math.max(0, Math.round((now.getTime() - d.getTime()) / 3600_000));

  // 1. cycles (iterative DFS with colouring; each cycle reported once by its sorted member set)
  const seen = new Set<string>();
  const color = new Map<string, 0 | 1 | 2>();
  for (const start of nodes) {
    if (color.get(start.id)) continue;
    const stack: { id: string; i: number }[] = [{ id: start.id, i: 0 }];
    const path: string[] = [start.id];
    color.set(start.id, 1);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const node = byId.get(top.id)!;
      const edge = node.waitsOn[top.i++];
      if (!edge) {
        color.set(top.id, 2);
        stack.pop();
        path.pop();
        continue;
      }
      const next = edge[0];
      if (!byId.has(next)) continue;
      const c = color.get(next) ?? 0;
      if (c === 0) {
        color.set(next, 1);
        stack.push({ id: next, i: 0 });
        path.push(next);
      } else if (c === 1) {
        const cycle = path.slice(path.indexOf(next));
        const key = [...cycle].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const members = cycle.map((id) => byId.get(id)!);
        // Break the loop at a soft "blocked on" edge: that declaration is the one that can be withdrawn.
        let breaker = members[0]!;
        for (let k = 0; k < members.length; k++) {
          const m = members[k]!;
          const to = members[(k + 1) % members.length]!;
          if (m.waitsOn.some(([t, w]) => t === to.id && w === 'soft')) {
            breaker = m;
            break;
          }
        }
        const oldest = Math.min(...members.map((m) => m.lastActivityAt.getTime()));
        findings.push({
          kind: 'cycle',
          nodeIds: cycle,
          chain: [...members.map((m) => m.label), members[0]!.label],
          mustActOrgId: breaker.ownerOrgId,
          action: `Circular wait. Unblock "${breaker.label}" – it waits for work that is itself waiting for it – or ask the exporter to change the plan`,
          waitingHours: hours(new Date(oldest)),
        });
      }
    }
  }
  const inCycle = new Set(findings.flatMap((f) => f.nodeIds));

  // 2. stalls: blocked tasks (and unanswered items) older than the threshold, traced to the root
  for (const n of nodes) {
    if (inCycle.has(n.id)) continue;
    const waited = hours(n.lastActivityAt);
    const overdue = n.dueAt && n.dueAt < now;
    const stalled = (n.kind === 'task' && n.status === 'blocked' && waited >= stallHours) || (n.kind !== 'task' && (waited >= stallHours || overdue));
    if (!stalled) continue;
    // follow the first open edge until an item that is not itself waiting
    const chain = [n];
    let cur = n;
    const visited = new Set([n.id]);
    for (;;) {
      const next = cur.waitsOn.map(([t]) => byId.get(t)).find((x) => x && !visited.has(x.id));
      if (!next) break;
      chain.push(next);
      visited.add(next.id);
      cur = next;
    }
    const root = chain[chain.length - 1]!;
    // a blocked task with no known target: its own owner must say what it is waiting for
    const action =
      root === n && n.kind === 'task'
        ? `"${n.label}" has been blocked for ${waited}h${n.waitsOn.length ? '' : ' without saying on what'} – update it or raise a query`
        : `${verbFor(root)} – ${chain.length > 1 ? `${chain.length - 1} item(s) are waiting on it` : `open for ${waited}h`}`;
    findings.push({ kind: 'stall', nodeIds: chain.map((c) => c.id), chain: chain.map((c) => c.label), mustActOrgId: root.ownerOrgId, action, waitingHours: waited });
  }
  // de-duplicate stalls that share the same root (report the longest chain)
  const byRoot = new Map<string, Finding>();
  for (const f of findings) {
    const k = f.kind === 'cycle' ? `c:${f.nodeIds.join()}` : `s:${f.nodeIds[f.nodeIds.length - 1]}`;
    const prev = byRoot.get(k);
    if (!prev || f.nodeIds.length > prev.nodeIds.length) byRoot.set(k, f);
  }
  return [...byRoot.values()].sort((a, b) => (a.kind === b.kind ? b.waitingHours - a.waitingHours : a.kind === 'cycle' ? -1 : 1));
}

export async function loadWaitGraph(shipmentId: string): Promise<WaitNode[]> {
  const s = (await getShipment(shipmentId))!;
  const open = await db().select().from(tasks).where(and(eq(tasks.shipmentId, shipmentId), inArray(tasks.status, ['assigned', 'accepted', 'in_progress', 'blocked'])));
  const deps = open.length ? await db().select().from(taskDependencies).where(inArray(taskDependencies.taskId, open.map((t) => t.id))) : [];
  const qs = await db().select().from(queries).where(and(eq(queries.shipmentId, shipmentId), inArray(queries.status, ['open'])));
  const irs = await db().select().from(infoRequests).where(and(eq(infoRequests.shipmentId, shipmentId), eq(infoRequests.status, 'open')));
  const nodes: WaitNode[] = open.map((t) => ({
    id: t.id,
    kind: 'task',
    label: t.title,
    ownerOrgId: t.assigneeOrgId,
    status: t.status,
    lastActivityAt: t.lastActivityAt,
    dueAt: t.dueAt,
    waitsOn: [
      ...deps.filter((d) => d.taskId === t.id).map((d) => [d.dependsOnTaskId, 'hard'] as [string, 'hard']),
      ...(t.status === 'blocked' && t.blockedOnId ? [[t.blockedOnId, 'soft'] as [string, 'soft']] : []),
    ],
  }));
  for (const q of qs) nodes.push({ id: q.id, kind: 'query', label: q.subject, ownerOrgId: q.ownerOrgId, status: q.status, lastActivityAt: q.createdAt, dueAt: q.dueAt, waitsOn: [] });
  for (const r of irs) nodes.push({ id: r.id, kind: 'info_request', label: r.question, ownerOrgId: s.exporterOrgId, status: r.status, lastActivityAt: r.createdAt, waitsOn: [] });
  return nodes;
}

export async function shipmentDeadlocks(actor: Actor, shipmentId: string) {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const findings = detectDeadlocks(await loadWaitGraph(shipmentId));
  const names = await orgNames(findings.map((f) => f.mustActOrgId));
  return findings.map((f) => ({ ...f, mustActOrgName: names.get(f.mustActOrgId) ?? null, mine: f.mustActOrgId === actor.orgId }));
}

/** Scheduler: keep one "stalled work" exception per shipment in step with the detector. */
export async function scanShipmentDeadlocks(shipmentId: string, now = new Date()) {
  const findings = detectDeadlocks(await loadWaitGraph(shipmentId), now);
  const key = `deadlock:${shipmentId}`;
  if (!findings.length) {
    await resolveSystemException(key, SYSTEM, 'No circular or stalled work remains');
    return 0;
  }
  const names = await orgNames(findings.map((f) => f.mustActOrgId));
  const top = findings[0]!;
  await raiseSystemException({
    shipmentId,
    type: 'deadlock',
    severity: findings.some((f) => f.kind === 'cycle') ? 'high' : 'medium',
    title: top.kind === 'cycle' ? 'Work is waiting in a circle' : `Work is stalled – ${names.get(top.mustActOrgId)} must act`,
    description: findings.map((f) => `${names.get(f.mustActOrgId)}: ${f.action}\n  Chain: ${f.chain.join(' → ')}`).join('\n'),
    ownerOrgId: top.mustActOrgId,
    dedupeKey: key,
  });
  return findings.length;
}
