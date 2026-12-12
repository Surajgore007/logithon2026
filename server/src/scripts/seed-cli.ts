import { sql } from 'drizzle-orm';
import { config } from '../config';
import { closeDb, db, initDb } from '../db/client';
import { organizations } from '../db/schema';
import { registerNotificationListeners } from '../modules/notifications/service';
import { runSchedulerOnce } from '../jobs/scheduler';
import { drainJobs } from '../platform/queue';
import '../modules/documents/service';

/**
 * npm run seed            – load demo data into an empty database
 * npm run seed -- --reset – wipe ALL data first (refused in production)
 * Stop the API server before --reset when using embedded PGlite (it holds the data folder).
 */
const reset = process.argv.includes('--reset');
if (config.isProd && !config.demoEnabled) {
  console.error('Refusing to seed demo data in production (set DEMO_ENABLED=true to override).');
  process.exit(1);
}
await initDb();
registerNotificationListeners();
if (reset) {
  if (config.isProd) throw new Error('--reset is not allowed in production');
  const tables = (await db().execute(sql`select tablename from pg_tables where schemaname = 'public'`)) as unknown as { rows: { tablename: string }[] };
  const names = (tables.rows ?? (tables as unknown as { tablename: string }[])).map((r) => `"${r.tablename}"`).join(', ');
  if (names) await db().execute(sql.raw(`truncate ${names} cascade`));
  console.log('All tables emptied.');
}
const [{ n }] = (await db().select({ n: sql<number>`count(*)::int` }).from(organizations)) as [{ n: number }];
if (n > 0) {
  console.log('Database already has data – run with --reset to replace it.');
} else {
  const { seedDemo } = await import('../seed/demo');
  const out = await seedDemo();
  const exceptions = await runSchedulerOnce();
  await drainJobs();
  console.log('\nDemo data loaded. Password for every demo account:', out.password);
  console.log('Admin:', out.logins.admin);
  console.log('Exporters:', out.logins.exporters.join(', '));
  console.log('Providers (sample):', out.logins.providers.slice(0, 5).join(', '), '…');
  console.log('Shipments:', JSON.stringify(out.shipments));
  console.log('Driver no-login link:', out.driverLink);
  console.log('Buyer tracking link:', out.buyerLink);
  console.log('Scheduler first run:', JSON.stringify(exceptions));
}
await closeDb();
