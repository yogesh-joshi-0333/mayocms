/**
 * @module routes/themes.ts
 * @description Theme management & ZIP upload REST API (/api/v1/themes).
 */

import { starterZip } from '../services/starters/starter-files.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { getDatabase } from '../db/client.js';
import { requirePermission, requireSuperAdmin } from '../middleware/auth.js';
import { ZipSecurityError } from '../services/shared/zip-utils.js';
import {
  activateTheme,
  deleteTheme,
  getPreviousThemeManifest,
  getThemeBuildStatus,
  installThemeFromZip,
  listInstalledThemes,
  rebuildAstroTheme,
  rollbackTheme,
  ThemeError,
  unmetRecommendations,
} from '../services/themes/theme-service.js';
import { runningPlugins } from '../services/plugins/plugin-loader.js';
import { ThemeBuildError } from '../services/themes/astro-theme-builder.js';
import {
  addSampleContent,
  loadThemeSampleContent,
  planSampleContent,
  removeSampleContent,
  sampleContentAdded,
} from '../services/themes/sample-content.js';
import { duplicateTheme } from '../services/themes/theme-duplicate.js';
import { themeZip } from '../services/themes/theme-download.js';
import { listThemeFileBackups, listThemeFiles, readThemeFile, restoreThemeFileBackup, saveThemeFile } from '../services/themes/theme-file-editor.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { recordAudit } from '../services/audit/audit-log-service.js';
import { getSiteDir, getUploadsDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { pageParams, paginate, refuseUnexpectedInput, sendError, setPaginationLinks } from '../http/respond.js';
import { answerNotModified } from '../http/etag.js';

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
        ...(err instanceof ThemeBuildError && err.log ? { log: err.log } : {}),
        ...(err instanceof ThemeError && err.details ? { details: err.details } : {}),
        httpStatus: err.httpStatus,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  next(err);
}

export function themesRouter(): Router {
  const router = Router();
  // A name becomes a folder path: anything that is not a plain name (../, drive, dot) has no theme behind it.
  router.param('slug', (_req, res, next, slug: string) => {
    if (/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) return next();
    res.status(404).json({
      success: false,
      error: { code: 'THEME_NOT_FOUND', message: 'This theme is not installed.', httpStatus: 404 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 }, // 50MB max theme ZIP
  });

  /**
   * GET /api/v1/themes
   */

  /** GET starter.zip?slug=my-starter&kind=astro — a working starter to build your own from. */
  router.get('/starter.zip', requirePermission('settings:manage'), (req: Request, res: Response) => {
    // An invalid slug/kind used to be silently replaced with my-theme/theme,
    // so the download was not the starter that was asked for.
    if (refuseUnexpectedInput(req, res, { body: null, query: ['slug', 'kind'] })) return;
    const slug = typeof req.query.slug === 'string' ? req.query.slug.toLowerCase() : 'my-theme';
    if (!/^[a-z0-9-]{2,60}$/.test(slug)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid starter query.', [{ path: 'slug', message: "Query parameter 'slug' must be 2-60 lowercase letters, digits or hyphens." }]);
      return;
    }
    if (req.query.kind !== undefined && req.query.kind !== 'astro' && req.query.kind !== 'theme') {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid starter query.', [{ path: 'kind', message: "Query parameter 'kind' must be 'theme' or 'astro'." }]);
      return;
    }
    const kind = req.query.kind === 'astro' ? 'astro-theme' : 'theme';
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
    res.status(200).send(starterZip(kind, slug));
  });

  router.get('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (refuseUnexpectedInput(req, res, { body: null, query: ['page', 'limit'] })) return;
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { db } = getDatabase(getDbPath());
    const installedPlugins = runningPlugins();
    const all = (await listInstalledThemes(db, getBaseDir())).map((t) => {
      const unmet = unmetRecommendations(t.recommends, installedPlugins);
      return unmet.length > 0 ? { ...t, unmetRecommends: unmet } : t;
    });
    const { items, pagination } = paginate(all, params);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (answerNotModified(req, res, { items })) return;
    setPaginationLinks(req, res, pagination);
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination },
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
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const extraFields = Object.keys(req.body ?? {}).filter((k) => k !== 'confirmSha256');
      if (extraFields.length > 0 || Object.keys(req.query).length > 0) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Unexpected input was refused; nothing was changed.',
          [...extraFields, ...Object.keys(req.query)].map((k) => ({ path: k, message: `Unknown field '${k}'.` })));
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const user = req.userSession!.user;
        // Astro themes run server code: refused before extraction for everyone but a super-admin.
        const allowServerCode = user.roleId === 'super-admin';
        const confirmedSha256 = allowServerCode && typeof req.body?.confirmSha256 === 'string' ? (req.body.confirmSha256 as string) : undefined;
        const theme = await installThemeFromZip(db, req.file.buffer, getBaseDir(), { allowServerCode, confirmedSha256 });
        if (confirmedSha256 && theme.security?.status === 'blocked') {
          await recordAudit(db, { actorId: user.id, action: 'theme.risk_confirmed', targetType: 'theme', targetId: theme.slug, details: { version: theme.version, sha256: confirmedSha256 } });
        }
        res.status(201).json({
          success: true,
          data: { theme },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
      // A mistyped confirmRisk must not be silently dropped while the switch runs.
      if (refuseUnexpectedInput(req, res, { body: ['confirmRisk'], query: [] })) return;
      if (req.body?.confirmRisk !== undefined && typeof req.body.confirmRisk !== 'boolean') {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid theme body.', [{ path: 'confirmRisk', message: "Field 'confirmRisk' must be true or false." }]);
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        const existing = (await listInstalledThemes(db, getBaseDir())).find((t) => t.slug === slug);
        const user = req.userSession!.user;
        if (
          (existing?.type === 'astro-ssr' || existing?.type === 'astro') &&
          user.roleId !== 'super-admin'
        ) {
          res.status(403).json({
            success: false,
            error: {
              code: 'AUTH_FORBIDDEN',
              message: `Activating server-executable (${existing.type}) themes requires the super-admin role.`,
              httpStatus: 403,
            },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        const confirmRisk = user.roleId === 'super-admin' && req.body?.confirmRisk === true;
        const theme = await activateTheme(db, slug, getBaseDir(), { confirmRisk });
        if (confirmRisk && theme.security?.status === 'blocked') {
          await recordAudit(db, { actorId: user.id, action: 'theme.risk_confirmed', targetType: 'theme', targetId: slug, details: { version: theme.version } });
        }
        void pluginEngine.hooks.emit('switch_theme', {
          slug: theme.slug,
          name: theme.name,
        });
        res.status(200).json({
          success: true,
          data: { theme },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  /**
   * POST /api/v1/themes/:slug/rollback: go back to the version the last update replaced (and forward again on a second call).
   */
  router.post(
    '/:slug/rollback',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (refuseUnexpectedInput(req, res, { body: ['confirmRisk'], query: [] })) return;
      if (req.body?.confirmRisk !== undefined && typeof req.body.confirmRisk !== 'boolean') {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid theme body.', [{ path: 'confirmRisk', message: "Field 'confirmRisk' must be true or false." }]);
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        const user = req.userSession!.user;
        const existing = (await listInstalledThemes(db, getBaseDir())).find((t) => t.slug === slug);
        const kept = getPreviousThemeManifest(slug, getBaseDir());
        // A source theme (either version) runs server code: the same rule as install and activate.
        const serverCode = (type?: string) => type === 'astro' || type === 'astro-ssr';
        if ((serverCode(existing?.type) || serverCode(kept?.type)) && user.roleId !== 'super-admin') {
          res.status(403).json({
            success: false,
            error: { code: 'AUTH_FORBIDDEN', message: 'Going back on a server-executable theme requires the super-admin role.', httpStatus: 403 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        const confirmRisk = user.roleId === 'super-admin' && req.body?.confirmRisk === true;
        const theme = await rollbackTheme(db, slug, getBaseDir(), { confirmRisk });
        if (confirmRisk && theme.security?.status === 'blocked') {
          await recordAudit(db, { actorId: user.id, action: 'theme.risk_confirmed', targetType: 'theme', targetId: slug, details: { version: theme.version, via: 'rollback' } });
        }
        res.status(200).json({
          success: true,
          data: { theme, previousVersion: getPreviousThemeManifest(slug, getBaseDir())?.version ?? null },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  /**
   * Sample content of an installed theme (`sample-content.json`): GET shows what adding would do,
   * POST adds it (never overwrites), DELETE takes away what was added and not edited since.
   */
  async function sampleContentFor(slug: string) {
    const { db, sqlite } = getDatabase(getDbPath());
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) || slug === 'default') {
      throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' is not installed.`, 404);
    }
    const theme = (await listInstalledThemes(db, getBaseDir())).find((t) => t.slug === slug);
    if (!theme) throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' is not installed.`, 404);
    let sample;
    try {
      sample = loadThemeSampleContent(join(getBaseDir(), 'themes', slug));
    } catch (err) {
      throw new ThemeError('THEME_SAMPLE_INVALID', err instanceof Error ? err.message : 'The sample content file is not valid.', 422);
    }
    return { db, sqlite, sample };
  }
  const sendOk = (res: Response, status: number, data: unknown) =>
    res.status(status).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });

  router.get('/:slug/sample-content', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
    res.setHeader('Cache-Control', 'private, no-cache');
    try {
      const slug = String(req.params.slug);
      const { db, sample } = await sampleContentFor(slug);
      const added = await sampleContentAdded(db, slug);
      sendOk(res, 200, { available: sample !== null, plan: sample ? await planSampleContent(db, sample) : null, added });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  router.post('/:slug/sample-content', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
    try {
      const slug = String(req.params.slug);
      const { db, sqlite, sample } = await sampleContentFor(slug);
      if (!sample) throw new ThemeError('THEME_NO_SAMPLE', 'This theme has no sample content.', 404);
      const plan = await addSampleContent(db, slug, sample, req.userSession!.user.id, { sqlite, themeDir: join(getBaseDir(), 'themes', slug), uploadsDir: getUploadsDir(getBaseDir()) });
      sendOk(res, 200, { plan });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  router.delete('/:slug/sample-content', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
    try {
      const slug = String(req.params.slug);
      const { db, sqlite } = await sampleContentFor(slug);
      const result = await removeSampleContent(db, slug, { sqlite });
      sendOk(res, 200, result);
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  /**
   * GET /api/v1/themes/:slug/build
   */
  router.get(
    '/:slug/build',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
      res.setHeader('Cache-Control', 'private, no-cache');
      try {
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        const status = await getThemeBuildStatus(db, slug, getBaseDir());
        res.status(200).json({
          success: true,
          data: status,
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  /**
   * POST /api/v1/themes/:slug/rebuild
   */
  router.post(
    '/:slug/rebuild',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
      try {
        const user = req.userSession!.user;
        if (user.roleId !== 'super-admin') {
          res.status(403).json({
            success: false,
            error: {
              code: 'AUTH_FORBIDDEN',
              message: 'Rebuilding Astro themes requires the super-admin role.',
              httpStatus: 403,
            },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        const result = await rebuildAstroTheme(db, slug, getBaseDir());
        res.status(200).json({
          success: true,
          data: result,
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  /**
   * Theme file editor (super-admin only; off with MAYO_DISABLE_FILE_EDIT=1).
   * GET  /api/v1/themes/:slug/files                 list editable files
   * GET  /api/v1/themes/:slug/files/content?path=…  read one file
   * PUT  /api/v1/themes/:slug/files/content         { path, content } save (backup, scan, rebuild)
   */
  const superAdminOnly = requireSuperAdmin('Only super-admins can edit theme files.');

  router.get('/:slug/files', requirePermission('settings:manage'), superAdminOnly, (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
    try {
      const files = listThemeFiles(String(req.params.slug), getBaseDir());
      res.status(200).json({ success: true, data: { items: files }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  router.get('/:slug/files/content', requirePermission('settings:manage'), superAdminOnly, (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (refuseUnexpectedInput(req, res, { body: null, query: ['path'] })) return;
    try {
      const file = readThemeFile(String(req.params.slug), String(req.query.path ?? ''), getBaseDir());
      res.status(200).json({ success: true, data: file, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  router.put('/:slug/files/content', requirePermission('settings:manage'), superAdminOnly, async (req: Request, res: Response, next: NextFunction) => {
    if (refuseUnexpectedInput(req, res, { body: ['path', 'content'], query: [] })) return;
    try {
      const body = (req.body ?? {}) as { path?: unknown; content?: unknown };
      if (typeof body.path !== 'string' || typeof body.content !== 'string') {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Body must be { path: string, content: string }.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const { db } = getDatabase(getDbPath());
      const result = await saveThemeFile(db, String(req.params.slug), body.path, body.content, getBaseDir());
      res.status(200).json({ success: true, data: result, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  /** GET /api/v1/themes/:slug/files/backups?path=…  backups of one file, newest first. */
  router.get('/:slug/files/backups', requirePermission('settings:manage'), superAdminOnly, (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (refuseUnexpectedInput(req, res, { body: null, query: ['path'] })) return;
    try {
      const items = listThemeFileBackups(String(req.params.slug), String(req.query.path ?? ''), getBaseDir()).slice(0, 500); // newest 500
      res.status(200).json({ success: true, data: { items }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  /** POST /api/v1/themes/:slug/files/restore  { path, backup } puts an older version back (as a new save). */
  router.post('/:slug/files/restore', requirePermission('settings:manage'), superAdminOnly, async (req: Request, res: Response, next: NextFunction) => {
    if (refuseUnexpectedInput(req, res, { body: ['path', 'backup'], query: [] })) return;
    try {
      const body = (req.body ?? {}) as { path?: unknown; backup?: unknown };
      if (typeof body.path !== 'string' || typeof body.backup !== 'string') {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Body must be { path: string, backup: string }.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const { db } = getDatabase(getDbPath());
      const result = await restoreThemeFileBackup(db, String(req.params.slug), body.path, body.backup, getBaseDir());
      res.status(200).json({ success: true, data: result, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  /** Astro themes hold server code: only a super-admin may take their files or remove them (the same right as uploading or copying one). */
  const astroForSuperAdminOnly = (action: string) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.userSession!.user;
      if (user.roleId !== 'super-admin') {
        const { db } = getDatabase(getDbPath());
        const theme = (await listInstalledThemes(db, getBaseDir())).find((t) => t.slug === String(req.params.slug));
        if (theme?.type === 'astro' || theme?.type === 'astro-ssr') {
          res.status(403).json({
            success: false,
            error: { code: 'AUTH_FORBIDDEN', message: `${action} an Astro theme requires the super-admin role.`, httpStatus: 403 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
      }
      next();
    } catch (err) {
      handleThemeError(err, res, next);
    }
  };

  /** GET /api/v1/themes/:slug/download  the theme's files as a ZIP (uploaded themes; not the built-in default). */
  router.get('/:slug/download', requirePermission('settings:manage'), astroForSuperAdminOnly('Downloading'), (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
    try {
      const slug = String(req.params.slug);
      const zip = themeZip(slug, getBaseDir());
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
      res.status(200).type('application/zip').send(zip);
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  /**
   * POST /api/v1/themes/:slug/duplicate  { slug, name } copies an uploaded theme's source into a new theme.
   * Copying an Astro theme creates server code, so it needs the same right as uploading one (super-admin only).
   */
  router.post('/:slug/duplicate', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseUnexpectedInput(req, res, { body: ['slug', 'name'], query: [] })) return;
    try {
      const body = (req.body ?? {}) as { slug?: unknown; name?: unknown };
      if (typeof body.slug !== 'string' || typeof body.name !== 'string') {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Body must be { slug: string, name: string }.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const user = req.userSession!.user;
      const { db } = getDatabase(getDbPath());
      const sourceList = await listInstalledThemes(db, getBaseDir());
      const source = sourceList.find((t) => t.slug === String(req.params.slug));
      if ((source?.type === 'astro' || source?.slug === 'default') && user.roleId !== 'super-admin') {
        res.status(403).json({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: 'Duplicating an Astro theme requires the super-admin role.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const theme = await duplicateTheme(db, String(req.params.slug), body.slug, body.name, getBaseDir());
      res.status(201).json({ success: true, data: { theme }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleThemeError(err, res, next);
    }
  });

  /**
   * DELETE /api/v1/themes/:slug
   */
  router.delete(
    '/:slug',
    requirePermission('settings:manage'),
    astroForSuperAdminOnly('Deleting'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
      try {
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        await deleteTheme(db, slug, getBaseDir());
        res.status(200).json({
          success: true,
          data: { deletedSlug: slug },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleThemeError(err, res, next);
      }
    }
  );

  return router;
}
