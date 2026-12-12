import os from 'node:os';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { jobs } from '../db/schema';
import { newId } from '../lib/ids';
import { logger } from '../lib/logger';
import { config } from '../config';

/**
 * Postgres-backed job queue. Jobs are rows; workers claim them with FOR UPDATE SKIP LOCKED,
 * so several server instances can share one queue. Failed jobs retry with exponential
 * backoff; after maxAttempts they are marked `dead` and shown in Admin → Jobs.
 * An idempotency key makes enqueueing the same logical job twice a no-op.
 */
type Handler = (payload: Record<string, unknown>, job: { id: string; attempts: number }) => Promise<void>;
const handlers = new Map<string, Handler>();
const workerId = `${os.hostname()}:${process.pid}`;
let timer: NodeJS.Timeout | null = null;
let running = false;

export function registerJob(type: string, handler: Handler) {
  handlers.set(type, handler);
}

export async function enqueue(
  type: string,
  payload: Record<string, unknown>,
  opts: { runAt?: Date; idempotencyKey?: string; maxAttempts?: number } = {},
) {
  const rows = await db()
    .insert(jobs)
    .values({
      id: newId('job'),
      type,
      payload,
      runAt: opts.runAt ?? new Date(),
      idempotencyKey: opts.idempotencyKey ?? null,
      maxAttempts: opts.maxAttempts ?? 5,
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  return rows[0]?.id ?? null;
}

const backoffMs = (attempts: number) => Math.min(60 * 60_000, 2 ** attempts * 5_000);

async function claim(): Promise<typeof jobs.$inferSelect | null> {
  const res = await db().execute(sql`
    UPDATE jobs SET status = 'running', locked_at = now(), locked_by = ${workerId}, attempts = attempts + 1
     WHERE id = (SELECT id FROM jobs WHERE status IN ('queued','failed') AND run_at <= now()
                  ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, type, payload, attempts, max_attempts`);
  const rows = ((res as { rows?: unknown[] }).rows ?? res) as { id: string; type: string; payload: Record<string, unknown>; attempts: number; max_attempts: number }[];
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, type: r.type, payload: r.payload, attempts: r.attempts, maxAttempts: r.max_attempts } as typeof jobs.$inferSelect;
}

async function runOne(): Promise<boolean> {
  const job = await claim();
  if (!job) return false;
  const handler = handlers.get(job.type);
  try {
    if (!handler) throw new Error(`No handler for job type ${job.type}`);
    await handler(job.payload, { id: job.id, attempts: job.attempts });
    await db().update(jobs).set({ status: 'done', finishedAt: new Date(), lastError: null }).where(eq(jobs.id, job.id));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const dead = job.attempts >= job.maxAttempts;
    await db()
      .update(jobs)
      .set({ status: dead ? 'dead' : 'failed', lastError: message.slice(0, 2000), runAt: new Date(Date.now() + backoffMs(job.attempts)), lockedAt: null })
      .where(eq(jobs.id, job.id));
    logger.warn({ job: job.id, type: job.type, attempts: job.attempts, dead, err: message }, 'job failed');
  }
  return true;
}

/** Process every ready job now (tests and CLI). Returns the number processed. */
export async function drainJobs(max = 500): Promise<number> {
  let n = 0;
  while (n < max && (await runOne())) n++;
  return n;
}

async function recoverStale() {
  await db()
    .update(jobs)
    .set({ status: 'queued', lockedAt: null })
    .where(and(eq(jobs.status, 'running'), lt(jobs.lockedAt, new Date(Date.now() - 5 * 60_000))));
}

export function startWorker() {
  if (timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await recoverStale();
      for (let i = 0; i < 20 && (await runOne()); i++);
    } catch (err) {
      logger.error({ err }, 'queue tick failed');
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, config.queuePollMs);
  timer.unref();
}

export function stopWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function retryJob(id: string) {
  await db().update(jobs).set({ status: 'queued', runAt: new Date(), attempts: 0, lastError: null }).where(and(eq(jobs.id, id), inArray(jobs.status, ['dead', 'failed'])));
}
