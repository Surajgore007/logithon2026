import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { forwarderBookingSchema, forwarderInviteSchema, forwarderMessageSchema, forwarderMilestoneSchema, forwarderRespondSchema } from '@softlink/shared';
import { config } from '../../config';
import { badRequest } from '../../lib/errors';
import { param, parse } from '../../lib/http';
import { upload } from '../documents/routes';
import type { Principal } from './context';
import { mountPartnerCustody } from './custody-routes';
import { signFileLink } from './files';
import * as f from './forwarder';
import {
  endForwarderSession, FORWARDER_COOKIE, forwarderCookieOptions, openForwarderInvitation, requireForwarderSession, sendForwarderCode, verifyForwarderCode,
} from './forwarder-access';

type Exporter = Extract<Principal, { type: 'exporter' }>;
const E = (req: Request) => req.principal as Exporter;
const limiter = (max: number, minutes = 15) =>
  rateLimit({
    windowMs: minutes * 60_000,
    limit: config.isTest ? 10_000 : max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many attempts. Please wait a few minutes and try again.' } }),
  });

/** Forwarder / Carrier routes on the exporter router (/api/cr). */
export function mountExporterForwarder(r: Router) {
  r.get('/shipments/:id/forwarder', async (req, res) => res.json(await f.shipmentForwarder(E(req), param(req, 'id'))));
  r.post('/shipments/:id/forwarder', limiter(30, 60), async (req, res) => res.status(201).json(await f.inviteForwarder(E(req), param(req, 'id'), parse(forwarderInviteSchema, req.body))));
  r.post('/forwarder/:aid/reissue', limiter(20, 60), async (req, res) => res.status(201).json(await f.reissueForwarderInvitation(E(req), param(req, 'aid'))));
  r.post('/forwarder/:aid/withdraw', async (req, res) => res.json(await f.withdrawForwarder(E(req), param(req, 'aid'), parse(z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(500) }), req.body).reason)));
  r.post('/forwarder/:aid/link-copied', async (req, res) => res.json(await f.markForwarderLinkShared(E(req), param(req, 'aid'))));
  r.post('/forwarder/:aid/messages', async (req, res) => res.status(201).json(await f.postForwarderMessage(E(req), param(req, 'aid'), parse(forwarderMessageSchema, req.body))));
  r.patch('/documents/:id/forwarder-sharing', async (req, res) => res.json(await f.setDocForwarderSharing(E(req), param(req, 'id'), parse(z.object({ shared: z.boolean() }), req.body).shared)));
}

// ── link entry: /api/forwarder-access ──
export const forwarderAccessRouter = Router();
const tokenBody = z.object({ token: z.string().min(20).max(100) });
forwarderAccessRouter.post('/open', limiter(30), async (req, res) => res.json(await openForwarderInvitation(parse(tokenBody, req.body).token)));
forwarderAccessRouter.post('/send-code', limiter(8), async (req, res) => res.json(await sendForwarderCode(parse(tokenBody, req.body).token)));
forwarderAccessRouter.post('/verify', limiter(15), async (req, res) => {
  const b = parse(tokenBody.extend({ code: z.string().trim() }), req.body);
  const s = await verifyForwarderCode(b.token, b.code, { ip: req.ip, userAgent: req.header('user-agent') });
  res.cookie(FORWARDER_COOKIE, s.sessionToken, forwarderCookieOptions(s.expiresAt));
  res.json({ ok: true, expiresAt: s.expiresAt });
});

// ── workspace: /api/forwarder ──
const F = (req: Request) => req.forwarder!;
const A = (req: Request) => F(req).assignmentId;
export const forwarderRouter = Router();
forwarderRouter.post('/logout', async (req, res) => {
  await endForwarderSession(req.cookies?.[FORWARDER_COOKIE]);
  res.clearCookie(FORWARDER_COOKIE, forwarderCookieOptions());
  res.json({ ok: true });
});
forwarderRouter.use(requireForwarderSession);
mountPartnerCustody(forwarderRouter, F);
forwarderRouter.get('/workspace', async (req, res) => res.json({ me: { name: F(req).name, businessName: F(req).orgName }, ...(await f.forwarderAssignmentDetail(F(req), A(req))) }));
forwarderRouter.post('/respond', async (req, res) => {
  const b = parse(forwarderRespondSchema, req.body);
  res.json(await f.respondToForwarderAssignment(F(req), A(req), b.decision, b.reason));
});
forwarderRouter.post('/booking', async (req, res) => res.status(201).json(await f.recordForwarderBooking(F(req), A(req), parse(forwarderBookingSchema, req.body))));
forwarderRouter.post('/milestones', async (req, res) => res.status(201).json(await f.recordForwarderMilestone(F(req), A(req), parse(forwarderMilestoneSchema, req.body))));
forwarderRouter.post('/complete', async (req, res) => res.json(await f.completeForwarderAssignment(F(req), A(req))));
forwarderRouter.post('/documents', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Choose a file to upload');
  const b = parse(z.object({ docType: z.string().max(40), title: z.string().trim().max(200).optional().nullable(), replacesDocumentId: z.string().max(40).optional().nullable() }), req.body ?? {});
  res.status(201).json(await f.uploadForwarderDocument(F(req), A(req), req.file, b));
});
forwarderRouter.get('/documents/:id/link', async (req, res) => {
  const d = await f.docForForwarder(F(req), param(req, 'id'));
  res.json(signFileLink(F(req), d.id, req.query.mode === 'inline' ? 'inline' : 'attachment'));
});
forwarderRouter.post('/messages', async (req, res) => res.status(201).json(await f.postForwarderMessage(F(req), A(req), parse(forwarderMessageSchema, req.body))));
