import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/client';
import { cutoffs, milestones, organizations, shipmentParties, shipments } from '../../db/schema';

export type ShipmentRow = typeof shipments.$inferSelect;
export type PartyRow = typeof shipmentParties.$inferSelect;
export type MilestoneRow = typeof milestones.$inferSelect;
export type CutoffRow = typeof cutoffs.$inferSelect;

export const getShipment = async (id: string) => (await db().select().from(shipments).where(eq(shipments.id, id)))[0] ?? null;
export const getShipmentByRef = async (ref: string) => (await db().select().from(shipments).where(eq(shipments.ref, ref)))[0] ?? null;

/** Lock the shipment row for the rest of the transaction (serialises concurrent edits). */
export async function lockShipment(id: string) {
  return (await db().select().from(shipments).where(eq(shipments.id, id)).for('update'))[0] ?? null;
}

export async function partiesWithOrgs(shipmentId: string) {
  return db()
    .select({ party: shipmentParties, orgName: organizations.name, orgCity: organizations.city, orgKycStatus: organizations.kycStatus })
    .from(shipmentParties)
    .innerJoin(organizations, eq(organizations.id, shipmentParties.orgId))
    .where(eq(shipmentParties.shipmentId, shipmentId))
    .orderBy(asc(shipmentParties.createdAt));
}

export const activeParties = (shipmentId: string) =>
  db().select().from(shipmentParties).where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.status, 'active')));

export async function activeOrgIds(shipmentId: string): Promise<string[]> {
  return [...new Set((await activeParties(shipmentId)).map((p) => p.orgId))];
}

export async function orgsForRole(shipmentId: string, role: string): Promise<string[]> {
  const rows = await db()
    .select({ orgId: shipmentParties.orgId })
    .from(shipmentParties)
    .where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.status, 'active'), eq(shipmentParties.role, role)));
  return rows.map((r) => r.orgId);
}

export const listMilestones = (shipmentId: string) => db().select().from(milestones).where(eq(milestones.shipmentId, shipmentId)).orderBy(asc(milestones.seq));
export const listCutoffs = (shipmentId: string) => db().select().from(cutoffs).where(eq(cutoffs.shipmentId, shipmentId)).orderBy(asc(cutoffs.dueAt));

export async function orgNames(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db().select({ id: organizations.id, name: organizations.name }).from(organizations).where(inArray(organizations.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}
