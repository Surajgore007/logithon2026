import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { brokerAssignments, brokerInvitations, brokerSessions, exportShipments } from '../../db/schema';
import { randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { AppError, badRequest, tooMany, unauthorized } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { channelModes, send } from '../../platform/channels';
import { maskEmail, recordEvent, type Principal } from './context';
import { inviteDeliveryAvailable } from './service';

/**
 * Broker access: invitation token (from the link) → one-time code emailed to the invited address
 * → restricted session cookie bound to one shipment. The raw token is never stored or logged;
 * no shipment information is returned before the code is verified.
 */
export const BROKER_COOKIE = 'sl_broker';
const OTP_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_SECONDS = 60;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      broker?: Extract<Principal, { type: 'broker' }>;
    }
  }
}

const gone = (code: string, message: string) => new AppError(410, code, message);

async function loadInvitation(token: string) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw new AppError(404, 'invalid_link', 'This invitation link is not valid. Check that you opened the complete link from the email.');
  const [inv] = await db().select().from(brokerInvitations).where(eq(brokerInvitations.tokenHash, sha256(token)));
  if (!inv) throw new AppError(404, 'invalid_link', 'This invitation link is not valid. Check that you opened the complete link from the email.');
  const [a] = await db().select().from(brokerAssignments).where(eq(brokerAssignments.id, inv.assignmentId));
  if (inv.revokedAt || !a || a.status !== 'active') throw gone('revoked', 'This invitation is no longer valid – access was withdrawn or a newer invitation was sent. Contact the exporter who invited you.');
  if (inv.expiresAt < new Date()) throw gone('expired', 'This invitation has expired. Ask the exporter who invited you to send a new one.');
  return { inv, a };
}

/** Step 1 – check the link. Returns only the masked email the code will go to. */
export async function openInvitation(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inv.firstOpenedAt) await db().update(brokerInvitations).set({ firstOpenedAt: new Date() }).where(eq(brokerInvitations.id, inv.id));
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), expiresAt: inv.expiresAt, emailMode: channelModes().email, redirected: !!config.mailOverrideTo };
}

/** Step 2 – email a 6-digit code to the invited address. */
export async function sendCode(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inviteDeliveryAvailable()) throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so a code cannot be sent. Contact the exporter.');
  if (inv.otpSentAt && Date.now() - inv.otpSentAt.getTime() < OTP_RESEND_SECONDS * 1000) throw tooMany('A code was sent less than a minute ago. Check your inbox (and spam folder) before asking for another.');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await db()
    .update(brokerInvitations)
    .set({ otpHash: sha256(`${inv.id}:${code}`), otpExpiresAt: new Date(Date.now() + OTP_MINUTES * 60_000), otpAttempts: 0, otpSentAt: new Date() })
    .where(eq(brokerInvitations.id, inv.id));
  await send('email', {
    to: inv.email,
    subject: `Your access code: ${code}`,
    body: `Your one-time code for the shipment customs workspace is ${code}.\n\nIt is valid for ${OTP_MINUTES} minutes. If you did not request it, ignore this email.`,
  });
  const mode = channelModes().email;
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), mode, redirected: !!config.mailOverrideTo, note: mode === 'dev_outbox' ? 'Development server: the code was written to the dev outbox, not emailed.' : null };
}

/** Step 3 – verify the code and start a restricted session for this one shipment. */
export async function verifyCode(token: string, code: string, meta: { ip?: string; userAgent?: string }) {
  if (!/^\d{6}$/.test(code)) throw badRequest('Enter the 6-digit code from the email');
  return tx(async () => {
    const { inv, a } = await loadInvitation(token);
    const [locked] = await db().select().from(brokerInvitations).where(eq(brokerInvitations.id, inv.id)).for('update');
    if (!locked!.otpHash || !locked!.otpExpiresAt || locked!.otpExpiresAt < new Date()) throw badRequest('The code has expired. Ask for a new code.');
    if (locked!.otpAttempts >= OTP_MAX_ATTEMPTS) throw tooMany('Too many wrong codes. Ask for a new code.');
    if (!safeEqual(locked!.otpHash, sha256(`${inv.id}:${code}`))) {
      await db().update(brokerInvitations).set({ otpAttempts: locked!.otpAttempts + 1 }).where(eq(brokerInvitations.id, inv.id));
      throw badRequest('That code is not correct');
    }
    const firstAcceptance = !locked!.acceptedAt;
    await db().update(brokerInvitations).set({ otpHash: null, otpExpiresAt: null, otpAttempts: 0, acceptedAt: locked!.acceptedAt ?? new Date() }).where(eq(brokerInvitations.id, inv.id));
    const sessionToken = randomToken(32);
    const expiresAt = new Date(Date.now() + config.brokerSessionHours * 3600_000);
    const id = newId('bss');
    await db().insert(brokerSessions).values({ id, invitationId: inv.id, assignmentId: a.id, shipmentId: inv.shipmentId, tokenHash: sha256(sessionToken), expiresAt, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null });
    if (firstAcceptance) {
      const p: Principal = { type: 'broker', assignmentId: a.id, shipmentId: inv.shipmentId, sessionId: id, name: a.contactName, businessName: a.businessName, email: a.email };
      await recordEvent(p, { shipmentId: inv.shipmentId, eventType: 'invitation.accepted', summary: `Customs Broker accepted the invitation (${a.businessName})`, source: 'broker_reported' });
    }
    return { sessionToken, expiresAt };
  });
}

export const brokerCookieOptions = (expiresAt?: Date) => ({
  httpOnly: true,
  secure: config.isProd,
  sameSite: 'strict' as const,
  path: '/api',
  ...(expiresAt ? { expires: expiresAt } : {}),
});

/** Resolve the broker session from its cookie; re-checks revocation on every request. */
export async function brokerFromCookie(raw: string | undefined) {
  if (!raw) return null;
  const [sess] = await db().select().from(brokerSessions).where(eq(brokerSessions.tokenHash, sha256(raw)));
  if (!sess || sess.revokedAt || sess.expiresAt < new Date()) return null;
  const [inv] = await db().select().from(brokerInvitations).where(eq(brokerInvitations.id, sess.invitationId));
  const [a] = await db().select().from(brokerAssignments).where(eq(brokerAssignments.id, sess.assignmentId));
  const [s] = await db().select({ status: exportShipments.status }).from(exportShipments).where(eq(exportShipments.id, sess.shipmentId));
  if (!inv || inv.revokedAt || !a || a.status !== 'active' || !s || s.status === 'cancelled') return null;
  if (!sess.lastSeenAt || Date.now() - sess.lastSeenAt.getTime() > 60_000) await db().update(brokerSessions).set({ lastSeenAt: new Date() }).where(eq(brokerSessions.id, sess.id));
  return { type: 'broker' as const, assignmentId: a.id, shipmentId: sess.shipmentId, sessionId: sess.id, name: a.contactName, businessName: a.businessName, email: a.email };
}

export async function requireBroker(req: Request, res: Response, next: NextFunction) {
  try {
    const b = await brokerFromCookie(req.cookies?.[BROKER_COOKIE]);
    if (!b) {
      res.clearCookie(BROKER_COOKIE, brokerCookieOptions());
      return next(unauthorized('Your access has ended or was withdrawn. Open the invitation link again, or ask the exporter for a new invitation.'));
    }
    req.broker = b;
    next();
  } catch (err) {
    next(err);
  }
}

export async function endBrokerSession(raw: string | undefined) {
  if (!raw) return;
  await db().update(brokerSessions).set({ revokedAt: new Date() }).where(and(eq(brokerSessions.tokenHash, sha256(raw)), isNull(brokerSessions.revokedAt)));
}
