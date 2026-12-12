import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { badRequest, conflict, unauthorized } from './errors';
import { db } from '../db/client';
import { idempotencyKeys } from '../db/schema';
import type { Actor } from './actor';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      actor?: Actor;
    }
  }
}

/** Validate input against a shared Zod schema; field errors are returned as { field: message }. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join('.') || '_';
    fields[key] ??= issue.message;
  }
  const first = Object.entries(fields)[0];
  throw badRequest(first ? (first[0] === '_' ? first[1] : `${first[1]}`) : 'Invalid input', { fields });
}

export const actor = (req: Request): Actor => {
  if (!req.actor) throw unauthorized();
  return req.actor;
};

export const param = (req: Request, name: string): string => {
  const v = req.params[name];
  if (typeof v !== 'string' || !v) throw badRequest(`Missing ${name}`);
  return v;
};

export const q = (req: Request, name: string): string | undefined => {
  const v = req.query[name];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};
export const qBool = (req: Request, name: string) => q(req, name) === 'true';
export const qInt = (req: Request, name: string, fallback: number, max = 200) => {
  const n = Number(q(req, name));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : fallback;
};

/**
 * Idempotency for POST requests (double clicks, client retries, partner systems).
 * Same Idempotency-Key from the same caller → the first response is replayed.
 */
export async function idempotency(req: Request, res: Response, next: NextFunction) {
  const key = req.header('Idempotency-Key');
  if (req.method !== 'POST' || !key || !req.actor) return next();
  if (key.length > 100) return next(badRequest('Idempotency-Key is too long'));
  const who = req.actor.apiKeyId ?? req.actor.userId ?? req.actor.guest?.linkId ?? 'anon';
  const scoped = `${who}:${req.baseUrl}${req.path}:${key}`;
  const inserted = await db()
    .insert(idempotencyKeys)
    .values({ key: scoped, status: 0 })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (!inserted.length) {
    const [prev] = await db().select().from(idempotencyKeys).where(eq(idempotencyKeys.key, scoped));
    if (!prev || prev.status === 0) return next(conflict('This request is already being processed'));
    res.setHeader('Idempotent-Replay', 'true');
    return res.status(prev.status).json(prev.response);
  }
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const status = res.statusCode;
    if (status < 500) {
      void db().update(idempotencyKeys).set({ status, response: body as object }).where(eq(idempotencyKeys.key, scoped)).catch(() => {});
    } else {
      void db().delete(idempotencyKeys).where(eq(idempotencyKeys.key, scoped)).catch(() => {});
    }
    return json(body);
  };
  next();
}
