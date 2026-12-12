import { all, get, insert, newId, nextRef, now, parseJson, run, tx, updateById, type Row } from '../../db';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import type { Actor } from '../../lib/actor';
import { publish } from '../../lib/events';
import { matchProviders } from '../matching/engine';
import { createShipment, addParty } from '../shipments/service';
import { shipmentAccess } from '../shipments/access';
import { generateTasksForParty, announceGeneratedTasks } from '../tasks/service';
import { categoryLabel, laneForCountry, type Mode } from '../../../../shared/constants';

export interface RequestInput {
  category: string;
  title: string;
  description?: string | null;
  shipment_id?: string | null;
  mode?: Mode | null;
  cargo_type?: string | null;
  commodity?: string | null;
  origin_city?: string | null;
  origin_port?: string | null;
  destination_port?: string | null;
  destination_country?: string | null;
  gross_weight_kg?: number | null;
  volume_cbm?: number | null;
  container_type?: string | null;
  container_count?: number | null;
  needed_by?: string | null;
  visibility?: 'invited' | 'open';
  invite_provider_ids?: string[];
  /** Automatically invite the top N matched providers. */
  auto_invite_top?: number;
}

export interface QuoteInput {
  amount: number;
  currency?: string;
  transit_days?: number | null;
  valid_until?: string | null;
  line_items?: { description: string; amount: number }[];
  terms?: string | null;
}

function loadRequest(id: string) {
  const r = get('SELECT * FROM service_requests WHERE id = ? OR ref = ?', id, id);
  if (!r) throw notFound('Service request');
  return r;
}

/** Can this provider see the request? Invited, already quoted, or open to its category. */
function providerCanSee(actor: Actor, r: Row) {
  if (get('SELECT 1 FROM request_invites WHERE request_id = ? AND provider_org_id = ?', r.id, actor.orgId)) return true;
  if (get('SELECT 1 FROM quotes WHERE request_id = ? AND provider_org_id = ?', r.id, actor.orgId)) return true;
  if (r.visibility === 'open' && r.status === 'open') {
    return !!get(
      `SELECT 1 FROM provider_profiles p WHERE p.org_id = ? AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = ?)`,
      actor.orgId,
      r.category,
    );
  }
  return false;
}

const criteriaFor = (r: Row) => ({
  category: r.category,
  mode: r.mode,
  originCity: r.origin_city,
  originPort: r.origin_port,
  destinationCountry: r.destination_country,
  tradeLane: r.trade_lane,
  cargoType: r.cargo_type,
  exporterOrgId: r.exporter_org_id,
});

function inviteProviders(actor: Actor, r: Row, providerIds: string[]) {
  const ids = [...new Set(providerIds)];
  if (!ids.length) return [];
  // Score invited providers so the exporter sees the match quality next to each quote.
  const scored = new Map(matchProviders({ ...criteriaFor(r), limit: 500 }).results.map((m) => [m.provider.id, m]));
  const added: string[] = [];
  for (const pid of ids) {
    const org = get<{ type: string }>('SELECT type FROM organizations WHERE id = ?', pid);
    if (org?.type !== 'provider') continue;
    const m = scored.get(pid);
    const res = run(
      `INSERT OR IGNORE INTO request_invites (request_id, provider_org_id, match_score, match_reasons, status, invited_at)
       VALUES (?, ?, ?, ?, 'invited', ?)`,
      r.id,
      pid,
      m?.score ?? null,
      JSON.stringify(m?.reasons ?? []),
      now(),
    );
    if (res.changes) added.push(pid);
  }
  if (added.length) {
    publish({
      type: 'request.invited',
      actor,
      requestId: r.id,
      shipmentId: r.shipment_id,
      summary: `${added.length} provider${added.length > 1 ? 's' : ''} invited to quote on ${r.ref}`,
      audienceOrgIds: added,
      notify: {
        orgIds: added,
        title: `Quote request ${r.ref}: ${r.title}`,
        body: `${actor.orgName} invited you to quote for ${categoryLabel(r.category)}${r.needed_by ? ` · needed by ${new Date(r.needed_by).toLocaleDateString('en-IN')}` : ''}`,
        link: `/requests/${r.id}`,
      },
      data: { ref: r.ref, category: r.category, provider_ids: added },
    });
  }
  return added;
}

export function createRequest(actor: Actor, input: RequestInput) {
  if (actor.orgType !== 'exporter' && !actor.isAdmin) throw forbidden('Only exporters can raise service requests');
  let fromShipment: Row = {};
  if (input.shipment_id) {
    const { shipment, isOwner } = shipmentAccess(input.shipment_id, actor);
    if (!isOwner) throw forbidden();
    fromShipment = shipment;
  }
  const pick = <K extends keyof RequestInput>(k: K) => input[k] ?? fromShipment[k as string] ?? null;
  const id = newId('req');
  const ts = now();
  const destination = pick('destination_country') as string | null;
  tx(() => {
    insert('service_requests', {
      id,
      ref: nextRef('service_requests', 'REQ'),
      exporter_org_id: actor.orgId,
      shipment_id: fromShipment.id ?? null,
      category: input.category,
      title: input.title,
      description: input.description ?? null,
      mode: pick('mode'),
      cargo_type: pick('cargo_type') ?? 'general',
      commodity: pick('commodity'),
      origin_city: pick('origin_city'),
      origin_port: pick('origin_port'),
      destination_port: pick('destination_port'),
      destination_country: destination,
      trade_lane: laneForCountry(destination),
      gross_weight_kg: pick('gross_weight_kg'),
      volume_cbm: pick('volume_cbm'),
      container_type: pick('container_type'),
      container_count: pick('container_count'),
      needed_by: input.needed_by ?? null,
      visibility: input.visibility ?? 'invited',
      status: 'open',
      created_by: actor.userId,
      created_at: ts,
      updated_at: ts,
    });
  });
  const r = loadRequest(id);
  let invitees = input.invite_provider_ids ?? [];
  if (input.auto_invite_top) {
    invitees = [...invitees, ...matchProviders({ ...criteriaFor(r), limit: input.auto_invite_top }).results.map((m) => m.provider.id)];
  }
  publish({
    type: 'request.created',
    actor,
    requestId: id,
    shipmentId: r.shipment_id,
    summary: `Service request ${r.ref} raised for ${categoryLabel(r.category)}`,
    audienceOrgIds: [actor.orgId],
    data: { ref: r.ref, category: r.category, visibility: r.visibility },
  });
  inviteProviders(actor, r, invitees);
  return getRequest(actor, id);
}

export function listRequests(actor: Actor, f: { status?: string; category?: string } = {}) {
  const extra: string[] = [];
  const extraParams: unknown[] = [];
  if (f.status) {
    extra.push('r.status = ?');
    extraParams.push(f.status);
  }
  if (f.category) {
    extra.push('r.category = ?');
    extraParams.push(f.category);
  }
  const and = extra.length ? ` AND ${extra.join(' AND ')}` : '';
  if (actor.orgType === 'provider') {
    return all(
      `SELECT r.*, e.name AS exporter_name, i.status AS invite_status, i.match_score,
              q.id AS my_quote_id, q.status AS my_quote_status, q.amount AS my_quote_amount, q.currency AS my_quote_currency
         FROM service_requests r JOIN organizations e ON e.id = r.exporter_org_id
         LEFT JOIN request_invites i ON i.request_id = r.id AND i.provider_org_id = ?
         LEFT JOIN quotes q ON q.request_id = r.id AND q.provider_org_id = ? AND q.status != 'withdrawn'
        WHERE (i.provider_org_id IS NOT NULL OR q.id IS NOT NULL OR (r.visibility = 'open' AND r.status = 'open' AND EXISTS (
                SELECT 1 FROM provider_profiles p, json_each(p.categories) c WHERE p.org_id = ? AND c.value = r.category)))${and}
        ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 300`,
      actor.orgId,
      actor.orgId,
      actor.orgId,
      ...extraParams,
    );
  }
  return all(
    `SELECT r.*, e.name AS exporter_name,
            (SELECT COUNT(*) FROM request_invites i WHERE i.request_id = r.id) AS invite_count,
            (SELECT COUNT(*) FROM quotes q WHERE q.request_id = r.id AND q.status != 'withdrawn') AS quote_count,
            (SELECT MIN(amount) FROM quotes q WHERE q.request_id = r.id AND q.status = 'submitted') AS best_amount
       FROM service_requests r JOIN organizations e ON e.id = r.exporter_org_id
      WHERE ${actor.isAdmin ? '1=1' : 'r.exporter_org_id = ?'}${and}
      ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 300`,
    ...(actor.isAdmin ? [] : [actor.orgId]),
    ...extraParams,
  );
}

const hydrateQuote = (q: Row): Row => ({ ...q, line_items: parseJson(q.line_items, []) });

export function getRequest(actor: Actor, id: string) {
  const r = loadRequest(id);
  const isExporter = r.exporter_org_id === actor.orgId || actor.isAdmin;
  if (!isExporter && !providerCanSee(actor, r)) throw forbidden();
  const exporter = get('SELECT id, name, city, verification_status FROM organizations WHERE id = ?', r.exporter_org_id);
  const shipment = r.shipment_id ? get('SELECT id, ref, title, status FROM shipments WHERE id = ?', r.shipment_id) : null;
  if (!isExporter) {
    run(`UPDATE request_invites SET status = 'viewed' WHERE request_id = ? AND provider_org_id = ? AND status = 'invited'`, r.id, actor.orgId);
    const quote = get(`SELECT * FROM quotes WHERE request_id = ? AND provider_org_id = ? ORDER BY created_at DESC LIMIT 1`, r.id, actor.orgId);
    const invite = get('SELECT * FROM request_invites WHERE request_id = ? AND provider_org_id = ?', r.id, actor.orgId);
    return {
      request: { ...r, exporter, shipment } as Row,
      role: 'provider' as const,
      myQuote: quote ? hydrateQuote(quote) : null,
      myInvite: invite ? { ...invite, match_reasons: parseJson(invite.match_reasons, []) } : null,
    };
  }
  const invites = all(
    `SELECT i.*, o.name, o.city, o.verification_status, p.rating, p.rating_count
       FROM request_invites i JOIN organizations o ON o.id = i.provider_org_id
       LEFT JOIN provider_profiles p ON p.org_id = o.id
      WHERE i.request_id = ? ORDER BY i.match_score DESC`,
    r.id,
  ).map((i) => ({ ...i, match_reasons: parseJson(i.match_reasons, []) }));
  const quotes = all(
    `SELECT q.*, o.name AS provider_name, o.city AS provider_city, o.verification_status, p.rating, p.rating_count, p.on_time_rate,
            i.match_score
       FROM quotes q JOIN organizations o ON o.id = q.provider_org_id
       LEFT JOIN provider_profiles p ON p.org_id = o.id
       LEFT JOIN request_invites i ON i.request_id = q.request_id AND i.provider_org_id = q.provider_org_id
      WHERE q.request_id = ? AND q.status != 'withdrawn' ORDER BY q.amount ASC`,
    r.id,
  ).map(hydrateQuote);
  return { request: { ...r, exporter, shipment } as Row, role: 'exporter' as const, invites, quotes };
}

export function recommendationsFor(actor: Actor, id: string) {
  const r = loadRequest(id);
  if (r.exporter_org_id !== actor.orgId && !actor.isAdmin) throw forbidden();
  const invited = all<{ provider_org_id: string }>('SELECT provider_org_id FROM request_invites WHERE request_id = ?', r.id).map(
    (i) => i.provider_org_id,
  );
  return matchProviders({ ...criteriaFor(r), excludeOrgIds: invited, limit: 8 });
}

export function invite(actor: Actor, id: string, providerIds: string[]) {
  const r = loadRequest(id);
  if (r.exporter_org_id !== actor.orgId && !actor.isAdmin) throw forbidden();
  if (r.status !== 'open') throw badRequest('Request is no longer open');
  return inviteProviders(actor, r, providerIds);
}

export function declineRequest(actor: Actor, id: string, reason?: string) {
  const r = loadRequest(id);
  const res = run(
    `UPDATE request_invites SET status = 'declined', responded_at = ? WHERE request_id = ? AND provider_org_id = ?`,
    now(),
    r.id,
    actor.orgId,
  );
  if (!res.changes) throw badRequest('You were not invited to this request');
  publish({
    type: 'request.declined',
    actor,
    requestId: r.id,
    summary: `${actor.orgName} declined to quote${reason ? `: ${reason}` : ''}`,
    audienceOrgIds: [r.exporter_org_id],
    notify: { orgIds: [r.exporter_org_id], title: `${actor.orgName} declined ${r.ref}`, body: reason ?? null, link: `/requests/${r.id}` },
  });
  return { ok: true };
}

export function submitQuote(actor: Actor, id: string, input: QuoteInput) {
  if (actor.orgType !== 'provider') throw forbidden('Only providers can submit quotes');
  const r = loadRequest(id);
  if (r.status !== 'open') throw badRequest('This request is no longer accepting quotes');
  if (!providerCanSee(actor, r)) throw forbidden();
  const ts = now();
  const existing = get(`SELECT * FROM quotes WHERE request_id = ? AND provider_org_id = ? AND status = 'submitted'`, r.id, actor.orgId);
  const values = {
    amount: input.amount,
    currency: input.currency ?? 'INR',
    transit_days: input.transit_days ?? null,
    valid_until: input.valid_until ?? null,
    line_items: input.line_items ?? [],
    terms: input.terms ?? null,
    submitted_by_label: actor.label,
    updated_at: ts,
  };
  let quoteId: string;
  tx(() => {
    if (existing) {
      quoteId = existing.id;
      updateById('quotes', existing.id, values);
    } else {
      quoteId = newId('quo');
      insert('quotes', { id: quoteId, request_id: r.id, provider_org_id: actor.orgId, status: 'submitted', created_at: ts, ...values });
    }
    run(
      `INSERT INTO request_invites (request_id, provider_org_id, status, invited_at, responded_at, match_reasons) VALUES (?, ?, 'quoted', ?, ?, '[]')
       ON CONFLICT (request_id, provider_org_id) DO UPDATE SET status = 'quoted', responded_at = excluded.responded_at`,
      r.id,
      actor.orgId,
      ts,
      ts,
    );
  });
  const money = `${values.currency} ${Number(input.amount).toLocaleString('en-IN')}`;
  publish({
    type: 'quote.submitted',
    actor,
    requestId: r.id,
    shipmentId: r.shipment_id,
    summary: `${existing ? 'Revised quote' : 'Quote'} from ${actor.orgName}: ${money}`,
    audienceOrgIds: [r.exporter_org_id],
    notify: {
      orgIds: [r.exporter_org_id],
      title: `${existing ? 'Revised quote' : 'New quote'} on ${r.ref}`,
      body: `${actor.orgName} quoted ${money}${input.transit_days ? ` · ${input.transit_days} days` : ''}`,
      link: `/requests/${r.id}`,
      severity: 'success',
    },
    data: { ref: r.ref, quote_id: quoteId!, amount: input.amount, currency: values.currency },
  });
  return hydrateQuote(get('SELECT * FROM quotes WHERE id = ?', quoteId!)!);
}

export function withdrawQuote(actor: Actor, quoteId: string) {
  const q = get('SELECT * FROM quotes WHERE id = ?', quoteId);
  if (!q || q.provider_org_id !== actor.orgId) throw notFound('Quote');
  if (q.status !== 'submitted') throw badRequest('Only submitted quotes can be withdrawn');
  run(`UPDATE quotes SET status = 'withdrawn', updated_at = ? WHERE id = ?`, now(), quoteId);
  const r = loadRequest(q.request_id);
  publish({
    type: 'quote.withdrawn',
    actor,
    requestId: r.id,
    summary: `${actor.orgName} withdrew its quote`,
    audienceOrgIds: [r.exporter_org_id],
    notify: { orgIds: [r.exporter_org_id], title: `Quote withdrawn on ${r.ref}`, body: actor.orgName, link: `/requests/${r.id}`, severity: 'warning' },
  });
  return { ok: true };
}

/**
 * Award a quote. This is where discovery turns into collaboration:
 *  - the request is closed and competing quotes are rejected
 *  - a shipment workspace is created from the request if there is none yet
 *  - the provider joins the shipment as a party in the requested role
 *  - milestones owned by that role become tasks assigned to the provider
 */
export function acceptQuote(actor: Actor, quoteId: string) {
  const q = get('SELECT * FROM quotes WHERE id = ?', quoteId);
  if (!q) throw notFound('Quote');
  const r = loadRequest(q.request_id);
  if (r.exporter_org_id !== actor.orgId && !actor.isAdmin) throw forbidden();
  if (r.status !== 'open') throw badRequest('This request has already been awarded or closed');
  if (q.status !== 'submitted') throw badRequest('Only submitted quotes can be accepted');

  const result = tx(() => {
    const ts = now();
    run(`UPDATE quotes SET status = 'accepted', updated_at = ? WHERE id = ?`, ts, q.id);
    run(`UPDATE quotes SET status = 'rejected', updated_at = ? WHERE request_id = ? AND id != ? AND status = 'submitted'`, ts, r.id, q.id);
    run(`UPDATE service_requests SET status = 'awarded', awarded_quote_id = ?, updated_at = ? WHERE id = ?`, q.id, ts, r.id);

    let shipmentId = r.shipment_id as string | null;
    if (!shipmentId) {
      const s = createShipment(actor, {
        title: r.commodity ? `${r.commodity} to ${r.destination_country ?? 'destination'}` : r.title,
        mode: (r.mode ?? 'sea') as Mode,
        cargo_type: r.cargo_type ?? 'general',
        commodity: r.commodity,
        origin_city: r.origin_city,
        origin_port: r.origin_port,
        destination_port: r.destination_port,
        destination_country: r.destination_country,
        gross_weight_kg: r.gross_weight_kg,
        volume_cbm: r.volume_cbm,
        container_type: r.container_type,
        container_count: r.container_count,
        ready_date: r.needed_by,
      });
      shipmentId = s.id as string;
      run('UPDATE service_requests SET shipment_id = ? WHERE id = ?', shipmentId, r.id);
    }
    addParty(actor, shipmentId, q.provider_org_id, r.category);
    const taskIds = generateTasksForParty(actor, shipmentId, q.provider_org_id, r.category);
    return { shipmentId, taskCount: taskIds.length };
  });

  const shipment = get('SELECT * FROM shipments WHERE id = ?', result.shipmentId)!;
  const money = `${q.currency} ${Number(q.amount).toLocaleString('en-IN')}`;
  publish({
    type: 'quote.accepted',
    actor,
    requestId: r.id,
    shipmentId: result.shipmentId,
    summary: `Quote from ${get<{ name: string }>('SELECT name FROM organizations WHERE id = ?', q.provider_org_id)?.name} accepted (${money})`,
    audienceOrgIds: [q.provider_org_id],
    notify: {
      orgIds: [q.provider_org_id],
      title: `🎉 You won ${r.ref}`,
      body: `${actor.orgName} accepted your quote of ${money}. Shipment ${shipment.ref} is ready in your workspace.`,
      link: `/shipments/${result.shipmentId}`,
      severity: 'success',
    },
    data: { ref: r.ref, quote_id: q.id, shipment_id: result.shipmentId, shipment_ref: shipment.ref, amount: q.amount, currency: q.currency },
  });
  const losers = all<{ provider_org_id: string }>(`SELECT provider_org_id FROM quotes WHERE request_id = ? AND status = 'rejected'`, r.id).map(
    (x) => x.provider_org_id,
  );
  if (losers.length) {
    publish({
      type: 'quote.rejected',
      actor,
      requestId: r.id,
      summary: `${losers.length} other quote(s) not selected`,
      audienceOrgIds: losers,
      notify: { orgIds: losers, title: `${r.ref} was awarded to another provider`, body: 'Thank you for quoting.', link: `/requests/${r.id}` },
      data: { ref: r.ref },
    });
  }
  announceGeneratedTasks(actor, shipment, q.provider_org_id, r.category, result.taskCount);
  return { shipmentId: result.shipmentId, shipmentRef: shipment.ref, tasksCreated: result.taskCount };
}

export function cancelRequest(actor: Actor, id: string) {
  const r = loadRequest(id);
  if (r.exporter_org_id !== actor.orgId && !actor.isAdmin) throw forbidden();
  if (r.status !== 'open') throw badRequest('Only open requests can be cancelled');
  run(`UPDATE service_requests SET status = 'cancelled', updated_at = ? WHERE id = ?`, now(), r.id);
  const invited = all<{ provider_org_id: string }>('SELECT provider_org_id FROM request_invites WHERE request_id = ?', r.id).map(
    (i) => i.provider_org_id,
  );
  publish({
    type: 'request.cancelled',
    actor,
    requestId: r.id,
    summary: `Request ${r.ref} cancelled`,
    audienceOrgIds: invited,
    notify: { orgIds: invited, title: `${r.ref} was cancelled by ${actor.orgName}`, link: `/requests/${r.id}` },
  });
  return loadRequest(r.id);
}

