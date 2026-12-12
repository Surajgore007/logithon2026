import { Router } from 'express';
import { z } from 'zod';
import { actorOf, requireAuth } from '../../lib/auth';
import { isoDate, optStr, param, parse, q } from '../../lib/http';
import {
  acceptQuote,
  cancelRequest,
  createRequest,
  declineRequest,
  getRequest,
  invite,
  listRequests,
  recommendationsFor,
  submitQuote,
  withdrawQuote,
} from './service';
import { getOrCreateRequestThread } from '../messages/service';
import { CARGO_TYPES, CATEGORY_IDS, MODES } from '../../../../shared/constants';

export const requestsRouter = Router();
requestsRouter.use(requireAuth);

export const requestSchema = z.object({
  category: z.enum(CATEGORY_IDS as [string, ...string[]]),
  title: z.string().trim().min(3).max(160),
  description: optStr,
  shipment_id: z.string().nullish(),
  mode: z.enum(MODES.map((m) => m.id) as ['sea', 'air', 'road']).nullish(),
  cargo_type: z.enum(CARGO_TYPES.map((c) => c.id) as [string, ...string[]]).nullish(),
  commodity: optStr,
  origin_city: optStr,
  origin_port: optStr,
  destination_port: optStr,
  destination_country: optStr,
  gross_weight_kg: z.coerce.number().min(0).nullish(),
  volume_cbm: z.coerce.number().min(0).nullish(),
  container_type: optStr,
  container_count: z.coerce.number().int().min(0).nullish(),
  needed_by: isoDate.nullish(),
  visibility: z.enum(['invited', 'open']).optional(),
  invite_provider_ids: z.array(z.string()).max(25).optional(),
  auto_invite_top: z.number().int().min(0).max(10).optional(),
});

export const quoteSchema = z.object({
  amount: z.coerce.number().positive(),
  currency: z.string().trim().length(3).optional(),
  transit_days: z.coerce.number().int().min(0).nullish(),
  valid_until: isoDate.nullish(),
  line_items: z.array(z.object({ description: z.string().trim().min(1), amount: z.coerce.number() })).max(30).optional(),
  terms: optStr,
});

requestsRouter.get('/requests', (req, res) => res.json(listRequests(actorOf(req), { status: q(req, 'status'), category: q(req, 'category') })));
requestsRouter.post('/requests', (req, res) => res.status(201).json(createRequest(actorOf(req), parse(requestSchema, req.body))));
requestsRouter.get('/requests/:id', (req, res) => res.json(getRequest(actorOf(req), param(req, 'id'))));
requestsRouter.get('/requests/:id/recommendations', (req, res) => res.json(recommendationsFor(actorOf(req), param(req, 'id'))));
requestsRouter.post('/requests/:id/invite', (req, res) => {
  const { provider_ids } = parse(z.object({ provider_ids: z.array(z.string()).min(1).max(25) }), req.body);
  res.json({ invited: invite(actorOf(req), param(req, 'id'), provider_ids) });
});
requestsRouter.post('/requests/:id/decline', (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().max(500).optional() }), req.body ?? {});
  res.json(declineRequest(actorOf(req), param(req, 'id'), reason));
});
requestsRouter.post('/requests/:id/cancel', (req, res) => res.json(cancelRequest(actorOf(req), param(req, 'id'))));
requestsRouter.post('/requests/:id/quotes', (req, res) => res.status(201).json(submitQuote(actorOf(req), param(req, 'id'), parse(quoteSchema, req.body))));
requestsRouter.post('/requests/:id/thread', (req, res) => {
  const { provider_org_id } = parse(z.object({ provider_org_id: z.string().optional() }), req.body ?? {});
  res.json({ conversationId: getOrCreateRequestThread(actorOf(req), param(req, 'id'), provider_org_id) });
});
requestsRouter.post('/quotes/:id/accept', (req, res) => res.json(acceptQuote(actorOf(req), param(req, 'id'))));
requestsRouter.post('/quotes/:id/withdraw', (req, res) => res.json(withdrawQuote(actorOf(req), param(req, 'id'))));
