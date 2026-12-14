/**
 * @module routes/tools.ts
 * @description WordPress-equivalent Dashboard Stats, Export/Import & Site Health API (/api/v1/tools).
 */

import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import multer from 'multer';
import { getDatabase } from '../db/client.js';
import { execAll, execGet } from '../db/async-adapter.js';
import {
  comments,
  customPostTypes,
  forms,
  mediaAssets,
  menus,
  posts,
  siteSettings,
  terms,
  users,
} from '../db/schema.js';
import { requirePermission, requireSuperAdmin } from '../middleware/auth.js';
import { runAccessibilityAudit } from '../services/ai/a11y-audit.js';
import { canViewWholeSite } from './mcp.js';
import { checkSystemHealth } from '../services/installer/health-check.js';
import { importJsonExport, importWxrXml } from '../services/importer/wxr-importer.js';
import { exportWxrXml } from '../services/importer/wxr-exporter.js';
import {
  BackupError,
  deleteDatabaseBackup,
  getBackupsDir,
  listDatabaseBackups,
  resolveBackupFilePath,
} from '../services/db/backup-service.js';
import { createSiteBackup, restoreSiteBackup } from '../services/db/logical-backup.js';
import {
  drainJobQueue,
  listJobs,
  retryJob,
  type JobStatus,
} from '../services/jobs/job-queue.js';
import { getSiteDir } from '../config/paths.js';
import { getEnvConfig } from '../config/env.js';
import { checkForUpdate } from '../services/system/system-info.js';

const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

function getBaseDir(): string {
  return getSiteDir();
}

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getBaseDir(), 'data', 'mayo.db');
}

/** Site settings that must never leave the site in an export. */
export function isSecretSettingKey(key: string): boolean {
  return (
    key === 'preview_secret' ||
    /(^|_)(secret|token|password|api_?key|private_?key)(_|$)/i.test(key) ||
    key.startsWith('plugin_') ||
    key.startsWith('storage_') ||
    key.startsWith('theme_build') ||
    key.startsWith('active_theme_build')
  );
}

const backupOwnerOnly = requireSuperAdmin('Only a super-admin can download or restore backups.');

export function toolsRouter(): Router {
  const router = Router();

  /**
   * GET /api/v1/tools/dashboard-stats
   * WordPress "At a Glance" widget stats.
   */
  /**
   * GET /api/v1/tools/accessibility-audit?page=&limit=
   * Same analysis as the `accessibility_audit` MCP tool: editors see all published content, authors
   * and contributors only their own.
   */
  router.get('/accessibility-audit', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const data = await runAccessibilityAudit(db, { id: req.userSession!.user.id, wholeSite: canViewWholeSite(req) }, req.query);
    res.json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: '1.0.0' } });
  });

  router.get('/dashboard-stats', requirePermission('posts:read'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());

    const postCount = Number(
      (await execGet(db
        .select({ c: sql<number>`count(*)` })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, 'post'), eq(posts.status, 'published')))))?.c ?? 0
    );
    const pageCount = Number(
      (await execGet(db
        .select({ c: sql<number>`count(*)` })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, 'page'), eq(posts.status, 'published')))))?.c ?? 0
    );
    const pendingComments = Number(
      (await execGet(db
        .select({ c: sql<number>`count(*)` })
        .from(comments)
        .where(eq(comments.status, 'pending'))))?.c ?? 0
    );
    const totalComments = Number(
      (await execGet(db.select({ c: sql<number>`count(*)` }).from(comments)))?.c ?? 0
    );
    const userCount = Number(
      (await execGet(db.select({ c: sql<number>`count(*)` }).from(users)))?.c ?? 0
    );
    const mediaCount = Number(
      (await execGet(db.select({ c: sql<number>`count(*)` }).from(mediaAssets)))?.c ?? 0
    );
    const formCount = Number(
      (await execGet(db.select({ c: sql<number>`count(*)` }).from(forms)))?.c ?? 0
    );

    res.status(200).json({
      success: true,
      data: {
        posts: postCount,
        pages: pageCount,
        pendingComments,
        totalComments,
        users: userCount,
        media: mediaCount,
        forms: formCount,
        health: checkSystemHealth(getBaseDir()),
      },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * GET /api/v1/tools/export
   * WordPress-style JSON Export of site content, post types, terms, menus, and forms.
   */
  router.get('/export', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());

    if (String(req.query.format ?? '').toLowerCase() === 'wxr') {
      const xml = await exportWxrXml(db, getEnvConfig().SITE_URL);
      res.setHeader('Content-Disposition', 'attachment; filename="mayo-export.wxr.xml"');
      res.status(200).type('application/xml; charset=utf-8').send(xml);
      return;
    }

    const bundle = {
      exportedAt: new Date().toISOString(),
      format: 'mayo-export-v1',
      postTypes: await execAll(db.select().from(customPostTypes)),
      terms: await execAll(db.select().from(terms)),
      posts: await execAll(db.select().from(posts)),
      menus: await execAll(db.select().from(menus)),
      forms: await execAll(db.select().from(forms)),
      // Never export secrets: the preview signing key, plugin options/storage (may hold API keys),
      // and internal build/cache state. The bundle is meant to be shared and imported elsewhere.
      settings: (await execAll(db.select().from(siteSettings))).filter((row) => !isSecretSettingKey(row.key)),
    };

    res.setHeader('Content-Disposition', 'attachment; filename="mayo-export.json"');
    res.status(200).json({
      success: true,
      data: bundle,
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/tools/import
   * WordPress WXR XML or Mayo JSON importer.
   */
  router.post(
    '/import',
    requirePermission('settings:manage'),
    importUpload.single('file'),
    async (req: Request, res: Response) => {
      const rawContent = req.file
        ? req.file.buffer.toString('utf8')
        : typeof req.body?.content === 'string'
          ? req.body.content
          : '';

      if (!rawContent.trim()) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Please provide a WordPress WXR (.xml) or Mayo (.json) file/content.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      const trimmed = rawContent.trimStart();
      const format =
        req.body?.format === 'json' || (!req.body?.format && trimmed.startsWith('{'))
          ? 'json'
          : 'wxr';

      const { db } = getDatabase(getDbPath());
      const actorId = req.userSession!.user.id;
      const report =
        format === 'json'
          ? await importJsonExport(db, rawContent, actorId)
          : await importWxrXml(db, rawContent, actorId, { preview: req.body?.preview === 'true', redirects: req.body?.redirects !== 'false' });

      res.status(200).json({
        success: true,
        data: report,
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    }
  );

  /**
   * GET /api/v1/tools/backups
   */
  /** GET /api/v1/tools/update-check — is a newer mayocms on npm? */
  router.get('/update-check', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      data: await checkForUpdate(),
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.get('/backups', requirePermission('settings:manage'), (_req: Request, res: Response) => {
    const items = listDatabaseBackups(getBackupsDir(getBaseDir()));
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/tools/backups
   */
  router.post(
    '/backups',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const conn = getDatabase(getDbPath());
        const rawMax = (req.body as { maxRetained?: unknown } | undefined)?.maxRetained;
        const maxRetained =
          typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax > 0 ? rawMax : 10;
        const backup = await createSiteBackup(conn, {
          backupsDir: getBackupsDir(getBaseDir()),
          maxRetained,
        });
        res.status(201).json({
          success: true,
          data: { backup },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
          });
          return;
        }
        next(err);
      }
    }
  );

  /**
   * GET /api/v1/tools/backups/:fileName/download
   */
  router.get(
    '/backups/:fileName/download',
    requirePermission('settings:manage'),
    // A backup holds every password hash and secret, and restoring rolls back role changes: super-admin only.
    backupOwnerOnly,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileName = String(req.params.fileName ?? '');
        const fullPath = resolveBackupFilePath(fileName, getBackupsDir(getBaseDir()));
        if (!existsSync(fullPath)) {
          res.status(404).json({
            success: false,
            error: { code: 'BACKUP_NOT_FOUND', message: 'Backup file not found.', httpStatus: 404 },
            meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
          });
          return;
        }
        res.download(fullPath, fileName);
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
          });
          return;
        }
        next(err);
      }
    }
  );

  /**
   * POST /api/v1/tools/backups/:fileName/restore
   */
  router.post(
    '/backups/:fileName/restore',
    requirePermission('settings:manage'),
    backupOwnerOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileName = String(req.params.fileName ?? '');
        const result = await restoreSiteBackup(getDatabase(getDbPath()), {
          fileName,
          dbPath: getDbPath(),
          backupsDir: getBackupsDir(getBaseDir()),
        });
        res.status(200).json({
          success: true,
          data: result,
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
          });
          return;
        }
        next(err);
      }
    }
  );

  /**
   * DELETE /api/v1/tools/backups/:fileName
   */
  router.delete(
    '/backups/:fileName',
    requirePermission('settings:manage'),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileName = String(req.params.fileName ?? '');
        deleteDatabaseBackup(fileName, getBackupsDir(getBaseDir()));
        res.status(200).json({
          success: true,
          data: { deleted: fileName },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
          });
          return;
        }
        next(err);
      }
    }
  );

  /**
   * GET /api/v1/tools/jobs
   */
  router.get('/jobs', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const status = typeof req.query.status === 'string' ? (req.query.status as JobStatus) : undefined;
    const type = typeof req.query.type === 'string' ? req.query.type : undefined;
    const items = await listJobs(db, { status, type });
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/tools/jobs/process
   */
  router.post(
    '/jobs/process',
    requirePermission('settings:manage'),
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const processed = await drainJobQueue(db);
        res.status(200).json({
          success: true,
          data: { processed },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * POST /api/v1/tools/jobs/:id/retry
   */
  router.post('/jobs/:id/retry', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const job = await retryJob(db, String(req.params.id ?? ''));
    if (!job) {
      res.status(404).json({
        success: false,
        error: { code: 'JOB_NOT_FOUND', message: 'Background job not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }
    res.status(200).json({
      success: true,
      data: { job },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  return router;
}
