import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  EXPORTER_ONLY_FIELDS, PARTNER_EDITABLE_FIELDS, ShipmentStatus, laneForCountry, type ShipmentCreateInput, type ShipmentPatchInput,
  COMMERCIAL_FIELDS, OPEN_TASK,
} from '@softlink/shared';
import { db, tx } from '../../db/client';
import {
  exceptions, milestones, promises, shipmentHistory, shipmentParties, shipments, tasks, documentRequirements, documents, cutoffs,
} from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, staleVersion } from '../../lib/errors';
import { newId, nextShipmentRef } from '../../lib/ids';
import { publish } from '../../platform/events';
import { getAccess, redactShipment, requireExporter, type ShipmentAccess } from './access';
import { createPlan, replan } from './plan';
import { activeOrgIds, listCutoffs, listMilestones, partiesWithOrgs, type ShipmentRow } from './repository';
import { postSystemMessage, ensureShipmentConversation } from '../messaging/service';

export async function createShipment(actor: Actor, input: ShipmentCreateInput, opts: { isDemo?: boolean } = {}) {
  if (actor.orgKind !== 'exporter' || !actor.orgId) throw forbidden('Only exporters can create shipments');
  return tx(async () => {
    const id = newId('shp');
    const ref = await nextShipmentRef();
    const [s] = await db()
      .insert(shipments)
      .values({
        ...input,
        hsCode: input.hsCode ?? null,
        unNumber: input.unNumber ?? null,
        cargoReadyDate: input.cargoReadyDate ? new Date(input.cargoReadyDate) : null,
        etd: input.etd ? new Date(input.etd) : null,
        eta: input.eta ? new Date(input.eta) : null,
        id,
        ref,
        exporterOrgId: actor.orgId!,
        tradeLane: laneForCountry(input.destCountry),
        createdBy: actor.userId ?? actor.orgId!,
        isDemo: !!opts.isDemo,
      })
      .returning();
    await db().insert(shipmentParties).values({
      id: newId('pty'),
      shipmentId: id,
      orgId: actor.orgId!,
      role: 'exporter',
      status: 'active',
      permissions: { viewCommercials: true, uploadDocuments: true, raiseQueries: true },
      joinedAt: new Date(),
    });
    await createPlan(s!);
    await ensureShipmentConversation(s!);
    await publish({
      type: 'shipment.created',
      actor,
      entity: 'shipment',
      entityId: id,
      shipmentId: id,
      summary: `Created shipment ${ref}: ${input.title}`,
      data: { ref, mode: input.mode, incoterm: input.incoterm, destCountry: input.destCountry },
    });
    return s!;
  });
}

export interface ShipmentListFilters {
  status?: string;
  q?: string;
  scope?: 'active' | 'all' | 'invitations';
}

export async function listShipments(actor: Actor, f: ShipmentListFilters = {}) {
  if (!actor.orgId) return [];
  const partyStatuses = f.scope === 'invitations' ? ['invited'] : ['active'];
  const visible = await db()
    .select({ shipmentId: shipmentParties.shipmentId })
    .from(shipmentParties)
    .where(and(eq(shipmentParties.orgId, actor.orgId), inArray(shipmentParties.status, partyStatuses)));
  const ids = [...new Set(visible.map((v) => v.shipmentId))];
  if (!ids.length) return [];
  let rows = await db().select().from(shipments).where(inArray(shipments.id, ids)).orderBy(desc(shipments.updatedAt));
  if (f.scope === 'active' || (!f.scope && !f.status)) rows = rows.filter((r) => !['closed', 'cancelled'].includes(r.status));
  if (f.status) rows = rows.filter((r) => r.status === f.status);
  if (f.q) {
    const q = f.q.toLowerCase();
    rows = rows.filter((r) => [r.ref, r.title, r.buyerName, r.commodity, r.destCountry, r.poNumber, r.bookingNo, r.blNo].some((v) => v?.toLowerCase().includes(q)));
  }
  if (!rows.length) return [];
  const sIds = rows.map((r) => r.id);
  const msRows = await db()
    .select({ shipmentId: milestones.shipmentId, status: milestones.status, label: milestones.label, seq: milestones.seq, plannedAt: milestones.plannedAt, responsibility: milestones.responsibility })
    .from(milestones)
    .where(inArray(milestones.shipmentId, sIds));
  const excRows = await db()
    .select({ shipmentId: exceptions.shipmentId, n: sql<number>`count(*)::int`, maxSev: sql<number>`max(case severity when 'critical' then 4 when 'high' then 3 when 'medium' then 2 else 1 end)::int` })
    .from(exceptions)
    .where(and(inArray(exceptions.shipmentId, sIds), inArray(exceptions.status, ['open', 'acknowledged'])))
    .groupBy(exceptions.shipmentId);
  const myTasks = await db()
    .select({ shipmentId: tasks.shipmentId, n: sql<number>`count(*)::int` })
    .from(tasks)
    .where(and(inArray(tasks.shipmentId, sIds), eq(tasks.assigneeOrgId, actor.orgId), inArray(tasks.status, OPEN_TASK)))
    .groupBy(tasks.shipmentId);
  const now = Date.now();
  return rows.map((r) => {
    const ms = msRows.filter((m) => m.shipmentId === r.id).sort((a, b) => a.seq - b.seq);
    const done = ms.filter((m) => m.status === 'done' || m.status === 'skipped').length;
    const next = ms.find((m) => m.status !== 'done' && m.status !== 'skipped');
    const overdue = ms.filter((m) => m.status !== 'done' && m.status !== 'skipped' && m.plannedAt && m.plannedAt.getTime() < now).length;
    const exc = excRows.find((e) => e.shipmentId === r.id);
    const isExporter = r.exporterOrgId === actor.orgId;
    return {
      id: r.id,
      ref: r.ref,
      title: r.title,
      status: r.status,
      mode: r.mode,
      incoterm: r.incoterm,
      buyerName: r.buyerName,
      originCity: r.originCity,
      originPort: r.originPort,
      destCountry: r.destCountry,
      destPort: r.destPort,
      etd: r.etd,
      eta: r.eta,
      cargoReadyDate: r.cargoReadyDate,
      updatedAt: r.updatedAt,
      isExporter,
      progress: { done, total: ms.length, next: next?.label ?? null, nextPlannedAt: next?.plannedAt ?? null, overdue },
      openExceptions: exc?.n ?? 0,
      worstSeverity: exc ? (['low', 'medium', 'high', 'critical'][exc.maxSev - 1] ?? 'low') : null,
      myOpenTasks: myTasks.find((t) => t.shipmentId === r.id)?.n ?? 0,
    };
  });
}

export async function getShipmentDetail(actor: Actor, id: string) {
  const a = await getAccess(actor, id, { allowInvited: true });
  const invitedOnly = !a.isExporter && a.parties.every((p) => p.status === 'invited');
  const s = redactShipment(a.shipment as unknown as Record<string, unknown>, a);
  if (invitedOnly) {
    // Before accepting, a provider sees what it needs to decide – not documents, parties or prices.
    const pick = ['id', 'ref', 'title', 'status', 'mode', 'incoterm', 'commodity', 'cargoType', 'hazardous', 'originCity', 'originPort', 'destCountry', 'destPort', 'cargoReadyDate', 'etd', 'packages', 'grossWeightKg', 'volumeCbm', 'containers'];
    return {
      shipment: Object.fromEntries(pick.map((k) => [k, s[k]])),
      access: { isExporter: false, roles: a.roles, invited: true, perms: a.perms },
      invitations: a.parties.map((p) => ({ id: p.id, role: p.role, message: p.message, createdAt: p.createdAt })),
    };
  }
  const [parties, ms, cuts] = await Promise.all([partiesWithOrgs(id), listMilestones(id), listCutoffs(id)]);
  const openTasks = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(tasks)
    .where(and(eq(tasks.shipmentId, id), inArray(tasks.status, OPEN_TASK)));
  const missingDocs = await countMissingDocs(id);
  const openExc = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(exceptions)
    .where(and(eq(exceptions.shipmentId, id), inArray(exceptions.status, ['open', 'acknowledged'])));
  return {
    shipment: s,
    access: {
      isExporter: a.isExporter,
      roles: a.roles,
      invited: false,
      perms: a.perms,
      editableFields: editableFields(a),
      nextStatuses: a.isExporter ? ShipmentStatus.next(a.shipment.status as never).filter((x) => x === 'cancelled' || x === 'closed') : [],
    },
    parties: parties.map((p) => ({
      id: p.party.id,
      orgId: p.party.orgId,
      orgName: p.orgName,
      orgCity: p.orgCity,
      kycStatus: p.orgKycStatus,
      role: p.party.role,
      status: p.party.status,
      permissions: a.isExporter || p.party.orgId === actor.orgId ? p.party.permissions : undefined,
      joinedAt: p.party.joinedAt,
      endedAt: p.party.endedAt,
      endReason: a.isExporter ? p.party.endReason : undefined,
      replacedByPartyId: p.party.replacedByPartyId,
    })),
    milestones: ms,
    cutoffs: cuts,
    counts: { openTasks: openTasks[0]?.n ?? 0, missingDocs, openExceptions: openExc[0]?.n ?? 0 },
  };
}

async function countMissingDocs(shipmentId: string) {
  const reqs = await db().select().from(documentRequirements).where(and(eq(documentRequirements.shipmentId, shipmentId), eq(documentRequirements.required, true), eq(documentRequirements.waived, false)));
  if (!reqs.length) return 0;
  const docs = await db()
    .select({ docType: documents.docType })
    .from(documents)
    .where(and(eq(documents.shipmentId, shipmentId), inArray(documents.status, ['uploaded', 'approved'])));
  const have = new Set(docs.map((d) => d.docType));
  return reqs.filter((r) => !have.has(r.docType)).length;
}

export function editableFields(a: ShipmentAccess): string[] | 'all' {
  if (a.isExporter) return 'all';
  return [...new Set(a.roles.flatMap((r) => PARTNER_EDITABLE_FIELDS[r as keyof typeof PARTNER_EDITABLE_FIELDS] ?? []))];
}

const DATE_FIELDS = new Set(['cargoReadyDate', 'etd', 'eta', 'sbDate', 'leoDate']);
const PLAN_FIELDS = new Set(['cargoReadyDate', 'etd', 'eta']);

/** Master Shipment Profile update: field-level permissions, optimistic version check, history. */
export async function patchShipment(actor: Actor, id: string, input: ShipmentPatchInput) {
  return tx(async () => {
    const a = await getAccess(actor, id);
    const [locked] = await db().select().from(shipments).where(eq(shipments.id, id)).for('update');
    const s = locked!;
    if (s.version !== input.version) throw staleVersion('This shipment');
    if (['closed', 'cancelled'].includes(s.status)) throw conflict(`This shipment is ${s.status}; it can no longer be edited`);
    const allowed = editableFields(a);
    const changes: Record<string, [unknown, unknown]> = {};
    const values: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(input)) {
      if (key === 'version' || raw === undefined) continue;
      if (allowed !== 'all' && !allowed.includes(key)) throw forbidden(`You cannot change "${key}" on this shipment`);
      if (!a.isExporter && (EXPORTER_ONLY_FIELDS as readonly string[]).includes(key)) throw forbidden(`Only the exporter can change "${key}"`);
      const value = DATE_FIELDS.has(key) && raw ? new Date(raw as string) : raw;
      const current = (s as Record<string, unknown>)[key];
      if (JSON.stringify(current) === JSON.stringify(value)) continue;
      changes[key] = [current ?? null, value ?? null];
      values[key] = value;
    }
    if (!Object.keys(changes).length) return getShipmentDetail(actor, id);
    if ('mode' in changes && s.status !== 'planning') throw conflict('The transport mode cannot change after booking. Cancel and create a new shipment instead.');
    if ('mode' in changes) throw badRequest('Changing the transport mode rebuilds the plan – create a new shipment for a different mode');
    if ('destCountry' in values) values.tradeLane = laneForCountry(values.destCountry as string);
    const version = s.version + 1;
    await db().update(shipments).set({ ...values, version, updatedAt: new Date() }).where(eq(shipments.id, id));
    await db().insert(shipmentHistory).values({ id: newId('shh'), shipmentId: id, version, changes, source: actor.source, actorUserId: actor.userId, actorOrgId: actor.orgId });
    const updated = (await db().select().from(shipments).where(eq(shipments.id, id)))[0]!;
    if (Object.keys(changes).some((k) => PLAN_FIELDS.has(k) || k === 'incoterm')) await replan(updated);
    const fields = Object.keys(changes);
    const safeFields = fields.filter((f) => !(COMMERCIAL_FIELDS as readonly string[]).includes(f));
    await publish({
      type: 'shipment.updated',
      actor,
      entity: 'shipment',
      entityId: id,
      shipmentId: id,
      summary: `Updated ${fields.map(humanField).join(', ')}`,
      data: { ref: s.ref, fields: safeFields, version },
    });
    if (PLAN_FIELDS.has('etd') && 'etd' in changes) await postSystemMessage(id, `ETD changed to ${String(values.etd ? (values.etd as Date).toISOString().slice(0, 10) : 'not set')} by ${actor.orgName}. Plan and cutoffs were updated.`);
    return getShipmentDetail(actor, id);
  });
}

export const humanField = (f: string) => f.replace(/([A-Z])/g, ' $1').replace(/Minor$/, '').toLowerCase().trim();

export async function shipmentHistoryList(actor: Actor, id: string) {
  const a = await getAccess(actor, id);
  const rows = await db().select().from(shipmentHistory).where(eq(shipmentHistory.shipmentId, id)).orderBy(desc(shipmentHistory.createdAt));
  const names = await (await import('./repository')).orgNames(rows.map((r) => r.actorOrgId).filter(Boolean) as string[]);
  return rows.map((r) => {
    const changes = { ...r.changes };
    if (!a.perms.viewCommercials) for (const f of COMMERCIAL_FIELDS) if (f in changes) changes[f] = ['hidden', 'hidden'];
    return { ...r, changes, actorOrgName: r.actorOrgId ? names.get(r.actorOrgId) ?? null : null };
  });
}

export async function cancelShipment(actor: Actor, id: string, reason: string) {
  return tx(async () => {
    const a = await getAccess(actor, id);
    requireExporter(a);
    const [s] = await db().select().from(shipments).where(eq(shipments.id, id)).for('update');
    ShipmentStatus.assert(s!.status as never, 'cancelled');
    await db().update(shipments).set({ status: 'cancelled', cancelReason: reason, updatedAt: new Date(), version: s!.version + 1 }).where(eq(shipments.id, id));
    await db().update(tasks).set({ status: 'cancelled' }).where(and(eq(tasks.shipmentId, id), inArray(tasks.status, OPEN_TASK)));
    await db().update(promises).set({ status: 'cancelled', resolvedAt: new Date() }).where(and(eq(promises.shipmentId, id), eq(promises.status, 'open')));
    await db().update(cutoffs).set({ status: 'met' }).where(and(eq(cutoffs.shipmentId, id), eq(cutoffs.status, 'open')));
    const orgs = await activeOrgIds(id);
    await publish({
      type: 'shipment.status_changed',
      actor,
      entity: 'shipment',
      entityId: id,
      shipmentId: id,
      summary: `Cancelled shipment ${s!.ref}: ${reason}`,
      data: { ref: s!.ref, from: s!.status, to: 'cancelled' },
      notify: [{ orgIds: orgs, type: 'milestone', title: `${s!.ref} was cancelled`, body: reason, link: `/shipments/${id}`, severity: 'warning' }],
    });
    return { ok: true };
  });
}

export async function closeShipment(actor: Actor, id: string) {
  return tx(async () => {
    const a = await getAccess(actor, id);
    requireExporter(a);
    const s = a.shipment;
    ShipmentStatus.assert(s.status as never, 'closed');
    await db().update(shipments).set({ status: 'closed', closedAt: new Date(), updatedAt: new Date(), version: s.version + 1 }).where(eq(shipments.id, id));
    await publish({ type: 'shipment.status_changed', actor, entity: 'shipment', entityId: id, shipmentId: id, summary: `Closed shipment ${s.ref}`, data: { ref: s.ref, from: s.status, to: 'closed' } });
    return { ok: true };
  });
}

export type { ShipmentRow };
