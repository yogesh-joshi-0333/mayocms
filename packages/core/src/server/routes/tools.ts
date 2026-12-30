/**
 * @module routes/tools.ts
 * @description WordPress-equivalent Dashboard Stats, Export/Import & Site Health API (/api/v1/tools).
 */

import { z } from 'zod';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import multer from 'multer';
import { getDatabase } from '../db/client.js';
import { execGet } from '../db/async-adapter.js';
import {
  comments,
  forms,
  mediaAssets,
  posts,
  users,
} from '../db/schema.js';
import { isSecretSettingKey } from '../services/shared/secret-settings.js';
import { requirePermission, requireSuperAdmin } from '../middleware/auth.js';
import { runAccessibilityAudit } from '../services/ai/a11y-audit.js';
import { restoreKeepingAudit } from '../services/audit/audit-log-service.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { enqueueLinkCheck, getLinkReport, isSafeReplaceTarget, replaceLinkEverywhere } from '../services/content/link-checker.js';
import { recordAudit } from '../services/audit/audit-log-service.js';
import { canViewWholeSite } from './mcp.js';
import { checkSystemHealth } from '../services/installer/health-check.js';
import { importJsonExport, importWxrXml, type ImportReport } from '../services/importer/wxr-importer.js';
import { exportJsonChunks } from '../services/importer/json-exporter.js';
import { exportWxrChunks } from '../services/importer/wxr-exporter.js';
import {
  BackupError,
  deleteDatabaseBackup,
  getBackupsDir,
  listDatabaseBackups,
  resolveBackupFilePath,
} from '../services/db/backup-service.js';
import { createSiteBackup, restoreSiteBackup } from '../services/db/logical-backup.js';
import {
  cancelJob,
  deleteJob,
  drainJobQueue,
  getJobStats,
  listJobs,
  pruneCompletedJobs,
  purgeDeadJobs,
  retryJob,
  type JobStatus,
} from '../services/jobs/job-queue.js';
import {
  listScheduledTasks,
  runScheduledTaskNow,
  setScheduledTaskEnabled,
} from '../services/jobs/scheduler-registry.js';
import { getSiteDir } from '../config/paths.js';
import { getEnvConfig } from '../config/env.js';
import { isEmailConfigured } from '../services/email/mailer.js';
import { resetMaintenanceCache } from '../middleware/maintenance.js';
import { getMaintenanceState, setMaintenance } from '../services/system/maintenance.js';
import { getUpdateNotice, resetUpdateNoticeCache } from '../services/system/updater/notice.js';
import { checkForRelease } from '../services/system/updater/service.js';
import { UpdateError } from '../services/system/updater/manifest.js';
import { isPackageInstall, listSnapshots, readUpdateState, requestRollback, requestUpdate } from '../services/system/updater/updater.js';
import { getMayoVersion } from '../config/version.js';
import { API_VERSION } from '../http/api-version.js';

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
export { isSecretSettingKey };

const backupOwnerOnly = requireSuperAdmin('Only a super-admin can download, restore or delete backups.');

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
    res.json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /** GET /api/v1/tools/broken-links: last weekly outside-link report. */
  router.get('/broken-links', requirePermission('posts:update'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const report = await getLinkReport(db);
    res.json({ success: true, data: report ?? { checkedAt: null, checked: 0, total: 0, truncated: false, nextOffset: 0, broken: [], internal: { count: 0, items: [], scannedPosts: 0, truncated: false } }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /** POST /api/v1/tools/broken-links/run: queue a check now (runs in the job queue, slowly). */
  router.post('/broken-links/run', requirePermission('posts:update'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const queued = await enqueueLinkCheck(db);
    res.status(202).json({ success: true, data: { queued }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/tools/broken-links/replace { from, to, apply? }: without apply=true only lists the
   * pages that would change.
   */
  router.post('/broken-links/replace', requirePermission('posts:edit-others'), async (req: Request, res: Response) => {
    const parsed = z.object({ from: z.string().min(1).max(2000), to: z.string().min(1).max(2000), apply: z.boolean().optional() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'from and to are required.' } });
      return;
    }
    const { to, from, apply } = parsed.data;
    if (!isSafeReplaceTarget(to) || from === to) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'to must be a different http(s) address without a password, a site path, mailto: or tel:.' } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const data = await replaceLinkEverywhere(db, from, to, apply === true);
    // Pages already kept for visitors still show the old address.
    if (data.applied && data.links > 0) {
      publicRouteCache.invalidateAll();
      await recordAudit(db, {
        actorId: req.userSession!.user.id,
        action: 'content.links_replaced',
        targetType: 'post',
        targetId: null,
        details: { links: data.links, posts: data.posts.length },
      });
    }
    res.json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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
      (await execGet(db.select({ c: sql<number>`count(*)` }).from(mediaAssets).where(sql`${mediaAssets.deletedAt} IS NULL`)))?.c ?? 0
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
        emailConfigured: isEmailConfigured(),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/tools/export
   * WordPress-style JSON Export of site content, post types, terms, menus, and forms.
   */
  router.get('/export', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());

    if (String(req.query.format ?? '').toLowerCase() === 'wxr') {
      // Written in parts, so a large site is never held in memory as one string.
      res.setHeader('Content-Disposition', 'attachment; filename="mayo-export.wxr.xml"');
      res.status(200).type('application/xml; charset=utf-8');
      try {
        for await (const part of exportWxrChunks(db, getEnvConfig().SITE_URL)) {
          if (!res.write(part)) await new Promise<void>((resolve) => {
              res.once('drain', () => resolve());
              res.once('close', () => resolve());
            });
          if (res.destroyed) return;
        }
        res.end();
      } catch (error) {
        // Part of the file is already sent: cut the connection so the download shows as failed.
        res.destroy(error instanceof Error ? error : undefined);
      }
      return;
    }

    // Written in parts, so a large site is never held in memory as one string.
    res.setHeader('Content-Disposition', 'attachment; filename="mayo-export.json"');
    res.status(200).type('application/json; charset=utf-8');
    try {
      for await (const part of exportJsonChunks(db, { version: API_VERSION })) {
        if (!res.write(part)) await new Promise<void>((resolve) => {
            res.once('drain', () => resolve());
            res.once('close', () => resolve());
          });
        if (res.destroyed) return;
      }
      res.end();
    } catch (error) {
      res.destroy(error instanceof Error ? error : undefined);
    }
  });

  // shortcut: kept in this process, so with several copies of Mayo only the one that imports can answer; store it when that matters.
  let importState: { running: boolean; done: number; total: number; report?: ImportReport; error?: string } = { running: false, done: 0, total: 0 };

  /** GET /api/v1/tools/import/status: how far the running import is, or the report of the last one. */
  router.get('/import/status', requirePermission('settings:manage'), (_req: Request, res: Response) => {
    res.status(200).json({ success: true, data: importState, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const trimmed = rawContent.trimStart();
      const format =
        req.body?.format === 'json' || (!req.body?.format && trimmed.startsWith('{'))
          ? 'json'
          : 'wxr';

      // A wrong or cut-off file is the user's mistake, not a server fault: say so in plain words (400).
      const badFile = (message: string): void => {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message, httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      };
      if (format === 'json') {
        try {
          JSON.parse(rawContent);
        } catch (err) {
          const pos = /position (\d+)/.exec(err instanceof Error ? err.message : '');
          // No position means the text simply ended too early: point at its last line.
          const line = (pos ? rawContent.slice(0, Number(pos[1])) : rawContent.trimEnd()).split('\n').length;
          badFile(
            trimmed.startsWith('{') || trimmed.startsWith('[')
              ? `The file is damaged near line ${line}. Export it again and retry.`
              : 'This is not a WordPress export (.xml) or a Mayo export (.json).'
          );
          return;
        }
      } else if (!rawContent.includes('<rss') || !rawContent.includes('wordpress.org/export')) {
        badFile('This is not a WordPress export (.xml) or a Mayo export (.json).');
        return;
      } else if (!/<\/rss>\s*$/.test(rawContent)) {
        badFile('The file is damaged: it ends too early. Export it from WordPress again and retry.');
        return;
      }

      const { db, sqlite } = getDatabase(getDbPath());
      const actorId = req.userSession!.user.id;
      if (importState.running) {
        res.status(409).json({
          success: false,
          error: { code: 'IMPORT_RUNNING', message: 'Another import is still running. Wait until it is finished.', httpStatus: 409 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      importState = { running: true, done: 0, total: 0 };
      let report: ImportReport;
      try {
        report =
          format === 'json'
            ? await importJsonExport(db, rawContent, actorId, { sqlite })
            : await importWxrXml(db, rawContent, actorId, {
                preview: req.body?.preview === 'true',
                redirects: req.body?.redirects !== 'false',
                pictures: req.body?.pictures === 'true',
                sqlite,
                onProgress: (done, total) => Object.assign(importState, { done, total }),
              });
        importState = { ...importState, running: false, report };
      } catch (err) {
        importState = { ...importState, running: false, error: 'The import stopped because of an error on the server.' };
        throw err;
      }

      res.status(200).json({
        success: true,
        data: report,
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
      data: await getUpdateNotice(getBaseDir()),
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** GET/PUT /api/v1/tools/maintenance — visitors get a 503 page while it is on; admins keep working. */
  router.get('/maintenance', requirePermission('settings:manage'), (_req: Request, res: Response) => {
    res.status(200).json({ success: true, data: getMaintenanceState(getBaseDir()), meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });
  router.put('/maintenance', requirePermission('settings:manage'), (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { enabled?: unknown; message?: unknown };
    if (typeof body.enabled !== 'boolean' || (body.message !== undefined && typeof body.message !== 'string')) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send { enabled: boolean, message?: string }.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const state = setMaintenance(getBaseDir(), body.enabled, body.message);
    resetMaintenanceCache();
    res.status(200).json({ success: true, data: state, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  // ---- Admin → Updates (super-admin only: it installs software and can replace the database) ----
  const updatesOwnerOnly = requireSuperAdmin('Only a super-admin can update or roll back Mayo.');
  const updateStatusCode: Record<string, number> = {
    BUSY: 409, BAD_REQUEST: 400, NOT_NEWER: 409, NOT_A_PACKAGE_INSTALL: 409, NO_SNAPSHOT: 404, BACKUP_MISSING: 409, UNREACHABLE: 502, BAD_MANIFEST: 502, BAD_SIGNATURE: 502, NODE_TOO_OLD: 409,
  };
  const updateFailure = (res: Response, err: unknown, next: NextFunction): void => {
    if (!(err instanceof UpdateError)) return next(err);
    res.status(updateStatusCode[err.code] ?? 400).json({
      success: false,
      error: { code: err.code, message: err.message, httpStatus: updateStatusCode[err.code] ?? 400 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  };
  const canActOnUpdates = () => isPackageInstall(getBaseDir()) && process.env.MAYO_SUPERVISED === '1';

  router.get('/updates', requirePermission('settings:manage'), updatesOwnerOnly, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.query.refresh === '1') resetUpdateNoticeCache();
      const state = readUpdateState(getBaseDir());
      res.status(200).json({
        success: true,
        data: {
          notice: await getUpdateNotice(getBaseDir()),
          state: { status: state.status, from: state.from, to: state.to, message: state.message, requested: state.requested, deadline: state.deadline },
          snapshots: listSnapshots(getBaseDir()).slice(0, 500).map((snap) => ({ id: snap.id, from: snap.from, createdAt: snap.createdAt, hasDatabaseBackup: snap.databaseBackup !== null })), // newest 500
          canAct: canActOnUpdates(),
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/updates/install', requirePermission('settings:manage'), updatesOwnerOnly, async (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (!canActOnUpdates()) {
        throw new UpdateError('NOT_A_PACKAGE_INSTALL', 'This site cannot update itself from the admin. Run mayo update on the server (see the Updates screen).');
      }
      const check = await checkForRelease({ currentVersion: getMayoVersion() });
      if (check.status === 'up-to-date') throw new UpdateError('NOT_NEWER', 'Mayo is already up to date.');
      requestUpdate(getBaseDir(), check.manifest.version);
      res.status(202).json({ success: true, data: { version: check.manifest.version }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      updateFailure(res, err, next);
    }
  });

  const RollbackSchema = z.object({ snapshotId: z.string().min(1).max(80), restoreDatabase: z.boolean() }).strict();
  router.post('/updates/rollback', requirePermission('settings:manage'), updatesOwnerOnly, (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = RollbackSchema.safeParse(req.body);
      if (!parsed.success) throw new UpdateError('BAD_REQUEST', 'Choose an earlier version and whether to restore the database.');
      if (!canActOnUpdates()) {
        throw new UpdateError('NOT_A_PACKAGE_INSTALL', 'This site cannot roll back from the admin. Run mayo update:rollback on the server.');
      }
      requestRollback(getBaseDir(), parsed.data.snapshotId, parsed.data.restoreDatabase);
      res.status(202).json({ success: true, data: { snapshotId: parsed.data.snapshotId }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      updateFailure(res, err, next);
    }
  });

  // What this host can do and what is missing (HO5, HO13). Names of settings only, never values.
  router.get('/hosting', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { getCapabilities, getHostingChecks } = await import('../services/system/hosting.js');
      const { getMfaRequiredRoles } = await import('../services/auth/mfa-policy.js');
      const twoFactorOn = (await getMfaRequiredRoles(getDatabase(getDbPath()).db)).length > 0;
      res.status(200).json({
        success: true,
        data: { capabilities: getCapabilities(process.env, { supervised: canActOnUpdates() }), checks: getHostingChecks(process.env, { twoFactorOn }) },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      next(err);
    }
  });

  // Database diagnostics (#154): engine, version, speed of one query, pool and slow-log settings, row counts. No URL, no content.
  router.get('/database', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { getDbDiagnostics } = await import('../services/db/db-diagnostics.js');
      res.status(200).json({
        success: true,
        data: await getDbDiagnostics(getDatabase(getDbPath())),
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      next(err);
    }
  });

  // First steps card (P4): each step ticks itself from real data; dismissing is remembered per user.
  router.get('/first-steps', requirePermission('posts:read'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { loadFirstSteps } = await import('../services/system/first-steps.js');
      const { getCapabilities } = await import('../services/system/hosting.js');
      const user = req.userSession!.user;
      const hasBackup = !getCapabilities(process.env).localBackups.available || listDatabaseBackups(getBackupsDir(getBaseDir())).length > 0;
      const data = await loadFirstSteps(getDatabase(getDbPath()).db, { userId: user.id, permissions: user.permissions, isSuperAdmin: user.roleId === 'super-admin', hasBackup });
      res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/first-steps/dismiss', requirePermission('posts:read'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { dismissFirstSteps } = await import('../services/system/first-steps.js');
      await dismissFirstSteps(getDatabase(getDbPath()).db, req.userSession!.user.id);
      res.status(200).json({ success: true, data: { dismissed: true }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  // "What are you building?" after sign-in: the saved kind's suggestions, each marked done or not. Lists only; installs nothing.
  router.get('/site-kind-plan', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { loadSavedSiteKind, planForSiteKind, publishedPageSlugs, suggestionsForPlan } = await import('../services/installer/site-kinds.js');
      const { execAll } = await import('../db/async-adapter.js');
      const { plugins, posts, siteSettings } = await import('../db/schema.js');
      const db = getDatabase(getDbPath()).db;
      const kind = await loadSavedSiteKind(db);
      let data: unknown = { kind: null, plan: null, suggestions: [] };
      if (kind) {
        const plan = planForSiteKind(kind);
        const theme = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'active_theme')));
        const active = await execAll(db.select({ slug: plugins.slug }).from(plugins).where(eq(plugins.isActive, true)));
        const pages = await execAll(db.select({ slug: posts.slug, status: posts.status }).from(posts).where(eq(posts.postTypeSlug, 'page')));
        data = {
          kind,
          plan,
          suggestions: suggestionsForPlan(plan, {
            activeTheme: theme?.value ?? null,
            activePlugins: new Set(active.map((r) => r.slug)),
            pageSlugs: publishedPageSlugs(pages),
          }),
        };
      }
      res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  // Site health (P6): each problem names its fix. Names of settings only, never values.
  router.get('/site-health', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { evaluateSiteHealth, summarizeSiteHealth } = await import('../services/system/site-health.js');
      const { getHealthReport, checkForUpdate } = await import('../services/system/system-info.js');
      const { isDiskless, getCapabilities } = await import('../services/system/hosting.js');
      const { isEmailConfigured } = await import('../services/email/mailer.js');
      const t0 = Date.now();
      const report = await getHealthReport(getDatabase(getDbPath()).db);
      const database = { ok: report.database === 'ok', latencyMs: Date.now() - t0 };
      const backups = listDatabaseBackups(getBackupsDir(getBaseDir()));
      const update = await checkForUpdate().catch(() => null);
      const checks = evaluateSiteHealth({
        env: process.env,
        database,
        nodeVersion: process.version,
        diskless: isDiskless(),
        emailConfigured: isEmailConfigured(),
        jobs: report.jobs,
        lastBackupAt: backups.map((b) => b.createdAt).sort().pop() ?? null,
        backupsAvailable: getCapabilities(process.env).localBackups.available,
        updateAvailable: Boolean((update as { updateAvailable?: boolean } | null)?.updateAvailable),
      });
      res.status(200).json({ success: true, data: { checks, ...summarizeSiteHealth(checks) }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/backups', requirePermission('settings:manage'), (_req: Request, res: Response) => {
    const items = listDatabaseBackups(getBackupsDir(getBaseDir())).slice(0, 500); // newest 500
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
          typeof rawMax === 'number' && Number.isInteger(rawMax) ? Math.max(rawMax, 10) : 10; // a lower number would delete older backups
        const backup = await createSiteBackup(conn, {
          backupsDir: getBackupsDir(getBaseDir()),
          maxRetained,
        });
        res.status(201).json({
          success: true,
          data: { backup },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        res.download(fullPath, fileName);
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
        const dryRun = req.query.dryRun === 'true' || req.body?.dryRun === true;
        const run = () => restoreSiteBackup(getDatabase(getDbPath()), { fileName, dbPath: getDbPath(), backupsDir: getBackupsDir(getBaseDir()), dryRun });
        const result = dryRun ? await run() : await restoreKeepingAudit(() => getDatabase(getDbPath()).db, run);
        res.status(200).json({
          success: true,
          data: result,
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
    backupOwnerOnly,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileName = String(req.params.fileName ?? '');
        deleteDatabaseBackup(fileName, getBackupsDir(getBaseDir()));
        res.status(200).json({
          success: true,
          data: { deleted: fileName },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        if (err instanceof BackupError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
    if (status !== undefined && !['pending', 'running', 'completed', 'failed', 'dead'].includes(status)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown job status filter.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const type = typeof req.query.type === 'string' ? req.query.type : undefined;
    const items = await listJobs(db, { status, type });
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
    if (job === 'running') {
      res.status(409).json({
        success: false,
        error: { code: 'JOB_RUNNING', message: 'This job is running now. Wait until it has finished.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (!job) {
      res.status(404).json({
        success: false,
        error: { code: 'JOB_NOT_FOUND', message: 'Background job not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    res.status(200).json({
      success: true,
      data: { job },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * DELETE /api/v1/tools/jobs/:id  (cancels a pending/failed job, deletes a dead/completed one)
   */
  router.delete('/jobs/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const result = await deleteJob(db, String(req.params.id ?? ''));
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (result === 'not_found') {
      res.status(404).json({ success: false, error: { code: 'JOB_NOT_FOUND', message: 'Background job not found.', httpStatus: 404 }, meta });
      return;
    }
    if (result === 'running') {
      res.status(409).json({ success: false, error: { code: 'JOB_RUNNING', message: 'A running job cannot be removed.', httpStatus: 409 }, meta });
      return;
    }
    res.status(200).json({ success: true, data: { deleted: true }, meta });
  });

  /**
   * GET /api/v1/tools/jobs/stats  (whole-queue counts; the list above is capped)
   */
  router.get('/jobs/stats', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const stats = await getJobStats(db);
    res.status(200).json({
      success: true,
      data: { stats },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/tools/jobs/:id/cancel  (pending/failed only; finished jobs are history)
   */
  router.post('/jobs/:id/cancel', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const result = await cancelJob(db, String(req.params.id ?? ''));
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (result === 'not_found') {
      res.status(404).json({ success: false, error: { code: 'JOB_NOT_FOUND', message: 'Background job not found.', httpStatus: 404 }, meta });
      return;
    }
    if (result === 'running') {
      res.status(409).json({ success: false, error: { code: 'JOB_RUNNING', message: 'This job is running now and cannot be cancelled.', httpStatus: 409 }, meta });
      return;
    }
    if (result === 'not_cancellable') {
      res.status(409).json({ success: false, error: { code: 'JOB_NOT_CANCELLABLE', message: 'Only a waiting or failed job can be cancelled.', httpStatus: 409 }, meta });
      return;
    }
    res.status(200).json({ success: true, data: { cancelled: true }, meta });
  });

  /**
   * POST /api/v1/tools/jobs/purge-completed  (optional ?olderThanDays=1..365, default 7)
   */
  router.post('/jobs/purge-completed', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const raw = typeof req.query.olderThanDays === 'string' ? req.query.olderThanDays : undefined;
    const days = raw === undefined ? 7 : Number(raw);
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'olderThanDays must be a whole number from 1 to 365.', httpStatus: 400 },
        meta,
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const purged = await pruneCompletedJobs(db, new Date(Date.now() - days * 86_400_000).toISOString());
    res.status(200).json({ success: true, data: { purged }, meta });
  });


  /**
   * GET /api/v1/tools/jobs/scheduled  (scheduler registry: cron in the site time zone)
   */
  router.get('/jobs/scheduled', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = await listScheduledTasks(db);
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/tools/jobs/scheduled/:id/run  (queue a manual run; schedule unchanged)
   */
  router.post('/jobs/scheduled/:id/run', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const jobId = await runScheduledTaskNow(db, String(req.params.id ?? ''));
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (!jobId) {
      res.status(404).json({
        success: false,
        error: { code: 'SCHEDULED_TASK_NOT_FOUND', message: 'Scheduled task not found.', httpStatus: 404 },
        meta,
      });
      return;
    }
    await recordAudit(db, {
      actorId: req.userSession!.user.id,
      action: 'jobs.scheduled_run_now',
      targetType: 'scheduled_task',
      targetId: String(req.params.id),
      details: { jobId },
    }).catch(() => undefined);
    res.status(200).json({ success: true, data: { jobId }, meta });
  });

  /**
   * POST /api/v1/tools/jobs/scheduled/:id/enable  ({ enabled: boolean })
   */
  router.post('/jobs/scheduled/:id/enable', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (typeof enabled !== 'boolean') {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'enabled must be true or false.', httpStatus: 400 },
        meta,
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const task = await setScheduledTaskEnabled(db, String(req.params.id ?? ''), enabled);
    if (!task) {
      res.status(404).json({
        success: false,
        error: { code: 'SCHEDULED_TASK_NOT_FOUND', message: 'Scheduled task not found.', httpStatus: 404 },
        meta,
      });
      return;
    }
    await recordAudit(db, {
      actorId: req.userSession!.user.id,
      action: enabled ? 'jobs.scheduled_enabled' : 'jobs.scheduled_disabled',
      targetType: 'scheduled_task',
      targetId: task.id,
      details: {},
    }).catch(() => undefined);
    res.status(200).json({ success: true, data: { task }, meta });
  });

  /**
   * POST /api/v1/tools/jobs/purge-dead  (optional ?type=)
   */
  router.post('/jobs/purge-dead', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const type = typeof req.query.type === 'string' ? req.query.type : undefined;
    const purged = await purgeDeadJobs(db, type);
    res.status(200).json({
      success: true,
      data: { purged },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
