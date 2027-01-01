/**
 * @module routes/import-generic.ts
 * @description Generic import endpoint (tasks 76/77): CSV, JSON array, Markdown,
 * RSS/Atom, Ghost and HTML (Medium) files into posts/pages, or CSV rows into a model.
 * Kept out of routes/tools.ts so the WordPress/Mayo import stays untouched.
 * Same guard as the other import: `settings:manage`.
 */

import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { getDatabase } from '../db/client.js';
import { API_VERSION } from '../http/api-version.js';
import { requirePermission } from '../middleware/auth.js';
import { fixUploadFileName } from '../services/media/upload-name.js';
import {
  decodeImportText,
  detectGenericFormat,
  importCsvIntoModel,
  importGenericPosts,
  parseGenericImport,
  parseGenericUploads,
  type GenericImportFormat,
} from '../services/importer/generic-import.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const FORMATS: GenericImportFormat[] = ['csv', 'json', 'markdown', 'rss', 'ghost', 'html'];
/** One run may carry this many files (a folder of Markdown/Medium posts). */
export const IMPORT_MAX_FILES = 50;

export function importGenericRouter(): Router {
  const router = Router();

  /**
   * POST /api/v1/tools/import-generic
   * Multipart `file` (or several `files`, e.g. a Markdown folder / Medium
   * export; a zip among them is opened too), or JSON
   * { content, format?, filename?, preview?, model? }.
   * `preview: true` is a dry run: the report says what would happen, nothing is written.
   * With `model: "<slug>"` the CSV rows become records of that model instead of posts.
   */
  router.post('/import-generic', requirePermission('settings:manage'), upload.fields([{ name: 'file', maxCount: 1 }, { name: 'files', maxCount: IMPORT_MAX_FILES }]), async (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    const bad = (message: string) =>
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message, httpStatus: 400 }, meta });

    const filesMap = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const uploaded: Express.Multer.File[] = [...(filesMap.file ?? []), ...(filesMap.files ?? [])];
    // Upload names can arrive as Latin-1 mojibake (U38): fix once, as the media library does.
    const filename = fixUploadFileName(uploaded[0]?.originalname ?? (typeof req.body?.filename === 'string' ? req.body.filename : '')) || undefined;
    const content = uploaded[0] ? decodeImportText(uploaded[0].buffer) : typeof req.body?.content === 'string' ? req.body.content : '';
    if (uploaded.length === 0 && !content.trim()) return bad('Please provide a CSV, JSON, Markdown, RSS, Ghost or zip file/content.');
    const preview = req.body?.preview === true || req.body?.preview === 'true';
    const model = typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : null;
    const conn = getDatabase();
    const actor = req.userSession!.user;

    try {
      if (model) {
        if (uploaded.length > 1) return bad('Import into a model takes one CSV file at a time.');
        if (uploaded[0] && (/\.zip$/i.test(filename ?? '') || uploaded[0].buffer.subarray(0, 2).toString('latin1') === 'PK')) {
          return bad('A zip archive imports posts; CSV into a model takes a single CSV file.');
        }
        const report = await importCsvIntoModel(conn, model, content, { preview, actor });
        return res.status(200).json({ success: true, data: { format: 'csv', model, ...report }, meta });
      }
      if (uploaded.length > 0) {
        // A single non-zip upload with an explicit format is parsed as that
        // format, as before multi-file uploads: posts.txt + format=csv is CSV
        // even though the name and content do not say so on their own.
        const askedUpload = typeof req.body?.format === 'string' ? req.body.format.toLowerCase() : '';
        const isZip = /\.zip$/i.test(filename ?? '') || uploaded[0]!.buffer.subarray(0, 2).toString('latin1') === 'PK';
        if (uploaded.length === 1 && !isZip && (FORMATS as string[]).includes(askedUpload)) {
          const format = askedUpload as GenericImportFormat;
          const parsed = parseGenericImport(content, format, filename);
          const report = await importGenericPosts(conn.db, parsed.posts, actor.id, { preview, sqlite: conn.sqlite });
          return res.status(200).json({
            success: true,
            data: { format, files: 1, ...report, errors: [...parsed.errors, ...report.errors] },
            meta,
          });
        }
        // Every chosen file is read (a zip is opened wherever it stands); one
        // bad file is reported and never blocks the rest. The shared write
        // path skips posts already here, so a re-run resumes.
        const { posts, errors, files, format } = parseGenericUploads(
          uploaded.map((f) => ({ name: fixUploadFileName(f.originalname), buffer: f.buffer }))
        );
        if (posts.length === 0 && errors.length > 0) return bad(errors[0]!.error);
        const report = await importGenericPosts(conn.db, posts, actor.id, { preview, sqlite: conn.sqlite });
        return res.status(200).json({
          success: true,
          data: { format, files, ...report, errors: [...errors, ...report.errors] },
          meta,
        });
      }
      const asked = typeof req.body?.format === 'string' ? req.body.format.toLowerCase() : '';
      const format = (FORMATS as string[]).includes(asked)
        ? (asked as GenericImportFormat)
        : detectGenericFormat(content, filename);
      if (!format) {
        return bad('This file was not recognised. Use CSV, a JSON array, Markdown, an RSS/Atom feed, a Ghost export or a zip of those files. WordPress WXR and Mayo JSON go through Tools → Import.');
      }
      const parsed = parseGenericImport(content, format, filename);
      const report = await importGenericPosts(conn.db, parsed.posts, actor.id, { preview, sqlite: conn.sqlite });
      return res.status(200).json({
        success: true,
        data: { format, files: 1, ...report, errors: [...parsed.errors, ...report.errors] },
        meta,
      });
    } catch (err) {
      return bad(err instanceof Error ? err.message : 'The file could not be imported.');
    }
  });

  return router;
}
