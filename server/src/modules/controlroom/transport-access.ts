import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { exportShipments, transportAssignments, transportInvitations, transportSessions } from '../../db/schema';
import { randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { AppError, badRequest, tooMany, unauthorized } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { channelModes, send } from '../../platform/channels';
import { maskEmail, recordEvent, type TransporterPrincipal } from './context';
import { inviteDeliveryAvailable } from './service';

/**
 * Transporter access mirrors the Customs Broker flow: invitation token (from the link) → one-time code
 * emailed to the invited address → restricted session cookie bound to one transport assignment.
 * No account, no password. The raw token is never stored or logged; nothing about the shipment is
 * returned before the code is verified.
 */
export const TRANSPORT_COOKIE = 'sl_transport';
const OTP_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_SECONDS = 60;
/** Assignment states in which a transporter session may still open the workspace. */
const SESSION_OK = ['invited', 'awaiting_response', 'accepted', 'rejected', 'completed'];

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      transporter?: TransporterPrincipal;
    }
  }
}

const invalid = () => new AppError(404, 'invalid_link', 'This link is not valid. Check that you opened the complete link the exporter sent you.');
const gone = (code: string, message: string) => new AppError(410, code, message);

async function loadInvitation(token: string) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw invalid();
  const [inv] = await db().select().from(transportInvitations).where(eq(transportInvitations.tokenHash, sha256(token)));
  if (!inv) throw invalid();
  const [a] = await db().select().from(transportAssignments).where(eq(transportAssignments.id, inv.assignmentId));
  if (inv.revokedAt || !a || !SESSION_OK.includes(a.status)) throw gone('revoked', 'This link is no longer valid – access was withdrawn or a newer link was issued. Contact the exporter who sent it.');
  if (inv.expiresAt < new Date()) throw gone('expired', 'This link has expired. Ask the exporter to send a new one.');
  return { inv, a };
}

/** Step 1 – check the link. Returns only the masked email the code will go to. */
export async function openTransportInvitation(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inv.firstOpenedAt) await db().update(transportInvitations).set({ firstOpenedAt: new Date() }).where(eq(transportInvitations.id, inv.id));
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), expiresAt: inv.expiresAt, emailMode: channelModes().email, redirected: !!config.mailOverrideTo };
}

/** Step 2 – email a 6-digit code to the invited address. */
export async function sendTransportCode(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inviteDeliveryAvailable()) throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so a code cannot be sent. Contact the exporter.');
  if (inv.otpSentAt && Date.now() - inv.otpSentAt.getTime() < OTP_RESEND_SECONDS * 1000) throw tooMany('A code was sent less than a minute ago. Check your inbox (and spam folder) before asking for another.');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await db()
    .update(transportInvitations)
    .set({ otpHash: sha256(`${inv.id}:${code}`), otpExpiresAt: new Date(Date.now() + OTP_MINUTES * 60_000), otpAttempts: 0, otpSentAt: new Date() })
    .where(eq(transportInvitations.id, inv.id));
  await send('email', {
    to: inv.email,
    subject: `Your access code: ${code}`,
    body: `Your one-time code for the shipment transport workspace is ${code}.\n\nIt is valid for ${OTP_MINUTES} minutes. If you did not request it, ignore this email.`,
  });
  const mode = channelModes().email;
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), mode, redirected: !!config.mailOverrideTo, note: mode === 'dev_outbox' ? 'Development server: the code was written to the dev outbox, not emailed.' : null };
}

/** Step 3 – verify the code and start a restricted session for this one assignment. */
export async function verifyTransportCode(token: string, code: string, meta: { ip?: string; userAgent?: string }) {
  if (!/^\d{6}$/.test(code)) throw badRequest('Enter the 6-digit code from the email');
  return tx(async () => {
    const { inv, a } = await loadInvitation(token);
    const [locked] = await db().select().from(transportInvitations).where(eq(transportInvitations.id, inv.id)).for('update');
    if (!locked!.otpHash || !locked!.otpExpiresAt || locked!.otpExpiresAt < new Date()) throw badRequest('The code has expired. Ask for a new code.');
    if (locked!.otpAttempts >= OTP_MAX_ATTEMPTS) throw tooMany('Too many wrong codes. Ask for a new code.');
    if (!safeEqual(locked!.otpHash, sha256(`${inv.id}:${code}`))) {
      await db().update(transportInvitations).set({ otpAttempts: locked!.otpAttempts + 1 }).where(eq(transportInvitations.id, inv.id));
      throw badRequest('That code is not correct');
    }
    const first = !locked!.redeemedAt;
    await db().update(transportInvitations).set({ otpHash: null, otpExpiresAt: null, otpAttempts: 0, redeemedAt: locked!.redeemedAt ?? new Date() }).where(eq(transportInvitations.id, inv.id));
    const sessionToken = randomToken(32);
    const expiresAt = new Date(Date.now() + config.brokerSessionHours * 3600_000);
    const id = newId('tss');
    await db().insert(transportSessions).values({ id, invitationId: inv.id, assignmentId: a.id, shipmentId: a.shipmentId, tokenHash: sha256(sessionToken), expiresAt, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null });
    if (a.status === 'invited') await db().update(transportAssignments).set({ status: 'awaiting_response', updatedAt: new Date() }).where(eq(transportAssignments.id, a.id));
    if (first) {
      const p: TransporterPrincipal = { type: 'transporter', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: id, name: a.contactName, orgName: a.businessName, email: a.email };
      await recordEvent(p, { shipmentId: a.shipmentId, eventType: 'transport.invitation_redeemed', summary: `Transporter opened the link and verified their email (${a.businessName})`, source: 'transporter_reported', newValue: { assignmentId: a.id } });
    }
    return { sessionToken, expiresAt };
  });
}

export const transportCookieOptions = (expiresAt?: Date) => ({
  httpOnly: true,
  secure: config.isProd,
  sameSite: 'strict' as const,
  path: '/api',
  ...(expiresAt ? { expires: expiresAt } : {}),
});

/** Resolve the transporter session from its cookie; re-checks revocation and assignment state on every request. */
export async function transporterFromCookie(raw: string | undefined): Promise<TransporterPrincipal | null> {
  if (!raw) return null;
  const [sess] = await db().select().from(transportSessions).where(eq(transportSessions.tokenHash, sha256(raw)));
  if (!sess || sess.revokedAt || sess.expiresAt < new Date()) return null;
  const [inv] = await db().select().from(transportInvitations).where(eq(transportInvitations.id, sess.invitationId));
  const [a] = await db().select().from(transportAssignments).where(eq(transportAssignments.id, sess.assignmentId));
  const [s] = await db().select({ status: exportShipments.status }).from(exportShipments).where(eq(exportShipments.id, sess.shipmentId));
  if (!inv || inv.revokedAt || !a || !SESSION_OK.includes(a.status) || !s || s.status === 'cancelled') return null;
  if (!sess.lastSeenAt || Date.now() - sess.lastSeenAt.getTime() > 60_000) await db().update(transportSessions).set({ lastSeenAt: new Date() }).where(eq(transportSessions.id, sess.id));
  return { type: 'transporter', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: sess.id, name: a.contactName, orgName: a.businessName, email: a.email };
}

export async function requireTransporterSession(req: Request, res: Response, next: NextFunction) {
  try {
    const t = await transporterFromCookie(req.cookies?.[TRANSPORT_COOKIE]);
    if (!t) {
      res.clearCookie(TRANSPORT_COOKIE, transportCookieOptions());
      return next(unauthorized('Your access has ended or was withdrawn. Open the link again, or ask the exporter for a new one.'));
    }
    req.transporter = t;
    next();
  } catch (err) {
    next(err);
  }
}

export async function endTransportSession(raw: string | undefined) {
  if (!raw) return;
  await db().update(transportSessions).set({ revokedAt: new Date() }).where(and(eq(transportSessions.tokenHash, sha256(raw)), isNull(transportSessions.revokedAt)));
}
