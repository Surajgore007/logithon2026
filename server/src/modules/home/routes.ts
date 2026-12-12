import { Router } from 'express';
import { actor } from '../../lib/http';
import { needsMyAction } from './service';

export const homeRouter = Router();

homeRouter.get('/home', async (req, res) => res.json(await needsMyAction(actor(req))));
