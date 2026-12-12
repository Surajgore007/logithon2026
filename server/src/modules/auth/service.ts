import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { and, eq, gt } from 'drizzle-orm';
import { defaultPrefs, type RegisterInput } from '@softlink/shared';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { consents, organizations, partnerInvites, users } from '../../db/schema';
import { AppError, badRequest, conflict, forbidden, tooMany, unauthorized } from '../../lib/errors';
import { burnPasswordTime, hashPassword, newTotpSecret, sha256, verifyPassword, verifyTotp } from '../../lib/crypto';
import { newId } from '../../lib/ids';
import type { Actor } from '../../lib/actor';
import { publish } from '../../platform/events';
import { emails, queueEmail } from '../notifications/mailer';
import * as repo from './repository';

export const PRIVACY_VERSION = '2026-12';
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export interface SessionMeta {
  ua?: string;
  ip?: string;
}
export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export function signAccess(user: { id: string; orgId: string }) {
  return jwt.sign({ sub: user.id, org: user.orgId, typ: 'access' }, config.jwtSecret, { expiresIn: `${config.accessTokenMinutes}m` });
}

export function verifyAccess(token: string): { userId: string; orgId: string } | null {
  try {
    const p = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    if (p.typ !== 'access' || typeof p.sub !== 'string') return null;
    return { userId: p.sub, orgId: String(p.org) };
  } catch {
    return null;
  }
}

async function issue(user: { id: string; orgId: string }, meta: SessionMeta, family = newId('fam')): Promise<IssuedSession> {
  const s = await repo.insertSession(user.id, family, config.refreshTokenDays, meta);
  return { accessToken: signAccess(user), refreshToken: s.token, refreshExpiresAt: s.expiresAt };
}

export function actorFor(user: repo.UserRow, org: repo.OrgRow, source: Actor['source'] = 'ui', ip?: string): Actor {
  return {
    kind: 'user',
    source,
    userId: user.id,
    userName: user.name,
    orgId: org.id,
    orgName: org.name,
    orgKind: org.kind as Actor['orgKind'],
    orgRole: user.role as Actor['orgRole'],
    isPlatformAdmin: org.kind === 'platform',
    ip,
  };
}

export function publicUser(user: repo.UserRow, org: repo.OrgRow) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    locale: user.locale,
    timezone: user.timezone,
    emailVerified: !!user.emailVerifiedAt,
    mfaEnabled: user.mfaEnabled,
    mfaRequired: org.kind === 'platform' && config.requireAdminMfa && !user.mfaEnabled,
    isDemo: user.isDemo,
    org: {
      id: org.id,
      name: org.name,
      kind: org.kind,
      categories: org.categories,
      kycStatus: org.kycStatus,
      city: org.city,
      state: org.state,
    },
  };
}

export async function register(input: RegisterInput, meta: SessionMeta, opts: { partnerInviteToken?: string; isDemo?: boolean; skipEmail?: boolean } = {}) {
  if (await repo.findUserByEmail(input.email)) throw conflict('An account with this email already exists. Sign in or reset your password.');
  const passwordHash = await hashPassword(input.password);
  const result = await tx(async () => {
    const orgId = newId('org');
    await db().insert(organizations).values({
      id: orgId,
      kind: input.orgKind,
      name: input.orgName,
      city: input.city,
      state: input.state,
      categories: input.orgKind === 'provider' ? input.categories : [],
      contactEmail: input.email,
      phone: input.phone ?? null,
      isDemo: !!opts.isDemo,
    });
    const userId = newId('usr');
    const [user] = await db()
      .insert(users)
      .values({
        id: userId,
        orgId,
        email: input.email,
        name: input.name,
        phone: input.phone ?? null,
        passwordHash,
        role: 'owner',
        locale: input.locale,
        notificationPrefs: defaultPrefs(),
        emailVerifiedAt: opts.isDemo ? new Date() : null,
        isDemo: !!opts.isDemo,
      })
      .returning();
    await db().insert(consents).values({ id: newId('cns'), userId, purpose: 'platform_terms', version: PRIVACY_VERSION });
    if (opts.partnerInviteToken) {
      await db()
        .update(partnerInvites)
        .set({ status: 'joined', joinedOrgId: orgId })
        .where(and(eq(partnerInvites.tokenHash, sha256(opts.partnerInviteToken)), eq(partnerInvites.status, 'sent'), gt(partnerInvites.expiresAt, new Date())));
    }
    const [org] = await db().select().from(organizations).where(eq(organizations.id, orgId));
    const actor = actorFor(user!, org!);
    await publish({ type: 'org.registered', actor, entity: 'organization', entityId: orgId, summary: `${input.orgName} joined Softlink as ${input.orgKind}` });
    if (!opts.skipEmail && !opts.isDemo) {
      const token = await repo.createToken('verify_email', userId, 48 * 60);
      const m = emails.verify(input.name, token);
      await queueEmail(input.email, m.subject, m.body, userId);
    }
    return { user: user!, org: org! };
  });
  const session = await issue(result.user, meta);
  return { ...session, user: publicUser(result.user, result.org) };
}

export type LoginResult = ({ mfaRequired: false; user: ReturnType<typeof publicUser> } & IssuedSession) | { mfaRequired: true; mfaToken: string };

export async function login(email: string, password: string, meta: SessionMeta): Promise<LoginResult> {
  const user = await repo.findUserByEmail(email);
  if (!user) {
    await burnPasswordTime(password);
    throw unauthorized('Email or password is incorrect');
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) throw tooMany(`Too many failed attempts. Try again after ${LOCK_MINUTES} minutes or reset your password.`);
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    const failed = user.failedLogins + 1;
    await db()
      .update(users)
      .set({ failedLogins: failed, lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null })
      .where(eq(users.id, user.id));
    throw unauthorized('Email or password is incorrect');
  }
  if (user.status === 'disabled' || user.status === 'deleted') throw forbidden('This account is disabled. Contact your company administrator.');
  if (user.isDemo && !config.demoEnabled) throw forbidden('Demo accounts are disabled on this server');
  await db().update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, user.id));
  if (user.mfaEnabled) {
    const mfaToken = await repo.createToken('mfa_challenge', user.id, 5, { ua: meta.ua ?? null });
    return { mfaRequired: true, mfaToken };
  }
  return completeLogin(user.id, meta);
}

async function completeLogin(userId: string, meta: SessionMeta): Promise<LoginResult> {
  const row = await repo.findUserWithOrg(userId);
  if (!row) throw unauthorized();
  await db().update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  const session = await issue(row.user, meta);
  return { mfaRequired: false, ...session, user: publicUser(row.user, row.org) };
}

export async function verifyMfaLogin(mfaToken: string, code: string, meta: SessionMeta) {
  const peek = await repo.peekToken('mfa_challenge', mfaToken);
  if (!peek?.userId) throw unauthorized('This sign-in attempt expired. Please sign in again.');
  const user = await repo.findUser(peek.userId);
  if (!user?.mfaSecret || !verifyTotp(user.mfaSecret, code)) throw unauthorized('That code is not valid. Check your authenticator app and try again.');
  if (!(await repo.consumeToken('mfa_challenge', mfaToken))) throw unauthorized('This sign-in attempt expired');
  return completeLogin(user.id, meta);
}

/** Rotating refresh tokens. Re-use of a rotated token revokes the whole family (theft detection). */
export async function refresh(token: string, meta: SessionMeta) {
  const s = await repo.findSession(token);
  if (!s) throw unauthorized('Session expired');
  if (s.revokedAt) {
    await repo.revokeFamily(s.family);
    throw unauthorized('Session expired');
  }
  if (s.expiresAt < new Date()) throw unauthorized('Session expired');
  const row = await repo.findUserWithOrg(s.userId);
  if (!row || row.user.status !== 'active') throw unauthorized('Session expired');
  await repo.revokeSession(s.id);
  const session = await issue(row.user, meta, s.family);
  return { ...session, user: publicUser(row.user, row.org) };
}

export async function logout(token: string | undefined) {
  if (!token) return;
  const s = await repo.findSession(token);
  if (s) await repo.revokeFamily(s.family);
}

export async function verifyEmail(token: string) {
  const t = await repo.consumeToken('verify_email', token);
  if (!t?.userId) throw badRequest('This verification link is invalid or has expired. Sign in and request a new one.');
  await db().update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, t.userId));
}

export async function resendVerification(actor: Actor) {
  const user = await repo.findUser(actor.userId!);
  if (!user || user.emailVerifiedAt) return;
  const token = await repo.createToken('verify_email', user.id, 48 * 60);
  const m = emails.verify(user.name, token);
  await queueEmail(user.email, m.subject, m.body, user.id);
}

/** Always succeeds from the caller's view so the endpoint cannot be used to discover accounts. */
export async function forgotPassword(email: string) {
  const user = await repo.findUserByEmail(email);
  if (!user || user.status !== 'active') return;
  const token = await repo.createToken('reset_password', user.id, 60);
  const m = emails.reset(user.name, token);
  await queueEmail(user.email, m.subject, m.body, user.id);
}

export async function resetPassword(token: string, password: string) {
  const passwordHash = await hashPassword(password);
  await tx(async () => {
    const t = await repo.consumeToken('reset_password', token);
    if (!t?.userId) throw badRequest('This reset link is invalid or has expired. Request a new one.');
    await db().update(users).set({ passwordHash, failedLogins: 0, lockedUntil: null, emailVerifiedAt: new Date() }).where(eq(users.id, t.userId));
    await repo.revokeAllForUser(t.userId);
  });
}

export async function changePassword(actor: Actor, current: string, next: string) {
  const user = await repo.findUser(actor.userId!);
  if (!user || !(await verifyPassword(current, user.passwordHash))) throw badRequest('Current password is incorrect');
  await db().update(users).set({ passwordHash: await hashPassword(next) }).where(eq(users.id, user.id));
  await repo.revokeAllForUser(user.id);
}

// ── MFA (TOTP) ─────────────────────────────────────────────
export async function mfaSetup(actor: Actor) {
  const user = await repo.findUser(actor.userId!);
  if (!user) throw unauthorized();
  if (user.mfaEnabled) throw conflict('Two-step verification is already on');
  const secret = newTotpSecret();
  await db().update(users).set({ mfaSecret: secret }).where(eq(users.id, user.id));
  const otpauth = `otpauth://totp/Softlink:${encodeURIComponent(user.email)}?secret=${secret}&issuer=Softlink&digits=6&period=30`;
  return { secret, otpauth, qrDataUrl: await QRCode.toDataURL(otpauth) };
}

export async function mfaEnable(actor: Actor, code: string) {
  const user = await repo.findUser(actor.userId!);
  if (!user?.mfaSecret) throw badRequest('Start the setup first');
  if (!verifyTotp(user.mfaSecret, code)) throw badRequest('That code is not valid – check the time on your phone and try again');
  await db().update(users).set({ mfaEnabled: true }).where(eq(users.id, user.id));
  await publish({ type: 'user.mfa_enabled', actor, entity: 'user', entityId: user.id, summary: 'Two-step verification turned on' });
}

export async function mfaDisable(actor: Actor, code: string) {
  const user = await repo.findUser(actor.userId!);
  if (!user?.mfaEnabled || !user.mfaSecret) throw badRequest('Two-step verification is not on');
  if (actor.isPlatformAdmin && config.requireAdminMfa) throw forbidden('Platform administrators must keep two-step verification on');
  if (!verifyTotp(user.mfaSecret, code)) throw badRequest('That code is not valid');
  await db().update(users).set({ mfaEnabled: false, mfaSecret: null }).where(eq(users.id, user.id));
  await publish({ type: 'user.mfa_disabled', actor, entity: 'user', entityId: user.id, summary: 'Two-step verification turned off' });
}

// ── team invites ───────────────────────────────────────────
export async function inviteDetails(token: string) {
  const t = await repo.peekToken('invite', token);
  if (!t?.userId) throw badRequest('This invitation is invalid or has expired');
  const row = await repo.findUserWithOrg(t.userId);
  if (!row) throw badRequest('This invitation is invalid');
  return { email: row.user.email, name: row.user.name, orgName: row.org.name, role: row.user.role };
}

export async function acceptInvite(token: string, name: string, password: string, meta: SessionMeta) {
  const passwordHash = await hashPassword(password);
  const userId = await tx(async () => {
    const t = await repo.consumeToken('invite', token);
    if (!t?.userId) throw badRequest('This invitation is invalid or has expired');
    await db().update(users).set({ name, passwordHash, status: 'active', emailVerifiedAt: new Date() }).where(eq(users.id, t.userId));
    await db().insert(consents).values({ id: newId('cns'), userId: t.userId, purpose: 'platform_terms', version: PRIVACY_VERSION });
    return t.userId;
  });
  const r = await completeLogin(userId, meta);
  if (r.mfaRequired) throw new AppError(500, 'unexpected', 'Unexpected MFA state');
  return r;
}

export async function me(actor: Actor) {
  const row = await repo.findUserWithOrg(actor.userId!);
  if (!row) throw unauthorized();
  return publicUser(row.user, row.org);
}
