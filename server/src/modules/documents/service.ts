import path from 'node:path';
import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { DocumentStatus, docTypeLabel, fromMinor, isCommercialDoc, roleLabel, type DocumentStatus as DStatus } from '@softlink/shared';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { documentRequirements, documents, shareLinks, shipmentParties } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { randomToken, sha256 } from '../../lib/crypto';
import { newId } from '../../lib/ids';
import { aiExtractFields, aiMode } from '../../platform/ai';
import { publish } from '../../platform/events';
import { enqueue, registerJob } from '../../platform/queue';
import { scanBuffer } from '../../platform/scanner';
import { storage } from '../../platform/storage';
import { getAccess, requireActive, requireExporter, type ShipmentAccess } from '../shipments/access';
import { orgNames } from '../shipments/repository';
import { raiseSystemException, resolveSystemException } from '../exceptions/service';
import { extractWithRules, findMismatches, textOf, type MismatchSource } from './extract';

type DocRow = typeof documents.$inferSelect;

/** Allowed uploads, decided from the file's bytes – not its name. */
const ALLOWED: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/heic': ['.heic'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'text/csv': ['.csv'],
  'text/plain': ['.txt'],
};

export async function sniffMime(buf: Buffer, filename: string): Promise<string> {
  const ext = path.extname(filename).toLowerCase();
  const { fileTypeFromBuffer } = await import('file-type');
  const ft = await fileTypeFromBuffer(buf);
  if (ft) {
    // xlsx/docx are zip files; file-type detects them as such
    const mime = ft.mime === 'application/zip' && (ext === '.xlsx' || ext === '.docx') ? Object.keys(ALLOWED).find((m) => ALLOWED[m]!.includes(ext))! : ft.mime;
    if (!ALLOWED[mime]) throw new AppError(415, 'unsupported_type', `Files of type ${ft.ext.toUpperCase()} are not accepted. Upload PDF, images, Excel, Word or CSV.`);
    if (!ALLOWED[mime]!.includes(ext)) throw new AppError(415, 'type_mismatch', `The file name says ${ext || 'no extension'} but the content is ${ft.ext.toUpperCase()}. Rename or re-export the file.`);
    return mime;
  }
  // no magic number: only plain text is acceptable
  if ((ext === '.csv' || ext === '.txt') && !buf.subarray(0, 4096).includes(0)) return ext === '.csv' ? 'text/csv' : 'text/plain';
  throw new AppError(415, 'unsupported_type', 'This file type is not accepted. Upload PDF, images, Excel, Word or CSV.');
}

/** Can this actor see this document? Commercial documents need viewCommercials whoever shared them. */
export function canSee(a: ShipmentAccess, actor: Actor, d: DocRow): boolean {
  if (a.isExporter) return true;
  if (actor.orgId && d.uploadedByOrgId === actor.orgId) return true;
  if (isCommercialDoc(d.docType) && !a.perms.viewCommercials) return false;
  if (d.visibility === 'all_parties') return true;
  if (d.visibility === 'roles') return a.roles.some((r) => d.visibleRoles.includes(r));
  if (d.visibility === 'orgs') return !!actor.orgId && d.visibleOrgIds.includes(actor.orgId);
  return false; // private
}

async function partiesWhoCanSee(a: ShipmentAccess, d: DocRow): Promise<string[]> {
  const parties = await db().select().from(shipmentParties).where(and(eq(shipmentParties.shipmentId, a.shipment.id), eq(shipmentParties.status, 'active')));
  const byOrg = new Map<string, { roles: string[]; commercial: boolean }>();
  for (const p of parties) {
    const e = byOrg.get(p.orgId) ?? { roles: [], commercial: false };
    e.roles.push(p.role);
    e.commercial ||= p.permissions.viewCommercials;
    byOrg.set(p.orgId, e);
  }
  const out: string[] = [];
  for (const [orgId, e] of byOrg) {
    const access: ShipmentAccess = { ...a, isExporter: orgId === a.shipment.exporterOrgId, roles: e.roles, perms: { ...a.perms, viewCommercials: e.commercial } };
    if (canSee(access, { orgId } as Actor, d)) out.push(orgId);
  }
  return out;
}

export async function listDocuments(actor: Actor, shipmentId: string) {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const all = await db().select().from(documents).where(eq(documents.shipmentId, shipmentId)).orderBy(asc(documents.docType), desc(documents.version));
  const visible = all.filter((d) => canSee(a, actor, d));
  const names = await orgNames(visible.map((d) => d.uploadedByOrgId));
  const groups = new Map<string, DocRow[]>();
  for (const d of visible) groups.set(d.groupId, [...(groups.get(d.groupId) ?? []), d]);
  const items = [...groups.values()].map((versions) => {
    const latest = versions[0]!;
    return {
      ...serialize(latest, names),
      versions: versions.map((v) => serialize(v, names)),
      canReview: canReview(a, actor, latest),
      nextStatuses: DocumentStatus.next(latest.status as DStatus),
    };
  });
  const reqs = await db().select().from(documentRequirements).where(eq(documentRequirements.shipmentId, shipmentId));
  const requirements = reqs.map((r) => {
    const docs = all.filter((d) => d.docType === r.docType && d.status !== 'superseded');
    const best = docs.find((d) => d.status === 'approved') ?? docs.find((d) => d.status === 'uploaded') ?? docs.find((d) => d.status === 'rejected');
    const hidden = best && !canSee(a, actor, best);
    return {
      ...r,
      ownerLabel: roleLabel(r.ownerRole),
      state: r.waived ? 'waived' : !best ? 'missing' : best.status === 'approved' ? 'approved' : best.status === 'rejected' ? 'rejected' : 'uploaded',
      documentId: hidden ? null : best?.id ?? null,
      restricted: !!hidden,
      mine: a.roles.includes(r.ownerRole),
    };
  });
  return { documents: items, requirements, mismatches: await computeMismatches(shipmentId, a, actor), aiMode: aiMode() };
}

function serialize(d: DocRow, names: Map<string, string>) {
  return {
    id: d.id,
    groupId: d.groupId,
    version: d.version,
    docType: d.docType,
    docTypeLabel: docTypeLabel(d.docType),
    title: d.title,
    filename: d.filename,
    mime: d.mime,
    sizeBytes: d.sizeBytes,
    sha256: d.sha256,
    status: d.status,
    reviewNote: d.reviewNote,
    reviewedAt: d.reviewedAt,
    visibility: d.visibility,
    visibleRoles: d.visibleRoles,
    visibleOrgIds: d.visibleOrgIds,
    scanStatus: d.scanStatus,
    extraction: d.extraction,
    extractionStatus: d.extractionStatus,
    confirmedFields: d.confirmedFields,
    uploadedByOrgId: d.uploadedByOrgId,
    uploadedByOrgName: names.get(d.uploadedByOrgId) ?? null,
    uploadSource: d.uploadSource,
    commercial: isCommercialDoc(d.docType),
    createdAt: d.createdAt,
  };
}

/** Exporter reviews partners' documents; the customs broker and forwarder review the exporter's. */
function canReview(a: ShipmentAccess, actor: Actor, d: DocRow) {
  if (d.status !== 'uploaded' || d.uploadedByOrgId === actor.orgId) return false;
  if (a.isExporter) return true;
  return d.uploadedByOrgId === a.shipment.exporterOrgId && (a.roles.includes('customs_broker') || a.roles.includes('freight_forwarder'));
}

export interface UploadMeta {
  docType: string;
  title?: string;
  visibility: 'all_parties' | 'roles' | 'orgs' | 'private';
  roles: string[];
  orgIds: string[];
  replacesDocumentId?: string | null;
}

export async function uploadDocument(actor: Actor, shipmentId: string, file: { buffer: Buffer; originalname: string }, meta: UploadMeta) {
  if (!file?.buffer?.length) throw badRequest('Choose a file to upload');
  if (file.buffer.length > config.maxUploadBytes) throw new AppError(413, 'too_large', `File is larger than ${config.maxUploadBytes / 1024 / 1024} MB`);
  const a = await getAccess(actor, shipmentId);
  if (actor.guest) {
    if (!['handover_photo', 'lorry_receipt', 'eway_bill', 'other'].includes(meta.docType)) throw forbidden('This link can only upload photos and transport documents');
  } else {
    requireActive(a);
    if (!a.perms.uploadDocuments) throw forbidden('You are not allowed to upload documents on this shipment');
  }
  if (['cancelled', 'closed'].includes(a.shipment.status)) throw conflict(`This shipment is ${a.shipment.status}`);
  const mime = await sniffMime(file.buffer, file.originalname);
  const scan = await scanBuffer(file.buffer);
  if (scan === 'infected') throw new AppError(422, 'infected', 'This file failed the virus scan and was not stored');
  const hash = sha256(file.buffer);
  const id = newId('doc');
  const safeName = path.basename(file.originalname).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  const key = `shipments/${shipmentId}/${id}-${safeName}`;
  await storage().put(key, file.buffer, mime);
  try {
    return await tx(async () => {
      let groupId = id;
      let version = 1;
      if (meta.replacesDocumentId) {
        const [prev] = await db().select().from(documents).where(and(eq(documents.id, meta.replacesDocumentId), eq(documents.shipmentId, shipmentId))).for('update');
        if (!prev) throw badRequest('The document you are replacing was not found');
        if (prev.uploadedByOrgId !== actor.orgId && !a.isExporter) throw forbidden('Only the company that uploaded a document (or the exporter) can upload a new version');
        if (prev.status === 'superseded') throw conflict('A newer version already exists – replace the latest one');
        DocumentStatus.assert(prev.status as DStatus, 'superseded');
        await db().update(documents).set({ status: 'superseded' }).where(eq(documents.id, prev.id));
        groupId = prev.groupId;
        version = prev.version + 1;
      }
      if (meta.visibility === 'roles' && !meta.roles.length) throw badRequest('Choose which roles can see this document');
      if (meta.visibility === 'orgs' && !meta.orgIds.length) throw badRequest('Choose which companies can see this document');
      const [d] = await db()
        .insert(documents)
        .values({
          id,
          shipmentId,
          groupId,
          version,
          docType: meta.docType,
          title: meta.title || docTypeLabel(meta.docType),
          filename: safeName,
          mime,
          sizeBytes: file.buffer.length,
          sha256: hash,
          storageKey: key,
          uploadedByOrgId: actor.orgId ?? a.shipment.exporterOrgId,
          uploadedByUserId: actor.userId,
          uploadSource: actor.source,
          visibility: meta.visibility,
          visibleRoles: meta.roles,
          visibleOrgIds: meta.orgIds,
          scanStatus: scan === 'error' ? 'not_scanned' : scan,
        })
        .returning();
      const audience = (await partiesWhoCanSee(a, d!)).filter((o) => o !== actor.orgId);
      await publish({
        type: 'document.shared',
        actor,
        entity: 'document',
        entityId: id,
        shipmentId,
        summary: `Uploaded ${docTypeLabel(meta.docType)}${version > 1 ? ` (version ${version})` : ''}`,
        data: { ref: a.shipment.ref, docType: meta.docType, version, documentId: id },
        orgIds: audience,
        notify: [{ orgIds: audience, type: 'document', title: `${actor.kind === 'guest' ? actor.guest?.label ?? 'Driver' : actor.orgName} shared ${docTypeLabel(meta.docType)} on ${a.shipment.ref}`, link: `/shipments/${shipmentId}?tab=documents` }],
      });
      if (['commercial_invoice', 'packing_list', 'shipping_bill', 'bill_of_lading', 'airway_bill', 'vgm_declaration', 'eway_bill'].includes(meta.docType) && (mime === 'application/pdf' || mime.startsWith('text/'))) {
        await enqueue('document.extract', { documentId: id }, { idempotencyKey: `extract:${id}` });
      }
      return d!;
    });
  } catch (err) {
    await storage().remove(key).catch(() => {});
    throw err;
  }
}

async function loadVisible(actor: Actor, documentId: string) {
  const [d] = await db().select().from(documents).where(eq(documents.id, documentId));
  if (!d) throw notFound('Document');
  const a = await getAccess(actor, d.shipmentId);
  if (actor.guest) {
    if (d.uploadSource !== 'guest' || d.uploadedByUserId !== null) throw notFound('Document');
  } else {
    requireActive(a);
    if (!canSee(a, actor, d)) throw notFound('Document');
  }
  return { d, a };
}

export async function downloadDocument(actor: Actor, documentId: string) {
  const { d, a } = await loadVisible(actor, documentId);
  const body = await storage().get(d.storageKey);
  await publish({ type: 'document.downloaded', actor, entity: 'document', entityId: d.id, shipmentId: a.shipment.id, summary: `Downloaded ${d.title} v${d.version}` });
  return { body, filename: d.filename, mime: d.mime };
}

export async function reviewDocument(actor: Actor, documentId: string, decision: 'approved' | 'rejected', note?: string | null) {
  return tx(async () => {
    const { d, a } = await loadVisible(actor, documentId);
    if (!canReview(a, actor, d)) throw forbidden(d.uploadedByOrgId === actor.orgId ? 'You cannot review your own document' : 'You cannot review this document');
    DocumentStatus.assert(d.status as DStatus, decision);
    if (decision === 'rejected' && !note) throw badRequest('Say what needs to change');
    await db().update(documents).set({ status: decision, reviewNote: note ?? null, reviewedBy: actor.userId, reviewedAt: new Date() }).where(eq(documents.id, d.id));
    await publish({
      type: 'document.reviewed',
      actor,
      entity: 'document',
      entityId: d.id,
      shipmentId: a.shipment.id,
      summary: `${decision === 'approved' ? 'Approved' : 'Rejected'} ${d.title} v${d.version}${note ? `: ${note}` : ''}`,
      data: { ref: a.shipment.ref, docType: d.docType, decision },
      notify: [{ orgIds: [d.uploadedByOrgId], type: 'document', title: `${actor.orgName} ${decision} your ${docTypeLabel(d.docType)} (${a.shipment.ref})`, body: note ?? undefined, link: `/shipments/${a.shipment.id}?tab=documents`, severity: decision === 'rejected' ? 'warning' : 'success' }],
    });
    return { ok: true };
  });
}

// ── expiring share links ───────────────────────────────────────────
export async function createShareLink(actor: Actor, documentId: string, hours: number) {
  const { d, a } = await loadVisible(actor, documentId);
  if (isCommercialDoc(d.docType) && !a.perms.viewCommercials) throw forbidden('You cannot share commercial documents');
  const token = randomToken();
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  await db().insert(shareLinks).values({ id: newId('lnk'), kind: 'document', targetId: d.id, shipmentId: d.shipmentId, tokenHash: sha256(token), createdBy: actor.userId ?? 'api', createdByOrgId: actor.orgId!, expiresAt });
  await publish({ type: 'document.link_created', actor, entity: 'document', entityId: d.id, shipmentId: d.shipmentId, summary: `Created a ${hours}h download link for ${d.title}` });
  return { url: `${config.publicUrl}/api/public/documents/${token}`, expiresAt };
}

export async function listShareLinks(actor: Actor, documentId: string) {
  await loadVisible(actor, documentId);
  return db().select({ id: shareLinks.id, expiresAt: shareLinks.expiresAt, revokedAt: shareLinks.revokedAt, useCount: shareLinks.useCount, lastUsedAt: shareLinks.lastUsedAt, createdAt: shareLinks.createdAt }).from(shareLinks).where(and(eq(shareLinks.kind, 'document'), eq(shareLinks.targetId, documentId)));
}

export async function revokeShareLink(actor: Actor, linkId: string) {
  const [l] = await db().select().from(shareLinks).where(eq(shareLinks.id, linkId));
  if (!l || l.createdByOrgId !== actor.orgId) throw notFound('Link');
  await db().update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, linkId));
  return { ok: true };
}

export async function publicDownload(token: string) {
  const [l] = await db().select().from(shareLinks).where(and(eq(shareLinks.tokenHash, sha256(token)), eq(shareLinks.kind, 'document'), isNull(shareLinks.revokedAt), gt(shareLinks.expiresAt, new Date())));
  if (!l) throw new AppError(410, 'link_expired', 'This link has expired or was revoked. Ask the sender for a new one.');
  const [d] = await db().select().from(documents).where(eq(documents.id, l.targetId));
  if (!d) throw notFound('Document');
  await db().update(shareLinks).set({ useCount: l.useCount + 1, lastUsedAt: new Date() }).where(eq(shareLinks.id, l.id));
  return { body: await storage().get(d.storageKey), filename: d.filename, mime: d.mime };
}

// ── extraction (suggestions a person must confirm) ──────────────────
registerJob('document.extract', async (p) => {
  const [d] = await db().select().from(documents).where(eq(documents.id, String(p.documentId)));
  if (!d || d.extractionStatus === 'confirmed') return;
  const buf = await storage().get(d.storageKey);
  const text = await textOf(buf, d.mime);
  let mode: 'claude' | 'rules' | 'none' = 'none';
  let fields: Record<string, unknown> = {};
  if (text) {
    const ai = await aiExtractFields(d.docType, text);
    if (ai) {
      mode = 'claude';
      fields = ai;
    } else {
      mode = 'rules';
      fields = extractWithRules(text);
    }
  }
  const found = Object.values(fields).filter((v) => v !== null && v !== undefined).length;
  await db()
    .update(documents)
    .set({ extraction: { mode, fields, at: new Date().toISOString() }, extractionStatus: found ? 'suggested' : 'none' })
    .where(eq(documents.id, d.id));
});

export async function runExtractionNow(actor: Actor, documentId: string) {
  const { d } = await loadVisible(actor, documentId);
  await enqueue('document.extract', { documentId: d.id }, { idempotencyKey: `extract:${d.id}:${Date.now()}` });
  return { queued: true };
}

const CONFIRMABLE = ['invoiceNo', 'invoiceDate', 'invoiceValue', 'currency', 'grossWeightKg', 'netWeightKg', 'packages', 'hsCode', 'consignee', 'containerNo', 'blOrAwbNo'];

export async function confirmExtraction(actor: Actor, documentId: string, fields: Record<string, string | number | null>) {
  return tx(async () => {
    const { d, a } = await loadVisible(actor, documentId);
    if (d.uploadedByOrgId !== actor.orgId && !a.isExporter) throw forbidden('Only the uploader or the exporter can confirm extracted fields');
    const clean: Record<string, unknown> = {};
    for (const k of CONFIRMABLE) {
      const v = fields[k];
      if (v === undefined || v === null || v === '') continue;
      clean[k] = ['invoiceValue', 'grossWeightKg', 'netWeightKg', 'packages'].includes(k) ? Number(v) : String(v).trim();
      if (typeof clean[k] === 'number' && !Number.isFinite(clean[k] as number)) throw badRequest(`${k} must be a number`);
    }
    await db().update(documents).set({ confirmedFields: clean, extractionStatus: 'confirmed', confirmedBy: actor.userId }).where(eq(documents.id, d.id));
    await publish({ type: 'document.fields_confirmed', actor, entity: 'document', entityId: d.id, shipmentId: d.shipmentId, summary: `Confirmed ${Object.keys(clean).length} field(s) on ${d.title}` });
    await syncMismatchException(d.shipmentId, actor);
    return { ok: true, fields: clean };
  });
}

async function mismatchSources(shipmentId: string): Promise<MismatchSource[]> {
  const docs = await db().select().from(documents).where(and(eq(documents.shipmentId, shipmentId), eq(documents.extractionStatus, 'confirmed'), inArray(documents.status, ['uploaded', 'approved'])));
  const { getShipment } = await import('../shipments/repository');
  const s = (await getShipment(shipmentId))!;
  const sources: MismatchSource[] = [
    {
      source: 'Shipment profile',
      fields: {
        grossWeightKg: s.grossWeightKg,
        netWeightKg: s.netWeightKg,
        packages: s.packages,
        hsCode: s.hsCode,
        invoiceValue: s.invoiceValueMinor != null && s.invoiceCurrency ? fromMinor(s.invoiceValueMinor, s.invoiceCurrency) : null,
        currency: s.invoiceCurrency,
      },
    },
  ];
  for (const d of docs) sources.push({ source: `${docTypeLabel(d.docType)} v${d.version}`, documentId: d.id, fields: (d.confirmedFields ?? {}) as MismatchSource['fields'] });
  return sources;
}

async function computeMismatches(shipmentId: string, a: ShipmentAccess, actor: Actor) {
  const sources = await mismatchSources(shipmentId);
  const all = findMismatches(sources);
  if (a.perms.viewCommercials) return all;
  // hide values from commercial documents the viewer cannot see
  return all.filter((m) => m.field !== 'invoiceValue').map((m) => ({ ...m, values: m.values.filter((v) => !v.source.startsWith('Commercial invoice') || actor.orgId === a.shipment.exporterOrgId) }));
}

/** Raise (or clear) one "document mismatch" exception per shipment, owned by the exporter. */
export async function syncMismatchException(shipmentId: string, actor: Actor) {
  const mismatches = findMismatches(await mismatchSources(shipmentId));
  const key = `mismatch:${shipmentId}`;
  if (mismatches.length) {
    const { getShipment } = await import('../shipments/repository');
    const s = (await getShipment(shipmentId))!;
    await raiseSystemException({
      shipmentId,
      type: 'mismatch',
      severity: mismatches.some((m) => m.field === 'hsCode' || m.field === 'packages') ? 'high' : 'medium',
      title: `Documents disagree on ${mismatches.map((m) => m.label.toLowerCase()).join(', ')}`,
      // values of the invoice are commercial: name the sources only, never the amounts
      description: mismatches
        .map((m) => (m.field === 'invoiceValue' ? `${m.label} differs between ${m.values.map((v) => v.source).join(', ')} (see Documents)` : `${m.label}: ${m.values.map((v) => `${v.source} = ${v.value}`).join('; ')}`))
        .join('\n'),
      ownerOrgId: s.exporterOrgId,
      dedupeKey: key,
    });
  } else await resolveSystemException(key, actor, 'All confirmed documents now agree');
  return mismatches;
}

// ── checklist editing ──────────────────────────────────────────────
export async function addRequirement(actor: Actor, shipmentId: string, input: { docType: string; owner: string; reason: string }) {
  const a = await getAccess(actor, shipmentId);
  requireExporter(a);
  const rows = await db()
    .insert(documentRequirements)
    .values({ id: newId('drq'), shipmentId, docType: input.docType, ownerRole: input.owner, required: true, reason: input.reason, source: 'user', updatedBy: actor.userId })
    .onConflictDoUpdate({ target: [documentRequirements.shipmentId, documentRequirements.docType], set: { required: true, waived: false, reason: input.reason, ownerRole: input.owner, updatedBy: actor.userId } })
    .returning();
  await publish({ type: 'document.requirement_added', actor, entity: 'shipment', entityId: shipmentId, shipmentId, summary: `Added ${docTypeLabel(input.docType)} to the checklist: ${input.reason}` });
  return rows[0]!;
}

export async function waiveRequirement(actor: Actor, requirementId: string, waived: boolean, reason: string) {
  const [r] = await db().select().from(documentRequirements).where(eq(documentRequirements.id, requirementId));
  if (!r) throw notFound('Checklist item');
  const a = await getAccess(actor, r.shipmentId);
  requireExporter(a);
  await db().update(documentRequirements).set({ waived, waivedReason: waived ? reason : null, updatedBy: actor.userId }).where(eq(documentRequirements.id, r.id));
  await publish({ type: 'document.requirement_changed', actor, entity: 'shipment', entityId: r.shipmentId, shipmentId: r.shipmentId, summary: `${waived ? 'Marked not needed' : 'Required again'}: ${docTypeLabel(r.docType)} – ${reason}` });
  return { ok: true };
}
