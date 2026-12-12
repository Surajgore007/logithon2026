import { Router } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import { actorOf, requireAuth } from '../../lib/auth';
import { badRequest } from '../../lib/errors';
import { isoDate, optStr, param, parse, q, requireFile, upload } from '../../lib/http';
import { createApiKey, listApiKeys, revokeApiKey } from './apikeys.service';
import { createWebhook, deleteWebhook, listDeliveries, listWebhooks, testWebhook, updateWebhook } from './webhooks.service';
import { importTemplate, listImportKinds, listImports, runImport } from './imports.service';
import { guestUpdateMilestone, guestUpdateTask, guestUpload, guestView } from './guest.service';
import { API_SCOPES, DOCUMENT_TYPES, MILESTONE_STATUSES, WEBHOOK_EVENTS } from '../../../../shared/constants';

// ---------------- management (logged-in users) ----------------
export const integrationsRouter = Router();
integrationsRouter.use('/integrations', requireAuth);

integrationsRouter.get('/integrations/api-keys', (req, res) => res.json(listApiKeys(actorOf(req))));
integrationsRouter.post('/integrations/api-keys', (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(2).max(80), scopes: z.array(z.enum(API_SCOPES)).optional() }), req.body);
  res.status(201).json(createApiKey(actorOf(req), body));
});
integrationsRouter.delete('/integrations/api-keys/:id', (req, res) => {
  revokeApiKey(actorOf(req), param(req, 'id'));
  res.json({ ok: true });
});

const eventsSchema = z.array(z.enum(['*', ...WEBHOOK_EVENTS] as [string, ...string[]])).min(1);
integrationsRouter.get('/integrations/webhooks', (req, res) => res.json(listWebhooks(actorOf(req))));
integrationsRouter.post('/integrations/webhooks', (req, res) => {
  const body = parse(z.object({ url: z.string().url(), events: eventsSchema }), req.body);
  res.status(201).json(createWebhook(actorOf(req), body));
});
integrationsRouter.patch('/integrations/webhooks/:id', (req, res) => {
  const body = parse(z.object({ url: z.string().url().optional(), events: eventsSchema.optional(), active: z.boolean().optional() }), req.body);
  res.json(updateWebhook(actorOf(req), param(req, 'id'), body));
});
integrationsRouter.delete('/integrations/webhooks/:id', (req, res) => {
  deleteWebhook(actorOf(req), param(req, 'id'));
  res.json({ ok: true });
});
integrationsRouter.post('/integrations/webhooks/:id/test', async (req, res) => res.json(await testWebhook(actorOf(req), param(req, 'id'))));
integrationsRouter.get('/integrations/webhooks/:id/deliveries', (req, res) => res.json(listDeliveries(actorOf(req), param(req, 'id'))));

integrationsRouter.get('/integrations/imports', (req, res) => res.json({ kinds: listImportKinds(actorOf(req)), history: listImports(actorOf(req)) }));
integrationsRouter.get('/integrations/imports/:kind/template', (req, res) => {
  const kind = param(req, 'kind');
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="logiconnect-${kind}-template.csv"`);
  res.send(importTemplate(kind));
});
integrationsRouter.post('/integrations/imports/:kind', upload.single('file'), (req, res) => {
  const file = requireFile(req);
  try {
    if (file.size > 5 * 1024 * 1024) throw badRequest('CSV imports are limited to 5 MB');
    const text = fs.readFileSync(file.path, 'utf8');
    res.json(runImport(actorOf(req), param(req, 'kind'), file.originalname, text, { dryRun: q(req, 'dry_run') === 'true' }));
  } finally {
    fs.unlinkSync(file.path);
  }
});

// ---------------- guest links (public, token-scoped) ----------------
export const guestRouter = Router();

guestRouter.get('/guest/:token', (req, res) => res.json(guestView(param(req, 'token'))));
guestRouter.post('/guest/:token/task', (req, res) => {
  const body = parse(
    z.object({ status: z.enum(['acknowledged', 'in_progress', 'blocked', 'completed']), blocked_reason: optStr, note: optStr }),
    req.body,
  );
  res.json(guestUpdateTask(param(req, 'token'), body));
});
guestRouter.post('/guest/:token/milestone', (req, res) => {
  const body = parse(
    z.object({ status: z.enum(MILESTONE_STATUSES), actual_at: isoDate.nullish(), location: optStr, note: optStr }),
    req.body,
  );
  res.json(guestUpdateMilestone(param(req, 'token'), body));
});
guestRouter.post('/guest/:token/documents', upload.single('file'), (req, res) => {
  const file = requireFile(req);
  try {
    const { doc_type } = parse(z.object({ doc_type: z.enum(DOCUMENT_TYPES.map((d) => d.id) as [string, ...string[]]) }), req.body);
    res.status(201).json(guestUpload(param(req, 'token'), file, doc_type));
  } finally {
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
  }
});
