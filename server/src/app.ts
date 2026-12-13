import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { rateLimit } from 'express-rate-limit';
import { sql } from 'drizzle-orm';
import * as shared from '@softlink/shared';
import { InvalidTransitionError } from '@softlink/shared';
import { config } from './config';
import { db, dbDriver } from './db/client';
import { AppError } from './lib/errors';
import { logger } from './lib/logger';
import { aiMode } from './platform/ai';
import { channelModes } from './platform/channels';
import { scannerMode } from './platform/scanner';
import { storage } from './platform/storage';
import { authRouter } from './modules/auth/routes';
import { transportAccessRouter, transporterRouter } from './modules/controlroom/transport-routes';
import { warehouseAccessRouter, warehouseRouter } from './modules/controlroom/warehouse-routes';
import { forwarderAccessRouter, forwarderRouter } from './modules/controlroom/forwarder-routes';
import { inboundRouter, trackRouter } from './modules/controlroom/insights-routes';
import { brokerAccessRouter, brokerRouter, exporterRouter, filesRouter, infoRouter } from './modules/controlroom/routes';

export function buildApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: config.isProd
        ? { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'", 'ws:', 'wss:'], styleSrc: ["'self'", "'unsafe-inline'"], frameAncestors: ["'none'"] } }
        : false,
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(cors({ origin: config.corsOrigins, credentials: true }));
  app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { (req as unknown as { rawBody?: Buffer }).rawBody = buf; } }));
  app.use(cookieParser());
  if (!config.isTest) app.use(pinoHttp({ logger, serializers: { req: (r: { method?: string; url?: string; id?: unknown }) => ({ id: r.id, method: r.method, url: r.url?.replace(/\/api\/files\/[^/?#]+/, '/api/files/[redacted]') }) }, autoLogging: { ignore: (req) => req.url === '/healthz' || req.url?.startsWith('/assets') === true } }));

  // health: liveness + readiness (DB round trip)
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/readyz', async (_req, res) => {
    try {
      await db().execute(sql`select 1`);
      res.json({ ok: true, db: dbDriver() });
    } catch (err) {
      res.status(503).json({ ok: false, error: err instanceof Error ? err.message : 'db error' });
    }
  });

  /** Public: vocabularies and which adapters are live vs. mock – the UI shows these honestly. */
  app.get('/api/meta', (_req, res) => {
    res.json({
      vocab: {
        categories: shared.SERVICE_CATEGORIES, modes: shared.MODES, cargoTypes: shared.CARGO_TYPES, incoterms: shared.INCOTERMS,
        lanes: shared.TRADE_LANES, ports: shared.INDIAN_PORTS, countries: shared.COUNTRIES, cities: shared.CITIES, states: shared.INDIAN_STATES,
        documentTypes: shared.DOCUMENT_TYPES, exceptionTypes: shared.EXCEPTION_TYPES, certifications: shared.CERTIFICATIONS,
        containerTypes: shared.CONTAINER_TYPES, packageTypes: shared.PACKAGE_TYPES, currencies: shared.CURRENCIES,
        webhookEvents: shared.WEBHOOK_EVENTS, apiScopes: shared.API_SCOPES, notificationTypes: shared.NOTIFICATION_TYPES,
      },
      modes: {
        database: dbDriver(),
        storage: storage().name,
        ai: aiMode(),
        scanner: scannerMode(),
        channels: channelModes(),
        integrations: { icegate: 'not_integrated', ulip: 'not_integrated', carrierTracking: 'not_integrated' },
        demo: config.demoEnabled,
        emailVerificationRequired: config.requireEmailVerification,
      },
    });
  });

  const apiLimiter = rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 600, standardHeaders: 'draft-8', legacyHeaders: false });
  app.use('/api', apiLimiter);

  // CSRF: every state-changing browser call must carry a custom header (a cross-site form cannot set it).
  // /api/v1 is excluded: it authenticates with API keys, never cookies. The inbound webhook is HMAC-signed and cookie-less.
  app.use('/api', (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/v1/') || req.path.startsWith('/integrations-inbound/')) return next();
    if (req.header('x-requested-with') !== 'softlink') return next(new AppError(403, 'csrf', 'Missing X-Requested-With header'));
    next();
  });

  app.use('/api/auth', authRouter);

  // Shipment Control Room – the only product surface in this pilot (exporter portal + customs broker workspace).
  // Marketplace modules (directory, RFQ, team builder, multi-party workspace, public API, admin) remain in the
  // codebase but are not mounted. See README.md (Repository notes).
  app.use('/api/cr', exporterRouter);
  app.use('/api/broker-access', brokerAccessRouter);
  app.use('/api/broker', brokerRouter);
  app.use('/api/transport-access', transportAccessRouter);
  app.use('/api/transport', transporterRouter);
  app.use('/api/warehouse-access', warehouseAccessRouter);
  app.use('/api/warehouse', warehouseRouter);
  app.use('/api/forwarder-access', forwarderAccessRouter);
  app.use('/api/forwarder', forwarderRouter);
  app.use('/api/track', trackRouter);
  app.use('/api/integrations-inbound', inboundRouter);
  app.use('/api/files', filesRouter);
  app.use('/api/platform', infoRouter);

  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'Unknown API endpoint' } }));

  // production: serve the built web app with SPA fallback
  if (fs.existsSync(config.webDist)) {
    app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api|socket\.io).*/, (_req, res) => res.sendFile(path.join(config.webDist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}

function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  if (err instanceof InvalidTransitionError) return res.status(409).json({ error: { code: 'invalid_transition', message: err.message } });
  const e = err as { type?: string; code?: string; status?: number; message?: string };
  if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'Request body is not valid JSON' } });
  if (e?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: { code: 'too_large', message: `File is larger than ${config.maxUploadBytes / 1024 / 1024} MB` } });
  if (e?.code === '23505') return res.status(409).json({ error: { code: 'duplicate', message: 'This already exists' } });
  logger.error({ err, url: req.url }, 'unhandled error');
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong on our side. Please try again.' } });
}
