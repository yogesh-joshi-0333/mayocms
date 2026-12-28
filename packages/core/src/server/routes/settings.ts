/**
 * @module routes/settings.ts
 * @description White-label branding & global site settings API (/api/v1/settings).
 *
 * Related: TASK-204, Rule 2
 */

import { parseRevisionsPerPost } from '../services/content/revision-service.js';
import { resetIndexingCache } from '../services/content/search-visibility.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { recordAudit } from '../services/audit/audit-log-service.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execRun, execTransaction } from '../db/async-adapter.js';
import { siteSettings } from '../db/schema.js';
import { optionalAuth, requirePermission, requireSuperAdminOrPermission } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { sendError, sendOk } from '../http/respond.js';
import { ToolError } from '../services/ai/tool-registry.js';
import { listServerSettings, saveServerSettings, testServerSettings } from '../services/system/server-settings.js';
import { exportSettings, importSettings, listSettingsHistory, previewSettingsImport, resetSettings, revertSettings } from '../services/system/settings-transfer.js';
import { restartRequiredSettings } from '../config/site-config.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getLocaleConfig, LOCALE_CODE_RE, setLocaleConfig } from '../services/content/i18n-service.js';
import { getSiteDir } from '../config/paths.js';
import { buildTelemetryPayload, getTelemetryState, setTelemetryEnabled } from '../services/system/telemetry.js';
import { FONT_FAMILY_KEYS, isFontFamilyKey } from '../../shared/fonts.js';
import { isValidTimeZone } from '../../shared/site-date.js';
import { plainValidationMessage } from '../http/validation-message.js';
import { API_VERSION } from '../http/api-version.js';
import { isValidLogoUrl, LOGO_URL_MESSAGE } from '../../shared/logo-url.js';

const UpdateSettingsSchema = z.object({
  siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
  siteTagline: z.string().trim().max(200).optional().default(''),
  brandName: z.string().trim().min(1, 'Brand name is required').max(100),
  primaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Primary color must be a valid hex color (e.g. #3b82f6)'),
  logoUrl: z.string().trim().max(500).refine(isValidLogoUrl, LOGO_URL_MESSAGE).optional().default(''),
  faviconUrl: z.string().trim().max(500).optional().default(''),
  footerText: z.string().trim().max(300, 'Footer text must be 300 characters or less').optional().default(''),
  /** Help links in the admin: empty = Mayo docs, "off" = hidden, or an https address of your own docs. */
  helpUrl: z.string().trim().max(300).refine((v) => v === '' || v.toLowerCase() === 'off' || /^https:\/\/\S+$/i.test(v), 'Use https://… , "off" or leave empty').optional().default(''),
  fontFamily: z.enum(FONT_FAMILY_KEYS).optional(),
  /** Colour of the admin's primary buttons; separate from the public site's primaryColor. */
  adminColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}(,#[0-9a-fA-F]{6})?$/, 'Admin color must be a hex color or two joined by a comma (e.g. #6d28d9,#0e7490)')
    .optional(),
  postsPerPage: z.coerce.number().int().min(1).max(100).optional(),
  blogPublic: z.boolean().optional(),
  registrationOpen: z.boolean().optional(),
  commentsEnabled: z.boolean().optional(),
  commentModeration: z.boolean().optional(),
  revisionsPerPost: z.coerce.number().int().min(0).max(500).optional(),
  timezone: z
    .string()
    .trim()
    .max(60)
    .refine((tz) => isValidTimeZone(tz), { message: 'Unknown time zone. Use a name like UTC, Europe/Berlin or Asia/Kolkata.' })
    .optional(),
  dateFormat: z.string().trim().max(40).optional(),
});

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

  /**
   * GET /api/v1/settings
   * Returns public white-label branding settings (or all settings for authorized admins).
   */
  router.get('/', optionalAuth(), async (req: Request, res: Response) => {
    const canManage =
      req.userSession?.user.roleId === 'super-admin' ||
      req.userSession?.user.permissions.includes('settings:manage');

    const map = await readSettingsMap(!canManage);

    res.status(200).json({
      success: true,
      data: {
        siteTitle: map.site_title ?? 'mayo',
        siteTagline: map.site_tagline ?? '',
        brandName: map.brand_name ?? map.site_title ?? 'mayo',
        primaryColor: map.primary_color ?? '#2563eb',
        logoUrl: map.logo_url ?? '',
        faviconUrl: map.favicon_url ?? '',
        footerText: map.footer_text ?? '',
        helpUrl: map.help_url ?? '',
        fontFamily: isFontFamilyKey(map.font_family) ? map.font_family : 'system',
        adminColor: map.admin_color ?? '#111113',
        postsPerPage: Number.parseInt(map.posts_per_page ?? '10', 10) || 10,
        blogPublic: (map.blog_public ?? 'true') === 'true',
        registrationOpen: (map.registration_open ?? 'false') === 'true',
        commentsEnabled: (map.comments_enabled ?? 'true') === 'true',
        commentModeration: (map.comment_moderation ?? 'true') === 'true',
        revisionsPerPost: parseRevisionsPerPost(map.revisions_per_post),
        timezone: map.timezone ?? 'UTC',
        dateFormat: map.date_format ?? 'YYYY-MM-DD',
      },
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

    const { db } = getDatabase(getDbPath());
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
    if (data.timezone !== undefined) pairs.push(['timezone', data.timezone, true]);
    if (data.dateFormat !== undefined) pairs.push(['date_format', data.dateFormat, true]);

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
    resetIndexingCache();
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
      supportedLocales: z.array(z.string().regex(LOCALE_CODE_RE)).min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid locale configuration.', details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const updated = await setLocaleConfig(db, parsed.data.defaultLocale, parsed.data.supportedLocales);
    publicRouteCache.invalidateAll();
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
        error: { code: 'VALIDATION_ERROR', message: 'Invalid telemetry setting.', details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const state = await setTelemetryEnabled(db, parsed.data.enabled, { resetId: parsed.data.resetId });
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
    return listServerSettings();
  }));

  /** POST /api/v1/settings/server/:group/test: a test email to the signed-in user, or a test file in the bucket. */
  router.post('/server/:group/test', superAdminOnly, createRateLimiter({ name: 'settings-test', max: 5, windowMs: 60_000 }), answer(async (req) => ({
    message: await testServerSettings(String(req.params.group), req.userSession!.user.email),
  })));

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

  /** POST /api/v1/settings/reset: defaults everywhere; a cleared account's saved password is forgotten with it. */
  router.post('/reset', superAdminOnly, answer(async (req) => {
    const result = await resetSettings(getDatabase(getDbPath()).db, req.userSession?.user.id ?? null);
    await auditSettings(req, 'settings.reset', { keys: result.diff.map((d) => `${d.scope}:${d.key}`) });
    return result;
  }));

  /** GET /api/v1/settings/history: the last settings changes, newest first (no snapshots). */
  router.get('/history', superAdminOnly, answer(() => listSettingsHistory()));

  /** POST /api/v1/settings/history/:id/revert: put back the snapshot from before that change. */
  router.post('/history/:id/revert', superAdminOnly, answer(async (req) => {
    const result = await revertSettings(getDatabase(getDbPath()).db, String(req.params.id), req.userSession?.user.id ?? null);
    await auditSettings(req, 'settings.reverted', { historyId: String(req.params.id), keys: result.diff.map((d) => `${d.scope}:${d.key}`) });
    return result;
  }));

  return router;
}
