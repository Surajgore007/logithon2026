import { and, eq, inArray } from 'drizzle-orm';
import { COMMERCIAL_FIELDS, defaultPartyPermissions, type PartyPermissions } from '@softlink/shared';
import { db } from '../../db/client';
import { shipmentParties } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { forbidden, notFound } from '../../lib/errors';
import { getShipment, type PartyRow, type ShipmentRow } from './repository';

/**
 * Tenant isolation for the shipment workspace.
 *  - The exporter that owns the shipment has full access.
 *  - A provider has access only while it has an *active* party row on the shipment. Its
 *    permissions are the union of its party rows (one org can hold two roles, e.g. forwarder + CHA).
 *  - Invited (not yet accepted) providers can see only the invitation summary.
 *  - Platform admins do not get workspace access; they work through admin endpoints.
 *  - Guest links are scoped to one shipment and one target; API keys act as their org.
 */
export interface ShipmentAccess {
  shipment: ShipmentRow;
  isExporter: boolean;
  roles: string[];
  parties: PartyRow[];
  perms: PartyPermissions;
}

const ALL: PartyPermissions = { viewCommercials: true, uploadDocuments: true, raiseQueries: true };
const NONE: PartyPermissions = { viewCommercials: false, uploadDocuments: false, raiseQueries: false };

export async function getAccess(actor: Actor, shipmentId: string, opts: { allowInvited?: boolean } = {}): Promise<ShipmentAccess> {
  const shipment = await getShipment(shipmentId);
  if (!shipment) throw notFound('Shipment');
  if (actor.guest) {
    if (actor.guest.shipmentId !== shipmentId) throw notFound('Shipment');
    return { shipment, isExporter: false, roles: [], parties: [], perms: NONE };
  }
  if (actor.orgId && shipment.exporterOrgId === actor.orgId) return { shipment, isExporter: true, roles: ['exporter'], parties: [], perms: ALL };
  if (!actor.orgId) throw notFound('Shipment');
  const statuses = opts.allowInvited ? ['active', 'invited'] : ['active'];
  const parties = await db()
    .select()
    .from(shipmentParties)
    .where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.orgId, actor.orgId), inArray(shipmentParties.status, statuses)));
  // 404 rather than 403 so other companies cannot probe which shipment IDs exist.
  if (!parties.length) throw notFound('Shipment');
  const perms = parties.reduce<PartyPermissions>(
    (acc, p) => ({
      viewCommercials: acc.viewCommercials || p.permissions.viewCommercials,
      uploadDocuments: acc.uploadDocuments || p.permissions.uploadDocuments,
      raiseQueries: acc.raiseQueries || p.permissions.raiseQueries,
    }),
    NONE,
  );
  return { shipment, isExporter: false, roles: parties.map((p) => p.role), parties, perms };
}

export const isActiveMember = (a: ShipmentAccess) => a.isExporter || a.parties.some((p) => p.status === 'active');

export function requireActive(a: ShipmentAccess) {
  if (!isActiveMember(a)) throw forbidden('Accept the invitation to work on this shipment');
}
export function requireExporter(a: ShipmentAccess) {
  if (!a.isExporter) throw forbidden('Only the exporter can do this');
}

/** Remove price-revealing fields for parties without viewCommercials. */
export function redactShipment<T extends Record<string, unknown>>(s: T, a: Pick<ShipmentAccess, 'perms'>): T & { redacted: string[] } {
  if (a.perms.viewCommercials) return { ...s, redacted: [] };
  const copy: Record<string, unknown> = { ...s };
  for (const f of COMMERCIAL_FIELDS) if (f in copy) copy[f] = null;
  return { ...(copy as T), redacted: [...COMMERCIAL_FIELDS] };
}

export const permsForRole = (role: string) => defaultPartyPermissions(role as never);
