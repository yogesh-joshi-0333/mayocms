/**
 * @module routes/media.ts
 * @description Media Asset REST API endpoints (/api/v1/media).
 *
 * Related: TASK-404, FR-MEDIA-001, FR-MEDIA-002, architecture/api-design.md
 */

import { plainValidationMessage } from '../http/validation-message.js';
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
  getMediaAsset,
  getMediaStats,
  getMediaUsage,
  MediaError,
  processAndStoreMedia,
  replaceMediaAsset,
  restoreMediaAsset,
  transformMediaAsset,
  trashMediaAsset,
  updateMediaMetadata,
} from '../services/media/media-service.js';
import { can } from '../services/auth/policy.js';
import { ensureMediaPermission } from '../services/media/media-permission.js';
import { createMediaFolder, deleteMediaFolder, listMediaFolders, moveMediaToFolder, updateMediaFolder } from '../services/media/media-folders.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getSiteDir, getUploadsDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { pageParams, paginate, sendError, setPaginationLinks } from '../http/respond.js';
import { applyFields, ListQueryError, parseListQuery, sendListQueryError } from '../http/list-query.js';
import { answerNotModified, ifMatchOk } from '../http/etag.js';

const FolderSchema = z.object({
  name: z.string().min(1).max(200),
  parentId: z.string().min(1).nullable().optional(),
});
const FolderPatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  parentId: z.string().min(1).nullable().optional(),
});
const BulkFolderDeleteSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100),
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

const TransformMediaSchema = z.object({
  rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
  flipHorizontal: z.boolean().optional(),
  flipVertical: z.boolean().optional(),
});

const BulkAltSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  altText: z.string().trim().max(300),
});

const BulkMetadataSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  altText: z.string().trim().max(300).optional(),
  title: z.string().trim().max(200).optional(),
  caption: z.string().trim().max(500).optional(),
  description: z.string().trim().max(2000).optional(),
  decorative: z.boolean().optional(),
}).refine((v) => ['altText', 'title', 'caption', 'description', 'decorative'].some((k) => v[k as keyof typeof v] !== undefined), { message: 'Nothing to change.' });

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
  // The biggest of the caps; the media service then applies the right one for images/PDF, audio or video.
  // Read for each upload: Settings → Upload limits can change them while Mayo runs.
  const uploadFile = (req: Request, res: Response, next: NextFunction): void => {
    const maxBytes = Math.max(getEnvConfig().MAX_UPLOAD_SIZE_MB, getEnvConfig().MAX_AUDIO_UPLOAD_SIZE_MB, getEnvConfig().MAX_VIDEO_UPLOAD_SIZE_MB) * 1024 * 1024;
    void multer({ storage: multer.memoryStorage(), limits: { fileSize: maxBytes } }).single('file')(req, res, (err?: unknown) => {
      if (!err && req.file) req.file.originalname = fixUploadFileName(req.file.originalname);
      next(err);
    });
  };

  /** GET /api/v1/media/folders */
  router.get('/folders', requireAnyPermission(['media:read', 'posts:create']), async (req: Request, res: Response) => {
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { db } = getDatabase(getDbPath());
    const { items, pagination } = paginate(await listMediaFolders(db), params);
    setPaginationLinks(req, res, pagination);
    res.status(200).json({ success: true, data: { folders: items }, meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination } });
  });

  /** POST /api/v1/media/folders */
  router.post('/folders', requirePermission('media:upload'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = FolderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid folder payload.'), httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid folder payload.'), httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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

  /** POST /api/v1/media/folders/bulk-delete: removes selected folders; files/subfolders move up, nothing is deleted. */
  router.post('/folders/bulk-delete', requirePermission('media:delete'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = BulkFolderDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid bulk folder delete payload.'), httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const results: Array<{ id: string; ok: boolean; error?: string }> = [];
      const known = new Set((await listMediaFolders(db)).map((f) => f.id));
      for (const id of [...new Set(parsed.data.ids)]) {
        if (!known.has(id)) { results.push({ id, ok: false, error: 'That media folder does not exist.' }); continue; }
        try {
          await deleteMediaFolder(db, id);
          results.push({ id, ok: true });
        } catch (err) {
          results.push({ id, ok: false, error: err instanceof MediaError ? err.message : 'Failed.' });
        }
      }
      res.status(200).json({ success: true, data: { deleted: results.filter((r) => r.ok).length, results }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleMediaError(err, res, next);
    }
  });

  /** POST /api/v1/media/move: put files in a folder (folderId null = top level). */
  router.post('/move', requirePermission('media:upload'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = MoveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid move payload.'), httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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
  router.get('/stats', requireAnyPermission(['media:read', 'posts:create']), async (_req: Request, res: Response) => {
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
  router.get('/', requireAnyPermission(['media:read', 'posts:create']), (req: Request, res: Response, next: NextFunction) => {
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
      (type !== undefined && !['image', 'pdf', 'audio', 'video'].includes(type.toLowerCase()) && !/^[a-z]+\/[a-z0-9.+-]+$/i.test(type)) ||
      badDate(from) || badDate(to) ||
      (req.query.unused !== undefined && bool('unused') === undefined) ||
      (req.query.duplicate !== undefined && bool('duplicate') === undefined) ||
      (req.query.missingAlt !== undefined && bool('missingAlt') === undefined) ||
      (req.query.trashed !== undefined && bool('trashed') === undefined);
    if (invalid) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Unknown media list filter value.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    let fields: string[] | null = null;
    try {
      // Shared list contract: a repeated sort or fields= is a 422 with details instead of a
      // silent newest-first answer. Single junk sort values keep the 400 above.
      fields = parseListQuery(
        { fields: req.query.fields, sort: typeof req.query.sort === 'object' ? req.query.sort : undefined },
        {
          sorts: ['newest', 'oldest', 'name', 'size'],
          defaultSort: 'newest',
          fields: ['id', 'fileName', 'originalName', 'mimeType', 'fileSize', 'width', 'height', 'altText', 'url', 'variants', 'focalPoint', 'decorative', 'title', 'caption', 'description', 'checksum', 'duplicateOf', 'uploadedBy', 'folderId', 'deletedAt', 'createdAt'],
        }
      ).fields;
      // Each media sort has its own direction; order is refused, and read without a
      // req.query.<name> access so it stays out of the OpenAPI list.
      if (Object.hasOwn(req.query, 'order')) {
        throw new ListQueryError([{ path: 'order', code: 'unknown_order', message: 'Media sorts by newest, oldest, name or size; order is not used.' }]);
      }
    } catch (err) {
      if (sendListQueryError(res, err)) return;
      throw err;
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

    setPaginationLinks(req, res, result.pagination);
    res.status(200).json({
      success: true,
      data: { items: applyFields(result.items as unknown as Array<Record<string, unknown>>, fields), pagination: result.pagination },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination: result.pagination },
    });
  });

  /** GET /api/v1/media/:id — one asset, ETag/304 (task 141). */
  router.get('/:id', requireAnyPermission(['media:read', 'posts:create']), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const asset = await getMediaAsset(db, String(req.params.id));
    // A trashed file is only for people who can restore or purge it (same rule as the trash list).
    const canSeeTrash = req.userSession?.user.permissions.includes('media:delete') || req.userSession?.user.roleId === 'super-admin';
    if (asset?.deletedAt && !canSeeTrash) {
      res.status(404).json({ success: false, error: { code: 'MEDIA_NOT_FOUND', message: 'Media not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    if (!asset) {
      res.status(404).json({ success: false, error: { code: 'MEDIA_NOT_FOUND', message: 'Media not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    if (answerNotModified(req, res, asset)) return;
    res.status(200).json({ success: true, data: asset, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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

  /** GET /api/v1/media/:id: one asset; a trashed asset is only for people who can restore or purge it. */
  router.get('/:id', requireAnyPermission(['media:read', 'posts:create']), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const asset = await getMediaAsset(db, String(req.params.id));
      if (asset.deletedAt && !can(req.userSession!.user, 'media:delete')) {
        res.status(404).json({ success: false, error: { code: 'MEDIA_NOT_FOUND', message: 'Media asset not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      res.status(200).json({ success: true, data: asset, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleMediaError(err, res, next);
    }
  });

  /** GET /api/v1/media/:id/usage: where this file is still used. */
  router.get('/:id/usage', requireAnyPermission(['media:read', 'posts:create']), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      // Same trash gate as GET /media/:id: usage names where a taken-down file was used.
      const asset = await getMediaAsset(db, String(req.params.id));
      if (asset.deletedAt && !can(req.userSession!.user, 'media:delete')) {
        res.status(404).json({ success: false, error: { code: 'MEDIA_NOT_FOUND', message: 'Media asset not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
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
            message: plainValidationMessage(parsed.error.issues, 'Invalid media update payload.'),
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        // If-Match (task 141): the ETag from GET /media/:id guards the write.
        if (req.header('if-match') && !ifMatchOk(req, res, await getMediaAsset(db, String(req.params.id)), 'media file')) return;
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
            message: plainValidationMessage(parsed.error.issues, 'Invalid crop coordinates.'),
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
          getUploadsDir(),
          undefined,
          editableOwnerId(req)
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

  /** POST /api/v1/media/:id/transform: a turned/flipped copy; the original is kept. */
  router.post(
    '/:id/transform',
    requirePermission('media:upload'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = TransformMediaSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Choose a turn of 90, 180 or 270 degrees, or a flip.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const asset = await transformMediaAsset(db, String(req.params.id), parsed.data, req.userSession!.user.id, getUploadsDir(), undefined, editableOwnerId(req));
        res.status(201).json({ success: true, data: { asset }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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
          error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid bulk alt payload.'), httpStatus: 400 },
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
   * POST /api/v1/media/bulk-metadata: set the same words on many files;
   * per-item results, owner scope matches single edit / bulk-alt.
   */
  router.post(
    '/bulk-metadata',
    requirePermission('media:upload'),
    async (req: Request, res: Response) => {
      const parsed = BulkMetadataSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid bulk metadata payload.'), httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const { ids, ...patch } = parsed.data;
      const { db } = getDatabase(getDbPath());
      const results: Array<{ id: string; ok: boolean; error?: string }> = [];
      for (const id of [...new Set(ids)]) {
        try {
          await updateMediaMetadata(db, id, patch, editableOwnerId(req));
          results.push({ id, ok: true });
        } catch (err) {
          results.push({ id, ok: false, error: err instanceof MediaError ? err.code : 'Failed.' });
        }
      }
      res.status(200).json({
        success: true,
        data: { updated: results.filter((r) => r.ok).length, results },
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
          error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid bulk delete payload.'), httpStatus: 400 },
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

  /**
   * POST /api/v1/media/empty-trash: permanently purges every trashed file.
   * Files still in use are kept and reported per item unless { force: true }.
   */
  router.post(
    '/empty-trash',
    requirePermission('media:delete'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = z.object({ force: z.boolean().optional() }).safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid empty-trash payload.'), httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        // Page through the whole trash in batches of 100 (the list cap):
        // files kept because content still uses them are tried once and
        // then stepped over, so the loop always ends. `truncated` now only
        // means the safety bound below stopped a truly enormous trash.
        const results: Array<{ id: string; deleted: boolean; code?: string }> = [];
        const attempted = new Set<string>();
        let truncated = false;
        for (let batch = 0; ; batch++) {
          const trashed = await listMediaAssets(db, { trashed: true, page: 1, limit: 100 });
          const ids = trashed.items.map((a) => a.id).filter((id) => !attempted.has(id));
          if (ids.length === 0) {
            // Kept files may fill the first page while unattempted files sit
            // behind them; only an empty trash (or only kept files) ends here.
            if (trashed.pagination.total > attempted.size && batch < 100) {
              const deeper = await listMediaAssets(db, { trashed: true, page: Math.floor(attempted.size / 100) + 1, limit: 100 });
              const more = deeper.items.map((a) => a.id).filter((id) => !attempted.has(id));
              if (more.length === 0) break;
              ids.push(...more);
            } else break;
          }
          if (batch >= 100) { truncated = true; break; }
          for (const id of ids) attempted.add(id);
          const outcome = await bulkDeleteMediaAssets(db, ids, getUploadsDir(), undefined, {
            permanent: true, force: parsed.data.force === true,
          });
          results.push(...outcome.results);
        }
        const deleted = results.filter((r) => r.deleted).length;
        for (const r of results) if (r.deleted) fireHook('delete_attachment', { mediaId: r.id });
        res.status(200).json({
          success: true,
          data: { deleted, kept: results.length - deleted, truncated, results },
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
          error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid bulk restore payload.'), httpStatus: 400 },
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
        if (req.header('if-match') && !ifMatchOk(req, res, await getMediaAsset(db, id), 'media file')) return;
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
