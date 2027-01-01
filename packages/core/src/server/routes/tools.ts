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
import { restoreKeepingAudit, recordAudit, previewAuditRetention, runAuditRetentionCounted } from '../services/audit/audit-log-service.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { enqueueLinkCheck, getLinkReport, isSafeReplaceTarget, replaceLinkEverywhere } from '../services/content/link-checker.js';
import { findReplaceInContent } from '../services/content/find-replace.js';
import { insertLegalTemplates } from '../services/content/legal-templates.js';

import { canViewWholeSite } from './mcp.js';
import { checkSystemHealth } from '../services/installer/health-check.js';
import { importJsonExport, importWxrXml, type ImportReport } from '../services/importer/wxr-importer.js';
import {
  beginImportProgress,
  failImportProgress,
  finishImportProgress,
  readImportProgress,
  updateImportProgress,
} from '../services/importer/import-progress.js';
import { exportJsonChunks } from '../services/importer/json-exporter.js';
import { exportWxrChunks } from '../services/importer/wxr-exporter.js';
import { exportMarkdownChunks } from '../services/importer/markdown-exporter.js';
import {
  backupSummary,
  BackupError,
  backupDestinationHealth,
  deleteDatabaseBackup,
  getBackupsDir,
  listDatabaseBackups,
  pruneBackups,
  resolveBackupFilePath,
} from '../services/db/backup-service.js';
import { createSiteBackup, restoreSiteBackup, verifyBackupFile } from '../services/db/logical-backup.js';
import { listRecurringJobs, runRecurringJobNow } from '../services/jobs/recurring-jobs.js';
import {
  cancelJob,
  countJobs,
  deleteJob,
  isValidJobType,
  isValidJobQueue,
  drainJobQueue,
  getJob,
  getJobFailureSummary,
  getJobStats,
  JOB_SORT_FIELDS,
  JobValidationError,
  getRecurringJobOverview,
  listJobRetryPolicies,
  listJobs,
  previewJobHistory,
  pruneCompletedJobs,
  pruneJobHistory,
  purgeDeadJobs,
  retryFailedJobs,
  recoverStaleJobs,
  rescheduleJob,
  retryJob,
  retryJobsByIds,
  type JobSortField,
  type JobStatus,
} from '../services/jobs/job-queue.js';
import {
  applyFields,
  parseFields,
  parseSearch,
  parseSort,
  sendListQueryError,
} from '../http/list-contract.js';

const JOB_FIELDS = [
  'id', 'type', 'payload', 'status', 'attempts', 'maxAttempts', 'runAt',
  'uniqueKey', 'lockedAt', 'completedAt', 'lastError', 'createdAt', 'updatedAt',
] as const;
import { getJobsPauseState, setJobsPaused } from '../services/jobs/job-pause.js';

import { readRetrySettings } from '../services/jobs/retry-settings.js';
import { getSiteDir, getUploadsDir } from '../config/paths.js';
import { getPausedJobTypes, pauseJobType, resumeJobType } from '../services/jobs/job-type-pause.js';
import { getEnvConfig } from '../config/env.js';
import { isEmailConfigured } from '../services/email/mailer.js';
import { resetMaintenanceCache } from '../middleware/maintenance.js';
import { clearMaintenanceSchedule, getMaintenanceState, MAX_MAINTENANCE_MS, MaintenanceScheduleError, setMaintenance, setMaintenanceSchedule, validateAllowedIps } from '../services/system/maintenance.js';
import { cronStatus } from '../services/jobs/cron-heartbeat.js';
import { readOpsRetention } from '../services/system/ops-retention.js';
import { getUpdateNotice, resetUpdateNoticeCache } from '../services/system/updater/notice.js';
import { checkForRelease } from '../services/system/updater/service.js';
import { UpdateError } from '../services/system/updater/manifest.js';
import { isPackageInstall, listSnapshots, readUpdateState, requestRollback, requestUpdate } from '../services/system/updater/updater.js';
import { getMayoVersion } from '../config/version.js';
import { API_VERSION } from '../http/api-version.js';
import { pageParams, paginate, sendError, sendPagedItems, setPaginationLinks, rejectNonEmptyBody } from '../http/respond.js';
import { answerNotModified } from '../http/etag.js';

import { refuseUnexpectedInput } from '../http/strict-input.js';

import { listScheduledTasks, runScheduledTaskNow, setScheduledTaskEnabled } from '../services/jobs/scheduler-registry.js';
import { measureStorageUsage, measureStorageUsageWithDatabase } from '../services/system/storage-usage.js';
import { readOpsSettings } from '../services/system/ops-settings.js';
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
  /** Audit an ops action (who did it, never payloads or secret values). */
  const audit = async (
    req: Request,
    action: string,
    targetType: string,
    targetId: string | null,
    details: Record<string, unknown>
  ): Promise<void> => {
    await recordAudit(getDatabase(getDbPath()).db, {
      actorId: req.userSession?.user.id ?? null,
      action,
      targetType,
      targetId,
      details,
    });
  };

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

  /**
   * POST /api/v1/tools/find-replace { find, replace, apply?, caseSensitive?, wholeWord? }:
   * without apply=true only lists what would change. Text fields and block prose only —
   * never URLs/ids inside blocks, never trash. The search text is not audited.
   */
  router.post('/find-replace', requirePermission('posts:edit-others'), async (req: Request, res: Response) => {
    const parsed = z.object({
      find: z.string().min(1).max(200),
      replace: z.string().max(500),
      apply: z.boolean().optional(),
      caseSensitive: z.boolean().optional(),
      wholeWord: z.boolean().optional(),
    }).safeParse(req.body);
    if (!parsed.success || parsed.data.find === parsed.data.replace) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'find is required and must differ from replace.' } });
      return;
    }
    const { db, sqlite } = getDatabase(getDbPath());
    const data = await findReplaceInContent(db, { ...parsed.data, apply: parsed.data.apply === true }, { actorId: req.userSession!.user.id, sqlite });
    if (data.applied && data.replacements > 0) {
      publicRouteCache.invalidateAll();
      await recordAudit(db, {
        actorId: req.userSession!.user.id,
        action: 'content.find_replaced',
        targetType: 'post',
        targetId: null,
        details: { replacements: data.replacements, posts: data.posts.length },
      });
    }
    res.json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.get('/dashboard-stats', requirePermission('posts:read'), async (req: Request, res: Response) => {
    const viewer = req.userSession!.user;
    // Each number only for people who may open that screen: every public member can read posts.
    const may = (permission: string) => viewer.roleId === 'super-admin' || viewer.permissions.includes(permission);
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
        ...(may('comments:moderate') ? { pendingComments, totalComments } : {}),
        ...(may('users:manage') ? { users: userCount } : {}),
        ...(may('media:read') ? { media: mediaCount } : {}),
        ...(may('forms:manage') ? { forms: formCount } : {}),
        ...(may('settings:manage') ? { health: checkSystemHealth(getBaseDir()), emailConfigured: isEmailConfigured() } : {}),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/tools/export
   * WordPress-style JSON Export of site content, post types, terms, menus, and forms.
   * `?format=wxr` is the WordPress file; `?format=markdown` is one Markdown document per post.
   */
  router.get('/export', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());

    const format = String(req.query.format ?? '').toLowerCase();
    if (format === 'markdown' || format === 'md') {
      res.setHeader('Content-Disposition', 'attachment; filename="mayo-export.md"');
      res.status(200).type('text/markdown; charset=utf-8');
      try {
        for await (const part of exportMarkdownChunks(db)) {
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
      return;
    }

    if (format === 'wxr') {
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

  // Same-process guard, set synchronously: the stored check below is async,
  // so without this two requests in this process could both start.
  let importRunningHere = false;
  // Progress is stored (services/importer/import-progress.ts), so any copy of
  // Mayo can answer and a restart does not lose the last report. A run left
  // marked running but silent for a long while reads as interrupted and may
  // be started again with the same file.
  /** GET /api/v1/tools/import/status: how far the running import is, or the report of the last one. */
  router.get('/import/status', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const state = (await readImportProgress(db)) ?? { running: false, done: 0, total: 0 };
      res.status(200).json({ success: true, data: state, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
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
      const previous = await readImportProgress(db);
      if (importRunningHere || (previous?.running && !previous.interrupted)) {
        res.status(409).json({
          success: false,
          error: { code: 'IMPORT_RUNNING', message: 'Another import is still running. Wait until it is finished.', httpStatus: 409 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      importRunningHere = true;
      await beginImportProgress(db, format);
      let lastWritten = 0;
      // Progress writes are chained so a late one cannot land after the
      // finish write and mark a completed import running again.
      let progressWrites: Promise<void> = Promise.resolve();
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
                // Stored progress, throttled: every 5 items and at the end is
                // plenty for a status poll and keeps writes off the hot path.
                onProgress: (done, total) => {
                  if (done - lastWritten >= 5 || done >= total) {
                    lastWritten = done;
                    progressWrites = progressWrites.then(() => updateImportProgress(db, done, total)).catch(() => undefined);
                  }
                },
              });
        await progressWrites;
        await finishImportProgress(db, report);
      } catch (err) {
        await progressWrites;
        await failImportProgress(db, 'The import stopped because of an error on the server.').catch(() => undefined);
        throw err;
      } finally {
        importRunningHere = false;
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
  router.put('/maintenance', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { enabled?: unknown; message?: unknown; allowedIps?: unknown; durationMinutes?: unknown };
    const minutes = body.durationMinutes;
    if (typeof body.enabled !== 'boolean' || (body.message !== undefined && (typeof body.message !== 'string' || body.message.length > 300)) ||
      (minutes !== undefined && (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes * 60_000 > MAX_MAINTENANCE_MS))) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send { enabled: boolean, message?: string, allowedIps?: string[], durationMinutes?: 1 to 10080 }.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    let allowedIps: string[] | undefined;
    if (body.allowedIps !== undefined) {
      const checked = validateAllowedIps(body.allowedIps);
      if (!checked.ok) {
        res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: checked.message, httpStatus: 422 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      allowedIps = checked.ips;
    }
    const state = setMaintenance(getBaseDir(), body.enabled, body.message, Date.now, minutes === undefined ? undefined : Date.now() + minutes * 60_000, allowedIps);
    resetMaintenanceCache();
    await audit(req, 'maintenance.updated', 'maintenance', null, { enabled: body.enabled });
    res.status(200).json({ success: true, data: state, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /** PUT /api/v1/tools/maintenance/schedule — plan a window; DELETE cancels the plan. */
  router.put('/maintenance/schedule', requirePermission('settings:manage'), (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { startsAt?: unknown; endsAt?: unknown; message?: unknown };
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (typeof body.startsAt !== 'string' || typeof body.endsAt !== 'string' || (body.message !== undefined && typeof body.message !== 'string')) {
      res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send { startsAt, endsAt, message? } with dates and times.', httpStatus: 422 }, meta });
      return;
    }
    try {
      const state = setMaintenanceSchedule(getBaseDir(), { startsAt: body.startsAt, endsAt: body.endsAt, message: body.message });
      resetMaintenanceCache();
      res.status(200).json({ success: true, data: state, meta });
    } catch (err) {
      if (err instanceof MaintenanceScheduleError) {
        res.status(422).json({ success: false, error: { code: err.code, message: err.message, httpStatus: 422 }, meta });
        return;
      }
      throw err;
    }
  });
  router.delete('/maintenance/schedule', requirePermission('settings:manage'), (_req: Request, res: Response) => {
    const state = clearMaintenanceSchedule(getBaseDir());
    resetMaintenanceCache();
    res.status(200).json({ success: true, data: state, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/tools/legal-templates — insert the starter privacy, terms and
   * returns texts as draft pages (task 199). Drafts only: nothing is published
   * by itself, and a page with the same address is skipped, never overwritten.
   */
  router.post('/legal-templates', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const result = await insertLegalTemplates(getDatabase(getDbPath()).db, req.userSession!.user.id);
    await audit(req, 'legal_templates.inserted', 'page', null, {
      added: result.added.map((a) => a.slug),
      skipped: result.skipped,
    });
    res.status(200).json({ success: true, data: result, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/tools/diagnostics/bundle — the support bundle as a download:
   * versions, setting names, health and ops state, secrets scrubbed, no paths.
   */
  router.get('/diagnostics/bundle', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { buildDiagnosticsBundle, getSecurityChecks } = await import('../services/system/diagnostics.js');
      const { evaluateSiteHealth } = await import('../services/system/site-health.js');
      const { getHealthReport, checkForUpdate } = await import('../services/system/system-info.js');
      const { isDiskless, getCapabilities } = await import('../services/system/hosting.js');
      const db = getDatabase(getDbPath()).db;
      const report = await getHealthReport(db);
      const backups = listDatabaseBackups(getBackupsDir(getBaseDir()));
      const maintenance = getMaintenanceState(getBaseDir());
      const pause = getJobsPauseState(getBaseDir());
      const stats = await getJobStats(db).catch(() => null);
      const retention = await previewAuditRetention(db).catch(() => null);
      const checks = evaluateSiteHealth({
        env: process.env,
        nodeVersion: process.version,
        diskless: isDiskless(),
        emailConfigured: isEmailConfigured(),
        jobs: report.jobs,
        lastBackupAt: backups.map((b) => b.createdAt).sort().pop() ?? null,
        backupsAvailable: getCapabilities(process.env).localBackups.available,
        updateAvailable: Boolean(((await checkForUpdate().catch(() => null)) as { updateAvailable?: boolean } | null)?.updateAvailable),
        maintenance: { active: maintenance.active, since: maintenance.since ?? null, scheduledStartsAt: maintenance.scheduled?.startsAt ?? null },
        jobsPaused: pause,
      });
      const text = buildDiagnosticsBundle({
        version: getMayoVersion(),
        checks: [...checks.map((c) => ({ name: `site-health ${c.id}`, status: c.status, detail: c.message })), ...getSecurityChecks(getBaseDir())],
        extraLines: [
          `maintenance: ${maintenance.active ? 'on' : 'off'}${maintenance.scheduled ? `, planned ${maintenance.scheduled.startsAt} to ${maintenance.scheduled.endsAt}` : ''}`,
          `jobs: ${pause.paused ? `paused since ${pause.since ? new Date(pause.since).toISOString() : 'unknown'}` : 'running'}${stats ? `, pending ${stats.byStatus.pending}, failed ${stats.byStatus.failed}, dead ${stats.byStatus.dead}` : ''}`,
          `backups: ${backups.length} kept${backups.length ? `, newest ${backups.map((b) => b.createdAt).sort().pop()}` : ''}`,
          ...(retention ? [`audit log: ${retention.total} entries, kept ${retention.days === 0 ? 'forever' : `${retention.days} days`} (${retention.source})`] : []),
        ],
      });
      res.set({ 'Content-Disposition': 'attachment; filename="mayo-diagnostics.txt"', 'Cache-Control': 'no-store' });
      res.status(200).type('text/plain; charset=utf-8').send(text + '\n');
    } catch (err) {
      next(err);
    }
  });

  /** GET /api/v1/tools/audit-retention — preview; POST .../run purges now. */
  router.get('/audit-retention', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await previewAuditRetention(getDatabase(getDbPath()).db);
      res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });
  router.post('/audit-retention/run', requirePermission('settings:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await runAuditRetentionCounted(getDatabase(getDbPath()).db);
      res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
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
      const { getCapabilities, getHostingChecks, effectiveHostingEnv } = await import('../services/system/hosting.js');
      const { getMfaRequiredRoles } = await import('../services/auth/mfa-policy.js');
      const { refreshServerSettings } = await import('../services/system/server-settings.js');
      const twoFactorOn = (await getMfaRequiredRoles(getDatabase(getDbPath()).db)).length > 0;
      // Judge what is in use, including values saved in Admin → Settings, not only the host environment.
      await refreshServerSettings(true);
      const env = effectiveHostingEnv(process.env, getEnvConfig() as unknown as Record<string, unknown>);
      res.status(200).json({
        success: true,
        data: { capabilities: getCapabilities(env, { supervised: canActOnUpdates() }), checks: getHostingChecks(env, { twoFactorOn }) },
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
      const { isDiskless, getCapabilities, effectiveHostingEnv } = await import('../services/system/hosting.js');
      const { refreshServerSettings } = await import('../services/system/server-settings.js');
      const { isEmailConfigured } = await import('../services/email/mailer.js');
      const t0 = Date.now();
      const report = await getHealthReport(getDatabase(getDbPath()).db);
      const database = { ok: report.database === 'ok', latencyMs: Date.now() - t0 };
      const backups = listDatabaseBackups(getBackupsDir(getBaseDir()));
      const { scheduledChangeHealth } = await import('../services/content/content-lifecycle.js');
      const scheduledChanges = await scheduledChangeHealth(getDatabase(getDbPath()).db).catch(() => undefined);
      const update = await checkForUpdate().catch(() => null);
      await refreshServerSettings(true);
      const env = effectiveHostingEnv(process.env, getEnvConfig() as unknown as Record<string, unknown>);
      const jobStats = await getJobStats(getDatabase(getDbPath()).db).catch(() => null);
      const ops = await readOpsSettings(getDatabase(getDbPath()).db).catch(() => null);
      const { getJobStats: jobStatsForHealth } = await import('../services/jobs/job-queue.js');
      const stuck = await jobStatsForHealth(getDatabase(getDbPath()).db).then((st) => st.stuckRunning).catch(() => 0);
      const retention = await readOpsRetention(getDatabase(getDbPath()).db);
      const cron = await cronStatus(process.env.CRON_SECRET);
      const checks = evaluateSiteHealth({
        env: process.env,
        backupAgeAlertDays: retention.backupAgeAlertDays,
        // Only judge the scheduler where one is expected: a diskless host, a
        // configured cron secret, or a cron call that has happened before.
        ...(isDiskless() || cron.secretConfigured || cron.cron.status !== 'never' ? { cron: cron.cron } : {}),
        database,
        nodeVersion: process.version,
        diskless: isDiskless(env),
        emailConfigured: isEmailConfigured(),
        jobs: report.jobs ? { ...report.jobs, stuck } : report.jobs,
        lastBackupAt: backups.map((b) => b.createdAt).sort().pop() ?? null,
        backupsAvailable: getCapabilities(env).localBackups.available,
        updateAvailable: Boolean((update as { updateAvailable?: boolean } | null)?.updateAvailable),
        scheduledChanges,
        backupIntervalHours: ops?.backupIntervalHours,
        disk: measureStorageUsage(getBaseDir(), { uploadsDir: getUploadsDir(getBaseDir()) }).disk,
        maintenance: (() => { const m = getMaintenanceState(getBaseDir()); return { active: m.active, since: m.since ?? null, scheduledStartsAt: m.scheduled?.startsAt ?? null }; })(),
        jobsPaused: getJobsPauseState(getBaseDir()),
      });
      res.status(200).json({ success: true, data: { checks, ...summarizeSiteHealth(checks) }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  /** GET /api/v1/tools/storage: disk used by uploads/backups/database/themes/plugins (counts only). */
  router.get('/storage', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    // WithDatabase: on PostgreSQL/MySQL the database has no local file, so its
    // server-reported size is what keeps the database section from reading 0.
    const usage = await measureStorageUsageWithDatabase(getBaseDir(), getDatabase(getDbPath()), { uploadsDir: getUploadsDir(getBaseDir()) });
    res.status(200).json({
      success: true,
      data: { usage },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** GET /api/v1/tools/backups/destination: where backups go and whether the schedule keeps up. */
  router.get(
    '/backups/destination',
    requirePermission('settings:manage'),
    backupOwnerOnly,
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const ops = await readOpsSettings(getDatabase(getDbPath()).db);
        const destination = backupDestinationHealth(ops, { backupsDir: getBackupsDir(getBaseDir()) });
        res.status(200).json({
          success: true,
          data: { destination },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/backups', requirePermission('settings:manage'), (req: Request, res: Response) => {
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { items, pagination } = paginate(listDatabaseBackups(getBackupsDir(getBaseDir())), params);
    setPaginationLinks(req, res, pagination);
    res.status(200).json({
      success: true,
      data: { items, summary: backupSummary(getBackupsDir(getBaseDir())) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination },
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
        const ops = await readOpsSettings(conn.db).catch(() => null);
        if (rawMax !== undefined && (typeof rawMax !== 'number' || !Number.isInteger(rawMax) || rawMax < 3 || rawMax > 1000)) {
          res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'maxRetained must be a whole number from 3 to 1000.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
          return;
        }
        if (rawMax !== undefined && req.userSession?.user.roleId !== 'super-admin') {
          res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: 'Only a super-admin may set how many backups are kept.', httpStatus: 403 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
          return;
        }
        const maxRetained = typeof rawMax === 'number' ? rawMax : (ops?.backupRetentionCount ?? 10);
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
   * POST /api/v1/tools/backups/prune { keepCount?, olderThanDays?, dryRun? }
   * Super-admin like delete. Dry-run unless dryRun is exactly false, so a
   * preview can never delete. Safety and update-snapshot backups are protected.
   */
  router.post('/backups/prune', requirePermission('settings:manage'), backupOwnerOnly, (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    const parsed = z
      .object({
        keepCount: z.number().int().min(1).max(1000).optional(),
        olderThanDays: z.number().int().min(0).max(3650).optional(),
        dryRun: z.boolean().optional(),
      })
      .strict()
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'keepCount must be 1-1000 and olderThanDays 0-3650.', httpStatus: 400 },
        meta,
      });
      return;
    }
    const result = pruneBackups(getBackupsDir(getBaseDir()), {
      keepCount: parsed.data.keepCount ?? 10,
      olderThanDays: parsed.data.olderThanDays,
      dryRun: parsed.data.dryRun !== false,
    });
    res.status(200).json({ success: true, data: result, meta });
  });

  /** GET /api/v1/tools/cache: page-cache counts for this server (no page addresses). */
  router.get('/cache', requirePermission('settings:manage'), (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      data: { cache: publicRouteCache.stats() },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/tools/cache/purge { paths?, tags? }: neither clears every
   * cached page (and tells other servers through the shared version); paths
   * clears only those pages; tags clears only copies carrying one of those
   * Cache-Tags (task 122, e.g. `post:hello`, `type:post`). Audited as
   * cache.purged (field names only).
   */
  router.post('/cache/purge', requirePermission('settings:manage'), (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    const parsed = z
      .object({
        paths: z
          .array(z.string().trim().min(1).max(2000).regex(/^(\/|xml:)/, 'A path must start with / (or xml: for feeds).'))
          .min(1)
          .max(100)
          .optional(),
        // A tag is one Cache-Tag value: no spaces or commas (the header's separators).
        tags: z.array(z.string().trim().min(1).max(200).regex(/^[^\s,]+$/, 'A tag is one word, like post:hello.')).min(1).max(100).optional(),
      })
      .strict()
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'paths must be 1-100 page paths starting with /; tags must be 1-100 Cache-Tags like post:hello.',
          httpStatus: 400,
        },
        meta,
      });
      return;
    }
    const { paths, tags } = parsed.data;
    const dropped =
      paths || tags
        ? (paths ? publicRouteCache.invalidatePaths(paths) : 0) + (tags ? publicRouteCache.invalidateTags(tags) : 0)
        : publicRouteCache.invalidateAll();
    const scope = paths && tags ? 'paths+tags' : paths ? 'paths' : tags ? 'tags' : 'all';
    res.status(200).json({
      success: true,
      data: { dropped, scope, cache: publicRouteCache.stats() },
      meta,
    });
  });

  /**
   * GET /api/v1/tools/backups/:fileName/download
   */
  router.get(
    '/backups/:fileName/download',
    requirePermission('settings:manage'),
    // A backup holds every password hash and secret, and restoring rolls back role changes: super-admin only.
    backupOwnerOnly,
    async (req: Request, res: Response, next: NextFunction) => {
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
   * POST /api/v1/tools/backups/:fileName/verify  (restore drill: checks the
   * backup can be restored, changes nothing; super-admin like restore)
   */
  router.post(
    '/backups/:fileName/verify',
    requirePermission('settings:manage'),
    backupOwnerOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileName = String(req.params.fileName ?? '');
        const report = await verifyBackupFile(getDatabase(getDbPath()), { fileName, backupsDir: getBackupsDir(getBaseDir()) });
        await recordAudit(getDatabase(getDbPath()).db, {
          actorId: req.userSession!.user.id,
          action: 'backup.verified',
          targetType: 'backup',
          targetId: fileName,
          details: { format: report.format, tables: Object.keys(report.tables).length },
        });
        res.status(200).json({
          success: true,
          data: { verified: true, report },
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
    async (req: Request, res: Response, next: NextFunction) => {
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
    if (type !== undefined && !isValidJobType(type)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown job type filter: a type is letters, digits, ":", ".", "_" or "-", starting with a letter or digit (max 200).', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const params = pageParams(req.query as Record<string, unknown>, { limit: 50 });
    if (!params) { res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'page and limit must be positive whole numbers.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } }); return; }
    const { page, limit } = params;
    const queue = typeof req.query.queue === 'string' ? req.query.queue : undefined;
    if (queue !== undefined && !isValidJobQueue(queue)) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Unknown job queue filter.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const dueRaw = typeof req.query.due === 'string' ? req.query.due : undefined;
    if (dueRaw !== undefined && !['overdue', 'upcoming'].includes(dueRaw)) {
      sendListQueryError(res, [{ path: 'due', message: 'due must be overdue or upcoming.' }]);
      return;
    }
    const sort = parseSort(res, req.query.sort, ['createdAt', 'runAt', 'attempts', 'type']);
    if (sort === null) return;
    const fields = parseFields(res, req.query.fields, JOB_FIELDS);
    if (fields === null) return;
    const search = parseSearch(req.query.search);
    const all = await listJobs(db, { status, type, queue, due: dueRaw as 'overdue' | 'upcoming' | undefined, search, sort: sort ? { field: sort.field as JobSortField, direction: sort.direction } : undefined, limit: 200 });
    const total = all.length;
    const items = applyFields(all.slice((page - 1) * limit, page * limit) as unknown as Array<Record<string, unknown>>, fields ?? undefined);
    const pagination = { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination },
    });
  });

  /** GET /api/v1/tools/jobs/recurring: core maintenance jobs and when each next runs. */
  router.get('/jobs/recurring', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.status(200).json({
      success: true,
      data: { items: await getRecurringJobOverview(db), paused: getJobsPauseState(getBaseDir()).paused },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/tools/jobs/recurring/:type/run: bring one core maintenance
   * job forward to now (allowlist only; audited as jobs.recurring_run).
   */
  router.post('/jobs/recurring/:type/run', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    const { db } = getDatabase(getDbPath());
    const result = await runRecurringJobNow(db, String(req.params.type ?? ''));
    if (result.outcome === 'unknown-type') {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'That is not a core maintenance job that can be run now.', httpStatus: 400 },
        meta,
      });
      return;
    }
    if (result.outcome === 'already-running') {
      res.status(409).json({
        success: false,
        error: { code: 'JOB_RUNNING', message: 'That job is running now.', httpStatus: 409 },
        meta,
      });
      return;
    }
    res.status(202).json({ success: true, data: result, meta });
  });

  /**
   * POST /api/v1/tools/jobs/recover-stale: hand stuck (cut-off) running jobs
   * back to the queue now instead of waiting for the next worker pass.
   */
  router.post('/jobs/recover-stale', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const raw = await recoverStaleJobs(db);
    const result = { recovered: raw.recovered - raw.dead, dead: raw.dead };
    await recordAudit(db, {
      actorId: req.userSession?.user.id ?? null,
      action: 'jobs.recovered_stale',
      targetType: 'jobs',
      targetId: null,
      details: { recovered: result.recovered, dead: result.dead },
    });
    res.status(200).json({
      success: true,
      data: result,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** GET /api/v1/tools/cron — when scheduled work last ran (cron address and built-in worker). */
  router.get('/cron', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      data: await cronStatus(process.env.CRON_SECRET),
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** GET /api/v1/tools/jobs/history-retention — saved choice + what a clean-up would delete. */
  router.get('/jobs/history-retention', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.status(200).json({
      success: true,
      data: await previewJobHistory(db),
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** POST /api/v1/tools/jobs/history-retention/run — delete finished jobs past the saved choice now. */
  router.post('/jobs/history-retention/run', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const result = await pruneJobHistory(db);
    res.status(200).json({
      success: true,
      data: result,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PATCH /api/v1/tools/jobs/:id  { runAt?, maxAttempts? }
   * Reschedules a waiting job; running/completed/dead jobs refuse.
   */
  router.patch('/jobs/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const unknown = Object.keys(body).filter((k) => k !== 'runAt' && k !== 'maxAttempts');
    if (unknown.length > 0) {
      sendListQueryError(res, [{ path: unknown[0]!, message: `Unknown field '${unknown[0]}'. Use runAt or maxAttempts.` }]);
      return;
    }
    if (body.runAt !== undefined && typeof body.runAt !== 'string') {
      sendListQueryError(res, [{ path: 'runAt', message: 'runAt must be a date/time string.' }]);
      return;
    }
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    try {
      const { db } = getDatabase(getDbPath());
      const job = await rescheduleJob(db, String(req.params.id ?? ''), {
        runAt: body.runAt as string | undefined,
        maxAttempts: body.maxAttempts as number | undefined,
      });
      if (job === null) {
        res.status(404).json({ success: false, error: { code: 'JOB_NOT_FOUND', message: 'Background job not found.', httpStatus: 404 }, meta });
        return;
      }
      if (job === 'running') {
        res.status(409).json({ success: false, error: { code: 'JOB_RUNNING', message: 'This job is running now and cannot be rescheduled.', httpStatus: 409 }, meta });
        return;
      }
      if (job === 'not_reschedulable') {
        res.status(409).json({ success: false, error: { code: 'JOB_NOT_RESCHEDULABLE', message: 'Only a waiting or failed job can be rescheduled. Retry a dead job instead.', httpStatus: 409 }, meta });
        return;
      }
      await recordAudit(db, {
        actorId: req.userSession!.user.id,
        action: 'job.rescheduled',
        targetType: 'job',
        targetId: job.id,
        details: { runAt: job.runAt, maxAttempts: job.maxAttempts },
      });
      res.status(200).json({ success: true, data: { job }, meta });
    } catch (err) {
      if (err instanceof JobValidationError) {
        sendListQueryError(res, [{ path: 'runAt', message: err.message }]);
        return;
      }
      throw err;
    }
  });

  /**
   * POST /api/v1/tools/jobs/pause — hold automatic jobs (worker + cron);
   * an explicit run-now below still runs them. Body: { paused, reason? }.
   */
  router.post('/jobs/pause', requirePermission('settings:manage'), (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { paused?: unknown; reason?: unknown };
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (typeof body.paused !== 'boolean' || (body.reason !== undefined && typeof body.reason !== 'string')) {
      res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send { paused: boolean, reason?: string }.', httpStatus: 422 }, meta });
      return;
    }
    const data = setJobsPaused(getBaseDir(), body.paused, body.reason);
    res.status(200).json({ success: true, data, meta });
  });

  /** GET /api/v1/tools/jobs/failures?days=1..90 — failures grouped by type, errors scrubbed. */
  router.get('/jobs/failures', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const raw = typeof req.query.days === 'string' ? req.query.days : undefined;
    const days = raw === undefined ? 7 : Number(raw);
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'days must be a whole number from 1 to 90.', httpStatus: 422 }, meta });
      return;
    }
    const items = await getJobFailureSummary(getDatabase(getDbPath()).db, { days });
    res.status(200).json({ success: true, data: { days, items }, meta });
  });

  /** GET /api/v1/tools/jobs/recurring — built-in schedules: next due, last finished, overdue. */
  router.get('/jobs/recurring', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const items = await getRecurringJobOverview(getDatabase(getDbPath()).db);
    res.status(200).json({
      success: true,
      data: { items, paused: getJobsPauseState(getBaseDir()).paused },
    });
  });

  /**
   * GET /api/v1/tools/jobs/paused-types  (kinds of job the automatic worker skips)
   */
  router.get('/jobs/paused-types', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const state = getPausedJobTypes(getBaseDir());
    res.status(200).json({
      success: true,
      data: { types: state.types, corrupt: state.corrupt },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/tools/jobs/paused-types  { type, reason? }
   * Pauses one kind of job for the automatic worker; running waiting jobs by
   * hand still runs them.
   */
  router.post('/jobs/paused-types', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { type?: unknown; reason?: unknown };
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    try {
      const state = pauseJobType(
        getBaseDir(),
        typeof body.type === 'string' ? body.type : '',
        typeof body.reason === 'string' ? body.reason : ''
      );
      res.status(200).json({ success: true, data: { types: state.types, corrupt: false }, meta });
    } catch (err) {
      res.status(422).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? err.message : 'That job type cannot be paused.', httpStatus: 422 },
        meta,
      });
    }
  });

  /**
   * DELETE /api/v1/tools/jobs/paused-types/:type  (resume one kind of job)
   */
  router.delete('/jobs/paused-types/:type', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const resumed = resumeJobType(getBaseDir(), String(req.params.type ?? ''));
    const state = getPausedJobTypes(getBaseDir());
    res.status(200).json({
      success: true,
      data: { resumed, types: state.types, corrupt: state.corrupt },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/tools/jobs/process
   */
  router.post(
    '/jobs/process',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = z.object({
        limit: z.number().int().min(1).max(100).optional(),
        maxJobs: z.number().int().min(1).max(200).optional(),
        concurrency: z.number().int().min(1).max(8).optional(),
        types: z.array(z.string().refine(isValidJobType, 'Unknown job type shape.')).min(1).max(20).optional(),
      }).strict().safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Use limit 1-100, concurrency 1-8 and types as job type names.', details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const processed = await drainJobQueue(db, parsed.data.limit ?? parsed.data.maxJobs ?? 20, { concurrency: parsed.data.concurrency, types: parsed.data.types });
        await audit(req, 'jobs.processed', 'job', null, { processed });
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
   * POST /api/v1/tools/jobs/retry-bulk  { ids: string[] }  (selected failed/gave-up jobs, max 100)
   */
  router.post('/jobs/retry-bulk', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({ ids: z.array(z.string().trim().min(1).max(200)).min(1).max(100) }).strict().safeParse(req.body ?? {});
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Give ids: a list of 1 to 100 job ids to retry.', httpStatus: 400 },
        meta,
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const result = await retryJobsByIds(db, parsed.data.ids);
    await recordAudit(db, {
      actorId: req.userSession!.user.id,
      action: 'jobs.retried_selected',
      targetType: 'job',
      targetId: null,
      details: { retried: result.retried.length, skipped: result.skipped.length, notFound: result.notFound.length },
    });
    res.status(200).json({ success: true, data: result, meta });
  });

  /**
   * POST /api/v1/tools/jobs/:id/retry
   */
  router.post('/jobs/:id/retry', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (rejectNonEmptyBody(req, res)) return;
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
    await audit(req, 'jobs.retried', 'job', job.id, { type: job.type });
    res.status(200).json({
      success: true,
      data: { job },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/tools/jobs/retry-failed  (failed + dead back to pending, optional ?type=, capped)
   */
  router.post('/jobs/retry-failed', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const type = typeof req.query.type === 'string' && req.query.type ? req.query.type : undefined;
    if (type !== undefined && type.length > 200) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Unknown job type filter.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const result = await retryFailedJobs(db, { type });
    await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: 'jobs.retried_bulk', targetType: 'jobs', targetId: null, details: { type: type ?? null, retried: result.retried } });
    res.status(200).json({ success: true, data: result, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * DELETE /api/v1/tools/jobs/:id  (cancels a pending/failed job, deletes a dead/completed one)
   */
  router.delete('/jobs/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (refuseUnexpectedInput(req, res)) return;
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
    await audit(req, 'jobs.deleted', 'job', String(req.params.id ?? ''), {});
    res.status(200).json({ success: true, data: { deleted: true }, meta });
  });

  /**
   * GET /api/v1/tools/jobs/stats  (whole-queue counts; the list above is capped)
   */
  router.get('/jobs/stats', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const stats = await getJobStats(db);
    const retry = await readRetrySettings(db);
    res.status(200).json({
      success: true,
      data: { stats: { ...stats, paused: getJobsPauseState(getBaseDir()).paused }, retryPolicy: { ...retry, registeredPolicies: listJobRetryPolicies() } },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/tools/jobs/:id  (one job for the inspector; secret-looking payload values redacted)
   */
  router.get('/jobs/:id', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    // The scheduler registry list lives at /jobs/scheduled, registered below.
    if (req.params.id === 'scheduled') return next();
    const { db } = getDatabase(getDbPath());
    const job = await getJob(db, String(req.params.id ?? ''));
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (!job) {
      res.status(404).json({ success: false, error: { code: 'JOB_NOT_FOUND', message: 'Background job not found.', httpStatus: 404 }, meta });
      return;
    }
    if (answerNotModified(req, res, job)) return;
    res.status(200).json({ success: true, data: { job }, meta });
  });

  /**
   * GET /api/v1/tools/diagnostics  (support bundle, task 164: versions, setting names,
   * security checks and job counts; secret values never included, every line scrubbed)
   */
  router.get('/diagnostics', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { buildDiagnosticsBundle, getSecurityChecks } = await import('../services/system/diagnostics.js');
    const checks = getSecurityChecks(getBaseDir());
    const { db } = getDatabase(getDbPath());
    let jobs: Awaited<ReturnType<typeof getJobStats>> | null = null;
    try {
      jobs = await getJobStats(db);
      checks.push({ name: 'database', status: 'ok', detail: 'database answered' });
      if (jobs.oldestPendingAlert) {
        checks.push({
          name: 'background jobs',
          status: 'warn',
          detail: `oldest waiting job is ${jobs.oldestDuePendingAgeSeconds ?? jobs.oldestPendingAgeSeconds} seconds old (warning after ${jobs.alertThresholdMinutes} minutes)`,
        });
      } else {
        checks.push({ name: 'background jobs', status: 'ok', detail: `${jobs.byStatus.pending} waiting, ${jobs.byStatus.dead} gave up` });
      }
    } catch {
      checks.push({ name: 'database', status: 'fail', detail: 'database did not answer' });
    }
    const version = getMayoVersion();
    res.set('Cache-Control', 'no-store').status(200).json({
      success: true,
      data: { version, checks, jobs, bundle: buildDiagnosticsBundle({ version, checks }) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });


  /**
   * POST /api/v1/tools/jobs/:id/cancel  (pending/failed only; finished jobs are history)
   */
  router.post('/jobs/:id/cancel', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (rejectNonEmptyBody(req, res)) return;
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
    await audit(req, 'jobs.cancelled', 'job', String(req.params.id ?? ''), {});
    res.status(200).json({ success: true, data: { cancelled: true }, meta });
  });

  /**
   * POST /api/v1/tools/jobs/purge-completed  (optional ?olderThanDays=1..365, default 7)
   */
  router.post('/jobs/purge-completed', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (rejectNonEmptyBody(req, res)) return;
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
    await audit(req, 'jobs.purged', 'job', null, { kind: 'completed', purged, olderThanDays: days });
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
    if (rejectNonEmptyBody(req, res)) return;
    const { db } = getDatabase(getDbPath());
    const type = typeof req.query.type === 'string' ? req.query.type : undefined;
    if (type !== undefined && !isValidJobType(type)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown job type filter.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const purged = await purgeDeadJobs(db, type);
    await audit(req, 'jobs.purged', 'job', null, { kind: 'dead', purged, ...(type ? { type } : {}) });
    res.status(200).json({
      success: true,
      data: { purged },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
