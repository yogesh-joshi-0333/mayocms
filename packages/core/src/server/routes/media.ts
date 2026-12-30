/**
 * @module routes/media.ts
 * @description Media Asset REST API endpoints (/api/v1/media).
 *
 * Related: TASK-404, FR-MEDIA-001, FR-MEDIA-002, architecture/api-design.md
 */

import { fixUploadFileName } from '../services/media/upload-name.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getEnvConfig } from '../config/env.js';
import { getDatabase } from '../db/client.js';
import { requireAnyPermission, requirePermission } from '../middleware/auth.js';
import {
  bulkDeleteMediaAssets,
  bulkRestoreMediaAssets,
  bulkUpdateMediaAlt,
  cropMediaAsset,
  deleteMediaAsset,
  listMediaAssets,
  getMediaStats,
  getMediaUsage,
  MediaError,
  processAndStoreMedia,
  replaceMediaAsset,
  restoreMediaAsset,
  trashMediaAsset,
  updateMediaMetadata,
} from '../services/media/media-service.js';
import { ensureMediaPermission } from '../services/media/media-permission.js';
import { createMediaFolder, deleteMediaFolder, listMediaFolders, moveMediaToFolder, updateMediaFolder } from '../services/media/media-folders.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getSiteDir, getUploadsDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';

const FolderSchema = z.object({
  name: z.string().min(1).max(200),
  parentId: z.string().min(1).nullable().optional(),
});
const FolderPatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  parentId: z.string().min(1).nullable().optional(),
});
const MoveSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  folderId: z.string().min(1).nullable(),
});

const UpdateMediaSchema = z.object({
  altText: z.string().trim().max(300).optional(),
  focalPoint: z
    .object({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
    })
    .nullable()
    .optional(),
  decorative: z.boolean().optional(),
  title: z.string().trim().max(200).optional(),
  caption: z.string().trim().max(500).optional(),
  description: z.string().trim().max(2000).optional(),
});

const CropMediaSchema = z.object({
  x: z.number().min(0).max(0.99),
  y: z.number().min(0).max(0.99),
  width: z.number().gt(0).max(1),
  height: z.number().gt(0).max(1),
});

const BulkAltSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  altText: z.string().trim().max(300),
});

const BulkDeleteSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  /** True purges trashed files forever; the default moves files to the trash. */
  permanent: z.boolean().optional(),
  force: z.boolean().optional(),
});

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

/** Uploader-only restriction for callers without media:delete; undefined means "any asset". */
function editableOwnerId(req: Request): string | undefined {
  const user = req.userSession!.user;
  return user.roleId === 'super-admin' || user.permissions.includes('media:delete') ? undefined : user.id;
}

function handleMediaError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof MediaError) {
    res.status(err.httpStatus).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        httpStatus: err.httpStatus,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  next(err);
}

export function mediaRouter(): Router {
  const router = Router();
  // Sites installed before media:read existed get the permission on the first media request.
  router.use((_req: Request, _res: Response, next: NextFunction) => {
    ensureMediaPermission(getDatabase(getDbPath())).then(() => next(), next);
  });
  // The biggest of the two caps; the media service then applies the right one for images/PDF or audio.
  // Read for each upload: Settings → Upload limits can change them while Mayo runs.
  const uploadFile = (req: Request, res: Response, next: NextFunction): void => {
    const maxBytes = Math.max(getEnvConfig().MAX_UPLOAD_SIZE_MB, getEnvConfig().MAX_AUDIO_UPLOAD_SIZE_MB) * 1024 * 1024;
    void multer({ storage: multer.memoryStorage(), limits: { fileSize: maxBytes } }).single('file')(req, res, (err?: unknown) => {
      if (!err && req.file) req.file.originalname = fixUploadFileName(req.file.originalname);
      next(err);
    });
  };

  /** GET /api/v1/media/folders */
  router.get('/folders', requireAnyPermission(['media:read', 'posts:read']), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.status(200).json({ success: true, data: { folders: await listMediaFolders(db) }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /** POST /api/v1/media/folders */
  router.post('/folders', requirePermission('media:upload'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = FolderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folder payload.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const folder = await createMediaFolder(db, parsed.data);
      res.status(201).json({ success: true, data: { folder }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleMediaError(err, res, next);
    }
  });

  /** PATCH /api/v1/media/folders/:id (rename or move) */
  router.patch('/folders/:id', requirePermission('media:upload'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = FolderPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folder payload.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      await updateMediaFolder(db, String(req.params.id), parsed.data);
      res.status(200).json({ success: true, data: { updatedId: String(req.params.id) }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleMediaError(err, res, next);
    }
  });

  /** DELETE /api/v1/media/folders/:id: files and subfolders move up one level; nothing is deleted. */
  router.delete('/folders/:id', requirePermission('media:delete'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const moved = await deleteMediaFolder(db, String(req.params.id));
      res.status(200).json({ success: true, data: { deletedId: String(req.params.id), ...moved }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleMediaError(err, res, next);
    }
  });

  /** POST /api/v1/media/move: put files in a folder (folderId null = top level). */
  router.post('/move', requirePermission('media:upload'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = MoveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid move payload.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const moved = await moveMediaToFolder(db, parsed.data.ids, parsed.data.folderId, editableOwnerId(req));
      res.status(200).json({ success: true, data: { moved }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleMediaError(err, res, next);
    }
  });

  /** GET /api/v1/media/stats */
  router.get('/stats', requireAnyPermission(['media:read', 'posts:read']), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.status(200).json({
      success: true,
      data: await getMediaStats(db),
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/media
   */
  // The trash is only for people who can restore or purge: it holds files someone took down.
  const trashNeedsDelete = requirePermission('media:delete');
  router.get('/', requireAnyPermission(['media:read', 'posts:read']), (req: Request, res: Response, next: NextFunction) => {
    if (['1', 'true'].includes(String(req.query.trashed))) trashNeedsDelete(req, res, next);
    else next();
  }, async (req: Request, res: Response) => {
    const page = Number.parseInt(String(req.query.page ?? '1'), 10) || 1;
    const limit = Number.parseInt(String(req.query.limit ?? '24'), 10) || 24;
    const search = typeof req.query.search === 'string' ? req.query.search : '';

    const str = (k: string): string | undefined => (typeof req.query[k] === 'string' && req.query[k] !== '' ? (req.query[k] as string) : undefined);
    const bool = (k: string): boolean | undefined =>
      req.query[k] === undefined ? undefined : ['1', 'true'].includes(String(req.query[k])) ? true : ['0', 'false'].includes(String(req.query[k])) ? false : undefined;
    const sort = str('sort');
    const type = str('type');
    const from = str('from');
    const to = str('to');
    const badDate = (v?: string) => v !== undefined && !/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/.test(v) || (v !== undefined && Number.isNaN(Date.parse(v)));
    const invalid =
      (sort !== undefined && !['newest', 'oldest', 'name', 'size'].includes(sort)) ||
      (type !== undefined && !['image', 'pdf', 'audio'].includes(type.toLowerCase()) && !/^[a-z]+\/[a-z0-9.+-]+$/i.test(type)) ||
      badDate(from) || badDate(to) ||
      (req.query.unused !== undefined && bool('unused') === undefined) ||
      (req.query.duplicate !== undefined && bool('duplicate') === undefined) ||
      (req.query.missingAlt !== undefined && bool('missingAlt') === undefined) ||
      (req.query.trashed !== undefined && bool('trashed') === undefined);
    if (invalid) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Unknown media list filter value.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const result = await listMediaAssets(db, {
      search,
      page,
      limit,
      type,
      uploadedBy: str('uploadedBy'),
      from,
      to,
      missingAlt: bool('missingAlt') ?? false,
      trashed: bool('trashed') ?? false,
      folder: str('folder'),
      unused: bool('unused') ?? false,
      duplicate: bool('duplicate') ?? false,
      sort: sort as 'newest' | 'oldest' | 'name' | 'size' | undefined,
    });

    res.status(200).json({
      success: true,
      data: result,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/media/upload
   */
  router.post(
    '/upload',
    requirePermission('media:upload'),
    uploadFile,
    async (req: Request, res: Response, next: NextFunction) => {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: {
            code: 'MISSING_FILE',
            message: 'No file provided in multipart field "file".',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
          declaredMime: req.file.mimetype,
          altText,
          folderId: typeof req.body?.folderId === 'string' && req.body.folderId ? req.body.folderId : null,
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
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /** GET /api/v1/media/:id/usage: where this file is still used. */
  router.get('/:id/usage', requireAnyPermission(['media:read', 'posts:read']), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      res.status(200).json({ success: true, data: await getMediaUsage(db, String(req.params.id)), meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleMediaError(err, res, next);
    }
  });

  /** POST /api/v1/media/:id/replace: new file, same id/address/folder/words; a different kind of file is refused (415). */
  router.post(
    '/:id/replace',
    requirePermission('media:upload'),
    uploadFile,
    async (req: Request, res: Response, next: NextFunction) => {
      if (!req.file) {
        res.status(400).json({ success: false, error: { code: 'MISSING_FILE', message: 'No file provided in multipart field "file".', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const asset = await replaceMediaAsset(db, String(req.params.id), {
          buffer: req.file.buffer,
          originalName: req.file.originalname,
          declaredMime: req.file.mimetype,
          uploadedBy: req.userSession!.user.id,
          uploadsDir: getUploadsDir(),
          ownerId: editableOwnerId(req),
        });
        res.status(200).json({ success: true, data: { asset }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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
      const parsed = UpdateMediaSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid media update payload.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const asset = await updateMediaMetadata(db, String(req.params.id), parsed.data, editableOwnerId(req));
        res.status(200).json({
          success: true,
          data: { asset },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /**
   * POST /api/v1/media/:id/crop
   * Creates a new cropped media asset without overwriting the original.
   */
  router.post(
    '/:id/crop',
    requirePermission('media:upload'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = CropMediaSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid crop coordinates.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const asset = await cropMediaAsset(
          db,
          String(req.params.id),
          parsed.data,
          req.userSession!.user.id,
          getUploadsDir()
        );
        res.status(201).json({
          success: true,
          data: { asset },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /**
   * POST /api/v1/media/bulk-alt
   */
  router.post(
    '/bulk-alt',
    requirePermission('media:upload'),
    async (req: Request, res: Response) => {
      const parsed = BulkAltSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid bulk alt payload.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const { db } = getDatabase(getDbPath());
      const updated = await bulkUpdateMediaAlt(db, parsed.data.ids, parsed.data.altText, editableOwnerId(req));
      res.status(200).json({
        success: true,
        data: { updated },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    }
  );

  /**
   * POST /api/v1/media/bulk-delete: moves files to the trash, or with
   * { permanent: true } purges trashed files forever.
   */
  router.post(
    '/bulk-delete',
    requirePermission('media:delete'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = BulkDeleteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid bulk delete payload.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const { deleted, trashed, results } = await bulkDeleteMediaAssets(db, parsed.data.ids, getUploadsDir(), undefined, {
          permanent: parsed.data.permanent === true,
          force: parsed.data.force === true,
        });
        if (parsed.data.permanent === true) {
          for (const r of results) if (r.deleted) fireHook('delete_attachment', { mediaId: r.id });
        }
        res.status(200).json({
          success: true,
          data: { deleted, trashed, results },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /** POST /api/v1/media/bulk-restore: brings trashed files back into the library. */
  router.post(
    '/bulk-restore',
    requirePermission('media:delete'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = BulkDeleteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid bulk restore payload.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const { restored, results } = await bulkRestoreMediaAssets(db, parsed.data.ids);
        res.status(200).json({
          success: true,
          data: { restored, results },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /** POST /api/v1/media/:id/restore: brings a trashed file back into the library. */
  router.post(
    '/:id/restore',
    requirePermission('media:delete'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const asset = await restoreMediaAsset(db, String(req.params.id));
        res.status(200).json({
          success: true,
          data: { asset },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  /**
   * DELETE /api/v1/media/:id: moves the file to the trash (bytes kept).
   * DELETE /api/v1/media/:id?permanent=1: purges a trashed file forever.
   * ?force=1 skips the still-in-use refusal either way.
   */
  router.delete(
    '/:id',
    requirePermission('media:delete'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const id = String(req.params.id);
        const force = req.query.force === '1';
        if (req.query.permanent === '1') {
          await deleteMediaAsset(db, id, getUploadsDir(), undefined, { force, requireTrashed: true });
          fireHook('delete_attachment', { mediaId: id });
          res.status(200).json({
            success: true,
            data: { deletedId: id, permanent: true },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        const asset = await trashMediaAsset(db, id, { force });
        res.status(200).json({
          success: true,
          data: { deletedId: id, trashed: true, deletedAt: asset.deletedAt },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleMediaError(err, res, next);
      }
    }
  );

  return router;
}
