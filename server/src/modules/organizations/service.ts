import { and, arrayContains, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { checkKyc, defaultPrefs, KycStatus, type FormatCheck } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { kycChecks, organizations, partnerInvites, reviews, shipmentParties, shipments, users } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { randomToken, sha256 } from '../../lib/crypto';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { toDirectoryEntry } from '../matching/engine';
import { createToken } from '../auth/repository';
import { emails, queueEmail } from '../notifications/mailer';

export interface DirectoryFilters {
  q?: string;
  category?: string;
  mode?: string;
  state?: string;
  port?: string;
  lane?: string;
  cargo?: string;
  verified?: boolean;
  available?: boolean;
  page?: number;
  pageSize?: number;
}

export async function searchDirectory(f: DirectoryFilters) {
  const conds = [eq(organizations.kind, 'provider'), isNull(organizations.deletedAt)];
  if (f.category) conds.push(arrayContains(organizations.categories, [f.category]));
  if (f.mode) conds.push(arrayContains(organizations.modes, [f.mode]));
  if (f.port) conds.push(arrayContains(organizations.ports, [f.port]));
  if (f.lane) conds.push(arrayContains(organizations.tradeLanes, [f.lane]));
  if (f.cargo) conds.push(arrayContains(organizations.cargoTypes, [f.cargo]));
  if (f.state) conds.push(or(eq(organizations.state, f.state), arrayContains(organizations.statesCovered, [f.state]))!);
  if (f.verified) conds.push(eq(organizations.kycStatus, 'approved'));
  if (f.available) conds.push(inArray(organizations.capacityStatus, ['available', 'limited']));
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, '')}%`;
    conds.push(or(ilike(organizations.name, like), ilike(organizations.description, like), ilike(organizations.city, like))!);
  }
  const pageSize = Math.min(f.pageSize ?? 24, 100);
  const page = Math.max(1, f.page ?? 1);
  const where = and(...conds);
  const [{ total }] = (await db().select({ total: sql<number>`count(*)::int` }).from(organizations).where(where)) as [{ total: number }];
  const rows = await db()
    .select()
    .from(organizations)
    .where(where)
    .orderBy(desc(sql`case when ${organizations.kycStatus} = 'approved' then 1 else 0 end`), desc(organizations.ratingAvg), asc(organizations.name))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return { total, page, pageSize, items: rows.map(toDirectoryEntry) };
}

export async function providerProfile(id: string) {
  const [o] = await db().select().from(organizations).where(and(eq(organizations.id, id), isNull(organizations.deletedAt)));
  if (!o || o.kind === 'platform') throw notFound('Company');
  const revs = await db()
    .select({ r: reviews, fromName: organizations.name, ref: shipments.ref, mode: shipments.mode, destCountry: shipments.destCountry })
    .from(reviews)
    .innerJoin(organizations, eq(organizations.id, reviews.fromOrgId))
    .innerJoin(shipments, eq(shipments.id, reviews.shipmentId))
    .where(eq(reviews.toOrgId, id))
    .orderBy(desc(reviews.createdAt))
    .limit(30);
  const checks = await db().select().from(kycChecks).where(eq(kycChecks.orgId, id)).orderBy(desc(kycChecks.checkedAt));
  const latest = new Map<string, (typeof checks)[number]>();
  for (const c of checks) if (!latest.has(c.field)) latest.set(c.field, c);
  return {
    ...toDirectoryEntry(o),
    contactEmail: o.contactEmail,
    phone: o.phone,
    kycReviewedAt: o.kycReviewedAt,
    // which identifiers were checked and *how* – never the numbers themselves
    verification: [...latest.values()].map((c) => ({ field: c.field, ok: c.ok, method: c.method, checkedAt: c.checkedAt })),
    reviews: revs.map((x) => ({ id: x.r.id, rating: x.r.rating, onTime: x.r.onTime, comment: x.r.comment, createdAt: x.r.createdAt, fromOrgName: x.fromName, shipmentRef: x.ref, mode: x.mode, destCountry: x.destCountry })),
  };
}

export async function myOrg(actor: Actor) {
  const [o] = await db().select().from(organizations).where(eq(organizations.id, actor.orgId!));
  if (!o) throw notFound('Company');
  const checks = await db().select().from(kycChecks).where(eq(kycChecks.orgId, o.id)).orderBy(desc(kycChecks.checkedAt)).limit(20);
  return { ...o, kycChecks: checks };
}

export async function updateMyOrg(actor: Actor, patch: Record<string, unknown>) {
  if (actor.orgRole !== 'owner' && actor.orgRole !== 'admin') throw forbidden('Only owners and admins can edit the company profile');
  if (actor.orgKind !== 'provider') for (const k of ['categories', 'modes', 'ports', 'statesCovered', 'tradeLanes', 'cargoTypes', 'capacityStatus', 'fleetSize', 'warehouseSqft']) delete patch[k];
  if (Array.isArray(patch.categories) && patch.categories.length === 0) throw badRequest('Keep at least one service');
  await db().update(organizations).set({ ...patch, updatedAt: new Date() }).where(eq(organizations.id, actor.orgId!));
  await publish({ type: 'org.updated', actor, entity: 'organization', entityId: actor.orgId!, summary: `Updated company profile (${Object.keys(patch).join(', ')})` });
  return myOrg(actor);
}

/**
 * KYC submission: run format checks, store how each identifier was checked, and queue the
 * company for an admin who compares the details with uploaded registration documents.
 * No government API is called, so nothing here is labelled "government verified".
 */
export async function submitKyc(actor: Actor, input: { gstin?: string | null; pan?: string | null; iec?: string | null; chaLicence?: string | null }) {
  if (actor.orgRole !== 'owner' && actor.orgRole !== 'admin') throw forbidden('Only owners and admins can submit verification details');
  return tx(async () => {
    const [o] = await db().select().from(organizations).where(eq(organizations.id, actor.orgId!)).for('update');
    const checks: FormatCheck[] = checkKyc(input);
    if (!input.pan) throw badRequest('PAN is required');
    if (actor.orgKind === 'exporter' && !input.iec) throw badRequest('IEC is required for exporters');
    if (o!.categories.includes('customs_broker') && !input.chaLicence) throw badRequest('Customs broker licence number is required for customs brokers');
    const failed = checks.filter((c) => !c.ok);
    if (failed.length) throw badRequest(failed[0]!.message, { fields: Object.fromEntries(failed.map((f) => [f.field === 'cha_licence' ? 'chaLicence' : f.field, f.message])) });
    if (o!.kycStatus !== 'pending') KycStatus.assert(o!.kycStatus as never, 'pending');
    await db()
      .update(organizations)
      .set({ gstin: input.gstin?.toUpperCase() ?? null, pan: input.pan?.toUpperCase() ?? null, iec: input.iec?.toUpperCase() ?? null, chaLicence: input.chaLicence ?? null, kycStatus: 'pending', kycNote: null, updatedAt: new Date() })
      .where(eq(organizations.id, o!.id));
    if (checks.length) await db().insert(kycChecks).values(checks.map((c) => ({ id: newId('kyc'), orgId: o!.id, field: c.field, value: c.value, method: 'format', ok: c.ok, message: c.message })));
    const admins = await db().select({ id: organizations.id }).from(organizations).where(eq(organizations.kind, 'platform'));
    await publish({
      type: 'org.kyc_submitted',
      actor,
      entity: 'organization',
      entityId: o!.id,
      summary: 'Submitted business details for review',
      notify: [{ orgIds: admins.map((a) => a.id), type: 'account', title: `${o!.name} submitted business details for review`, link: '/admin?tab=verification' }],
    });
    return { status: 'pending', checks };
  });
}

export async function team(actor: Actor) {
  return db()
    .select({ id: users.id, name: users.name, email: users.email, role: users.role, status: users.status, lastLoginAt: users.lastLoginAt, mfaEnabled: users.mfaEnabled })
    .from(users)
    .where(and(eq(users.orgId, actor.orgId!), sql`${users.status} <> 'deleted'`))
    .orderBy(asc(users.createdAt));
}

export async function inviteMember(actor: Actor, input: { email: string; name?: string; role: string }) {
  if (actor.orgRole !== 'owner' && actor.orgRole !== 'admin') throw forbidden('Only owners and admins can invite team members');
  const [existing] = await db().select().from(users).where(eq(users.email, input.email));
  if (existing) throw conflict(existing.orgId === actor.orgId ? 'This person is already on your team' : 'This email already belongs to another Softlink company');
  return tx(async () => {
    const id = newId('usr');
    await db().insert(users).values({ id, orgId: actor.orgId!, email: input.email, name: input.name || input.email.split('@')[0]!, role: input.role, status: 'invited', notificationPrefs: defaultPrefs() });
    const token = await createToken('invite', id, 7 * 24 * 60);
    const m = emails.invite(actor.orgName, actor.userName, token);
    await queueEmail(input.email, m.subject, m.body, id);
    await publish({ type: 'team.invited', actor, entity: 'user', entityId: id, summary: `Invited ${input.email} as ${input.role}` });
    return { id, email: input.email, status: 'invited' };
  });
}

export async function updateMember(actor: Actor, userId: string, patch: { role?: string; status?: 'active' | 'disabled' }) {
  if (actor.orgRole !== 'owner' && actor.orgRole !== 'admin') throw forbidden('Only owners and admins can change team members');
  const [u] = await db().select().from(users).where(and(eq(users.id, userId), eq(users.orgId, actor.orgId!)));
  if (!u) throw notFound('Team member');
  if (u.role === 'owner' && actor.orgRole !== 'owner') throw forbidden('Only the owner can change the owner');
  if (u.id === actor.userId && patch.status === 'disabled') throw badRequest('You cannot disable yourself');
  if (patch.role === 'owner') throw badRequest('Ownership transfer is not supported yet – contact support');
  await db().update(users).set({ ...patch, updatedAt: new Date() }).where(eq(users.id, userId));
  if (patch.status === 'disabled') {
    const { revokeAllForUser } = await import('../auth/repository');
    await revokeAllForUser(userId);
  }
  await publish({ type: 'team.updated', actor, entity: 'user', entityId: userId, summary: `Updated ${u.email}: ${JSON.stringify(patch)}` });
  return { ok: true };
}

export async function invitePartner(actor: Actor, input: { email: string; companyName: string; category: string; message?: string | null; shipmentId?: string | null }) {
  const [existing] = await db().select({ orgId: users.orgId }).from(users).where(eq(users.email, input.email));
  if (existing) throw conflict('This company is already on Softlink – find it in the directory and invite it to your shipment');
  const token = randomToken();
  await db().insert(partnerInvites).values({
    id: newId('pin'),
    fromOrgId: actor.orgId!,
    email: input.email,
    companyName: input.companyName,
    category: input.category,
    message: input.message ?? null,
    shipmentId: input.shipmentId ?? null,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 30 * 86400_000),
  });
  const m = emails.partnerInvite(actor.orgName, input.companyName, token, input.message);
  await queueEmail(input.email, m.subject, m.body, null);
  await publish({ type: 'partner.invited_external', actor, entity: 'partner_invite', entityId: input.email, summary: `Invited ${input.companyName} (${input.email}) to join Softlink` });
  return { ok: true };
}

/** Partners this exporter has worked with on shipments (for quick re-invites). */
export async function myPartners(actor: Actor) {
  const rows = await db()
    .select({ orgId: shipmentParties.orgId, role: shipmentParties.role, n: sql<number>`count(distinct ${shipmentParties.shipmentId})::int` })
    .from(shipmentParties)
    .innerJoin(shipments, eq(shipments.id, shipmentParties.shipmentId))
    .where(and(eq(shipments.exporterOrgId, actor.orgId!), sql`${shipmentParties.role} <> 'exporter'`, inArray(shipmentParties.status, ['active', 'replaced', 'removed'])))
    .groupBy(shipmentParties.orgId, shipmentParties.role);
  if (!rows.length) return [];
  const orgs = await db().select().from(organizations).where(inArray(organizations.id, [...new Set(rows.map((r) => r.orgId))]));
  return orgs.map((o) => ({ ...toDirectoryEntry(o), roles: rows.filter((r) => r.orgId === o.id).map((r) => r.role), shipments: rows.filter((r) => r.orgId === o.id).reduce((a, r) => a + r.n, 0) }));
}

/** Ratings only from completed (delivered/closed) shipments where the provider was an active partner. */
export async function rateProvider(actor: Actor, shipmentId: string, input: { orgId: string; rating: number; onTime: boolean; comment?: string | null }) {
  return tx(async () => {
    const [s] = await db().select().from(shipments).where(eq(shipments.id, shipmentId));
    if (!s || s.exporterOrgId !== actor.orgId) throw notFound('Shipment');
    if (!['delivered', 'closed'].includes(s.status)) throw conflict('You can rate partners once the shipment is delivered');
    const [p] = await db()
      .select()
      .from(shipmentParties)
      .where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.orgId, input.orgId), eq(shipmentParties.status, 'active')));
    if (!p || p.role === 'exporter') throw badRequest('You can only rate partners who completed this shipment with you');
    const inserted = await db()
      .insert(reviews)
      .values({ id: newId('rev'), shipmentId, fromOrgId: actor.orgId!, toOrgId: input.orgId, rating: input.rating, onTime: input.onTime, comment: input.comment ?? null, createdBy: actor.userId! })
      .onConflictDoNothing()
      .returning();
    if (!inserted.length) throw conflict('You already rated this partner for this shipment');
    await recomputeRating(input.orgId);
    await publish({ type: 'review.created', actor, entity: 'organization', entityId: input.orgId, shipmentId, summary: `Rated partner ${input.rating}★${input.onTime ? ', on time' : ', late'}`, orgIds: [input.orgId] });
    return inserted[0]!;
  });
}

export async function recomputeRating(orgId: string) {
  const [agg] = await db()
    .select({ avg: sql<number>`coalesce(avg(${reviews.rating}), 0)::float`, n: sql<number>`count(*)::int`, onTime: sql<number>`avg(case when ${reviews.onTime} then 1.0 else 0.0 end)::float` })
    .from(reviews)
    .where(eq(reviews.toOrgId, orgId));
  await db()
    .update(organizations)
    .set({ ratingAvg: Math.round((agg?.avg ?? 0) * 100) / 100, ratingCount: agg?.n ?? 0, onTimeRate: agg?.n ? agg.onTime : null })
    .where(eq(organizations.id, orgId));
}

export async function shipmentRatings(actor: Actor, shipmentId: string) {
  return db().select().from(reviews).where(and(eq(reviews.shipmentId, shipmentId), eq(reviews.fromOrgId, actor.orgId!)));
}
