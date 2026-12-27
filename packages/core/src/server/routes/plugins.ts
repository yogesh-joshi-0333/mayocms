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
import { readPluginHealth } from '../services/plugins/plugin-health.js';
import { getPluginDiagnostics } from '../services/plugins/plugin-diagnostics.js';
import { getDatabase, schemaFor, type MayoDB } from '../db/client.js';
import { deletePluginData, describePluginData, dropApprovalRecords } from '../services/plugins/plugin-data.js';
import { checkApprovedPermissions, getPermissionNotice, rememberApprovedPermissions } from '../services/plugins/plugin-approvals.js';
import { execGet, execRun } from '../db/async-adapter.js';
import { plugins, siteSettings } from '../db/schema.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { retryPaymentHooksFor } from '../services/payments/payment-service.js';
import { visiblePluginAdmin } from '../services/plugins/plugin-admin-pages.js';
import { describePluginDeclarations } from '../services/plugins/plugin-declarations.js';
import { availablePluginBlocks } from '../services/plugins/shortcodes.js';
import { noticesFor } from '../services/plugins/plugin-notices.js';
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
import { findRevocation } from '../services/marketplace/revocations.js';
import { stripAllTags } from '../services/content/html-sanitizer.js';

function getBaseDir(): string {
  return getSiteDir();
}

/** Permissions an admin actually approved: built-ins run with their manifest, others with the granted set. */
function approvedPermissions(plugin: DiscoveredPlugin): string[] {
  if (plugin.isBuiltin) return plugin.manifest.permissions ?? [];
  return getRunningPluginPermissions(plugin.manifest.slug) ?? [];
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

// Dynamic runtime router map for hot-mounted custom plugin APIs
const mountedPluginRouters = new Map<string, Router>();

export function dynamicPluginApiDispatcher(): Router {
  const dispatcher = Router();
  dispatcher.use((req: Request, res: Response, next: NextFunction) => {
    for (const [prefix, subRouter] of mountedPluginRouters.entries()) {
      const normalized = prefix.startsWith('/') ? prefix : `/${prefix}`;
      if (req.path === normalized || req.path.startsWith(`${normalized}/`)) {
        const origUrl = req.url;
        req.url = req.url.slice(normalized.length) || '/';
        subRouter(req, res, (err?: unknown) => {
          req.url = origUrl;
          next(err);
        });
        return;
      }
    }
    next();
  });
  return dispatcher;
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
    await activatePluginRuntime(db, plugin, (prefix, subRouter) => {
      mountedPluginRouters.set(prefix, subRouter);
    }).catch((err: unknown) => onError(plugin.manifest.slug, err));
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
      if (!active.has(slug)) await deactivatePluginRuntime(slug, (prefix) => mountedPluginRouters.delete(prefix));
    }
    for (const [slug, plugin] of active) {
      if (runningPlugins().get(slug) === plugin.manifest.version && !changed.has(`plugins/${slug}`)) continue;
      if (!(await keepsApprovedPermissions(db, plugin, onError))) continue;
      await activatePluginRuntime(db, plugin, (prefix, subRouter) => mountedPluginRouters.set(prefix, subRouter)).catch((err: unknown) => onError(slug, err));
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
      await deactivatePluginRuntime(slug, (prefix) => mountedPluginRouters.delete(prefix));
      await execRun(db.update(plugins).set({ isActive: false }).where(eq(plugins.slug, slug)));
      logger.warn(`Plugin '${slug}' changed its permissions, so it was deactivated. Approve the new permissions in Admin → Plugins.`);
      return;
    }
    await activatePluginRuntime(db, plugin, (prefix, subRouter) => mountedPluginRouters.set(prefix, subRouter), approved);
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
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  /**
   * GET /api/v1/plugins
   */

  /** GET starter.zip?slug=my-starter — a working starter to build your own from. */
  router.get('/starter.zip', requirePermission('plugins:manage'), (req: Request, res: Response) => {
    const raw = String(req.query.slug ?? 'my-plugin').toLowerCase();
    const slug = /^[a-z0-9-]{2,60}$/.test(raw) ? raw : 'my-plugin';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
    res.status(200).send(starterZip('plugin', slug));
  });

  /**
   * GET /api/v1/plugins/admin-pages
   * Menus and declarative pages of active plugins that the signed-in user may see.
   */
  router.get('/admin-pages', requireAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const user = req.userSession!.user;
    const active = (await syncPluginsWithDatabase(db, getBaseDir()))
      .filter((p) => p.isActive)
      .map((p) => ({ slug: p.manifest.slug, admin: p.manifest.admin }));
    res.status(200).json({
      success: true,
      data: visiblePluginAdmin(active, { roleId: user.roleId, permissions: user.permissions }),
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/plugins/blocks
   * Post-editor blocks of active plugins (each inserts one of the plugin's shortcodes).
   */
  router.get('/blocks', requireAuth(), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const active = (await syncPluginsWithDatabase(db, getBaseDir()))
      .filter((p) => p.isActive)
      .map((p) => ({ slug: p.manifest.slug, name: p.manifest.name, blocks: p.manifest.blocks }));
    res.status(200).json({ success: true, data: { items: availablePluginBlocks(active) }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/plugins/notices
   * Text notices from running plugins (ctx.admin.notice) that this user may see.
   */
  router.get('/notices', requireAuth(), (req: Request, res: Response) => {
    const user = req.userSession!.user;
    res.status(200).json({ success: true, data: { items: noticesFor({ roleId: user.roleId, permissions: user.permissions }) }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.get('/', requirePermission('plugins:manage'), async (_req: Request, res: Response) => {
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
      failureCount: Math.max(getPluginFailureCount(p.manifest.slug), health[p.manifest.slug]?.failures ?? 0),
      lastFailureAt: health[p.manifest.slug]?.lastFailureAt ?? null,
      crashes: health[p.manifest.slug]?.crashes ?? [],
      notice: notices.get(p.manifest.slug) ?? null,
    }));

    res.status(200).json({
      success: true,
      data: { items },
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
  router.get('/:slug/diagnostics', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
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
    const health = (await readPluginHealth(db))[slug];
    res.status(200).json({
      success: true,
      data: {
        slug,
        isActive: plugin.isActive,
        failureCount: Math.max(getPluginFailureCount(slug), health?.failures ?? 0),
        lastFailureAt: health?.lastFailureAt ?? null,
        crashes: health?.crashes ?? [],
        ...getPluginDiagnostics(slug),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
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

    const values: Record<string, string | number | boolean> = {};
    /** Password settings that have a value. The value itself never leaves the server. */
    const passwordsSet: string[] = [];
    for (const field of fields) {
      const password = field.type === 'password';
      if (password) {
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

    res.status(200).json({
      success: true,
      data: { fields, values, passwordsSet },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PUT /api/v1/plugins/:slug/settings
   * Validates and stores declarative plugin settings into plugin options (`plugin_<slug>_<key>`).
   */
  router.put('/:slug/settings', requirePermission('plugins:manage'), async (req: Request, res: Response) => {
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

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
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

    res.status(200).json({
      success: true,
      data: { saved: validated.map((v) => v.key) },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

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
        await deactivatePluginRuntime(installed.manifest.slug, (prefix) => {
          mountedPluginRouters.delete(prefix);
        });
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
      try {
        const slug = String(req.params.slug);
        const { db } = getDatabase(getDbPath());
        const restored = await rollbackCustomPlugin(db, slug, getBaseDir());
        await deactivatePluginRuntime(slug, (prefix) => {
          mountedPluginRouters.delete(prefix);
        });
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

  /**
   * POST /api/v1/plugins/:slug/toggle
   */
  router.post(
    '/:slug/toggle',
    requirePermission('plugins:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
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

        const nextState = !target.isActive;
        let warning: string | undefined;
        // plugin.json "requires": switch on only after its required plugins; a required plugin stays on.
        const blocked = nextState ? missingRequirements(target, discovered) : dependentsBlocking(slug, discovered);
        if (blocked) throw new PluginError(nextState ? 'PLUGIN_REQUIREMENTS_MISSING' : 'PLUGIN_REQUIRED_BY_OTHERS', blocked, 409);
        const declaredPermissions = target.manifest.permissions ?? [];

        if (nextState && !target.isBuiltin) {
          // A plugin the marketplace withdrew (signed revocation list) stays off.
          const revoked = await findRevocation(db, slug, target.manifest.version);
          if (revoked) throw new PluginError('PLUGIN_REVOKED', `'${slug}' was withdrawn by the marketplace and cannot be switched on. ${stripAllTags(revoked.reason)}`, 409);
          const granted = req.body?.grantedPermissions as unknown;
          if (!Array.isArray(granted) || !permissionSetsMatch(granted.map(String), declaredPermissions)) {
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
          await rememberApprovedPermissions(db, slug, granted.map(String));
          // Its capabilities (plugin.json "capabilities") become permissions in the roles editor.
          await syncPluginCapabilities(db, slug, target.manifest.capabilities ?? []);
          await syncPluginRoles(db, slug, target.manifest.roles ?? []);
          if (granted.map(String).includes('content:types')) await syncPluginContent(db, slug, target.manifest.content);
          // The plugin's own tables (plugin.json "models"), created or upgraded at consent time.
          // Changes that can delete records need confirmDataChanges (a backup is taken first).
          if (target.manifest.models?.length && granted.map(String).includes('models:own')) {
            await syncPluginModels(getDatabase(getDbPath()), slug, pluginModelInputs(slug, target.manifest.models), {
              confirm: req.body?.confirmDataChanges === true,
            });
          }
          await activatePluginRuntime(
            db,
            target,
            (prefix, subRouter) => {
              mountedPluginRouters.set(prefix, subRouter);
            },
            granted.map(String)
          );
          // Payment hooks that waited while the plugin was off are delivered now.
          if (granted.map(String).includes('payments:checkout')) void retryPaymentHooksFor(getDatabase(getDbPath()), slug).catch(() => undefined);
          // Lifecycle: the plugin's activate({ version, previousVersion }) export, e.g. to upgrade its data.
          const versionKey = `plugin_version:${slug}`;
          const { siteSettings } = schemaFor(db);
          const previousVersion = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, versionKey))))?.value ?? null;
          const failed = await pluginEngine.runLifecycle(lifecycleFilterName(slug, 'activate'), { version: target.manifest.version, previousVersion });
          if (failed) {
            // The old version stays recorded, so activate() runs again next time.
            warning = `The plugin is active, but its activate() step failed: ${failed.slice(0, 300)} Turn it off and on to try again.`;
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
            mountedPluginRouters.delete(prefix);
          });
          if (target.manifest.apiPrefix) {
            mountedPluginRouters.delete(target.manifest.apiPrefix);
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
          data: { slug, isActive: nextState, ...(warning ? { warning } : {}) },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handlePluginError(err, res, next);
      }
    }
  );

  /**
   * DELETE /api/v1/plugins/:slug
   */
  router.delete(
    '/:slug',
    requirePermission('plugins:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const slug = String(req.params.slug);
        const all = await syncPluginsWithDatabase(db, getBaseDir());
        const blocked = dependentsBlocking(slug, all);
        if (blocked) throw new PluginError('PLUGIN_REQUIRED_BY_OTHERS', blocked, 409);
        // The manifest can fix the choice: "keep" never removes data, "drop" always does; "ask" follows ?deleteData.
        const policy = all.find((p) => p.manifest.slug === slug)?.manifest.uninstall ?? 'ask';
        const wantsData = policy === 'drop' || (policy === 'ask' && req.query.deleteData === 'true');
        await pluginEngine.filters.apply(lifecycleFilterName(slug, 'deactivate'), null, {}).catch(() => null);
        await deactivatePluginRuntime(slug, (prefix) => {
          mountedPluginRouters.delete(prefix);
        });
        await execRun(db.delete(schemaFor(db).siteSettings).where(eq(schemaFor(db).siteSettings.key, `plugin_version:${slug}`)));
        // ?deleteData=true also drops the plugin's own tables (a backup is taken first); by default
        // they are kept, so reinstalling the plugin finds its records again.
        const deletedModels = wantsData ? await deletePluginModels(getDatabase(getDbPath()), slug) : [];
        const deletedContent = wantsData ? await deletePluginContent(db, slug) : [];
        // What the plugin stored itself: removed with ?deleteData=true, otherwise kept and named in the answer.
        const dataDeleted = wantsData;
        const storedData = dataDeleted ? await deletePluginData(db, slug) : await describePluginData(db, slug);
        await dropApprovalRecords(db, slug);
        await deleteCustomPlugin(db, slug, getBaseDir());
        // Users of its roles become subscribers; then its roles and capabilities go.
        await removePluginRoles(db, slug);
        await removePluginCapabilities(db, slug);
        res.status(200).json({
          success: true,
          data: {
            deletedSlug: slug,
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
