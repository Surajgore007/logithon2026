import { closeDb, initDb } from '../db/client';

/** Applies pending migrations (initDb runs them) and exits. Used by deploy pipelines. */
await initDb();
console.log('Migrations applied.');
await closeDb();
