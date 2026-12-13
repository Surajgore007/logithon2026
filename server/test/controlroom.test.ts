import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { desc, sql } from 'drizzle-orm';
import { db } from '../src/db/client';
import { outbox } from '../src/db/schema';
import { importNoticeIndex } from '../src/modules/controlroom/registry';
import { makePdf } from '../src/seed/pdf';
import { boot, raw, registerExporter, type Client } from './helpers';

/**
 * Critical smoke checks for the exporter ↔ Customs Broker control room (fresh, empty database).
 * The registry fixture below mimics the *structure* of the official notice table; its rows are
 * test fixtures only and never reach a real database.
 */
const fixture = (rows: [string, string, string][]) =>
  `<table><tbody>${rows.map(([d, no, subj], i) => `<tr><td>${i + 1}</td><td>${d}</td><td>${no}</td><td><a href="/writereaddata/images/publicnotice/t${i}.pdf" title="${subj}">${subj}</a></td><td></td></tr>`).join('')}</tbody></table>`;

let ex: Client;
let other: Client;
let shipmentId = '';
let assignmentId = '';
let token = '';
let broker: ReturnType<typeof request.agent>;
const H = { 'X-Requested-With': 'softlink' };

async function latestOtp() {
  const [m] = await db().select().from(outbox).orderBy(desc(outbox.createdAt)).limit(1);
  return /code: (\d{6})/.exec(m!.subject ?? '')![1]!;
}

beforeAll(async () => {
  const app = await boot();
  broker = request.agent(app);
  ex = await registerExporter('owner@test-exporter.example', 'Test Furniture Exports');
  other = await registerExporter('owner@other-exporter.example', 'Other Exports');
  await importNoticeIndex({
    url: 'https://mumbaicustomszone1.gov.in/notice/test-fixture',
    title: 'TEST FIXTURE',
    retrievedAt: new Date(),
    html: fixture([
      ['07/12/2026', 'Notice No. 1', 'lifetime validity notice for M/s Good Clearing Pvt. Ltd., (CB No. 11/9001, PAN No. AAAAA1111A)'],
      ['31/08/2026', 'Order No. 2', 'Suspension Order No. 02 dated 31.08.2026 of Customs Broker M/s Bad Logistics Private Limited (Licence No. 11/9002)'],
      ['10/09/2026', 'Order No. 3', 'Order No. 3 under Regulation 16(2): suspension revocation for M/s Bad Logistics Private Limited'],
    ]),
  });
});

describe('exporter journey', () => {
  it('a new account starts empty – no demo shipments', async () => {
    const o = await ex.get('/cr/overview');
    expect(o.status).toBe(200);
    expect(o.body.counts).toEqual({ active: 0, drafts: 0, needAction: 0 });
    expect((await ex.get('/cr/shipments')).body).toEqual([]);
  });

  it('saves a draft with missing fields, then creates the shipment once the minimum is there', async () => {
    const d = await ex.post('/cr/shipments', { goodsDescription: '100 wooden chairs' });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    shipmentId = d.body.id;
    expect(d.body.ref).toMatch(/^EX-\d{2}-\d{5}$/);
    const early = await ex.post(`/cr/shipments/${shipmentId}/activate`);
    expect(early.status).toBe(400);
    const p = await ex.patch(`/cr/shipments/${shipmentId}`, { version: d.body.version, mode: 'sea', destCountry: 'United Arab Emirates', hsNeedsConfirmation: true, packages: 10, packageType: 'Crates', grossWeightKg: 850 });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const a = await ex.post(`/cr/shipments/${shipmentId}/activate`);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const det = await ex.get(`/cr/shipments/${shipmentId}`);
    expect(det.body.milestones.map((m: { status: string }) => m.status)).toEqual(['not_started', 'not_started', 'not_reported', 'not_reported', 'pending']);
    expect(det.body.events[0].summary).toContain('created');
  });

  it('uploads a document privately; another company cannot see it', async () => {
    const up = await ex.upload(`/cr/shipments/${shipmentId}/documents`, makePdf('COMMERCIAL INVOICE', ['Invoice 1']), 'invoice.pdf', { docType: 'commercial_invoice', sharedWithBroker: 'true' });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const po = await ex.upload(`/cr/shipments/${shipmentId}/documents`, makePdf('PURCHASE ORDER', ['PO 1']), 'po.pdf', { docType: 'purchase_order', sharedWithBroker: 'false' });
    expect(po.status).toBe(201);
    expect((await other.get(`/cr/shipments/${shipmentId}`)).status).toBe(404);
    expect((await other.get(`/cr/documents/${up.body.id}/link`)).status).toBe(404);
    const link = await ex.get(`/cr/documents/${up.body.id}/link`);
    expect(link.status).toBe(200);
    const http0 = await raw();
    const file = await http0.get(link.body.url);
    expect(file.status).toBe(200);
    expect(file.headers['cache-control']).toContain('no-store');
    const forged = link.body.url.replace(/.$/, (c: string) => (c === 'a' ? 'b' : 'a'));
    expect((await http0.get(forged)).status).toBe(403);
  });
});

describe('registry lookup', () => {
  it('matched, adverse, name-only notices and no-match are reported honestly', async () => {
    const good = await ex.get('/cr/registry/lookup?licence=CB No. 11/9001');
    expect(good.body.outcome).toBe('matched');
    expect(good.body.disclaimer).toContain('not a live government verification');
    expect(JSON.stringify(good.body)).not.toContain('AAAAA1111A');
    const bad = await ex.get('/cr/registry/lookup?licence=11/9002');
    expect(bad.body.outcome).toBe('adverse');
    expect(bad.body.nameMatchedEvents[0].type).toBe('suspension_revoked');
    expect(bad.body.message).toContain('gives no licence number');
    const none = await ex.get('/cr/registry/lookup?licence=11/12345');
    expect(none.body.outcome).toBe('no_match');
    expect(none.body.message).toContain('does not automatically mean');
  });

  it('assigning a broker without a clean match needs explicit acknowledgement', async () => {
    const body = { businessName: 'Bad Logistics Pvt Ltd', licenceNo: '11/9002', contactName: 'A Broker', email: 'x@bad.example' };
    const r = await ex.post(`/cr/shipments/${shipmentId}/broker`, body);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('registry_acknowledgement_needed');
  });
});

describe('broker invitation and workspace', () => {
  it('assigns and invites the broker; the link reveals nothing before the email code', async () => {
    const a = await ex.post(`/cr/shipments/${shipmentId}/broker`, { businessName: 'Good Clearing Pvt Ltd', licenceNo: '11/9001', contactName: 'Ravi', email: 'ravi@goodclearing.example', station: 'JNCH Nhava Sheva' });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    assignmentId = a.body.id;
    const inv = await ex.post(`/cr/broker-assignments/${assignmentId}/invitations`);
    expect(inv.status, JSON.stringify(inv.body)).toBe(201);
    expect(inv.body.link).toContain('/invite#');
    token = inv.body.link.split('#')[1];
    const open = await broker.post('/api/broker-access/open').set(H).send({ token });
    expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).not.toMatch(/chair|Furniture|EX-/i);
    expect((await broker.get('/api/broker/workspace')).status).toBe(401);
    await broker.post('/api/broker-access/send-code').set(H).send({ token });
    const wrong = await broker.post('/api/broker-access/verify').set(H).send({ token, code: '000000' === (await latestOtp()) ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    const ok = await broker.post('/api/broker-access/verify').set(H).send({ token, code: await latestOtp() });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(String(ok.headers['set-cookie'])).toMatch(/HttpOnly/i);
  });

  it('the broker sees only the shared documents of the assigned shipment', async () => {
    const w = await broker.get('/api/broker/workspace');
    expect(w.status).toBe(200);
    expect(w.body.shipment.id).toBe(shipmentId);
    expect(w.body.documents.map((d: { docType: string }) => d.docType)).toEqual(['commercial_invoice']);
    const other2 = await other.post('/cr/shipments', { goodsDescription: 'Spices' });
    expect((await broker.get(`/api/broker/documents/${other2.body.id}/link`)).status).toBe(404);
    expect((await broker.get('/api/cr/shipments')).status).toBe(401);
  });

  it('broker requests information; exporter responds with a new version; broker resolves', async () => {
    const w = await broker.get('/api/broker/workspace');
    const inv = w.body.documents[0];
    const corr = await broker.post(`/api/broker/documents/${inv.id}/review`).set(H).send({ status: 'correction_requested', note: 'Net weight missing on invoice' });
    expect(corr.status, JSON.stringify(corr.body)).toBe(200);
    const req = await broker.post('/api/broker/requests').set(H).send({ kind: 'info_request', category: 'hs_code', title: 'Confirm HS code', details: 'Are the chairs upholstered?' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    const ov = await ex.get('/cr/overview');
    expect(ov.body.counts.needAction).toBe(1);
    const v2 = await ex.upload(`/cr/shipments/${shipmentId}/documents`, makePdf('COMMERCIAL INVOICE', ['Invoice 1 rev']), 'invoice-v2.pdf', { docType: 'commercial_invoice', sharedWithBroker: 'true', replacesDocumentId: inv.id });
    expect(v2.status).toBe(201);
    expect(v2.body.version).toBe(2);
    const reply = await ex.post(`/cr/requests/${req.body.id}/messages`, { body: 'Not upholstered – plain wooden chairs.', documentId: v2.body.id });
    expect(reply.body.status).toBe('responded');
    const conversations = await ex.get(`/cr/shipments/${shipmentId}/conversations`);
    const requestThread = conversations.body.threads.find((t: { key: string }) => t.key === `req:${req.body.id}`);
    expect(requestThread.items.at(-1).attachment).toMatchObject({ id: v2.body.id, title: v2.body.title, filename: v2.body.filename });
    const inbox = await ex.get('/cr/conversations');
    expect(inbox.body.threads.some((t: { shipmentId: string; key: string }) => t.shipmentId === shipmentId && t.key === `req:${req.body.id}`)).toBe(true);
    expect((await other.get('/cr/conversations')).body.threads.some((t: { shipmentId: string }) => t.shipmentId === shipmentId)).toBe(false);
    expect((await ex.get(`/cr/documents/${v2.body.id}/link`)).status).toBe(200);
    const res = await broker.post(`/api/broker/requests/${req.body.id}/status`).set(H).send({ status: 'resolved', note: 'HS 9401 61 confirmed' });
    expect(res.status).toBe(200);
    const det = await ex.get(`/cr/shipments/${shipmentId}`);
    const versions = det.body.documents.filter((d: { docType: string }) => d.docType === 'commercial_invoice');
    expect(versions.map((d: { status: string }) => d.status).sort()).toEqual(['awaiting_review', 'superseded']);
  });

  it('customs milestones follow the evidence rules; the exporter sees them attributed to the broker', async () => {
    expect((await broker.post('/api/broker/milestones/leo').set(H).send({ status: 'issued', eventDate: '2026-12-01' })).status).toBe(409);
    expect((await broker.post('/api/broker/milestones/sb_filing').set(H).send({ status: 'filed' })).status).toBe(400);
    const sb = await broker.post('/api/broker/milestones/sb_filing').set(H).send({ status: 'filed', reference: '1234567', eventDate: '2026-12-10' });
    expect(sb.status, JSON.stringify(sb.body)).toBe(200);
    expect((await broker.post('/api/broker/milestones/examination').set(H).send({ status: 'not_required' })).status).toBe(200);
    expect((await broker.post('/api/broker/milestones/leo').set(H).send({ status: 'issued', eventDate: '2026-12-11' })).status, 'LEO without evidence').toBe(400);
    const leoDoc = await broker.post('/api/broker/documents').set(H).field('docType', 'leo_copy').attach('file', makePdf('LET EXPORT ORDER', ['SB 1234567']), 'leo.pdf');
    expect(leoDoc.status, JSON.stringify(leoDoc.body)).toBe(201);
    const leo = await broker.post('/api/broker/milestones/leo').set(H).send({ status: 'issued', eventDate: '2026-12-11', evidenceDocId: leoDoc.body.id });
    expect(leo.status, JSON.stringify(leo.body)).toBe(200);
    const det = await ex.get(`/cr/shipments/${shipmentId}`);
    const ev = det.body.events.find((e: { eventType: string }) => e.eventType === 'customs.leo');
    expect(ev.summary).toMatch(/^Broker reported: Let Export Order/);
    expect(ev.source).toBe('broker_document');
    expect(ev.actorRole).toBe('Customs Broker');
    const link = await ex.get(`/cr/documents/${leoDoc.body.id}/link`);
    expect((await (await raw()).get(link.body.url)).status).toBe(200);
    expect(JSON.stringify(det.body.events)).not.toMatch(/ICEGATE verified|Customs approved/i);
  });

  it('a change after filing is versioned and flagged to the broker without claiming an amendment', async () => {
    const d = await ex.get(`/cr/shipments/${shipmentId}`);
    const p = await ex.patch(`/cr/shipments/${shipmentId}`, { version: d.body.shipment.version, grossWeightKg: 870 });
    expect(p.status).toBe(200);
    const after = await ex.get(`/cr/shipments/${shipmentId}`);
    expect(after.body.events[0].remarks).toContain('does not amend the filed Shipping Bill');
    expect(after.body.pendingChanges).toHaveLength(1);
    const stale = await ex.patch(`/cr/shipments/${shipmentId}`, { version: d.body.shipment.version, grossWeightKg: 880 });
    expect(stale.status).toBe(409);
  });

  it('revoking access ends the broker session; the old link stays dead; history remains', async () => {
    const r = await ex.post(`/cr/broker-assignments/${assignmentId}/revoke`, { reason: 'Changing broker' });
    expect(r.status).toBe(200);
    expect((await broker.get('/api/broker/workspace')).status).toBe(401);
    const reopen = await broker.post('/api/broker-access/open').set(H).send({ token });
    expect(reopen.status).toBe(410);
    const det = await ex.get(`/cr/shipments/${shipmentId}`);
    expect(det.body.events.some((e: { eventType: string }) => e.eventType === 'customs.sb_filing')).toBe(true);
    expect(det.body.previousBrokers).toHaveLength(1);
  });

  it('an expired invitation is refused and discloses nothing', async () => {
    const a = await ex.post(`/cr/shipments/${shipmentId}/broker`, { businessName: 'Good Clearing Pvt Ltd', licenceNo: '11/9001', contactName: 'Ravi', email: 'ravi@goodclearing.example' });
    const inv = await ex.post(`/cr/broker-assignments/${a.body.id}/invitations`);
    const t = inv.body.link.split('#')[1];
    await db().execute(sql`update broker_invitations set expires_at = now() - interval '1 minute' where assignment_id = ${a.body.id}`);
    const r = await (await raw()).post('/api/broker-access/open').set(H).send({ token: t });
    expect(r.status).toBe(410);
    expect(r.body.error.code).toBe('expired');
    expect(JSON.stringify(r.body)).not.toMatch(/chair|EX-/i);
  });

  it('the timeline is append-only at the database level', async () => {
    const err = await db().execute(sql`delete from shipment_events`).then(() => null, (e: unknown) => e as { cause?: { message?: string } });
    expect(err?.cause?.message ?? String(err)).toMatch(/append-only/);
    const err2 = await db().execute(sql`update shipment_events set summary = 'x'`).then(() => null, (e: unknown) => e as { cause?: { message?: string } });
    expect(err2?.cause?.message ?? String(err2)).toMatch(/append-only/);
  });
});
