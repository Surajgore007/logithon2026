import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { desc } from 'drizzle-orm';
import { db } from '../src/db/client';
import { outbox } from '../src/db/schema';
import { makePdf } from '../src/seed/pdf';
import { boot, registerExporter, type Client } from './helpers';

const H = { 'X-Requested-With': 'softlink' };
let ex: Client;
let other: Client;
let shipmentId = '';
let otherShipmentId = '';
let factoryShipmentId = '';
let aid = '';
let token = '';
let privateDocId = '';
let wh: ReturnType<typeof request.agent>;
let app: Awaited<ReturnType<typeof boot>>;

const latestOtp = async () => /code: (\d{6})/.exec((await db().select().from(outbox).orderBy(desc(outbox.createdAt)).limit(1))[0]!.subject ?? '')![1]!;

async function activeShipment(c: Client) {
  const d = await c.post('/cr/shipments', { goodsDescription: '200 cotton cartons' });
  await c.patch(`/cr/shipments/${d.body.id}`, {
    version: d.body.version,
    mode: 'sea',
    destCountry: 'Germany',
    hsNeedsConfirmation: true,
    packages: 20,
    packageType: 'Cartons',
    grossWeightKg: 1200,
  });
  expect((await c.post(`/cr/shipments/${d.body.id}/activate`)).status).toBe(200);
  return d.body.id as string;
}

beforeAll(async () => {
  app = await boot();
  wh = request.agent(app);
  ex = await registerExporter('owner@w-exporter.example', 'Warehouse Test Exports');
  other = await registerExporter('owner@w-other.example', 'Other Warehouse Exports');
  shipmentId = await activeShipment(ex);
  otherShipmentId = await activeShipment(other);
  factoryShipmentId = await activeShipment(ex);
  const up = await ex.upload(`/cr/shipments/${shipmentId}/documents`, makePdf('COMMERCIAL INVOICE', ['Value 2,00,000']), 'invoice.pdf', {
    docType: 'commercial_invoice',
    sharedWithBroker: 'false',
  });
  privateDocId = up.body.id;
});

describe('warehouse / CFS magic link & workflow', () => {
  it('invites warehouse, hides shipment before OTP, verifies 6-digit code', async () => {
    const r = await ex.post(`/cr/shipments/${shipmentId}/warehouse`, {
      facilityName: 'Nhava Sheva CFS',
      contactName: 'Vikram',
      email: 'ops@nhava-cfs.example',
      facilityAddress: 'Plot 12, Dronagiri Node, Navi Mumbai',
      expectedPackages: 20,
      responsibility: 'both',
      stuffingLocation: 'cfs',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    aid = r.body.assignment.id;
    token = r.body.inviteLink.split('#')[1];

    const open = await wh.post('/api/warehouse-access/open').set(H).send({ token });
    expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).not.toContain('cotton');
    expect((await wh.get('/api/warehouse/workspace')).status).toBe(401);

    await wh.post('/api/warehouse-access/send-code').set(H).send({ token });
    const badCode = (await latestOtp()) === '000000' ? '111111' : '000000';
    expect((await wh.post('/api/warehouse-access/verify').set(H).send({ token, code: badCode })).status).toBe(400);
    expect((await wh.post('/api/warehouse-access/verify').set(H).send({ token, code: await latestOtp() })).status).toBe(200);

    const w = await wh.get('/api/warehouse/workspace');
    expect(w.status).toBe(200);
    expect(w.body.shipment.ref).toBeTruthy();
    expect(w.body.shipment.valueMinor).toBeUndefined();
    expect(w.body.assignment.status).toBe('awaiting_response');
  });

  it('enforces shipment & document permissions (no IDOR or unshared doc access)', async () => {
    expect((await wh.get(`/api/warehouse/documents/${privateDocId}/link`)).status).toBe(404);
    expect((await wh.get('/api/broker/workspace')).status).toBe(401);
    expect((await wh.get('/api/transport/workspace')).status).toBe(401);
    expect((await wh.get(`/api/cr/shipments/${otherShipmentId}`)).status).toBe(401);
    expect((await other.get(`/cr/shipments/${shipmentId}/warehouse`)).status).toBe(404);

    // Exporter explicitly shares the document -> now accessible via signed link
    expect((await ex.patch(`/cr/documents/${privateDocId}/warehouse-sharing`, { shared: true })).status).toBe(200);
    const linkRes = await wh.get(`/api/warehouse/documents/${privateDocId}/link`);
    expect(linkRes.status).toBe(200);
    const dl = await wh.get(linkRes.body.url);
    expect(dl.status).toBe(200);

    // Unsharing revokes download immediately
    expect((await ex.patch(`/cr/documents/${privateDocId}/warehouse-sharing`, { shared: false })).status).toBe(200);
    expect((await wh.get(linkRes.body.url)).status).toBe(403);
  });

  it('accepts assignment, records receiving/gate-in, discrepancy, stuffing, duplicate guard, handover & dispute resolution', async () => {
    expect((await wh.post('/api/warehouse/respond').set(H).send({ decision: 'accept' })).status).toBe(200);
    expect((await wh.post('/api/warehouse/messages').set(H).send({ body: 'Please confirm the delivery window' })).status).toBe(201);
    expect((await ex.post(`/cr/warehouse/${aid}/messages`, { body: 'Delivery is expected tomorrow morning' })).status).toBe(201);
    const conversations = await ex.get(`/cr/shipments/${shipmentId}/conversations`);
    const warehouseThread = conversations.body.threads.find((t: { key: string }) => t.key === `wh:${aid}`);
    expect(warehouseThread.items.map((m: { body: string }) => m.body)).toEqual(['Please confirm the delivery window', 'Delivery is expected tomorrow morning']);

    // Upload gate-in slip privately
    const up = await wh
      .post('/api/warehouse/documents')
      .set(H)
      .field('docType', 'cfs_gate_in_slip')
      .field('title', 'Gate-In Slip #44')
      .attach('file', makePdf('CFS GATE IN', ['20 cartons']), 'gatein.pdf');
    expect(up.status).toBe(201);
    const docId = up.body.id;

    // Gate-in & discrepancy with idempotencyKey
    const ms1 = await wh.post('/api/warehouse/milestones').set(H).send({
      type: 'gate_in',
      occurredAt: new Date().toISOString(),
      packagesConfirmed: 19,
      discrepancyCount: 1,
      condition: 'minor_damage',
      remarks: '1 carton corner crushed',
      documentId: docId,
      idempotencyKey: 'gate-in-1',
    });
    expect(ms1.status).toBe(201);

    // Duplicate idempotencyKey returns existing milestone without creating a second event
    const msDup = await wh.post('/api/warehouse/milestones').set(H).send({
      type: 'gate_in',
      occurredAt: new Date().toISOString(),
      idempotencyKey: 'gate-in-1',
    });
    expect(msDup.status).toBe(201);
    expect(msDup.body.id).toBe(ms1.body.id);

    // Optional staging & stuffing with container/seal
    expect(
      (
        await wh.post('/api/warehouse/milestones').set(H).send({
          type: 'stuffing_completed',
          occurredAt: new Date().toISOString(),
          containerNo: 'MSCU1234567',
          sealNo: 'SL998877',
          remarks: 'Stuffed into 20ft container',
        })
      ).status,
    ).toBe(201);

    // Digital handover -> dispute blocks completion -> resolve -> complete
    const h = await wh.post('/api/warehouse/handover').set(H).send({
      receiverName: 'Port Terminal Gate',
      receiverOrg: 'JNPT Terminal',
      packages: 20,
      condition: 'intact',
      containerNo: 'MSCU1234567',
      sealNo: 'SL998877',
    });
    expect(h.status).toBe(201);
    expect((await ex.post(`/cr/warehouse/${aid}/handovers/${h.body.id}/ack`, { decision: 'dispute', note: 'Seal photo missing' })).status).toBe(200);
    expect((await wh.post('/api/warehouse/complete').set(H).send({})).status).toBe(409);
    expect((await ex.post(`/cr/warehouse/${aid}/handovers/${h.body.id}/ack`, { decision: 'resolve', note: 'Seal photo verified' })).status).toBe(200);
    expect((await wh.post('/api/warehouse/complete').set(H).send({})).status).toBe(200);

    // Verify exporter timeline has warehouse events
    const det = await ex.get(`/cr/shipments/${shipmentId}`);
    expect(det.body.events.some((e: { source: string }) => e.source === 'warehouse_evidence')).toBe(true);
    expect(det.body.events.some((e: { source: string }) => e.source === 'handover_disputed')).toBe(true);
    expect(det.body.events.some((e: { source: string }) => e.source === 'receiving_party_ack')).toBe(true);
  });

  it('supports factory stuffing (no CFS stuffing), rejection, reissue and revocation', async () => {
    const f = await ex.post(`/cr/shipments/${factoryShipmentId}/warehouse`, {
      facilityName: 'Bhiwandi Staging Hub',
      contactName: 'Meera',
      email: 'meera@staging.example',
      facilityAddress: 'Bhiwandi MIDC',
      responsibility: 'staging',
      stuffingLocation: 'factory',
    });
    expect(f.status).toBe(201);
    const fAid = f.body.assignment.id;
    const oldToken = f.body.inviteLink.split('#')[1];

    // Reissue invalidates old link
    const re = await ex.post(`/cr/warehouse/${fAid}/reissue`);
    expect(re.status).toBe(201);
    const newToken = re.body.inviteLink.split('#')[1];
    expect((await request(app).post('/api/warehouse-access/open').set(H).send({ token: oldToken })).status).toBe(410);

    const w2 = request.agent(app);
    await w2.post('/api/warehouse-access/send-code').set(H).send({ token: newToken });
    await w2.post('/api/warehouse-access/verify').set(H).send({ token: newToken, code: await latestOtp() });
    expect((await w2.get('/api/warehouse/workspace')).status).toBe(200);

    // Revoking immediately kills active session and link
    expect((await ex.post(`/cr/warehouse/${fAid}/withdraw`, { reason: 'Switched to direct port gate-in' })).status).toBe(200);
    expect((await w2.get('/api/warehouse/workspace')).status).toBe(401);
    expect((await request(app).post('/api/warehouse-access/open').set(H).send({ token: newToken })).status).toBe(410);
  });
});
