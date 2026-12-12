import { and, eq, inArray } from 'drizzle-orm';
import { OPEN_TASK, PartyStatus, categoryLabel, defaultPartyPermissions, type PartyPermissions } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { organizations, promises, shipmentParties, tasks } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { postSystemMessage } from '../messaging/service';
import { generateTasksForParty } from '../tasks/service';
import { getAccess, requireExporter } from './access';

async function providerOrg(orgId: string, role: string) {
  const [o] = await db().select().from(organizations).where(eq(organizations.id, orgId));
  if (!o || o.kind !== 'provider' || o.deletedAt) throw badRequest('Choose a service provider');
  if (!o.categories.includes(role)) throw badRequest(`${o.name} does not offer ${categoryLabel(role)} services`);
  return o;
}

/** Invite a provider to a shipment. It gets access only after it accepts. */
export async function inviteParty(actor: Actor, shipmentId: string, input: { orgId: string; role: string; message?: string | null }, opts: { sourceQuoteId?: string; autoActive?: boolean } = {}) {
  return tx(async () => {
    const a = await getAccess(actor, shipmentId);
    requireExporter(a);
    if (['cancelled', 'closed', 'delivered'].includes(a.shipment.status)) throw conflict(`This shipment is ${a.shipment.status}`);
    const org = await providerOrg(input.orgId, input.role);
    const existing = await db()
      .select()
      .from(shipmentParties)
      .where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.orgId, input.orgId), eq(shipmentParties.role, input.role), inArray(shipmentParties.status, ['invited', 'active'])));
    if (existing[0]) {
      if (opts.autoActive && existing[0].status === 'invited') return acceptInternal(actor, existing[0].id);
      if (opts.autoActive) return existing[0];
      throw conflict(`${org.name} is already ${existing[0].status === 'active' ? 'on' : 'invited to'} this shipment as ${categoryLabel(input.role)}`);
    }
    const id = newId('pty');
    const [p] = await db()
      .insert(shipmentParties)
      .values({
        id,
        shipmentId,
        orgId: input.orgId,
        role: input.role,
        status: 'invited',
        permissions: defaultPartyPermissions(input.role as never),
        invitedBy: actor.userId,
        message: input.message ?? null,
        sourceQuoteId: opts.sourceQuoteId ?? null,
      })
      .returning();
    if (opts.autoActive) return acceptInternal(actor, p!.id);
    await publish({
      type: 'party.invited',
      actor,
      entity: 'party',
      entityId: id,
      shipmentId,
      summary: `Invited ${org.name} as ${categoryLabel(input.role)}`,
      data: { ref: a.shipment.ref, role: input.role },
      orgIds: [input.orgId],
      notify: [{ orgIds: [input.orgId], type: 'partner', title: `${actor.orgName} invited you to ${a.shipment.ref} as ${categoryLabel(input.role)}`, body: input.message ?? a.shipment.title, link: `/shipments/${shipmentId}` }],
    });
    return p!;
  });
}

/**
 * Activation: when a provider accepts an invitation, or when the exporter awards a quote the
 * provider submitted (the quote is the provider's acceptance – see DECISIONS.md D-03).
 */
async function acceptInternal(actor: Actor, partyId: string) {
  const [p] = await db().select().from(shipmentParties).where(eq(shipmentParties.id, partyId)).for('update');
  if (!p) throw notFound('Invitation');
  PartyStatus.assert(p.status as never, 'active');
  await db().update(shipmentParties).set({ status: 'active', joinedAt: new Date() }).where(eq(shipmentParties.id, p.id));
  await generateTasksForParty(actor, p.shipmentId, p.orgId, p.role);
  const [org] = await db().select().from(organizations).where(eq(organizations.id, p.orgId));
  const { getShipment } = await import('./repository');
  const s = (await getShipment(p.shipmentId))!;
  await postSystemMessage(p.shipmentId, `${org!.name} joined as ${categoryLabel(p.role)}`);
  await publish({
    type: 'party.joined',
    actor,
    entity: 'party',
    entityId: p.id,
    shipmentId: p.shipmentId,
    summary: `${org!.name} joined as ${categoryLabel(p.role)}`,
    data: { ref: s.ref, role: p.role, orgId: p.orgId },
    orgIds: [p.orgId],
    notify: [
      actor.orgId === p.orgId
        ? { orgIds: [s.exporterOrgId], type: 'partner', title: `${org!.name} accepted ${s.ref}`, link: `/shipments/${s.id}?tab=partners`, severity: 'success' }
        : { orgIds: [p.orgId], type: 'partner', title: `You were awarded ${s.ref} (${categoryLabel(p.role)})`, body: 'Your tasks are ready – please accept them.', link: `/shipments/${s.id}`, severity: 'success' },
    ],
  });
  return (await db().select().from(shipmentParties).where(eq(shipmentParties.id, p.id)))[0]!;
}

export async function respondToInvite(actor: Actor, partyId: string, accept: boolean, reason?: string | null) {
  return tx(async () => {
    const [p] = await db().select().from(shipmentParties).where(eq(shipmentParties.id, partyId));
    if (!p || p.orgId !== actor.orgId) throw notFound('Invitation');
    if (p.status !== 'invited') throw conflict(`This invitation is already ${p.status}`);
    if (accept) return acceptInternal(actor, partyId);
    PartyStatus.assert('invited', 'declined');
    await db().update(shipmentParties).set({ status: 'declined', endedAt: new Date(), endReason: reason ?? null }).where(eq(shipmentParties.id, partyId));
    const { getShipment } = await import('./repository');
    const s = (await getShipment(p.shipmentId))!;
    await publish({
      type: 'party.declined',
      actor,
      entity: 'party',
      entityId: p.id,
      shipmentId: p.shipmentId,
      summary: `${actor.orgName} declined the invitation${reason ? `: ${reason}` : ''}`,
      notify: [{ orgIds: [s.exporterOrgId], type: 'partner', title: `${actor.orgName} declined ${s.ref}`, body: reason ?? undefined, link: `/shipments/${s.id}?tab=partners`, severity: 'warning' }],
    });
    return { ok: true };
  });
}

/** End a partner's involvement: access is revoked immediately; their history stays in the record. */
async function endParty(actor: Actor, partyId: string, to: 'removed' | 'replaced', reason: string) {
  const [p] = await db().select().from(shipmentParties).where(eq(shipmentParties.id, partyId)).for('update');
  if (!p) throw notFound('Partner');
  const a = await getAccess(actor, p.shipmentId);
  requireExporter(a);
  if (p.role === 'exporter') throw badRequest('The exporter cannot be removed');
  PartyStatus.assert(p.status as never, p.status === 'invited' ? 'removed' : to);
  await db().update(shipmentParties).set({ status: p.status === 'invited' ? 'removed' : to, endedAt: new Date(), endReason: reason }).where(eq(shipmentParties.id, p.id));
  const stillOn = await db().select().from(shipmentParties).where(and(eq(shipmentParties.shipmentId, p.shipmentId), eq(shipmentParties.orgId, p.orgId), eq(shipmentParties.status, 'active')));
  const cancelled = await db()
    .update(tasks)
    .set({ status: 'cancelled', lastActivityAt: new Date() })
    .where(and(eq(tasks.shipmentId, p.shipmentId), eq(tasks.assigneeOrgId, p.orgId), eq(tasks.assigneeRole, p.role), inArray(tasks.status, OPEN_TASK)))
    .returning({ id: tasks.id });
  if (cancelled.length) await db().update(promises).set({ status: 'cancelled', resolvedAt: new Date() }).where(and(inArray(promises.taskId, cancelled.map((c) => c.id)), eq(promises.status, 'open')));
  return { party: p, shipment: a.shipment, stillOn: stillOn.length > 0, cancelledTasks: cancelled.length };
}

export async function removeParty(actor: Actor, partyId: string, reason: string) {
  return tx(async () => {
    const r = await endParty(actor, partyId, 'removed', reason);
    const [org] = await db().select().from(organizations).where(eq(organizations.id, r.party.orgId));
    await postSystemMessage(r.shipment.id, `${org!.name} was removed as ${categoryLabel(r.party.role)}`);
    await publish({
      type: 'party.removed',
      actor,
      entity: 'party',
      entityId: partyId,
      shipmentId: r.shipment.id,
      summary: `Removed ${org!.name} (${categoryLabel(r.party.role)}): ${reason}. ${r.cancelledTasks} open task(s) cancelled`,
      data: { ref: r.shipment.ref, role: r.party.role, orgId: r.party.orgId },
      orgIds: [r.party.orgId],
      notify: [{ orgIds: [r.party.orgId], type: 'partner', title: `You were removed from ${r.shipment.ref}`, body: reason, severity: 'warning' }],
    });
    return { ok: true };
  });
}

/** Replace a partner: old access revoked now, new provider invited (joins only on accepting). */
export async function replaceParty(actor: Actor, partyId: string, newOrgId: string, reason: string) {
  return tx(async () => {
    const [old] = await db().select().from(shipmentParties).where(eq(shipmentParties.id, partyId));
    if (!old) throw notFound('Partner');
    if (old.orgId === newOrgId) throw badRequest('Choose a different provider');
    await providerOrg(newOrgId, old.role);
    const r = await endParty(actor, partyId, 'replaced', reason);
    const created = await inviteParty(actor, r.shipment.id, { orgId: newOrgId, role: old.role, message: `Replacing the previous ${categoryLabel(old.role)}. ${reason}` });
    await db().update(shipmentParties).set({ replacedByPartyId: (created as { id: string }).id }).where(eq(shipmentParties.id, old.id));
    const names = await db().select({ id: organizations.id, name: organizations.name }).from(organizations).where(inArray(organizations.id, [old.orgId, newOrgId]));
    const n = (id: string) => names.find((x) => x.id === id)?.name ?? id;
    await postSystemMessage(r.shipment.id, `${n(old.orgId)} is being replaced by ${n(newOrgId)} as ${categoryLabel(old.role)}`);
    await publish({
      type: 'party.removed',
      actor,
      entity: 'party',
      entityId: partyId,
      shipmentId: r.shipment.id,
      summary: `Replacing ${n(old.orgId)} with ${n(newOrgId)} as ${categoryLabel(old.role)}: ${reason}`,
      data: { ref: r.shipment.ref, role: old.role, orgId: old.orgId, replacedBy: newOrgId },
      orgIds: [old.orgId],
      notify: [{ orgIds: [old.orgId], type: 'partner', title: `You were replaced on ${r.shipment.ref}`, body: reason, severity: 'warning' }],
    });
    return created;
  });
}

export async function setPartyPermissions(actor: Actor, partyId: string, perms: Partial<PartyPermissions>) {
  return tx(async () => {
    const [p] = await db().select().from(shipmentParties).where(eq(shipmentParties.id, partyId));
    if (!p) throw notFound('Partner');
    const a = await getAccess(actor, p.shipmentId);
    requireExporter(a);
    if (p.role === 'exporter') throw forbidden('The exporter always has full access');
    const next = { ...p.permissions, ...perms };
    await db().update(shipmentParties).set({ permissions: next }).where(eq(shipmentParties.id, p.id));
    const changes = Object.entries(perms).map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()} ${v ? 'granted' : 'revoked'}`).join(', ');
    await publish({ type: 'party.permissions_changed', actor, entity: 'party', entityId: p.id, shipmentId: p.shipmentId, summary: `Permissions for ${categoryLabel(p.role)}: ${changes}`, orgIds: [p.orgId] });
    return { ...p, permissions: next };
  });
}

export { acceptInternal as activateParty };
