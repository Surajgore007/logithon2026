import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { forwarderMilestoneLabel, transportMilestoneLabel, trackingSettingsSchema, warehouseMilestoneLabel } from '@softlink/shared';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import {
  brokerAssignments, crDocuments, customsMilestones, exportShipments, externalEvents, forwarderAssignments, forwarderBookings, forwarderMilestones,
  trackingLinks, transportAssignments, transportIssues, transportMilestones, warehouseAssignments, warehouseMilestones,
} from '../../db/schema';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, badRequest, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { exporterShipment, recordEvent, type Principal } from './context';

/**
 * Importer read-only tracking. A separate access mechanism from partner sessions: a high-entropy
 * token (only its hash is stored) that unlocks a filtered summary chosen by the exporter. It grants
 * no operational access, no document downloads and no partner contact details.
 */
type Exporter = Extract<Principal, { type: 'exporter' }>;
type Settings = z.infer<typeof trackingSettingsSchema>;

const IMPORTER_TRANSPORT = new Set(['picked_up', 'in_transit', 'arrived_destination']);
const IMPORTER_WAREHOUSE = new Set(['gate_in', 'cargo_received', 'stuffing_completed']);

function linkState(l: typeof trackingLinks.$inferSelect | undefined) {
  if (!l) return 'none';
  if (l.revokedAt) return 'revoked';
  if (l.expiresAt < new Date()) return 'expired';
  return 'active';
}

async function currentLink(shipmentId: string) {
  const [l] = await db().select().from(trackingLinks).where(eq(trackingLinks.shipmentId, shipmentId)).orderBy(desc(trackingLinks.createdAt)).limit(1);
  return l;
}

function exporterView(l: typeof trackingLinks.$inferSelect | undefined) {
  if (!l) return null;
  return { id: l.id, importerName: l.importerName, share: l.share, documentIds: l.documentIds, expiresAt: l.expiresAt, revokedAt: l.revokedAt, lastViewedAt: l.lastViewedAt, viewCount: l.viewCount, createdAt: l.createdAt, state: linkState(l) };
}

async function validDocIds(shipmentId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db().select({ id: crDocuments.id }).from(crDocuments).where(and(eq(crDocuments.shipmentId, shipmentId), inArray(crDocuments.id, ids)));
  if (rows.length !== new Set(ids).size) throw badRequest('One of the chosen documents does not belong to this shipment');
  return rows.map((r) => r.id);
}

export async function getTracking(e: Exporter, shipmentId: string) {
  await exporterShipment(e, shipmentId);
  return { link: exporterView(await currentLink(shipmentId)) };
}

/** Creates a new link (revoking any previous one) – used for both "enable" and "regenerate". */
export async function createTrackingLink(e: Exporter, shipmentId: string, input: Settings) {
  return tx(async () => {
    const s = await exporterShipment(e, shipmentId, { lock: true });
    if (s.status === 'draft') throw badRequest('Create the shipment before sharing tracking with the importer');
    const documentIds = input.share.documents ? await validDocIds(shipmentId, input.documentIds) : [];
    await db().update(trackingLinks).set({ revokedAt: new Date() }).where(and(eq(trackingLinks.shipmentId, shipmentId), isNull(trackingLinks.revokedAt)));
    const raw = randomToken(32);
    const [l] = await db()
      .insert(trackingLinks)
      .values({ id: newId('trk'), shipmentId, exporterOrgId: e.orgId, tokenHash: sha256(raw), importerName: input.importerName, share: input.share, documentIds, expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000), createdBy: e.userId })
      .returning();
    await recordEvent(e, { shipmentId, eventType: 'tracking.link_created', summary: `Importer tracking link created${input.importerName ? ` for ${input.importerName}` : ''} (older links revoked)`, source: 'exporter_entered', newValue: { share: input.share } });
    return { link: exporterView(l), trackingUrl: `${config.publicUrl}/track#${raw}` };
  });
}

/** Changes what is shared without changing the link. */
export async function updateTrackingSettings(e: Exporter, shipmentId: string, input: Settings) {
  return tx(async () => {
    await exporterShipment(e, shipmentId);
    const l = await currentLink(shipmentId);
    if (!l || linkState(l) !== 'active') throw badRequest('There is no active tracking link. Create one first.');
    const documentIds = input.share.documents ? await validDocIds(shipmentId, input.documentIds) : [];
    const [u] = await db().update(trackingLinks).set({ share: input.share, documentIds, importerName: input.importerName }).where(eq(trackingLinks.id, l.id)).returning();
    await recordEvent(e, { shipmentId, eventType: 'tracking.settings_changed', summary: 'Changed what the importer can see', source: 'exporter_entered', prevValue: { share: l.share }, newValue: { share: input.share } });
    return { link: exporterView(u) };
  });
}

export async function revokeTrackingLink(e: Exporter, shipmentId: string) {
  return tx(async () => {
    await exporterShipment(e, shipmentId);
    const l = await currentLink(shipmentId);
    if (!l || l.revokedAt) throw badRequest('There is no tracking link to disable');
    await db().update(trackingLinks).set({ revokedAt: new Date() }).where(eq(trackingLinks.id, l.id));
    await recordEvent(e, { shipmentId, eventType: 'tracking.link_revoked', summary: 'Disabled importer tracking', source: 'exporter_entered' });
    return { ok: true };
  });
}

export async function previewTracking(e: Exporter, shipmentId: string) {
  await exporterShipment(e, shipmentId);
  const l = await currentLink(shipmentId);
  if (!l) throw badRequest('Create a tracking link first');
  return buildImporterView(shipmentId, l.share, l.documentIds, l.importerName);
}

/** Public: open the importer view with the raw token. */
export async function openTracking(token: string) {
  const [l] = await db().select().from(trackingLinks).where(eq(trackingLinks.tokenHash, sha256(token)));
  const st = linkState(l);
  if (st === 'none') throw new AppError(404, 'invalid_link', 'This tracking link is not valid. Check that you opened the complete link.');
  if (st !== 'active') throw new AppError(410, st, st === 'expired' ? 'This tracking link has expired. Ask the exporter for a new one.' : 'This tracking link was disabled by the exporter.');
  await db().update(trackingLinks).set({ lastViewedAt: new Date(), viewCount: l!.viewCount + 1 }).where(eq(trackingLinks.id, l!.id));
  return buildImporterView(l!.shipmentId, l!.share, l!.documentIds, l!.importerName);
}

type Item = { at: Date | string | null; label: string; stage: string; source: string; location?: string | null };
const ts = (v: Date | string | null) => (v ? new Date(v).getTime() : 0);

export async function buildImporterView(shipmentId: string, share: Record<string, boolean>, documentIds: string[], importerName: string | null) {
  const [s] = await db().select().from(exportShipments).where(eq(exportShipments.id, shipmentId));
  if (!s) throw notFound('Shipment');
  const [tAsg, wAsg, fAsg, bAsg] = await Promise.all([
    db().select().from(transportAssignments).where(eq(transportAssignments.shipmentId, shipmentId)),
    db().select().from(warehouseAssignments).where(eq(warehouseAssignments.shipmentId, shipmentId)),
    db().select().from(forwarderAssignments).where(eq(forwarderAssignments.shipmentId, shipmentId)),
    db().select().from(brokerAssignments).where(eq(brokerAssignments.shipmentId, shipmentId)),
  ]);
  const live = (st: string) => ['accepted', 'completed'].includes(st);
  const tIds = tAsg.filter((a) => live(a.status)).map((a) => a.id);
  const wIds = wAsg.filter((a) => live(a.status)).map((a) => a.id);
  const fIds = fAsg.filter((a) => live(a.status)).map((a) => a.id);

  const [tMs, wMs, fMs, cMs, xEv, bookings, issues, docs] = await Promise.all([
    tIds.length ? db().select().from(transportMilestones).where(inArray(transportMilestones.assignmentId, tIds)) : [],
    wIds.length ? db().select().from(warehouseMilestones).where(inArray(warehouseMilestones.assignmentId, wIds)) : [],
    fIds.length ? db().select().from(forwarderMilestones).where(inArray(forwarderMilestones.assignmentId, fIds)) : [],
    db().select().from(customsMilestones).where(eq(customsMilestones.shipmentId, shipmentId)),
    db().select().from(externalEvents).where(eq(externalEvents.shipmentId, shipmentId)),
    fIds.length ? db().select().from(forwarderBookings).where(inArray(forwarderBookings.assignmentId, fIds)).orderBy(desc(forwarderBookings.createdAt)) : [],
    tIds.length ? db().select().from(transportIssues).where(inArray(transportIssues.assignmentId, tIds)) : [],
    documentIds.length ? db().select({ id: crDocuments.id, title: crDocuments.title, docType: crDocuments.docType, version: crDocuments.version, status: crDocuments.status }).from(crDocuments).where(and(eq(crDocuments.shipmentId, shipmentId), inArray(crDocuments.id, documentIds))) : [],
  ]);

  const items: Item[] = [{ at: s.activatedAt ?? s.createdAt, label: 'Shipment created', stage: 'origin', source: 'Exporter' }];
  const corrected = new Set(tMs.map((m) => m.correctsId).filter(Boolean));
  for (const m of tMs) if (IMPORTER_TRANSPORT.has(m.type) && !corrected.has(m.id)) items.push({ at: m.occurredAt, label: transportMilestoneLabel(m.type), stage: 'origin', source: 'Reported by transporter', location: m.location });
  for (const m of wMs) if (IMPORTER_WAREHOUSE.has(m.type)) items.push({ at: m.occurredAt, label: warehouseMilestoneLabel(m.type), stage: 'origin', source: 'Reported by warehouse / CFS' });
  for (const m of cMs) {
    if (m.type === 'sb_filing' && m.status === 'filed') items.push({ at: m.eventDate ?? m.updatedAt, label: 'Shipping Bill filed', stage: 'customs', source: 'Reported by customs broker' });
    if (m.type === 'leo' && m.status === 'issued') items.push({ at: m.eventDate ?? m.updatedAt, label: 'Let Export Order issued', stage: 'customs', source: m.evidenceDocId ? 'Reported by customs broker · LEO copy on file' : 'Reported by customs broker' });
  }
  for (const m of fMs) if (m.type !== 'delay_reported') items.push({ at: m.occurredAt, label: forwarderMilestoneLabel(m.type), stage: ['arrived_destination', 'delivered_destination'].includes(m.type) ? 'destination' : 'main', source: 'Reported by forwarder / carrier', location: m.location });
  for (const x of xEv) items.push({ at: x.occurredAt ?? x.receivedAt, label: x.description, stage: 'main', source: `External provider: ${x.provider}`, location: x.location });
  items.sort((a, b) => ts(b.at) - ts(a.at));

  const has = (label: string) => items.some((i) => i.label === label);
  const stage =
    s.status === 'completed' || fMs.some((m) => m.type === 'delivered_destination') ? 'delivered'
    : fMs.some((m) => m.type === 'arrived_destination') ? 'arrived'
    : fMs.some((m) => m.type === 'departed') ? 'in_transit'
    : has('Let Export Order issued') ? 'cleared_for_export'
    : tMs.some((m) => m.type === 'picked_up') || wMs.length ? 'at_origin'
    : 'preparing';

  const booking = bookings[0];
  const delays = fMs.filter((m) => m.type === 'delay_reported');
  const exceptions = [
    ...issues.filter((i) => !['resolved', 'closed'].includes(i.status)).map((i) => ({ kind: i.category.replace(/_/g, ' '), status: i.status, since: i.createdAt, source: 'Reported by transporter' })),
    ...delays.map((d) => ({ kind: 'Delay reported', status: 'reported', since: d.occurredAt, source: 'Reported by forwarder / carrier' })),
  ];

  return {
    importerName,
    shipment: {
      ref: s.ref, status: s.status, mode: s.mode, originCountry: s.originCountry, destCountry: s.destCountry, loadingPort: s.loadingPort, destPort: s.destPort, incoterm: s.incoterm,
      ...(share.cargo ? { goodsDescription: s.goodsDescription, packages: s.packages, packageType: s.packageType, grossWeightKg: s.grossWeightKg } : {}),
    },
    stage,
    lastUpdate: items[0] ?? null,
    milestones: share.milestones ? items : null,
    schedule: share.schedule && booking
      ? { carrierName: booking.carrierName, vesselName: booking.vesselName, voyageNo: booking.voyageNo, flightNo: booking.flightNo, portOfLoading: booking.portOfLoading, portOfDischarge: booking.portOfDischarge, etd: booking.etd, eta: booking.eta, updatedAt: booking.createdAt, source: 'Reported by forwarder / carrier' }
      : null,
    exceptions: share.exceptions ? exceptions : null,
    documents: share.documents ? docs.map((d) => ({ title: d.title, version: d.version, superseded: d.status === 'superseded' })) : null,
    partners: share.partners
      ? [
          ...bAsg.filter((a) => live(a.status) || a.status === 'active').map((a) => ({ role: 'Customs broker', name: a.businessName })),
          ...tAsg.filter((a) => live(a.status)).map((a) => ({ role: 'Road transporter', name: a.businessName })),
          ...wAsg.filter((a) => live(a.status)).map((a) => ({ role: 'Warehouse / CFS', name: a.facilityName })),
          ...fAsg.filter((a) => live(a.status)).map((a) => ({ role: a.role === 'carrier' ? 'Carrier' : 'Freight forwarder', name: a.companyName })),
        ]
      : null,
    notice: 'Updates are reported by the exporter and their logistics partners. They are not verified by customs, carriers or CargoSync unless marked as coming from an external provider.',
    generatedAt: new Date(),
  };
}
