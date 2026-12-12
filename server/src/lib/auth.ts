import type { Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { config } from '../config';
import { get, run, now, parseJson } from '../db';
import { HttpError } from './errors';
import type { Actor } from './actor';
import type { OrgType } from '../../../shared/constants';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      actor?: Actor;
    }
  }
}

interface TokenPayload {
  sub: string;
}

export function signToken(userId: string) {
  return jwt.sign({ sub: userId } satisfies TokenPayload, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

export function verifyToken(token: string): string | null {
  try {
    return (jwt.verify(token, config.jwtSecret) as TokenPayload).sub;
  } catch {
    return null;
  }
}

/** Build an actor for a logged-in user. */
export function actorForUser(userId: string): Actor | null {
  const row = get<{ id: string; name: string; role: string; org_id: string; org_name: string; org_type: OrgType }>(
    `SELECT u.id, u.name, u.role, u.org_id, o.name AS org_name, o.type AS org_type
       FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = ?`,
    userId,
  );
  if (!row) return null;
  return {
    userId: row.id,
    orgId: row.org_id,
    orgType: row.org_type,
    orgName: row.org_name,
    label: `${row.name} (${row.org_name})`,
    source: 'ui',
    isAdmin: row.org_type === 'admin' || row.role === 'admin',
  };
}

const bearer = (req: Request) => {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
};

/** JWT auth for the web application. */
export const requireAuth: RequestHandler = (req, _res, next) => {
  const token = bearer(req);
  const userId = token ? verifyToken(token) : null;
  const actor = userId ? actorForUser(userId) : null;
  if (!actor) throw new HttpError(401, 'Authentication required');
  req.actor = actor;
  next();
};

export const hashApiKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

/** API-key auth for partner/ERP integrations. Accepts `X-API-Key: lck_...` or `Authorization: Bearer lck_...`. */
export const requireApiKey: RequestHandler = (req, _res, next) => {
  const raw = (req.headers['x-api-key'] as string | undefined) ?? bearer(req);
  if (!raw || !raw.startsWith('lck_')) throw new HttpError(401, 'Missing or invalid API key');
  const key = get<{ id: string; name: string; scopes: string; org_id: string; org_name: string; org_type: OrgType }>(
    `SELECT k.id, k.name, k.scopes, k.org_id, o.name AS org_name, o.type AS org_type
       FROM api_keys k JOIN organizations o ON o.id = k.org_id
      WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
    hashApiKey(raw),
  );
  if (!key) throw new HttpError(401, 'Missing or invalid API key');
  run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), key.id);
  req.actor = {
    userId: null,
    orgId: key.org_id,
    orgType: key.org_type,
    orgName: key.org_name,
    label: `${key.org_name} (API: ${key.name})`,
    source: 'api',
    isAdmin: false,
    scopes: parseJson<string[]>(key.scopes, []),
  };
  next();
};

/** Require an API scope; UI actors always pass. */
export const requireScope =
  (scope: string): RequestHandler =>
  (req, _res, next) => {
    const a = req.actor;
    if (a?.source === 'api' && !a.scopes?.includes(scope)) throw new HttpError(403, `API key lacks scope ${scope}`);
    next();
  };

export function actorOf(req: Request): Actor {
  if (!req.actor) throw new HttpError(401, 'Authentication required');
  return req.actor;
}

export const requireOrgType =
  (...types: OrgType[]): RequestHandler =>
  (req, _res, next) => {
    const a = actorOf(req);
    if (!types.includes(a.orgType) && !a.isAdmin) throw new HttpError(403, `Only ${types.join('/')} accounts can do this`);
    next();
  };
