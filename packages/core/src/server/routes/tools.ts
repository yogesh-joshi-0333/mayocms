/**
 * @module routes/tools.ts
 * @description WordPress-equivalent Dashboard Stats, Export/Import & Site Health API (/api/v1/tools).
 */

import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import multer from 'multer';
import { getDatabase } from '../db/client.js';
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
import { requirePermission } from '../middleware/auth.js';
import { checkSystemHealth } from '../services/installer/health-check.js';
import { importJsonExport, importWxrXml } from '../services/importer/wxr-importer.js';
import { getSiteDir } from '../config/paths.js';

const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

function getBaseDir(): string {
  return getSiteDir();
}

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getBaseDir(), 'data', 'astro-press.db');
}

export function toolsRouter(): Router {
  const router = Router();

  /**
   * GET /api/v1/tools/dashboard-stats
   * WordPress "At a Glance" widget stats.
   */
  router.get('/dashboard-stats', requirePermission('posts:read'), (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());

    const postCount = Number(
      db
        .select({ c: sql<number>`count(*)` })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, 'post'), eq(posts.status, 'published')))
        .get()?.c ?? 0
    );
    const pageCount = Number(
      db
        .select({ c: sql<number>`count(*)` })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, 'page'), eq(posts.status, 'published')))
        .get()?.c ?? 0
    );
    const pendingComments = Number(
      db
        .select({ c: sql<number>`count(*)` })
        .from(comments)
        .where(eq(comments.status, 'pending'))
        .get()?.c ?? 0
    );
    const totalComments = Number(
      db.select({ c: sql<number>`count(*)` }).from(comments).get()?.c ?? 0
    );
    const userCount = Number(
      db.select({ c: sql<number>`count(*)` }).from(users).get()?.c ?? 0
    );
    const mediaCount = Number(
      db.select({ c: sql<number>`count(*)` }).from(mediaAssets).get()?.c ?? 0
    );
    const formCount = Number(
      db.select({ c: sql<number>`count(*)` }).from(forms).get()?.c ?? 0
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
  router.get('/export', requirePermission('settings:manage'), (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());

    const bundle = {
      exportedAt: new Date().toISOString(),
      format: 'astro-press-export-v1',
      postTypes: db.select().from(customPostTypes).all(),
      terms: db.select().from(terms).all(),
      posts: db.select().from(posts).all(),
      menus: db.select().from(menus).all(),
      forms: db.select().from(forms).all(),
      settings: db.select().from(siteSettings).all(),
    };

    res.setHeader('Content-Disposition', 'attachment; filename="astro-press-export.json"');
    res.status(200).json({
      success: true,
      data: bundle,
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/tools/import
   * WordPress WXR XML or Astro-Press JSON importer.
   */
  router.post(
    '/import',
    requirePermission('settings:manage'),
    importUpload.single('file'),
    (req: Request, res: Response) => {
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
            message: 'Please provide a WordPress WXR (.xml) or Astro-Press (.json) file/content.',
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
          ? importJsonExport(db, rawContent, actorId)
          : importWxrXml(db, rawContent, actorId);

      res.status(200).json({
        success: true,
        data: report,
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    }
  );

  return router;
}
