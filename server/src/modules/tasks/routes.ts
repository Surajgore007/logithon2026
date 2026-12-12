import { Router } from 'express';
import { z } from 'zod';
import { taskTransitionSchema } from '@softlink/shared';
import { actor, param, parse, q } from '../../lib/http';
import * as tasks from './service';

export const tasksRouter = Router();

tasksRouter.get('/tasks', async (req, res) => res.json(await tasks.listMyTasks(actor(req), { status: (q(req, 'status') as never) ?? 'open' })));
tasksRouter.post('/tasks/:id/transition', async (req, res) => {
  const body = parse(taskTransitionSchema.extend({ blockedOnType: z.enum(['task', 'query', 'info_request', 'document', 'milestone']).optional().nullable(), blockedOnId: z.string().optional().nullable() }), req.body);
  res.json(await tasks.transitionTask(actor(req), param(req, 'id'), body));
});
tasksRouter.post('/tasks/:id/reassign', async (req, res) => {
  const { assigneeOrgId } = parse(z.object({ assigneeOrgId: z.string().min(1) }), req.body);
  res.json(await tasks.reassignTask(actor(req), param(req, 'id'), assigneeOrgId));
});
