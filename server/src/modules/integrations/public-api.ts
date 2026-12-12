import { Router, type NextFunction, type Request, type Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  API_SCOPES, WEBHOOK_EVENTS, milestoneUpdateSchema, quoteCreateSchema, shipmentCreateSchema, shipmentPatchSchema, taskTransitionSchema,
  trackingEventSchema, type ApiScope,
} from '@softlink/shared';
import { config } from '../../config';
import { db } from '../../db/client';
import { apiKeys, idempotencyKeys, milestones, organizations } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { sha256 } from '../../lib/crypto';
import { AppError, notFound, unauthorized } from '../../lib/errors';
import { actor, idempotency, param, parse, q } from '../../lib/http';
import { metaFromForm, upload } from '../documents/routes';
import { listDocuments, uploadDocument } from '../documents/service';
import { listRequests, getRequest, submitQuote } from '../rfq/service';
import { updateMilestone } from '../shipments/milestones';
import { getShipmentByRef } from '../shipments/repository';
import { createShipment, getShipmentDetail, listShipments, patchShipment } from '../shipments/service';
import { transitionTask } from '../tasks/service';

/**
 * Versioned partner API (/api/v1). Authenticated with a company API key:
 *   Authorization: Bearer sl_xxxxxxxx_…   (or X-API-Key)
 * Keys carry scopes; every call runs through the same services, permission checks, audit log and
 * webhooks as the web app. POSTs accept an Idempotency-Key header. Shipments are addressed by
 * ShipID (SL-26-00001) or internal id.
 */
async function apiKeyAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.header('authorization') ?? '';
  const key = header.startsWith('Bearer ') ? header.slice(7).trim() : (req.header('x-api-key') ?? '').trim();
  if (!key.startsWith('sl_')) return next(unauthorized('Send your API key as "Authorization: Bearer sl_…"'));
  const [row] = await db()
    .select({ k: apiKeys, org: organizations })
    .from(apiKeys)
    .innerJoin(organizations, eq(organizations.id, apiKeys.orgId))
    .where(and(eq(apiKeys.keyHash, sha256(key)), isNull(apiKeys.revokedAt)));
  if (!row || row.org.deletedAt) return next(unauthorized('Invalid or revoked API key'));
  if (row.org.isDemo && !config.demoEnabled) return next(new AppError(403, 'forbidden', 'Demo companies are disabled on this server'));
  void db().update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.k.id)).catch(() => {});
  const a: Actor = {
    kind: 'api',
    source: 'api',
    userId: null,
    userName: row.k.name,
    orgId: row.org.id,
    orgName: row.org.name,
    orgKind: row.org.kind as never,
    orgRole: 'staff',
    isPlatformAdmin: false,
    scopes: row.k.scopes as ApiScope[],
    apiKeyId: row.k.id,
    ip: req.ip,
  };
  req.actor = a;
  next();
}

const need = (scope: ApiScope) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.actor?.scopes?.includes(scope)) return next(new AppError(403, 'insufficient_scope', `This API key needs the "${scope}" scope`));
  next();
};

async function shipmentId(req: Request) {
  const ref = param(req, 'ref');
  if (ref.startsWith('shp_')) return ref;
  const s = await getShipmentByRef(ref.toUpperCase());
  if (!s) throw notFound('Shipment');
  return s.id;
}

export const publicApiRouter = Router();

publicApiRouter.get('/openapi.json', (_req, res) => res.json(openApiDocument()));
publicApiRouter.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: (req) => req.header('authorization') ?? req.header('x-api-key') ?? ipKeyGenerator(req.ip ?? '0.0.0.0') }));
publicApiRouter.use(apiKeyAuth, idempotency);

publicApiRouter.get('/me', (req, res) => {
  const a = actor(req);
  res.json({ orgId: a.orgId, orgName: a.orgName, orgKind: a.orgKind, key: a.userName, scopes: a.scopes });
});
publicApiRouter.get('/shipments', need('shipments:read'), async (req, res) => res.json(await listShipments(actor(req), { status: q(req, 'status') })));
publicApiRouter.post('/shipments', need('shipments:write'), async (req, res) => res.status(201).json(await createShipment(actor(req), parse(shipmentCreateSchema, req.body))));
publicApiRouter.get('/shipments/:ref', need('shipments:read'), async (req, res) => res.json(await getShipmentDetail(actor(req), await shipmentId(req))));
publicApiRouter.patch('/shipments/:ref', need('shipments:write'), async (req, res) => res.json(await patchShipment(actor(req), await shipmentId(req), parse(shipmentPatchSchema, req.body))));

const milestoneByCode = milestoneUpdateSchema.extend({ code: z.string().min(2).max(40) });
publicApiRouter.post('/shipments/:ref/milestones', need('milestones:write'), async (req, res) => {
  const id = await shipmentId(req);
  const b = parse(milestoneByCode, req.body);
  const [m] = await db().select().from(milestones).where(and(eq(milestones.shipmentId, id), eq(milestones.code, b.code.toUpperCase())));
  if (!m) throw notFound(`Milestone ${b.code}`);
  res.json(await updateMilestone(actor(req), m.id, b));
});

/**
 * Inbound tracking events from a partner TMS / carrier feed. `eventId` makes delivery idempotent:
 * a repeated event returns the first result and changes nothing.
 */
publicApiRouter.post('/tracking-events', need('milestones:write'), async (req, res) => {
  const a = actor(req);
  const b = parse(trackingEventSchema, req.body);
  const key = `track:${a.orgId}:${b.eventId}`;
  const [prev] = await db().select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key));
  if (prev && prev.status) {
    res.setHeader('Idempotent-Replay', 'true');
    return res.status(prev.status).json(prev.response);
  }
  const s = await getShipmentByRef(b.shipmentRef.toUpperCase());
  if (!s) throw notFound('Shipment');
  const [m] = await db().select().from(milestones).where(and(eq(milestones.shipmentId, s.id), eq(milestones.code, b.milestone.toUpperCase())));
  if (!m) throw notFound(`Milestone ${b.milestone}`);
  const result = m.status === 'done' ? { unchanged: true, milestone: m } : { unchanged: false, milestone: await updateMilestone(a, m.id, { status: 'done', actualAt: b.occurredAt, location: b.location, note: b.source ? `Source: ${b.source}` : null }) };
  await db().insert(idempotencyKeys).values({ key, status: 200, response: result }).onConflictDoNothing();
  res.json(result);
});

publicApiRouter.get('/shipments/:ref/documents', need('documents:read'), async (req, res) => res.json(await listDocuments(actor(req), await shipmentId(req))));
publicApiRouter.post('/shipments/:ref/documents', need('documents:write'), upload.single('file'), async (req, res) => {
  if (!req.file) throw new AppError(400, 'bad_request', 'Send the file as multipart field "file"');
  res.status(201).json(await uploadDocument(actor(req), await shipmentId(req), req.file, metaFromForm(req.body ?? {})));
});
publicApiRouter.post('/tasks/:id/transition', need('tasks:write'), async (req, res) => res.json(await transitionTask(actor(req), param(req, 'id'), parse(taskTransitionSchema, req.body))));
publicApiRouter.get('/requests', need('requests:read'), async (req, res) => res.json(await listRequests(actor(req), { status: q(req, 'status') })));
publicApiRouter.get('/requests/:id', need('requests:read'), async (req, res) => res.json(await getRequest(actor(req), param(req, 'id'))));
publicApiRouter.post('/requests/:id/quotes', need('quotes:write'), async (req, res) => res.status(201).json(await submitQuote(actor(req), param(req, 'id'), parse(quoteCreateSchema, req.body))));

// ───────────────────────────── OpenAPI ─────────────────────────────
let cached: unknown = null;
export function openApiDocument() {
  if (cached) return cached;
  const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' });
  const json = (s: z.ZodType) => ({ required: true, content: { 'application/json': { schema: schema(s) } } });
  const ok = { '200': { description: 'OK' }, '400': { description: 'Validation error' }, '401': { description: 'Missing/invalid key' }, '403': { description: 'Missing scope or permission' }, '404': { description: 'Not found (or not visible to your company)' }, '409': { description: 'Invalid state transition or stale version' } };
  const refParam = [{ name: 'ref', in: 'path', required: true, schema: { type: 'string' }, description: 'ShipID, e.g. SL-26-00001' }];
  const op = (summary: string, scope: string, extra: Record<string, unknown> = {}) => ({ summary, description: `Scope: \`${scope}\``, responses: ok, security: [{ apiKey: [] }], ...extra });
  cached = {
    openapi: '3.1.0',
    info: {
      title: 'Softlink Partner API',
      version: '1.0.0',
      description: `Connect your ERP/TMS to Softlink. Authenticate with \`Authorization: Bearer sl_…\`. POST requests accept an \`Idempotency-Key\` header. Webhook events: ${WEBHOOK_EVENTS.join(', ')}. Webhooks are signed: \`X-Softlink-Signature: t=<unix>,v1=<hex hmac-sha256(secret, "<t>.<body>")>\`. Scopes: ${API_SCOPES.join(', ')}.`,
    },
    servers: [{ url: `${config.publicUrl.replace(/:\d+$/, ':' + config.port)}/api/v1` }],
    components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer' } } },
    paths: {
      '/me': { get: op('Who am I (company and scopes)', 'any') },
      '/shipments': { get: op('List shipments your company is on', 'shipments:read'), post: op('Create a shipment (exporters)', 'shipments:write', { requestBody: json(shipmentCreateSchema) }) },
      '/shipments/{ref}': { get: op('Shipment detail (commercial fields redacted unless permitted)', 'shipments:read', { parameters: refParam }), patch: op('Update the Master Shipment Profile (send current version)', 'shipments:write', { parameters: refParam, requestBody: json(shipmentPatchSchema) }) },
      '/shipments/{ref}/milestones': { post: op('Update a milestone by code (export order enforced)', 'milestones:write', { parameters: refParam, requestBody: json(milestoneByCode) }) },
      '/tracking-events': { post: op('Inbound tracking event; idempotent on eventId', 'milestones:write', { requestBody: json(trackingEventSchema) }) },
      '/shipments/{ref}/documents': { get: op('Documents visible to your company', 'documents:read', { parameters: refParam }), post: op('Upload a document (multipart: file, docType, visibility…)', 'documents:write', { parameters: refParam }) },
      '/tasks/{id}/transition': { post: op('Accept / start / complete / block a task', 'tasks:write', { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: json(taskTransitionSchema) }) },
      '/requests': { get: op('Quote requests for or from your company', 'requests:read') },
      '/requests/{id}': { get: op('Quote request detail', 'requests:read', { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] }) },
      '/requests/{id}/quotes': { post: op('Submit an itemised quote (amounts in minor units)', 'quotes:write', { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: json(quoteCreateSchema) }) },
    },
  };
  return cached;
}
