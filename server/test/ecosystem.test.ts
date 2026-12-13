import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { desc } from 'drizzle-orm';
import { db } from '../src/db/client';
import { outbox } from '../src/db/schema';
import { hmacSha256 } from '../src/lib/crypto';
import { makePdf } from '../src/seed/pdf';
import { stat } from '../src/modules/controlroom/analytics';
import { boot, registerExporter, type Client } from './helpers';

const H = { 'X-Requested-With': 'softlink' };
let app: Awaited<ReturnType<typeof boot>>;
let ex: Client;
let other: Client;
let shipmentId = '';
let otherShipmentId = '';
let privateDocId = '';
let fw: ReturnType<typeof request.agent>;
let fwToken = '';
let trackToken = '';

const latestOtp = async () => /code: (\d{6})/.exec((await db().select().from(outbox).orderBy(desc(outbox.createdAt)).limit(1))[0]!.subject ?? '')![1]!;

async function activeShipment(c: Client, mode = 'sea') {
  const d = await c.post('/cr/shipments', { goodsDescription: '50 cartons of brass handicrafts' });
  await c.patch(`/cr/shipments/${d.body.id}`, { version: d.body.version, mode, destCountry: 'United Arab Emirates', hsNeedsConfirmation: true, packages: 50, packageType: 'Cartons', grossWeightKg: 900, currency: 'USD', valueMinor: 1234500 });
  expect((await c.post(`/cr/shipments/${d.body.id}/activate`)).status).toBe(200);
  return d.body.id as string;
}

beforeAll(async () => {
  app = await boot();
  fw = request.agent(app);
  ex = await registerExporter('owner@eco-exporter.example', 'Eco Test Exports');
  other = await registerExporter('owner@eco-other.example', 'Eco Other Exports');
  shipmentId = await activeShipment(ex);
  otherShipmentId = await activeShipment(other);
  const up = await ex.upload(`/cr/shipments/${shipmentId}/documents`, makePdf('COMMERCIAL INVOICE', ['USD 12,345']), 'invoice.pdf', { docType: 'commercial_invoice', sharedWithBroker: 'false' });
  privateDocId = up.body.id;
});

describe('freight forwarder / carrier', () => {
  it('invites, hides data before OTP, verifies code and scopes the workspace', async () => {
    const r = await ex.post(`/cr/shipments/${shipmentId}/forwarder`, { companyName: 'Oceanic Freight LLP', contactName: 'Asha', email: 'ops@oceanic.example', role: 'forwarder', scope: ['booking', 'documentation'], bookingInstructions: '1 x 20GP, Nhava Sheva to Jebel Ali' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    fwToken = r.body.inviteLink.split('#')[1];
    // a second active assignment is refused
    expect((await ex.post(`/cr/shipments/${shipmentId}/forwarder`, { companyName: 'XY Carriers', contactName: 'Yash', email: 'x@xy.example', role: 'carrier', scope: ['main_carriage'] })).status).toBe(409);

    const open = await fw.post('/api/forwarder-access/open').set(H).send({ token: fwToken });
    expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).not.toContain('brass');
    expect((await fw.get('/api/forwarder/workspace')).status).toBe(401);
    await fw.post('/api/forwarder-access/send-code').set(H).send({ token: fwToken });
    expect((await fw.post('/api/forwarder-access/verify').set(H).send({ token: fwToken, code: await latestOtp() })).status).toBe(200);
    const w = await fw.get('/api/forwarder/workspace');
    expect(w.status).toBe(200);
    expect(w.body.shipment.valueMinor).toBeUndefined();
    expect(w.body.invitation).toBeNull();
    expect(w.body.allowedDocTypes.map((d: { id: string }) => d.id)).toContain('hbl');
    expect(w.body.allowedDocTypes.map((d: { id: string }) => d.id)).not.toContain('mawb');
  });

  it('blocks cross-role, cross-shipment and unshared document access', async () => {
    expect((await fw.get(`/api/forwarder/documents/${privateDocId}/link`)).status).toBe(404);
    expect((await fw.get('/api/broker/workspace')).status).toBe(401);
    expect((await fw.get('/api/warehouse/workspace')).status).toBe(401);
    expect((await fw.get(`/api/cr/shipments/${otherShipmentId}`)).status).toBe(401);
    expect((await other.get(`/cr/shipments/${shipmentId}/forwarder`)).status).toBe(404);
    expect((await ex.patch(`/cr/documents/${privateDocId}/forwarder-sharing`, { shared: true })).status).toBe(200);
    const link = await fw.get(`/api/forwarder/documents/${privateDocId}/link`);
    expect(link.status).toBe(200);
    expect((await fw.get(link.body.url)).status).toBe(200);
    expect((await ex.patch(`/cr/documents/${privateDocId}/forwarder-sharing`, { shared: false })).status).toBe(200);
    expect((await fw.get(link.body.url)).status).toBe(403);
  });

  it('records booking versions, ordered milestones, documents and completion', async () => {
    expect((await fw.post('/api/forwarder/booking').set(H).send({ bookingRef: 'BKG123' })).status).toBe(409); // not accepted yet
    expect((await fw.post('/api/forwarder/respond').set(H).send({ decision: 'accept' })).status).toBe(200);
    const workspace = await fw.get('/api/forwarder/workspace');
    const assignmentId = workspace.body.assignment.id as string;
    expect((await fw.post('/api/forwarder/messages').set(H).send({ body: 'Booking confirmation is underway' })).status).toBe(201);
    expect((await ex.post(`/cr/forwarder/${assignmentId}/messages`, { body: 'Please share the booking reference' })).status).toBe(201);
    const conversations = await ex.get(`/cr/shipments/${shipmentId}/conversations`);
    const forwarderThread = conversations.body.threads.find((t: { key: string }) => t.key === `fw:${assignmentId}`);
    expect(forwarderThread.items.map((m: { body: string }) => m.body)).toEqual(['Booking confirmation is underway', 'Please share the booking reference']);
    expect((await fw.post('/api/forwarder/milestones').set(H).send({ type: 'departed' })).status).toBe(409); // no booking
    expect((await fw.post('/api/forwarder/booking').set(H).send({ bookingRef: 'BKG123', carrierName: 'Example Line', vesselName: 'MV Test', voyageNo: '012W', etd: '2026-01-10', eta: '2026-01-05' })).status).toBe(400); // eta < etd
    expect((await fw.post('/api/forwarder/booking').set(H).send({ bookingRef: 'BKG123', carrierName: 'Example Line', vesselName: 'MV Test', voyageNo: '012W', etd: '2026-01-10', eta: '2026-01-18' })).status).toBe(201);
    expect((await fw.post('/api/forwarder/booking').set(H).send({ bookingRef: 'BKG124', etd: '2026-01-12' })).status).toBe(400); // change needs reason
    expect((await fw.post('/api/forwarder/booking').set(H).send({ bookingRef: 'BKG124', etd: '2026-01-12', eta: '2026-01-20', changeReason: 'Rolled over to next vessel' })).status).toBe(201);
    expect((await fw.post('/api/forwarder/milestones').set(H).send({ type: 'arrived_destination' })).status).toBe(409); // not departed
    const m1 = await fw.post('/api/forwarder/milestones').set(H).send({ type: 'booking_confirmed', idempotencyKey: 'k1' });
    const m2 = await fw.post('/api/forwarder/milestones').set(H).send({ type: 'booking_confirmed', idempotencyKey: 'k1' });
    expect(m2.body.id).toBe(m1.body.id);
    expect((await fw.post('/api/forwarder/milestones').set(H).send({ type: 'departed', location: 'Nhava Sheva' })).status).toBe(201);
    expect((await fw.post('/api/forwarder/documents').set(H).field('docType', 'mawb').attach('file', makePdf('MAWB', ['x']), 'mawb.pdf')).status).toBe(400); // wrong mode
    expect((await fw.post('/api/forwarder/documents').set(H).field('docType', 'hbl').attach('file', makePdf('HOUSE BILL OF LADING', ['HBL-1']), 'hbl.pdf')).status).toBe(201);
    const w = await fw.get('/api/forwarder/workspace');
    expect(w.body.booking.version).toBe(2);
    expect(w.body.bookingHistory).toHaveLength(1);
    const tl = await ex.get(`/cr/shipments/${shipmentId}`);
    expect(JSON.stringify(tl.body)).toContain('forwarder_reported');
    expect((await fw.post('/api/forwarder/complete').set(H).send({})).status).toBe(200);
  });

  it('withdrawn links stop working', async () => {
    const s2 = await activeShipment(ex, 'air');
    const r = await ex.post(`/cr/shipments/${s2}/forwarder`, { companyName: 'Sky Cargo', contactName: 'Ravi', email: 'ravi@sky.example', role: 'carrier', scope: ['main_carriage'] });
    const tok = r.body.inviteLink.split('#')[1];
    expect((await ex.post(`/cr/forwarder/${r.body.assignment.id}/withdraw`, { reason: 'Changed carrier' })).status).toBe(200);
    expect((await request(app).post('/api/forwarder-access/open').set(H).send({ token: tok })).status).toBe(410);
  });
});

describe('importer read-only tracking', () => {
  it('creates a scoped link that hides value, contacts and unshared items', async () => {
    const r = await ex.post(`/cr/shipments/${shipmentId}/tracking`, { share: { milestones: true, schedule: true, exceptions: true, cargo: false, documents: false, partners: true }, importerName: 'Gulf Buyer', expiresInDays: 30 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    trackToken = r.body.trackingUrl.split('#')[1];
    const v = await request(app).post('/api/track/open').set(H).send({ token: trackToken });
    expect(v.status).toBe(200);
    const s = JSON.stringify(v.body);
    expect(s).not.toContain('1234500');
    expect(s).not.toContain('ops@oceanic.example');
    expect(s).not.toContain('brass'); // cargo not shared
    expect(v.body.schedule.vesselName).toBeNull(); // latest booking version has no vessel
    expect(v.body.partners.some((p: { name: string }) => p.name === 'Oceanic Freight LLP')).toBe(true);
    expect(v.body.milestones.some((m: { label: string }) => /Departed/i.test(m.label))).toBe(true);
    // other exporter cannot manage it, nor attach foreign documents
    expect((await other.get(`/cr/shipments/${shipmentId}/tracking`)).status).toBe(404);
    expect((await ex.patch(`/cr/shipments/${shipmentId}/tracking`, { share: { milestones: true, schedule: true, exceptions: true, cargo: true, documents: true, partners: false }, documentIds: ['doc_notmine'] })).status).toBe(400);
    // the tracking token gives no partner/exporter access
    const agent = request.agent(app);
    await agent.post('/api/track/open').set(H).send({ token: trackToken });
    expect((await agent.get('/api/forwarder/workspace')).status).toBe(401);
    expect((await agent.get(`/api/cr/shipments/${shipmentId}`)).status).toBe(401);
  });

  it('regenerating and revoking invalidates old links', async () => {
    const r = await ex.post(`/cr/shipments/${shipmentId}/tracking`, { share: { milestones: true, schedule: false, exceptions: false, cargo: true, documents: false, partners: false } });
    const newToken = r.body.trackingUrl.split('#')[1];
    expect((await request(app).post('/api/track/open').set(H).send({ token: trackToken })).status).toBe(410);
    expect((await request(app).post('/api/track/open').set(H).send({ token: newToken })).status).toBe(200);
    expect((await ex.post(`/cr/shipments/${shipmentId}/tracking/revoke`, {})).status).toBe(200);
    expect((await request(app).post('/api/track/open').set(H).send({ token: newToken })).status).toBe(410);
    expect((await request(app).post('/api/track/open').set(H).send({ token: 'x'.repeat(43) })).status).toBe(404);
  });
});

describe('analytics & partner performance', () => {
  it('stat() refuses averages below the minimum sample', () => {
    expect(stat([1, 2]).insufficient).toBe(true);
    expect(stat([1, 2]).avg).toBeNull();
    expect(stat([1, 2, 6])).toMatchObject({ n: 3, avg: 3, median: 2, insufficient: false });
  });

  it('computes org-scoped analytics from real records only', async () => {
    const a = await ex.get('/cr/analytics');
    expect(a.status).toBe(200);
    expect(a.body.totals.total).toBe(2);
    expect(a.body.byMode.find((m: { key: string }) => m.key === 'air').n).toBe(1);
    const o = await other.get('/cr/analytics');
    expect(o.body.totals.total).toBe(1);
    expect(JSON.stringify(o.body)).not.toContain('Oceanic');
    const f = await ex.get('/cr/analytics?mode=air');
    expect(f.body.totals.total).toBe(1);
    expect((await ex.get('/cr/analytics?mode=boat')).status).toBe(400);

    const p = await ex.get('/cr/analytics/partners');
    const row = p.body.partners.find((x: { email: string }) => x.email === 'ops@oceanic.example');
    expect(row).toMatchObject({ assigned: 1, accepted: 1, completed: 1, enoughData: false });
    expect(row.responseHours.avg).toBeNull();
    expect((await other.get('/cr/analytics/partners')).body.partners).toHaveLength(0);
  });
});

describe('integrations', () => {
  it('lists government systems as not integrated and refuses unconfigured providers', async () => {
    const r = await ex.get('/cr/integrations');
    expect(r.body.providers.find((p: { id: string }) => p.id === 'icegate').status).toBe('not_integrated');
    delete process.env.INTEGRATION_WEBHOOK_SECRET;
    expect((await ex.post(`/cr/shipments/${shipmentId}/integrations`, { provider: 'webhook', referenceType: 'booking', reference: 'BKG124' })).status).toBe(409);
  });

  it('accepts only correctly signed, fresh webhooks and deduplicates events', async () => {
    process.env.INTEGRATION_WEBHOOK_SECRET = 'test-secret-value';
    const sub = await ex.post(`/cr/shipments/${shipmentId}/integrations`, { provider: 'webhook', referenceType: 'booking', reference: 'bkg 124' });
    expect(sub.status, JSON.stringify(sub.body)).toBe(201);
    const body = JSON.stringify({ subscriptionId: sub.body.id, events: [{ id: 'ev-1', type: 'vessel_departure', description: 'Vessel departed', location: 'INNSA', occurredAt: new Date().toISOString() }] });
    const now = String(Math.floor(Date.now() / 1000));
    const send = (ts: string, sig: string) => request(app).post('/api/integrations-inbound/webhook').set('Content-Type', 'application/json').set('X-CargoSync-Timestamp', ts).set('X-CargoSync-Signature', sig).send(body);
    expect((await send(now, 'deadbeef')).status).toBe(401);
    const old = String(Math.floor(Date.now() / 1000) - 3600);
    expect((await send(old, hmacSha256('test-secret-value', `${old}.${body}`))).status).toBe(401);
    const ok = await send(now, hmacSha256('test-secret-value', `${now}.${body}`));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.created).toBe(1);
    const again = await send(now, hmacSha256('test-secret-value', `${now}.${body}`));
    expect(again.body).toMatchObject({ created: 0, duplicates: 1 });
    const tl = await ex.get(`/cr/shipments/${shipmentId}`);
    expect(JSON.stringify(tl.body)).toContain('external_provider');
    delete process.env.INTEGRATION_WEBHOOK_SECRET;
  });
});
