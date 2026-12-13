import type { Response } from 'express';
import { eq } from 'drizzle-orm';
import { config } from '../../config';
import { db } from '../../db/client';
import { crDocuments } from '../../db/schema';
import { hmacSha256, safeEqual } from '../../lib/crypto';
import { AppError } from '../../lib/errors';
import { storage } from '../../platform/storage';
import { findUserWithOrg } from '../auth/repository';
import { brokerFromCookie } from './broker-access';
import { docForPrincipal } from './service';
import type { Actor, ForwarderPrincipal, Principal, TransporterPrincipal, WarehousePrincipal } from './context';
import { docForForwarder } from './forwarder';
import { forwarderFromCookie } from './forwarder-access';
import { docForTransporter } from './transport';
import { transporterFromCookie } from './transport-access';
import { docForWarehouse } from './warehouse';
import { warehouseFromCookie } from './warehouse-access';

/**
 * Short-lived signed download links. A link names the document, the principal it was issued to
 * and an expiry (default 5 minutes). When it is used, the principal's access is checked again, so
 * a revoked broker or removed user cannot use a link issued earlier. Files are never public.
 */
const secret = () => `${config.jwtSecret}:file-links`;
interface LinkClaims {
  d: string;
  p: string; // u:<userId> | b:<broker sessionId> | t:<transporter sessionId>
  x: number;
  m: 'inline' | 'attachment';
}

export function signFileLink(p: Actor, documentId: string, mode: 'inline' | 'attachment') {
  const actorTag =
    p.type === 'exporter'
      ? `u:${p.userId}`
      : p.type === 'transporter'
        ? `t:${p.sessionId}`
        : p.type === 'warehouse'
          ? `w:${p.sessionId}`
          : p.type === 'forwarder'
            ? `f:${p.sessionId}`
            : `b:${p.sessionId}`;
  const claims: LinkClaims = { d: documentId, p: actorTag, x: Date.now() + config.fileLinkSeconds * 1000, m: mode };
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return { url: `/api/files/${body}.${hmacSha256(secret(), body)}`, expiresAt: new Date(claims.x) };
}

const denied = () => new AppError(403, 'link_invalid', 'This download link has expired or is not valid. Open the document again from the shipment page.');

export async function serveSignedFile(token: string, res: Response, brokerCookie: string | undefined, transportCookie?: string, warehouseCookie?: string, forwarderCookie?: string) {
  const [body, sig] = token.split('.');
  if (!body || !sig || !safeEqual(sig, hmacSha256(secret(), body))) throw denied();
  let claims: LinkClaims;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LinkClaims;
  } catch {
    throw denied();
  }
  if (claims.x < Date.now()) throw denied();
  let principal: Principal | null = null;
  if (claims.p.startsWith('u:')) {
    const row = await findUserWithOrg(claims.p.slice(2));
    if (row && row.user.status === 'active' && row.org.kind === 'exporter' && !row.org.deletedAt)
      principal = { type: 'exporter', userId: row.user.id, orgId: row.org.id, name: row.user.name, orgName: row.org.name };
  } else if (claims.p.startsWith('b:')) {
    // the link must be used from the same broker session that requested it
    const b = await brokerFromCookie(brokerCookie);
    if (b && b.sessionId === claims.p.slice(2)) principal = b;
  }
  let transporter: TransporterPrincipal | null = null;
  if (claims.p.startsWith('t:')) {
    // the link must be used from the same transporter session that requested it
    const t = await transporterFromCookie(transportCookie);
    if (t && t.sessionId === claims.p.slice(2)) transporter = t;
  }
  let warehouse: WarehousePrincipal | null = null;
  if (claims.p.startsWith('w:')) {
    const w = await warehouseFromCookie(warehouseCookie);
    if (w && w.sessionId === claims.p.slice(2)) warehouse = w;
  }
  let forwarder: ForwarderPrincipal | null = null;
  if (claims.p.startsWith('f:')) {
    const fw = await forwarderFromCookie(forwarderCookie);
    if (fw && fw.sessionId === claims.p.slice(2)) forwarder = fw;
  }
  if (!principal && !transporter && !warehouse && !forwarder) throw denied();
  const d = forwarder
    ? await docForForwarder(forwarder, claims.d).catch(() => null)
    : transporter
    ? await docForTransporter(transporter, claims.d).catch(() => null)
    : warehouse
      ? await docForWarehouse(warehouse, claims.d).catch(() => null)
      : await docForPrincipal(principal!, claims.d).catch(() => null);
  if (!d) throw denied();
  const [current] = await db().select({ key: crDocuments.storageKey }).from(crDocuments).where(eq(crDocuments.id, d.id));
  const buf = await storage().get(current!.key);
  const inlineOk = claims.m === 'inline' && (d.mime === 'application/pdf' || d.mime.startsWith('image/'));
  res.setHeader('Content-Type', d.mime);
  res.setHeader('Content-Length', String(buf.length));
  res.setHeader('Content-Disposition', `${inlineOk ? 'inline' : 'attachment'}; filename="${d.filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; plugin-types application/pdf; sandbox allow-same-origin");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(buf);
}
