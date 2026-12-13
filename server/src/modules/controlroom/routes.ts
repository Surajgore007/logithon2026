import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  brokerDetailsSchema, brokerRequestSchema, checkGstin, checkIec, companySchema, crDocumentMeta, crShipmentFields, crShipmentPatch, customsMilestoneUpdateSchema,
  docReviewSchema, requestReplySchema, requestStatusSchema,
} from '@softlink/shared';
import { config } from '../../config';
import { aiMode, aiReadinessSummary } from '../../platform/ai';
import { db, tx } from '../../db/client';
import { organizations, outbox, users } from '../../db/schema';
import { badRequest, forbidden } from '../../lib/errors';
import { param, parse } from '../../lib/http';
import { channelModes } from '../../platform/channels';
import { scannerMode } from '../../platform/scanner';
import { storage } from '../../platform/storage';
import { upload } from '../documents/routes';
import { requireAuth } from '../auth/middleware';
import { BROKER_COOKIE, brokerCookieOptions, endBrokerSession, openInvitation, requireBroker, sendCode, verifyCode } from './broker-access';
import type { Principal } from './context';
import { serveSignedFile, signFileLink } from './files';
import { lookupLicence, registryStatus } from './registry';
import * as svc from './service';
import { mountExporterTransport } from './transport-routes';
import { TRANSPORT_COOKIE } from './transport-access';
import { mountExporterWarehouse } from './warehouse-routes';
import { WAREHOUSE_COOKIE } from './warehouse-access';
import { mountExporterForwarder } from './forwarder-routes';
import { mountExporterCustody } from './custody-routes';
import { exporterConversations, shipmentConversations } from './conversations';
import { mountExporterInsights } from './insights-routes';
import { FORWARDER_COOKIE } from './forwarder-access';

const limiter = (max: number, minutes = 15) =>
  rateLimit({
    windowMs: minutes * 60_000,
    limit: config.isTest ? 10_000 : max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many attempts. Please wait a few minutes and try again.' } }),
  });

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: Principal;
    }
  }
}

/** Signed-in exporter → Principal. Service-provider and platform accounts have no control-room access. */
async function requireExporter(req: Request, res: Response, next: NextFunction) {
  await requireAuth(req, res, (err?: unknown) => {
    if (err) return next(err);
    const a = req.actor!;
    if (a.orgKind !== 'exporter') return next(forbidden('This portal is for exporters'));
    if (config.requireEmailVerification && req.method !== 'GET' && !req.authUser?.emailVerifiedAt)
      return next(forbidden('Please confirm your email address first – check your inbox or resend the link from Company profile.'));
    req.principal = { type: 'exporter', userId: a.userId!, orgId: a.orgId!, name: a.userName, orgName: a.orgName };
    next();
  });
}
const P = (req: Request) => req.principal!;
const B = (req: Request) => req.broker!;

// ═════════════════════════════ exporter portal: /api/cr ═════════════════════════════
export const exporterRouter = Router();
exporterRouter.use(requireExporter);

exporterRouter.get('/overview', async (req, res) => res.json(await svc.overview(P(req))));
exporterRouter.get('/notifications', async (req, res) => res.json(await svc.myNotifications((P(req) as { userId: string }).userId)));
exporterRouter.post('/notifications/read', async (req, res) => res.json(await svc.markNotificationsRead((P(req) as { userId: string }).userId)));

exporterRouter.get('/shipments', async (req, res) => res.json(await svc.listShipments(P(req))));
exporterRouter.post('/shipments', async (req, res) => res.status(201).json(await svc.createDraft(P(req), parse(crShipmentFields, req.body))));
exporterRouter.get('/shipments/:id', async (req, res) => res.json(await svc.shipmentDetail(P(req), param(req, 'id'))));
exporterRouter.patch('/shipments/:id', async (req, res) => res.json(await svc.updateShipment(P(req), param(req, 'id'), parse(crShipmentPatch, req.body))));
exporterRouter.post('/shipments/:id/activate', async (req, res) => res.json(await svc.activateShipment(P(req), param(req, 'id'))));
exporterRouter.post('/shipments/:id/discard', async (req, res) => res.json(await svc.discardDraft(P(req), param(req, 'id'))));
exporterRouter.post('/shipments/:id/complete', async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().max(1000).optional().nullable() }), req.body ?? {});
  res.json(await svc.completeShipment(P(req), param(req, 'id'), b.note || null));
});
exporterRouter.post('/shipments/:id/ai-readiness', async (req, res) => {
  const detail = await svc.shipmentDetail(P(req), param(req, 'id'));
  const s = detail.shipment;
  const snapshot = {
    status: s.status,
    mode: s.mode,
    originCountry: s.originCountry,
    destCountry: s.destCountry,
    loadingPort: s.loadingPort,
    destPort: s.destPort,
    goodsDescription: s.goodsDescription,
    hsCode: s.hsCode,
    hsNeedsConfirmation: s.hsNeedsConfirmation,
    incoterm: s.incoterm,
    invoiceNo: s.invoiceNo,
    valueMinor: s.valueMinor,
    currency: s.currency,
    grossWeightKg: s.grossWeightKg,
    packages: s.packages,
    missingRequired: detail.missing.requiredToCreate,
    missingBeforeFiling: detail.missing.beforeFiling,
    uploadedDocTypes: detail.documents.map((d) => ({ type: d.docType, sharedWithBroker: d.sharedWithBroker, status: d.status })),
    brokerAssigned: !!detail.broker,
    brokerState: detail.broker?.invitation?.state ?? null,
    openRequests: detail.requests.filter((r) => r.status === 'open').length,
  };
  const ai = await aiReadinessSummary(snapshot);
  res.json({ ai, mode: ai ? aiMode() : 'rules' });
});

exporterRouter.post('/shipments/:id/documents', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Choose a file to upload');
  const meta = parse(crDocumentMeta, req.body ?? {});
  const doc = await svc.uploadDocument(P(req), param(req, 'id'), req.file, meta);
  if (meta.requestId && req.body?.responseText) await svc.replyToRequest(P(req), meta.requestId, String(req.body.responseText).slice(0, 4000), doc.id);
  res.status(201).json(doc);
});
exporterRouter.patch('/documents/:id', async (req, res) => res.json(await svc.setDocumentSharing(P(req), param(req, 'id'), parse(z.object({ sharedWithBroker: z.boolean() }), req.body).sharedWithBroker)));
exporterRouter.get('/documents/:id/link', async (req, res) => {
  const d = await svc.docForPrincipal(P(req), param(req, 'id'));
  res.json(signFileLink(P(req), d.id, req.query.mode === 'inline' ? 'inline' : 'attachment'));
});

mountExporterTransport(exporterRouter);
mountExporterWarehouse(exporterRouter);
mountExporterForwarder(exporterRouter);
mountExporterInsights(exporterRouter);
mountExporterCustody(exporterRouter);
exporterRouter.get('/shipments/:id/conversations', async (req, res) => res.json(await shipmentConversations(req.principal as Extract<Principal, { type: 'exporter' }>, param(req, 'id'))));
exporterRouter.get('/conversations', async (req, res) => res.json(await exporterConversations(req.principal as Extract<Principal, { type: 'exporter' }>)));

exporterRouter.get('/registry/status', async (_req, res) => res.json(await registryStatus()));
exporterRouter.get('/registry/lookup', limiter(120), async (req, res) => {
  const licence = parse(z.string().trim().min(2, 'Enter a licence number').max(40), req.query.licence);
  res.json(await lookupLicence(licence));
});
exporterRouter.post('/shipments/:id/broker', async (req, res) => res.status(201).json(await svc.assignBroker(P(req), param(req, 'id'), parse(brokerDetailsSchema, req.body))));
exporterRouter.post('/broker-assignments/:id/invitations', limiter(20, 60), async (req, res) => res.status(201).json(await svc.issueInvitation(P(req), param(req, 'id'))));
exporterRouter.post('/broker-assignments/:id/revoke', async (req, res) =>
  res.json(await svc.revokeBroker(P(req), param(req, 'id'), parse(z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(500) }), req.body).reason)),
);
exporterRouter.post('/requests/:id/messages', async (req, res) => {
  const b = parse(requestReplySchema, req.body);
  res.json(await svc.replyToRequest(P(req), param(req, 'id'), b.body, b.documentId));
});

exporterRouter.get('/company', async (req, res) => {
  const p = P(req) as Extract<Principal, { type: 'exporter' }>;
  const [org] = await db().select().from(organizations).where(eq(organizations.id, p.orgId));
  const [u] = await db().select().from(users).where(eq(users.id, p.userId));
  res.json({
    name: org!.name, contactName: u!.name, phone: org!.phone, contactEmail: org!.contactEmail, address: org!.address, city: org!.city, state: org!.state, iec: org!.iec, gstin: org!.gstin,
    checks: [org!.iec ? checkIec(org!.iec, org!.pan) : null, org!.gstin ? checkGstin(org!.gstin) : null].filter(Boolean),
    canEdit: u!.role === 'owner' || u!.role === 'admin',
  });
});
exporterRouter.patch('/company', async (req, res) => {
  const p = P(req) as Extract<Principal, { type: 'exporter' }>;
  if (!['owner', 'admin'].includes(req.actor!.orgRole ?? '')) throw forbidden('Only the account owner can change company details');
  const b = parse(companySchema, req.body);
  await tx(async () => {
    await db().update(organizations).set({ name: b.name, phone: b.phone, contactEmail: b.contactEmail, address: b.address, city: b.city, state: b.state, iec: b.iec, gstin: b.gstin, updatedAt: new Date() }).where(eq(organizations.id, p.orgId));
    await db().update(users).set({ name: b.contactName, updatedAt: new Date() }).where(eq(users.id, p.userId));
  });
  res.json({ ok: true, checks: [b.iec ? checkIec(b.iec) : null, b.gstin ? checkGstin(b.gstin) : null].filter(Boolean) });
});

// ═════════════════════════════ broker invitation entry: /api/broker-access ═════════════════════════════
export const brokerAccessRouter = Router();
const tokenBody = z.object({ token: z.string().min(20).max(100) });
brokerAccessRouter.post('/open', limiter(30), async (req, res) => res.json(await openInvitation(parse(tokenBody, req.body).token)));
brokerAccessRouter.post('/send-code', limiter(8), async (req, res) => res.json(await sendCode(parse(tokenBody, req.body).token)));
brokerAccessRouter.post('/verify', limiter(15), async (req, res) => {
  const b = parse(tokenBody.extend({ code: z.string().trim() }), req.body);
  const s = await verifyCode(b.token, b.code, { ip: req.ip, userAgent: req.header('user-agent') });
  res.cookie(BROKER_COOKIE, s.sessionToken, brokerCookieOptions(s.expiresAt));
  res.json({ ok: true, expiresAt: s.expiresAt });
});

// ═════════════════════════════ broker workspace: /api/broker ═════════════════════════════
export const brokerRouter = Router();
brokerRouter.post('/logout', async (req, res) => {
  await endBrokerSession(req.cookies?.[BROKER_COOKIE]);
  res.clearCookie(BROKER_COOKIE, brokerCookieOptions());
  res.json({ ok: true });
});
brokerRouter.use(requireBroker);
brokerRouter.get('/workspace', async (req, res) => {
  const b = B(req);
  res.json({ me: { name: b.name, businessName: b.businessName, email: b.email }, ...(await svc.shipmentDetail(b, b.shipmentId)) });
});
brokerRouter.get('/documents/:id/link', async (req, res) => {
  const d = await svc.docForPrincipal(B(req), param(req, 'id'));
  res.json(signFileLink(B(req), d.id, req.query.mode === 'inline' ? 'inline' : 'attachment'));
});
brokerRouter.post('/documents', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Choose a file to upload');
  const meta = parse(crDocumentMeta, { ...(req.body ?? {}), sharedWithBroker: true });
  const doc = await svc.uploadDocument(B(req), B(req).shipmentId, req.file, meta);
  res.status(201).json(doc);
});
brokerRouter.post('/documents/:id/review', async (req, res) => {
  const b = parse(docReviewSchema, req.body);
  res.json(await svc.reviewDocument(B(req), param(req, 'id'), b.status, b.note));
});
brokerRouter.post('/requests', async (req, res) => res.status(201).json(await svc.createRequest(B(req), parse(brokerRequestSchema, req.body))));
brokerRouter.post('/requests/:id/messages', async (req, res) => {
  const b = parse(requestReplySchema, req.body);
  res.json(await svc.replyToRequest(B(req), param(req, 'id'), b.body, b.documentId));
});
brokerRouter.post('/requests/:id/status', async (req, res) => {
  const b = parse(requestStatusSchema, req.body);
  res.json(await svc.setRequestStatus(B(req), param(req, 'id'), b.status, b.note));
});
brokerRouter.post('/milestones/:type', async (req, res) => res.json(await svc.updateMilestone(B(req), param(req, 'type'), parse(customsMilestoneUpdateSchema, req.body))));
brokerRouter.post('/changes/:id/acknowledge', async (req, res) => res.json(await svc.acknowledgeRevision(B(req), param(req, 'id'))));

// ═════════════════════════════ signed file links: /api/files ═════════════════════════════
export const filesRouter = Router();
filesRouter.get('/:token', limiter(300), async (req, res) => serveSignedFile(param(req, 'token'), res, req.cookies?.[BROKER_COOKIE], req.cookies?.[TRANSPORT_COOKIE], req.cookies?.[WAREHOUSE_COOKIE], req.cookies?.[FORWARDER_COOKIE]));

// ═════════════════════════════ platform info + development outbox ═════════════════════════════
export const infoRouter = Router();
infoRouter.get('/status', (_req, res) =>
  res.json({
    environment: config.isProd ? 'production' : 'development',
    email: channelModes().email,
    storage: storage().name,
    malwareScanning: scannerMode(),
    inviteDelivery: svc.inviteDeliveryAvailable(),
    icegate: 'not_integrated',
  }),
);
/** Development only: emails that were not sent because no SMTP server is configured. */
infoRouter.get('/dev-outbox', async (_req, res) => {
  if (config.isProd || channelModes().email !== 'dev_outbox') return res.status(404).json({ error: { code: 'not_found', message: 'Not available' } });
  res.json(await db().select().from(outbox).orderBy(desc(outbox.createdAt)).limit(30));
});
