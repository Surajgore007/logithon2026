/**
 * End-to-end smoke test: boots the API on a throwaway database, seeds demo data and walks
 * through the main collaboration flows over real HTTP. Run with `npm run smoke`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.removeAllListeners('warning');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'logiconnect-smoke-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'smoke.db');
process.env.AUTO_SEED = 'false';

const { seedDemoData, DEMO_API_KEY, DEMO_GUEST_TOKEN, DEMO_PASSWORD } = await import('../db/seed');
const { createApp } = await import('../app');
const { runScheduler } = await import('../jobs/scheduler');
const { scalar, db } = await import('../db');
const { sign } = await import('../modules/integrations/webhooks.service');

seedDemoData();
const server = createApp().listen(0);
const base = `http://localhost:${(server.address() as AddressInfo).port}/api`;

let passed = 0;
const failures: string[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  ✗ ${name}\n      ${(e as Error).message}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function call(method: string, p: string, opts: { token?: string; body?: unknown; form?: FormData; apiKey?: string; expect?: number } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.apiKey) headers['x-api-key'] = opts.apiKey;
  let body: FormData | string | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(base + p, { method, headers, body });
  const text = await res.text();
  const data = text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
  const expect = opts.expect ?? (res.ok ? res.status : 200);
  if (res.status !== expect) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data as any;
}
const login = async (email: string) => (await call('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } })).token as string;

console.log('LogiConnect smoke test');
const priya = await login('priya@shreetextiles.in');
const arjun = await login('arjun@moradabadbrass.in');
const oceanic = await login('ops@oceanic.example.in');
const western = await login('ops@western.example.in');
let requestId = '';
let quoteId = '';
let shipmentId = '';
let taskId = '';

await step('dashboard renders for exporter and provider', async () => {
  const d = await call('GET', '/dashboard', { token: priya });
  assert(d.role === 'exporter' && d.kpis.activeShipments >= 2, 'exporter KPIs');
  const p = await call('GET', '/dashboard', { token: oceanic });
  assert(p.role === 'provider', 'provider dashboard');
});

await step('directory filters by category and lane', async () => {
  const list = await call('GET', '/providers?category=customs_broker&verified=true', { token: priya });
  assert(list.length >= 3 && list.every((p: any) => p.profile.categories.includes('customs_broker') && p.verified), 'filtered list');
});

await step('smart matching ranks a nearby, lane-experienced provider first', async () => {
  const m = await call('POST', '/match', {
    token: priya,
    body: { category: 'freight_forwarder', mode: 'sea', originCity: 'Mumbai', originPort: 'INNSA', destinationCountry: 'Germany', cargoType: 'hazardous' },
  });
  assert(m.criteria.tradeLane === 'europe', 'lane derived from country');
  assert(m.results[0].provider.name === 'Oceanic Freight Forwarders', `top match was ${m.results[0]?.provider.name}`);
  assert(m.results[0].reasons.length > 2 && m.results[0].score > m.results.at(-1).score, 'explainable ranking');
});

await step('exporter raises a request and auto-invites matched providers', async () => {
  const r = await call('POST', '/requests', {
    token: priya,
    expect: 201,
    body: {
      category: 'transporter',
      title: 'Container haulage Bhiwandi → JNPT',
      mode: 'sea',
      cargo_type: 'engineering',
      origin_city: 'Bhiwandi',
      origin_port: 'INNSA',
      destination_country: 'Germany',
      invite_provider_ids: [],
      auto_invite_top: 3,
    },
  });
  requestId = r.request.id;
  assert(r.invites.length === 3, 'three invites');
  assert(r.invites.some((i: any) => i.name === 'Western Express Carriers'), 'Western Express invited');
});

await step('provider sees the invitation and submits a quote', async () => {
  const list = await call('GET', '/requests', { token: western });
  assert(list.some((r: any) => r.id === requestId), 'request visible to invited provider');
  const q = await call('POST', `/requests/${requestId}/quotes`, {
    token: western,
    expect: 201,
    body: { amount: 18500, currency: 'INR', transit_days: 1, line_items: [{ description: 'Trailer', amount: 18500 }] },
  });
  quoteId = q.id;
});

await step('a non-invited provider cannot see the private request', async () => {
  await call('GET', `/requests/${requestId}`, { token: oceanic, expect: 403 });
});

await step('accepting the quote creates the shipment workspace with assigned tasks', async () => {
  const a = await call('POST', `/quotes/${quoteId}/accept`, { token: priya });
  shipmentId = a.shipmentId;
  assert(a.tasksCreated >= 2, `tasks created: ${a.tasksCreated}`);
  const s = await call('GET', `/shipments/${shipmentId}`, { token: western });
  assert(s.access.roles.includes('transporter'), 'provider is a party');
  taskId = s.tasks.find((t: any) => t.milestone_code === 'PICKED_UP').id;
});

await step('provider acknowledges and completes a task, which completes its milestone', async () => {
  await call('POST', `/tasks/${taskId}/acknowledge`, { token: western });
  await call('PATCH', `/tasks/${taskId}`, { token: western, body: { status: 'completed', note: 'Picked up' } });
  const s = await call('GET', `/shipments/${shipmentId}`, { token: priya });
  assert(s.milestones.find((m: any) => m.code === 'PICKED_UP').status === 'done', 'milestone done');
  assert(s.shipment.status === 'in_progress', `shipment status ${s.shipment.status}`);
});

await step('provider cannot edit milestones it does not own', async () => {
  await call('PATCH', `/shipments/${shipmentId}/milestones/SHIPPING_BILL_FILED`, { token: western, body: { status: 'done' }, expect: 403 });
});

await step('other exporters cannot open the shipment', async () => {
  await call('GET', `/shipments/${shipmentId}`, { token: arjun, expect: 403 });
});

let docId = '';
await step('documents upload with restricted sharing and versioning', async () => {
  const form = new FormData();
  form.append('file', new Blob(['%PDF-1.4 test']), 'LR-001.pdf');
  form.append('doc_type', 'lorry_receipt');
  form.append('visibility', 'restricted');
  form.append('share_with', '[]');
  const d = await call('POST', `/shipments/${shipmentId}/documents`, { token: western, form, expect: 201 });
  docId = d.id;
  assert(d.sha256 && d.version === 1, 'hash and version');
  const form2 = new FormData();
  form2.append('file', new Blob(['%PDF-1.4 test v2']), 'LR-001-rev.pdf');
  form2.append('doc_type', 'lorry_receipt');
  form2.append('replaces_id', docId);
  const v2 = await call('POST', `/shipments/${shipmentId}/documents`, { token: western, form: form2, expect: 201 });
  assert(v2.version === 2, 'second version');
  const versions = await call('GET', `/documents/${v2.id}/versions`, { token: priya });
  assert(versions.length === 2 && versions[1].status === 'superseded', 'old version superseded');
  docId = v2.id;
});

await step('exporter reviews and downloads the document', async () => {
  const r = await call('POST', `/documents/${docId}/review`, { token: priya, body: { status: 'approved' } });
  assert(r.status === 'approved', 'approved');
  const res = await fetch(`${base}/documents/${docId}/download`, { headers: { authorization: `Bearer ${priya}` } });
  assert(res.ok && (await res.text()).includes('v2'), 'download content');
});

await step('shipment chat with queries and resolution', async () => {
  const { conversationId } = await call('GET', `/shipments/${shipmentId}/conversation`, { token: western });
  const m = await call('POST', `/conversations/${conversationId}/messages`, { token: western, expect: 201, body: { body: 'Gate pass not received?', kind: 'query' } });
  const convs = await call('GET', '/conversations', { token: priya });
  assert(convs.find((c: any) => c.id === conversationId).open_queries === 1, 'open query counted');
  const resolved = await call('POST', `/messages/${m.id}/resolve`, { token: priya });
  assert(resolved.query_status === 'resolved', 'resolved');
});

await step('partner REST API: list shipments and push milestone events with an API key', async () => {
  const me = await call('GET', '/v1/me', { apiKey: DEMO_API_KEY });
  assert(me.org.name === 'Swift Customs Brokers', 'api key org');
  const list = await call('GET', '/v1/shipments', { apiKey: DEMO_API_KEY });
  const s = list.data.find((x: any) => x.title.startsWith('Brass planters'));
  assert(s, 'shipment visible to CHA');
  const r = await call('POST', `/v1/shipments/${s.ref}/events`, {
    apiKey: DEMO_API_KEY,
    body: [{ code: 'ARRIVED', status: 'done' }],
  });
  assert(r.results[0].ok === false, 'CHA cannot mark arrival (not its milestone)');
  await call('GET', '/v1/shipments', { apiKey: 'lck_invalid', expect: 401 });
});

await step('CSV import of milestones with header aliases and dry run', async () => {
  const s = await call('GET', `/shipments/${shipmentId}`, { token: priya });
  const csv = `Job No,Event,State,Event Date,Place,Remarks\n${s.shipment.ref},GATE_IN,done,12/12/2026 14:30,JNPT,Gated in\n${s.shipment.ref},NOPE,done,,,\n`;
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'events.csv');
  const dry = await call('POST', '/integrations/imports/milestones?dry_run=true', { token: western, form });
  assert(dry.ok_rows === 1 && dry.error_rows === 1, `dry run ${dry.ok_rows}/${dry.error_rows}`);
  const after = await call('GET', `/shipments/${shipmentId}`, { token: priya });
  assert(after.milestones.find((m: any) => m.code === 'GATE_IN').status !== 'done', 'dry run changed nothing');
  const form2 = new FormData();
  form2.append('file', new Blob([csv], { type: 'text/csv' }), 'events.csv');
  const real = await call('POST', '/integrations/imports/milestones', { token: western, form: form2 });
  assert(real.ok_rows === 1, 'imported');
});

await step('secure guest link lets a partner update without an account', async () => {
  const v = await call('GET', `/guest/${DEMO_GUEST_TOKEN}`);
  assert(v.task.title && v.shipment.ref, 'guest view');
  const t = await call('POST', `/guest/${DEMO_GUEST_TOKEN}/task`, { body: { status: 'acknowledged' } });
  assert(t.status === 'acknowledged', 'acknowledged via link');
  await call('GET', '/guest/not-a-real-token', { expect: 404 });
});

await step('webhooks are delivered with a valid HMAC signature', async () => {
  const received: { sig: string; body: string }[] = [];
  const receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ sig: String(req.headers['x-logiconnect-signature']), body });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => receiver.listen(0, r));
  const url = `http://localhost:${(receiver.address() as AddressInfo).port}/hook`;
  const hook = await call('POST', '/integrations/webhooks', { token: western, expect: 201, body: { url, events: ['task.updated'] } });
  assert(hook.secret.startsWith('whsec_'), 'secret returned once');
  const s = await call('GET', `/shipments/${shipmentId}`, { token: priya });
  const transporterId = s.parties.find((p: any) => p.role === 'transporter').org_id;
  const open = await call('POST', `/shipments/${shipmentId}/tasks`, {
    token: priya,
    expect: 201,
    body: { title: 'Share container photos', assignee_org_id: transporterId, category: 'transporter' },
  });
  await call('PATCH', `/tasks/${open.id}`, { token: western, body: { status: 'acknowledged' } });
  for (let i = 0; i < 40 && !received.length; i++) await new Promise((r) => setTimeout(r, 50));
  receiver.close();
  assert(received.length === 1, `deliveries received: ${received.length}`);
  assert(received[0].sig === sign(hook.secret, received[0].body), 'signature verifies');
  assert(JSON.parse(received[0].body).event === 'task.updated', 'event name');
});

await step('scheduler raises delayed-milestone and missing-document exceptions once', async () => {
  const first = runScheduler();
  assert(first > 0, 'conditions found');
  const marks = scalar<number>('SELECT COUNT(*) FROM scheduler_marks');
  runScheduler();
  assert(scalar<number>('SELECT COUNT(*) FROM scheduler_marks') === marks, 'idempotent');
  await new Promise((r) => setTimeout(r, 50));
  const n = await call('GET', '/notifications', { token: priya });
  assert(n.items.some((x: any) => x.severity === 'critical' && /delayed/.test(x.title)), 'delayed milestone exception');
});

await step('validation errors are reported clearly', async () => {
  const r = await call('POST', '/shipments', { token: priya, body: { title: 'x' }, expect: 400 });
  assert(r.error === 'Validation failed' && r.details.length, 'validation details');
});

server.close();
db.close();
try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {
  /* Windows may hold the WAL file briefly; the OS temp cleaner will remove it */
}
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
