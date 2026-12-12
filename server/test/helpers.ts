import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { initDb, db } from '../src/db/client';
import { users } from '../src/db/schema';
import { buildApp } from '../src/app';
import { registerNotificationListeners } from '../src/modules/notifications/service';
import { registerWebhookListener } from '../src/modules/integrations/webhooks';

export const PASSWORD = 'Softlink@2026';
let app: Express | null = null;

/** Fresh, empty in-memory database (NODE_ENV=test → PGlite memory://). No demo data. */
export async function boot() {
  if (app) return app;
  await initDb();
  registerNotificationListeners();
  registerWebhookListener();
  app = buildApp();
  return app;
}

/** Register a real exporter account through the API and return a signed-in client. */
export async function registerExporter(email: string, company: string) {
  const a = await boot();
  const r = await request(a).post('/api/auth/register').set('X-Requested-With', 'softlink').send({
    orgKind: 'exporter', orgName: company, name: 'Test Owner', email, password: PASSWORD, city: 'Mumbai', state: 'Maharashtra', categories: [], consent: true, locale: 'en',
  });
  if (r.status !== 201) throw new Error(`register failed: ${r.status} ${JSON.stringify(r.body)}`);
  return login(email);
}

export interface Client {
  token: string;
  orgId: string;
  get(path: string): request.Test;
  post(path: string, body?: object): request.Test;
  patch(path: string, body?: object): request.Test;
  put(path: string, body?: object): request.Test;
  del(path: string): request.Test;
  upload(path: string, file: Buffer, filename: string, fields?: Record<string, string>): request.Test;
}

export async function login(email: string): Promise<Client> {
  const a = await boot();
  const r = await request(a).post('/api/auth/login').set('X-Requested-With', 'softlink').send({ email, password: PASSWORD });
  if (r.status !== 200 || !r.body.accessToken) throw new Error(`login ${email} failed: ${r.status} ${JSON.stringify(r.body)}`);
  const token = r.body.accessToken as string;
  const h = (t: request.Test) => t.set('Authorization', `Bearer ${token}`).set('X-Requested-With', 'softlink');
  const [u] = await db().select().from(users).where(eq(users.email, email));
  return {
    token,
    orgId: u!.orgId,
    get: (p) => h(request(a).get('/api' + p)),
    post: (p, b) => h(request(a).post('/api' + p)).send(b ?? {}),
    patch: (p, b) => h(request(a).patch('/api' + p)).send(b ?? {}),
    put: (p, b) => h(request(a).put('/api' + p)).send(b ?? {}),
    del: (p) => h(request(a).delete('/api' + p)),
    upload: (p, file, filename, fields = {}) => {
      let t = h(request(a).post('/api' + p)).attach('file', file, filename);
      for (const [k, v] of Object.entries(fields)) t = t.field(k, v);
      return t;
    },
  };
}

/** The first user (owner) of an organisation, for logging in as a provider picked by the matcher. */
export async function emailOfOrg(orgId: string) {
  const [u] = await db().select({ email: users.email }).from(users).where(eq(users.orgId, orgId));
  if (!u) throw new Error('no user for org ' + orgId);
  return u.email;
}

export const raw = async () => request(await boot());
export const inDays = (d: number) => new Date(Date.now() + d * 86400_000).toISOString();
