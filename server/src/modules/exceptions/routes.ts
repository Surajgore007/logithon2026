import { Router } from 'express';
import { exceptionAssignSchema, exceptionCreateSchema, exceptionNoteSchema, exceptionTransitionSchema } from '@softlink/shared';
import { actor, param, parse, q } from '../../lib/http';
import * as svc from './service';

export const exceptionsRouter = Router();

exceptionsRouter.get('/exceptions', async (req, res) =>
  res.json(await svc.listExceptions(actor(req), { shipmentId: q(req, 'shipmentId'), status: q(req, 'status') === 'all' ? 'all' : 'open' })),
);
exceptionsRouter.post('/exceptions', async (req, res) => res.status(201).json(await svc.raiseException(actor(req), parse(exceptionCreateSchema, req.body))));
exceptionsRouter.get('/exceptions/:id', async (req, res) => res.json(await svc.getException(actor(req), param(req, 'id'))));
exceptionsRouter.post('/exceptions/:id/transition', async (req, res) => {
  const b = parse(exceptionTransitionSchema, req.body);
  res.json(await svc.transitionException(actor(req), param(req, 'id'), b.to, b.note));
});
exceptionsRouter.post('/exceptions/:id/notes', async (req, res) => res.json(await svc.addExceptionNote(actor(req), param(req, 'id'), parse(exceptionNoteSchema, req.body).note)));
exceptionsRouter.post('/exceptions/:id/assign', async (req, res) => res.json(await svc.assignException(actor(req), param(req, 'id'), parse(exceptionAssignSchema, req.body).ownerOrgId)));
