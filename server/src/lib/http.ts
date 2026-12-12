import multer from 'multer';
import os from 'node:os';
import path from 'node:path';
import type { Request } from 'express';
import { z, type ZodTypeAny } from 'zod';
import { config } from '../config';
import { badRequest } from './errors';

/** Parse and validate input; ZodErrors are turned into 400 responses by the error handler. */
export const parse = <T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> => schema.parse(data);

const ALLOWED_EXT = new Set([
  '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt', '.xml', '.json', '.zip', '.edi',
]);

/** Multer writes uploads to the OS temp dir; services move accepted files into permanent storage. */
export const upload = multer({
  dest: path.join(os.tmpdir(), 'logiconnect-uploads'),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) return cb(badRequest(`File type ${ext || '(none)'} is not allowed`));
    cb(null, true);
  },
});

export function requireFile(req: Request) {
  if (!req.file) throw badRequest('A file is required (multipart field "file")');
  return req.file;
}

/** Route params are always strings in our routes. */
export const param = (req: Request, name: string) => String(req.params[name]);

/** Query-string helpers. */
export const q = (req: Request, name: string) => {
  const v = req.query[name];
  return typeof v === 'string' && v !== '' ? v : undefined;
};

/** Form fields arrive as strings in multipart requests; this coerces JSON arrays like share_with. */
export const jsonArray = z.preprocess((v) => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v.split(',').map((x) => x.trim()).filter(Boolean);
  }
}, z.array(z.string()));

// Common schemas
export const isoDate = z
  .string()
  .refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid date')
  .transform((v) => new Date(v).toISOString());
export const optStr = z.string().trim().max(2000).nullish();
