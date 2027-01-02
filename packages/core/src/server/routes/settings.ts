/**
 * @module routes/settings.ts
 * @description White-label branding & global site settings API (/api/v1/settings).
 *
 * Related: TASK-204, Rule 2
 */

import { parseRevisionsPerPost } from '../services/content/revision-service.js';
import { parseTrashRetentionDays } from '../services/content/scheduler.js';
import { parseEmbedsClickToLoad } from '../services/content/embeds.js';
import { parseWebhookAutoDisableAfter } from '../services/webhooks/webhook-service.js';
import { parseAiMonthlyBudgetTokens } from '../services/ai/ai-budget.js';
import { parseBackupAgeAlertDays, parseJobHistoryRetentionDays } from '../services/system/ops-retention.js';
import { parseJobStaleMinutes, parseJobWorkerConcurrency } from '../services/jobs/worker-settings.js';
import { parseJobDeadNoticeHours, parseJobDefaultMaxAttempts, parseJobRetryBackoffCapSeconds } from '../services/jobs/retry-settings.js';
import { resetIndexingCache } from '../services/content/search-visibility.js';
import { parseBlockedAiCrawlers } from '../../shared/seo.js';
import { parsePublicCacheSMaxAge, resetPublicCacheSettingsCache } from '../services/cache/public-cache-settings.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { recordAudit, parseAuditRetentionDays } from '../services/audit/audit-log-service.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execRun, execTransaction } from '../db/async-adapter.js';
import { siteSettings } from '../db/schema.js';
import { optionalAuth, requirePermission, requireSuperAdminOrPermission } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { pageParams, paginate, sendError, sendOk, setPaginationLinks } from '../http/respond.js';
import { answerNotModified, ifMatchOk } from '../http/etag.js';
import { ToolError } from '../services/ai/tool-registry.js';
import { listServerSettings, saveServerSettings, testServerSettings } from '../services/system/server-settings.js';
import { exportSettings, getSettingsHistoryDiff, importSettings, listSettingsHistory, previewSettingsImport, resetSettings, revertSettings, pruneSettingsHistory } from '../services/system/settings-transfer.js';

import { parseSettingsHistoryKeep } from '../services/system/settings-history-keep.js';
import { UpdateSettingsSchema } from '../services/system/site-settings-schema.js';
import { readOpsSettings } from '../services/system/ops-settings.js';
import { isCategoryTerm } from '../services/content/default-category.js';
import { restartRequiredSettings } from '../config/site-config.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { applyPageCacheSettings, opsSettingsFromMap } from '../services/system/ops-settings.js';
import { getLocaleConfig, LOCALE_CODE_RE, setLocaleConfig } from '../services/content/i18n-service.js';
import { getSiteDir } from '../config/paths.js';
import { buildTelemetryPayload, getTelemetryState, setTelemetryEnabled } from '../services/system/telemetry.js';
import { isFontFamilyKey } from '../../shared/fonts.js';
import { isValidTimeZone } from '../../shared/site-date.js';
import { isValidLogoUrl } from '../../shared/logo-url.js';
import { plainValidationMessage } from '../http/validation-message.js';
import { parseHiddenAdminMenus, parseLayoutLockedRoles } from '../../shared/white-label.js';
import { API_VERSION } from '../http/api-version.js';

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

async function readSettingsMap(onlyPublic: boolean): Promise<Record<string, string>> {
  const { db } = getDatabase(getDbPath());
  const rows = onlyPublic
    ? await execAll(db.select().from(siteSettings).where(eq(siteSettings.isPublic, true)))
    : await execAll(db.select().from(siteSettings));

  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return map;
}

export function settingsRouter(): Router {
  const router = Router();

  /** The exact GET answer shape, so its ETag also guards PUT/PATCH via If-Match (task 141). */
  async function currentSettingsData(canManage: boolean) {
    const map = await readSettingsMap(!canManage);

    const hex = (v: string | undefined, fallback: string) => (v && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback);
    const postsPerPage = Number.parseInt(map.posts_per_page ?? '10', 10);
    const data = {
      siteTitle: map.site_title ?? 'mayo',
      siteTagline: map.site_tagline ?? '',
      brandName: map.brand_name ?? map.site_title ?? 'mayo',
      primaryColor: hex(map.primary_color, '#2563eb'),
      logoUrl: isValidLogoUrl(map.logo_url) ? (map.logo_url ?? '') : '',
      faviconUrl: isValidLogoUrl(map.favicon_url) ? (map.favicon_url ?? '') : '',
      footerText: map.footer_text ?? '',
      helpUrl:
        map.help_url && (map.help_url.toLowerCase() === 'off' || /^https:\/\/\S+$/i.test(map.help_url))
          ? map.help_url
          : '',
      fontFamily: isFontFamilyKey(map.font_family) ? map.font_family : 'system',
      adminColor:
        map.admin_color && /^#[0-9a-fA-F]{6}(,#[0-9a-fA-F]{6})?$/.test(map.admin_color) ? map.admin_color : '#111113',
      postsPerPage: Number.isInteger(postsPerPage) && postsPerPage >= 1 && postsPerPage <= 100 ? postsPerPage : 10,
      blogPublic: (map.blog_public ?? 'true') === 'true',
      registrationOpen: (map.registration_open ?? 'false') === 'true',
      commentsEnabled: (map.comments_enabled ?? 'true') === 'true',
      commentModeration: (map.comment_moderation ?? 'true') === 'true',
      revisionsPerPost: parseRevisionsPerPost(map.revisions_per_post),
      mediaQuotaMb: Math.max(0, Number.parseInt(map.media_quota_mb ?? '0', 10) || 0),
      aiCrawlersAllowed: (map.ai_crawlers_allowed ?? 'true') === 'true',
      aiCrawlersBlocked: parseBlockedAiCrawlers(map.ai_crawlers_blocked),
      commentIpRetentionDays: Math.min(3650, Math.max(0, Number.parseInt(map.comment_ip_retention_days ?? '0', 10) || 0)),
      commentSpamRetentionDays: Math.min(3650, Math.max(0, Number.parseInt(map.comment_spam_retention_days ?? '0', 10) || 0)),
      formSubmissionRetentionDays: Math.min(3650, Math.max(0, Number.parseInt(map.form_submission_retention_days ?? '0', 10) || 0)),
      trashRetentionDays: parseTrashRetentionDays(map.trash_retention_days),
      embedsClickToLoad: parseEmbedsClickToLoad(map.embeds_click_to_load),
      webhookAutoDisableAfter: parseWebhookAutoDisableAfter(map.webhook_auto_disable_after),
      aiMonthlyBudgetTokens: parseAiMonthlyBudgetTokens(map.ai_monthly_budget_tokens),
      jobWorkerConcurrency: parseJobWorkerConcurrency(map.job_worker_concurrency),
      jobStaleMinutes: parseJobStaleMinutes(map.job_stale_minutes),
      jobDefaultMaxAttempts: parseJobDefaultMaxAttempts(map.job_default_max_attempts),
      jobRetryBackoffCapSeconds: parseJobRetryBackoffCapSeconds(map.job_retry_backoff_cap_seconds),
      jobDeadNoticeHours: parseJobDeadNoticeHours(map.job_dead_notice_hours),
      settingsHistoryKeep: parseSettingsHistoryKeep(map.settings_history_keep),
      requireAltText: (map.require_alt_text ?? 'false') === 'true',
      ...opsSettingsFromMap(map),
      jobHistoryRetentionDays: parseJobHistoryRetentionDays(map.job_history_retention_days),
      backupAgeAlertDays: parseBackupAgeAlertDays(map.backup_age_alert_days),
      defaultCategoryId: map.default_category_id ?? '',
      sitemapExcludedPostTypes: map.sitemap_excluded_post_types ?? '',
      timezone: (() => { try { new Intl.DateTimeFormat('en', { timeZone: map.timezone ?? 'UTC' }); return map.timezone ?? 'UTC'; } catch { return 'UTC'; } })(),
      dateFormat: map.date_format ?? 'YYYY-MM-DD',
      // White-label (170): the admin menu reads this for every signed-in user;
      // without it here, hidden menus never hid and a full save wiped the list.
      hiddenAdminMenus: parseHiddenAdminMenus(map.hidden_admin_menus).join(','),
      // Client limits (171): non-public, so only settings managers see the list.
      layoutLockedRoles: canManage ? parseLayoutLockedRoles(map.layout_locked_roles).join(',') : '',
      // Non-public: signed-out readers see the default, never the saved value.
      auditRetentionDays: canManage ? parseAuditRetentionDays(map.audit_retention_days) : 365,
    };
    return data;
  }

  /**
   * GET /api/v1/settings
   * Returns public white-label branding settings (or all settings for authorized admins).
   */
  router.get('/', optionalAuth(), async (req: Request, res: Response) => {
    const canManage =
      req.userSession?.user.roleId === 'super-admin' ||
      req.userSession?.user.permissions.includes('settings:manage');
    const data = await currentSettingsData(Boolean(canManage));
    if (answerNotModified(req, res, data)) return;
    res.status(200).json({
      success: true,
      data,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PUT /api/v1/settings
   * Updates white-label branding and global site configuration.
   */
  router.put('/', requirePermission('settings:manage'), (req: Request, res: Response) =>
    saveSettings(req, res, false));

  /**
   * PATCH /api/v1/settings
   * Saves only the fields that are sent (the admin colour button uses it), so a
   * stale copy of the other settings can never overwrite newer values.
   */
  router.patch('/', requirePermission('settings:manage'), (req: Request, res: Response) =>
    saveSettings(req, res, true));

  async function saveSettings(req: Request, res: Response, partial: boolean): Promise<void> {
    const body: unknown = req.body;
    const sentKeys = new Set(body && typeof body === 'object' ? Object.keys(body) : []);
    const parsed = partial
      ? UpdateSettingsSchema.partial().safeParse(body)
      : UpdateSettingsSchema.safeParse(body);
    if (!parsed.success || (partial && sentKeys.size === 0)) {
      res.status(422).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.success ? 'Invalid settings payload.' : plainValidationMessage(parsed.error.issues, 'Invalid settings payload.'),
          details: parsed.success ? [] : parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 422,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    // If-Match (task 141): a stale settings copy must not overwrite newer values.
    if (req.header('if-match') && !ifMatchOk(req, res, await currentSettingsData(true), 'settings')) return;
    const { db } = getDatabase(getDbPath());
    const defaultCategoryId = (parsed.data as { defaultCategoryId?: string }).defaultCategoryId;
    if (defaultCategoryId && !(await isCategoryTerm(db, defaultCategoryId))) {
      res.status(422).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Default category must be an existing category.', details: [{ path: 'defaultCategoryId', message: 'Pick an existing category.' }], httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Backups kept (task H3): a lower count deletes older backups on the next backup, so only a
    // super-admin may change it, the same rule as POST /tools/backups { maxRetained }.
    const newRetention = (parsed.data as { backupRetentionCount?: number }).backupRetentionCount;
    if (newRetention !== undefined && sentKeys.has('backupRetentionCount') && req.userSession?.user.roleId !== 'super-admin') {
      const current = (await readOpsSettings(db)).backupRetentionCount;
      if (newRetention !== current) {
        res.status(403).json({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: 'Only a super-admin may change how many backups are kept.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }
    const nowIso = new Date().toISOString();
    // PATCH: keep only what was sent (zod fills defaults such as '' for missing fields).
    const data: Partial<z.infer<typeof UpdateSettingsSchema>> = partial
      ? Object.fromEntries(Object.entries(parsed.data).filter(([key]) => sentKeys.has(key)))
      : parsed.data;

    const pairs: Array<[string, string, boolean]> = [];
    if (data.siteTitle !== undefined) pairs.push(['site_title', data.siteTitle, true]);
    if (data.siteTagline !== undefined) pairs.push(['site_tagline', data.siteTagline, true]);
    if (data.brandName !== undefined) pairs.push(['brand_name', data.brandName, true]);
    if (data.primaryColor !== undefined) pairs.push(['primary_color', data.primaryColor, true]);
    if (data.logoUrl !== undefined) pairs.push(['logo_url', data.logoUrl, true]);
    if (data.faviconUrl !== undefined) pairs.push(['favicon_url', data.faviconUrl, true]);
    if (data.footerText !== undefined) pairs.push(['footer_text', data.footerText, true]);
    if (data.helpUrl !== undefined) pairs.push(['help_url', data.helpUrl, true]);
    if (data.fontFamily !== undefined) pairs.push(['font_family', data.fontFamily, true]);
    // Public because the sign-in page (before login) uses it too.
    if (data.adminColor !== undefined) pairs.push(['admin_color', data.adminColor, true]);
    if (data.postsPerPage !== undefined) pairs.push(['posts_per_page', String(data.postsPerPage), true]);
    if (data.blogPublic !== undefined) pairs.push(['blog_public', String(data.blogPublic), true]);
    if (data.registrationOpen !== undefined) pairs.push(['registration_open', String(data.registrationOpen), true]);
    if (data.commentsEnabled !== undefined) pairs.push(['comments_enabled', String(data.commentsEnabled), true]);
    if (data.commentModeration !== undefined) pairs.push(['comment_moderation', String(data.commentModeration), false]);
    if (data.revisionsPerPost !== undefined) pairs.push(['revisions_per_post', String(data.revisionsPerPost), false]);
    if (data.mediaQuotaMb !== undefined) pairs.push(['media_quota_mb', String(data.mediaQuotaMb), false]);
    if (data.aiCrawlersAllowed !== undefined) pairs.push(['ai_crawlers_allowed', String(data.aiCrawlersAllowed), false]);
    if (data.formSubmissionRetentionDays !== undefined) pairs.push(['form_submission_retention_days', String(data.formSubmissionRetentionDays), false]);
    if (data.aiCrawlersBlocked !== undefined) pairs.push(['ai_crawlers_blocked', parseBlockedAiCrawlers(data.aiCrawlersBlocked).join(','), false]);
    if (data.commentIpRetentionDays !== undefined) pairs.push(['comment_ip_retention_days', String(data.commentIpRetentionDays), false]);
    if (data.commentSpamRetentionDays !== undefined) pairs.push(['comment_spam_retention_days', String(data.commentSpamRetentionDays), false]);
    if (data.trashRetentionDays !== undefined) pairs.push(['trash_retention_days', String(data.trashRetentionDays), false]);
    if (data.embedsClickToLoad !== undefined) pairs.push(['embeds_click_to_load', String(data.embedsClickToLoad), true]);
    if (data.webhookAutoDisableAfter !== undefined) pairs.push(['webhook_auto_disable_after', String(data.webhookAutoDisableAfter), false]);
    if (data.aiMonthlyBudgetTokens !== undefined) pairs.push(['ai_monthly_budget_tokens', String(data.aiMonthlyBudgetTokens), false]);
    if (data.jobWorkerConcurrency !== undefined) pairs.push(['job_worker_concurrency', String(data.jobWorkerConcurrency), false]);
    if (data.jobStaleMinutes !== undefined) pairs.push(['job_stale_minutes', String(data.jobStaleMinutes), false]);
    if (data.jobDefaultMaxAttempts !== undefined) pairs.push(['job_default_max_attempts', String(data.jobDefaultMaxAttempts), false]);
    if (data.jobRetryBackoffCapSeconds !== undefined) pairs.push(['job_retry_backoff_cap_seconds', String(data.jobRetryBackoffCapSeconds), false]);
    if (data.jobDeadNoticeHours !== undefined) pairs.push(['job_dead_notice_hours', String(data.jobDeadNoticeHours), false]);
    if (data.settingsHistoryKeep !== undefined) pairs.push(['settings_history_keep', String(data.settingsHistoryKeep), false]);
    // Public so every editor (not only settings managers) sees whether publishing will be blocked.
    if (data.requireAltText !== undefined) pairs.push(['require_alt_text', String(data.requireAltText), true]);
    if (data.sitemapExcludedPostTypes !== undefined) pairs.push(['sitemap_excluded_post_types', data.sitemapExcludedPostTypes, false]);
    if (data.jobsOldestPendingAlertMinutes !== undefined) pairs.push(['jobs_oldest_pending_alert_minutes', String(data.jobsOldestPendingAlertMinutes), false]);
    if (data.publicCacheSMaxAge !== undefined) pairs.push(['public_cache_s_maxage', String(data.publicCacheSMaxAge), false]);
    if (data.pageCacheMaxEntries !== undefined) pairs.push(['page_cache_max_entries', String(data.pageCacheMaxEntries), false]);
    if (data.pageCacheTtlMinutes !== undefined) pairs.push(['page_cache_ttl_minutes', String(data.pageCacheTtlMinutes), false]);
    if (data.backupIntervalHours !== undefined) pairs.push(['backup_interval_hours', String(data.backupIntervalHours), false]);
    if (data.backupRetentionCount !== undefined) pairs.push(['backup_retention_count', String(data.backupRetentionCount), false]);
    if (data.jobHistoryRetentionDays !== undefined) pairs.push(['job_history_retention_days', String(data.jobHistoryRetentionDays), false]);
    if (data.backupAgeAlertDays !== undefined) pairs.push(['backup_age_alert_days', String(data.backupAgeAlertDays), false]);
    if (data.defaultCategoryId !== undefined) pairs.push(['default_category_id', data.defaultCategoryId, true]);
    if (data.timezone !== undefined) pairs.push(['timezone', data.timezone, true]);
    if (data.dateFormat !== undefined) pairs.push(['date_format', data.dateFormat, true]);
    if (data.hiddenAdminMenus !== undefined) pairs.push(['hidden_admin_menus', data.hiddenAdminMenus, true]);
    if (data.layoutLockedRoles !== undefined) pairs.push(['layout_locked_roles', data.layoutLockedRoles, false]);
    if (data.auditRetentionDays !== undefined) pairs.push(['audit_retention_days', String(data.auditRetentionDays), false]);

    await execTransaction(db, async (tx) => {
      for (const [key, value, isPublic] of pairs) {
        await execRun(tx.insert(siteSettings)
          .values({ key, value, isPublic, updatedAt: nowIso })
          .onConflictDoUpdate({
            target: siteSettings.key,
            set: { value, isPublic, updatedAt: nowIso },
          }));
      }
    });

    publicRouteCache.invalidateAll();
    await applyPageCacheSettings(db).catch(() => undefined);
    resetIndexingCache();
    resetPublicCacheSettingsCache();
    if (data.settingsHistoryKeep !== undefined) await pruneSettingsHistory(data.settingsHistoryKeep);
    // Keys only: some settings are secrets.
    fireHook('updated_option', { keys: pairs.map(([key]) => key) });
    await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: 'settings.updated', targetType: 'settings', targetId: null, details: { keys: pairs.map(([key]) => key) } });

    res.status(200).json({
      success: true,
      data,
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  }

  /**
   * GET /api/v1/settings/locales
   */
  router.get('/locales', async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.status(200).json({
      success: true,
      data: await getLocaleConfig(db),
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PUT /api/v1/settings/locales
   */
  router.put('/locales', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const schema = z.object({
      defaultLocale: z.string().regex(LOCALE_CODE_RE),
      supportedLocales: z.array(z.string().regex(LOCALE_CODE_RE)).min(1).max(50),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid locale configuration.'), details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const updated = await setLocaleConfig(db, parsed.data.defaultLocale, parsed.data.supportedLocales);
    publicRouteCache.invalidateAll();
    fireHook('updated_option', { keys: ['default_locale', 'supported_locales'] });
    await recordAudit(db, {
      actorId: req.userSession?.user.id ?? null,
      action: 'settings.locales_updated',
      targetType: 'settings',
      targetId: null,
      details: { defaultLocale: updated.defaultLocale, supportedLocales: updated.supportedLocales },
    });
    res.status(200).json({
      success: true,
      data: updated,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/settings/telemetry
   * Opt-in state plus the exact JSON payload that would be sent ("Show exactly what is sent").
   */
  router.get('/telemetry', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const state = await getTelemetryState(db);
    const payload = await buildTelemetryPayload(db, state.installId ?? '(random id created when you opt in)');
    res.status(200).json({
      success: true,
      data: { ...state, payload },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PUT /api/v1/settings/telemetry
   * Body: { enabled: boolean, resetId?: boolean }. Ignored (stays off) when MAYO_TELEMETRY=off.
   */
  router.put('/telemetry', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({ enabled: z.boolean(), resetId: z.boolean().optional() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid telemetry setting.'), details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const state = await setTelemetryEnabled(db, parsed.data.enabled, { resetId: parsed.data.resetId });
    await recordAudit(db, {
      actorId: req.userSession?.user.id ?? null,
      action: 'settings.telemetry_updated',
      targetType: 'settings',
      targetId: null,
      details: { enabled: parsed.data.enabled, resetId: parsed.data.resetId === true },
    });
    const payload = await buildTelemetryPayload(db, state.installId ?? '(random id created when you opt in)');
    res.status(200).json({
      success: true,
      data: { ...state, payload },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // Super Admin or settings:server only: whoever picks the mail server or the site address gets every password reset link.
  const superAdminOnly = [requirePermission('settings:manage'), requireSuperAdminOrPermission('settings:server', 'Only a Super Admin (or a role with settings:server) can see or change server settings.')];
  const answer = (run: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendOk(res, await run(req));
    } catch (err) {
      if (err instanceof ToolError) sendError(res, err.httpStatus, err.code, err.message, err.details);
      else next(err);
    }
  };

  /** GET /api/v1/settings/server: site address, email, storage, limits; secrets only as "saved or not". */
  router.get('/server', superAdminOnly, answer(() => listServerSettings()));

  /** PUT /api/v1/settings/server/:group. Body: { values: { KEY: value } }; a secret left out is kept. */
  router.put('/server/:group', superAdminOnly, answer(async (req) => {
    await saveServerSettings(String(req.params.group), req.body);
    fireHook('updated_option', { keys: [`server_${String(req.params.group)}`] });
    const values = (req.body as { values?: unknown } | undefined)?.values;
    await recordAudit(getDatabase(getDbPath()).db, {
      actorId: req.userSession?.user.id ?? null,
      action: 'settings.server_updated',
      targetType: 'settings',
      targetId: String(req.params.group),
      details: { keys: values && typeof values === 'object' ? Object.keys(values as Record<string, unknown>) : [] },
    });
    return listServerSettings();
  }));

  /** POST /api/v1/settings/server/:group/test: a test email to the signed-in user, or a test file in the bucket. */
  router.post('/server/:group/test', superAdminOnly, createRateLimiter({ name: 'settings-test', max: 5, windowMs: 60_000 }), answer(async (req) => {
    const message = await testServerSettings(String(req.params.group), req.userSession!.user.email);
    await recordAudit(getDatabase(getDbPath()).db, {
      actorId: req.userSession?.user.id ?? null,
      action: 'settings.server_tested',
      targetType: 'settings',
      targetId: String(req.params.group),
      details: {},
    });
    return { message };
  }));

  /** GET /api/v1/settings/restart-required: config-file keys changed since boot; a restart applies them. */
  router.get('/restart-required', superAdminOnly, answer(() => restartRequiredSettings(getSiteDir())));

  const auditSettings = async (req: Request, action: string, details: Record<string, unknown>) => {
    const { db } = getDatabase(getDbPath());
    await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action, targetType: 'settings', targetId: null, details });
    fireHook('updated_option', { keys: ['settings_transfer'] });
  };

  /** GET /api/v1/settings/export: every site setting + saved non-secret server settings. Secrets never leave. */
  router.get('/export', superAdminOnly, answer(async (req) => {
    const file = await exportSettings(getDatabase(getDbPath()).db);
    await auditSettings(req, 'settings.exported', { keys: [...Object.keys(file.site), ...Object.keys(file.server)] });
    return file;
  }));

  /** POST /api/v1/settings/import. Body: { file, dryRun? }; dryRun answers the diff and changes nothing. */
  router.post('/import', superAdminOnly, answer(async (req) => {
    const body = (req.body ?? {}) as { file?: unknown; dryRun?: unknown };
    const { db } = getDatabase(getDbPath());
    if (body.dryRun === true) return previewSettingsImport(db, body.file);
    const result = await importSettings(db, body.file, req.userSession?.user.id ?? null);
    await auditSettings(req, 'settings.imported', { keys: result.diff.map((d) => `${d.scope}:${d.key}`), skippedLocked: result.skippedLocked });
    return result;
  }));

  /**
   * POST /api/v1/settings/reset { confirm: true }: defaults everywhere; a cleared account's saved
   * password is forgotten with it. The explicit confirm keeps a stray empty POST (a retry, a probe,
   * a mis-aimed script) from wiping every setting: without it the answer is 400 and nothing changes.
   */
  router.post('/reset', superAdminOnly, answer(async (req) => {
    if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) {
      throw new ToolError('CONFIRM_REQUIRED', 'Resetting every setting needs { confirm: true } in the request body. Nothing was changed.', 400);
    }
    const result = await resetSettings(getDatabase(getDbPath()).db, req.userSession?.user.id ?? null);
    await auditSettings(req, 'settings.reset', { keys: result.diff.map((d) => `${d.scope}:${d.key}`) });
    return result;
  }));

  /** GET /api/v1/settings/history?page=&limit=: settings changes, newest first (no snapshots). */
  router.get('/history', superAdminOnly, async (req: Request, res: Response) => {
    const params = pageParams(req.query as Record<string, unknown>);
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { items, pagination } = paginate(await listSettingsHistory(), params);
    setPaginationLinks(req, res, pagination);
    sendOk(res, items, 200, { pagination });
  });

  /** GET /api/v1/settings/history/:id/diff: what that change did, and what reverting it would change now. */
  router.get('/history/:id/diff', superAdminOnly, answer((req) => getSettingsHistoryDiff(getDatabase(getDbPath()).db, String(req.params.id))));

  /** POST /api/v1/settings/history/:id/revert: put back the snapshot from before that change. */
  router.post('/history/:id/revert', superAdminOnly, answer(async (req) => {
    const result = await revertSettings(getDatabase(getDbPath()).db, String(req.params.id), req.userSession?.user.id ?? null);
    await auditSettings(req, 'settings.reverted', { historyId: String(req.params.id), keys: result.diff.map((d) => `${d.scope}:${d.key}`) });
    return result;
  }));

  return router;
}
