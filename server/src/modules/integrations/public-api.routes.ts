import { Router } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import { actorOf, requireApiKey, requireScope } from '../../lib/auth';
import { jsonArray, param, parse, q, requireFile, upload } from '../../lib/http';
import { createShipment, getShipmentDetail, listShipments, updateMilestone } from '../shipments/service';
import { listTasks, updateTask } from '../tasks/service';
import { addDocument, documentFilePath, getVisibleDocument, listDocuments } from '../documents/service';
import { listRequests, getRequest, submitQuote } from '../requests/service';
import { orgWithProfile } from '../orgs/service';
import { documentMetaSchema, milestonePatchSchema, shipmentSchema, taskPatchSchema } from '../shipments/schemas';
import { quoteSchema } from '../requests/routes';

/**
 * Partner REST API (v1) for ERP / TMS / CHA software.
 * Authenticate with `X-API-Key: lck_...` (create keys under Integrations).
 * Every call runs through the same services as the web app, so permissions, audit trail,
 * notifications and webhooks behave identically.
 */
export const publicApiRouter = Router();
publicApiRouter.use(requireApiKey);

publicApiRouter.get('/me', (req, res) => {
  const a = actorOf(req);
  res.json({ org: orgWithProfile(a.orgId), scopes: a.scopes });
});

// Shipments
publicApiRouter.get('/shipments', requireScope('shipments:read'), (req, res) => {
  res.json({ data: listShipments(actorOf(req), { status: q(req, 'status'), q: q(req, 'q') }) });
});
publicApiRouter.post('/shipments', requireScope('shipments:write'), (req, res) => {
  res.status(201).json(createShipment(actorOf(req), parse(shipmentSchema, req.body)));
});
publicApiRouter.get('/shipments/:id', requireScope('shipments:read'), (req, res) => {
  res.json(getShipmentDetail(actorOf(req), param(req, 'id')));
});
publicApiRouter.post('/shipments/:id/milestones/:code', requireScope('shipments:write'), (req, res) => {
  res.json(updateMilestone(actorOf(req), param(req, 'id'), param(req, 'code'), parse(milestonePatchSchema, req.body)));
});
/** Batch milestone events: [{ code, status, actual_at, location, note }] */
publicApiRouter.post('/shipments/:id/events', requireScope('shipments:write'), (req, res) => {
  const events = parse(z.array(milestonePatchSchema.extend({ code: z.string() })).min(1).max(50), req.body);
  const results = events.map(({ code, ...patch }) => {
    try {
      return { code, ok: true, milestone: updateMilestone(actorOf(req), param(req, 'id'), code, patch) };
    } catch (e) {
      return { code, ok: false, error: (e as Error).message };
    }
  });
  res.json({ results });
});

// Documents
publicApiRouter.get('/shipments/:id/documents', requireScope('documents:read'), (req, res) => {
  res.json({ data: listDocuments(actorOf(req), param(req, 'id')) });
});
publicApiRouter.get('/documents/:id/download', requireScope('documents:read'), (req, res) => {
  const d = getVisibleDocument(actorOf(req), param(req, 'id'));
  res.download(documentFilePath(d), d.file_name);
});
publicApiRouter.post('/shipments/:id/documents', requireScope('documents:write'), upload.single('file'), (req, res) => {
  const file = requireFile(req);
  try {
    const meta = parse(documentMetaSchema.extend({ share_with: jsonArray.optional() }), req.body);
    res.status(201).json(addDocument(actorOf(req), param(req, 'id'), file, meta));
  } finally {
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
  }
});

// Tasks
publicApiRouter.get('/tasks', requireScope('shipments:read'), (req, res) => {
  res.json({ data: listTasks(actorOf(req), { scope: 'assigned_to_me', status: q(req, 'status') }) });
});
publicApiRouter.patch('/tasks/:id', requireScope('tasks:write'), (req, res) => {
  res.json(updateTask(actorOf(req), param(req, 'id'), parse(taskPatchSchema, req.body)));
});

// Service requests & quotes
publicApiRouter.get('/requests', requireScope('requests:read'), (req, res) => {
  res.json({ data: listRequests(actorOf(req), { status: q(req, 'status') }) });
});
publicApiRouter.get('/requests/:id', requireScope('requests:read'), (req, res) => res.json(getRequest(actorOf(req), param(req, 'id'))));
publicApiRouter.post('/requests/:id/quotes', requireScope('quotes:write'), (req, res) => {
  res.status(201).json(submitQuote(actorOf(req), param(req, 'id'), parse(quoteSchema, req.body)));
});
