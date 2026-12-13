import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { integrationSubscriptionSchema, trackingSettingsSchema } from '@softlink/shared';
import { z } from 'zod';
import { config } from '../../config';
import { param, parse } from '../../lib/http';
import { analyticsFilterSchema, operationalAnalytics, partnerPerformance } from './analytics';
import type { Principal } from './context';
import * as x from './external';
import * as trk from './tracking';

type Exporter = Extract<Principal, { type: 'exporter' }>;
const E = (req: Request) => req.principal as Exporter;
const limiter = (max: number, minutes = 15) =>
  rateLimit({
    windowMs: minutes * 60_000,
    limit: config.isTest ? 10_000 : max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests. Please wait a few minutes and try again.' } }),
  });

/** Importer tracking, analytics and integrations on the exporter router (/api/cr). */
export function mountExporterInsights(r: Router) {
  r.get('/shipments/:id/tracking', async (req, res) => res.json(await trk.getTracking(E(req), param(req, 'id'))));
  r.post('/shipments/:id/tracking', limiter(30, 60), async (req, res) => res.status(201).json(await trk.createTrackingLink(E(req), param(req, 'id'), parse(trackingSettingsSchema, req.body))));
  r.patch('/shipments/:id/tracking', async (req, res) => res.json(await trk.updateTrackingSettings(E(req), param(req, 'id'), parse(trackingSettingsSchema, req.body))));
  r.post('/shipments/:id/tracking/revoke', async (req, res) => res.json(await trk.revokeTrackingLink(E(req), param(req, 'id'))));
  r.get('/shipments/:id/tracking/preview', async (req, res) => res.json(await trk.previewTracking(E(req), param(req, 'id'))));

  r.get('/analytics', async (req, res) => res.json(await operationalAnalytics(E(req), parse(analyticsFilterSchema, req.query))));
  r.get('/analytics/partners', async (req, res) => res.json(await partnerPerformance(E(req), parse(analyticsFilterSchema.pick({ from: true, to: true }), req.query))));

  r.get('/integrations', async (req, res) => res.json(await x.integrationOverview(E(req))));
  r.get('/shipments/:id/integrations', async (req, res) => res.json({ providers: x.providers(), subscriptions: await x.listSubscriptions(E(req), param(req, 'id')) }));
  r.post('/shipments/:id/integrations', async (req, res) => res.status(201).json(await x.subscribe(E(req), param(req, 'id'), parse(integrationSubscriptionSchema, req.body))));
  r.post('/integrations/:sid/sync', limiter(20), async (req, res) => res.json(await x.syncNow(E(req), param(req, 'sid'))));
  r.post('/integrations/:sid/pause', async (req, res) => res.json(await x.pauseSubscription(E(req), param(req, 'sid'))));
}

/** Public importer view: POST /api/track/open with the token from the URL fragment. */
export const trackRouter = Router();
trackRouter.post('/open', limiter(60), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await trk.openTracking(parse(z.object({ token: z.string().min(20).max(100) }), req.body).token));
});

/** Inbound provider webhook: POST /api/integrations-inbound/webhook (HMAC signed). */
export const inboundRouter = Router();
inboundRouter.post('/webhook', limiter(600), async (req, res) => {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody?.toString('utf8') ?? '';
  x.verifyWebhookSignature(raw, req.header('x-cargosync-timestamp'), req.header('x-cargosync-signature'));
  res.json(await x.receiveWebhook(req.body));
});
