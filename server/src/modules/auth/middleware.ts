import type { NextFunction, Request, Response } from 'express';
import { config } from '../../config';
import { AppError, forbidden, unauthorized } from '../../lib/errors';
import { actorFor, verifyAccess } from './service';
import { findUserWithOrg, type UserRow } from './repository';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: UserRow;
    }
  }
}

/** Bearer access token → Actor. The user is re-read every request so disabling takes effect at once. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const claims = token ? verifyAccess(token) : null;
  if (!claims) return next(unauthorized());
  const row = await findUserWithOrg(claims.userId);
  if (!row || row.user.status !== 'active' || row.org.deletedAt) return next(unauthorized());
  if (row.user.isDemo && !config.demoEnabled) return next(forbidden('Demo accounts are disabled on this server'));
  req.actor = actorFor(row.user, row.org, 'ui', req.ip);
  req.authUser = row.user;
  next();
}

/** Writes need a verified email when REQUIRE_EMAIL_VERIFICATION is on (default in production). */
export function requireVerified(req: Request, _res: Response, next: NextFunction) {
  if (!config.requireEmailVerification || req.method === 'GET' || req.authUser?.emailVerifiedAt) return next();
  next(new AppError(403, 'email_unverified', 'Please confirm your email address first – check your inbox or resend the link from Settings.'));
}

export function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.actor?.isPlatformAdmin) return next(forbidden('Platform administrators only'));
  if (config.requireAdminMfa && !req.authUser?.mfaEnabled)
    return next(new AppError(403, 'mfa_required', 'Turn on two-step verification in Settings to use admin tools'));
  next();
}

export function requireOrgAdmin(req: Request, _res: Response, next: NextFunction) {
  if (req.actor?.orgRole !== 'owner' && req.actor?.orgRole !== 'admin') return next(forbidden('Only your company owner or admins can do this'));
  next();
}

export function requireOrgKind(kind: 'exporter' | 'provider') {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.actor?.orgKind !== kind) return next(forbidden(kind === 'exporter' ? 'Only exporters can do this' : 'Only service providers can do this'));
    next();
  };
}

/** Viewers can read but not change anything. */
export function blockViewers(req: Request, _res: Response, next: NextFunction) {
  if (req.method !== 'GET' && req.actor?.orgRole === 'viewer') return next(forbidden('Your role is view-only'));
  next();
}
