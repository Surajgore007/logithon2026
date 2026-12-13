import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  handoverAckSchema, handoverSchema, scheduleResponseSchema, transportInviteSchema, transportIssueSchema, transportIssueStatusSchema, transportMessageSchema,
  transportMilestoneSchema, transportRespondSchema, transportScheduleSchema, vehicleSchema,
} from '@softlink/shared';
import { config } from '../../config';
import { badRequest } from '../../lib/errors';
import { param, parse } from '../../lib/http';
import { upload } from '../documents/routes';
import type { Principal } from './context';
import { mountPartnerCustody } from './custody-routes';
import { signFileLink } from './files';
import * as t from './transport';
import { endTransportSession, openTransportInvitation, requireTransporterSession, sendTransportCode, TRANSPORT_COOKIE, transportCookieOptions, verifyTransportCode } from './transport-access';

type Exporter = Extract<Principal, { type: 'exporter' }>;
const E = (req: Request) => req.principal as Exporter;
const limiter = (max: number, minutes = 15) =>
  rateLimit({
    windowMs: minutes * 60_000, limit: config.isTest ? 10_000 : max, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many attempts. Please wait a few minutes and try again.' } }),
  });

/** Transport routes added to the exporter router (/api/cr), which already enforces the exporter role. */
export function mountExporterTransport(r: Router) {
  r.get('/shipments/:id/transport', async (req, res) => res.json(await t.shipmentTransport(E(req), param(req, 'id'))));
  r.post('/shipments/:id/transport', limiter(30, 60), async (req, res) => res.status(201).json(await t.inviteTransporter(E(req), param(req, 'id'), parse(transportInviteSchema, req.body))));
  r.post('/transport/:aid/reissue', limiter(20, 60), async (req, res) => res.status(201).json(await t.reissueInvitation(E(req), param(req, 'aid'))));
  r.post('/transport/:aid/withdraw', async (req, res) => res.json(await t.withdrawAssignment(E(req), param(req, 'aid'), parse(z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(500) }), req.body).reason)));
  r.post('/transport/:aid/link-copied', async (req, res) => res.json(await t.markLinkShared(E(req), param(req, 'aid'))));
  r.patch('/transport/:aid', async (req, res) => res.json(await t.setShareWithBroker(E(req), param(req, 'aid'), parse(z.object({ shareWithBroker: z.boolean() }), req.body).shareWithBroker)));
  r.post('/transport/:aid/schedules/:sid/respond', async (req, res) => {
    const b = parse(scheduleResponseSchema, req.body);
    res.json(await t.respondSchedule(E(req), param(req, 'aid'), param(req, 'sid'), b.decision, b.note));
  });
  r.post('/transport/:aid/milestones/:mid/acknowledge', async (req, res) => res.json(await t.acknowledgePickup(E(req), param(req, 'aid'), param(req, 'mid'))));
  r.post('/transport/:aid/handovers/:hid/ack', async (req, res) => {
    const b = parse(handoverAckSchema, req.body);
    res.json(await t.ackHandover(E(req), param(req, 'aid'), param(req, 'hid'), b.decision, b.note));
  });
  r.post('/transport/:aid/issues', async (req, res) => res.status(201).json(await t.createIssue(E(req), param(req, 'aid'), parse(transportIssueSchema, req.body))));
  r.post('/transport/issues/:id/status', async (req, res) => {
    const b = parse(transportIssueStatusSchema, req.body);
    res.json(await t.setIssueStatus(E(req), param(req, 'id'), b.status, b.note));
  });
  r.post('/transport/:aid/messages', async (req, res) => res.status(201).json(await t.postMessage(E(req), param(req, 'aid'), parse(transportMessageSchema, req.body))));
  r.patch('/documents/:id/transporter-sharing', async (req, res) => res.json(await t.setDocTransporterSharing(E(req), param(req, 'id'), parse(z.object({ shared: z.boolean() }), req.body).shared)));
}

// ═════════════════════════════ transporter link entry: /api/transport-access ═════════════════════════════
export const transportAccessRouter = Router();
const tokenBody = z.object({ token: z.string().min(20).max(100) });
transportAccessRouter.post('/open', limiter(30), async (req, res) => res.json(await openTransportInvitation(parse(tokenBody, req.body).token)));
transportAccessRouter.post('/send-code', limiter(8), async (req, res) => res.json(await sendTransportCode(parse(tokenBody, req.body).token)));
transportAccessRouter.post('/verify', limiter(15), async (req, res) => {
  const b = parse(tokenBody.extend({ code: z.string().trim() }), req.body);
  const s = await verifyTransportCode(b.token, b.code, { ip: req.ip, userAgent: req.header('user-agent') });
  res.cookie(TRANSPORT_COOKIE, s.sessionToken, transportCookieOptions(s.expiresAt));
  res.json({ ok: true, expiresAt: s.expiresAt });
});

// ═════════════════════════════ transporter workspace: /api/transport (restricted session, one assignment) ═════════════════════════════
const T = (req: Request) => req.transporter!;
export const transporterRouter = Router();
transporterRouter.post('/logout', async (req, res) => {
  await endTransportSession(req.cookies?.[TRANSPORT_COOKIE]);
  res.clearCookie(TRANSPORT_COOKIE, transportCookieOptions());
  res.json({ ok: true });
});
transporterRouter.use(requireTransporterSession);
const A = (req: Request) => T(req).assignmentId;

mountPartnerCustody(transporterRouter, T);
transporterRouter.get('/workspace', async (req, res) => res.json({ me: { name: T(req).name, businessName: T(req).orgName }, ...(await t.assignmentDetail(T(req), A(req))) }));
transporterRouter.post('/respond', async (req, res) => {
  const b = parse(transportRespondSchema, req.body);
  res.json(await t.respondToAssignment(T(req), A(req), b.decision, b.reason));
});
transporterRouter.post('/schedules', async (req, res) => res.status(201).json(await t.proposeSchedule(T(req), A(req), parse(transportScheduleSchema, req.body))));
transporterRouter.post('/vehicles', async (req, res) => res.status(201).json(await t.allocateVehicle(T(req), A(req), parse(vehicleSchema, req.body))));
transporterRouter.post('/milestones', async (req, res) => res.status(201).json(await t.recordMilestone(T(req), A(req), parse(transportMilestoneSchema, req.body))));
transporterRouter.post('/handover', async (req, res) => res.status(201).json(await t.recordHandover(T(req), A(req), parse(handoverSchema, req.body))));
transporterRouter.post('/complete', async (req, res) => res.json(await t.completeAssignment(T(req), A(req))));
transporterRouter.post('/documents', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Choose a file to upload');
  const b = parse(z.object({ docType: z.string().max(40), title: z.string().trim().max(200).optional().nullable(), replacesDocumentId: z.string().max(40).optional().nullable() }), req.body ?? {});
  res.status(201).json(await t.uploadTransportDocument(T(req), A(req), req.file, b));
});
transporterRouter.get('/documents/:id/link', async (req, res) => {
  const d = await t.docForTransporter(T(req), param(req, 'id'));
  res.json(signFileLink(T(req), d.id, req.query.mode === 'inline' ? 'inline' : 'attachment'));
});
transporterRouter.post('/issues', async (req, res) => res.status(201).json(await t.createIssue(T(req), A(req), parse(transportIssueSchema, req.body))));
transporterRouter.post('/issues/:id/status', async (req, res) => {
  const b = parse(transportIssueStatusSchema, req.body);
  res.json(await t.setIssueStatus(T(req), param(req, 'id'), b.status, b.note));
});
transporterRouter.post('/messages', async (req, res) => res.status(201).json(await t.postMessage(T(req), A(req), parse(transportMessageSchema, req.body))));
