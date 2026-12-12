import { and, desc, eq, inArray } from 'drizzle-orm';
import { categoryLabel, requiredRoles, type CargoType, type Incoterm, type Mode, type RoleNeed, type ServiceCategory } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { requestInvites, serviceRequests, shipmentParties, teamPlans } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { badRequest, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { matchProviders, type CostRange, type MatchResult } from '../matching/engine';
import { createRequest, inviteMore } from '../rfq/service';
import { getAccess, requireExporter } from '../shipments/access';

/**
 * Logistics Team Builder. From the Master Shipment Profile it works out which roles the shipment
 * needs (mode + Incoterm + cargo), proposes one compatible provider per role with reasons,
 * alternatives, availability and an estimated cost range, and flags coverage gaps. The exporter
 * can swap any member; "send" raises all quote requests in one action. Nobody joins the shipment
 * until their quote is accepted (D-03).
 */
export type RoleState = 'on_shipment' | 'invited' | 'requested' | 'proposed' | 'gap';

export interface TeamCandidate {
  orgId: string;
  name: string;
  city: string | null;
  score: number;
  reasons: string[];
  warnings: string[];
  capacityStatus: string;
  verified: boolean;
  ratingAvg: number;
  ratingCount: number;
  categories: string[];
  costRange: CostRange | null;
}

export interface TeamRole extends RoleNeed {
  label: string;
  state: RoleState;
  stateNote: string | null;
  pick: TeamCandidate | null;
  alternatives: TeamCandidate[];
  coverage: 'good' | 'thin' | 'none';
}

const toCandidate = (m: MatchResult): TeamCandidate => ({
  orgId: m.provider.id,
  name: m.provider.name,
  city: m.provider.city,
  score: m.score,
  reasons: m.reasons.slice(0, 4),
  warnings: m.warnings,
  capacityStatus: m.provider.capacityStatus,
  verified: m.provider.kycStatus === 'approved',
  ratingAvg: m.provider.ratingAvg,
  ratingCount: m.provider.ratingCount,
  categories: m.provider.categories,
  costRange: m.costRange,
});

export interface TeamCriteria {
  mode: Mode;
  incoterm: Incoterm;
  cargoType: CargoType;
  hazardous: boolean;
  originCity: string | null;
  originState: string | null;
  originPort: string | null;
  destCountry: string | null;
}

/** Score candidates for every needed role and choose a compatible team. Pure apart from matching. */
export async function buildTeam(c: TeamCriteria, exporterOrgId: string | null, opts: { verifiedOnly: boolean; maxPerRole: number; needs?: RoleNeed[] }) {
  const needs = opts.needs ?? requiredRoles({ mode: c.mode, incoterm: c.incoterm, cargoType: c.cargoType, hazardous: c.hazardous });
  const perRole = new Map<ServiceCategory, MatchResult[]>();
  for (const n of needs) {
    const m = await matchProviders(
      { category: n.role, mode: c.mode, originCity: c.originCity, originState: c.originState, originPort: c.originPort, destCountry: c.destCountry, cargoType: c.cargoType, verifiedOnly: opts.verifiedOnly, limit: Math.max(opts.maxPerRole + 2, 5) },
      exporterOrgId,
    );
    perRole.set(n.role, m.results.filter((r) => r.score >= 25));
  }
  const picks = new Map<ServiceCategory, MatchResult>();
  for (const n of needs) {
    const list = perRole.get(n.role) ?? [];
    picks.set(n.role, list.find((r) => r.provider.capacityStatus !== 'full') ?? list[0]!);
    if (!list.length) picks.delete(n.role);
  }
  // Compatibility: a forwarder that also files customs (and scores close to the best broker) means one
  // less hand-off and one shared document set – propose it for both roles.
  const fwd = picks.get('freight_forwarder');
  const cha = picks.get('customs_broker');
  const bundled: string[] = [];
  if (fwd && cha && fwd.provider.id !== cha.provider.id) {
    const sameAsCha = (perRole.get('customs_broker') ?? []).find((r) => r.provider.id === fwd.provider.id);
    if (sameAsCha && sameAsCha.score >= cha.score - 8) {
      picks.set('customs_broker', { ...sameAsCha, reasons: ['Same company as your forwarder – one less hand-off', ...sameAsCha.reasons] });
      bundled.push(fwd.provider.name);
    }
  }
  return { needs, perRole, picks, bundled };
}

/** Sum the picked members' cost ranges per currency (quotes from different currencies are not mixed). */
export function teamEstimate(picks: (TeamCandidate | null)[]) {
  const byCur = new Map<string, { lowMinor: number; highMinor: number; roles: number }>();
  let missing = 0;
  for (const p of picks) {
    if (!p) continue;
    if (!p.costRange) {
      missing++;
      continue;
    }
    const e = byCur.get(p.costRange.currency) ?? { lowMinor: 0, highMinor: 0, roles: 0 };
    e.lowMinor += p.costRange.lowMinor;
    e.highMinor += p.costRange.highMinor;
    e.roles++;
    byCur.set(p.costRange.currency, e);
  }
  return { totals: [...byCur].map(([currency, v]) => ({ currency, ...v })), rolesWithoutHistory: missing };
}

export async function proposeTeam(actor: Actor, shipmentId: string, opts: { verifiedOnly: boolean; maxPerRole: number }) {
  const a = await getAccess(actor, shipmentId);
  requireExporter(a);
  const s = a.shipment;
  const criteria: TeamCriteria = {
    mode: s.mode as Mode, incoterm: s.incoterm as Incoterm, cargoType: s.cargoType as CargoType, hazardous: s.hazardous,
    originCity: s.originCity, originState: s.originState, originPort: s.originPort, destCountry: s.destCountry,
  };
  const { needs, perRole, picks, bundled } = await buildTeam(criteria, actor.orgId, opts);
  const parties = await db().select().from(shipmentParties).where(and(eq(shipmentParties.shipmentId, shipmentId), inArray(shipmentParties.status, ['active', 'invited'])));
  const openReqs = await db().select().from(serviceRequests).where(and(eq(serviceRequests.shipmentId, shipmentId), eq(serviceRequests.status, 'open')));
  const roles: TeamRole[] = needs.map((n) => {
    const list = (perRole.get(n.role) ?? []).map(toCandidate);
    const pick = picks.get(n.role) ? toCandidate(picks.get(n.role)!) : null;
    const party = parties.find((p) => p.role === n.role);
    const req = openReqs.find((r) => r.category === n.role);
    const state: RoleState = party?.status === 'active' ? 'on_shipment' : party ? 'invited' : req ? 'requested' : pick ? 'proposed' : 'gap';
    const good = list.filter((c) => c.score >= 50 && c.capacityStatus !== 'full').length;
    return {
      ...n,
      label: categoryLabel(n.role),
      state,
      stateNote: state === 'requested' ? `Quote request ${req!.ref} is open` : state === 'invited' ? 'Invitation sent – waiting for them to accept' : null,
      pick,
      alternatives: list.filter((c) => c.orgId !== pick?.orgId).slice(0, opts.maxPerRole),
      coverage: good >= 2 ? 'good' : list.length ? 'thin' : 'none',
    };
  });
  const gaps = roles
    .filter((r) => r.coverage !== 'good' && !r.optional && r.state !== 'on_shipment')
    .map((r) => ({
      role: r.role,
      label: r.label,
      coverage: r.coverage,
      advice:
        r.coverage === 'none'
          ? `No ${r.label.toLowerCase()} on Softlink covers this route yet – invite one you already work with`
          : `Only a few ${r.label.toLowerCase()}s match – consider inviting a partner you trust as a backup`,
    }));
  const estimate = teamEstimate(roles.filter((r) => r.state === 'proposed').map((r) => r.pick));
  const proposal = { criteria, roles, gaps, estimate, bundled, verifiedOnly: opts.verifiedOnly, generatedAt: new Date().toISOString() };
  const [plan] = await db().insert(teamPlans).values({ id: newId('tpl'), shipmentId, exporterOrgId: actor.orgId!, proposal, createdBy: actor.userId ?? 'api' }).returning();
  return { planId: plan!.id, ...proposal };
}

export async function latestTeamPlan(actor: Actor, shipmentId: string) {
  const a = await getAccess(actor, shipmentId);
  requireExporter(a);
  const [p] = await db().select().from(teamPlans).where(eq(teamPlans.shipmentId, shipmentId)).orderBy(desc(teamPlans.createdAt)).limit(1);
  return p ? { planId: p.id, status: p.status, sentAt: p.sentAt, ...(p.proposal as object) } : null;
}

/**
 * Send the (possibly edited) team as quote requests in one transaction: one request per role,
 * inviting the chosen provider(s). Roles already on the shipment are skipped; a role with an open
 * request gets the provider added to it rather than a duplicate request.
 */
export async function sendTeam(actor: Actor, shipmentId: string, input: { members: { role: string; orgId: string }[]; message?: string | null; quoteDeadline: string }, planId?: string) {
  return tx(async () => {
    const a = await getAccess(actor, shipmentId);
    requireExporter(a);
    const s = a.shipment;
    if (['cancelled', 'closed', 'delivered'].includes(s.status)) throw badRequest(`This shipment is ${s.status}`);
    const byRole = new Map<string, string[]>();
    for (const m of input.members) byRole.set(m.role, [...new Set([...(byRole.get(m.role) ?? []), m.orgId])]);
    const active = await db().select().from(shipmentParties).where(and(eq(shipmentParties.shipmentId, shipmentId), eq(shipmentParties.status, 'active')));
    const openReqs = await db().select().from(serviceRequests).where(and(eq(serviceRequests.shipmentId, shipmentId), eq(serviceRequests.status, 'open')));
    const result: { role: string; requestId: string; ref: string; invited: string[]; action: 'created' | 'added' | 'skipped'; note?: string }[] = [];
    let plan = planId ? (await db().select().from(teamPlans).where(eq(teamPlans.id, planId)))[0] : undefined;
    if (planId && (!plan || plan.shipmentId !== shipmentId)) throw notFound('Team plan');
    if (!plan) [plan] = await db().insert(teamPlans).values({ id: newId('tpl'), shipmentId, exporterOrgId: actor.orgId!, proposal: { members: input.members }, createdBy: actor.userId ?? 'api' }).returning();
    for (const [role, orgIds] of byRole) {
      if (active.some((p) => p.role === role)) {
        result.push({ role, requestId: '', ref: '', invited: [], action: 'skipped', note: `A ${categoryLabel(role).toLowerCase()} is already on this shipment` });
        continue;
      }
      const existing = openReqs.find((r) => r.category === role);
      if (existing) {
        const already = await db().select({ orgId: requestInvites.orgId }).from(requestInvites).where(eq(requestInvites.requestId, existing.id));
        const fresh = orgIds.filter((o) => !already.some((x) => x.orgId === o));
        if (fresh.length) await inviteMore(actor, existing.id, fresh);
        result.push({ role, requestId: existing.id, ref: existing.ref, invited: fresh, action: fresh.length ? 'added' : 'skipped', note: fresh.length ? undefined : 'Already invited' });
        continue;
      }
      const r = await createRequest(
        actor,
        {
          category: role as ServiceCategory,
          title: `${categoryLabel(role)} for ${s.ref} – ${s.commodity} to ${s.destCountry}`,
          details: input.message ?? null,
          shipmentId,
          cargoType: s.cargoType as CargoType,
          // blanks are filled from the Master Shipment Profile by createRequest
          commodity: null, originCity: null, originState: null, originPort: null, destCountry: null, destPort: null,
          mode: null, incoterm: null, grossWeightKg: null, volumeCbm: null, packages: null, cargoReadyDate: null,
          containers: [],
          hazardous: s.hazardous,
          quoteDeadline: input.quoteDeadline,
          visibility: 'invited',
          inviteOrgIds: orgIds,
        },
        { teamPlanId: plan!.id, isDemo: s.isDemo },
      );
      result.push({ role, requestId: r.id, ref: r.ref, invited: orgIds, action: 'created' });
    }
    await db().update(teamPlans).set({ status: 'sent', sentAt: new Date() }).where(eq(teamPlans.id, plan!.id));
    const created = result.filter((r) => r.action !== 'skipped');
    await publish({
      type: 'team.sent',
      actor,
      entity: 'shipment',
      entityId: shipmentId,
      shipmentId,
      summary: `Team Builder sent ${created.length} quote request(s): ${created.map((r) => categoryLabel(r.role)).join(', ') || 'none'}`,
      data: { ref: s.ref, roles: created.map((r) => r.role) },
    });
    return { planId: plan!.id, results: result };
  });
}
