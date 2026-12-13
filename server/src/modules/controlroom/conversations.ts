import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/client';
import {
  brokerAssignments,
  customsRequestMessages,
  customsRequests,
  crDocuments,
  exportShipments,
  forwarderAssignments,
  forwarderMessages,
  transportAssignments,
  transportIssues,
  transportMessages,
  warehouseAssignments,
  warehouseMessages,
} from '../../db/schema';
import { notFound } from '../../lib/errors';
import type { Principal } from './context';

type Exporter = Extract<Principal, { type: 'exporter' }>;

export type ConversationItem = {
  id: string;
  kind: string; // message | clarification | status | issue | request | reply
  authorType: string;
  authorName: string;
  body: string;
  title?: string | null;
  status?: string | null;
  at: Date;
  attachment?: { id: string; title: string; filename: string };
};
export type ConversationThread = {
  key: string;
  partnerType: 'customs_broker' | 'transporter' | 'warehouse' | 'forwarder';
  partnerName: string;
  /** Where the exporter posts a reply (relative to /api). Null when the thread is closed. */
  replyPath: string | null;
  replyKind: 'message' | 'request_reply';
  title: string;
  status: string;
  /** The last entry is from the partner and asks for something (request, clarification, open issue). */
  awaitingExporter: boolean;
  lastAt: Date | null;
  items: ConversationItem[];
};

const CLOSED = ['withdrawn', 'cancelled', 'rejected', 'expired', 'revoked'];

/**
 * Everything any partner has said or asked on one shipment, for the exporter who owns it:
 * Customs Broker requests and queries, transporter messages, clarifications and issues,
 * warehouse / CFS and forwarder / carrier messages. Read-only aggregation of the existing records.
 */
export async function shipmentConversations(p: Exporter, shipmentId: string) {
  const [s] = await db().select({ id: exportShipments.id }).from(exportShipments).where(and(eq(exportShipments.id, shipmentId), eq(exportShipments.orgId, p.orgId)));
  if (!s) throw notFound('Shipment');
  const threads: ConversationThread[] = [];

  // Customs Broker: each request / customs query is its own thread.
  const reqs = await db().select().from(customsRequests).where(eq(customsRequests.shipmentId, shipmentId)).orderBy(asc(customsRequests.createdAt));
  const brokers = await db().select().from(brokerAssignments).where(eq(brokerAssignments.shipmentId, shipmentId));
  const reqMsgs = reqs.length ? await db().select().from(customsRequestMessages).where(inArray(customsRequestMessages.requestId, reqs.map((r) => r.id))).orderBy(asc(customsRequestMessages.createdAt)) : [];
  const documentIds = [...new Set(reqMsgs.map((m) => m.documentId).filter((id): id is string => !!id))];
  const documents = documentIds.length
    ? await db().select({ id: crDocuments.id, title: crDocuments.title, filename: crDocuments.filename }).from(crDocuments)
        .where(and(eq(crDocuments.shipmentId, shipmentId), inArray(crDocuments.id, documentIds)))
    : [];
  const documentById = new Map(documents.map((d) => [d.id, d]));
  for (const r of reqs) {
    const b = brokers.find((x) => x.id === r.assignmentId);
    const items: ConversationItem[] = [
      { id: r.id, kind: 'request', authorType: 'broker', authorName: r.createdByName, title: r.title, body: [r.details, r.requiredAction && `Action needed: ${r.requiredAction}`, r.responseDeadline && `Respond by ${r.responseDeadline}`].filter(Boolean).join('\n'), status: r.status, at: r.createdAt },
      ...reqMsgs.filter((m) => m.requestId === r.id).map((m) => ({
        id: m.id, kind: 'reply', authorType: m.authorType, authorName: m.authorName, body: m.body, at: m.createdAt,
        ...(m.documentId && documentById.has(m.documentId) ? { attachment: documentById.get(m.documentId)! } : {}),
      })),
    ];
    if (r.resolvedAt) items.push({ id: `${r.id}-res`, kind: 'status', authorType: 'broker', authorName: b?.businessName ?? 'Customs Broker', body: `Marked resolved${r.resolution ? `: ${r.resolution}` : ''}`, at: r.resolvedAt });
    const last = items[items.length - 1]!;
    threads.push({
      key: `req:${r.id}`,
      partnerType: 'customs_broker',
      partnerName: b?.businessName ?? 'Customs Broker',
      replyPath: r.status === 'resolved' ? null : `/cr/requests/${r.id}/messages`,
      replyKind: 'request_reply',
      title: `${r.kind === 'customs_query' ? 'Customs query' : 'Information request'}: ${r.title}`,
      status: r.status,
      awaitingExporter: r.status === 'open' || (r.status !== 'resolved' && last.authorType !== 'exporter'),
      lastAt: last.at,
      items,
    });
  }

  // Transporter: one thread per assignment, issues folded in.
  for (const a of await db().select().from(transportAssignments).where(eq(transportAssignments.shipmentId, shipmentId)).orderBy(asc(transportAssignments.createdAt))) {
    const msgs = await db().select().from(transportMessages).where(eq(transportMessages.assignmentId, a.id)).orderBy(asc(transportMessages.createdAt));
    const issues = await db().select().from(transportIssues).where(eq(transportIssues.assignmentId, a.id)).orderBy(asc(transportIssues.createdAt));
    const items: ConversationItem[] = [
      ...msgs.map((m) => ({ id: m.id, kind: m.kind, authorType: m.authorType, authorName: m.authorName, body: m.body, at: m.createdAt })),
      ...issues.map((i) => ({ id: i.id, kind: 'issue', authorType: i.reportedByType, authorName: i.reportedByName, title: `Issue: ${i.category.replace(/_/g, ' ')}`, body: [i.description, i.impact && `Impact: ${i.impact}`, i.proposedResolution && `Proposed: ${i.proposedResolution}`].filter(Boolean).join('\n'), status: i.status, at: i.createdAt })),
    ].sort((x, y) => x.at.getTime() - y.at.getTime());
    if (!items.length) continue;
    const last = items[items.length - 1]!;
    const openIssues = issues.filter((i) => i.status !== 'resolved' && i.reportedByType !== 'exporter').length;
    threads.push({
      key: `tr:${a.id}`,
      partnerType: 'transporter',
      partnerName: a.businessName,
      replyPath: CLOSED.includes(a.status) ? null : `/cr/transport/${a.id}/messages`,
      replyKind: 'message',
      title: `Road transport – ${a.businessName}`,
      status: a.status,
      awaitingExporter: openIssues > 0 || (last.authorType !== 'exporter' && (last.kind === 'clarification' || last.kind === 'issue')),
      lastAt: last.at,
      items,
    });
  }

  for (const a of await db().select().from(warehouseAssignments).where(eq(warehouseAssignments.shipmentId, shipmentId)).orderBy(asc(warehouseAssignments.createdAt))) {
    const msgs = await db().select().from(warehouseMessages).where(eq(warehouseMessages.assignmentId, a.id)).orderBy(asc(warehouseMessages.createdAt));
    if (!msgs.length) continue;
    const last = msgs[msgs.length - 1]!;
    threads.push({
      key: `wh:${a.id}`,
      partnerType: 'warehouse',
      partnerName: a.facilityName,
      replyPath: CLOSED.includes(a.status) ? null : `/cr/warehouse/${a.id}/messages`,
      replyKind: 'message',
      title: `Warehouse / CFS – ${a.facilityName}`,
      status: a.status,
      awaitingExporter: last.authorType !== 'exporter' && last.kind === 'clarification',
      lastAt: last.createdAt,
      items: msgs.map((m) => ({ id: m.id, kind: m.kind, authorType: m.authorType, authorName: m.authorName, body: m.body, at: m.createdAt })),
    });
  }

  for (const a of await db().select().from(forwarderAssignments).where(eq(forwarderAssignments.shipmentId, shipmentId)).orderBy(asc(forwarderAssignments.createdAt))) {
    const msgs = await db().select().from(forwarderMessages).where(eq(forwarderMessages.assignmentId, a.id)).orderBy(asc(forwarderMessages.createdAt));
    if (!msgs.length) continue;
    const last = msgs[msgs.length - 1]!;
    threads.push({
      key: `fw:${a.id}`,
      partnerType: 'forwarder',
      partnerName: a.companyName,
      replyPath: CLOSED.includes(a.status) ? null : `/cr/forwarder/${a.id}/messages`,
      replyKind: 'message',
      title: `Forwarder / Carrier – ${a.companyName}`,
      status: a.status,
      awaitingExporter: last.authorType !== 'exporter' && last.kind === 'clarification',
      lastAt: last.createdAt,
      items: msgs.map((m) => ({ id: m.id, kind: m.kind, authorType: m.authorType, authorName: m.authorName, body: m.body, at: m.createdAt })),
    });
  }

  threads.sort((x, y) => Number(y.awaitingExporter) - Number(x.awaitingExporter) || (y.lastAt?.getTime() ?? 0) - (x.lastAt?.getTime() ?? 0));
  return { threads, awaitingExporter: threads.filter((t) => t.awaitingExporter).length };
}

export async function exporterConversations(p: Exporter) {
  const shipments = await db()
    .select({ id: exportShipments.id, ref: exportShipments.ref, title: exportShipments.goodsDescription })
    .from(exportShipments)
    .where(eq(exportShipments.orgId, p.orgId));
  const threads: (ConversationThread & { shipmentId: string; shipmentRef: string; shipmentTitle: string | null })[] = [];
  for (let i = 0; i < shipments.length; i += 10) {
    const batch = await Promise.all(shipments.slice(i, i + 10).map(async (shipment) => ({
      shipment,
      conversations: await shipmentConversations(p, shipment.id),
    })));
    for (const { shipment, conversations } of batch) {
      threads.push(...conversations.threads.map((thread) => ({
        ...thread,
        shipmentId: shipment.id,
        shipmentRef: shipment.ref,
        shipmentTitle: shipment.title,
      })));
    }
  }
  threads.sort((x, y) => Number(y.awaitingExporter) - Number(x.awaitingExporter) || (y.lastAt?.getTime() ?? 0) - (x.lastAt?.getTime() ?? 0));
  return { threads, awaitingExporter: threads.filter((t) => t.awaitingExporter).length };
}
