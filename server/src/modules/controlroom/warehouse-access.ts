import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { exportShipments, warehouseAssignments, warehouseInvitations, warehouseSessions } from '../../db/schema';
import { randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { AppError, badRequest, tooMany, unauthorized } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { channelModes, send } from '../../platform/channels';
import { maskEmail, recordEvent, type WarehousePrincipal } from './context';
import { inviteDeliveryAvailable } from './service';

/**
 * Warehouse / CFS access mirrors the Transporter and Customs Broker flows:
 * invitation token (from the URL fragment) -> 6-digit one-time code emailed to the invited address
 * -> restricted session cookie (`sl_warehouse`) bound to one warehouse assignment.
 * No account, no password. Raw tokens and OTPs are never stored or logged.
 */
export const WAREHOUSE_COOKIE = 'sl_warehouse';
const OTP_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_SECONDS = 60;
const SESSION_OK = ['invited', 'awaiting_response', 'accepted', 'rejected', 'completed'];

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      warehouse?: WarehousePrincipal;
    }
  }
}

const invalid = () => new AppError(404, 'invalid_link', 'This link is not valid. Check that you opened the complete link the exporter sent you.');
const gone = (code: string, message: string) => new AppError(410, code, message);

async function loadInvitation(token: string) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw invalid();
  const [inv] = await db().select().from(warehouseInvitations).where(eq(warehouseInvitations.tokenHash, sha256(token)));
  if (!inv) throw invalid();
  const [a] = await db().select().from(warehouseAssignments).where(eq(warehouseAssignments.id, inv.assignmentId));
  if (inv.revokedAt || !a || !SESSION_OK.includes(a.status)) {
    throw gone('revoked', 'This link is no longer valid – access was withdrawn or a newer link was issued. Contact the exporter who sent it.');
  }
  if (inv.expiresAt < new Date()) throw gone('expired', 'This link has expired. Ask the exporter to send a new one.');
  return { inv, a };
}

export async function openWarehouseInvitation(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inv.firstOpenedAt) await db().update(warehouseInvitations).set({ firstOpenedAt: new Date() }).where(eq(warehouseInvitations.id, inv.id));
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), expiresAt: inv.expiresAt, emailMode: channelModes().email, redirected: !!config.mailOverrideTo };
}

export async function sendWarehouseCode(token: string) {
  const { inv } = await loadInvitation(token);
  if (!inviteDeliveryAvailable()) throw new AppError(503, 'email_not_configured', 'Email delivery is not configured on this server, so a code cannot be sent. Contact the exporter.');
  if (inv.otpSentAt && Date.now() - inv.otpSentAt.getTime() < OTP_RESEND_SECONDS * 1000) {
    throw tooMany('A code was sent less than a minute ago. Check your inbox (and spam folder) before asking for another.');
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await db()
    .update(warehouseInvitations)
    .set({ otpHash: sha256(`${inv.id}:${code}`), otpExpiresAt: new Date(Date.now() + OTP_MINUTES * 60_000), otpAttempts: 0, otpSentAt: new Date() })
    .where(eq(warehouseInvitations.id, inv.id));
  await send('email', {
    to: inv.email,
    subject: `Your access code: ${code}`,
    body: `Your one-time code for the Warehouse / CFS shipment workspace is ${code}.\n\nIt is valid for ${OTP_MINUTES} minutes. If you did not request it, ignore this email.`,
  });
  const mode = channelModes().email;
  return { sentTo: maskEmail(config.mailOverrideTo || inv.email), mode, redirected: !!config.mailOverrideTo, note: mode === 'dev_outbox' ? 'Development server: the code was written to the dev outbox, not emailed.' : null };
}

export async function verifyWarehouseCode(token: string, code: string, meta: { ip?: string; userAgent?: string }) {
  if (!/^\d{6}$/.test(code)) throw badRequest('Enter the 6-digit code from the email');
  return tx(async () => {
    const { inv, a } = await loadInvitation(token);
    const [locked] = await db().select().from(warehouseInvitations).where(eq(warehouseInvitations.id, inv.id)).for('update');
    if (!locked!.otpHash || !locked!.otpExpiresAt || locked!.otpExpiresAt < new Date()) throw badRequest('The code has expired. Ask for a new code.');
    if (locked!.otpAttempts >= OTP_MAX_ATTEMPTS) throw tooMany('Too many wrong codes. Ask for a new code.');
    if (!safeEqual(locked!.otpHash, sha256(`${inv.id}:${code}`))) {
      await db().update(warehouseInvitations).set({ otpAttempts: locked!.otpAttempts + 1 }).where(eq(warehouseInvitations.id, inv.id));
      throw badRequest('That code is not correct');
    }
    const first = !locked!.firstAcceptedAt;
    await db()
      .update(warehouseInvitations)
      .set({ otpHash: null, otpExpiresAt: null, otpAttempts: 0, firstAcceptedAt: locked!.firstAcceptedAt ?? new Date() })
      .where(eq(warehouseInvitations.id, inv.id));
    const sessionToken = randomToken(32);
    const expiresAt = new Date(Date.now() + config.brokerSessionHours * 3600_000);
    const id = newId('wss');
    await db().insert(warehouseSessions).values({
      id,
      invitationId: inv.id,
      assignmentId: a.id,
      shipmentId: a.shipmentId,
      tokenHash: sha256(sessionToken),
      expiresAt,
      ip: meta.ip ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
    });
    if (a.status === 'invited') await db().update(warehouseAssignments).set({ status: 'awaiting_response', updatedAt: new Date() }).where(eq(warehouseAssignments.id, a.id));
    if (first) {
      const p: WarehousePrincipal = { type: 'warehouse', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: id, name: a.contactName, orgName: a.facilityName, email: a.email };
      await recordEvent(p, {
        shipmentId: a.shipmentId,
        eventType: 'warehouse.invitation_redeemed',
        summary: `Warehouse / CFS opened the link and verified their email (${a.facilityName})`,
        source: 'warehouse_reported',
        newValue: { assignmentId: a.id },
      });
    }
    return { sessionToken, expiresAt };
  });
}

export const warehouseCookieOptions = (expiresAt?: Date) => ({
  httpOnly: true,
  secure: config.isProd,
  sameSite: 'strict' as const,
  path: '/api',
  ...(expiresAt ? { expires: expiresAt } : {}),
});

export async function warehouseFromCookie(raw: string | undefined): Promise<WarehousePrincipal | null> {
  if (!raw) return null;
  const [sess] = await db().select().from(warehouseSessions).where(eq(warehouseSessions.tokenHash, sha256(raw)));
  if (!sess || sess.revokedAt || sess.expiresAt < new Date()) return null;
  const [inv] = await db().select().from(warehouseInvitations).where(eq(warehouseInvitations.id, sess.invitationId));
  const [a] = await db().select().from(warehouseAssignments).where(eq(warehouseAssignments.id, sess.assignmentId));
  const [s] = await db().select({ status: exportShipments.status }).from(exportShipments).where(eq(exportShipments.id, sess.shipmentId));
  if (!inv || inv.revokedAt || !a || !SESSION_OK.includes(a.status) || !s || s.status === 'cancelled') return null;
  if (!sess.lastSeenAt || Date.now() - sess.lastSeenAt.getTime() > 60_000) await db().update(warehouseSessions).set({ lastSeenAt: new Date() }).where(eq(warehouseSessions.id, sess.id));
  return { type: 'warehouse', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: sess.id, name: a.contactName, orgName: a.facilityName, email: a.email };
}

export async function requireWarehouseSession(req: Request, res: Response, next: NextFunction) {
  try {
    const w = await warehouseFromCookie(req.cookies?.[WAREHOUSE_COOKIE]);
    if (!w) {
      res.clearCookie(WAREHOUSE_COOKIE, warehouseCookieOptions());
      return next(unauthorized('Your access has ended or was withdrawn. Open the link again, or ask the exporter for a new one.'));
    }
    req.warehouse = w;
    next();
  } catch (err) {
    next(err);
  }
}

export async function endWarehouseSession(raw: string | undefined) {
  if (!raw) return;
  await db().update(warehouseSessions).set({ revokedAt: new Date() }).where(and(eq(warehouseSessions.tokenHash, sha256(raw)), isNull(warehouseSessions.revokedAt)));
}
