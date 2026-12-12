import { Router } from 'express';
import { directConversationSchema, messageCreateSchema, queryCreateSchema, queryReplySchema } from '@softlink/shared';
import { z } from 'zod';
import { actor, param, parse, q } from '../../lib/http';
import * as msg from './service';
import * as notif from '../notifications/service';
import { notificationPrefsSchema } from '@softlink/shared';

export const messagingRouter = Router();

messagingRouter.get('/conversations', async (req, res) => res.json(await msg.listConversations(actor(req))));
messagingRouter.get('/conversations/:id/messages', async (req, res) => res.json(await msg.getMessages(actor(req), param(req, 'id'), { before: q(req, 'before') })));
messagingRouter.post('/conversations/:id/messages', async (req, res) => {
  const b = parse(messageCreateSchema, req.body);
  res.status(201).json(await msg.postMessage(actor(req), param(req, 'id'), b.body, b.clientId));
});
messagingRouter.post('/conversations/direct', async (req, res) => res.json(await msg.directConversation(actor(req), parse(directConversationSchema, req.body).orgId)));
messagingRouter.get('/tasks/:id/conversation', async (req, res) => res.json(await msg.taskConversation(actor(req), param(req, 'id'))));
messagingRouter.get('/requests/:id/conversation', async (req, res) => {
  const a = actor(req);
  const provider = q(req, 'providerOrgId') ?? a.orgId!;
  res.json(await msg.requestConversation(a, param(req, 'id'), provider));
});

messagingRouter.get('/shipments/:id/queries', async (req, res) => res.json(await msg.listQueries(actor(req), param(req, 'id'))));
messagingRouter.post('/shipments/:id/queries', async (req, res) => res.status(201).json(await msg.raiseQuery(actor(req), param(req, 'id'), parse(queryCreateSchema, req.body))));
messagingRouter.post('/queries/:id/replies', async (req, res) => res.json(await msg.replyQuery(actor(req), param(req, 'id'), parse(queryReplySchema, req.body).body)));
messagingRouter.post('/queries/:id/resolve', async (req, res) => res.json(await msg.resolveQuery(actor(req), param(req, 'id'))));

messagingRouter.get('/notifications', async (req, res) => res.json(await notif.listNotifications(actor(req), { unread: q(req, 'unread') === 'true' })));
messagingRouter.post('/notifications/read', async (req, res) => {
  const { ids } = parse(z.object({ ids: z.union([z.array(z.string()).max(500), z.literal('all')]) }), req.body);
  res.json(await notif.markRead(actor(req), ids));
});
messagingRouter.get('/notification-prefs', async (req, res) => res.json(await notif.getPrefs(actor(req))));
messagingRouter.put('/notification-prefs', async (req, res) => res.json(await notif.setPrefs(actor(req), parse(notificationPrefsSchema, req.body))));
