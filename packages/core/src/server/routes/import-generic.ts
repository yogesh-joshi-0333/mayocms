/**
 * @module routes/import-generic.ts
 * @description Generic import endpoint (tasks 76/77): CSV, JSON array, Markdown,
 * RSS/Atom and Ghost files into posts/pages, or CSV rows into a model.
 * Kept out of routes/tools.ts so the WordPress/Mayo import stays untouched.
 * Same guard as the other import: `settings:manage`.
 */

import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { getDatabase } from '../db/client.js';
import { API_VERSION } from '../http/api-version.js';
import { requirePermission } from '../middleware/auth.js';
import {
  detectGenericFormat,
  importCsvIntoModel,
  importGenericPosts,
  parseGenericImport,
  type GenericImportFormat,
} from '../services/importer/generic-import.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const FORMATS: GenericImportFormat[] = ['csv', 'json', 'markdown', 'rss', 'ghost'];

export function importGenericRouter(): Router {
  const router = Router();

  /**
   * POST /api/v1/tools/import-generic
   * Multipart `file`, or JSON { content, format?, filename?, preview?, model? }.
   * `preview: true` is a dry run: the report says what would happen, nothing is written.
   * With `model: "<slug>"` the CSV rows become records of that model instead of posts.
   */
  router.post('/import-generic', requirePermission('settings:manage'), upload.single('file'), async (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    const bad = (message: string) =>
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message, httpStatus: 400 }, meta });

    const content = req.file ? req.file.buffer.toString('utf8') : typeof req.body?.content === 'string' ? req.body.content : '';
    if (!content.trim()) return bad('Please provide a CSV, JSON, Markdown, RSS or Ghost file/content.');
    const filename = req.file?.originalname ?? (typeof req.body?.filename === 'string' ? req.body.filename : undefined);
    const preview = req.body?.preview === true || req.body?.preview === 'true';
    const model = typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : null;
    const conn = getDatabase();
    const actor = req.userSession!.user;

    try {
      if (model) {
        const report = await importCsvIntoModel(conn, model, content, { preview, actor });
        return res.status(200).json({ success: true, data: { format: 'csv', model, ...report }, meta });
      }
      const asked = typeof req.body?.format === 'string' ? req.body.format.toLowerCase() : '';
      const format = (FORMATS as string[]).includes(asked)
        ? (asked as GenericImportFormat)
        : detectGenericFormat(content, filename);
      if (!format) {
        return bad('This file was not recognised. Use CSV, a JSON array, Markdown, an RSS/Atom feed or a Ghost export. WordPress WXR and Mayo JSON go through Tools → Import.');
      }
      const { posts, errors } = parseGenericImport(content, format, filename);
      const report = await importGenericPosts(conn.db, posts, actor.id, { preview, sqlite: conn.sqlite });
      return res.status(200).json({
        success: true,
        data: { format, ...report, errors: [...errors, ...report.errors] },
        meta,
      });
    } catch (err) {
      return bad(err instanceof Error ? err.message : 'The file could not be imported.');
    }
  });

  return router;
}
