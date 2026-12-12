import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import {
  QuoteStatus, RequestStatus, categoryLabel, laneForCountry, type QuoteCreateInput, type RequestCreateInput,
} from '@softlink/shared';
import { db, tx } from '../../db/client';
import { organizations, quoteItems, quotes, requestInvites, serviceRequests, shipments } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { newId, nextRequestRef } from '../../lib/ids';
import { publish } from '../../platform/events';
import { matchProviders } from '../matching/engine';
import { getAccess, requireExporter } from '../shipments/access';
import { inviteParty } from '../shipments/parties';

type RequestRow = typeof serviceRequests.$inferSelect;
type QuoteRow = typeof quotes.$inferSelect;

export async function createRequest(actor: Actor, input: RequestCreateInput, opts: { teamPlanId?: string; isDemo?: boolean } = {}) {
  if (actor.orgKind !== 'exporter') throw forbidden('Only exporters can request services');
  if (new Date(input.quoteDeadline).getTime() < Date.now() + 30 * 60_000) throw badRequest('Give providers at least 30 minutes to quote');
  return tx(async () => {
    const values = { ...input };
    if (input.shipmentId) {
      const a = await getAccess(actor, input.shipmentId);
      requireExporter(a);
      const s = a.shipment;
      // the Master Shipment Profile fills anything the request leaves blank – entered once, reused
      Object.assign(values, {
        mode: values.mode ?? s.mode,
        cargoType: values.cargoType !== 'general' ? values.cargoType : s.cargoType,
        commodity: values.commodity ?? s.commodity,
        originCity: values.originCity ?? s.originCity,
        originState: values.originState ?? s.originState,
        originPort: values.originPort ?? s.originPort,
        destCountry: values.destCountry ?? s.destCountry,
        destPort: values.destPort ?? s.destPort,
        incoterm: values.incoterm ?? s.incoterm,
        grossWeightKg: values.grossWeightKg ?? s.grossWeightKg,
        volumeCbm: values.volumeCbm ?? s.volumeCbm,
        packages: values.packages ?? s.packages,
        containers: values.containers.length ? values.containers : s.containers,
        hazardous: values.hazardous || s.hazardous,
        cargoReadyDate: values.cargoReadyDate ?? s.cargoReadyDate?.toISOString() ?? null,
      });
    }
    const id = newId('req');
    const ref = await nextRequestRef();
    const [r] = await db()
      .insert(serviceRequests)
      .values({
        id,
        ref,
        exporterOrgId: actor.orgId!,
        shipmentId: values.shipmentId ?? null,
        teamPlanId: opts.teamPlanId ?? null,
        category: values.category,
        title: values.title,
        details: values.details ?? null,
        mode: values.mode ?? null,
        cargoType: values.cargoType,
        commodity: values.commodity ?? null,
        originCity: values.originCity ?? null,
        originState: values.originState ?? null,
        originPort: values.originPort ?? null,
        destCountry: values.destCountry ?? null,
        destPort: values.destPort ?? null,
        tradeLane: laneForCountry(values.destCountry),
        incoterm: values.incoterm ?? null,
        grossWeightKg: values.grossWeightKg ?? null,
        volumeCbm: values.volumeCbm ?? null,
        packages: values.packages ?? null,
        containers: values.containers,
        hazardous: values.hazardous,
        cargoReadyDate: values.cargoReadyDate ? new Date(values.cargoReadyDate) : null,
        quoteDeadline: new Date(values.quoteDeadline),
        visibility: values.visibility,
        createdBy: actor.userId!,
        isDemo: !!opts.isDemo,
      })
      .returning();
    let inviteIds = [...new Set(values.inviteOrgIds)];
    const match = await matchProviders(
      { category: values.category, mode: values.mode ?? null, originCity: values.originCity ?? null, originPort: values.originPort ?? null, destCountry: values.destCountry ?? null, cargoType: values.cargoType, limit: 20 },
      actor.orgId,
    );
    if (!inviteIds.length && values.visibility === 'open') inviteIds = match.results.slice(0, 5).map((m) => m.provider.id);
    if (!inviteIds.length) throw badRequest('Invite at least one provider, or open the request to all matching providers');
    await addInvites(r!, inviteIds, match.results);
    await publish({
      type: 'request.created',
      actor,
      entity: 'request',
      entityId: id,
      shipmentId: r!.shipmentId,
      summary: `Requested ${categoryLabel(values.category)} quotes: ${values.title} (${ref})`,
      data: { ref, category: values.category, destCountry: values.destCountry ?? null, quoteDeadline: values.quoteDeadline },
      orgIds: inviteIds,
      notify: [{ orgIds: inviteIds, type: 'rfq', title: `${actor.orgName} requests a quote: ${values.title}`, body: `${categoryLabel(values.category)} · reply by ${new Date(values.quoteDeadline).toUTCString().slice(0, 22)}`, link: `/requests/${id}` }],
    });
    return r!;
  });
}

async function addInvites(r: RequestRow, orgIds: string[], scored: Awaited<ReturnType<typeof matchProviders>>['results']) {
  if (!orgIds.length) return;
  const orgs = await db().select().from(organizations).where(inArray(organizations.id, orgIds));
  for (const id of orgIds) {
    const o = orgs.find((x) => x.id === id);
    if (!o || o.kind !== 'provider') throw badRequest('You can only invite service providers');
    if (!o.categories.includes(r.category)) throw badRequest(`${o.name} does not offer ${categoryLabel(r.category)}`);
  }
  await db()
    .insert(requestInvites)
    .values(orgIds.map((orgId) => { const m = scored.find((x) => x.provider.id === orgId); return { requestId: r.id, orgId, matchScore: m?.score ?? null, matchReasons: m?.reasons.slice(0, 4) ?? null }; }))
    .onConflictDoNothing();
}

export async function inviteMore(actor: Actor, requestId: string, orgIds: string[]) {
  return tx(async () => {
    const r = await loadOwned(actor, requestId);
    if (r.status !== 'open') throw conflict('This request is no longer open');
    const match = await matchProviders({ category: r.category as never, mode: r.mode as never, originCity: r.originCity, originPort: r.originPort, destCountry: r.destCountry, cargoType: r.cargoType as never, limit: 50 }, actor.orgId);
    await addInvites(r, orgIds, match.results);
    await publish({
      type: 'request.invited',
      actor,
      entity: 'request',
      entityId: r.id,
      summary: `Invited ${orgIds.length} more provider(s) to ${r.ref}`,
      orgIds,
      notify: [{ orgIds, type: 'rfq', title: `${actor.orgName} requests a quote: ${r.title}`, link: `/requests/${r.id}` }],
    });
    return { ok: true };
  });
}

async function loadOwned(actor: Actor, id: string) {
  const [r] = await db().select().from(serviceRequests).where(eq(serviceRequests.id, id));
  if (!r || r.exporterOrgId !== actor.orgId) throw notFound('Request');
  return r;
}

/** A provider sees a request if invited, or if it is open to its category. */
async function providerCanSee(actor: Actor, r: RequestRow) {
  const [inv] = await db().select().from(requestInvites).where(and(eq(requestInvites.requestId, r.id), eq(requestInvites.orgId, actor.orgId!)));
  if (inv) return inv;
  if (r.visibility === 'open' && r.status === 'open') {
    const [o] = await db().select({ categories: organizations.categories }).from(organizations).where(eq(organizations.id, actor.orgId!));
    if (o?.categories.includes(r.category)) return null;
  }
  throw notFound('Request');
}

export async function listRequests(actor: Actor, f: { status?: string } = {}) {
  if (actor.orgKind === 'exporter') {
    const rows = await db()
      .select()
      .from(serviceRequests)
      .where(and(eq(serviceRequests.exporterOrgId, actor.orgId!), f.status ? eq(serviceRequests.status, f.status) : undefined))
      .orderBy(desc(serviceRequests.createdAt))
      .limit(200);
    if (!rows.length) return [];
    const counts = await db()
      .select({ requestId: quotes.requestId, n: sql<number>`count(*)::int` })
      .from(quotes)
      .where(and(inArray(quotes.requestId, rows.map((r) => r.id)), eq(quotes.status, 'submitted')))
      .groupBy(quotes.requestId);
    const inv = await db()
      .select({ requestId: requestInvites.requestId, n: sql<number>`count(*)::int` })
      .from(requestInvites)
      .where(inArray(requestInvites.requestId, rows.map((r) => r.id)))
      .groupBy(requestInvites.requestId);
    return rows.map((r) => ({ ...r, quoteCount: counts.find((c) => c.requestId === r.id)?.n ?? 0, invitedCount: inv.find((c) => c.requestId === r.id)?.n ?? 0 }));
  }
  const [o] = await db().select({ categories: organizations.categories }).from(organizations).where(eq(organizations.id, actor.orgId!));
  const invited = await db().select().from(requestInvites).where(eq(requestInvites.orgId, actor.orgId!));
  const rows = await db()
    .select({ r: serviceRequests, exporterName: organizations.name })
    .from(serviceRequests)
    .innerJoin(organizations, eq(organizations.id, serviceRequests.exporterOrgId))
    .where(
      and(
        or(
          invited.length ? inArray(serviceRequests.id, invited.map((i) => i.requestId)) : sql`false`,
          and(eq(serviceRequests.visibility, 'open'), eq(serviceRequests.status, 'open'), o?.categories.length ? inArray(serviceRequests.category, o.categories) : sql`false`),
        ),
        f.status ? eq(serviceRequests.status, f.status) : undefined,
      ),
    )
    .orderBy(desc(serviceRequests.createdAt))
    .limit(200);
  const mine = rows.length
    ? await db().select().from(quotes).where(and(inArray(quotes.requestId, rows.map((x) => x.r.id)), eq(quotes.providerOrgId, actor.orgId!))).orderBy(desc(quotes.version))
    : [];
  return rows.map(({ r, exporterName }) => {
    const inv = invited.find((i) => i.requestId === r.id);
    const latest = mine.find((q) => q.requestId === r.id);
    return { ...r, exporterName, invite: inv ? { status: inv.status, matchScore: inv.matchScore } : null, myQuote: latest ? { id: latest.id, status: latest.status, totalMinor: latest.totalMinor, currency: latest.currency, version: latest.version } : null };
  });
}

async function hydrateQuotes(rows: QuoteRow[]) {
  if (!rows.length) return [];
  const items = await db().select().from(quoteItems).where(inArray(quoteItems.quoteId, rows.map((q) => q.id))).orderBy(asc(quoteItems.seq));
  const orgs = await db().select().from(organizations).where(inArray(organizations.id, [...new Set(rows.map((q) => q.providerOrgId))]));
  return rows.map((q) => {
    const o = orgs.find((x) => x.id === q.providerOrgId)!;
    return {
      ...q,
      items: items.filter((i) => i.quoteId === q.id),
      provider: { id: o.id, name: o.name, city: o.city, kycStatus: o.kycStatus, ratingAvg: o.ratingAvg, ratingCount: o.ratingCount, onTimeRate: o.onTimeRate },
      expired: q.validUntil.getTime() < Date.now(),
      nextStatuses: QuoteStatus.next(q.status as never),
    };
  });
}

export async function getRequest(actor: Actor, id: string) {
  const [r] = await db().select().from(serviceRequests).where(eq(serviceRequests.id, id));
  if (!r) throw notFound('Request');
  const [exporter] = await db().select({ id: organizations.id, name: organizations.name, city: organizations.city, kycStatus: organizations.kycStatus }).from(organizations).where(eq(organizations.id, r.exporterOrgId));
  if (r.exporterOrgId === actor.orgId) {
    const qs = await db().select().from(quotes).where(eq(quotes.requestId, id)).orderBy(desc(quotes.createdAt));
    const invites = await db()
      .select({ inv: requestInvites, name: organizations.name, city: organizations.city, kycStatus: organizations.kycStatus })
      .from(requestInvites)
      .innerJoin(organizations, eq(organizations.id, requestInvites.orgId))
      .where(eq(requestInvites.requestId, id));
    return {
      request: r,
      exporter,
      isOwner: true,
      quotes: await hydrateQuotes(qs),
      invites: invites.map((i) => ({ ...i.inv, orgName: i.name, city: i.city, kycStatus: i.kycStatus })),
      nextStatuses: RequestStatus.next(r.status as never),
    };
  }
  if (actor.orgKind !== 'provider') throw notFound('Request');
  const inv = await providerCanSee(actor, r);
  if (inv && inv.status === 'invited') await db().update(requestInvites).set({ status: 'viewed' }).where(and(eq(requestInvites.requestId, id), eq(requestInvites.orgId, actor.orgId!)));
  const mine = await db().select().from(quotes).where(and(eq(quotes.requestId, id), eq(quotes.providerOrgId, actor.orgId!))).orderBy(desc(quotes.version));
  return { request: r, exporter, isOwner: false, quotes: await hydrateQuotes(mine), invite: inv ?? null, invites: [] };
}

export async function declineRequest(actor: Actor, id: string, reason?: string | null) {
  return tx(async () => {
    const [r] = await db().select().from(serviceRequests).where(eq(serviceRequests.id, id));
    if (!r) throw notFound('Request');
    const inv = await providerCanSee(actor, r);
    if (!inv) throw badRequest('You were not invited to this request');
    if (inv.status === 'declined') return { ok: true };
    if (inv.status === 'quoted') throw conflict('You already quoted – withdraw your quote instead');
    await db().update(requestInvites).set({ status: 'declined', declineReason: reason ?? null, respondedAt: new Date() }).where(and(eq(requestInvites.requestId, id), eq(requestInvites.orgId, actor.orgId!)));
    await publish({ type: 'request.declined', actor, entity: 'request', entityId: id, summary: `${actor.orgName} declined ${r.ref}${reason ? `: ${reason}` : ''}`, notify: [{ orgIds: [r.exporterOrgId], type: 'rfq', title: `${actor.orgName} declined ${r.ref}`, body: reason ?? undefined, link: `/requests/${id}` }] });
    return { ok: true };
  });
}

export async function cancelRequest(actor: Actor, id: string, reason?: string | null) {
  return tx(async () => {
    const r = await loadOwned(actor, id);
    RequestStatus.assert(r.status as never, 'cancelled');
    await db().update(serviceRequests).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(serviceRequests.id, id));
    await db().update(quotes).set({ status: 'rejected', rejectReason: 'Request cancelled', decidedAt: new Date() }).where(and(eq(quotes.requestId, id), eq(quotes.status, 'submitted')));
    const invited = await db().select({ orgId: requestInvites.orgId }).from(requestInvites).where(eq(requestInvites.requestId, id));
    await publish({ type: 'request.cancelled', actor, entity: 'request', entityId: id, summary: `Cancelled ${r.ref}${reason ? `: ${reason}` : ''}`, notify: [{ orgIds: invited.map((i) => i.orgId), type: 'rfq', title: `${r.ref} was cancelled`, body: reason ?? undefined, link: `/requests/${id}` }] });
    return { ok: true };
  });
}

function totals(input: QuoteCreateInput) {
  const items = input.items.map((it, i) => ({ ...it, seq: i + 1, amountMinor: Math.round(it.quantity * it.unitPriceMinor) }));
  return { items, totalMinor: items.reduce((a, b) => a + b.amountMinor, 0) };
}

async function insertQuote(actor: Actor, r: RequestRow, input: QuoteCreateInput, version: number) {
  if (new Date(input.validUntil).getTime() < Date.now()) throw badRequest('"Valid until" must be in the future');
  const { items, totalMinor } = totals(input);
  if (totalMinor <= 0) throw badRequest('The quote total must be more than zero');
  const id = newId('quo');
  const [q] = await db()
    .insert(quotes)
    .values({ id, requestId: r.id, providerOrgId: actor.orgId!, version, currency: input.currency, totalMinor, validUntil: new Date(input.validUntil), transitDays: input.transitDays ?? null, inclusions: input.inclusions, exclusions: input.exclusions, notes: input.notes ?? null, createdBy: actor.userId ?? 'api' })
    .returning();
  await db().insert(quoteItems).values(items.map((it) => ({ id: newId('qti'), quoteId: id, description: it.description, quantity: it.quantity, unit: it.unit, unitPriceMinor: it.unitPriceMinor, amountMinor: it.amountMinor, seq: it.seq })));
  await db()
    .insert(requestInvites)
    .values({ requestId: r.id, orgId: actor.orgId!, status: 'quoted', respondedAt: new Date() })
    .onConflictDoUpdate({ target: [requestInvites.requestId, requestInvites.orgId], set: { status: 'quoted', respondedAt: new Date() } });
  // response time feeds the matching engine
  const [inv] = await db().select().from(requestInvites).where(and(eq(requestInvites.requestId, r.id), eq(requestInvites.orgId, actor.orgId!)));
  if (inv && version === 1) {
    const hours = Math.max(0.1, (Date.now() - inv.invitedAt.getTime()) / 3600_000);
    const [o] = await db().select({ rh: organizations.responseHours }).from(organizations).where(eq(organizations.id, actor.orgId!));
    const next = o?.rh == null ? hours : o.rh * 0.8 + hours * 0.2;
    await db().update(organizations).set({ responseHours: Math.round(next * 10) / 10 }).where(eq(organizations.id, actor.orgId!));
  }
  return q!;
}

export async function submitQuote(actor: Actor, requestId: string, input: QuoteCreateInput) {
  if (actor.orgKind !== 'provider') throw forbidden('Only service providers can quote');
  return tx(async () => {
    const [r] = await db().select().from(serviceRequests).where(eq(serviceRequests.id, requestId)).for('update');
    if (!r) throw notFound('Request');
    await providerCanSee(actor, r);
    if (r.status !== 'open') throw conflict(`This request is ${r.status} – quotes are closed`);
    if (r.quoteDeadline.getTime() < Date.now()) throw conflict('The quote deadline has passed');
    const [existing] = await db().select().from(quotes).where(and(eq(quotes.requestId, requestId), eq(quotes.providerOrgId, actor.orgId!), eq(quotes.status, 'submitted')));
    if (existing) throw conflict('You already have a live quote on this request – revise it instead', { quoteId: existing.id });
    const prev = await db().select({ v: sql<number>`coalesce(max(${quotes.version}), 0)::int` }).from(quotes).where(and(eq(quotes.requestId, requestId), eq(quotes.providerOrgId, actor.orgId!)));
    const q = await insertQuote(actor, r, input, (prev[0]?.v ?? 0) + 1);
    await publish({
      type: 'quote.submitted',
      actor,
      entity: 'quote',
      entityId: q.id,
      shipmentId: r.shipmentId,
      summary: `${actor.orgName} quoted on ${r.ref}`,
      data: { ref: r.ref, requestId: r.id, version: q.version },
      notify: [{ orgIds: [r.exporterOrgId], type: 'rfq', title: `New quote from ${actor.orgName} on ${r.ref}`, body: r.title, link: `/requests/${r.id}` }],
    });
    return q;
  });
}

async function loadOwnQuote(actor: Actor, quoteId: string) {
  const [q] = await db().select().from(quotes).where(eq(quotes.id, quoteId)).for('update');
  if (!q || q.providerOrgId !== actor.orgId) throw notFound('Quote');
  const [r] = await db().select().from(serviceRequests).where(eq(serviceRequests.id, q.requestId));
  return { q, r: r! };
}

export async function reviseQuote(actor: Actor, quoteId: string, input: QuoteCreateInput) {
  return tx(async () => {
    const { q, r } = await loadOwnQuote(actor, quoteId);
    if (r.status !== 'open') throw conflict(`This request is ${r.status}`);
    QuoteStatus.assert(q.status as never, 'superseded');
    await db().update(quotes).set({ status: 'superseded', decidedAt: new Date() }).where(eq(quotes.id, q.id));
    const next = await insertQuote(actor, r, input, q.version + 1);
    await publish({ type: 'quote.submitted', actor, entity: 'quote', entityId: next.id, summary: `${actor.orgName} revised its quote on ${r.ref} (v${next.version})`, data: { ref: r.ref, requestId: r.id, version: next.version }, notify: [{ orgIds: [r.exporterOrgId], type: 'rfq', title: `${actor.orgName} revised its quote on ${r.ref}`, link: `/requests/${r.id}` }] });
    return next;
  });
}

export async function withdrawQuote(actor: Actor, quoteId: string, reason?: string | null) {
  return tx(async () => {
    const { q, r } = await loadOwnQuote(actor, quoteId);
    QuoteStatus.assert(q.status as never, 'withdrawn');
    await db().update(quotes).set({ status: 'withdrawn', rejectReason: reason ?? null, decidedAt: new Date() }).where(eq(quotes.id, q.id));
    await publish({ type: 'quote.withdrawn', actor, entity: 'quote', entityId: q.id, summary: `${actor.orgName} withdrew its quote on ${r.ref}`, notify: [{ orgIds: [r.exporterOrgId], type: 'rfq', title: `${actor.orgName} withdrew its quote on ${r.ref}`, body: reason ?? undefined, link: `/requests/${r.id}` }] });
    return { ok: true };
  });
}

async function loadQuoteForExporter(actor: Actor, quoteId: string) {
  const [q] = await db().select().from(quotes).where(eq(quotes.id, quoteId)).for('update');
  if (!q) throw notFound('Quote');
  const [r] = await db().select().from(serviceRequests).where(eq(serviceRequests.id, q.requestId)).for('update');
  if (!r || r.exporterOrgId !== actor.orgId) throw notFound('Quote');
  return { q, r };
}

export async function rejectQuote(actor: Actor, quoteId: string, reason?: string | null) {
  return tx(async () => {
    const { q, r } = await loadQuoteForExporter(actor, quoteId);
    QuoteStatus.assert(q.status as never, 'rejected');
    await db().update(quotes).set({ status: 'rejected', rejectReason: reason ?? null, decidedAt: new Date() }).where(eq(quotes.id, q.id));
    await publish({ type: 'quote.rejected', actor, entity: 'quote', entityId: q.id, summary: `Declined quote from provider on ${r.ref}`, orgIds: [q.providerOrgId], notify: [{ orgIds: [q.providerOrgId], type: 'rfq', title: `${actor.orgName} declined your quote on ${r.ref}`, body: reason ?? undefined, link: `/requests/${r.id}` }] });
    return { ok: true };
  });
}

/**
 * Award: accept one quote, reject the rest, and – when the request belongs to a shipment –
 * activate the provider on that shipment (their quote was their acceptance) and create its tasks.
 * Idempotent against double clicks: awarding the already-accepted quote returns it.
 */
export async function acceptQuote(actor: Actor, quoteId: string) {
  return tx(async () => {
    const { q, r } = await loadQuoteForExporter(actor, quoteId);
    if (q.status === 'accepted') return { quote: q, request: r, shipmentId: r.shipmentId };
    if (r.status !== 'open') throw conflict(`This request is already ${r.status}`);
    QuoteStatus.assert(q.status as never, 'accepted');
    if (q.validUntil.getTime() < Date.now()) throw conflict('This quote has expired – ask the provider to revise it');
    RequestStatus.assert(r.status as never, 'awarded');
    const now = new Date();
    await db().update(quotes).set({ status: 'accepted', decidedAt: now }).where(eq(quotes.id, q.id));
    const losers = await db()
      .update(quotes)
      .set({ status: 'rejected', rejectReason: 'Another quote was accepted', decidedAt: now })
      .where(and(eq(quotes.requestId, r.id), eq(quotes.status, 'submitted')))
      .returning({ org: quotes.providerOrgId });
    await db().update(serviceRequests).set({ status: 'awarded', awardedQuoteId: q.id, updatedAt: now }).where(eq(serviceRequests.id, r.id));
    if (r.shipmentId) await inviteParty(actor, r.shipmentId, { orgId: q.providerOrgId, role: r.category }, { sourceQuoteId: q.id, autoActive: true });
    await publish({
      type: 'quote.accepted',
      actor,
      entity: 'quote',
      entityId: q.id,
      shipmentId: r.shipmentId,
      summary: `Awarded ${r.ref} (${categoryLabel(r.category)})`,
      data: { ref: r.ref, requestId: r.id, providerOrgId: q.providerOrgId },
      orgIds: [q.providerOrgId],
      notify: [
        ...(r.shipmentId ? [] : [{ orgIds: [q.providerOrgId], type: 'rfq' as const, title: `You won ${r.ref}!`, body: r.title, link: `/requests/${r.id}`, severity: 'success' as const }]),
        { orgIds: [...new Set(losers.map((l) => l.org))], type: 'rfq', title: `${r.ref} was awarded to another provider`, body: 'Thank you for quoting.', link: `/requests/${r.id}` },
      ],
    });
    return { quote: { ...q, status: 'accepted' }, request: { ...r, status: 'awarded' }, shipmentId: r.shipmentId };
  });
}

/** Link an awarded stand-alone request to a shipment: the winning provider joins it. */
export async function attachToShipment(actor: Actor, requestId: string, shipmentId: string) {
  return tx(async () => {
    const r = await loadOwned(actor, requestId);
    if (r.status !== 'awarded' || !r.awardedQuoteId) throw conflict('Award a quote first');
    if (r.shipmentId) throw conflict('This request is already linked to a shipment');
    const [q] = await db().select().from(quotes).where(eq(quotes.id, r.awardedQuoteId));
    const [s] = await db().select().from(shipments).where(eq(shipments.id, shipmentId));
    if (!s || s.exporterOrgId !== actor.orgId) throw notFound('Shipment');
    await db().update(serviceRequests).set({ shipmentId, updatedAt: new Date() }).where(eq(serviceRequests.id, r.id));
    await inviteParty(actor, shipmentId, { orgId: q!.providerOrgId, role: r.category }, { sourceQuoteId: q!.id, autoActive: true });
    return { ok: true, shipmentId };
  });
}
