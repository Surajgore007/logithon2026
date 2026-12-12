import { Router } from 'express';
import { z } from 'zod';
import { actorOf, requireAuth } from '../../lib/auth';
import { param, parse, q } from '../../lib/http';
import { getConversation, getOrCreateDirect, listConversations, postMessage, resolveQuery, shipmentConversationId } from './service';
import { listNotifications, markRead } from '../notifications/service';
import { dashboard } from '../dashboard/service';

export const messagesRouter = Router();
messagesRouter.use(requireAuth);

messagesRouter.get('/conversations', (req, res) => res.json(listConversations(actorOf(req))));
messagesRouter.post('/conversations/direct', (req, res) => {
  const { org_id } = parse(z.object({ org_id: z.string() }), req.body);
  res.json({ conversationId: getOrCreateDirect(actorOf(req), org_id) });
});
messagesRouter.get('/shipments/:id/conversation', (req, res) => res.json({ conversationId: shipmentConversationId(actorOf(req), param(req, 'id')) }));
messagesRouter.get('/conversations/:id', (req, res) => res.json(getConversation(actorOf(req), param(req, 'id'), { before: q(req, 'before') })));
messagesRouter.post('/conversations/:id/messages', (req, res) => {
  const body = parse(
    z.object({
      body: z.string().trim().min(1).max(5000),
      kind: z.enum(['message', 'query']).optional(),
      refType: z.enum(['task', 'document', 'milestone', 'quote']).nullish(),
      refId: z.string().nullish(),
      attachments: z.array(z.string()).max(10).optional(),
    }),
    req.body,
  );
  res.status(201).json(postMessage(actorOf(req), param(req, 'id'), body));
});
messagesRouter.post('/messages/:id/resolve', (req, res) => res.json(resolveQuery(actorOf(req), param(req, 'id'))));

// ----- notifications -----
messagesRouter.get('/notifications', (req, res) => {
  res.json(listNotifications(actorOf(req), { unreadOnly: q(req, 'unread') === 'true', limit: Number(q(req, 'limit') ?? 50) }));
});
messagesRouter.post('/notifications/read-all', (req, res) => {
  markRead(actorOf(req));
  res.json({ ok: true });
});
messagesRouter.post('/notifications/:id/read', (req, res) => {
  markRead(actorOf(req), param(req, 'id'));
  res.json({ ok: true });
});

// ----- dashboard -----
messagesRouter.get('/dashboard', (req, res) => res.json(dashboard(actorOf(req))));
