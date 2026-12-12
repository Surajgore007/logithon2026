import { and, desc, eq, ilike, inArray, lt, or, sql } from 'drizzle-orm';
import { DisputeStatus, KycStatus, checkKyc, type KycStatus as KStatus } from '@softlink/shared';
import { db, tx } from '../../db/client';
import {
  auditLog, dataRequests, disputes, jobs, kycChecks, organizations, outbox, sessions, users, webhookDeliveries, webhooks,
} from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { retryJob } from '../../platform/queue';
import { retryDelivery } from '../integrations/webhooks';
import { orgNames } from '../shipments/repository';

/**
 * Platform administration. Admins review KYC, manage users and companies, handle disputes and
 * watch jobs/webhooks. They do NOT get access to shipment workspaces (tenant data stays with the
 * companies on the shipment) – see DECISIONS.md (D-17).
 */

export async function overview() {
  const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  return {
    kycPending: await count(db().select({ n: sql<number>`count(*)::int` }).from(organizations).where(eq(organizations.kycStatus, 'pending'))),
    openDisputes: await count(db().select({ n: sql<number>`count(*)::int` }).from(disputes).where(inArray(disputes.status, ['open', 'under_review']))),
    deadJobs: await count(db().select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.status, 'dead'))),
    failedWebhooks: await count(db().select({ n: sql<number>`count(*)::int` }).from(webhookDeliveries).where(inArray(webhookDeliveries.status, ['failed', 'dead']))),
    pendingDataRequests: await count(db().select({ n: sql<number>`count(*)::int` }).from(dataRequests).where(eq(dataRequests.status, 'pending'))),
    companies: await count(db().select({ n: sql<number>`count(*)::int` }).from(organizations)),
    users: await count(db().select({ n: sql<number>`count(*)::int` }).from(users)),
  };
}

// ── verification queue ──
export async function kycQueue(status: string = 'pending') {
  const orgs = await db().select().from(organizations).where(eq(organizations.kycStatus, status)).orderBy(desc(organizations.updatedAt)).limit(200);
  const checks = orgs.length ? await db().select().from(kycChecks).where(inArray(kycChecks.orgId, orgs.map((o) => o.id))).orderBy(desc(kycChecks.checkedAt)) : [];
  return orgs.map((o) => ({
    id: o.id, name: o.name, kind: o.kind, city: o.city, state: o.state, categories: o.categories,
    gstin: o.gstin, pan: o.pan, iec: o.iec, chaLicence: o.chaLicence, kycStatus: o.kycStatus, kycNote: o.kycNote, updatedAt: o.updatedAt, isDemo: o.isDemo,
    // re-run the format checks so the reviewer sees the current result, not a stale one
    formatChecks: checkKyc({ gstin: o.gstin, pan: o.pan, iec: o.iec, chaLicence: o.chaLicence }),
    history: checks.filter((c) => c.orgId === o.id).slice(0, 10),
  }));
}

export async function decideKyc(admin: Actor, orgId: string, decision: 'approved' | 'rejected', note?: string | null) {
  return tx(async () => {
    const [o] = await db().select().from(organizations).where(eq(organizations.id, orgId)).for('update');
    if (!o) throw notFound('Company');
    KycStatus.assert(o.kycStatus as KStatus, decision);
    if (decision === 'rejected' && !note) throw badRequest('Tell the company what to fix');
    await db().update(organizations).set({ kycStatus: decision, kycNote: note ?? null, kycReviewedAt: new Date(), kycReviewedBy: admin.userId, updatedAt: new Date() }).where(eq(organizations.id, orgId));
    // Record the manual review as its own check: method says a person reviewed, not a government API.
    await db().insert(kycChecks).values({ id: newId('kyc'), orgId, field: 'review', value: decision, method: 'manual_document', ok: decision === 'approved', message: note ?? (decision === 'approved' ? 'Reviewed by Softlink admin' : 'Rejected') });
    await publish({
      type: 'kyc.decided',
      actor: admin,
      entity: 'organization',
      entityId: orgId,
      summary: `KYC ${decision} for ${o.name}${note ? `: ${note}` : ''}`,
      notify: [{ orgIds: [orgId], type: 'account', title: decision === 'approved' ? 'Your company details were reviewed and approved' : 'Your company verification needs changes', body: note ?? undefined, link: '/settings/company', severity: decision === 'approved' ? 'success' : 'warning' }],
    });
    return { ok: true };
  });
}

// ── companies and users ──
export async function listCompanies(f: { q?: string; kind?: string }) {
  const where = [f.kind ? eq(organizations.kind, f.kind) : undefined, f.q ? or(ilike(organizations.name, `%${f.q}%`), ilike(organizations.city, `%${f.q}%`)) : undefined].filter(Boolean);
  const rows = await db().select().from(organizations).where(where.length ? and(...where) : undefined).orderBy(organizations.name).limit(300);
  return rows.map((o) => ({ id: o.id, name: o.name, kind: o.kind, city: o.city, categories: o.categories, kycStatus: o.kycStatus, ratingAvg: o.ratingAvg, ratingCount: o.ratingCount, completedJobs: o.completedJobs, isDemo: o.isDemo, suspended: !!o.deletedAt, createdAt: o.createdAt }));
}

export async function setCompanySuspended(admin: Actor, orgId: string, suspended: boolean, reason: string) {
  const [o] = await db().select().from(organizations).where(eq(organizations.id, orgId));
  if (!o) throw notFound('Company');
  if (o.kind === 'platform') throw forbidden('The platform company cannot be suspended');
  await tx(async () => {
    await db().update(organizations).set({ deletedAt: suspended ? new Date() : null, updatedAt: new Date() }).where(eq(organizations.id, orgId));
    if (suspended) {
      const us = await db().select({ id: users.id }).from(users).where(eq(users.orgId, orgId));
      if (us.length) await db().update(sessions).set({ revokedAt: new Date() }).where(inArray(sessions.userId, us.map((u) => u.id)));
    }
    await publish({ type: suspended ? 'org.suspended' : 'org.reinstated', actor: admin, entity: 'organization', entityId: orgId, summary: `${suspended ? 'Suspended' : 'Reinstated'} ${o.name}: ${reason}` });
  });
  return { ok: true };
}

export async function listUsers(f: { q?: string }) {
  const rows = await db()
    .select({ u: users, orgName: organizations.name, orgKind: organizations.kind })
    .from(users)
    .innerJoin(organizations, eq(organizations.id, users.orgId))
    .where(f.q ? or(ilike(users.email, `%${f.q}%`), ilike(users.name, `%${f.q}%`), ilike(organizations.name, `%${f.q}%`)) : undefined)
    .orderBy(desc(users.createdAt))
    .limit(300);
  return rows.map(({ u, orgName, orgKind }) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, orgId: u.orgId, orgName, orgKind, mfaEnabled: u.mfaEnabled, emailVerified: !!u.emailVerifiedAt, lockedUntil: u.lockedUntil, lastLoginAt: u.lastLoginAt, isDemo: u.isDemo }));
}

export async function setUserStatus(admin: Actor, userId: string, status: 'active' | 'disabled') {
  if (userId === admin.userId) throw badRequest('You cannot disable yourself');
  const [u] = await db().select().from(users).where(eq(users.id, userId));
  if (!u) throw notFound('User');
  await tx(async () => {
    await db().update(users).set({ status, failedLogins: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(users.id, userId));
    if (status === 'disabled') await db().update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, userId));
    await publish({ type: 'user.status', actor: admin, entity: 'user', entityId: userId, summary: `${status === 'disabled' ? 'Disabled' : 'Re-enabled'} ${u.email}` });
  });
  return { ok: true };
}

// ── disputes ──
export async function raiseDispute(actor: Actor, input: { againstOrgId: string; shipmentId?: string | null; subject: string; description: string }) {
  if (input.againstOrgId === actor.orgId) throw badRequest('Choose another company');
  const [o] = await db().select({ id: organizations.id }).from(organizations).where(eq(organizations.id, input.againstOrgId));
  if (!o) throw notFound('Company');
  const [d] = await db().insert(disputes).values({ id: newId('dsp'), shipmentId: input.shipmentId ?? null, raisedByOrgId: actor.orgId!, againstOrgId: input.againstOrgId, subject: input.subject, description: input.description }).returning();
  await publish({ type: 'dispute.raised', actor, entity: 'dispute', entityId: d!.id, summary: `Dispute raised: ${input.subject}`, notify: [{ orgIds: [input.againstOrgId], type: 'account', title: `${actor.orgName} raised a dispute: ${input.subject}`, link: '/settings/disputes', severity: 'warning' }] });
  return d!;
}

export async function myDisputes(actor: Actor) {
  const rows = await db().select().from(disputes).where(or(eq(disputes.raisedByOrgId, actor.orgId!), eq(disputes.againstOrgId, actor.orgId!))).orderBy(desc(disputes.createdAt));
  const names = await orgNames(rows.flatMap((r) => [r.raisedByOrgId, r.againstOrgId]));
  return rows.map((r) => ({ ...r, raisedByName: names.get(r.raisedByOrgId), againstName: names.get(r.againstOrgId) }));
}

export async function listDisputes(status?: string) {
  const rows = await db().select().from(disputes).where(status ? eq(disputes.status, status) : undefined).orderBy(desc(disputes.createdAt)).limit(200);
  const names = await orgNames(rows.flatMap((r) => [r.raisedByOrgId, r.againstOrgId]));
  return rows.map((r) => ({ ...r, raisedByName: names.get(r.raisedByOrgId), againstName: names.get(r.againstOrgId) }));
}

export async function decideDispute(admin: Actor, id: string, to: 'under_review' | 'resolved' | 'rejected', resolution?: string | null) {
  return tx(async () => {
    const [d] = await db().select().from(disputes).where(eq(disputes.id, id)).for('update');
    if (!d) throw notFound('Dispute');
    DisputeStatus.assert(d.status as never, to);
    if (to !== 'under_review' && !resolution) throw badRequest('Write the outcome for both companies');
    await db().update(disputes).set({ status: to, resolution: resolution ?? d.resolution, handledBy: admin.userId, updatedAt: new Date() }).where(eq(disputes.id, id));
    await publish({ type: 'dispute.updated', actor: admin, entity: 'dispute', entityId: id, summary: `Dispute "${d.subject}" → ${to}`, notify: [{ orgIds: [d.raisedByOrgId, d.againstOrgId], type: 'account', title: `Dispute "${d.subject}": ${to.replace('_', ' ')}`, body: resolution ?? undefined, link: '/settings/disputes' }] });
    return { ok: true };
  });
}

// ── audit, jobs, webhooks, outbox ──
export async function auditTrail(f: { q?: string; orgId?: string; before?: string; limit?: number }) {
  const where = [
    f.orgId ? eq(auditLog.actorOrgId, f.orgId) : undefined,
    f.q ? or(ilike(auditLog.summary, `%${f.q}%`), ilike(auditLog.action, `%${f.q}%`)) : undefined,
    f.before ? lt(auditLog.at, new Date(f.before)) : undefined,
  ].filter(Boolean);
  return db().select().from(auditLog).where(where.length ? and(...where) : undefined).orderBy(desc(auditLog.at)).limit(Math.min(f.limit ?? 100, 500));
}

export async function listJobs(status?: string) {
  return db()
    .select({ id: jobs.id, type: jobs.type, status: jobs.status, attempts: jobs.attempts, maxAttempts: jobs.maxAttempts, runAt: jobs.runAt, lastError: jobs.lastError, createdAt: jobs.createdAt, finishedAt: jobs.finishedAt })
    .from(jobs)
    .where(status ? eq(jobs.status, status) : inArray(jobs.status, ['failed', 'dead', 'queued', 'running']))
    .orderBy(desc(jobs.createdAt))
    .limit(200);
}

export async function retryDeadJob(admin: Actor, id: string) {
  const [j] = await db().select().from(jobs).where(eq(jobs.id, id));
  if (!j) throw notFound('Job');
  if (j.status !== 'dead' && j.status !== 'failed') throw conflict('Only failed jobs can be retried');
  await retryJob(id);
  await publish({ type: 'job.retried', actor: admin, entity: 'job', entityId: id, summary: `Retried job ${j.type}` });
  return { ok: true };
}

export async function failedWebhooks() {
  return db()
    .select({ id: webhookDeliveries.id, event: webhookDeliveries.event, status: webhookDeliveries.status, attempts: webhookDeliveries.attempts, error: webhookDeliveries.error, responseStatus: webhookDeliveries.responseStatus, createdAt: webhookDeliveries.createdAt, url: webhooks.url, orgId: webhooks.orgId, active: webhooks.active })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(inArray(webhookDeliveries.status, ['failed', 'dead']))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(200);
}

export const retryWebhook = (id: string) => retryDelivery(null, id);

export async function devOutbox(limit = 100) {
  return db().select().from(outbox).orderBy(desc(outbox.createdAt)).limit(limit);
}

export async function listDataRequests() {
  const rows = await db().select({ r: dataRequests, email: users.email, name: users.name }).from(dataRequests).innerJoin(users, eq(users.id, dataRequests.userId)).orderBy(desc(dataRequests.createdAt)).limit(200);
  return rows.map(({ r, email, name }) => ({ ...r, email, name }));
}
