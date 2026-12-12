import http from 'node:http';
import { config } from './config';
import { scalar } from './db';
import { createApp } from './app';
import { initRealtime } from './lib/realtime';
import { startScheduler } from './jobs/scheduler';
import { seedDemoData } from './db/seed';

if (config.autoSeed && !scalar<number>('SELECT COUNT(*) FROM organizations')) {
  console.log('[seed] empty database - loading demo data');
  seedDemoData();
}

const app = createApp();
const server = http.createServer(app);
initRealtime(server);
startScheduler(config.schedulerIntervalMs);

server.listen(config.port, () => {
  console.log(`LogiConnect API listening on http://localhost:${config.port}`);
  console.log(`Database: ${config.dbFile}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
