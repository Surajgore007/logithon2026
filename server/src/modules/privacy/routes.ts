import { Router } from 'express';
import { z } from 'zod';
import { actor, parse } from '../../lib/http';
import * as svc from './service';

export const privacyRouter = Router();

privacyRouter.get('/privacy/my-data', async (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="softlink-my-data.json"');
  res.json(await svc.myData(actor(req)));
});
privacyRouter.get('/privacy/consents', async (req, res) => res.json(await svc.listConsents(actor(req))));
privacyRouter.put('/privacy/consents/marketing', async (req, res) => res.json(await svc.setMarketingConsent(actor(req), parse(z.object({ granted: z.boolean() }), req.body).granted)));
privacyRouter.post('/privacy/delete-request', async (req, res) => res.status(201).json(await svc.requestDeletion(actor(req), parse(z.object({ note: z.string().max(1000).optional().nullable() }), req.body ?? {}).note)));
