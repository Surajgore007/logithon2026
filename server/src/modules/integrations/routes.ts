import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { WEBHOOK_EVENTS, apiKeyCreateSchema, guestLinkSchema, guestUpdateSchema, importRunSchema, webhookCreateSchema } from '@softlink/shared';
import { requireOrgAdmin } from '../auth/middleware';
import { badRequest } from '../../lib/errors';
import { actor, param, parse } from '../../lib/http';
import { upload } from '../documents/routes';
import { uploadDocument } from '../documents/service';
import { ADAPTERS, runAdapter } from './adapters';
import * as guest from './guest';
import { importSpecs, importTemplate, listImports, runImport, startImport, type ImportKind } from './imports';
import * as wh from './webhooks';

export const integrationsRouter = Router();

// API keys and webhooks are company-level settings: owners and admins only.
integrationsRouter.get('/integrations/api-keys', requireOrgAdmin, async (req, res) => res.json(await wh.listApiKeys(actor(req))));
integrationsRouter.post('/integrations/api-keys', requireOrgAdmin, async (req, res) => res.status(201).json(await wh.createApiKey(actor(req), parse(apiKeyCreateSchema, req.body))));
integrationsRouter.delete('/integrations/api-keys/:id', requireOrgAdmin, async (req, res) => res.json(await wh.revokeApiKey(actor(req), param(req, 'id'))));

integrationsRouter.get('/integrations/webhooks', requireOrgAdmin, async (req, res) => res.json(await wh.listWebhooks(actor(req))));
integrationsRouter.post('/integrations/webhooks', requireOrgAdmin, async (req, res) => res.status(201).json(await wh.createWebhook(actor(req), parse(webhookCreateSchema, req.body))));
integrationsRouter.patch('/integrations/webhooks/:id', requireOrgAdmin, async (req, res) =>
  res.json(await wh.updateWebhook(actor(req), param(req, 'id'), parse(z.object({ active: z.boolean().optional(), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional() }), req.body))),
);
integrationsRouter.delete('/integrations/webhooks/:id', requireOrgAdmin, async (req, res) => res.json(await wh.deleteWebhook(actor(req), param(req, 'id'))));
integrationsRouter.get('/integrations/webhooks/:id/deliveries', requireOrgAdmin, async (req, res) => res.json(await wh.listDeliveries(actor(req), param(req, 'id'))));
integrationsRouter.post('/integrations/webhooks/:id/test', requireOrgAdmin, async (req, res) => res.json(await wh.sendTestEvent(actor(req), param(req, 'id'))));
integrationsRouter.post('/integrations/deliveries/:id/retry', requireOrgAdmin, async (req, res) => res.json(await wh.retryDelivery(actor(req), param(req, 'id'))));

integrationsRouter.get('/integrations/imports', async (req, res) => res.json({ specs: importSpecs(actor(req)), recent: await listImports(actor(req)) }));
integrationsRouter.get('/integrations/imports/template/:kind', async (req, res) => {
  const kind = param(req, 'kind') as ImportKind;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="softlink-${kind}-template.csv"`);
  res.send(importTemplate(kind));
});
integrationsRouter.post('/integrations/imports', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Choose a CSV or Excel file');
  const kind = parse(z.object({ kind: z.enum(['shipments', 'milestones']) }), req.body ?? {}).kind;
  res.status(201).json(await startImport(actor(req), kind, req.file));
});
integrationsRouter.post('/integrations/imports/run', async (req, res) => res.json(await runImport(actor(req), parse(importRunSchema, req.body))));

integrationsRouter.get('/integrations/adapters', async (_req, res) => res.json(ADAPTERS));
integrationsRouter.post('/shipments/:id/adapters/:adapter', async (req, res) => {
  const adapter = parse(z.enum(['icegate', 'ulip', 'carrier']), param(req, 'adapter'));
  res.json(await runAdapter(actor(req), param(req, 'id'), adapter));
});

integrationsRouter.post('/tasks/:id/guest-link', async (req, res) => res.status(201).json(await guest.createTaskLink(actor(req), param(req, 'id'), parse(guestLinkSchema, req.body ?? {}))));
integrationsRouter.post('/shipments/:id/buyer-link', async (req, res) => res.status(201).json(await guest.createBuyerLink(actor(req), param(req, 'id'), parse(guestLinkSchema, req.body ?? {}))));
integrationsRouter.get('/shipments/:id/links', async (req, res) => res.json(await guest.listLinks(actor(req), param(req, 'id'))));
integrationsRouter.delete('/guest-links/:id', async (req, res) => res.json(await guest.revokeLink(actor(req), param(req, 'id'))));

/** No-login routes: /api/guest/:token … (rate limited; token resolves to a scoped guest actor). */
export const guestRouter = Router();
guestRouter.use(rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false }));
guestRouter.get('/:token', async (req, res) => res.json(await guest.guestView(await guest.guestActor(param(req, 'token'), req.ip))));
guestRouter.post('/:token/update', async (req, res) => {
  const a = await guest.guestActor(param(req, 'token'), req.ip);
  res.json(await guest.guestUpdate(a, parse(guestUpdateSchema, req.body)));
});
guestRouter.post('/:token/photo', upload.single('file'), async (req, res) => {
  const a = await guest.guestActor(param(req, 'token'), req.ip);
  if (a.guest?.kind !== 'task') throw badRequest('This link is read-only');
  if (!req.file) throw badRequest('Take or choose a photo');
  const docType = parse(z.enum(['handover_photo', 'lorry_receipt', 'eway_bill', 'other']).default('handover_photo'), req.body?.docType || undefined);
  const d = await uploadDocument(a, a.guest.shipmentId, req.file, { docType, title: req.body?.title || undefined, visibility: 'all_parties', roles: [], orgIds: [], replacesDocumentId: null });
  res.status(201).json({ id: d.id, filename: d.filename });
});
