import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, insert, newId, now, run, tx, type Row } from '../../db';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { publish } from '../../lib/events';
import { config } from '../../config';
import { requireShipmentOwner, shipmentAccess, shipmentOrgIds } from '../shipments/access';
import { DOCUMENT_TYPES, REQUIRED_DOCUMENTS, docTypeLabel, type Mode } from '../../../../shared/constants';

export interface UploadedFile {
  originalname: string;
  path: string; // temp path written by multer
  mimetype: string;
  size: number;
}

export interface DocumentMeta {
  doc_type: string;
  title?: string | null;
  visibility?: 'all_parties' | 'restricted';
  share_with?: string[];
  task_id?: string | null;
  replaces_id?: string | null;
}

/** Visibility rule: exporter sees all; uploader sees own; others see all_parties docs or those explicitly shared. */
function visibleSql(alias = 'd') {
  return `(${alias}.visibility = 'all_parties' OR ${alias}.uploaded_by_org = ? OR EXISTS (SELECT 1 FROM document_shares ds WHERE ds.document_id = ${alias}.id AND ds.org_id = ?))`;
}

function hydrate(d: Row) {
  const shares = all<{ org_id: string; name: string }>(
    'SELECT ds.org_id, o.name FROM document_shares ds JOIN organizations o ON o.id = ds.org_id WHERE ds.document_id = ?',
    d.id,
  );
  const { stored_name: _s, ...rest } = d;
  return { ...rest, shared_with: shares, type_label: docTypeLabel(d.doc_type) };
}

export function listDocuments(actor: Actor, shipmentIdOrRef: string, opts: { includeSuperseded?: boolean } = {}) {
  const { shipment, isOwner } = shipmentAccess(shipmentIdOrRef, actor);
  const filter = isOwner || actor.isAdmin ? '1=1' : visibleSql();
  const params = isOwner || actor.isAdmin ? [] : [actor.orgId, actor.orgId];
  return all(
    `SELECT d.*, o.name AS uploader_name FROM documents d JOIN organizations o ON o.id = d.uploaded_by_org
      WHERE d.shipment_id = ? AND ${filter} ${opts.includeSuperseded ? '' : `AND d.status != 'superseded'`}
      ORDER BY d.created_at DESC`,
    shipment.id,
    ...params,
  ).map(hydrate);
}

export function documentVersions(actor: Actor, documentId: string) {
  const doc = getVisibleDocument(actor, documentId);
  return all(
    `SELECT d.*, o.name AS uploader_name FROM documents d JOIN organizations o ON o.id = d.uploaded_by_org
      WHERE d.group_id = ? ORDER BY d.version DESC`,
    doc.group_id,
  ).map(hydrate);
}

export function getVisibleDocument(actor: Actor, documentId: string) {
  const d = get('SELECT * FROM documents WHERE id = ?', documentId);
  if (!d) throw notFound('Document');
  const { isOwner } = shipmentAccess(d.shipment_id, actor);
  if (isOwner || actor.isAdmin) return d;
  const ok = get(`SELECT 1 FROM documents d WHERE d.id = ? AND ${visibleSql()}`, documentId, actor.orgId, actor.orgId);
  if (!ok) throw forbidden('This document has not been shared with you');
  return d;
}

export function documentFilePath(d: Row) {
  return path.join(config.uploadDir, d.stored_name);
}

/** Move an uploaded temp file into permanent storage and register it on the shipment. */
export function addDocument(actor: Actor, shipmentIdOrRef: string, file: UploadedFile, meta: DocumentMeta) {
  const { shipment, canWrite } = shipmentAccess(shipmentIdOrRef, actor);
  if (!canWrite) throw forbidden();
  if (!DOCUMENT_TYPES.some((t) => t.id === meta.doc_type)) throw badRequest('Unknown document type');

  let groupId = newId('dgr');
  let version = 1;
  let previous: Row | undefined;
  if (meta.replaces_id) {
    previous = get('SELECT * FROM documents WHERE id = ? AND shipment_id = ?', meta.replaces_id, shipment.id);
    if (!previous) throw notFound('Document to replace');
    if (previous.uploaded_by_org !== actor.orgId && shipment.exporter_org_id !== actor.orgId) {
      throw forbidden('Only the uploader or the exporter can publish a new version');
    }
    groupId = previous.group_id;
    version = (get<{ v: number }>('SELECT MAX(version) AS v FROM documents WHERE group_id = ?', groupId)?.v ?? 1) + 1;
  }
  if (meta.task_id && !get('SELECT 1 FROM tasks WHERE id = ? AND shipment_id = ?', meta.task_id, shipment.id)) {
    throw badRequest('Task does not belong to this shipment');
  }

  const buffer = fs.readFileSync(file.path);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const ext = path.extname(file.originalname).slice(0, 10).replace(/[^.\w]/g, '');
  const storedName = `${newId('f')}${ext}`;
  fs.renameSync(file.path, path.join(config.uploadDir, storedName));

  const id = newId('doc');
  const visibility = meta.visibility ?? 'all_parties';
  tx(() => {
    insert('documents', {
      id,
      shipment_id: shipment.id,
      group_id: groupId,
      version,
      doc_type: meta.doc_type,
      title: meta.title?.trim() || `${docTypeLabel(meta.doc_type)}${version > 1 ? ` v${version}` : ''}`,
      file_name: file.originalname,
      stored_name: storedName,
      mime: file.mimetype,
      size: file.size,
      sha256,
      visibility,
      status: 'shared',
      task_id: meta.task_id ?? null,
      uploaded_by_org: actor.orgId,
      uploaded_by_label: actor.label,
      source: actor.source,
      created_at: now(),
    });
    if (visibility === 'restricted') {
      for (const orgId of new Set([...(meta.share_with ?? []), shipment.exporter_org_id])) {
        if (orgId !== actor.orgId) insert('document_shares', { document_id: id, org_id: orgId });
      }
    }
    if (previous) run(`UPDATE documents SET status = 'superseded' WHERE group_id = ? AND id != ?`, groupId, id);
  });

  const recipients =
    visibility === 'all_parties' ? shipmentOrgIds(shipment.id) : [shipment.exporter_org_id, ...(meta.share_with ?? [])];
  const label = docTypeLabel(meta.doc_type);
  publish({
    type: 'document.shared',
    actor,
    shipmentId: shipment.id,
    summary: `${label}${version > 1 ? ` v${version}` : ''} uploaded (${file.originalname})`,
    audienceOrgIds: recipients,
    notify: {
      orgIds: recipients.filter((o) => o !== actor.orgId),
      title: `${shipment.ref}: ${label}${version > 1 ? ` v${version}` : ''} shared`,
      body: `${actor.label} shared ${file.originalname}`,
      link: `/shipments/${shipment.id}?tab=documents`,
    },
    data: { document_id: id, ref: shipment.ref, doc_type: meta.doc_type, version, sha256, file_name: file.originalname },
  });
  return hydrate(get('SELECT d.*, o.name AS uploader_name FROM documents d JOIN organizations o ON o.id = d.uploaded_by_org WHERE d.id = ?', id)!);
}

export function reviewDocument(actor: Actor, documentId: string, input: { status: 'approved' | 'rejected'; note?: string | null }) {
  const d = get('SELECT * FROM documents WHERE id = ?', documentId);
  if (!d) throw notFound('Document');
  const { shipment } = requireShipmentOwner(d.shipment_id, actor);
  if (d.status === 'superseded') throw badRequest('This version has been superseded');
  if (input.status === 'rejected' && !input.note) throw badRequest('Please explain why the document is rejected');
  run('UPDATE documents SET status = ?, review_note = ? WHERE id = ?', input.status, input.note ?? null, documentId);
  publish({
    type: 'document.reviewed',
    actor,
    shipmentId: shipment.id,
    summary: `${docTypeLabel(d.doc_type)} ${input.status}${input.note ? `: ${input.note}` : ''}`,
    audienceOrgIds: shipmentOrgIds(shipment.id),
    notify:
      d.uploaded_by_org !== actor.orgId
        ? {
            orgIds: [d.uploaded_by_org],
            title: `${shipment.ref}: ${docTypeLabel(d.doc_type)} ${input.status}`,
            body: input.note ?? null,
            link: `/shipments/${shipment.id}?tab=documents`,
            severity: input.status === 'rejected' ? 'critical' : 'success',
          }
        : undefined,
    data: { document_id: documentId, status: input.status, ref: shipment.ref },
  });
  return hydrate(get('SELECT d.*, o.name AS uploader_name FROM documents d JOIN organizations o ON o.id = d.uploaded_by_org WHERE d.id = ?', documentId)!);
}

export function updateSharing(actor: Actor, documentId: string, input: { visibility: 'all_parties' | 'restricted'; share_with?: string[] }) {
  const d = get('SELECT * FROM documents WHERE id = ?', documentId);
  if (!d) throw notFound('Document');
  const { shipment, isOwner } = shipmentAccess(d.shipment_id, actor);
  if (!isOwner && d.uploaded_by_org !== actor.orgId) throw forbidden('Only the uploader or the exporter can change sharing');
  tx(() => {
    run('UPDATE documents SET visibility = ? WHERE id = ?', input.visibility, documentId);
    run('DELETE FROM document_shares WHERE document_id = ?', documentId);
    if (input.visibility === 'restricted') {
      for (const orgId of new Set([...(input.share_with ?? []), shipment.exporter_org_id])) {
        if (orgId !== d.uploaded_by_org) insert('document_shares', { document_id: documentId, org_id: orgId });
      }
    }
  });
  publish({
    type: 'document.shared',
    actor,
    shipmentId: shipment.id,
    summary: `Sharing changed for ${docTypeLabel(d.doc_type)}`,
    audienceOrgIds: shipmentOrgIds(shipment.id),
    noActivity: true,
  });
  return hydrate(get('SELECT d.*, o.name AS uploader_name FROM documents d JOIN organizations o ON o.id = d.uploaded_by_org WHERE d.id = ?', documentId)!);
}

/** Which required documents are present for the shipment's mode, and who owes the missing ones. */
export function documentChecklist(shipment: Row) {
  const required = REQUIRED_DOCUMENTS[shipment.mode as Mode] ?? [];
  const docs = all<{ doc_type: string; status: string; id: string; version: number }>(
    `SELECT doc_type, status, id, version FROM documents WHERE shipment_id = ? AND status != 'superseded'`,
    shipment.id,
  );
  return required.map((r) => {
    const matches = docs.filter((d) => d.doc_type === r.type);
    const best = matches.find((d) => d.status === 'approved') ?? matches.find((d) => d.status === 'shared') ?? matches[0];
    return {
      type: r.type,
      label: docTypeLabel(r.type),
      responsible: r.responsible,
      status: !best ? 'missing' : best.status === 'approved' ? 'approved' : best.status === 'rejected' ? 'rejected' : 'uploaded',
      document_id: best?.id ?? null,
    };
  });
}
