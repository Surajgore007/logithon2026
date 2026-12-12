import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { QueryStatus } from '@softlink/shared';
import { db, tx } from '../../db/client';
import {
  conversationMembers, conversations, messages, organizations, queries, queryReplies, requestInvites, serviceRequests, shipmentParties, shipments, tasks,
} from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { emitToOrgs } from '../../platform/realtime';

type Conv = typeof conversations.$inferSelect;

export async function ensureShipmentConversation(s: { id: string; ref: string; title: string }) {
  const [existing] = await db().select().from(conversations).where(and(eq(conversations.kind, 'shipment'), eq(conversations.shipmentId, s.id)));
  if (existing) return existing;
  const [c] = await db().insert(conversations).values({ id: newId('cnv'), kind: 'shipment', shipmentId: s.id, title: `${s.ref} · ${s.title}` }).returning();
  return c!;
}

export async function postSystemMessage(shipmentId: string, body: string) {
  const [c] = await db().select().from(conversations).where(and(eq(conversations.kind, 'shipment'), eq(conversations.shipmentId, shipmentId)));
  if (!c) return;
  await db().insert(messages).values({ id: newId('msg'), conversationId: c.id, kind: 'system', body, senderLabel: 'Softlink' });
  await db().update(conversations).set({ lastMessageAt: new Date() }).where(eq(conversations.id, c.id));
}

/** Org IDs allowed to read a conversation. Recomputed every time, so revoked partners lose access immediately. */
async function members(c: Conv): Promise<string[]> {
  if (c.kind === 'shipment' && c.shipmentId) {
    const rows = await db().select({ orgId: shipmentParties.orgId }).from(shipmentParties).where(and(eq(shipmentParties.shipmentId, c.shipmentId), eq(shipmentParties.status, 'active')));
    return rows.map((r) => r.orgId);
  }
  if (c.kind === 'task' && c.taskId) {
    const [t] = await db().select().from(tasks).where(eq(tasks.id, c.taskId));
    if (!t) return [];
    const [s] = await db().select({ exporterOrgId: shipments.exporterOrgId }).from(shipments).where(eq(shipments.id, t.shipmentId));
    return [...new Set([t.assigneeOrgId, t.createdByOrgId, s?.exporterOrgId].filter(Boolean) as string[])];
  }
  const rows = await db().select({ orgId: conversationMembers.orgId }).from(conversationMembers).where(eq(conversationMembers.conversationId, c.id));
  return rows.map((r) => r.orgId);
}

async function loadConversation(actor: Actor, id: string) {
  const [c] = await db().select().from(conversations).where(eq(conversations.id, id));
  if (!c) throw notFound('Conversation');
  const m = await members(c);
  if (!actor.orgId || !m.includes(actor.orgId)) throw notFound('Conversation');
  return { c, members: m };
}

export async function listConversations(actor: Actor) {
  if (!actor.orgId) return [];
  const orgId = actor.orgId;
  const shipmentIds = (await db().select({ id: shipmentParties.shipmentId }).from(shipmentParties).where(and(eq(shipmentParties.orgId, orgId), eq(shipmentParties.status, 'active')))).map((r) => r.id);
  const taskIds = (
    await db().select({ id: tasks.id }).from(tasks).where(or(eq(tasks.assigneeOrgId, orgId), eq(tasks.createdByOrgId, orgId)))
  ).map((r) => r.id);
  const memberConvIds = (await db().select({ id: conversationMembers.conversationId }).from(conversationMembers).where(eq(conversationMembers.orgId, orgId))).map((r) => r.id);
  const conds = [];
  if (shipmentIds.length) conds.push(and(eq(conversations.kind, 'shipment'), inArray(conversations.shipmentId, shipmentIds)));
  if (taskIds.length) conds.push(and(eq(conversations.kind, 'task'), inArray(conversations.taskId, taskIds)));
  if (memberConvIds.length) conds.push(inArray(conversations.id, memberConvIds));
  if (!conds.length) return [];
  const rows = await db().select().from(conversations).where(or(...conds)).orderBy(desc(sql`coalesce(${conversations.lastMessageAt}, ${conversations.createdAt})`)).limit(200);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const reads = await db().select().from(conversationMembers).where(and(inArray(conversationMembers.conversationId, ids), eq(conversationMembers.orgId, orgId)));
  const last = await db().execute(sql`
    SELECT DISTINCT ON (conversation_id) conversation_id, body, sender_label, created_at FROM messages
     WHERE conversation_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) ORDER BY conversation_id, created_at DESC`);
  const lastRows = ((last as { rows?: unknown[] }).rows ?? last) as { conversation_id: string; body: string; sender_label: string; created_at: string }[];
  const unread = await db().execute(sql`
    SELECT m.conversation_id, count(*)::int AS n FROM messages m
      LEFT JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.org_id = ${orgId}
     WHERE m.conversation_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
       AND (m.sender_org_id IS NULL OR m.sender_org_id <> ${orgId})
       AND (cm.last_read_at IS NULL OR m.created_at > cm.last_read_at)
     GROUP BY m.conversation_id`);
  const unreadRows = ((unread as { rows?: unknown[] }).rows ?? unread) as { conversation_id: string; n: number }[];
  return rows.map((c) => {
    const l = lastRows.find((x) => x.conversation_id === c.id);
    return {
      ...c,
      lastMessage: l ? { body: l.body.slice(0, 140), senderLabel: l.sender_label, createdAt: l.created_at } : null,
      unread: unreadRows.find((u) => u.conversation_id === c.id)?.n ?? 0,
      lastReadAt: reads.find((r) => r.conversationId === c.id)?.lastReadAt ?? null,
    };
  });
}

export async function getMessages(actor: Actor, conversationId: string, opts: { before?: string; limit?: number } = {}) {
  const { c } = await loadConversation(actor, conversationId);
  const rows = await db()
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, c.id), opts.before ? sql`${messages.createdAt} < ${new Date(opts.before)}` : undefined))
    .orderBy(desc(messages.createdAt))
    .limit(Math.min(opts.limit ?? 100, 200));
  await markRead(c.id, actor.orgId!);
  return { conversation: c, messages: rows.reverse() };
}

async function markRead(conversationId: string, orgId: string) {
  await db()
    .insert(conversationMembers)
    .values({ conversationId, orgId, lastReadAt: new Date() })
    .onConflictDoUpdate({ target: [conversationMembers.conversationId, conversationMembers.orgId], set: { lastReadAt: new Date() } });
}

export async function postMessage(actor: Actor, conversationId: string, body: string, clientId?: string) {
  return tx(async () => {
    const { c, members: m } = await loadConversation(actor, conversationId);
    if (clientId) {
      const [dup] = await db().select().from(messages).where(and(eq(messages.conversationId, c.id), eq(messages.clientId, clientId)));
      if (dup) return dup; // double-send / retry
    }
    const [msg] = await db()
      .insert(messages)
      .values({ id: newId('msg'), conversationId: c.id, senderUserId: actor.userId, senderOrgId: actor.orgId, senderLabel: `${actor.userName} · ${actor.orgName}`, body, clientId: clientId ?? null })
      .returning();
    await db().update(conversations).set({ lastMessageAt: new Date() }).where(eq(conversations.id, c.id));
    await markRead(c.id, actor.orgId!);
    const others = m.filter((o) => o !== actor.orgId);
    await publish({
      type: 'message.posted',
      actor,
      entity: 'conversation',
      entityId: c.id,
      shipmentId: c.shipmentId,
      summary: 'Posted a message',
      audit: false,
      orgIds: m,
      notify: [{ orgIds: others, type: 'message', title: `${actor.orgName}: ${c.title ?? 'New message'}`, body: body.slice(0, 200), link: `/messages?c=${c.id}` }],
    });
    return msg!;
  });
}

export async function taskConversation(actor: Actor, taskId: string) {
  const [t] = await db().select().from(tasks).where(eq(tasks.id, taskId));
  if (!t) throw notFound('Task');
  let [c] = await db().select().from(conversations).where(and(eq(conversations.kind, 'task'), eq(conversations.taskId, taskId)));
  if (!c) [c] = await db().insert(conversations).values({ id: newId('cnv'), kind: 'task', taskId, shipmentId: t.shipmentId, title: `Task: ${t.title}` }).returning();
  return getMessages(actor, c!.id);
}

/** One thread per (request, provider): the exporter and that provider only – quotes stay private. */
export async function requestConversation(actor: Actor, requestId: string, providerOrgId: string) {
  const [r] = await db().select().from(serviceRequests).where(eq(serviceRequests.id, requestId));
  if (!r) throw notFound('Request');
  const isExporter = r.exporterOrgId === actor.orgId;
  if (!isExporter && actor.orgId !== providerOrgId) throw notFound('Request');
  const [inv] = await db().select().from(requestInvites).where(and(eq(requestInvites.requestId, requestId), eq(requestInvites.orgId, providerOrgId)));
  if (!inv && r.visibility !== 'open') throw forbidden('This provider is not invited to the request');
  const title = `${r.ref} · ${r.title}`;
  const existing = await db()
    .select({ c: conversations })
    .from(conversations)
    .innerJoin(conversationMembers, eq(conversationMembers.conversationId, conversations.id))
    .where(and(eq(conversations.kind, 'request'), eq(conversations.requestId, requestId), eq(conversationMembers.orgId, providerOrgId)));
  let c = existing[0]?.c;
  if (!c) {
    [c] = await db().insert(conversations).values({ id: newId('cnv'), kind: 'request', requestId, title }).returning();
    await db().insert(conversationMembers).values([{ conversationId: c!.id, orgId: r.exporterOrgId }, { conversationId: c!.id, orgId: providerOrgId }]).onConflictDoNothing();
  }
  return getMessages(actor, c!.id);
}

export async function directConversation(actor: Actor, otherOrgId: string) {
  if (!actor.orgId || otherOrgId === actor.orgId) throw badRequest('Choose another company');
  const [other] = await db().select().from(organizations).where(eq(organizations.id, otherOrgId));
  if (!other || other.kind === 'platform') throw notFound('Company');
  const mine = await db().select({ id: conversationMembers.conversationId }).from(conversationMembers).innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId)).where(and(eq(conversations.kind, 'direct'), eq(conversationMembers.orgId, actor.orgId)));
  const theirs = mine.length
    ? await db().select({ id: conversationMembers.conversationId }).from(conversationMembers).where(and(eq(conversationMembers.orgId, otherOrgId), inArray(conversationMembers.conversationId, mine.map((m) => m.id))))
    : [];
  let id = theirs[0]?.id;
  if (!id) {
    id = newId('cnv');
    await db().insert(conversations).values({ id, kind: 'direct', title: `${actor.orgName} ↔ ${other.name}` });
    await db().insert(conversationMembers).values([{ conversationId: id, orgId: actor.orgId }, { conversationId: id, orgId: otherOrgId }]);
  }
  return getMessages(actor, id);
}

// ── queries: questions with an owner and a status ─────────────────────────
import { getAccess } from '../shipments/access';

export async function listQueries(actor: Actor, shipmentId: string) {
  await getAccess(actor, shipmentId);
  const rows = await db().select().from(queries).where(eq(queries.shipmentId, shipmentId)).orderBy(desc(queries.createdAt));
  const replies = rows.length ? await db().select().from(queryReplies).where(inArray(queryReplies.queryId, rows.map((r) => r.id))).orderBy(asc(queryReplies.createdAt)) : [];
  const orgIds = [...new Set(rows.flatMap((r) => [r.raisedByOrgId, r.ownerOrgId]).concat(replies.map((r) => r.orgId)))];
  const names = orgIds.length ? new Map((await db().select({ id: organizations.id, name: organizations.name }).from(organizations).where(inArray(organizations.id, orgIds))).map((o) => [o.id, o.name])) : new Map();
  return rows.map((q) => ({
    ...q,
    raisedByOrgName: names.get(q.raisedByOrgId),
    ownerOrgName: names.get(q.ownerOrgId),
    replies: replies.filter((r) => r.queryId === q.id).map((r) => ({ ...r, orgName: names.get(r.orgId) })),
    nextStatuses: QueryStatus.next(q.status as never),
  }));
}

export async function raiseQuery(actor: Actor, shipmentId: string, input: { subject: string; body: string; ownerOrgId: string; taskId?: string | null; dueAt?: string | null }) {
  return tx(async () => {
    const a = await getAccess(actor, shipmentId);
    if (!a.perms.raiseQueries) throw forbidden('You cannot raise queries on this shipment');
    const owners = await db().select({ orgId: shipmentParties.orgId }).from(shipmentParties).where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.status, 'active')));
    if (!owners.some((o) => o.orgId === input.ownerOrgId)) throw badRequest('The person you ask must be on this shipment');
    if (input.ownerOrgId === actor.orgId) throw badRequest('Ask another company – you own this question already');
    const [q] = await db()
      .insert(queries)
      .values({ id: newId('qry'), shipmentId, taskId: input.taskId ?? null, subject: input.subject, body: input.body, raisedByOrgId: actor.orgId!, raisedByUserId: actor.userId, ownerOrgId: input.ownerOrgId, dueAt: input.dueAt ? new Date(input.dueAt) : null })
      .returning();
    await publish({
      type: 'query.raised',
      actor,
      entity: 'query',
      entityId: q!.id,
      shipmentId,
      summary: `Asked: ${input.subject}`,
      data: { ref: a.shipment.ref, subject: input.subject },
      notify: [{ orgIds: [input.ownerOrgId], type: 'message', title: `Question from ${actor.orgName} on ${a.shipment.ref}`, body: input.subject, link: `/shipments/${shipmentId}?tab=queries`, severity: 'warning' }],
    });
    return q!;
  });
}

export async function replyQuery(actor: Actor, queryId: string, body: string) {
  return tx(async () => {
    const [q] = await db().select().from(queries).where(eq(queries.id, queryId)).for('update');
    if (!q) throw notFound('Query');
    const a = await getAccess(actor, q.shipmentId);
    if (actor.orgId !== q.ownerOrgId && actor.orgId !== q.raisedByOrgId && !a.isExporter) throw forbidden('Only the people in this question can reply');
    if (q.status === 'resolved') throw badRequest('This question is resolved. Raise a new one if something else came up.');
    await db().insert(queryReplies).values({ id: newId('qrr'), queryId, orgId: actor.orgId!, userId: actor.userId, body });
    // An answer from the owner moves it to "answered"; a follow-up from the asker re-opens it.
    let status = q.status;
    if (actor.orgId === q.ownerOrgId && q.status === 'open') status = 'answered';
    else if (actor.orgId === q.raisedByOrgId && q.status === 'answered') status = 'open';
    if (status !== q.status) {
      QueryStatus.assert(q.status as never, status as never);
      await db().update(queries).set({ status }).where(eq(queries.id, queryId));
    }
    const target = actor.orgId === q.ownerOrgId ? q.raisedByOrgId : q.ownerOrgId;
    await publish({
      type: 'query.replied',
      actor,
      entity: 'query',
      entityId: q.id,
      shipmentId: q.shipmentId,
      summary: `Replied to "${q.subject}"`,
      notify: [{ orgIds: [target], type: 'message', title: `Reply on "${q.subject}"`, body: body.slice(0, 200), link: `/shipments/${q.shipmentId}?tab=queries` }],
    });
    return { ok: true, status };
  });
}

export async function resolveQuery(actor: Actor, queryId: string) {
  return tx(async () => {
    const [q] = await db().select().from(queries).where(eq(queries.id, queryId)).for('update');
    if (!q) throw notFound('Query');
    const a = await getAccess(actor, q.shipmentId);
    if (actor.orgId !== q.raisedByOrgId && !a.isExporter) throw forbidden('Only the person who asked (or the exporter) can close this question');
    QueryStatus.assert(q.status as never, 'resolved');
    await db().update(queries).set({ status: 'resolved', resolvedAt: new Date() }).where(eq(queries.id, queryId));
    await publish({ type: 'query.resolved', actor, entity: 'query', entityId: q.id, shipmentId: q.shipmentId, summary: `Resolved "${q.subject}"`, orgIds: [q.ownerOrgId] });
    return { ok: true };
  });
}

export async function openQueriesFor(orgId: string) {
  return db().select().from(queries).where(and(eq(queries.ownerOrgId, orgId), inArray(queries.status, ['open']), isNull(queries.resolvedAt)));
}

export const notifyTyping = (orgIds: string[], conversationId: string, who: string) => emitToOrgs(orgIds, 'typing', { conversationId, who });
