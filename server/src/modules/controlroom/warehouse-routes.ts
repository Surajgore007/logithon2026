import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  warehouseHandoverAckSchema, warehouseHandoverSchema, warehouseInviteSchema,
  warehouseMessageSchema, warehouseMilestoneSchema, warehouseRespondSchema,
} from '@softlink/shared';
import { config } from '../../config';
import { badRequest } from '../../lib/errors';
import { param, parse } from '../../lib/http';
import { upload } from '../documents/routes';
import type { Principal } from './context';
import { mountPartnerCustody } from './custody-routes';
import { signFileLink } from './files';
import * as w from './warehouse';
import {
  endWarehouseSession, openWarehouseInvitation, requireWarehouseSession,
  sendWarehouseCode, verifyWarehouseCode, WAREHOUSE_COOKIE, warehouseCookieOptions,
} from './warehouse-access';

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

/** Warehouse / CFS routes mounted on the exporter router (/api/cr). */
export function mountExporterWarehouse(r: Router) {
  r.get('/shipments/:id/warehouse', async (req, res) => res.json(await w.shipmentWarehouse(E(req), param(req, 'id'))));
  r.post('/shipments/:id/warehouse', limiter(30, 60), async (req, res) => res.status(201).json(await w.inviteWarehouse(E(req), param(req, 'id'), parse(warehouseInviteSchema, req.body))));
  r.post('/warehouse/:aid/reissue', limiter(20, 60), async (req, res) => res.status(201).json(await w.reissueWarehouseInvitation(E(req), param(req, 'aid'))));
  r.post('/warehouse/:aid/withdraw', async (req, res) => res.json(await w.revokeWarehouseAssignment(E(req), param(req, 'aid'), parse(z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(500) }), req.body).reason)));
  r.post('/warehouse/:aid/link-copied', async (req, res) => res.json(await w.markWarehouseLinkShared(E(req), param(req, 'aid'))));
  r.post('/warehouse/:aid/handovers/:hid/ack', async (req, res) => {
    const b = parse(warehouseHandoverAckSchema, req.body);
    res.json(await w.ackWarehouseHandover(E(req), param(req, 'aid'), param(req, 'hid'), b.decision, b.note));
  });
  r.post('/warehouse/:aid/messages', async (req, res) => res.status(201).json(await w.postWarehouseMessage(E(req), param(req, 'aid'), parse(warehouseMessageSchema, req.body))));
  r.patch('/documents/:id/warehouse-sharing', async (req, res) => res.json(await w.setDocWarehouseSharing(E(req), param(req, 'id'), parse(z.object({ shared: z.boolean() }), req.body).shared)));
}

// ═════════════════════════════ warehouse link entry: /api/warehouse-access ═════════════════════════════
export const warehouseAccessRouter = Router();
const tokenBody = z.object({ token: z.string().min(20).max(100) });
warehouseAccessRouter.post('/open', limiter(30), async (req, res) => res.json(await openWarehouseInvitation(parse(tokenBody, req.body).token)));
warehouseAccessRouter.post('/send-code', limiter(8), async (req, res) => res.json(await sendWarehouseCode(parse(tokenBody, req.body).token)));
warehouseAccessRouter.post('/verify', limiter(15), async (req, res) => {
  const b = parse(tokenBody.extend({ code: z.string().trim() }), req.body);
  const s = await verifyWarehouseCode(b.token, b.code, { ip: req.ip, userAgent: req.header('user-agent') });
  res.cookie(WAREHOUSE_COOKIE, s.sessionToken, warehouseCookieOptions(s.expiresAt));
  res.json({ ok: true, expiresAt: s.expiresAt });
});

// ═════════════════════════════ warehouse workspace: /api/warehouse ═════════════════════════════
const W = (req: Request) => req.warehouse!;
const A = (req: Request) => W(req).assignmentId;
export const warehouseRouter = Router();

warehouseRouter.post('/logout', async (req, res) => {
  await endWarehouseSession(req.cookies?.[WAREHOUSE_COOKIE]);
  res.clearCookie(WAREHOUSE_COOKIE, warehouseCookieOptions());
  res.json({ ok: true });
});

warehouseRouter.use(requireWarehouseSession);

mountPartnerCustody(warehouseRouter, W);
warehouseRouter.get('/workspace', async (req, res) => res.json({ me: { name: W(req).name, businessName: W(req).orgName }, ...(await w.warehouseAssignmentDetail(W(req), A(req))) }));
warehouseRouter.post('/respond', async (req, res) => {
  const b = parse(warehouseRespondSchema, req.body);
  res.json(await w.respondToWarehouseAssignment(W(req), A(req), b.decision, b.reason));
});
warehouseRouter.post('/milestones', async (req, res) => res.status(201).json(await w.recordWarehouseMilestone(W(req), A(req), parse(warehouseMilestoneSchema, req.body))));
warehouseRouter.post('/handover', async (req, res) => res.status(201).json(await w.recordWarehouseHandover(W(req), A(req), parse(warehouseHandoverSchema, req.body))));
warehouseRouter.post('/complete', async (req, res) => res.json(await w.completeWarehouseAssignment(W(req), A(req))));
warehouseRouter.post('/documents', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Choose a file to upload');
  const b = parse(z.object({ docType: z.string().max(40), title: z.string().trim().max(200).optional().nullable(), replacesDocumentId: z.string().max(40).optional().nullable() }), req.body ?? {});
  res.status(201).json(await w.uploadWarehouseDocument(W(req), A(req), req.file, b));
});
warehouseRouter.get('/documents/:id/link', async (req, res) => {
  const d = await w.docForWarehouse(W(req), param(req, 'id'));
  res.json(signFileLink(W(req), d.id, req.query.mode === 'inline' ? 'inline' : 'attachment'));
});
warehouseRouter.post('/messages', async (req, res) => res.status(201).json(await w.postWarehouseMessage(W(req), A(req), parse(warehouseMessageSchema, req.body))));
