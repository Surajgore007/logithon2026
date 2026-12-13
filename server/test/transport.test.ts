import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { desc } from 'drizzle-orm';
import { db } from '../src/db/client';
import { outbox } from '../src/db/schema';
import { makePdf } from '../src/seed/pdf';
import { boot, registerExporter, type Client } from './helpers';

/** Smoke checks for the transporter magic-link workspace (no account): access, restrictions, core flow. */
const H = { 'X-Requested-With': 'softlink' };
let ex: Client;
let other: Client;
let shipmentId = '';
let otherShipmentId = '';
let aid = '';
let token = '';
let privateDocId = '';
let tr: ReturnType<typeof request.agent>;
let app: Awaited<ReturnType<typeof boot>>;

const latestOtp = async () => /code: (\d{6})/.exec((await db().select().from(outbox).orderBy(desc(outbox.createdAt)).limit(1))[0]!.subject ?? '')![1]!;
async function activeShipment(c: Client) {
  const d = await c.post('/cr/shipments', { goodsDescription: '100 wooden chairs' });
  await c.patch(`/cr/shipments/${d.body.id}`, { version: d.body.version, mode: 'sea', destCountry: 'United Arab Emirates', hsNeedsConfirmation: true, packages: 10, packageType: 'Crates', grossWeightKg: 850 });
  expect((await c.post(`/cr/shipments/${d.body.id}/activate`)).status).toBe(200);
  return d.body.id as string;
}

beforeAll(async () => {
  app = await boot();
  tr = request.agent(app);
  ex = await registerExporter('owner@t-exporter.example', 'Transport Test Exports');
  other = await registerExporter('owner@t-other.example', 'Other Transport Exports');
  shipmentId = await activeShipment(ex);
  otherShipmentId = await activeShipment(other);
  const up = await ex.upload(`/cr/shipments/${shipmentId}/documents`, makePdf('COMMERCIAL INVOICE', ['Value 1,00,000']), 'invoice.pdf', { docType: 'commercial_invoice', sharedWithBroker: 'false' });
  privateDocId = up.body.id;
});

describe('transporter magic link', () => {
  it('exporter generates a link; nothing is revealed before the emailed code', async () => {
    const r = await ex.post(`/cr/shipments/${shipmentId}/transport`, { businessName: 'Shree Roadways', contactName: 'Ramesh', email: 'ops@shree-roadways.example', pickupAddress: 'Plot 4, MIDC Bhiwandi', deliveryLocation: 'CFS, Nhava Sheva' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    aid = r.body.assignmentId;
    token = r.body.link.split('#')[1];
    const open = await tr.post('/api/transport-access/open').set(H).send({ token });
    expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).not.toContain('chairs');
    expect((await tr.get('/api/transport/workspace')).status).toBe(401);
    await tr.post('/api/transport-access/send-code').set(H).send({ token });
    expect((await tr.post('/api/transport-access/verify').set(H).send({ token, code: (await latestOtp()) === '000000' ? '111111' : '000000' })).status).toBe(400);
    expect((await tr.post('/api/transport-access/verify').set(H).send({ token, code: await latestOtp() })).status).toBe(200);
    const w = await tr.get('/api/transport/workspace');
    expect(w.status).toBe(200);
    expect(w.body.shipment.ref).toBeTruthy();
    expect(w.body.shipment.valueMinor).toBeUndefined();
    expect(w.body.assignment.status).toBe('awaiting_response');
  });

  it('transporter is restricted to its own assignment', async () => {
    expect((await tr.get(`/api/transport/documents/${privateDocId}/link`)).status).toBe(404);
    expect((await tr.get('/api/broker/workspace')).status).toBe(401);
    expect((await tr.get(`/api/cr/shipments/${otherShipmentId}`)).status).toBe(401);
    expect((await other.get(`/cr/shipments/${shipmentId}/transport`)).status).toBe(404);
  });

  it('accept → vehicle → pickup → handover → acknowledgement → complete', async () => {
    expect((await tr.post('/api/transport/respond').set(H).send({ decision: 'accept' })).status).toBe(200);
    expect((await tr.post('/api/transport/messages').set(H).send({ body: 'Truck is assigned for pickup' })).status).toBe(201);
    expect((await ex.post(`/cr/transport/${aid}/messages`, { body: 'Please confirm the pickup time' })).status).toBe(201);
    const conversations = await ex.get(`/cr/shipments/${shipmentId}/conversations`);
    const transportThread = conversations.body.threads.find((t: { key: string }) => t.key === `tr:${aid}`);
    expect(transportThread.items.map((m: { body: string }) => m.body)).toEqual(['Truck is assigned for pickup', 'Please confirm the pickup time']);
    expect((await tr.post('/api/transport/milestones').set(H).send({ type: 'picked_up', occurredAt: new Date().toISOString() })).status).toBe(409);
    expect((await tr.post('/api/transport/vehicles').set(H).send({ regNo: 'MH 04 AB 1234', category: 'hcv', ownership: 'owned', driverName: 'Suresh', driverPhone: '+919812345678' })).status).toBe(201);
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/S28AAAAASUVORK5CYII=', 'base64');
    const evidence = await tr.post('/api/transport/documents').set(H)
      .field('docType', 'transport_other')
      .field('title', 'Pickup photo evidence')
      .attach('file', photo, 'pickup.png');
    expect(evidence.status, JSON.stringify(evidence.body)).toBe(201);
    const pickup = await tr.post('/api/transport/milestones').set(H).send({
      type: 'picked_up', occurredAt: new Date().toISOString(), packages: 10, documentId: evidence.body.id,
    });
    expect(pickup.status, JSON.stringify(pickup.body)).toBe(201);
    expect(pickup.body.source).toBe('transporter_evidence');

    const transport = await ex.get(`/cr/shipments/${shipmentId}/transport`);
    const pickupView = transport.body.current.milestones.find((m: { id: string }) => m.id === pickup.body.id);
    expect(pickupView.documentId).toBe(evidence.body.id);
    expect(transport.body.current.documents.some((doc: { id: string; filename: string }) => doc.id === evidence.body.id && doc.filename === 'pickup.png')).toBe(true);
    const signed = await ex.get(`/cr/documents/${evidence.body.id}/link?mode=inline`);
    expect(signed.status).toBe(200);
    const image = await request(app).get(signed.body.url);
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toContain('image/png');
    expect(image.headers['content-disposition']).toContain('inline');
    const h = await tr.post('/api/transport/handover').set(H).send({ receiverName: 'CFS gate', location: 'CFS, Nhava Sheva', handedAt: new Date().toISOString(), packages: 10 });
    expect(h.status, JSON.stringify(h.body)).toBe(201);
    expect((await tr.post('/api/transport/complete').set(H).send({})).status).toBe(409);
    expect((await ex.post(`/cr/transport/${aid}/handovers/${h.body.id}/ack`, { decision: 'dispute', note: 'Only 9 crates received' })).status).toBe(200);
    expect((await tr.post('/api/transport/complete').set(H).send({})).status).toBe(409);
    expect((await ex.post(`/cr/transport/${aid}/handovers/${h.body.id}/ack`, { decision: 'resolve', note: 'Tenth crate found at gate' })).status).toBe(200);
    expect((await tr.post('/api/transport/complete').set(H).send({})).status).toBe(200);
    const det = await ex.get(`/cr/shipments/${shipmentId}`);
    expect(det.body.events.some((e: { source: string }) => e.source === 'transporter_reported')).toBe(true);
  });

  it('a revoked link and its session stop working', async () => {
    const s2 = await activeShipment(ex);
    const r = await ex.post(`/cr/shipments/${s2}/transport`, { businessName: 'Fast Movers', contactName: 'Anil', email: 'anil@fast.example', pickupAddress: 'Plot 9, Taloja MIDC', deliveryLocation: 'JNPT' });
    const t2 = r.body.link.split('#')[1];
    expect((await ex.post(`/cr/transport/${r.body.assignmentId}/withdraw`, { reason: 'Found another transporter' })).status).toBe(200);
    expect((await request(app).post('/api/transport-access/open').set(H).send({ token: t2 })).status).toBe(410);
  });
});
