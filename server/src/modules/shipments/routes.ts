import { Router } from 'express';
import { z } from 'zod';
import {
  addPartySchema, cutoffPatchSchema, milestoneUpdateSchema, partyPermissionsSchema, removePartySchema, replacePartySchema,
  respondPartySchema, reviewSchema, shipmentCreateSchema, shipmentPatchSchema, taskCreateSchema,
} from '@softlink/shared';
import { actor, param, parse, q } from '../../lib/http';
import * as shipments from './service';
import { updateMilestone } from './milestones';
import { updateCutoff } from './cutoffs';
import * as parties from './parties';
import * as tasks from '../tasks/service';
import { rateProvider, shipmentRatings } from '../organizations/service';

export const shipmentsRouter = Router();

shipmentsRouter.get('/shipments', async (req, res) => {
  res.json(await shipments.listShipments(actor(req), { status: q(req, 'status'), q: q(req, 'q'), scope: q(req, 'scope') as never }));
});
shipmentsRouter.post('/shipments', async (req, res) => {
  res.status(201).json(await shipments.createShipment(actor(req), parse(shipmentCreateSchema, req.body)));
});
shipmentsRouter.get('/shipments/:id', async (req, res) => res.json(await shipments.getShipmentDetail(actor(req), param(req, 'id'))));
shipmentsRouter.patch('/shipments/:id', async (req, res) => res.json(await shipments.patchShipment(actor(req), param(req, 'id'), parse(shipmentPatchSchema, req.body))));
shipmentsRouter.get('/shipments/:id/history', async (req, res) => res.json(await shipments.shipmentHistoryList(actor(req), param(req, 'id'))));
shipmentsRouter.post('/shipments/:id/cancel', async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) }), req.body);
  res.json(await shipments.cancelShipment(actor(req), param(req, 'id'), reason));
});
shipmentsRouter.post('/shipments/:id/close', async (req, res) => res.json(await shipments.closeShipment(actor(req), param(req, 'id'))));

shipmentsRouter.patch('/milestones/:id', async (req, res) => res.json(await updateMilestone(actor(req), param(req, 'id'), parse(milestoneUpdateSchema, req.body))));
shipmentsRouter.patch('/cutoffs/:id', async (req, res) => res.json(await updateCutoff(actor(req), param(req, 'id'), parse(cutoffPatchSchema, req.body))));

shipmentsRouter.post('/shipments/:id/parties', async (req, res) => res.status(201).json(await parties.inviteParty(actor(req), param(req, 'id'), parse(addPartySchema, req.body))));
shipmentsRouter.post('/parties/:id/respond', async (req, res) => {
  const b = parse(respondPartySchema, req.body);
  res.json(await parties.respondToInvite(actor(req), param(req, 'id'), b.accept, b.reason));
});
shipmentsRouter.post('/parties/:id/replace', async (req, res) => {
  const b = parse(replacePartySchema, req.body);
  res.json(await parties.replaceParty(actor(req), param(req, 'id'), b.newOrgId, b.reason));
});
shipmentsRouter.post('/parties/:id/remove', async (req, res) => res.json(await parties.removeParty(actor(req), param(req, 'id'), parse(removePartySchema, req.body).reason)));
shipmentsRouter.patch('/parties/:id/permissions', async (req, res) => res.json(await parties.setPartyPermissions(actor(req), param(req, 'id'), parse(partyPermissionsSchema, req.body))));

shipmentsRouter.get('/shipments/:id/tasks', async (req, res) => res.json(await tasks.listShipmentTasks(actor(req), param(req, 'id'))));
shipmentsRouter.post('/shipments/:id/tasks', async (req, res) => res.status(201).json(await tasks.createTask(actor(req), param(req, 'id'), parse(taskCreateSchema, req.body))));

shipmentsRouter.get('/shipments/:id/ratings', async (req, res) => res.json(await shipmentRatings(actor(req), param(req, 'id'))));
shipmentsRouter.post('/shipments/:id/ratings', async (req, res) => res.status(201).json(await rateProvider(actor(req), param(req, 'id'), parse(reviewSchema, req.body))));
