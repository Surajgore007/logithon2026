import { Router } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import { actorOf, requireAuth } from '../../lib/auth';
import { jsonArray, param, parse, q, requireFile, upload } from '../../lib/http';
import {
  addMilestone,
  addParty,
  createShipment,
  getShipmentDetail,
  listActivity,
  listShipments,
  removeParty,
  reviewProvider,
  updateMilestone,
  updateShipment,
} from './service';
import { createTask, listTasks, updateTask } from '../tasks/service';
import {
  addDocument,
  documentFilePath,
  documentVersions,
  getVisibleDocument,
  listDocuments,
  reviewDocument,
  updateSharing,
} from '../documents/service';
import { createGuestLink, listGuestLinks, revokeGuestLink } from '../integrations/guest.service';
import {
  documentMetaSchema,
  milestoneCreateSchema,
  milestonePatchSchema,
  partySchema,
  reviewSchema,
  shipmentPatchSchema,
  shipmentSchema,
  taskPatchSchema,
  taskSchema,
} from './schemas';

export const shipmentsRouter = Router();
shipmentsRouter.use(requireAuth);

// ----- shipments -----
shipmentsRouter.get('/shipments', (req, res) => {
  res.json(listShipments(actorOf(req), { status: q(req, 'status'), q: q(req, 'q'), role: q(req, 'role') as 'owner' | 'partner' | undefined }));
});
shipmentsRouter.post('/shipments', (req, res) => res.status(201).json(createShipment(actorOf(req), parse(shipmentSchema, req.body))));
shipmentsRouter.get('/shipments/:id', (req, res) => res.json(getShipmentDetail(actorOf(req), param(req, 'id'))));
shipmentsRouter.patch('/shipments/:id', (req, res) => res.json(updateShipment(actorOf(req), param(req, 'id'), parse(shipmentPatchSchema, req.body))));
shipmentsRouter.get('/shipments/:id/activity', (req, res) => res.json(listActivity(actorOf(req), param(req, 'id'))));

// ----- parties -----
shipmentsRouter.post('/shipments/:id/parties', (req, res) => {
  const body = parse(partySchema, req.body);
  res.status(201).json(addParty(actorOf(req), param(req, 'id'), body.org_id, body.role));
});
shipmentsRouter.delete('/shipments/:id/parties/:orgId/:role', (req, res) => {
  res.json(removeParty(actorOf(req), param(req, 'id'), param(req, 'orgId'), param(req, 'role')));
});

// ----- milestones -----
shipmentsRouter.post('/shipments/:id/milestones', (req, res) => {
  res.status(201).json(addMilestone(actorOf(req), param(req, 'id'), parse(milestoneCreateSchema, req.body)));
});
shipmentsRouter.patch('/shipments/:id/milestones/:mid', (req, res) => {
  res.json(updateMilestone(actorOf(req), param(req, 'id'), param(req, 'mid'), parse(milestonePatchSchema, req.body)));
});

// ----- reviews -----
shipmentsRouter.post('/shipments/:id/reviews', (req, res) => res.json(reviewProvider(actorOf(req), param(req, 'id'), parse(reviewSchema, req.body))));

// ----- tasks -----
shipmentsRouter.post('/shipments/:id/tasks', (req, res) => res.status(201).json(createTask(actorOf(req), param(req, 'id'), parse(taskSchema, req.body))));
shipmentsRouter.get('/tasks', (req, res) => {
  res.json(
    listTasks(actorOf(req), {
      scope: q(req, 'scope') as 'assigned_to_me' | 'created_by_me' | 'all' | undefined,
      status: q(req, 'status'),
      shipmentId: q(req, 'shipment_id'),
    }),
  );
});
shipmentsRouter.patch('/tasks/:id', (req, res) => res.json(updateTask(actorOf(req), param(req, 'id'), parse(taskPatchSchema, req.body))));
shipmentsRouter.post('/tasks/:id/acknowledge', (req, res) => res.json(updateTask(actorOf(req), param(req, 'id'), { status: 'acknowledged' })));
shipmentsRouter.get('/tasks/:id/guest-links', (req, res) => res.json(listGuestLinks(actorOf(req), param(req, 'id'))));
shipmentsRouter.post('/tasks/:id/guest-links', (req, res) => {
  const body = parse(z.object({ contact_label: z.string().trim().max(120).nullish(), expires_in_days: z.number().int().optional() }), req.body);
  res.status(201).json(createGuestLink(actorOf(req), param(req, 'id'), body));
});
shipmentsRouter.delete('/guest-links/:id', (req, res) => {
  revokeGuestLink(actorOf(req), param(req, 'id'));
  res.json({ ok: true });
});

// ----- documents -----
shipmentsRouter.get('/shipments/:id/documents', (req, res) => {
  res.json(listDocuments(actorOf(req), param(req, 'id'), { includeSuperseded: q(req, 'all') === 'true' }));
});
shipmentsRouter.post('/shipments/:id/documents', upload.single('file'), (req, res) => {
  const file = requireFile(req);
  try {
    const meta = parse(documentMetaSchema.extend({ share_with: jsonArray.optional() }), req.body);
    res.status(201).json(addDocument(actorOf(req), param(req, 'id'), file, meta));
  } finally {
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
  }
});
shipmentsRouter.get('/documents/:id/versions', (req, res) => res.json(documentVersions(actorOf(req), param(req, 'id'))));
shipmentsRouter.get('/documents/:id/download', (req, res) => {
  const d = getVisibleDocument(actorOf(req), param(req, 'id'));
  res.download(documentFilePath(d), d.file_name);
});
shipmentsRouter.post('/documents/:id/review', (req, res) => {
  const body = parse(z.object({ status: z.enum(['approved', 'rejected']), note: z.string().trim().max(1000).nullish() }), req.body);
  res.json(reviewDocument(actorOf(req), param(req, 'id'), body));
});
shipmentsRouter.patch('/documents/:id/sharing', (req, res) => {
  const body = parse(z.object({ visibility: z.enum(['all_parties', 'restricted']), share_with: z.array(z.string()).optional() }), req.body);
  res.json(updateSharing(actorOf(req), param(req, 'id'), body));
});
