import { Router } from 'express';
import { z } from 'zod';
import { disputeCreateSchema, disputeResolveSchema, kycDecisionSchema } from '@softlink/shared';
import { actor, param, parse, q, qInt } from '../../lib/http';
import { requirePlatformAdmin } from '../auth/middleware';
import { completeDeletion } from '../privacy/service';
import * as svc from './service';

/** Platform admin console (mounted at /api/admin). */
export const adminRouter = Router();
adminRouter.use(requirePlatformAdmin);

adminRouter.get('/overview', async (_req, res) => res.json(await svc.overview()));
adminRouter.get('/kyc', async (req, res) => res.json(await svc.kycQueue(q(req, 'status') ?? 'pending')));
adminRouter.post('/kyc/:orgId/decision', async (req, res) => {
  const b = parse(kycDecisionSchema, req.body);
  res.json(await svc.decideKyc(actor(req), param(req, 'orgId'), b.decision, b.note));
});
adminRouter.get('/companies', async (req, res) => res.json(await svc.listCompanies({ q: q(req, 'q'), kind: q(req, 'kind') })));
adminRouter.post('/companies/:id/suspend', async (req, res) => {
  const b = parse(z.object({ suspended: z.boolean(), reason: z.string().trim().min(3, 'Give a reason').max(500) }), req.body);
  res.json(await svc.setCompanySuspended(actor(req), param(req, 'id'), b.suspended, b.reason));
});
adminRouter.get('/users', async (req, res) => res.json(await svc.listUsers({ q: q(req, 'q') })));
adminRouter.post('/users/:id/status', async (req, res) => res.json(await svc.setUserStatus(actor(req), param(req, 'id'), parse(z.object({ status: z.enum(['active', 'disabled']) }), req.body).status)));
adminRouter.get('/disputes', async (req, res) => res.json(await svc.listDisputes(q(req, 'status'))));
adminRouter.post('/disputes/:id/decision', async (req, res) => {
  const b = parse(disputeResolveSchema, req.body);
  res.json(await svc.decideDispute(actor(req), param(req, 'id'), b.to, b.resolution));
});
adminRouter.get('/audit', async (req, res) => res.json(await svc.auditTrail({ q: q(req, 'q'), orgId: q(req, 'orgId'), before: q(req, 'before'), limit: qInt(req, 'limit', 100, 500) })));
adminRouter.get('/jobs', async (req, res) => res.json(await svc.listJobs(q(req, 'status'))));
adminRouter.post('/jobs/:id/retry', async (req, res) => res.json(await svc.retryDeadJob(actor(req), param(req, 'id'))));
adminRouter.get('/webhook-failures', async (_req, res) => res.json(await svc.failedWebhooks()));
adminRouter.post('/webhook-failures/:id/retry', async (req, res) => res.json(await svc.retryWebhook(param(req, 'id'))));
adminRouter.get('/outbox', async (req, res) => res.json(await svc.devOutbox(qInt(req, 'limit', 100, 500))));
adminRouter.get('/data-requests', async (_req, res) => res.json(await svc.listDataRequests()));
adminRouter.post('/data-requests/:id/complete', async (req, res) => res.json(await completeDeletion(actor(req), param(req, 'id'))));

/** Company-facing dispute endpoints. */
export const disputesRouter = Router();
disputesRouter.get('/disputes', async (req, res) => res.json(await svc.myDisputes(actor(req))));
disputesRouter.post('/disputes', async (req, res) => res.status(201).json(await svc.raiseDispute(actor(req), parse(disputeCreateSchema, req.body))));
