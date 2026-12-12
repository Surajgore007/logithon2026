import { and, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';
import { CUTOFF_LABELS, categoryLabel, docTypeLabel, type CutoffKind } from '@softlink/shared';
import { db } from '../../db/client';
import {
  cutoffs, documentRequirements, documents, exceptions, handovers, infoRequests, milestones, quotes, queries, requestInvites,
  serviceRequests, shipmentParties, shipments, tasks,
} from '../../db/schema';
import type { Actor } from '../../lib/actor';

/**
 * "Needs my action": everything waiting on the signed-in company, across all shipments, ranked.
 * Each item carries a deep link so one tap takes the user to the place where they can act.
 */
export interface ActionItem {
  kind: string;
  priority: 1 | 2 | 3; // 1 = urgent
  title: string;
  detail?: string;
  link: string;
  dueAt?: Date | null;
  shipmentRef?: string | null;
}

const H = 3600_000;

export async function needsMyAction(actor: Actor, now = new Date()) {
  const org = actor.orgId;
  if (!org) return { items: [], counts: {}, kpis: {} };
  const items: ActionItem[] = [];
  const soon = new Date(now.getTime() + 48 * H);

  // shipments I take part in
  const own = await db().select().from(shipments).where(and(eq(shipments.exporterOrgId, org), ne(shipments.status, 'cancelled'), ne(shipments.status, 'closed')));
  const myParties = await db().select().from(shipmentParties).where(and(eq(shipmentParties.orgId, org), inArray(shipmentParties.status, ['active', 'invited'])));
  const partyShipIds = [...new Set(myParties.filter((p) => p.status === 'active').map((p) => p.shipmentId))];
  const partShips = partyShipIds.length ? await db().select().from(shipments).where(and(inArray(shipments.id, partyShipIds), ne(shipments.status, 'cancelled'), ne(shipments.status, 'closed'))) : [];
  const all = [...own, ...partShips];
  const ref = new Map(all.map((s) => [s.id, s.ref]));
  const allIds = all.map((s) => s.id);
  const rolesOn = (shipmentId: string) => (own.some((s) => s.id === shipmentId) ? ['exporter'] : myParties.filter((p) => p.shipmentId === shipmentId && p.status === 'active').map((p) => p.role));

  // 1. invitations to join shipments
  const invited = myParties.filter((p) => p.status === 'invited');
  if (invited.length) {
    const ships = await db().select({ id: shipments.id, ref: shipments.ref, title: shipments.title }).from(shipments).where(inArray(shipments.id, invited.map((p) => p.shipmentId)));
    for (const p of invited) {
      const s = ships.find((x) => x.id === p.shipmentId);
      items.push({ kind: 'invitation', priority: 1, title: `Join ${s?.ref} as ${categoryLabel(p.role)}`, detail: s?.title, link: `/shipments/${p.shipmentId}`, shipmentRef: s?.ref });
    }
  }

  // 2. my tasks
  const myTasks = await db().select().from(tasks).where(and(eq(tasks.assigneeOrgId, org), inArray(tasks.status, ['assigned', 'accepted', 'in_progress', 'blocked'])));
  for (const t of myTasks) {
    const overdue = t.dueAt && t.dueAt < now;
    if (t.status === 'assigned') items.push({ kind: 'task_accept', priority: overdue ? 1 : 2, title: `Accept or decline: ${t.title}`, link: `/tasks?task=${t.id}`, dueAt: t.dueAt, shipmentRef: ref.get(t.shipmentId) });
    else if (overdue) items.push({ kind: 'task_overdue', priority: 1, title: `Overdue: ${t.title}`, link: `/tasks?task=${t.id}`, dueAt: t.dueAt, shipmentRef: ref.get(t.shipmentId) });
    else if (t.dueAt && t.dueAt < soon) items.push({ kind: 'task_due', priority: 2, title: `Due soon: ${t.title}`, link: `/tasks?task=${t.id}`, dueAt: t.dueAt, shipmentRef: ref.get(t.shipmentId) });
  }

  // 3. quotes to submit (providers) / quotes to decide (exporters)
  if (actor.orgKind === 'provider') {
    const inv = await db()
      .select({ r: serviceRequests })
      .from(requestInvites)
      .innerJoin(serviceRequests, eq(serviceRequests.id, requestInvites.requestId))
      .where(and(eq(requestInvites.orgId, org), eq(requestInvites.status, 'invited'), eq(serviceRequests.status, 'open'), gt(serviceRequests.quoteDeadline, now)));
    const quoted = inv.length ? await db().select({ req: quotes.requestId }).from(quotes).where(and(eq(quotes.providerOrgId, org), inArray(quotes.requestId, inv.map((i) => i.r.id)), inArray(quotes.status, ['submitted', 'accepted']))) : [];
    for (const { r } of inv) {
      if (quoted.some((x) => x.req === r.id)) continue;
      items.push({ kind: 'quote_due', priority: r.quoteDeadline < new Date(now.getTime() + 24 * H) ? 1 : 2, title: `Quote for ${r.ref}: ${r.title}`, detail: categoryLabel(r.category), link: `/requests/${r.id}`, dueAt: r.quoteDeadline });
    }
  } else {
    const open = await db()
      .select({ id: serviceRequests.id, ref: serviceRequests.ref, title: serviceRequests.title, n: sql<number>`count(${quotes.id})::int` })
      .from(serviceRequests)
      .innerJoin(quotes, and(eq(quotes.requestId, serviceRequests.id), eq(quotes.status, 'submitted')))
      .where(and(eq(serviceRequests.exporterOrgId, org), eq(serviceRequests.status, 'open')))
      .groupBy(serviceRequests.id, serviceRequests.ref, serviceRequests.title);
    for (const r of open) items.push({ kind: 'quotes_received', priority: 2, title: `${r.n} quote(s) to compare for ${r.ref}`, detail: r.title, link: `/requests/${r.id}` });
  }

  if (allIds.length) {
    // 4. documents to review
    const pending = await db().select().from(documents).where(and(inArray(documents.shipmentId, allIds), eq(documents.status, 'uploaded'), ne(documents.uploadedByOrgId, org)));
    for (const d of pending) {
      const roles = rolesOn(d.shipmentId);
      const s = all.find((x) => x.id === d.shipmentId)!;
      const reviewer = roles.includes('exporter') || (d.uploadedByOrgId === s.exporterOrgId && (roles.includes('customs_broker') || roles.includes('freight_forwarder')));
      if (reviewer) items.push({ kind: 'doc_review', priority: 2, title: `Review ${docTypeLabel(d.docType)} v${d.version}`, link: `/shipments/${d.shipmentId}?tab=documents`, shipmentRef: s.ref });
    }

    // 5. documents I owe (required, not uploaded, rejected)
    const reqs = await db().select().from(documentRequirements).where(and(inArray(documentRequirements.shipmentId, allIds), eq(documentRequirements.waived, false), eq(documentRequirements.required, true)));
    const docs = await db().select({ shipmentId: documents.shipmentId, docType: documents.docType, status: documents.status }).from(documents).where(and(inArray(documents.shipmentId, allIds), ne(documents.status, 'superseded')));
    for (const r of reqs) {
      if (!rolesOn(r.shipmentId).includes(r.ownerRole)) continue;
      const mine = docs.filter((d) => d.shipmentId === r.shipmentId && d.docType === r.docType);
      if (mine.some((d) => d.status === 'uploaded' || d.status === 'approved')) continue;
      const rejected = mine.some((d) => d.status === 'rejected');
      items.push({ kind: 'doc_owed', priority: rejected ? 1 : 3, title: `${rejected ? 'Re-upload' : 'Upload'} ${docTypeLabel(r.docType)}`, detail: r.reason, link: `/shipments/${r.shipmentId}?tab=documents`, shipmentRef: ref.get(r.shipmentId) });
    }

    // 6. cutoffs coming up for roles I hold
    const cos = await db().select().from(cutoffs).where(and(inArray(cutoffs.shipmentId, allIds), eq(cutoffs.status, 'open'), lt(cutoffs.dueAt, soon)));
    for (const c of cos) {
      if (!rolesOn(c.shipmentId).includes(c.ownerRole) && !rolesOn(c.shipmentId).includes('exporter')) continue;
      const late = c.dueAt < now;
      items.push({ kind: 'cutoff', priority: 1, title: `${late ? 'Missed' : 'Cutoff'}: ${CUTOFF_LABELS[c.kind as CutoffKind] ?? c.kind}`, detail: late ? 'Ask the carrier for an extension or re-plan' : undefined, link: `/shipments/${c.shipmentId}?tab=plan`, dueAt: c.dueAt, shipmentRef: ref.get(c.shipmentId) });
    }

    // 7. milestones ready for me (prerequisites done, planned within 48h or overdue)
    const ms = await db().select().from(milestones).where(and(inArray(milestones.shipmentId, allIds), inArray(milestones.status, ['pending', 'in_progress', 'blocked'])));
    const doneCodes = new Map<string, Set<string>>();
    const allMs = await db().select({ shipmentId: milestones.shipmentId, code: milestones.code, status: milestones.status }).from(milestones).where(inArray(milestones.shipmentId, allIds));
    for (const m of allMs) if (m.status === 'done' || m.status === 'skipped') doneCodes.set(m.shipmentId, (doneCodes.get(m.shipmentId) ?? new Set()).add(m.code));
    for (const m of ms) {
      const roles = rolesOn(m.shipmentId);
      if (!roles.includes(m.ownerRole)) continue;
      const ready = m.after.every((c) => doneCodes.get(m.shipmentId)?.has(c));
      if (!ready || !m.plannedAt || m.plannedAt > soon) continue;
      const late = m.plannedAt < now;
      items.push({ kind: 'milestone', priority: late ? 1 : 3, title: `${late ? 'Late' : 'Next step'}: ${m.label}`, link: `/shipments/${m.shipmentId}?tab=plan`, dueAt: m.plannedAt, shipmentRef: ref.get(m.shipmentId) });
    }

    // 8. handovers to confirm
    const hs = await db().select().from(handovers).where(and(inArray(handovers.shipmentId, allIds), eq(handovers.toOrgId, org), eq(handovers.status, 'pending')));
    for (const h of hs) items.push({ kind: 'handover', priority: 1, title: `Confirm receipt of ${h.packages} package(s) at ${h.location}`, link: `/shipments/${h.shipmentId}?tab=handovers`, shipmentRef: ref.get(h.shipmentId) });

    // 9. information requests (exporter answers once for everyone)
    if (own.length) {
      const irs = await db().select().from(infoRequests).where(and(inArray(infoRequests.shipmentId, own.map((s) => s.id)), eq(infoRequests.status, 'open')));
      for (const r of irs) items.push({ kind: 'info_request', priority: 2, title: `Partner needs: ${r.question}`, link: `/shipments/${r.shipmentId}?tab=info`, shipmentRef: ref.get(r.shipmentId) });
    }
  }

  // 10. queries I must answer
  const qs = await db().select().from(queries).where(and(eq(queries.ownerOrgId, org), inArray(queries.status, ['open'])));
  for (const q of qs) items.push({ kind: 'query', priority: q.dueAt && q.dueAt < now ? 1 : 2, title: `Answer query: ${q.subject}`, link: `/shipments/${q.shipmentId}?tab=queries`, dueAt: q.dueAt, shipmentRef: ref.get(q.shipmentId) });

  // 11. exceptions I own
  const xs = await db().select().from(exceptions).where(and(eq(exceptions.ownerOrgId, org), inArray(exceptions.status, ['open'])));
  for (const x of xs) items.push({ kind: 'exception', priority: x.severity === 'critical' || x.severity === 'high' ? 1 : 2, title: x.title, detail: `${x.severity} · acknowledge or resolve`, link: `/shipments/${x.shipmentId}?tab=exceptions`, shipmentRef: ref.get(x.shipmentId) });

  items.sort((a, b) => a.priority - b.priority || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));
  const counts = items.reduce<Record<string, number>>((acc, i) => ((acc[i.kind] = (acc[i.kind] ?? 0) + 1), acc), {});
  const openExc = allIds.length ? await db().select({ n: sql<number>`count(*)::int` }).from(exceptions).where(and(inArray(exceptions.shipmentId, allIds), inArray(exceptions.status, ['open', 'acknowledged']))) : [{ n: 0 }];
  const kpis = {
    activeShipments: all.filter((s) => ['planning', 'booked', 'in_transit', 'arrived'].includes(s.status)).length,
    inTransit: all.filter((s) => s.status === 'in_transit').length,
    delayed: all.filter((s) => s.eta && s.eta < now && !s.deliveredAt && s.status !== 'planning').length,
    openExceptions: openExc[0]?.n ?? 0,
    urgent: items.filter((i) => i.priority === 1).length,
  };
  return { items: items.slice(0, 100), counts, kpis };
}

