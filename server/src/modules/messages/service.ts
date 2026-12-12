import { all, get, insert, newId, now, parseJson, run, tx, type Row } from '../../db';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { emitToOrgs } from '../../lib/realtime';
import { publish } from '../../lib/events';
import { shipmentAccess, shipmentOrgIds } from '../shipments/access';

// ---------- conversation bootstrap ----------

/** Every shipment has exactly one shared channel whose members mirror the shipment's parties. */
export function ensureShipmentConversation(shipmentId: string) {
  let conv = get<{ id: string }>(`SELECT id FROM conversations WHERE type = 'shipment' AND shipment_id = ?`, shipmentId);
  if (!conv) {
    const s = get<{ ref: string; title: string }>('SELECT ref, title FROM shipments WHERE id = ?', shipmentId)!;
    const id = newId('cnv');
    insert('conversations', { id, type: 'shipment', shipment_id: shipmentId, title: `${s.ref} · ${s.title}`, created_at: now() });
    conv = { id };
  }
  for (const orgId of shipmentOrgIds(shipmentId)) {
    run('INSERT OR IGNORE INTO conversation_members (conversation_id, org_id) VALUES (?, ?)', conv.id, orgId);
  }
  return conv.id;
}

function findOrCreate(type: 'direct' | 'request', orgIds: string[], extra: Row, title: string) {
  const sorted = [...new Set(orgIds)].sort();
  const candidates = all<{ id: string }>(
    `SELECT c.id FROM conversations c WHERE c.type = ? ${type === 'request' ? 'AND c.request_id = ?' : ''}
       AND (SELECT COUNT(*) FROM conversation_members m WHERE m.conversation_id = c.id) = ?
       AND NOT EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.org_id NOT IN (${sorted.map(() => '?').join(',')}))`,
    ...(type === 'request' ? [type, extra.request_id] : [type]),
    sorted.length,
    ...sorted,
  );
  if (candidates[0]) return candidates[0].id;
  const id = newId('cnv');
  tx(() => {
    insert('conversations', { id, type, title, created_at: now(), ...extra });
    for (const o of sorted) insert('conversation_members', { conversation_id: id, org_id: o });
  });
  return id;
}

export function getOrCreateDirect(actor: Actor, otherOrgId: string) {
  if (otherOrgId === actor.orgId) throw badRequest('Cannot start a conversation with yourself');
  const other = get<{ name: string }>('SELECT name FROM organizations WHERE id = ?', otherOrgId);
  if (!other) throw notFound('Organisation');
  return findOrCreate('direct', [actor.orgId, otherOrgId], {}, `${actor.orgName} ↔ ${other.name}`);
}

/** Private Q&A thread between the exporter and one provider about a service request. */
export function getOrCreateRequestThread(actor: Actor, requestId: string, providerOrgId?: string) {
  const r = get<{ id: string; ref: string; exporter_org_id: string; visibility: string; category: string }>(
    'SELECT id, ref, exporter_org_id, visibility, category FROM service_requests WHERE id = ?',
    requestId,
  );
  if (!r) throw notFound('Request');
  const isExporter = r.exporter_org_id === actor.orgId;
  const provider = isExporter ? providerOrgId : actor.orgId;
  if (!provider) throw badRequest('providerOrgId is required');
  const invited = get('SELECT 1 FROM request_invites WHERE request_id = ? AND provider_org_id = ?', requestId, provider);
  const quoted = get('SELECT 1 FROM quotes WHERE request_id = ? AND provider_org_id = ?', requestId, provider);
  if (!isExporter && !invited && r.visibility !== 'open') throw forbidden();
  if (isExporter && !invited && !quoted) throw badRequest('That provider is not part of this request');
  const pname = get<{ name: string }>('SELECT name FROM organizations WHERE id = ?', provider)?.name ?? 'Provider';
  return findOrCreate('request', [r.exporter_org_id, provider], { request_id: requestId }, `${r.ref} · ${pname}`);
}

// ---------- reading ----------

function requireMember(actor: Actor, conversationId: string) {
  const conv = get('SELECT * FROM conversations WHERE id = ?', conversationId);
  if (!conv) throw notFound('Conversation');
  const member = get('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND org_id = ?', conversationId, actor.orgId);
  if (!member && !actor.isAdmin) throw forbidden();
  return conv;
}

export function listConversations(actor: Actor) {
  const rows = all(
    `SELECT c.*,
            (SELECT body FROM messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_body,
            (SELECT author_label FROM messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_author,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND (m.org_id IS NULL OR m.org_id != ?)
               AND m.created_at > COALESCE((SELECT last_read_at FROM conversation_reads r WHERE r.conversation_id = c.id AND r.user_id = ?), '')) AS unread,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.kind = 'query' AND m.query_status = 'open') AS open_queries
       FROM conversations c JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.org_id = ?
      ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
    actor.orgId,
    actor.userId,
    actor.orgId,
  );
  return rows.map((c) => ({ ...c, members: members(c.id) }));
}

function members(conversationId: string) {
  return all(
    `SELECT o.id, o.name, o.type FROM conversation_members m JOIN organizations o ON o.id = m.org_id WHERE m.conversation_id = ?`,
    conversationId,
  );
}

const hydrate = (m: Row) => ({ ...m, attachments: parseJson<string[]>(m.attachments, []) });

export function getConversation(actor: Actor, conversationId: string, opts: { before?: string; limit?: number } = {}) {
  const conv = requireMember(actor, conversationId);
  const limit = Math.min(opts.limit ?? 100, 300);
  const msgs = all(
    `SELECT * FROM messages WHERE conversation_id = ? ${opts.before ? 'AND created_at < ?' : ''} ORDER BY created_at DESC LIMIT ?`,
    ...(opts.before ? [conversationId, opts.before, limit] : [conversationId, limit]),
  )
    .reverse()
    .map(hydrate);
  if (actor.userId) {
    run(
      `INSERT INTO conversation_reads (conversation_id, user_id, last_read_at) VALUES (?, ?, ?)
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
      conversationId,
      actor.userId,
      now(),
    );
  }
  return { conversation: { ...conv, members: members(conversationId) }, messages: msgs };
}

// ---------- writing ----------

export interface PostMessageInput {
  body: string;
  kind?: 'message' | 'query';
  refType?: 'task' | 'document' | 'milestone' | 'quote' | null;
  refId?: string | null;
  attachments?: string[];
}

export function postMessage(actor: Actor, conversationId: string, input: PostMessageInput) {
  const conv = requireMember(actor, conversationId);
  const body = input.body.trim();
  if (!body) throw badRequest('Message cannot be empty');
  const kind = input.kind ?? 'message';
  const row = {
    id: newId('msg'),
    conversation_id: conversationId,
    user_id: actor.userId,
    org_id: actor.orgId,
    author_label: actor.label,
    body,
    kind,
    query_status: kind === 'query' ? 'open' : null,
    ref_type: input.refType ?? null,
    ref_id: input.refId ?? null,
    attachments: input.attachments ?? [],
    created_at: now(),
  };
  insert('messages', row);
  run('UPDATE conversations SET last_message_at = ? WHERE id = ?', row.created_at, conversationId);
  const memberOrgs = members(conversationId).map((m) => m.id as string);
  emitToOrgs(memberOrgs, 'message', { conversationId, message: hydrate(row) });
  if (kind === 'query') {
    publish({
      type: 'message.query',
      actor,
      summary: `Query raised: ${body.slice(0, 140)}`,
      shipmentId: conv.shipment_id,
      requestId: conv.request_id,
      audienceOrgIds: memberOrgs,
      notify: {
        orgIds: memberOrgs.filter((o) => o !== actor.orgId),
        title: `New query from ${actor.orgName}`,
        body: body.slice(0, 200),
        link: `/messages?c=${conversationId}`,
        severity: 'warning',
      },
      data: { conversation_id: conversationId, message_id: row.id },
    });
  } else if (conv.type === 'direct') {
    publish({
      type: 'message.direct',
      actor,
      summary: 'Direct message',
      audienceOrgIds: [],
      noActivity: true,
      notify: {
        orgIds: memberOrgs.filter((o) => o !== actor.orgId),
        title: `Message from ${actor.orgName}`,
        body: body.slice(0, 200),
        link: `/messages?c=${conversationId}`,
        dedupeKey: `dm:${conversationId}:${row.created_at.slice(0, 13)}`, // at most one ping per hour per thread
      },
    });
  }
  return hydrate(row);
}

export function resolveQuery(actor: Actor, messageId: string) {
  const m = get('SELECT * FROM messages WHERE id = ?', messageId);
  if (!m) throw notFound('Message');
  requireMember(actor, m.conversation_id);
  if (m.kind !== 'query') throw badRequest('Only queries can be resolved');
  run(`UPDATE messages SET query_status = 'resolved', resolved_at = ?, resolved_by_label = ? WHERE id = ?`, now(), actor.label, messageId);
  const orgs = members(m.conversation_id).map((x) => x.id as string);
  emitToOrgs(orgs, 'message', { conversationId: m.conversation_id });
  return hydrate(get('SELECT * FROM messages WHERE id = ?', messageId)!);
}

/** Post an automated note into a shipment channel (e.g. "Customs cleared"). */
export function postSystemMessage(shipmentId: string, body: string) {
  const convId = ensureShipmentConversation(shipmentId);
  const row = {
    id: newId('msg'),
    conversation_id: convId,
    author_label: 'LogiConnect',
    body,
    kind: 'system',
    attachments: [],
    created_at: now(),
  };
  insert('messages', row);
  run('UPDATE conversations SET last_message_at = ? WHERE id = ?', row.created_at, convId);
}

/** Conversation id for a shipment, after checking the actor can see the shipment. */
export function shipmentConversationId(actor: Actor, shipmentIdOrRef: string) {
  const { shipment } = shipmentAccess(shipmentIdOrRef, actor);
  return ensureShipmentConversation(shipment.id);
}
