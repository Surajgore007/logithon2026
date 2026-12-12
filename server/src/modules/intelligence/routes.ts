import { Router } from 'express';
import { z } from 'zod';
import {
  CARGO_IDS, INCOTERM_IDS, MODE_IDS, handoverConfirmSchema, handoverCreateSchema, handoverDisputeSchema, infoRequestAnswerSchema,
  infoRequestCreateSchema, intentSchema, promiseCreateSchema, teamProposeSchema, teamSendSchema,
} from '@softlink/shared';
import { actor, param, parse } from '../../lib/http';
import { shipmentDeadlocks } from './deadlock';
import { parseIntent } from './intent';
import { radarForMyShipments, radarForRoute } from './radar';
import { latestTeamPlan, proposeTeam, sendTeam } from './team';
import * as ws from './workspace';

export const intelligenceRouter = Router();

intelligenceRouter.post('/intent', async (req, res) => res.json(await parseIntent(parse(intentSchema, req.body).text)));

const radarQuery = z.object({
  mode: z.enum(MODE_IDS),
  incoterm: z.enum(INCOTERM_IDS).default('FOB'),
  cargoType: z.enum(CARGO_IDS).default('general'),
  originCity: z.string().max(80).optional().nullable(),
  originState: z.string().max(80).optional().nullable(),
  originPort: z.string().max(10).optional().nullable(),
  destCountry: z.string().max(80).optional().nullable(),
});
intelligenceRouter.post('/radar', async (req, res) => res.json(await radarForRoute(parse(radarQuery, req.body), actor(req).orgId)));
intelligenceRouter.get('/radar/shipments', async (req, res) => res.json(await radarForMyShipments(actor(req))));

intelligenceRouter.get('/shipments/:id/team', async (req, res) => res.json(await latestTeamPlan(actor(req), param(req, 'id'))));
intelligenceRouter.post('/shipments/:id/team/propose', async (req, res) => res.json(await proposeTeam(actor(req), param(req, 'id'), parse(teamProposeSchema, req.body ?? {}))));
intelligenceRouter.post('/shipments/:id/team/send', async (req, res) => {
  const b = parse(teamSendSchema.extend({ planId: z.string().optional() }), req.body);
  res.status(201).json(await sendTeam(actor(req), param(req, 'id'), b, b.planId));
});

intelligenceRouter.get('/shipments/:id/deadlocks', async (req, res) => res.json(await shipmentDeadlocks(actor(req), param(req, 'id'))));

intelligenceRouter.get('/shipments/:id/promises', async (req, res) => res.json(await ws.promiseLedger(actor(req), param(req, 'id'))));
intelligenceRouter.post('/shipments/:id/promises', async (req, res) => res.status(201).json(await ws.createPromise(actor(req), param(req, 'id'), parse(promiseCreateSchema, req.body))));
intelligenceRouter.post('/promises/:id/settle', async (req, res) => {
  const { outcome } = parse(z.object({ outcome: z.enum(['done', 'cancelled']) }), req.body);
  res.json(await ws.settlePromise(actor(req), param(req, 'id'), outcome));
});

intelligenceRouter.get('/shipments/:id/handovers', async (req, res) => res.json(await ws.listHandovers(actor(req), param(req, 'id'))));
intelligenceRouter.post('/shipments/:id/handovers', async (req, res) => res.status(201).json(await ws.createHandover(actor(req), param(req, 'id'), parse(handoverCreateSchema, req.body))));
intelligenceRouter.post('/handovers/:id/confirm', async (req, res) => res.json(await ws.confirmHandover(actor(req), param(req, 'id'), parse(handoverConfirmSchema, req.body))));
intelligenceRouter.post('/handovers/:id/dispute', async (req, res) => res.json(await ws.disputeHandover(actor(req), param(req, 'id'), parse(handoverDisputeSchema, req.body).note)));

intelligenceRouter.get('/shipments/:id/info-requests', async (req, res) => res.json(await ws.listInfo(actor(req), param(req, 'id'))));
intelligenceRouter.post('/shipments/:id/info-requests', async (req, res) => res.status(201).json(await ws.askInfo(actor(req), param(req, 'id'), parse(infoRequestCreateSchema, req.body))));
intelligenceRouter.post('/info-requests/:id/answer', async (req, res) => res.json(await ws.answerInfo(actor(req), param(req, 'id'), parse(infoRequestAnswerSchema, req.body))));

