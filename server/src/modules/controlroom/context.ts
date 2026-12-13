import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { config } from '../../config';
import { afterCommit, db } from '../../db/client';
import { brokerAssignments, exportShipments, notifications, shipmentEvents, users } from '../../db/schema';
import { AppError, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { logger } from '../../lib/logger';
import { send } from '../../platform/channels';
import { emitToOrgs } from '../../platform/realtime';

/** Who is acting in the control room: a signed-in exporter user, or a broker holding a restricted session. */
export type Principal =
  | { type: 'exporter'; userId: string; orgId: string; name: string; orgName: string }
  | { type: 'broker'; assignmentId: string; shipmentId: string; sessionId: string; name: string; businessName: string; email: string };

/** A signed-in road transporter user. Kept outside Principal: transporters never use the exporter/broker code paths. */
/** Transporter: no account – a restricted session from a magic link, bound to one transport assignment. */
export type TransporterPrincipal = { type: 'transporter'; assignmentId: string; shipmentId: string; sessionId: string; name: string; orgName: string; email: string };
export type WarehousePrincipal = { type: 'warehouse'; assignmentId: string; shipmentId: string; sessionId: string; name: string; orgName: string; email: string };
export type ForwarderPrincipal = { type: 'forwarder'; assignmentId: string; shipmentId: string; sessionId: string; name: string; orgName: string; email: string };
export type Actor = Principal | TransporterPrincipal | WarehousePrincipal | ForwarderPrincipal;

export const actorLabel = (p: Actor) => (p.type === 'broker' ? `${p.name}, ${p.businessName}` : `${p.name} (${p.orgName})`);
export const actorRole = (p: Actor) => ({ exporter: 'Exporter', broker: 'Customs Broker', transporter: 'Transporter', warehouse: 'Warehouse / CFS', forwarder: 'Forwarder / Carrier' })[p.type];

export type ShipmentRow = typeof exportShipments.$inferSelect;

/** Exporter access: only shipments of the user's own company. Anything else is "not found". */
export async function exporterShipment(p: Principal, shipmentId: string, opts: { lock?: boolean } = {}): Promise<ShipmentRow> {
  if (p.type !== 'exporter') throw notFound('Shipment');
  const q = db().select().from(exportShipments).where(and(eq(exportShipments.id, shipmentId), eq(exportShipments.orgId, p.orgId)));
  const [s] = opts.lock ? await q.for('update') : await q;
  if (!s) throw notFound('Shipment');
  return s;
}

/** Broker access: only the one shipment bound to the session. */
export async function brokerShipment(p: Principal, opts: { lock?: boolean } = {}): Promise<ShipmentRow> {
  if (p.type !== 'broker') throw notFound('Shipment');
  const q = db().select().from(exportShipments).where(eq(exportShipments.id, p.shipmentId));
  const [s] = opts.lock ? await q.for('update') : await q;
  if (!s || s.status === 'cancelled') throw notFound('Shipment');
  return s;
}

export async function shipmentFor(p: Principal, shipmentId: string, opts: { lock?: boolean } = {}) {
  return p.type === 'exporter' ? exporterShipment(p, shipmentId, opts) : brokerShipment(p, opts);
}

export async function activeAssignment(shipmentId: string) {
  const [a] = await db().select().from(brokerAssignments).where(and(eq(brokerAssignments.shipmentId, shipmentId), eq(brokerAssignments.status, 'active')));
  return a ?? null;
}

export interface EventInput {
  shipmentId: string;
  eventType: string;
  summary: string;
  source:
    | 'exporter_entered'
    | 'broker_reported'
    | 'broker_document'
    | 'system'
    | 'transporter_reported'
    | 'transporter_evidence'
    | 'receiving_party_ack'
    | 'warehouse_reported'
    | 'warehouse_evidence'
    | 'handover_disputed'
    | 'forwarder_reported'
    | 'forwarder_evidence'
    | 'external_provider';
  /** When the reported event actually happened, if different from when it was recorded. */
  occurredAt?: Date | null;
  prevValue?: unknown;
  newValue?: unknown;
  documentId?: string | null;
  remarks?: string | null;
  exporterActionRequired?: boolean;
  brokerActionRequired?: boolean;
}

/**
 * Append a timeline event (same transaction as the change it describes). Broker events also
 * notify the exporter's users in the app and, when email is configured, by email.
 */
export async function recordEvent(p: Actor | null, e: EventInput) {
  const row = {
    id: newId('sev'),
    shipmentId: e.shipmentId,
    actorType: p?.type ?? 'system',
    actorId: p ? (p.type === 'exporter' ? p.userId : p.assignmentId) : null,
    actorName: p ? actorLabel(p) : 'System',
    actorRole: p ? actorRole(p) : 'System',
    eventType: e.eventType,
    summary: e.summary,
    prevValue: e.prevValue ?? null,
    newValue: e.newValue ?? null,
    source: e.source,
    documentId: e.documentId ?? null,
    remarks: e.remarks ?? null,
    exporterActionRequired: !!e.exporterActionRequired,
    brokerActionRequired: !!e.brokerActionRequired,
    occurredAt: e.occurredAt ?? null,
  };
  await db().insert(shipmentEvents).values(row);
  if (p && p.type !== 'exporter') await notifyExporter(e.shipmentId, e.summary, e.remarks ?? null, !!e.exporterActionRequired, p.type === 'broker' ? 'customs_broker' : p.type);
  if (p?.type === 'exporter' && e.brokerActionRequired) await notifyBroker(e.shipmentId, e.summary, e.remarks ?? null);
  return row;
}

export async function publishConversationChange(shipmentId: string) {
  const [s] = await db().select({ orgId: exportShipments.orgId }).from(exportShipments).where(eq(exportShipments.id, shipmentId));
  if (!s) return;
  afterCommit(() => emitToOrgs([s.orgId], 'changed', { type: 'conversation', entity: 'message', shipmentId }));
}

async function notifyExporter(shipmentId: string, title: string, body: string | null, actionRequired: boolean, type = 'customs_broker') {
  const [s] = await db().select({ orgId: exportShipments.orgId, ref: exportShipments.ref }).from(exportShipments).where(eq(exportShipments.id, shipmentId));
  if (!s) return;
  const members = await db().select({ id: users.id, email: users.email }).from(users).where(and(eq(users.orgId, s.orgId), eq(users.status, 'active')));
  for (const u of members) {
    await db().insert(notifications).values({
      id: newId('ntf'),
      userId: u.id,
      type,
      severity: actionRequired ? 'warning' : 'info',
      title: `${s.ref}: ${title}`,
      body,
      link: `/shipments/${shipmentId}`,
      shipmentId,
    });
  }
  if (actionRequired) {
    afterCommit(async () => {
      for (const u of members) {
        await send('email', {
          to: u.email,
          userId: u.id,
          subject: `Action needed on ${s.ref}`,
          body: `${title}${body ? `\n\n${body}` : ''}\n\nOpen the shipment: ${config.publicUrl}/shipments/${shipmentId}`,
        }).catch((err) => logger.warn({ err: String(err) }, 'exporter email failed'));
      }
    });
  }
}

async function notifyBroker(shipmentId: string, title: string, body: string | null) {
  const a = await activeAssignment(shipmentId);
  if (!a) return;
  const [s] = await db().select({ ref: exportShipments.ref }).from(exportShipments).where(eq(exportShipments.id, shipmentId));
  afterCommit(async () => {
    await send('email', {
      to: a.email,
      subject: `Update on shipment ${s?.ref ?? ''}`,
      body: `${title}${body ? `\n\n${body}` : ''}\n\nOpen your workspace from the invitation link you received (you will be asked for a one-time code).`,
    }).catch((err) => logger.warn({ err: String(err) }, 'broker email failed'));
  });
}

// ── file type checks ──
const ALLOWED: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/heic': ['.heic'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
};
export const ALLOWED_EXTENSIONS = Object.values(ALLOWED).flat();

/** The file's content decides its type; the extension must agree. */
export async function verifyFileType(buf: Buffer, filename: string): Promise<string> {
  const ext = path.extname(filename).toLowerCase();
  const { fileTypeFromBuffer } = await import('file-type');
  const ft = await fileTypeFromBuffer(buf);
  if (!ft) throw new AppError(415, 'unsupported_type', 'This file type is not accepted. Upload a PDF, image (JPG/PNG), Excel (.xlsx) or Word (.docx) file.');
  const mime = ft.mime === 'application/zip' && (ext === '.xlsx' || ext === '.docx') ? Object.keys(ALLOWED).find((m) => ALLOWED[m]!.includes(ext))! : ft.mime;
  if (!ALLOWED[mime]) throw new AppError(415, 'unsupported_type', `Files of type ${ft.ext.toUpperCase()} are not accepted. Upload a PDF, image, Excel or Word file.`);
  if (!ALLOWED[mime]!.includes(ext)) throw new AppError(415, 'type_mismatch', `The file name ends in ${ext || '(no extension)'} but the content is ${ft.ext.toUpperCase()}. Rename or re-export the file.`);
  return mime;
}

/** Display-safe file name: no path, no control characters, bounded length. */
export function safeFilename(name: string) {
  const base = path.basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  const ext = path.extname(base).slice(0, 10);
  const stem = base.slice(0, base.length - ext.length).slice(0, 120) || 'document';
  return stem + ext;
}

export const maskEmail = (e: string) => {
  const [u, d] = e.split('@');
  return `${u!.slice(0, 2)}${'*'.repeat(Math.max(1, u!.length - 2))}@${d}`;
};
