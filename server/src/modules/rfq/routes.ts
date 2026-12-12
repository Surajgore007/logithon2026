import { Router } from 'express';
import { z } from 'zod';
import { quoteCreateSchema, reasonSchema, requestCreateSchema } from '@softlink/shared';
import { actor, param, parse, q } from '../../lib/http';
import * as rfq from './service';

export const rfqRouter = Router();

rfqRouter.get('/requests', async (req, res) => res.json(await rfq.listRequests(actor(req), { status: q(req, 'status') })));
rfqRouter.post('/requests', async (req, res) => res.status(201).json(await rfq.createRequest(actor(req), parse(requestCreateSchema, req.body))));
rfqRouter.get('/requests/:id', async (req, res) => res.json(await rfq.getRequest(actor(req), param(req, 'id'))));
rfqRouter.post('/requests/:id/invite', async (req, res) => {
  const { orgIds } = parse(z.object({ orgIds: z.array(z.string()).min(1).max(20) }), req.body);
  res.json(await rfq.inviteMore(actor(req), param(req, 'id'), orgIds));
});
rfqRouter.post('/requests/:id/decline', async (req, res) => res.json(await rfq.declineRequest(actor(req), param(req, 'id'), parse(reasonSchema, req.body).reason)));
rfqRouter.post('/requests/:id/cancel', async (req, res) => res.json(await rfq.cancelRequest(actor(req), param(req, 'id'), parse(reasonSchema, req.body).reason)));
rfqRouter.post('/requests/:id/attach', async (req, res) => {
  const { shipmentId } = parse(z.object({ shipmentId: z.string().min(1) }), req.body);
  res.json(await rfq.attachToShipment(actor(req), param(req, 'id'), shipmentId));
});
rfqRouter.post('/requests/:id/quotes', async (req, res) => res.status(201).json(await rfq.submitQuote(actor(req), param(req, 'id'), parse(quoteCreateSchema, req.body))));
rfqRouter.post('/quotes/:id/revise', async (req, res) => res.status(201).json(await rfq.reviseQuote(actor(req), param(req, 'id'), parse(quoteCreateSchema, req.body))));
rfqRouter.post('/quotes/:id/withdraw', async (req, res) => res.json(await rfq.withdrawQuote(actor(req), param(req, 'id'), parse(reasonSchema, req.body).reason)));
rfqRouter.post('/quotes/:id/accept', async (req, res) => res.json(await rfq.acceptQuote(actor(req), param(req, 'id'))));
rfqRouter.post('/quotes/:id/reject', async (req, res) => res.json(await rfq.rejectQuote(actor(req), param(req, 'id'), parse(reasonSchema, req.body).reason)));
