import { all, get, type Row } from '../../db';
import { forbidden, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';

export interface ShipmentAccess {
  shipment: Row;
  isOwner: boolean;
  /** Roles the actor's organisation plays on this shipment (e.g. ['customs_broker']). */
  roles: string[];
  canWrite: boolean;
}

/** Accepts a shipment id or a human reference (SHP-2026-0001) or the exporter's external reference. */
export function resolveShipment(idOrRef: string, actor?: Actor): Row {
  const s =
    get('SELECT * FROM shipments WHERE id = ? OR ref = ?', idOrRef, idOrRef) ??
    (actor ? get('SELECT * FROM shipments WHERE external_ref = ? AND exporter_org_id = ?', idOrRef, actor.orgId) : undefined);
  if (!s) throw notFound('Shipment');
  return s;
}

export function shipmentAccess(idOrRef: string, actor: Actor): ShipmentAccess {
  const shipment = resolveShipment(idOrRef, actor);
  const isOwner = shipment.exporter_org_id === actor.orgId;
  const roles = all<{ role: string }>('SELECT role FROM shipment_parties WHERE shipment_id = ? AND org_id = ?', shipment.id, actor.orgId).map(
    (r) => r.role,
  );
  if (!isOwner && !roles.length && !actor.isAdmin) throw forbidden('You are not a party to this shipment');
  return { shipment, isOwner, roles, canWrite: isOwner || roles.length > 0 };
}

export function requireShipmentOwner(idOrRef: string, actor: Actor) {
  const a = shipmentAccess(idOrRef, actor);
  if (!a.isOwner && !actor.isAdmin) throw forbidden('Only the exporter who owns this shipment can do this');
  return a;
}

/** Every organisation involved in a shipment (exporter + all parties). */
export function shipmentOrgIds(shipmentId: string): string[] {
  const s = get<{ exporter_org_id: string }>('SELECT exporter_org_id FROM shipments WHERE id = ?', shipmentId);
  const parties = all<{ org_id: string }>('SELECT DISTINCT org_id FROM shipment_parties WHERE shipment_id = ?', shipmentId).map((r) => r.org_id);
  return [...new Set([s?.exporter_org_id, ...parties].filter(Boolean) as string[])];
}
