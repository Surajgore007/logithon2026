import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { exportShipments, forwarderAssignments, forwarderInvitations, forwarderSessions } from '../../db/schema';
import { randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { AppError, badRequest, tooMany, unauthorized } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { channelModes, send } from '../../platform/channels';
import { maskEmail, recordEvent, type ForwarderPrincipal } from './context';
import { inviteDeliveryAvailable } from './service';

/**
 * Forwarder / Carrier access mirrors the Customs Broker, Transporter and Warehouse flows:
 * invitation token (from the URL fragment) -> 6-digit one-time code emailed to the invited address
 * -> restricted session cookie (`sl_forwarder`) bound to one forwarder assignment.
 * No account, no password. Raw tokens and OTPs are never stored or logged.
 */
export const FORWARDER_COOKIE = 'sl_forwarder';
const OTP_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_SECONDS = 60;
const SESSION_OK = ['invited', 'awaiting_response', 'accepted', 'rejected', 'completed'];

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      forwarder?: ForwarderPrincipal;
    }
  }
}

const invalid = () => new AppError(404, 'invalid_link', 'This link is not valid. Check that you opened the complete link the exporter sent you.');
const gone = (code: string, message: string) => new AppError(410, code, message);

async function loadInvitation(token: string) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw invalid();
  const [inv] = await db().select().from(forwarderInvitations).where(eq(forwarderInvitations.tokenHash, sha256(token)));
  if (!inv) throw invalid();
  const [a] = await db().select().from(forwarderAssignments).where(eq(forwarderAssignments.id, inv.assignmentId));
  if (inv.revokedAt || !a || !SESSION_OK.includes(a.status)) {
    throw gone('revoked', 'This link is no longer valid – access was withdrawn or a newer link was issued. Contact the exporter who sent it.');
  }
  if (inv.expiresAt < new Date()) throw gone('expired', 'This link has expired. Ask the exporter to send a new one.');
  return { inv, a };
}

export async function openForwarderInvitation(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inv.firstOpenedAt) await db().update(forwarderInvitations).set({ firstOpenedAt: new Date() }).where(eq(forwarderInvitations.id, inv.id));
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), expiresAt: inv.expiresAt, emailMode: channelModes().email, redirected: !!config.mailOverrideTo };
}

export async function sendForwarderCode(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inviteDeliveryAvailable()) throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so a code cannot be sent. Contact the exporter.');
  if (inv.otpSentAt && Date.now() - inv.otpSentAt.getTime() < OTP_RESEND_SECONDS * 1000) {
    throw tooMany('A code was sent less than a minute ago. Check your inbox (and spam folder) before asking for another.');
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await db()
    .update(forwarderInvitations)
    .set({ otpHash: sha256(`${inv.id}:${code}`), otpExpiresAt: new Date(Date.now() + OTP_MINUTES * 60_000), otpAttempts: 0, otpSentAt: new Date() })
    .where(eq(forwarderInvitations.id, inv.id));
  await send('email', {
    to: inv.email,
    subject: `Your access code: ${code}`,
    body: `Your one-time code for the Freight Forwarder / Carrier shipment workspace is ${code}.\n\nIt is valid for ${OTP_MINUTES} minutes. If you did not request it, ignore this email.`,
  });
  const mode = channelModes().email;
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), mode, redirected: !!config.mailOverrideTo, note: mode === 'dev_outbox' ? 'Development server: the code was written to the dev outbox, not emailed.' : null };
}

export async function verifyForwarderCode(token: string, code: string, meta: { ip?: string; userAgent?: string }) {
  if (!/^\d{6}$/.test(code)) throw badRequest('Enter the 6-digit code from the email');
  return tx(async () => {
    const { inv, a } = await loadInvitation(token);
    const [locked] = await db().select().from(forwarderInvitations).where(eq(forwarderInvitations.id, inv.id)).for('update');
    if (!locked!.otpHash || !locked!.otpExpiresAt || locked!.otpExpiresAt < new Date()) throw badRequest('The code has expired. Ask for a new code.');
    if (locked!.otpAttempts >= OTP_MAX_ATTEMPTS) throw tooMany('Too many wrong codes. Ask for a new code.');
    if (!safeEqual(locked!.otpHash, sha256(`${inv.id}:${code}`))) {
      await db().update(forwarderInvitations).set({ otpAttempts: locked!.otpAttempts + 1 }).where(eq(forwarderInvitations.id, inv.id));
      throw badRequest('That code is not correct');
    }
    const first = !locked!.firstAcceptedAt;
    await db()
      .update(forwarderInvitations)
      .set({ otpHash: null, otpExpiresAt: null, otpAttempts: 0, firstAcceptedAt: locked!.firstAcceptedAt ?? new Date() })
      .where(eq(forwarderInvitations.id, inv.id));
    const sessionToken = randomToken(32);
    const expiresAt = new Date(Date.now() + config.brokerSessionHours * 3600_000);
    const id = newId('fss');
    await db().insert(forwarderSessions).values({
      id,
      invitationId: inv.id,
      assignmentId: a.id,
      shipmentId: a.shipmentId,
      tokenHash: sha256(sessionToken),
      expiresAt,
      ip: meta.ip ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
    });
    if (a.status === 'invited') await db().update(forwarderAssignments).set({ status: 'awaiting_response', updatedAt: new Date() }).where(eq(forwarderAssignments.id, a.id));
    if (first) {
      const p: ForwarderPrincipal = { type: 'forwarder', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: id, name: a.contactName, orgName: a.companyName, email: a.email };
      await recordEvent(p, {
        shipmentId: a.shipmentId,
        eventType: 'forwarder.invitation_redeemed',
        summary: `Forwarder / Carrier opened the link and verified their email (${a.companyName})`,
        source: 'forwarder_reported',
        newValue: { assignmentId: a.id },
      });
    }
    return { sessionToken, expiresAt };
  });
}

export const forwarderCookieOptions = (expiresAt?: Date) => ({
  httpOnly: true,
  secure: config.isProd,
  sameSite: 'strict' as const,
  path: '/api',
  ...(expiresAt ? { expires: expiresAt } : {}),
});

export async function forwarderFromCookie(raw: string | undefined): Promise<ForwarderPrincipal | null> {
  if (!raw) return null;
  const [sess] = await db().select().from(forwarderSessions).where(eq(forwarderSessions.tokenHash, sha256(raw)));
  if (!sess || sess.revokedAt || sess.expiresAt < new Date()) return null;
  const [inv] = await db().select().from(forwarderInvitations).where(eq(forwarderInvitations.id, sess.invitationId));
  const [a] = await db().select().from(forwarderAssignments).where(eq(forwarderAssignments.id, sess.assignmentId));
  const [s] = await db().select({ status: exportShipments.status }).from(exportShipments).where(eq(exportShipments.id, sess.shipmentId));
  if (!inv || inv.revokedAt || !a || !SESSION_OK.includes(a.status) || !s || s.status === 'cancelled') return null;
  if (!sess.lastSeenAt || Date.now() - sess.lastSeenAt.getTime() > 60_000) await db().update(forwarderSessions).set({ lastSeenAt: new Date() }).where(eq(forwarderSessions.id, sess.id));
  return { type: 'forwarder', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: sess.id, name: a.contactName, orgName: a.companyName, email: a.email };
}

export async function requireForwarderSession(req: Request, res: Response, next: NextFunction) {
  try {
    const w = await forwarderFromCookie(req.cookies?.[FORWARDER_COOKIE]);
    if (!w) {
      res.clearCookie(FORWARDER_COOKIE, forwarderCookieOptions());
      return next(unauthorized('Your access has ended or was withdrawn. Open the link again, or ask the exporter for a new one.'));
    }
    req.forwarder = w;
    next();
  } catch (err) {
    next(err);
  }
}

export async function endForwarderSession(raw: string | undefined) {
  if (!raw) return;
  await db().update(forwarderSessions).set({ revokedAt: new Date() }).where(and(eq(forwarderSessions.tokenHash, sha256(raw)), isNull(forwarderSessions.revokedAt)));
}
