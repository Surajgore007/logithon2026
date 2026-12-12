import { Router, type Response } from 'express';
import multer from 'multer';
import { documentMetaSchema, documentReviewSchema, extractionConfirmSchema, requirementCreateSchema, requirementPatchSchema, shareLinkSchema } from '@softlink/shared';
import { config } from '../../config';
import { badRequest } from '../../lib/errors';
import { actor, param, parse } from '../../lib/http';
import * as svc from './service';

export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });

/** Multipart fields arrive as strings; arrays may come as JSON or repeated fields. */
export function metaFromForm(body: Record<string, unknown>) {
  const arr = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' && v.startsWith('[') ? JSON.parse(v) : typeof v === 'string' && v ? v.split(',') : []);
  try {
    return parse(documentMetaSchema, { ...body, roles: arr(body.roles), orgIds: arr(body.orgIds), replacesDocumentId: body.replacesDocumentId || null, title: body.title || undefined });
  } catch (err) {
    if (err instanceof SyntaxError) throw badRequest('Malformed form fields');
    throw err;
  }
}

export function sendFile(res: Response, f: { body: Buffer; filename: string; mime: string }) {
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.filename)}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f.body);
}

export const documentsRouter = Router();

documentsRouter.get('/shipments/:id/documents', async (req, res) => res.json(await svc.listDocuments(actor(req), param(req, 'id'))));
documentsRouter.post('/shipments/:id/documents', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Choose a file to upload');
  const doc = await svc.uploadDocument(actor(req), param(req, 'id'), req.file, metaFromForm(req.body ?? {}));
  res.status(201).json(doc);
});
documentsRouter.get('/documents/:id/download', async (req, res) => sendFile(res, await svc.downloadDocument(actor(req), param(req, 'id'))));
documentsRouter.post('/documents/:id/review', async (req, res) => {
  const b = parse(documentReviewSchema, req.body);
  res.json(await svc.reviewDocument(actor(req), param(req, 'id'), b.decision, b.note));
});
documentsRouter.post('/documents/:id/links', async (req, res) => res.status(201).json(await svc.createShareLink(actor(req), param(req, 'id'), parse(shareLinkSchema, req.body ?? {}).expiresInHours)));
documentsRouter.get('/documents/:id/links', async (req, res) => res.json(await svc.listShareLinks(actor(req), param(req, 'id'))));
documentsRouter.delete('/links/:id', async (req, res) => res.json(await svc.revokeShareLink(actor(req), param(req, 'id'))));
documentsRouter.post('/documents/:id/extract', async (req, res) => res.json(await svc.runExtractionNow(actor(req), param(req, 'id'))));
documentsRouter.post('/documents/:id/confirm-fields', async (req, res) => res.json(await svc.confirmExtraction(actor(req), param(req, 'id'), parse(extractionConfirmSchema, req.body).fields)));
documentsRouter.post('/shipments/:id/requirements', async (req, res) => res.status(201).json(await svc.addRequirement(actor(req), param(req, 'id'), parse(requirementCreateSchema, req.body))));
documentsRouter.patch('/requirements/:id', async (req, res) => {
  const b = parse(requirementPatchSchema, req.body);
  res.json(await svc.waiveRequirement(actor(req), param(req, 'id'), b.waived, b.reason));
});

/** No-login download through an expiring link. */
export const publicDocumentsRouter = Router();
publicDocumentsRouter.get('/documents/:token', async (req, res) => sendFile(res, await svc.publicDownload(param(req, 'token'))));
