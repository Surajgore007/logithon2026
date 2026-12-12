import http from 'node:http';
import { sql } from 'drizzle-orm';
import { buildApp } from './app';
import { config } from './config';
import { closeDb, db, initDb } from './db/client';
import { organizations } from './db/schema';
import { startScheduler, stopScheduler } from './jobs/scheduler';
import { logger } from './lib/logger';
import { registerNotificationListeners } from './modules/notifications/service';
import { registerWebhookListener } from './modules/integrations/webhooks';
import { verifyAccess } from './modules/auth/service';
import { closeRealtime, initRealtime } from './platform/realtime';
import { startWorker, stopWorker } from './platform/queue';
import './modules/documents/service'; // registers the document.extract job

async function main() {
  await initDb();
  registerNotificationListeners();
  registerWebhookListener();

  if (config.autoSeed) {
    const [{ n }] = (await db().select({ n: sql<number>`count(*)::int` }).from(organizations)) as [{ n: number }];
    if (n === 0) {
      logger.info('empty database – loading demo data (AUTO_SEED=true)');
      const { seedDemo } = await import('./seed/demo');
      const out = await seedDemo();
      const { runSchedulerOnce } = await import('./jobs/scheduler');
      await runSchedulerOnce();
      logger.info({ password: out.password, admin: out.logins.admin, exporters: out.logins.exporters, driverLink: out.driverLink }, 'demo accounts');
    }
  }

  const app = buildApp();
  const server = http.createServer(app);
  initRealtime(server, async (token) => verifyAccess(token));
  if (config.runWorkers) {
    startWorker();
    if (config.runScheduler) startScheduler(config.schedulerIntervalMs);
  }
  server.listen(config.port, () => logger.info(`Softlink API on http://localhost:${config.port} (db: ${config.databaseUrl ? 'postgres' : 'pglite'})`));

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    stopScheduler();
    stopWorker();
    await closeRealtime();
    server.close();
    await closeDb();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
