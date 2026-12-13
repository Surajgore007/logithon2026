import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from './app';
import { config } from './config';
import { initDb } from './db/client';
import { runSchedulerOnce } from './jobs/scheduler';
import { safeEqual } from './lib/crypto';
import { logger } from './lib/logger';
import { registerWebhookListener } from './modules/integrations/webhooks';
import { registerNotificationListeners } from './modules/notifications/service';
import { drainJobs } from './platform/queue';
import './modules/documents/service'; // registers the document.extract job

/**
 * Vercel serverless entry. One function serves every /api route. There is no long-running process on Vercel, so
 * the background queue and the scheduler run when Vercel Cron calls /api/cron/tick (protected by CRON_SECRET).
 * WebSocket realtime is not available here; the web app already refreshes shipment data by polling.
 */
let ready: Promise<ReturnType<typeof buildApp>> | null = null;
async function boot() {
  // Vercel's disk is read-only and wiped between invocations: a real Postgres and S3-compatible storage are required.
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required on Vercel (the embedded PGlite database cannot persist there)');
  if (config.storage.driver !== 's3') throw new Error('S3 storage (S3_BUCKET and credentials) is required on Vercel – local file storage does not persist there');
  await initDb();
  registerNotificationListeners();
  registerWebhookListener();
  return buildApp();
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  let app: ReturnType<typeof buildApp>;
  try {
    app = await (ready ??= boot().catch((err) => {
      ready = null;
      throw err;
    }));
  } catch (err) {
    logger.error({ err }, 'startup failed');
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'unavailable', message: 'Service is starting or misconfigured. Check the server logs.' } }));
    return;
  }
  if (req.url?.startsWith('/api/cron/tick')) {
    const secret = process.env.CRON_SECRET ?? '';
    const auth = req.headers.authorization ?? '';
    res.setHeader('content-type', 'application/json');
    if (!secret || !safeEqual(auth, `Bearer ${secret}`)) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'Unauthorized' } }));
      return;
    }
    const jobs = await drainJobs(200);
    const scheduler = await runSchedulerOnce();
    res.end(JSON.stringify({ ok: true, jobs, scheduler, env: config.isProd ? 'production' : 'other' }));
    return;
  }
  app(req as never, res as never);
}
