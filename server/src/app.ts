import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { errorHandler, HttpError } from './lib/errors';
import { authRouter } from './modules/auth/routes';
import { orgsRouter } from './modules/orgs/routes';
import { shipmentsRouter } from './modules/shipments/routes';
import { requestsRouter } from './modules/requests/routes';
import { messagesRouter } from './modules/messages/routes';
import { guestRouter, integrationsRouter } from './modules/integrations/routes';
import { publicApiRouter } from './modules/integrations/public-api.routes';
import * as C from '../../shared/constants';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(cors({ origin: config.isProd ? config.publicUrl : true, credentials: true }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
  /** Reference data for clients (categories, modes, document types, ...). */
  app.get('/api/meta', (_req, res) =>
    res.json({
      categories: C.SERVICE_CATEGORIES,
      modes: C.MODES,
      cargoTypes: C.CARGO_TYPES,
      tradeLanes: C.TRADE_LANES,
      countries: C.COUNTRIES,
      ports: C.INDIAN_PORTS,
      cities: C.CITIES,
      states: C.INDIAN_STATES,
      documentTypes: C.DOCUMENT_TYPES,
      requiredDocuments: C.REQUIRED_DOCUMENTS,
      milestoneTemplates: C.MILESTONE_TEMPLATES,
      webhookEvents: C.WEBHOOK_EVENTS,
      apiScopes: C.API_SCOPES,
      certifications: C.CERTIFICATIONS,
    }),
  );

  // Partner API is mounted first so its API-key auth applies to everything under /api/v1.
  app.use('/api/v1', publicApiRouter);
  app.use('/api/auth', authRouter);
  app.use('/api', guestRouter);
  app.use('/api', integrationsRouter);
  app.use('/api', orgsRouter);
  app.use('/api', shipmentsRouter);
  app.use('/api', requestsRouter);
  app.use('/api', messagesRouter);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  // In production the API also serves the built web app.
  if (fs.existsSync(config.clientDist)) {
    app.use(express.static(config.clientDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api|socket\.io).*/, (_req, res) => res.sendFile(path.join(config.clientDist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
