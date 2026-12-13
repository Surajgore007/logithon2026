import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { config } from '../config';
import * as schema from './schema';

export type Schema = typeof schema;
export type DB = PgDatabase<PgQueryResultHKT, Schema>;

let instance: { db: DB; close: () => Promise<void>; driver: 'pglite' | 'postgres' } | null = null;

export async function initDb(opts: { url?: string; pgliteDir?: string } = {}): Promise<DB> {
  if (instance) return instance.db;
  const url = opts.url ?? config.databaseUrl;
  if (url) {
    const { Pool } = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const pool = new Pool({ connectionString: url, max: process.env.VERCEL ? 3 : 10 });
    instance = { db: drizzle(pool, { schema }) as unknown as DB, close: () => pool.end(), driver: 'postgres' };
  } else {
    const dir = opts.pgliteDir ?? config.pgliteDir;
    if (!dir.startsWith('memory://')) fs.mkdirSync(path.dirname(dir), { recursive: true });
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const client = new PGlite(dir);
    await client.waitReady;
    instance = { db: drizzle(client, { schema }) as unknown as DB, close: () => client.close(), driver: 'pglite' };
  }
  await migrateDb(instance.db, instance.driver);
  return instance.db;
}

async function migrateDb(db: DB, driver: 'pglite' | 'postgres') {
  const migrationsFolder = path.join(config.serverRoot, 'drizzle');
  if (driver === 'pglite') {
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    await migrate(db as never, { migrationsFolder });
  } else {
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    await migrate(db as never, { migrationsFolder });
  }
}

export const dbDriver = () => instance?.driver ?? 'pglite';

export async function closeDb() {
  if (!instance) return;
  const i = instance;
  instance = null;
  await i.close();
}

// ── transaction context ──────────────────────────────────────────────
// Services call `db()` and automatically join the current transaction. Side effects that
// must only happen after a successful commit (realtime pushes, notifications, webhooks,
// emails) are registered with `afterCommit`.

interface TxContext {
  tx: DB;
  after: (() => void | Promise<void>)[];
}
const als = new AsyncLocalStorage<TxContext>();

export function db(): DB {
  const ctx = als.getStore();
  if (ctx) return ctx.tx;
  if (!instance) throw new Error('Database not initialised – call initDb() first');
  return instance.db;
}

export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  const existing = als.getStore();
  if (existing) return fn();
  if (!instance) throw new Error('Database not initialised');
  const ctx: TxContext = { tx: null as unknown as DB, after: [] };
  const result = await instance.db.transaction(async (t) => {
    ctx.tx = t as unknown as DB;
    return als.run(ctx, fn);
  });
  for (const hook of ctx.after) {
    try {
      await hook();
    } catch (err) {
      console.error('afterCommit hook failed', err);
    }
  }
  return result;
}

/** Run after the current transaction commits; runs immediately when not in a transaction. */
export function afterCommit(fn: () => void | Promise<void>) {
  const ctx = als.getStore();
  if (ctx) ctx.after.push(fn);
  else void Promise.resolve().then(fn).catch((err) => console.error('afterCommit hook failed', err));
}
