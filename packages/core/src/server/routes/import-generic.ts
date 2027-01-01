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
import { fixUploadFileName } from '../services/media/upload-name.js';
import {
  detectGenericFormat,
  importCsvIntoModel,
  importGenericPosts,
  parseGenericImport,
  parseGenericZipImport,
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
   * export), or JSON { content, format?, filename?, preview?, model? }.
   * `preview: true` is a dry run: the report says what would happen, nothing is written.
   * With `model: "<slug>"` the CSV rows become records of that model instead of posts.
   */
  router.post('/import-generic', requirePermission('settings:manage'), upload.fields([{ name: 'file', maxCount: 1 }, { name: 'files', maxCount: IMPORT_MAX_FILES }]), async (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    const bad = (message: string) =>
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message, httpStatus: 400 }, meta });

    const filesMap = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const uploaded: Express.Multer.File[] = [...(filesMap.file ?? []), ...(filesMap.files ?? [])];
    if (!req.file && uploaded[0]) req.file = uploaded[0];
    // Upload names can arrive as Latin-1 mojibake (U38): fix once, as the media library does.
    const filename = fixUploadFileName(req.file?.originalname ?? (typeof req.body?.filename === 'string' ? req.body.filename : '')) || undefined;
    const isZip = Boolean(req.file && (/\.zip$/i.test(filename ?? '') || req.file.buffer.subarray(0, 2).toString('latin1') === 'PK'));
    const content = isZip ? '' : req.file ? req.file.buffer.toString('utf8') : typeof req.body?.content === 'string' ? req.body.content : '';
    if (!isZip && !content.trim()) return bad('Please provide a CSV, JSON, Markdown, RSS, Ghost or zip file/content.');
    const preview = req.body?.preview === true || req.body?.preview === 'true';
    const model = typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : null;
    const conn = getDatabase();
    const actor = req.userSession!.user;

    try {
      if (model && uploaded.length > 1) return bad('Import into a model takes one CSV file at a time.');
      if (isZip) {
        if (model) return bad('A zip archive imports posts; CSV into a model takes a single CSV file.');
        const { posts, errors, files } = parseGenericZipImport(req.file!.buffer);
        const report = await importGenericPosts(conn.db, posts, actor.id, { preview, sqlite: conn.sqlite });
        return res.status(200).json({
          success: true,
          data: { format: 'zip', files, ...report, errors: [...errors, ...report.errors] },
          meta,
        });
      }
      if (model) {
        const report = await importCsvIntoModel(conn, model, content, { preview, actor });
        return res.status(200).json({ success: true, data: { format: 'csv', model, ...report }, meta });
      }
      const asked = typeof req.body?.format === 'string' ? req.body.format.toLowerCase() : '';
      const format = (FORMATS as string[]).includes(asked)
        ? (asked as GenericImportFormat)
        : detectGenericFormat(content, filename);
      if (!format) {
        return bad('This file was not recognised. Use CSV, a JSON array, Markdown, an RSS/Atom feed, a Ghost export or a zip of those files. WordPress WXR and Mayo JSON go through Tools → Import.');
      }
      // Several files (Markdown folder, Medium export): each is parsed on
      // its own; one bad file is reported and never blocks the rest. The
      // shared write path skips slugs already here, so a re-run resumes.
      const allPosts = [];
      const parseErrors: Array<{ item: string; error: string }> = [];
      const inputs = uploaded.length > 1
        ? uploaded.map((f) => ({ text: f.buffer.toString('utf8'), name: fixUploadFileName(f.originalname) }))
        : [{ text: content, name: filename }];
      for (const input of inputs) {
        try {
          const fileFormat = inputs.length > 1 ? detectGenericFormat(input.text, input.name) : format;
          if (!fileFormat) throw new Error('This file was not recognised.');
          const parsedFile = parseGenericImport(input.text, fileFormat, input.name);
          allPosts.push(...parsedFile.posts);
          parseErrors.push(...parsedFile.errors.map((e) => ({ item: `${input.name ?? 'File'}: ${e.item}`, error: e.error })));
        } catch (err) {
          parseErrors.push({ item: input.name ?? 'File', error: err instanceof Error ? err.message : 'The file could not be read.' });
        }
      }
      if (allPosts.length === 0 && parseErrors.length > 0) return bad(parseErrors[0]!.error);
      const report = await importGenericPosts(conn.db, allPosts.slice(0, 1000), actor.id, { preview, sqlite: conn.sqlite });
      return res.status(200).json({
        success: true,
        data: { format, files: inputs.length, ...report, errors: [...parseErrors, ...report.errors] },
        meta,
      });
    } catch (err) {
      return bad(err instanceof Error ? err.message : 'The file could not be imported.');
    }
  });

  return router;
}
