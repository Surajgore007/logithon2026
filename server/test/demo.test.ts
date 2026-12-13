import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client';
import { crDocuments, exportShipments, transportAssignments, users } from '../src/db/schema';
import { docForTransporter } from '../src/modules/controlroom/transport';
import { DEMO_EXPORTER_EMAIL, demoCounts, demoPassword, seedCargoSyncDemo } from '../src/seed/cargosync-demo';
import { boot, registerExporter, type Client } from './helpers';

const H = { 'X-Requested-With': 'softlink' };
const rows = async (q: ReturnType<typeof sql>) => {
  const r = (await db().execute(q)) as unknown as { rows: Record<string, unknown>[] };
  return r.rows ?? (r as unknown as Record<string, unknown>[]);
};

let demo: Client;
let real: Client;
let realShipmentId: string;

async function loginDemo(): Promise<Client> {
  const a = await boot();
  const r = await request(a).post('/api/auth/login').set(H).send({ email: DEMO_EXPORTER_EMAIL, password: demoPassword() });
  expect(r.status).toBe(200);
  const token = r.body.accessToken as string;
  const h = (t: request.Test) => t.set('Authorization', `Bearer ${token}`).set(H);
  const [u] = await db().select().from(users).where(eq(users.email, DEMO_EXPORTER_EMAIL));
  return {
    token, orgId: u!.orgId,
    get: (p) => h(request(a).get('/api' + p)), post: (p, b) => h(request(a).post('/api' + p)).send(b ?? {}), patch: (p, b) => h(request(a).patch('/api' + p)).send(b ?? {}),
    put: (p, b) => h(request(a).put('/api' + p)).send(b ?? {}), del: (p) => h(request(a).delete('/api' + p)), upload: (p, f, n) => h(request(a).post('/api' + p)).attach('file', f, n),
  };
}

beforeAll(async () => {
  await boot();
  real = await registerExporter('owner@real-exporter.test', 'Real Exporter Pvt Ltd');
  const d = await real.post('/cr/shipments', { goodsDescription: 'Real cargo – 10 crates', mode: 'sea', destCountry: 'Kenya' });
  realShipmentId = d.body.id;
  expect((await real.post(`/cr/shipments/${realShipmentId}/activate`)).status).toBe(200);
});

describe('demo environment seed', () => {
  it('creates the demo tenant once, sends nothing, and is idempotent', async () => {
    const outboxBefore = Number((await rows(sql`select count(*)::int n from outbox`))[0]!.n);
    const jobsBefore = Number((await rows(sql`select count(*)::int n from jobs`))[0]!.n);
    const first = await seedCargoSyncDemo();
    expect(first.created).toBe(true);
    expect(first.shipments).toHaveLength(14);
    const counts = await demoCounts();
    // no email, OTP, SMS or queued delivery job was produced by seeding
    expect(Number((await rows(sql`select count(*)::int n from outbox`))[0]!.n)).toBe(outboxBefore);
    expect(Number((await rows(sql`select count(*)::int n from jobs`))[0]!.n)).toBe(jobsBefore);
    // no partner session exists – seeded links cannot be used to enter a workspace
    expect((await rows(sql`select (select count(*) from broker_sessions)+(select count(*) from transport_sessions)+(select count(*) from warehouse_sessions)+(select count(*) from forwarder_sessions) as n`))[0]!.n).toBe(0);
    const second = await seedCargoSyncDemo();
    expect(second.created).toBe(false);
    expect(await demoCounts()).toEqual(counts);
  });

  it('keeps every timeline in real time order and nothing in the future', async () => {
    const future = await rows(sql`select count(*)::int n from shipment_events where created_at > now() or occurred_at > now()`);
    expect(future[0]!.n).toBe(0);
    const bad = await rows(sql`
      with ev as (select shipment_id, event_type, coalesce(occurred_at, created_at) t from shipment_events)
      select s.ref from export_shipments s where
        (select max(t) from ev where shipment_id = s.id and event_type = 'customs.sb_filing') > (select max(t) from ev where shipment_id = s.id and event_type = 'customs.leo')
        or (select max(t) from ev where shipment_id = s.id and event_type = 'customs.leo') > (select min(t) from ev where shipment_id = s.id and event_type = 'forwarder.milestone.loaded')
        or (select min(t) from ev where shipment_id = s.id and event_type = 'forwarder.milestone.departed') > (select min(t) from ev where shipment_id = s.id and event_type = 'forwarder.milestone.arrived_destination')
        or (select min(t) from ev where shipment_id = s.id and event_type = 'transport.picked_up') > (select min(t) from ev where shipment_id = s.id and event_type = 'transport.handover_recorded')
        or (select min(t) from ev where shipment_id = s.id) < (select min(t) from ev where shipment_id = s.id and event_type = 'shipment.created')`);
    expect(bad).toEqual([]);
  });

  it('shows the same numbers on the dashboard, shipment list and insights', async () => {
    demo = await loginDemo();
    const me = await demo.get('/auth/me');
    expect(me.body.isDemo ?? me.body.user?.isDemo).toBe(true);
    const list = (await demo.get('/cr/shipments')).body as { status: string }[];
    const overview = (await demo.get('/cr/overview')).body;
    const insights = (await demo.get('/cr/analytics')).body;
    expect(list).toHaveLength(14);
    expect(overview.counts.active).toBe(list.filter((s) => s.status === 'active').length);
    expect(overview.counts.drafts).toBe(list.filter((s) => s.status === 'draft').length);
    expect(insights.totals.total).toBe(14);
    expect(insights.totals.active).toBe(overview.counts.active);
    expect(insights.totals.completed).toBe(list.filter((s) => s.status === 'completed').length);
    expect(insights.totals.completed).toBe(9);
    // partner performance is computed from recorded observations; the main transporter has enough of them
    const partners = (await demo.get('/cr/analytics/partners')).body;
    expect(JSON.stringify(partners)).toContain('Sharma Roadlines');
  });

  it('keeps the demo tenant and real exporters apart in both directions', async () => {
    expect(((await real.get('/cr/shipments')).body as unknown[]).length).toBe(1);
    const [demoShip] = await db().select().from(exportShipments).where(eq(exportShipments.orgId, demo.orgId)).limit(1);
    const [demoDoc] = await db().select().from(crDocuments).where(eq(crDocuments.shipmentId, demoShip!.id)).limit(1);
    expect((await real.get(`/cr/shipments/${demoShip!.id}`)).status).toBe(404);
    expect((await real.get(`/cr/documents/${demoDoc!.id}/link`)).status).toBe(404);
    expect((await demo.get(`/cr/shipments/${realShipmentId}`)).status).toBe(404);
    expect(((await real.get('/cr/analytics')).body.totals.total)).toBe(1);
  });

  it('keeps partner document permissions: a transporter cannot open the commercial invoice', async () => {
    const [ta] = await db().select().from(transportAssignments).where(eq(transportAssignments.exporterOrgId, demo.orgId)).limit(1);
    const [ci] = await db().select().from(crDocuments).where(and(eq(crDocuments.shipmentId, ta!.shipmentId), eq(crDocuments.docType, 'commercial_invoice')));
    const [lr] = await db().select().from(crDocuments).where(and(eq(crDocuments.shipmentId, ta!.shipmentId), eq(crDocuments.transportAssignmentId, ta!.id)));
    const t = { type: 'transporter' as const, assignmentId: ta!.id, shipmentId: ta!.shipmentId, sessionId: 'x', name: ta!.contactName, orgName: ta!.businessName, email: ta!.email };
    await expect(docForTransporter(t, ci!.id)).rejects.toThrow();
    await expect(docForTransporter(t, lr!.id)).resolves.toBeTruthy();
  });

  it('gives the importer a read-only view without values or contacts', async () => {
    const list = (await demo.get('/cr/shipments')).body as { id: string; status: string; mode: string }[];
    const transit = list.find((s) => s.status === 'active' && s.mode === 'sea')!;
    const r = await demo.post(`/cr/shipments/${transit.id}/tracking`, { share: { milestones: true, schedule: true, exceptions: true, cargo: true, documents: false, partners: false }, importerName: 'Buyer', expiresInDays: 30 });
    expect(r.status).toBe(201);
    const token = (r.body.trackingUrl as string).split('#')[1];
    const view = await request(await boot()).post('/api/track/open').set(H).send({ token });
    expect(view.status).toBe(200);
    const text = JSON.stringify(view.body);
    expect(text).not.toContain('valueMinor');
    expect(text).not.toContain('demo.invalid');
    expect(text).not.toContain('+91');
  });
});
