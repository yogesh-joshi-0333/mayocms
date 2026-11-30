/**
 * @module routes/media.ts
 * @description Media Asset REST API endpoints (/api/v1/media).
 *
 * Related: TASK-404, FR-MEDIA-001, FR-MEDIA-002, architecture/api-design.md
 */

import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getEnvConfig } from '../config/env.js';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import {
  deleteMediaAsset,
  listMediaAssets,
  MediaError,
  processAndStoreMedia,
  updateMediaAltText,
} from '../services/media/media-service.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getSiteDir } from '../config/paths.js';

const UpdateAltSchema = z.object({
  altText: z.string().trim().max(300),
});

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

function getUploadsDir(): string {
  if (process.env.MAYO_SITE_DIR) {
    return join(process.env.MAYO_SITE_DIR, 'uploads');
  }
  return getEnvConfig().UPLOADS_DIR;
}

function handleMediaError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof MediaError) {
    res.status(err.httpStatus).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        httpStatus: err.httpStatus,
      },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
    return;
  }
  next(err);
}

export function mediaRouter(): Router {
  const router = Router();
  const maxBytes = getEnvConfig().MAX_UPLOAD_SIZE_MB * 1024 * 1024;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
  });

  /**
   * GET /api/v1/media
   */
  router.get('/', requirePermission('posts:read'), async (req: Request, res: Response) => {
    const page = Number.parseInt(String(req.query.page ?? '1'), 10) || 1;
    const limit = Number.parseInt(String(req.query.limit ?? '24'), 10) || 24;
    const search = typeof req.query.search === 'string' ? req.query.search : '';

    const { db } = getDatabase(getDbPath());
    const result = await listMediaAssets(db, { search, page, limit });

    res.status(200).json({
      success: true,
      data: result,
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/media/upload
   */
  router.post(
    '/upload',
    requirePermission('media:upload'),
    upload.single('file'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: {
            code: 'MISSING_FILE',
            message: 'No file provided in multipart field "file".',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const altText =
          typeof req.body?.altText === 'string' ? req.body.altText.trim() : undefined;

        const asset = await processAndStoreMedia(db, {
          buffer: req.file.buffer,
          originalName: req.file.originalname,
          altText,
          uploadedBy: req.userSession!.user.id,
          uploadsDir: getUploadsDir(),
        });

        void pluginEngine.hooks.emit('add_attachment', {
          mediaId: asset.id,
          fileName: asset.fileName,
          mimeType: asset.mimeType,
          uploadedBy: req.userSession!.user.id,
        });

        res.status(201).json({
          success: true,
          data: asset,
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /**
   * PATCH /api/v1/media/:id
   */
  router.patch(
    '/:id',
    requirePermission('media:upload'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = UpdateAltSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid altText payload.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const asset = await updateMediaAltText(db, String(req.params.id), parsed.data.altText);
        res.status(200).json({
          success: true,
          data: { asset },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /**
   * DELETE /api/v1/media/:id
   */
  router.delete(
    '/:id',
    requirePermission('media:delete'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const id = String(req.params.id);
        await deleteMediaAsset(db, id, getUploadsDir());
        res.status(200).json({
          success: true,
          data: { deletedId: id },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  return router;
}
