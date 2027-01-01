/**
 * @module routes/plugins.ts
 * @description Plugin discovery, ZIP upload, activation & hot-mounting REST API (/api/v1/plugins).
 *
 * Related: TASK-602
 */

import { starterZip } from '../services/starters/starter-files.js';
import { existsSync, watch } from 'node:fs';
import { join } from 'node:path';
import { recordAudit } from '../services/audit/audit-log-service.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { eq } from 'drizzle-orm';
import { readPluginHealth, clearPluginHealth } from '../services/plugins/plugin-health.js';
import { getPluginDiagnostics, resetPluginDiagnostics } from '../services/plugins/plugin-diagnostics.js';
import { listJobs as listPluginJobs, listDeadJobs, discardDeadJob, retryDeadJob } from '../services/plugins/plugin-schedules.js';
import { getDatabase, schemaFor, type MayoDB } from '../db/client.js';
import { deletePluginData, describePluginData, dropApprovalRecords } from '../services/plugins/plugin-data.js';
import { checkApprovedPermissions, getPermissionNotice, rememberApprovedPermissions } from '../services/plugins/plugin-approvals.js';
import { execGet, execRun } from '../db/async-adapter.js';
import { plugins, siteSettings } from '../db/schema.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { retryPaymentHooksFor } from '../services/payments/payment-service.js';
import { visiblePluginAdmin } from '../services/plugins/plugin-admin-pages.js';
import { describePluginDeclarations } from '../services/plugins/plugin-declarations.js';
import { allPluginMigrationStates, assertPluginMigrationsConfirmed, deletePluginMigrations, runPluginMigrations } from '../services/plugins/plugin-migrations.js';
import { pluginOpenApiDoc } from '../services/plugins/plugin-openapi.js';
import { answerNotModified, etagMatches, etagOf } from '../http/etag.js';
import { availablePluginBlocks } from '../services/plugins/shortcodes.js';
import { noticesFor } from '../services/plugins/plugin-notices.js';
import { visibleDashboardWidgets } from '../services/plugins/plugin-widgets.js';

import { deletePluginContent, ownedPluginContent, PluginContentError, syncPluginContent } from '../services/plugins/plugin-content.js';
import { lifecycleFilterName } from '../services/shared/security-scanner.js';
import { PluginCapabilityError, removePluginCapabilities, syncPluginCapabilities } from '../services/plugins/plugin-capabilities.js';
import { PluginRoleError, removePluginRoles, syncPluginRoles } from '../services/plugins/plugin-roles.js';
import { deletePluginModels, ownedPluginModels, PluginModelError, pluginModelInputs, syncPluginModels } from '../services/plugins/plugin-models.js';
import {
  activatePluginRuntime,
  deactivatePluginRuntime,
  deleteCustomPlugin,
  getCustomPluginsDir,
  getPluginFailureCount,
  resetPluginFailureCount,
  getRunningPluginPermissions,
  installPluginFromZip,
  rollbackCustomPlugin,
  runningPlugins,
  getPreviousPluginVersion,
  PluginError,
  readPluginSecret,
  writePluginSecret,
  syncPluginsWithDatabase,
  type DiscoveredPlugin,
} from '../services/plugins/plugin-loader.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { mountPluginApiRouter, unmountPluginApiPrefix } from '../services/plugins/plugin-api-routers.js';

export { dynamicPluginApiDispatcher } from '../services/plugins/plugin-api-routers.js';
import { dependentsBlocking, missingRequirements, requirementOrder } from '../services/plugins/plugin-dependencies.js';
import {
  describePermissionPlainEnglish,
  permissionSetsMatch,
} from '../services/plugins/plugin-permissions.js';
import { announcePackageChange, PACKAGES_VERSION, syncKeptFolders } from '../services/shared/kept-folders.js';
import { getDbSharedState } from '../services/shared/shared-state.js';
import { ZipSecurityError } from '../services/shared/zip-utils.js';
import { getSiteDir } from '../config/paths.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { API_VERSION } from '../http/api-version.js';
import { pageParams, paginate, rejectNonEmptyBody, sendError, setPaginationLinks } from '../http/respond.js';

import { sendInputError, unexpectedInput, type InputDetail } from '../http/strict-input.js';
import { findRevocation } from '../services/marketplace/revocations.js';
import { stripAllTags } from '../services/content/html-sanitizer.js';

import {
  applyFields,
  parseBooleanFilter,
  parseFields,
  parseSearch,
  parseSort,
} from '../http/list-contract.js';

const PLUGIN_FIELDS = [
  'slug', 'name', 'version', 'description', 'author', 'isBuiltin', 'isActive',
  'sandboxed', 'permissions', 'permissionDescriptions', 'security', 'adminPath',
  'settings', 'uninstallPolicy', 'dataModels', 'dataContent', 'declarations',
  'failureCount', 'lastFailureAt', 'crashes', 'notice',
] as const;
const PLUGIN_SORT_FIELDS = ['slug', 'name', 'version', 'failureCount'] as const;

function getBaseDir(): string {
  return getSiteDir();
}

/** Permissions an admin actually approved: built-ins run with their manifest, others with the granted set. */
function approvedPermissions(plugin: DiscoveredPlugin): string[] {
  if (plugin.isBuiltin) return plugin.manifest.permissions ?? [];
  return getRunningPluginPermissions(plugin.manifest.slug) ?? [];
}

/** Settings-page state exactly as the GET answers it (password values never included), for ETag/If-Match. */
async function pluginSettingsState(
  db: MayoDB,
  slug: string,
  fields: NonNullable<DiscoveredPlugin['manifest']['settings']>
): Promise<{ fields: typeof fields; values: Record<string, string | number | boolean>; passwordsSet: string[] }> {
  const values: Record<string, string | number | boolean> = {};
  const passwordsSet: string[] = [];
  for (const field of fields) {
    if (field.type === 'password') {
      values[field.key] = '';
      if (await readPluginSecret(db, slug, field.key)) passwordsSet.push(field.key);
      continue;
    }
    const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, `plugin_${slug}_${field.key}`)));
    if (row) {
      if (field.type === 'number') values[field.key] = Number(row.value);
      else if (field.type === 'boolean') values[field.key] = row.value === 'true';
      else values[field.key] = row.value;
    } else {
      values[field.key] = field.default ?? (field.type === 'boolean' ? false : field.type === 'number' ? 0 : '');
    }
  }
  return { fields, values, passwordsSet };
}

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getBaseDir(), 'data', 'mayo.db');
}

function handlePluginError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof PluginCapabilityError || err instanceof PluginRoleError || err instanceof PluginContentError) {
    res.status(err.httpStatus).json({
      success: false,
      error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  if (err instanceof PluginModelError) {
    res.status(err.httpStatus).json({
      success: false,
      error: { code: err.code, message: err.message, httpStatus: err.httpStatus, details: err.details },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  if (err instanceof PluginError || err instanceof ZipSecurityError) {
    res.status(err.httpStatus).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        httpStatus: err.httpStatus,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  next(err);
}

/** False (and the plugin is switched off, with a notice) when its plugin.json asks for more than was approved. */
async function keepsApprovedPermissions(
  db: MayoDB,
  plugin: { isBuiltin: boolean; manifest: { slug: string; permissions?: string[] } },
  onError: (slug: string, err: unknown) => void
): Promise<boolean> {
  const verdict = await checkApprovedPermissions(db, plugin);
  if (verdict.ok) return true;
  await execRun(db.update(plugins).set({ isActive: false }).where(eq(plugins.slug, plugin.manifest.slug)));
  onError(plugin.manifest.slug, new Error(`Plugin '${plugin.manifest.slug}' asks for permissions that were not approved (${verdict.extra.join(', ')}); it stays off.`));
  return false;
}

/**
 * Plugin worker processes do not survive a server restart: start every custom plugin
 * that is still marked active. Built-ins (form-builder) are mounted statically in api.ts.
 */
export async function activateInstalledPlugins(onError: (slug: string, err: unknown) => void): Promise<void> {
  if (!existsSync(join(getBaseDir(), 'data', 'installed.lock'))) return;
  const { db } = getDatabase(getDbPath());
  await syncKeptFolders(db, getBaseDir());
  // Required plugins start before the plugins that need them (plugin.json "requires").
  for (const plugin of requirementOrder(await syncPluginsWithDatabase(db, getBaseDir()))) {
    if (!plugin.isActive || plugin.isBuiltin) continue;
    if (!(await keepsApprovedPermissions(db, plugin, onError))) continue;
    await activatePluginRuntime(db, plugin, mountPluginApiRouter).catch((err: unknown) => onError(plugin.manifest.slug, err));
  }
}

const PACKAGE_CHECK_MS = 2_000;
let seenPackages: number | null = null;
let packagesCheckedAt = 0;
let packageSync: Promise<void> = Promise.resolve();

/**
 * MAYO_SHARED_STATE=db: when another copy of Mayo added, removed or switched a theme or plugin, do the same here.
 * `force` skips the two-second pause between looks (the admin's theme and plugin pages must be up to date).
 */
export function syncPackages(onError: (slug: string, err: unknown) => void, force = false): Promise<void> {
  const shared = getDbSharedState();
  if (!shared) return Promise.resolve();
  if (!force && Date.now() - packagesCheckedAt < PACKAGE_CHECK_MS) return packageSync;
  packagesCheckedAt = Date.now();
  const run = async () => {
    const version = await shared.getVersion(PACKAGES_VERSION);
    if (version === seenPackages) return;
    const { db } = getDatabase(getDbPath());
    const changed = new Set(await syncKeptFolders(db, getBaseDir()));
    const discovered = requirementOrder(await syncPluginsWithDatabase(db, getBaseDir())).filter((p) => !p.isBuiltin);
    const active = new Map(discovered.filter((p) => p.isActive).map((p) => [p.manifest.slug, p]));
    for (const slug of [...runningPlugins().keys()]) {
      if (!active.has(slug)) await deactivatePluginRuntime(slug, unmountPluginApiPrefix);
    }
    for (const [slug, plugin] of active) {
      if (runningPlugins().get(slug) === plugin.manifest.version && !changed.has(`plugins/${slug}`)) continue;
      if (!(await keepsApprovedPermissions(db, plugin, onError))) continue;
      await activatePluginRuntime(db, plugin, mountPluginApiRouter).catch((err: unknown) => onError(slug, err));
    }
    publicRouteCache.clearLocal();
    seenPackages = version;
  };
  packageSync = packageSync.catch(() => undefined).then(run);
  return packageSync;
}

/**
 * Development only: when an active third-party plugin's files change, restart it with the new
 * code. If its plugin.json permissions changed, deactivate it instead: new permissions always
 * need the admin's approval. Returns a function that stops watching.
 */
export function startPluginDevWatcher(logger: {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (obj: unknown, msg: string) => void;
}): () => void {
  const dir = getCustomPluginsDir(getBaseDir());
  if (!existsSync(dir)) return () => {};
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const reload = async (slug: string) => {
    const { db } = getDatabase(getDbPath());
    const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
    const approved = getRunningPluginPermissions(slug);
    if (!plugin || !plugin.isActive || plugin.isBuiltin || !approved) return;
    const requested = plugin.manifest.permissions ?? [];
    if (!permissionSetsMatch(requested, approved)) {
      await deactivatePluginRuntime(slug, unmountPluginApiPrefix);
      await execRun(db.update(plugins).set({ isActive: false }).where(eq(plugins.slug, slug)));
      logger.warn(`Plugin '${slug}' changed its permissions, so it was deactivated. Approve the new permissions in Admin → Plugins.`);
      return;
    }
    await activatePluginRuntime(db, plugin, mountPluginApiRouter, approved);
    logger.info(`Plugin '${slug}' reloaded after a file change.`);
  };

  const watcher = watch(dir, { recursive: true }, (_event, filename) => {
    const slug = String(filename ?? '').split(/[\\/]/)[0];
    if (!slug) return;
    clearTimeout(timers.get(slug));
    timers.set(
      slug,
      setTimeout(() => {
        timers.delete(slug);
        reload(slug).catch((err: unknown) => logger.error({ err }, `Plugin '${slug}' failed to reload.`));
      }, 300)
    );
  });
  return () => {
    watcher.close();
    for (const t of timers.values()) clearTimeout(t);
  };
}

export function pluginsRouter(): Router {
  const router = Router();
  // A name becomes a folder path: anything that is not a plain name (../, drive, dot) has no plugin behind it.
  router.param('slug', (_req, res, next, slug: string) => {
    if (/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) return next();
    res.status(404).json({
      success: false,
      error: { code: 'PLUGIN_NOT_FOUND', message: 'This plugin is not installed.', httpStatus: 404 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  /**
   * POST /api/v1/plugins/:slug/toggle — flip the state.
   * POST /api/v1/plugins/:slug/activate|deactivate — desired state: asking for
   * the state the plugin is already in (and running, when on) is a no-op
   * (`changed: false`, no fresh consent, no second audit entry), so a client
   * can retry safely. Marked active but not running still activates for real.
   * The body is strict: only `grantedPermissions` (unique strings, the consent
   * for switching a third-party plugin on), `confirmDataChanges` (boolean) and
   * `confirmMigrations` (boolean, confirms pending destructive migration steps).
   */
  const setPluginState = (desired: boolean | null) => async (req: Request, res: Response, next: NextFunction) => {
    const body = (req.body === undefined || req.body === null
      ? {}
      : typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body
        : null) as Record<string, unknown> | null;
    const grantedRaw = body?.grantedPermissions;
    const bodyOk =
      body !== null &&
      Object.keys(body).every((k) => k === 'grantedPermissions' || k === 'confirmDataChanges' || k === 'confirmMigrations') &&
      (grantedRaw === undefined ||
        (Array.isArray(grantedRaw) &&
          grantedRaw.length <= 100 &&
          grantedRaw.every((g) => typeof g === 'string' && g.length >= 1 && g.length <= 200) &&
          new Set(grantedRaw).size === grantedRaw.length)) &&
      (body.confirmDataChanges === undefined || typeof body.confirmDataChanges === 'boolean') &&
      (body.confirmMigrations === undefined || typeof body.confirmMigrations === 'boolean');
    if (!bodyOk) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Body may only carry grantedPermissions (unique permission strings), confirmDataChanges (boolean) and confirmMigrations (boolean).', [
        { path: 'grantedPermissions', message: 'Unique permission strings only; no other fields.' },
      ]);
      return;
    }
    try {
      const slug = String(req.params.slug);
      const { db } = getDatabase(getDbPath());
      const discovered = await syncPluginsWithDatabase(db, getBaseDir());
      const target = discovered.find((p) => p.manifest.slug === slug);

      if (!target) {
        res.status(404).json({
          success: false,
          error: {
            code: 'PLUGIN_NOT_FOUND',
            message: `Plugin '${slug}' not found.`,
            httpStatus: 404,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const nextState = desired ?? !target.isActive;
      const running = runningPlugins().has(slug);
      if (desired !== null && ((nextState && target.isActive && (target.isBuiltin || running)) || (!nextState && !target.isActive && !running))) {
        res.status(200).json({
          success: true,
          data: { slug, isActive: nextState, changed: false },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      let warning: string | undefined;
      // plugin.json "requires": switch on only after its required plugins; a required plugin stays on.
      const blocked = nextState ? missingRequirements(target, discovered) : dependentsBlocking(slug, discovered);
      if (blocked) throw new PluginError(nextState ? 'PLUGIN_REQUIREMENTS_MISSING' : 'PLUGIN_REQUIRED_BY_OTHERS', blocked, 409);
      const declaredPermissions = target.manifest.permissions ?? [];

      if (nextState && !target.isBuiltin) {
        // A plugin the marketplace withdrew (signed revocation list) stays off.
        const revoked = await findRevocation(db, slug, target.manifest.version);
        if (revoked) throw new PluginError('PLUGIN_REVOKED', `'${slug}' was withdrawn by the marketplace and cannot be switched on. ${stripAllTags(revoked.reason)}`, 409);
        const granted = grantedRaw as string[] | undefined;
        if (!granted || !permissionSetsMatch(granted, declaredPermissions)) {
          res.status(400).json({
            success: false,
            error: {
              code: 'PERMISSION_CONSENT_REQUIRED',
              message: 'Activation requires grantedPermissions matching the plugin manifest permissions.',
              httpStatus: 400,
            },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        // Pending destructive migration steps (or a changed applied step) refuse
        // activation here, before any state changes; see plugin-migrations.ts.
        await assertPluginMigrationsConfirmed(db, target.manifest, body?.confirmMigrations === true);
        await rememberApprovedPermissions(db, slug, granted);
        // Its capabilities (plugin.json "capabilities") become permissions in the roles editor.
        await syncPluginCapabilities(db, slug, target.manifest.capabilities ?? []);
        await syncPluginRoles(db, slug, target.manifest.roles ?? []);
        if (granted.includes('content:types')) await syncPluginContent(db, slug, target.manifest.content);
        // The plugin's own tables (plugin.json "models"), created or upgraded at consent time.
        // Changes that can delete records need confirmDataChanges (a backup is taken first).
        if (target.manifest.models?.length && granted.includes('models:own')) {
          await syncPluginModels(getDatabase(getDbPath()), slug, pluginModelInputs(slug, target.manifest.models), {
            confirm: req.body?.confirmDataChanges === true,
          });
        }
        await activatePluginRuntime(
          db,
          target,
          (prefix, subRouter) => {
            mountPluginApiRouter(prefix, subRouter);
          },
          granted
        );
        // Payment hooks that waited while the plugin was off are delivered now.
        if (granted.includes('payments:checkout')) void retryPaymentHooksFor(getDatabase(getDbPath()), slug).catch(() => undefined);
        const versionKey = `plugin_version:${slug}`;
        const { siteSettings } = schemaFor(db);
        const previousVersion = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, versionKey))))?.value ?? null;
        // Declarative migration steps (plugin.json `migrations[]`) run in order
        // through the sandboxed migrate() export, before activate(); each is
        // recorded only after it succeeds, so a failed step resumes next time.
        const migration = await runPluginMigrations(db, target.manifest, (step) =>
          pluginEngine.runLifecycle(lifecycleFilterName(slug, 'migrate'), { stepId: step.id, version: target.manifest.version, previousVersion })
        );
        // Lifecycle: the plugin's activate({ version, previousVersion }) export, e.g. to upgrade its data.
        // Skipped when a migration step failed: activate() must not run on half-migrated data.
        const failed = migration.failed
          ? migration.failed
          : await pluginEngine.runLifecycle(lifecycleFilterName(slug, 'activate'), { version: target.manifest.version, previousVersion });
        if (failed) {
          // The old version stays recorded, so activate() runs again next time.
          warning = migration.failed
            ? `The plugin is active, but its ${failed.slice(0, 300)} Turn it off and on to try again.`
            : `The plugin is active, but its activate() step failed: ${failed.slice(0, 300)} Turn it off and on to try again.`;
        } else {
          const nowIso = new Date().toISOString();
          await execRun(
            db.insert(siteSettings)
              .values({ key: versionKey, value: target.manifest.version, isPublic: false, updatedAt: nowIso })
              .onConflictDoUpdate({ target: siteSettings.key, set: { value: target.manifest.version, updatedAt: nowIso } })
          );
        }
      } else if (!nextState) {
        await pluginEngine.filters.apply(lifecycleFilterName(slug, 'deactivate'), null, {}).catch(() => null);
        await deactivatePluginRuntime(slug, (prefix) => {
          unmountPluginApiPrefix(prefix);
        });
        if (target.manifest.apiPrefix) {
          unmountPluginApiPrefix(target.manifest.apiPrefix);
        }
      }

      await execRun(db.update(plugins).set({ isActive: nextState }).where(eq(plugins.slug, slug)));
      await announcePackageChange();
      // Plugins can change public pages (filters, site slots): drop cached HTML.
      publicRouteCache.invalidateAll();

      await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: nextState ? 'plugin.activated' : 'plugin.deactivated', targetType: 'plugin', targetId: slug, details: { version: target.manifest.version } });
      void pluginEngine.hooks.emit(nextState ? 'activated_plugin' : 'deactivated_plugin', {
        slug,
        isBuiltin: target.isBuiltin,
      });

      res.status(200).json({
        success: true,
        data: { slug, isActive: nextState, changed: true, ...(warning ? { warning } : {}) },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      handlePluginError(err, res, next);
    }
  };

  /**
   * GET /api/v1/plugins
   */

  /** GET starter.zip?slug=my-starter — a working starter to build your own from. */
  router.get('/starter.zip', requirePermission('plugins:manage'), (req: Request, res: Response) => {
    const raw = String(req.query.slug ?? 'my-plugin').toLowerCase();
    if (!/^[a-z0-9-]{2,60}$/.test(raw)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'slug must be 2-60 characters of lowercase letters, digits and "-".', [
        { path: 'slug', message: 'Use 2-60 lowercase letters, digits and "-".' },
      ]);
      return;
    }
    const slug = raw;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
    res.status(200).send(starterZip('plugin', slug));
  });

  /**
   * The signed-in plugin surfaces below (admin-pages, blocks, notices) take one
   * optional query parameter, `?plugin=<slug>`, and answer per user, so they
   * are `private, no-cache` with an ETag: a shared cache must never serve one
   * user's menus or notices to another, and `If-None-Match` revalidates.
   * Returns the slug filter, null for "all plugins", or undefined after a 400.
   */
  const surfacePluginFilter = (req: Request, res: Response, paged = false): string | null | undefined => {
    const details: InputDetail[] = unexpectedInput(req, paged ? ['plugin', 'page', 'limit'] : ['plugin'], true);
    const raw = req.query.plugin;
    if (raw !== undefined && (typeof raw !== 'string' || !/^[a-z0-9-]+$/.test(raw))) {
      details.push({ path: 'plugin', message: "'plugin' must be one plugin slug (lowercase letters, digits and hyphens)." });
    }
    if (details.length > 0) {
      sendInputError(res, details);
      return undefined;
    }
    res.setHeader('Cache-Control', 'private, no-cache');
    return typeof raw === 'string' ? raw : null;
  };

  /**
   * GET /api/v1/plugins/admin-pages
   * Menus and declarative pages of active plugins that the signed-in user may see.
   */
  router.get('/admin-pages', requireAuth(), async (req: Request, res: Response) => {
    const only = surfacePluginFilter(req, res);
    if (only === undefined) return;
    const { db } = getDatabase(getDbPath());
    const user = req.userSession!.user;
    const active = (await syncPluginsWithDatabase(db, getBaseDir()))
      .filter((p) => p.isActive && (only === null || p.manifest.slug === only))
      .map((p) => ({ slug: p.manifest.slug, admin: p.manifest.admin }));
    const data = visiblePluginAdmin(active, { roleId: user.roleId, permissions: user.permissions });
    if (answerNotModified(req, res, data)) return;
    res.status(200).json({
      success: true,
      data,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/plugins/blocks
   * Post-editor blocks of active plugins (each inserts one of the plugin's shortcodes).
   */
  router.get('/blocks', requireAuth(), async (req: Request, res: Response) => {
    const only = surfacePluginFilter(req, res, true);
    if (only === undefined) return;
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { db } = getDatabase(getDbPath());
    const active = (await syncPluginsWithDatabase(db, getBaseDir()))
      .filter((p) => p.isActive && (only === null || p.manifest.slug === only))
      .map((p) => ({ slug: p.manifest.slug, name: p.manifest.name, blocks: p.manifest.blocks }));
    const { items, pagination } = paginate(availablePluginBlocks(active), params);
    const data = { items };
    if (answerNotModified(req, res, data)) return;
    setPaginationLinks(req, res, pagination);
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination } });
  });

  /**
   * GET /api/v1/plugins/notices
   * Text notices from running plugins (ctx.admin.notice) that this user may see.
   */
  router.get('/notices', requireAuth(), (req: Request, res: Response) => {
    const only = surfacePluginFilter(req, res, true);
    if (only === undefined) return;
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const user = req.userSession!.user;
    const all = noticesFor({ roleId: user.roleId, permissions: user.permissions }).filter((n) => only === null || n.plugin === only);
    const { items, pagination } = paginate(all, params);
    const data = { items };
    if (answerNotModified(req, res, data)) return;
    setPaginationLinks(req, res, pagination);
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination } });
  });

  /**
   * GET /api/v1/plugins/dashboard-widgets
   * Dashboard cards declared by active plugins (task 155) that this user may see.
   */
  router.get('/dashboard-widgets', requireAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const user = req.userSession!.user;
    const active = (await syncPluginsWithDatabase(db, getBaseDir()))
      .filter((p) => p.isActive)
      .map((p) => ({ slug: p.manifest.slug, name: p.manifest.name, adminPath: p.manifest.adminPath, dashboardWidgets: p.manifest.dashboardWidgets }));
    res.status(200).json({
      success: true,
      data: { items: visibleDashboardWidgets(active, { roleId: user.roleId, permissions: user.permissions }) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.get('/', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const discovered = await syncPluginsWithDatabase(db, getBaseDir());
    const conn = getDatabase(getDbPath());
    // One at a time: the first model lookup creates the model tables and seeds their permissions,
    // and concurrent first calls collide on PostgreSQL (unique violation).
    const owned = new Map<string, string[]>();
    const ownedContent = new Map<string, string[]>();
    for (const p of discovered) {
      owned.set(p.manifest.slug, await ownedPluginModels(conn, p.manifest.slug));
      const c = await ownedPluginContent(db, p.manifest.slug);
      ownedContent.set(p.manifest.slug, [...c.postTypes.map((t) => `post type ${t} (with its posts)`), ...c.taxonomies.map((t) => `taxonomy ${t} (with its terms)`)]);
    }
    const health = await readPluginHealth(db);
    const migrationStates = await allPluginMigrationStates(db, discovered.map((p) => p.manifest));
    const notices = new Map<string, string | null>();
    for (const p of discovered) notices.set(p.manifest.slug, await getPermissionNotice(db, p.manifest.slug));
    const items = discovered.map((p) => ({
      slug: p.manifest.slug,
      name: p.manifest.name,
      version: p.manifest.version,
      description: p.manifest.description,
      author: p.manifest.author,
      isBuiltin: p.isBuiltin,
      isActive: p.isActive,
      sandboxed: p.sandboxed,
      permissions: p.manifest.permissions ?? [],
      permissionDescriptions: (p.manifest.permissions ?? []).map((perm) => ({
        permission: perm,
        description: describePermissionPlainEnglish(perm),
      })),
      security: p.security,
      adminPath: p.manifest.adminPath ?? null,
      settings: p.manifest.settings ?? [],
      uninstallPolicy: p.manifest.uninstall ?? 'ask',
      dataModels: owned.get(p.manifest.slug) ?? [],
      dataContent: ownedContent.get(p.manifest.slug) ?? [],
      declarations: describePluginDeclarations(p.manifest),
      migrations: migrationStates.get(p.manifest.slug) ?? [],
      failureCount: Math.max(getPluginFailureCount(p.manifest.slug), health[p.manifest.slug]?.failures ?? 0),
      lastFailureAt: health[p.manifest.slug]?.lastFailureAt ?? null,
      crashes: health[p.manifest.slug]?.crashes ?? [],
      notice: notices.get(p.manifest.slug) ?? null,
    }));

    const isActive = parseBooleanFilter(res, req.query.active, 'active');
    if (isActive === null) return;
    const isBuiltin = parseBooleanFilter(res, req.query.builtin, 'builtin');
    if (isBuiltin === null) return;
    const sort = parseSort(res, req.query.sort, PLUGIN_SORT_FIELDS);
    if (sort === null) return;
    const fields = parseFields(res, req.query.fields, PLUGIN_FIELDS, 'slug');
    if (fields === null) return;
    const search = parseSearch(req.query.search)?.toLowerCase();
    let filtered = items.filter(
      (item) =>
        (isActive === undefined || item.isActive === isActive) &&
        (isBuiltin === undefined || item.isBuiltin === isBuiltin) &&
        (!search ||
          item.slug.toLowerCase().includes(search) ||
          item.name.toLowerCase().includes(search) ||
          (item.description ?? '').toLowerCase().includes(search) ||
          (item.author ?? '').toLowerCase().includes(search))
    );
    if (sort) {
      const key = sort.field as (typeof PLUGIN_SORT_FIELDS)[number];
      const sign = sort.direction === 'desc' ? -1 : 1;
      filtered = [...filtered].sort((a, b) => {
        const av = a[key];
        const bv = b[key];
        const cmp =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av ?? '').localeCompare(String(bv ?? ''));
        return cmp !== 0 ? sign * cmp : a.slug.localeCompare(b.slug);
      });
    }
    const total = filtered.length;
    // No page/limit = the whole list, as the admin has always received it.
    const paged = req.query.page !== undefined || req.query.limit !== undefined;
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = paged
      ? Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100))
      : Math.max(1, total);
    const pageItems = paged ? filtered.slice((page - 1) * limit, page * limit) : filtered;
    res.status(200).json({
      success: true,
      data: { items: applyFields(pageItems, fields) },
      meta: {
        timestamp: new Date().toISOString(),
        version: API_VERSION,
        pagination: { total, page: paged ? page : 1, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  });

  /**
   * GET /api/v1/plugins/:slug
   * One plugin, same shape as a list item, with ETag revalidation.
   * Declared after the fixed sub-routes (starter.zip, admin-pages, ...)
   * so those names can never be read as a slug.
   */
  router.get('/:slug', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? '');
    const { db } = getDatabase(getDbPath());
    const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
    if (!plugin) {
      res.status(404).json({
        success: false,
        error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const conn = getDatabase(getDbPath());
    const ownedContent = await ownedPluginContent(db, slug);
    const health = (await readPluginHealth(db))[slug];
    const item = {
      slug: plugin.manifest.slug,
      name: plugin.manifest.name,
      version: plugin.manifest.version,
      description: plugin.manifest.description,
      author: plugin.manifest.author,
      isBuiltin: plugin.isBuiltin,
      isActive: plugin.isActive,
      sandboxed: plugin.sandboxed,
      permissions: plugin.manifest.permissions ?? [],
      permissionDescriptions: (plugin.manifest.permissions ?? []).map((perm) => ({
        permission: perm,
        description: describePermissionPlainEnglish(perm),
      })),
      security: plugin.security,
      adminPath: plugin.manifest.adminPath ?? null,
      settings: plugin.manifest.settings ?? [],
      uninstallPolicy: plugin.manifest.uninstall ?? 'ask',
      dataModels: await ownedPluginModels(conn, slug),
      dataContent: [
        ...ownedContent.postTypes.map((t) => `post type ${t} (with its posts)`),
        ...ownedContent.taxonomies.map((t) => `taxonomy ${t} (with its terms)`),
      ],
      declarations: describePluginDeclarations(plugin.manifest),
      failureCount: Math.max(getPluginFailureCount(slug), health?.failures ?? 0),
      lastFailureAt: health?.lastFailureAt ?? null,
      crashes: health?.crashes ?? [],
      notice: await getPermissionNotice(db, slug),
    };
    if (answerNotModified(req, res, { plugin: item })) return;
    res.status(200).json({
      success: true,
      data: { plugin: item },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/plugins/:slug/settings
   * Returns declarative settings schema + current values (from plugin options store).
   */
  /**
   * GET /api/v1/plugins/:slug/diagnostics
   * Newest log lines (up to 50), host-call statistics and the failure record of one plugin.
   */
  // One active plugin's declared routes as their own OpenAPI description (task 138).
  // Public, like the merged /api/v1/openapi.json it also appears in; 404 when the
  // plugin is inactive or declares no routes.
  router.get('/:slug/openapi.json', (req: Request, res: Response) => {
    const doc = pluginOpenApiDoc(String(req.params.slug));
    if (!doc) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'This plugin publishes no API description.' } });
      return;
    }
    if (answerNotModified(req, res, doc)) return;
    res.type('application/json').send(JSON.stringify(doc));
  });

  router.get('/:slug/diagnostics', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? '');
    const level = req.query.level === undefined ? undefined : String(req.query.level);
    const search = req.query.search === undefined ? undefined : String(req.query.search).trim().toLowerCase();
    const limitRaw = req.query.limit === undefined ? undefined : String(req.query.limit);
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (
      (level !== undefined && !['info', 'warn', 'error'].includes(level)) ||
      (search !== undefined && search.length > 200) ||
      (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50))
    ) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Use level=info|warn|error, search up to 200 characters, and limit 1-50.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
    if (!plugin) {
      res.status(404).json({
        success: false,
        error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const health = (await readPluginHealth(db))[slug];
    // Pending plugin jobs (task 134): count, next run and the most-retried one.
    // Finished/dead plugin jobs are dropped by the scheduler, so there is no
    // dead-letter history to show yet — pending + attempts is what exists.
    const pendingJobs = await listPluginJobs(slug).catch(() => []);
    const diagnostics = getPluginDiagnostics(slug);
    let logs = diagnostics.logs;
    if (level) logs = logs.filter((l) => l.level === level);
    if (search) logs = logs.filter((l) => l.message.toLowerCase().includes(search));
    if (limit !== undefined) logs = logs.slice(-limit);
    const data = {
      slug,
      isActive: plugin.isActive,
      failureCount: Math.max(getPluginFailureCount(slug), health?.failures ?? 0),
      lastFailureAt: health?.lastFailureAt ?? null,
      crashes: health?.crashes ?? [],
      permissions: { declared: plugin.manifest.permissions ?? [], approved: approvedPermissions(plugin) },
      jobs: { pending: pendingJobs.length, items: pendingJobs },
      ...diagnostics,
      logs,
    };
    if (answerNotModified(req, res, data)) return;
    res.status(200).json({
      success: true,
      data,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** Clears the in-memory log lines and host-call counts (the saved failure record stays). */
  router.delete('/:slug/diagnostics', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? '');
    const { db } = getDatabase(getDbPath());
    const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
    if (!plugin) {
      res.status(404).json({
        success: false,
        error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    resetPluginDiagnostics(slug);
    await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: 'plugin.diagnostics_cleared', targetType: 'plugin', targetId: slug, details: {} });
    res.status(200).json({
      success: true,
      data: { slug, cleared: true },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/plugins/:slug/diagnostics/reset
   * Forgets the failure record, crash history and in-memory diagnostics of one
   * plugin, e.g. after fixing the cause. The plugin itself is not touched.
   */
  router.post('/:slug/diagnostics/reset', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? '');
    const { db } = getDatabase(getDbPath());
    const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
    if (!plugin) {
      res.status(404).json({
        success: false,
        error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    await clearPluginHealth(db, slug);
    resetPluginDiagnostics(slug);
    resetPluginFailureCount(slug);
    await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: 'plugin.diagnostics_reset', targetType: 'plugin', targetId: slug });
    res.status(200).json({
      success: true,
      data: { slug, failureCount: 0, lastFailureAt: null, crashes: [], ...getPluginDiagnostics(slug) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/plugins/:slug/diagnostics/dead-jobs/:id/retry
   * Queues a dead-letter job again (due now, fresh attempts) and clears its record.
   * DELETE on the same address discards the record without re-queueing.
   */
  router.post('/:slug/diagnostics/dead-jobs/:id/retry', requirePermission('plugins:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const slug = String(req.params.slug ?? '');
    const id = String(req.params.id ?? '');
    try {
      const { db } = getDatabase(getDbPath());
      const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
      const queued = plugin ? await retryDeadJob(slug, id) : null;
      if (!queued) {
        res.status(404).json({
          success: false,
          error: { code: 'DEAD_JOB_NOT_FOUND', message: 'Dead-letter job not found.', httpStatus: 404 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: 'plugin.dead_job_retried', targetType: 'plugin', targetId: slug, details: { deadJobId: id, jobId: queued.id, name: queued.name } });
      res.status(200).json({ success: true, data: queued, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:slug/diagnostics/dead-jobs/:id', requirePermission('plugins:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const slug = String(req.params.slug ?? '');
    const id = String(req.params.id ?? '');
    try {
      const { db } = getDatabase(getDbPath());
      const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
      if (!plugin || !(await discardDeadJob(slug, id))) {
        res.status(404).json({
          success: false,
          error: { code: 'DEAD_JOB_NOT_FOUND', message: 'Dead-letter job not found.', httpStatus: 404 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: 'plugin.dead_job_discarded', targetType: 'plugin', targetId: slug, details: { deadJobId: id } });
      res.status(200).json({ success: true, data: { discarded: true }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:slug/settings', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? '');
    const { db } = getDatabase(getDbPath());
    const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
    if (!plugin) {
      res.status(404).json({
        success: false,
        error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const fields = plugin.manifest.settings ?? [];
    if (!approvedPermissions(plugin).includes('admin:page') || fields.length === 0) {
      res.status(400).json({
        success: false,
        error: {
          code: 'NO_SETTINGS_PAGE',
          message: 'Plugin has no settings page, or its admin:page permission has not been approved.',
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const data = await pluginSettingsState(db, slug, fields);
    if (answerNotModified(req, res, data)) return;
    res.status(200).json({
      success: true,
      data,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PUT /api/v1/plugins/:slug/settings
   * Validates and stores declarative plugin settings into plugin options (`plugin_<slug>_<key>`).
   */
  const savePluginSettings = async (req: Request, res: Response): Promise<void> => {
    const slug = String(req.params.slug ?? '');
    const { db } = getDatabase(getDbPath());
    const plugin = (await syncPluginsWithDatabase(db, getBaseDir())).find((p) => p.manifest.slug === slug);
    if (!plugin) {
      res.status(404).json({
        success: false,
        error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const fields = plugin.manifest.settings ?? [];
    if (!approvedPermissions(plugin).includes('admin:page') || fields.length === 0) {
      res.status(400).json({
        success: false,
        error: {
          code: 'NO_SETTINGS_PAGE',
          message: 'Plugin has no settings page, or its admin:page permission has not been approved.',
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    if (Object.keys(body).length === 0) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Send at least one declared setting.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const ifMatch = req.header('if-match');
    if (ifMatch && !etagMatches(ifMatch, etagOf(await pluginSettingsState(db, slug, fields)))) {
      res.status(412).json({
        success: false,
        error: { code: 'PRECONDITION_FAILED', message: 'These settings changed since they were read. Read them again, then save.', httpStatus: 412 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const fieldByKey = new Map(fields.map((f) => [f.key, f]));

    for (const key of Object.keys(body)) {
      if (!fieldByKey.has(key)) {
        res.status(400).json({
          success: false,
          error: {
            code: 'UNDECLARED_SETTING_KEY',
            message: `Setting '${key}' is not declared in plugin.json.`,
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    const validated: Array<{ key: string; raw: string; typed: string | number | boolean }> = [];
    for (const [key, val] of Object.entries(body)) {
      const field = fieldByKey.get(key)!;
      // An empty password means "keep the saved one"; null removes it.
      if (field.type === 'password' && val === '') continue;
      if (field.type === 'password' && val === null) {
        validated.push({ key, raw: '', typed: '' });
      } else if (field.type === 'text' || field.type === 'textarea' || field.type === 'password') {
        if (typeof val !== 'string') {
          res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: `'${key}' must be a string.`, httpStatus: 400 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        if (field.maxLength !== undefined && val.length > field.maxLength) {
          res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: `'${key}' must be at most ${field.maxLength} characters.`, httpStatus: 400 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        validated.push({ key, raw: val, typed: val });
      } else if (field.type === 'number') {
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: `'${key}' must be a finite number.`, httpStatus: 400 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        if ((field.min !== undefined && val < field.min) || (field.max !== undefined && val > field.max)) {
          res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: `'${key}' must be between ${field.min ?? '-∞'} and ${field.max ?? '∞'}.`, httpStatus: 400 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        validated.push({ key, raw: String(val), typed: val });
      } else if (field.type === 'boolean') {
        if (typeof val !== 'boolean') {
          res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: `'${key}' must be a boolean.`, httpStatus: 400 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        validated.push({ key, raw: String(val), typed: val });
      } else if (field.type === 'select') {
        const opts = field.options ?? [];
        if (typeof val !== 'string' || !opts.includes(val)) {
          res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: `'${key}' must be one of: ${opts.join(', ')}.`,
              httpStatus: 400,
            },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        validated.push({ key, raw: val, typed: val });
      }
    }

    const nowIso = new Date().toISOString();
    for (const item of validated) {
      if (fieldByKey.get(item.key)?.type === 'password') {
        await writePluginSecret(db, slug, item.key, item.raw);
        continue;
      }
      const optionKey = `plugin_${slug}_${item.key}`;
      const { siteSettings } = schemaFor(db); // dialect tables: PostgreSQL stores is_public as a real boolean
      await execRun(
        db
          .insert(siteSettings)
          .values({ key: optionKey, value: item.raw, isPublic: false, updatedAt: nowIso })
          .onConflictDoUpdate({ target: siteSettings.key, set: { value: item.raw, updatedAt: nowIso } })
      );
    }
    // Settings change what a plugin shows on public pages (slots, shortcodes), so cached pages are stale.
    if (validated.length > 0) publicRouteCache.invalidateAll();

    res.set('ETag', etagOf(await pluginSettingsState(db, slug, fields)));
    res.status(200).json({
      success: true,
      data: { saved: validated.map((v) => v.key) },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  };

  router.put('/:slug/settings', requirePermission('plugins:manage'), savePluginSettings);
  router.patch('/:slug/settings', requirePermission('plugins:manage'), savePluginSettings);

  /**
   * POST /api/v1/plugins/upload
   */
  router.post(
    '/upload',
    requirePermission('plugins:manage'),
    upload.single('file'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: {
            code: 'MISSING_FILE',
            message: 'No plugin .zip file provided in multipart field "file".',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const installed = await installPluginFromZip(db, req.file.buffer, getBaseDir());
        // A replaced plugin must not keep running its old code with the old consent.
        await deactivatePluginRuntime(installed.manifest.slug, unmountPluginApiPrefix);
        // Replacing a running plugin switches it off: cached pages still hold its output.
        publicRouteCache.invalidateAll();
        await recordAudit(db, { actorId: req.userSession?.user.id ?? null, action: 'plugin.installed', targetType: 'plugin', targetId: installed.manifest.slug, details: { version: installed.manifest.version } });
        res.status(201).json({
          success: true,
          data: {
            plugin: {
              slug: installed.manifest.slug,
              name: installed.manifest.name,
              version: installed.manifest.version,
              description: installed.manifest.description,
              isBuiltin: false,
              isActive: installed.isActive,
            },
            previousVersion: installed.previousVersion ?? null,
            permissionsAdded: installed.permissionsAdded ?? [],
            requiresApproval: true,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handlePluginError(err, res, next);
      }
    }
  );

  /**
   * POST /api/v1/plugins/:slug/rollback — restore the version kept by the last update (left inactive until re-approved).
   */
  router.post(
    '/:slug/rollback',
    requirePermission('plugins:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (rejectNonEmptyBody(req, res)) return;
      try {
        const slug = String(req.params.slug);
        const { db } = getDatabase(getDbPath());
        const restored = await rollbackCustomPlugin(db, slug, getBaseDir());
        await deactivatePluginRuntime(slug, unmountPluginApiPrefix);
        publicRouteCache.invalidateAll();
        res.status(200).json({
          success: true,
          data: {
            plugin: { slug, name: restored.manifest.name, version: restored.manifest.version, isActive: restored.isActive },
            previousVersion: getPreviousPluginVersion(slug, getBaseDir()),
            requiresApproval: true,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handlePluginError(err, res, next);
      }
    }
  );

  // Flip a plugin on/off; req.body may carry grantedPermissions (consent), confirmDataChanges and confirmMigrations.
  router.post('/:slug/toggle', requirePermission('plugins:manage'), setPluginState(null));
  // Switch a plugin on (desired state, safe to retry); req.body carries grantedPermissions consent.
  router.post('/:slug/activate', requirePermission('plugins:manage'), setPluginState(true));
  // Switch a plugin off (desired state, safe to retry); req.body takes no required fields.
  router.post('/:slug/deactivate', requirePermission('plugins:manage'), setPluginState(false));

  /**
   * DELETE /api/v1/plugins/:slug
   */
  router.delete(
    '/:slug',
    requirePermission('plugins:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug);
        // Validate everything before anything is switched off or deleted: a
        // refused delete (bad input, unknown or built-in plugin, a plugin
        // other plugins require) must leave the plugin and its kept data
        // exactly as they were. `?deleteData` is only ever true or false.
        const details: InputDetail[] = unexpectedInput(req, ['deleteData']);
        if (req.query.deleteData !== undefined && req.query.deleteData !== 'true' && req.query.deleteData !== 'false') {
          details.push({ path: 'deleteData', message: "'deleteData' must be true or false." });
        }
        if (details.length > 0) {
          sendInputError(res, details);
          return;
        }
        if (!/^[a-z0-9-]+$/.test(slug)) throw new PluginError('INVALID_PLUGIN_SLUG', `Invalid plugin slug '${slug}'.`, 400);
        const { db } = getDatabase(getDbPath());
        const all = await syncPluginsWithDatabase(db, getBaseDir());
        const target = all.find((p) => p.manifest.slug === slug);
        if (!target) {
          res.status(404).json({
            success: false,
            error: { code: 'PLUGIN_NOT_FOUND', message: `Plugin '${slug}' not found.`, httpStatus: 404 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }

        const blocked = dependentsBlocking(slug, all);
        if (blocked) throw new PluginError('PLUGIN_REQUIRED_BY_OTHERS', blocked, 409);
        // The manifest can fix the choice: "keep" never removes data, "drop" always does; "ask" follows ?deleteData.
        const policy = target.manifest.uninstall ?? 'ask';
        const wantsData = policy === 'drop' || (policy === 'ask' && req.query.deleteData === 'true');
        await pluginEngine.filters.apply(lifecycleFilterName(slug, 'deactivate'), null, {}).catch(() => null);
        await deactivatePluginRuntime(slug, unmountPluginApiPrefix);
        await execRun(db.delete(schemaFor(db).siteSettings).where(eq(schemaFor(db).siteSettings.key, `plugin_version:${slug}`)));
        // ?deleteData=true also drops the plugin's own tables (a backup is taken first); by default
        // they are kept, so reinstalling the plugin finds its records again.
        const deletedModels = wantsData ? await deletePluginModels(getDatabase(getDbPath()), slug) : [];
        const deletedContent = wantsData ? await deletePluginContent(db, slug) : [];
        // What the plugin stored itself: removed with ?deleteData=true, otherwise kept and named in the answer.
        const dataDeleted = wantsData;
        const storedData = dataDeleted ? await deletePluginData(db, slug) : await describePluginData(db, slug);
        // The migration ledger goes with the data; kept data keeps its ledger,
        // so reinstalling does not re-run steps against data that stayed.
        if (dataDeleted) await deletePluginMigrations(db, slug);
        if (dataDeleted) await clearPluginHealth(db, slug);
        await dropApprovalRecords(db, slug);
        await deleteCustomPlugin(db, slug, getBaseDir());
        // Users of its roles become subscribers; then its roles and capabilities go.
        await removePluginRoles(db, slug);
        await removePluginCapabilities(db, slug);
        publicRouteCache.invalidateAll();
        res.status(200).json({
          success: true,
          data: {
            deletedSlug: slug,
            // What actually happened to the data, which the manifest policy
            // may have decided over the caller's ?deleteData choice.
            uninstallPolicy: policy,
            dataDeleted,
            deletedModels,
            deletedContent,
            ...(dataDeleted
              ? { deletedData: storedData }
              : {
                  keptData: storedData,
                  note: `Kept: ${[`${storedData.secrets} secrets`, `${storedData.options} options`, `${storedData.storage} stored values`, `${storedData.files} private files`].join(', ')}. A plugin installed later with the same name finds them again. Delete the plugin with its data to remove them.`,
                }),
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handlePluginError(err, res, next);
      }
    }
  );

  return router;
}
