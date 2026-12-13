import { transportForBroker } from './transport';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  BROKER_PERMISSIONS, CUSTOMS_MILESTONES, CR_FIELD_LABELS, CR_REQUEST_CATEGORIES, crDocLabel, crMissing, milestoneDef, milestoneStateLabel,
  normaliseLicence, type CrShipmentFields,
  TRANSPORT_DOC_TYPE_IDS, forwarderDocLabel,
} from '@softlink/shared';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import {
  brokerAssignments, brokerInvitations, brokerSessions, crDocuments, customsMilestones, customsRequestMessages, customsRequests, exportShipmentRevisions,
  exportShipments, notifications, organizations, shipmentEvents,
} from '../../db/schema';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, badRequest, conflict, forbidden, notFound, staleVersion } from '../../lib/errors';
import { newId, nextCounter } from '../../lib/ids';
import { channelModes, outboundSuppressed, send } from '../../platform/channels';
import { scanBuffer } from '../../platform/scanner';
import { storage } from '../../platform/storage';
import { lookupLicence } from './registry';
import {
  activeAssignment, brokerShipment, exporterShipment, maskEmail, recordEvent, safeFilename, shipmentFor, verifyFileType, type Principal, type ShipmentRow,
  publishConversationChange,
} from './context';

// ═════════════════════════════ shipments ═════════════════════════════

async function nextRef() {
  const yy = String(new Date().getUTCFullYear()).slice(2);
  return `EX-${yy}-${String(await nextCounter(`xshipment-${yy}`)).padStart(5, '0')}`;
}

export async function createDraft(p: Principal, input: CrShipmentFields) {
  if (p.type !== 'exporter') throw forbidden();
  return tx(async () => {
    const id = newId('xs');
    const [s] = await db()
      .insert(exportShipments)
      .values({ id, ref: await nextRef(), orgId: p.orgId, status: 'draft', ...clean(input), originCountry: input.originCountry ?? 'India', hsNeedsConfirmation: !!input.hsNeedsConfirmation, createdBy: p.userId })
      .returning();
    return s!;
  });
}

const EDITABLE = Object.keys(CR_FIELD_LABELS);
function clean(input: Partial<CrShipmentFields>) {
  const out: Record<string, unknown> = {};
  for (const k of EDITABLE) if (k in input) out[k] = (input as Record<string, unknown>)[k];
  return out;
}

export async function updateShipment(p: Principal, shipmentId: string, input: Partial<CrShipmentFields> & { version: number }) {
  return tx(async () => {
    const s = await exporterShipment(p, shipmentId, { lock: true });
    if (s.status === 'cancelled') throw conflict('This draft was discarded');
    if (s.version !== input.version) throw staleVersion('shipment');
    const patch = clean(input);
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [k, v] of Object.entries(patch)) {
      const before = (s as Record<string, unknown>)[k] ?? null;
      if (JSON.stringify(before) !== JSON.stringify(v ?? null)) changes[k] = [before, v ?? null];
    }
    if (!Object.keys(changes).length) return s;
    const [updated] = await db().update(exportShipments).set({ ...patch, version: s.version + 1, updatedAt: new Date() }).where(eq(exportShipments.id, s.id)).returning();
    if (s.status !== 'draft') {
      const a = await activeAssignment(s.id);
      const [inv] = a ? await db().select().from(brokerInvitations).where(and(eq(brokerInvitations.assignmentId, a.id), sql`${brokerInvitations.acceptedAt} is not null`)).limit(1) : [];
      const brokerWorking = !!inv;
      await db().insert(exportShipmentRevisions).values({
        id: newId('xrev'), shipmentId: s.id, version: s.version + 1, changes, actorName: p.type === 'exporter' ? p.name : '', actorUserId: p.type === 'exporter' ? p.userId : null, brokerReviewNeeded: brokerWorking,
      });
      const [sb] = await db().select().from(customsMilestones).where(and(eq(customsMilestones.shipmentId, s.id), eq(customsMilestones.type, 'sb_filing')));
      const filed = sb?.status === 'filed';
      await recordEvent(p, {
        shipmentId: s.id,
        eventType: 'shipment.updated',
        summary: `Exporter changed ${Object.keys(changes).map((k) => CR_FIELD_LABELS[k] ?? k).join(', ')}`,
        source: 'exporter_entered',
        prevValue: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v[0]])),
        newValue: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v[1]])),
        remarks: filed
          ? 'A Shipping Bill is already recorded as filed. Changing this record does not amend the filed Shipping Bill – any amendment must be made by the broker through the authorised customs process.'
          : null,
        brokerActionRequired: brokerWorking,
      });
    }
    return updated!;
  });
}

export async function activateShipment(p: Principal, shipmentId: string) {
  return tx(async () => {
    const s = await exporterShipment(p, shipmentId, { lock: true });
    if (s.status !== 'draft') throw conflict('This shipment has already been created');
    const missing = crMissing(s as unknown as Record<string, unknown>).requiredToCreate;
    if (missing.length) throw badRequest(`Fill in ${missing.map((k) => CR_FIELD_LABELS[k]).join(', ')} to create the shipment`, { fields: Object.fromEntries(missing.map((k) => [k, 'Required to create the shipment'])) });
    const [u] = await db().update(exportShipments).set({ status: 'active', activatedAt: new Date(), version: s.version + 1, updatedAt: new Date() }).where(eq(exportShipments.id, s.id)).returning();
    for (const m of CUSTOMS_MILESTONES) await db().insert(customsMilestones).values({ id: newId('cms'), shipmentId: s.id, type: m.id, status: m.initial }).onConflictDoNothing();
    await recordEvent(p, { shipmentId: s.id, eventType: 'shipment.created', summary: `Shipment ${s.ref} created by exporter`, source: 'exporter_entered' });
    return u!;
  });
}

export async function discardDraft(p: Principal, shipmentId: string) {
  return tx(async () => {
    const s = await exporterShipment(p, shipmentId, { lock: true });
    if (s.status !== 'draft') throw conflict('Only drafts can be discarded');
    await db().update(exportShipments).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(exportShipments.id, s.id));
    return { ok: true };
  });
}

/**
 * The exporter closes a shipment once their part is done. Completion is the exporter's own statement;
 * it is refused while anything still needs a decision (open broker requests, disputed handovers, open
 * transport issues, partners still working) so a closed shipment never hides unfinished work.
 */
export async function completeShipment(p: Principal, shipmentId: string, note: string | null) {
  return tx(async () => {
    const s = await exporterShipment(p, shipmentId, { lock: true });
    if (s.status === 'completed') return s;
    if (s.status !== 'active') throw conflict('Only an active shipment can be marked completed');
    const blockers: string[] = [];
    const [r] = await db().execute(sql`
      select
        (select count(*) from customs_requests where shipment_id = ${s.id} and status <> 'resolved')::int as requests,
        (select count(*) from custody_handovers where shipment_id = ${s.id} and state = 'pending')::int as t_handovers,
        (select count(*) from custody_handovers where shipment_id = ${s.id} and discrepancy_status = 'open')::int as w_handovers,
        (select count(*) from transport_issues where shipment_id = ${s.id} and status not in ('resolved','closed'))::int as issues,
        (select count(*) from transport_assignments where shipment_id = ${s.id} and status in ('invited','awaiting_response','accepted'))::int as t_active,
        (select count(*) from warehouse_assignments where shipment_id = ${s.id} and status in ('invited','awaiting_response','accepted'))::int as w_active,
        (select count(*) from forwarder_assignments where shipment_id = ${s.id} and status in ('invited','awaiting_response','accepted'))::int as f_active
    `).then((x) => ((x as unknown as { rows: Record<string, number>[] }).rows ?? (x as unknown as Record<string, number>[])));
    if (r!.requests) blockers.push(`${r!.requests} broker request(s) not resolved`);
    if (r!.t_handovers) blockers.push(`${r!.t_handovers} handover(s) awaiting the receiver's acknowledgement`);
    if (r!.w_handovers) blockers.push(`${r!.w_handovers} handover discrepancy(ies) not resolved`);
    if (r!.issues) blockers.push(`${r!.issues} transport issue(s) still open`);
    if (r!.t_active + r!.w_active + r!.f_active) blockers.push('a logistics partner assignment is still in progress');
    if (blockers.length) throw conflict(`This shipment cannot be marked completed yet: ${blockers.join('; ')}.`);
    const [u] = await db().update(exportShipments).set({ status: 'completed', version: s.version + 1, updatedAt: new Date() }).where(eq(exportShipments.id, s.id)).returning();
    await recordEvent(p, { shipmentId: s.id, eventType: 'shipment.completed', summary: `Exporter marked shipment ${s.ref} completed`, source: 'exporter_entered', remarks: note });
    return u!;
  });
}

// ═════════════════════════════ documents ═════════════════════════════

export interface UploadMeta {
  docType: string;
  title?: string | null;
  sharedWithBroker: boolean;
  replacesDocumentId?: string | null;
}

export async function uploadDocument(p: Principal, shipmentId: string, file: { buffer: Buffer; originalname: string; size: number }, meta: UploadMeta) {
  if (!file.size) throw badRequest('The file is empty');
  if (file.size > config.maxUploadBytes) throw new AppError(413, 'too_large', `File is larger than ${config.maxUploadBytes / 1048576} MB`);
  const filename = safeFilename(file.originalname);
  const mime = await verifyFileType(file.buffer, filename);
  const scan = await scanBuffer(file.buffer);
  if (scan === 'infected') throw badRequest('This file was flagged by the malware scanner and was not stored');
  if ((TRANSPORT_DOC_TYPE_IDS as readonly string[]).includes(meta.docType)) throw badRequest('Transport documents are uploaded by the transporter in their workspace');
  return tx(async () => {
    const s = await shipmentFor(p, shipmentId, { lock: true });
    if (s.status === 'cancelled') throw conflict('This draft was discarded');
    if (p.type === 'broker' && s.status === 'draft') throw notFound('Shipment');
    let groupId = newId('dgrp');
    let version = 1;
    let shared = p.type === 'broker' ? true : meta.sharedWithBroker;
    let replaced: typeof crDocuments.$inferSelect | undefined;
    if (meta.replacesDocumentId) {
      [replaced] = await db().select().from(crDocuments).where(and(eq(crDocuments.id, meta.replacesDocumentId), eq(crDocuments.shipmentId, s.id))).for('update');
      if (!replaced) throw notFound('Document');
      if (replaced.status === 'superseded') throw conflict('That version has already been replaced – upload against the current version');
      if (replaced.uploaderType !== p.type) throw forbidden('You can only upload a new version of a document you uploaded');
      groupId = replaced.groupId;
      version = replaced.version + 1;
      if (p.type === 'exporter') shared = replaced.sharedWithBroker || meta.sharedWithBroker;
    }
    const id = newId('doc');
    const key = `cr/${s.id}/${id}`;
    await storage().put(key, file.buffer, mime);
    const [doc] = await db()
      .insert(crDocuments)
      .values({
        id, shipmentId: s.id, groupId, version, docType: meta.docType, title: meta.title || crDocLabel(meta.docType), filename, mime, sizeBytes: file.size, sha256: sha256(file.buffer), storageKey: key,
        uploaderType: p.type, uploaderId: p.type === 'exporter' ? p.userId : p.assignmentId, uploaderName: p.type === 'exporter' ? p.name : `${p.name}, ${p.businessName}`,
        sharedWithBroker: shared, status: p.type === 'exporter' && shared ? 'awaiting_review' : 'uploaded', scanStatus: scan,
      })
      .returning();
    if (replaced) await db().update(crDocuments).set({ status: 'superseded', supersededById: id, statusAt: new Date() }).where(eq(crDocuments.id, replaced.id));
    if (s.status !== 'draft') {
      const label = doc!.title;
      await recordEvent(p, {
        shipmentId: s.id,
        eventType: replaced ? 'document.new_version' : 'document.uploaded',
        summary: p.type === 'broker' ? `Broker uploaded: ${label}${version > 1 ? ` (version ${version})` : ''}` : `Exporter uploaded ${label}${version > 1 ? ` – version ${version} replaces version ${version - 1}` : ''}${shared ? '' : ' (not shared with broker)'}`,
        source: p.type === 'broker' ? 'broker_document' : 'exporter_entered',
        documentId: id,
        brokerActionRequired: p.type === 'exporter' && shared,
      });
    }
    return doc!;
  });
}

export async function setDocumentSharing(p: Principal, documentId: string, shared: boolean) {
  return tx(async () => {
    const d = await docForPrincipal(p, documentId);
    if (d.uploaderType === 'broker') throw conflict('Documents uploaded by the broker are always visible to both sides');
    if (d.sharedWithBroker === shared) return d;
    const [u] = await db().update(crDocuments).set({ sharedWithBroker: shared, status: shared && d.status === 'uploaded' && d.uploaderType === 'exporter' ? 'awaiting_review' : d.status }).where(eq(crDocuments.id, d.id)).returning();
    const [s] = await db().select().from(exportShipments).where(eq(exportShipments.id, d.shipmentId));
    if (s!.status !== 'draft')
      await recordEvent(p, { shipmentId: d.shipmentId, eventType: shared ? 'document.shared' : 'document.unshared', summary: `${d.title} ${shared ? 'shared with' : 'no longer shared with'} the Customs Broker`, source: 'exporter_entered', documentId: d.id, brokerActionRequired: shared && d.uploaderType === 'exporter' });
    return u!;
  });
}

/** Loads a document only if the principal may see it: exporter → own company; broker → shared docs of the assigned shipment. */
export async function docForPrincipal(p: Principal, documentId: string) {
  const [d] = await db().select().from(crDocuments).where(eq(crDocuments.id, documentId));
  if (!d) throw notFound('Document');
  if (p.type === 'exporter') {
    await exporterShipment(p, d.shipmentId);
    return d;
  }
  if (d.shipmentId !== p.shipmentId || !d.sharedWithBroker) throw notFound('Document');
  await brokerShipment(p);
  return d;
}

export async function reviewDocument(p: Principal, documentId: string, status: 'awaiting_review' | 'reviewed' | 'correction_requested' | 'accepted', note: string | null) {
  if (p.type !== 'broker') throw forbidden('Only the Customs Broker reviews documents here');
  return tx(async () => {
    const d = await docForPrincipal(p, documentId);
    if (d.uploaderType !== 'exporter') throw conflict('This is your own upload');
    if (d.status === 'superseded') throw conflict('This version has been replaced by a newer one');
    if (status === 'correction_requested' && !note) throw badRequest('Explain what needs to be corrected');
    const [u] = await db().update(crDocuments).set({ status, statusNote: note, statusBy: `${p.name}, ${p.businessName}`, statusAt: new Date() }).where(eq(crDocuments.id, d.id)).returning();
    const words = { awaiting_review: 'marked for review', reviewed: 'reviewed', correction_requested: 'requested a correction to', accepted: 'accepted for broker processing' }[status];
    await recordEvent(p, {
      shipmentId: d.shipmentId,
      eventType: `document.${status}`,
      summary: `Broker ${status === 'correction_requested' ? words : words} ${d.title}${d.version > 1 ? ` (v${d.version})` : ''}`,
      source: 'broker_reported',
      documentId: d.id,
      remarks: note,
      prevValue: { status: d.status },
      newValue: { status },
      exporterActionRequired: status === 'correction_requested',
    });
    return u!;
  });
}

// ═════════════════════════════ broker assignment & invitation ═════════════════════════════

export async function assignBroker(p: Principal, shipmentId: string, input: { businessName: string; licenceNo: string; contactName: string; email: string; mobile?: string | null; station?: string | null; acknowledgeRegistryResult?: boolean }) {
  const lookup = await lookupLicence(input.licenceNo);
  if (lookup.outcome !== 'matched' && !input.acknowledgeRegistryResult)
    throw new AppError(409, 'registry_acknowledgement_needed', 'Please read the registry result and confirm before continuing', { lookup });
  return tx(async () => {
    const s = await exporterShipment(p, shipmentId, { lock: true });
    if (s.status !== 'active') throw conflict(s.status === 'draft' ? 'Create the shipment before assigning a Customs Broker' : `This shipment is ${s.status}`);
    if (await activeAssignment(s.id)) throw conflict('A Customs Broker is already assigned. Revoke their access first to assign someone else.');
    const [a] = await db()
      .insert(brokerAssignments)
      .values({
        id: newId('bas'), shipmentId: s.id, businessName: input.businessName, licenceRaw: input.licenceNo, licenceNorm: normaliseLicence(input.licenceNo), contactName: input.contactName,
        email: input.email, mobile: input.mobile ?? null, station: input.station ?? null, registryOutcome: lookup.stale && lookup.outcome === 'matched' ? 'stale' : lookup.outcome,
        registryBrokerId: 'brokers' in lookup ? lookup.brokers?.[0]?.id ?? null : null,
        registrySnapshot: { checkedAt: new Date().toISOString(), outcome: lookup.outcome, stale: lookup.stale, message: lookup.message, events: 'events' in lookup ? lookup.events : [], nameMatchedEvents: 'nameMatchedEvents' in lookup ? lookup.nameMatchedEvents : [] },
        createdBy: (p as Extract<Principal, { type: 'exporter' }>).userId,
      })
      .returning();
    const outcomeText = { matched: 'registry record matched', adverse: 'adverse registry record found – exporter acknowledged', no_match: 'no registry match – exporter acknowledged', not_populated: 'registry not populated – exporter acknowledged' }[lookup.outcome];
    await recordEvent(p, {
      shipmentId: s.id,
      eventType: 'broker.assigned',
      summary: `Customs Broker assigned: ${input.businessName} (licence ${input.licenceNo}) – ${outcomeText}${lookup.stale && lookup.status.populated ? '; registry snapshot may be outdated' : ''}`,
      source: 'exporter_entered',
      newValue: { businessName: input.businessName, licence: input.licenceNo, contact: input.contactName, registryOutcome: lookup.outcome },
    });
    return a!;
  });
}

export function inviteDeliveryAvailable() {
  const mode = channelModes().email;
  if (outboundSuppressed()) return true; // demo seed: links are recorded as shared manually, nothing is sent
  return mode === 'smtp' || (mode === 'dev_outbox' && config.allowDevOutboxInvites);
}

export async function issueInvitation(p: Principal, assignmentId: string) {
  if (p.type !== 'exporter') throw forbidden();
  if (!inviteDeliveryAvailable())
    throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so the broker could not receive their one-time access code. Configure SMTP before inviting brokers.');
  const token = randomToken(32);
  const result = await tx(async () => {
    const [a] = await db().select().from(brokerAssignments).where(eq(brokerAssignments.id, assignmentId)).for('update');
    if (!a) throw notFound('Broker assignment');
    const s = await exporterShipment(p, a.shipmentId);
    if (a.status !== 'active') throw conflict('This broker’s access was revoked. Assign the broker again to invite them.');
    const previous = await db().update(brokerInvitations).set({ revokedAt: new Date() }).where(and(eq(brokerInvitations.assignmentId, a.id), isNull(brokerInvitations.revokedAt))).returning({ id: brokerInvitations.id });
    const expiresAt = new Date(Date.now() + config.brokerInviteDays * 86400_000);
    const [inv] = await db()
      .insert(brokerInvitations)
      .values({ id: newId('binv'), assignmentId: a.id, shipmentId: s.id, tokenHash: sha256(token), email: a.email, permissions: [...BROKER_PERMISSIONS], expiresAt, delivery: 'pending', createdBy: p.userId })
      .returning();
    await recordEvent(p, {
      shipmentId: s.id,
      eventType: previous.length ? 'invitation.reissued' : 'invitation.sent',
      summary: `${previous.length ? 'New invitation issued' : 'Invitation created'} for ${a.contactName} (${a.businessName}); valid until ${expiresAt.toISOString().slice(0, 10)}${previous.length ? '. Earlier links no longer work.' : ''}`,
      source: 'exporter_entered',
    });
    return { a, s, inv: inv!, expiresAt };
  });
  // The token travels in the URL fragment (#…), which browsers never send to servers or proxies.
  const link = `${config.publicUrl}/invite#${token}`;
  let delivery: 'email_sent' | 'dev_outbox' | 'email_failed' = 'email_sent';
  try {
    await send('email', {
      to: result.a.email,
      subject: `${p.orgName} invited you to shipment ${result.s.ref}`,
      body: `Hello ${result.a.contactName},\n\n${p.name} of ${p.orgName} has invited ${result.a.businessName} to the customs workspace for export shipment ${result.s.ref}.\n\nOpen the workspace (valid until ${result.expiresAt.toISOString().slice(0, 10)}):\n${link}\n\nYou will be asked for a one-time code sent to this email address. This invitation gives access to this one shipment only.\n\nNote: this invitation does not replace any client authorisation that the Customs Brokers Licensing Regulations require you to obtain from your client.`,
    });
    delivery = channelModes().email === 'smtp' ? 'email_sent' : 'dev_outbox';
  } catch {
    delivery = 'email_failed';
  }
  await db().update(brokerInvitations).set({ delivery }).where(eq(brokerInvitations.id, result.inv.id));
  return { link, expiresAt: result.expiresAt, delivery, sentTo: maskEmail(result.a.email) };
}

export async function revokeBroker(p: Principal, assignmentId: string, reason: string) {
  return tx(async () => {
    const [a] = await db().select().from(brokerAssignments).where(eq(brokerAssignments.id, assignmentId)).for('update');
    if (!a) throw notFound('Broker assignment');
    await exporterShipment(p, a.shipmentId);
    if (a.status !== 'active') return { ok: true };
    const now = new Date();
    await db().update(brokerAssignments).set({ status: 'revoked', revokedAt: now, revokedBy: (p as Extract<Principal, { type: 'exporter' }>).userId, revokeReason: reason }).where(eq(brokerAssignments.id, a.id));
    await db().update(brokerInvitations).set({ revokedAt: now }).where(and(eq(brokerInvitations.assignmentId, a.id), isNull(brokerInvitations.revokedAt)));
    await db().update(brokerSessions).set({ revokedAt: now }).where(and(eq(brokerSessions.assignmentId, a.id), isNull(brokerSessions.revokedAt)));
    await recordEvent(p, { shipmentId: a.shipmentId, eventType: 'broker.revoked', summary: `Exporter revoked access for ${a.contactName} (${a.businessName})`, source: 'exporter_entered', remarks: reason });
    return { ok: true };
  });
}

// ═════════════════════════════ customs milestones (broker-reported) ═════════════════════════════

export async function updateMilestone(
  p: Principal,
  type: string,
  input: { status: string; reference: string | null; eventDate?: string | null; remarks: string | null; evidenceDocId: string | null; evidenceException: string | null; version?: number },
) {
  if (p.type !== 'broker') throw forbidden('Customs progress is reported by the Customs Broker');
  const def = milestoneDef(type);
  if (!def) throw notFound('Milestone');
  if (!(input.status in def.states)) throw badRequest(`"${input.status}" is not a valid status for ${def.label}`);
  return tx(async () => {
    const s = await brokerShipment(p, { lock: true });
    const all = await db().select().from(customsMilestones).where(eq(customsMilestones.shipmentId, s.id));
    const m = all.find((x) => x.type === type);
    if (!m) throw notFound('Milestone');
    if (input.version && input.version !== m.version) throw staleVersion('milestone');
    const get = (t: string) => all.find((x) => x.type === t)?.status;
    // Dates are calendar dates entered in India (IST, UTC+5:30); compare against the IST date.
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    if (input.eventDate && input.eventDate > today) throw badRequest('The date cannot be in the future');
    let evidence: typeof crDocuments.$inferSelect | undefined;
    if (input.evidenceDocId) {
      evidence = await docForPrincipal(p, input.evidenceDocId);
      if (evidence.status === 'superseded') throw badRequest('Attach the current version of the document');
    }
    if (type === 'sb_filing') {
      if (input.status === 'filed') {
        if (!input.reference || !/^[A-Za-z0-9/-]{3,20}$/.test(input.reference)) throw badRequest('Enter the Shipping Bill number exactly as issued');
        if (!input.eventDate) throw badRequest('Enter the filing date');
      }
      if (m.status === 'filed' && input.status !== 'filed' && get('leo') === 'issued') throw conflict('LEO is recorded as issued. Change the LEO status first if this was recorded in error.');
    }
    if (type === 'leo' && input.status === 'issued') {
      if (get('sb_filing') !== 'filed') throw conflict('Record the Shipping Bill as filed before recording LEO');
      if (['required', 'scheduled'].includes(get('examination') ?? '')) throw conflict('Examination is recorded as required / pending. Update the examination status first.');
      if (!input.eventDate) throw badRequest('Enter the date the LEO was issued');
      if (!evidence && !(input.evidenceException && input.evidenceException.length >= 10))
        throw badRequest('Attach the LEO document, or record why it cannot be attached (evidence exception)');
    }
    const keepRef = type === 'sb_filing' || type === 'leo';
    const [u] = await db()
      .update(customsMilestones)
      .set({
        status: input.status,
        reference: keepRef ? input.reference ?? (input.status === m.status ? m.reference : null) : null,
        eventDate: input.eventDate ?? null,
        remarks: input.remarks,
        evidenceDocId: evidence?.id ?? null,
        evidenceException: evidence ? null : input.evidenceException,
        source: evidence ? 'broker_document' : 'broker_reported',
        updatedByName: `${p.name}, ${p.businessName}`,
        updatedAt: new Date(),
        version: m.version + 1,
      })
      .where(eq(customsMilestones.id, m.id))
      .returning();
    const label = milestoneStateLabel(type, input.status);
    const detail = [
      input.reference ? `${type === 'sb_filing' ? 'No.' : 'Ref.'} ${input.reference}` : null,
      input.eventDate ? `dated ${input.eventDate}` : null,
      evidence ? `evidence: ${evidence.title}` : input.evidenceException ? 'no document attached – evidence exception recorded' : null,
    ].filter(Boolean).join(', ');
    await recordEvent(p, {
      shipmentId: s.id,
      eventType: `customs.${type}`,
      summary: `Broker reported: ${def.label} – ${label}${detail ? ` (${detail})` : ''}`,
      source: evidence ? 'broker_document' : 'broker_reported',
      prevValue: { status: m.status, reference: m.reference, eventDate: m.eventDate },
      newValue: { status: input.status, reference: u!.reference, eventDate: input.eventDate ?? null },
      documentId: evidence?.id ?? null,
      remarks: [input.remarks, input.evidenceException ? `Evidence exception: ${input.evidenceException}` : null].filter(Boolean).join('\n') || null,
      exporterActionRequired: ['correction_required', 'query_raised', 'follow_up_required'].includes(input.status),
    });
    return u!;
  });
}

// ═════════════════════════════ information requests & customs queries ═════════════════════════════

export async function createRequest(
  p: Principal,
  input: { kind: 'info_request' | 'customs_query'; category: string; title: string; details: string; requiredAction: string | null; dateReceived?: string | null; responseDeadline?: string | null; attachmentDocId: string | null },
) {
  if (p.type !== 'broker') throw forbidden('Requests are raised by the Customs Broker');
  return tx(async () => {
    const s = await brokerShipment(p);
    if (input.attachmentDocId) await docForPrincipal(p, input.attachmentDocId);
    const category = input.kind === 'customs_query' ? 'customs_query' : input.category;
    const [r] = await db()
      .insert(customsRequests)
      .values({ id: newId('creq'), shipmentId: s.id, assignmentId: p.assignmentId, ...input, dateReceived: input.dateReceived ?? null, responseDeadline: input.responseDeadline ?? null, category, createdByName: `${p.name}, ${p.businessName}` })
      .returning();
    const cat = CR_REQUEST_CATEGORIES.find((c) => c.id === category)?.label;
    await recordEvent(p, {
      shipmentId: s.id,
      eventType: input.kind === 'customs_query' ? 'request.customs_query' : 'request.created',
      summary: input.kind === 'customs_query' ? `Broker reported: Customs query received – ${input.title}` : `Broker requested information: ${input.title}${cat ? ` (${cat})` : ''}`,
      source: input.attachmentDocId ? 'broker_document' : 'broker_reported',
      documentId: input.attachmentDocId,
      remarks: input.details,
      exporterActionRequired: true,
    });
    await publishConversationChange(s.id);
    return r!;
  });
}

async function requestFor(p: Principal, requestId: string) {
  const [r] = await db().select().from(customsRequests).where(eq(customsRequests.id, requestId)).for('update');
  if (!r) throw notFound('Request');
  await shipmentFor(p, r.shipmentId);
  if (p.type === 'broker' && r.shipmentId !== p.shipmentId) throw notFound('Request');
  return r;
}

export async function replyToRequest(p: Principal, requestId: string, body: string, documentId: string | null) {
  return tx(async () => {
    const r = await requestFor(p, requestId);
    if (r.status === 'resolved') throw conflict('This request is resolved. Ask the broker to re-open it if more is needed.');
    let doc: typeof crDocuments.$inferSelect | undefined;
    if (documentId) {
      doc = await docForPrincipal(p, documentId);
      if (p.type === 'exporter' && !doc.sharedWithBroker) throw badRequest('Share the document with the broker to attach it to a response');
    }
    await db().insert(customsRequestMessages).values({ id: newId('crm'), requestId: r.id, authorType: p.type, authorName: p.type === 'exporter' ? p.name : `${p.name}, ${p.businessName}`, body, documentId: doc?.id ?? null });
    const nextStatus = p.type === 'exporter' ? 'responded' : r.status;
    await db().update(customsRequests).set({ status: nextStatus, updatedAt: new Date() }).where(eq(customsRequests.id, r.id));
    await recordEvent(p, {
      shipmentId: r.shipmentId,
      eventType: 'request.reply',
      summary: p.type === 'exporter' ? `Exporter responded to "${r.title}"${doc ? ` and attached ${doc.title}` : ''}` : `Broker replied on "${r.title}"`,
      source: p.type === 'exporter' ? 'exporter_entered' : doc ? 'broker_document' : 'broker_reported',
      documentId: doc?.id ?? null,
      remarks: body,
      brokerActionRequired: p.type === 'exporter',
      exporterActionRequired: false,
    });
    await publishConversationChange(r.shipmentId);
    return { ok: true, status: nextStatus };
  });
}

export async function setRequestStatus(p: Principal, requestId: string, status: 'open' | 'broker_reviewing' | 'resolved', note: string | null) {
  if (p.type !== 'broker') throw forbidden('Only the Customs Broker can change the status of a request');
  return tx(async () => {
    const r = await requestFor(p, requestId);
    if (r.status === status) return r;
    if (status === 'open' && !note) throw badRequest('Say what is still needed when re-opening a request');
    const [u] = await db()
      .update(customsRequests)
      .set({ status, updatedAt: new Date(), resolvedAt: status === 'resolved' ? new Date() : null, resolution: status === 'resolved' ? note : r.resolution })
      .where(eq(customsRequests.id, r.id))
      .returning();
    const what = { open: 're-opened', broker_reviewing: 'is reviewing the response to', resolved: 'marked resolved' }[status];
    await recordEvent(p, {
      shipmentId: r.shipmentId,
      eventType: `request.${status}`,
      summary: `Broker ${what} "${r.title}"`,
      source: 'broker_reported',
      remarks: note,
      prevValue: { status: r.status },
      newValue: { status },
      exporterActionRequired: status === 'open',
    });
    await publishConversationChange(r.shipmentId);
    return u!;
  });
}

export async function acknowledgeRevision(p: Principal, revisionId: string) {
  if (p.type !== 'broker') throw forbidden();
  return tx(async () => {
    const [r] = await db().select().from(exportShipmentRevisions).where(eq(exportShipmentRevisions.id, revisionId)).for('update');
    if (!r || r.shipmentId !== p.shipmentId) throw notFound('Change');
    if (r.brokerAcknowledgedAt) return r;
    const [u] = await db().update(exportShipmentRevisions).set({ brokerAcknowledgedAt: new Date(), brokerAcknowledgedBy: `${p.name}, ${p.businessName}` }).where(eq(exportShipmentRevisions.id, r.id)).returning();
    await recordEvent(p, { shipmentId: r.shipmentId, eventType: 'shipment.change_acknowledged', summary: `Broker reviewed the change to ${Object.keys(r.changes).map((k) => CR_FIELD_LABELS[k] ?? k).join(', ')}`, source: 'broker_reported' });
    return u!;
  });
}

// ═════════════════════════════ read models ═════════════════════════════

const docView = (d: typeof crDocuments.$inferSelect) => ({
  id: d.id, groupId: d.groupId, version: d.version, docType: d.docType, typeLabel: d.uploaderType === 'forwarder' ? forwarderDocLabel(d.docType) : crDocLabel(d.docType), title: d.title, filename: d.filename, mime: d.mime, sizeBytes: d.sizeBytes,
  sha256: d.sha256, uploaderType: d.uploaderType, uploaderName: d.uploaderName, sharedWithBroker: d.sharedWithBroker, sharedWithTransporter: d.sharedWithTransporter, sharedWithWarehouse: d.sharedWithWarehouse, sharedWithForwarder: d.sharedWithForwarder, status: d.status, statusNote: d.statusNote, statusBy: d.statusBy,
  statusAt: d.statusAt, supersededById: d.supersededById, scanStatus: d.scanStatus, createdAt: d.createdAt,
});

async function invitationState(a: typeof brokerAssignments.$inferSelect | null) {
  if (!a) return null;
  const invs = await db().select().from(brokerInvitations).where(eq(brokerInvitations.assignmentId, a.id)).orderBy(desc(brokerInvitations.createdAt));
  const latest = invs[0];
  const accepted = invs.find((i) => i.acceptedAt);
  const state = !latest ? 'not_sent' : latest.revokedAt ? 'revoked' : latest.expiresAt < new Date() ? 'expired' : latest.acceptedAt ? 'accepted' : 'sent';
  return {
    state,
    delivery: latest?.delivery ?? null,
    sentAt: latest?.createdAt ?? null,
    expiresAt: latest?.expiresAt ?? null,
    firstAcceptedAt: accepted?.acceptedAt ?? null,
    lastOpenedAt: latest?.firstOpenedAt ?? null,
  };
}

export async function shipmentDetail(p: Principal, shipmentId: string) {
  const s = await shipmentFor(p, shipmentId);
  const forBroker = p.type === 'broker';
  const [docs, milestones, requests, events, revisions, assignment, history] = await Promise.all([
    db().select().from(crDocuments).where(eq(crDocuments.shipmentId, s.id)).orderBy(desc(crDocuments.createdAt)),
    db().select().from(customsMilestones).where(eq(customsMilestones.shipmentId, s.id)),
    db().select().from(customsRequests).where(eq(customsRequests.shipmentId, s.id)).orderBy(desc(customsRequests.createdAt)),
    db().select().from(shipmentEvents).where(eq(shipmentEvents.shipmentId, s.id)).orderBy(desc(shipmentEvents.at)).limit(300),
    db().select().from(exportShipmentRevisions).where(eq(exportShipmentRevisions.shipmentId, s.id)).orderBy(desc(exportShipmentRevisions.createdAt)),
    activeAssignment(s.id),
    forBroker ? Promise.resolve([]) : db().select().from(brokerAssignments).where(and(eq(brokerAssignments.shipmentId, s.id), ne(brokerAssignments.status, 'active'))).orderBy(desc(brokerAssignments.createdAt)),
  ]);
  const visibleDocs = forBroker ? docs.filter((d) => d.sharedWithBroker) : docs;
  const visibleDocIds = new Set(visibleDocs.map((d) => d.id));
  const msgs = requests.length ? await db().select().from(customsRequestMessages).where(inArray(customsRequestMessages.requestId, requests.map((r) => r.id))).orderBy(customsRequestMessages.createdAt) : [];
  const [org] = await db().select({ name: organizations.name }).from(organizations).where(eq(organizations.id, s.orgId));
  const hiddenForBroker = new Set(['broker.assigned', 'broker.revoked', 'invitation.sent', 'invitation.reissued', 'document.unshared', 'document.transporter_sharing']);
  // Transport progress reaches the broker only when the exporter has shared it, and never vehicle/driver or scheduling details.
  const transport = forBroker ? await transportForBroker(s.id) : undefined;
  const brokerTransportEvents = new Set(['transport.picked_up', 'transport.in_transit', 'transport.arrived_destination', 'transport.presented_for_handover', 'transport.handover_recorded', 'transport.handover_acknowledged', 'transport.handover_disputed', 'transport.handover_resolved', 'transport.completed', 'transport.document', 'transport.document_version']);
  const evs = forBroker
    ? events.filter((e) => !hiddenForBroker.has(e.eventType) && !/^(tracking\.|integration\.|forwarder\.(message|invit|withdrawn|document_(un)?shared))/.test(e.eventType) && (!e.documentId || visibleDocIds.has(e.documentId)) && (!e.eventType.startsWith('transport.') || (transport && brokerTransportEvents.has(e.eventType) && (!e.eventType.startsWith('transport.document') || (e.documentId && visibleDocIds.has(e.documentId))))))
    : events;
  const currentDocs = visibleDocs.filter((d) => d.status !== 'superseded');
  const ms = CUSTOMS_MILESTONES.map((def) => {
    const m = milestones.find((x) => x.type === def.id);
    return {
      type: def.id, label: def.label, help: def.help, states: def.states, status: m?.status ?? def.initial, statusLabel: milestoneStateLabel(def.id, m?.status ?? def.initial),
      reference: m?.reference ?? null, eventDate: m?.eventDate ?? null, remarks: m?.remarks ?? null, evidenceDocId: m?.evidenceDocId ?? null, evidenceException: m?.evidenceException ?? null,
      source: m?.source ?? null, updatedByName: m?.updatedByName ?? null, updatedAt: m?.updatedAt ?? null, version: m?.version ?? 1,
    };
  });
  const openRequests = requests.filter((r) => r.status === 'open');
  return {
    shipment: s,
    exporterName: org?.name ?? '',
    transport,
    missing: crMissing(s as unknown as Record<string, unknown>),
    documents: visibleDocs.map(docView),
    milestones: ms,
    requests: requests.map((r) => ({ ...r, messages: msgs.filter((m) => m.requestId === r.id) })),
    events: evs.map((e) => ({ ...e, documentTitle: e.documentId ? visibleDocs.find((d) => d.id === e.documentId)?.title ?? null : null })),
    pendingChanges: revisions.filter((r) => r.brokerReviewNeeded && !r.brokerAcknowledgedAt).map((r) => ({ id: r.id, changes: r.changes, createdAt: r.createdAt, actorName: r.actorName })),
    broker: assignment
      ? {
          id: assignment.id, businessName: assignment.businessName, licence: assignment.licenceRaw, contactName: assignment.contactName,
          email: forBroker ? assignment.email : assignment.email, mobile: forBroker ? null : assignment.mobile, station: assignment.station,
          registryOutcome: forBroker ? undefined : assignment.registryOutcome, registrySnapshot: forBroker ? undefined : assignment.registrySnapshot, assignedAt: assignment.createdAt,
          invitation: forBroker ? undefined : await invitationState(assignment),
        }
      : null,
    previousBrokers: history.map((h) => ({ businessName: h.businessName, contactName: h.contactName, licence: h.licenceRaw, revokedAt: h.revokedAt, reason: h.revokeReason })),
    actions: {
      exporter: [
        ...openRequests.map((r) => ({ kind: 'request', id: r.id, text: r.kind === 'customs_query' ? `Respond to customs query: ${r.title}` : `Respond to broker request: ${r.title}` })),
        ...currentDocs.filter((d) => d.status === 'correction_requested').map((d) => ({ kind: 'document', id: d.id, text: `Upload a corrected version of ${d.title}` })),
      ],
      broker: [
        ...currentDocs.filter((d) => d.uploaderType === 'exporter' && d.status === 'awaiting_review').map((d) => ({ kind: 'document', id: d.id, text: `Review ${d.title}${d.version > 1 ? ` (v${d.version})` : ''}` })),
        ...requests.filter((r) => r.status === 'responded').map((r) => ({ kind: 'request', id: r.id, text: `Exporter responded: ${r.title}` })),
        ...revisions.filter((r) => r.brokerReviewNeeded && !r.brokerAcknowledgedAt).map((r) => ({ kind: 'change', id: r.id, text: `Exporter changed ${Object.keys(r.changes).map((k) => CR_FIELD_LABELS[k] ?? k).join(', ')}` })),
      ],
    },
  };
}

export async function listShipments(p: Principal) {
  if (p.type !== 'exporter') throw forbidden();
  const rows = await db().select().from(exportShipments).where(and(eq(exportShipments.orgId, p.orgId), ne(exportShipments.status, 'cancelled'))).orderBy(desc(exportShipments.updatedAt));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [reqs, docs, assigns, ms, lastEv] = await Promise.all([
    db().select({ shipmentId: customsRequests.shipmentId, status: customsRequests.status }).from(customsRequests).where(inArray(customsRequests.shipmentId, ids)),
    db().select({ shipmentId: crDocuments.shipmentId, status: crDocuments.status }).from(crDocuments).where(inArray(crDocuments.shipmentId, ids)),
    db().select().from(brokerAssignments).where(and(inArray(brokerAssignments.shipmentId, ids), eq(brokerAssignments.status, 'active'))),
    db().select().from(customsMilestones).where(inArray(customsMilestones.shipmentId, ids)),
    db().execute(sql`select distinct on (shipment_id) shipment_id, summary, created_at as at, actor_role from shipment_events where shipment_id in ${ids} order by shipment_id, created_at desc`),
  ]);
  const last = ((lastEv as unknown as { rows: { shipment_id: string; summary: string; at: string; actor_role: string }[] }).rows ?? []);
  return rows.map((s) => ({
    ...s,
    openRequests: reqs.filter((r) => r.shipmentId === s.id && r.status === 'open').length,
    correctionsRequested: docs.filter((d) => d.shipmentId === s.id && d.status === 'correction_requested').length,
    documents: docs.filter((d) => d.shipmentId === s.id && d.status !== 'superseded').length,
    broker: assigns.find((a) => a.shipmentId === s.id)?.businessName ?? null,
    customs: ms.filter((m) => m.shipmentId === s.id).map((m) => ({ type: m.type, status: m.status, label: milestoneStateLabel(m.type, m.status) })),
    lastEvent: last.find((e) => e.shipment_id === s.id) ?? null,
  }));
}

export async function overview(p: Principal) {
  if (p.type !== 'exporter') throw forbidden();
  const list = await listShipments(p);
  const ids = list.map((s) => s.id);
  const events = ids.length ? await db().select().from(shipmentEvents).where(inArray(shipmentEvents.shipmentId, ids)).orderBy(desc(shipmentEvents.at)).limit(40) : [];
  const attentionDocs = ids.length ? await db().select().from(crDocuments).where(and(inArray(crDocuments.shipmentId, ids), eq(crDocuments.status, 'correction_requested'))) : [];
  const refOf = (id: string) => list.find((s) => s.id === id)?.ref ?? '';
  return {
    counts: {
      active: list.filter((s) => s.status === 'active').length,
      drafts: list.filter((s) => s.status === 'draft').length,
      needAction: list.filter((s) => s.openRequests + s.correctionsRequested > 0).length,
    },
    needAction: list.filter((s) => s.openRequests + s.correctionsRequested > 0).map((s) => ({ id: s.id, ref: s.ref, goods: s.goodsDescription, openRequests: s.openRequests, correctionsRequested: s.correctionsRequested })),
    brokerUpdates: events.filter((e) => e.actorType === 'broker').slice(0, 10).map((e) => ({ ...e, ref: refOf(e.shipmentId) })),
    recentActivity: events.slice(0, 15).map((e) => ({ ...e, ref: refOf(e.shipmentId) })),
    documentsNeedingAttention: attentionDocs.map((d) => ({ id: d.id, shipmentId: d.shipmentId, ref: refOf(d.shipmentId), title: d.title, note: d.statusNote, version: d.version })),
    drafts: list.filter((s) => s.status === 'draft').map((s) => ({ id: s.id, ref: s.ref, goods: s.goodsDescription, updatedAt: s.updatedAt })),
  };
}

export async function myNotifications(userId: string) {
  return db().select().from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt)).limit(50);
}
export async function markNotificationsRead(userId: string) {
  await db().update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return { ok: true };
}

export type { ShipmentRow };
