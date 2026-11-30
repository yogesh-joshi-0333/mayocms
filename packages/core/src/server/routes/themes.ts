/**
 * @module routes/themes.ts
 * @description Theme management & ZIP upload REST API (/api/v1/themes).
 */

import { starterZip } from '../services/starters/starter-files.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { ZipSecurityError } from '../services/shared/zip-utils.js';
import {
  activateTheme,
  deleteTheme,
  getSetting,
  installThemeFromZip,
  listInstalledThemes,
  ThemeError,
} from '../services/themes/theme-service.js';
import { isThemeBuildRunning, themeBuildsRoot } from '../services/themes/astro-theme-builder.js';
import { existsSync, readFileSync } from 'node:fs';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getSiteDir } from '../config/paths.js';

function getBaseDir(): string {
  return getSiteDir();
}

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getBaseDir(), 'data', 'mayo.db');
}

function handleThemeError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof ThemeError || err instanceof ZipSecurityError) {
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

export function themesRouter(): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 }, // 50MB max theme ZIP
  });

  /**
   * GET /api/v1/themes
   */

  /** GET starter.zip?slug=my-starter — a working starter to build your own from. */
  router.get('/starter.zip', requirePermission('settings:manage'), (req: Request, res: Response) => {
    const raw = String(req.query.slug ?? 'my-theme').toLowerCase();
    const slug = /^[a-z0-9-]{2,60}$/.test(raw) ? raw : 'my-theme';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
    res.status(200).send(starterZip('theme', slug));
  });

  router.get('/', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = await listInstalledThemes(db, getBaseDir());

    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/themes/upload
   */
  router.post(
    '/upload',
    requirePermission('settings:manage'),
    upload.single('file'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: {
            code: 'MISSING_FILE',
            message: 'No theme .zip file provided in multipart field "file".',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const theme = await installThemeFromZip(db, req.file.buffer, getBaseDir());
        const user = req.userSession!.user;
        if (
          (theme.type === 'astro' || theme.type === 'astro-ssr') &&
          user.roleId !== 'super-admin' &&
          !user.permissions.includes('plugins:manage')
        ) {
          await deleteTheme(db, theme.slug, getBaseDir());
          res.status(403).json({
            success: false,
            error: {
              code: 'AUTH_FORBIDDEN',
              message: 'Uploading server-executable (astro or astro-ssr) themes requires plugins:manage permission.',
              httpStatus: 403,
            },
            meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
          });
          return;
        }
        res.status(201).json({
          success: true,
          data: { theme },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  /**
   * POST /api/v1/themes/:slug/activate
   */
  router.post(
    '/:slug/activate',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        const existing = (await listInstalledThemes(db, getBaseDir())).find((t) => t.slug === slug);
        const user = req.userSession!.user;
        if (
          (existing?.type === 'astro' || existing?.type === 'astro-ssr') &&
          user.roleId !== 'super-admin' &&
          !user.permissions.includes('plugins:manage')
        ) {
          res.status(403).json({
            success: false,
            error: {
              code: 'AUTH_FORBIDDEN',
              message: 'Activating server-executable (astro or astro-ssr) themes requires plugins:manage permission.',
              httpStatus: 403,
            },
            meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
          });
          return;
        }
        const theme = await activateTheme(db, slug, getBaseDir());
        void pluginEngine.hooks.emit('switch_theme', {
          slug: theme.slug,
          name: theme.name,
        });
        res.status(200).json({
          success: true,
          data: { theme },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  router.post('/:slug/rebuild', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const slug = String(req.params.slug);
      const existing = (await listInstalledThemes(db, getBaseDir())).find((t) => t.slug === slug);
      const user = req.userSession!.user;
      if (!existing || existing.type !== 'astro') {
        throw new ThemeError('INVALID_THEME_PACKAGE', 'Only Astro source themes can be rebuilt.', 400);
      }
      if (user.roleId !== 'super-admin' && !user.permissions.includes('plugins:manage')) {
        res.status(403).json({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: 'Rebuilding an Astro theme requires plugins:manage permission.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }
      const theme = await activateTheme(db, slug, getBaseDir());
      res.status(200).json({ success: true, data: { theme }, meta: { timestamp: new Date().toISOString(), version: '1.0.0' } });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  router.get('/:slug/build', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const slug = String(req.params.slug);
    const active = await getSetting(db, 'active_theme');
    const buildId = active === slug ? await getSetting(db, 'active_theme_build') : null;
    let builtAt: string | null = null;
    if (buildId) {
      const metaPath = join(themeBuildsRoot(slug, getBaseDir()), buildId, 'build.json');
      if (existsSync(metaPath)) {
        try {
          builtAt = String((JSON.parse(readFileSync(metaPath, 'utf8')) as { builtAt?: string }).builtAt ?? '');
        } catch {
          builtAt = null;
        }
      }
    }
    const lastError = (await getSetting(db, `theme_build_error:${slug}`)) || null;
    res.status(200).json({
      success: true,
      data: { running: isThemeBuildRunning(), buildId, builtAt, lastError: lastError || null },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * DELETE /api/v1/themes/:slug
   */
  router.delete(
    '/:slug',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        await deleteTheme(db, slug, getBaseDir());
        res.status(200).json({
          success: true,
          data: { deletedSlug: slug },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  return router;
}
