/**
 * @module services/plugins/plugin-loader.ts
 * @description Scans built-in (`src/plugins/`) and uploaded (`plugins/`) directories
 * for `plugin.json` manifests, installs `.zip` plugins, syncs with SQLite, and
 * hot-mounts active plugin routes/hooks.
 *
 * Related: TASK-602, FR-PLUGIN-001
 */

import { plainIssueMessage } from '../../http/validation-message.js';
import { PluginAdminSchema } from './plugin-admin-pages.js';
import { CapabilitiesSchema } from './plugin-capabilities.js';
import { PluginRolesSchema, setUserPluginRole } from './plugin-roles.js';
import { PluginBlocksSchema, releasePluginShortcodes } from './shortcodes.js';
import { releasePluginPages } from './plugin-pages.js';
import { releaseVisitor } from './plugin-visitor.js';
import { forgetPluginRoutes, notePluginRoutes } from './plugin-routes-registry.js';
import { PluginAssetsSchema, registerPluginAssets, releasePluginAssets } from './plugin-assets.js';
import { PluginContentSchema } from './plugin-content.js';
import { PluginApiSchema, clearPluginApi, registerPluginApi } from './plugin-openapi.js';
import { cancelJob, deletePluginJobs, scheduleJob, stopPluginSchedules } from './plugin-schedules.js';
import { grantLevel, hasLevel, listLevels, postRestriction, restrictPost, revokeLevel } from './plugin-members.js';
import { clearPluginNotice, clearPluginNotices, setPluginNotice } from './plugin-notices.js';
import { sendMail } from '../email/mailer.js';
import { EMAIL_HTML_MAX, htmlToText, sanitizeEmailHtml } from '../email/email-html.js';
import { createDownloadToken, deletePluginFile, listPluginFiles, putPluginFile, resolvePluginFile } from './plugin-files.js';
import { getLocaleConfig } from '../content/i18n-service.js';
import { cancelOrderSubscription, configuredBuiltinProviders, createCheckout, enabledCurrencies, getOrder, refundOrder, type AdminOrder } from '../payments/payment-service.js';

import { MAX_PLUGIN_MODELS, ownModelSlug, pluginModelInputs } from './plugin-models.js';
import { getDatabase, schemaFor, MayoDB } from '../../db/client.js';
import { adjustRecordNumber, createRecord, deleteRecord, getRecord, listRecords, updateRecord } from '../schema/model-service.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Router } from 'express';
import { and, desc, eq, or } from 'drizzle-orm';
import { z } from 'zod';

import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { getSiteDir, PACKAGE_DIR } from '../../config/paths.js';
import { plugins, posts, siteSettings } from '../../db/schema.js';
import { validateManifestPermissions } from './plugin-permissions.js';
import { safePluginFetch } from './plugin-http.js';
import { removeRouteActionsForPlugin } from './route-actions.js';
import { numberFor } from '../payments/sequences.js';
import { listPaymentGateways, removePaymentGatewaysForPlugin } from '../payments/gateway-registry.js';
import { extractPackageZip } from '../shared/zip-utils.js';
import { forgetFolders, keepFolders } from '../shared/kept-folders.js';
import {
  activatePluginInWorkerSandbox,
  scanPackageSecurity,
  type SandboxedPluginHandle,
  type SecurityScanReport,
} from '../shared/security-scanner.js';

import { recordPluginHealthFailure } from './plugin-health.js';
import { decryptSecret, encryptSecret, secretKeyConfigured } from '../ai/secret-box.js';
import { recordPluginHostCall } from './plugin-diagnostics.js';
import { activePluginLimitMessage, maxActivePlugins, secretHostsAllow, DRAFTS_PER_HOUR, FETCH_PER_HOUR, RPC_PER_MINUTE, takeHourlyToken, takeWindowToken } from './plugin-limits.js';
import { reservedPluginSlugMessage } from './plugin-reserved.js';
import { deletePluginStorageValue, setPluginOptionValue, setPluginStorageValue } from './plugin-data.js';
import { mountPluginApiRouter, unmountPluginApiPrefix } from './plugin-api-routers.js';
const activePluginWorkers = new Map<string, SandboxedPluginHandle>();
const mountedPrefixesBySlug = new Map<string, Set<string>>();
// Permissions each running plugin was started with (the approved set); used by the dev watcher.
const runningPermissionsBySlug = new Map<string, string[]>();
const runningVersionBySlug = new Map<string, string>();
const pluginFailureCounts = new Map<string, number>();

export function getPluginFailureCount(slug: string): number {
  return pluginFailureCounts.get(slug) ?? 0;
}

export function recordPluginFailure(slug: string): void {
  pluginFailureCounts.set(slug, (pluginFailureCounts.get(slug) ?? 0) + 1);
}

/** Forgets the in-memory failure count (diagnostics reset after a fix). */
export function resetPluginFailureCount(slug: string): void {
  pluginFailureCounts.delete(slug);
}

/** Approved permissions of a running third-party plugin, or undefined if it isn't running. */
/** Third-party plugins this process runs, with their version. */
export function runningPlugins(): ReadonlyMap<string, string> {
  return runningVersionBySlug;
}

export function getRunningPluginPermissions(slug: string): string[] | undefined {
  return runningPermissionsBySlug.get(slug);
}
import { pluginEngine, type PluginEngine } from './plugin-engine.js';
import { incompatibility, isMayoRange } from '../shared/mayo-range.js';
import { isSecretSettingKey } from '../shared/secret-settings.js';
import { callPluginService, SERVICE_NAME } from './plugin-services.js';
import { createPluginPost } from './plugin-posts.js';

/** Emails a plugin may send per hour (ctx.mail.send). */
export const MAIL_PER_HOUR = 50;
const mailWindows = new Map<string, { start: number; count: number }>();
function takeMailToken(plugin: string, now = Date.now()): boolean {
  const w = mailWindows.get(plugin);
  if (!w || now - w.start >= 3_600_000) {
    mailWindows.set(plugin, { start: now, count: 1 });
    return true;
  }
  if (w.count >= MAIL_PER_HOUR) return false;
  w.count += 1;
  return true;
}

const FORBIDDEN_SETTING_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SECRET_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/**
 * One exact host a secret may be sent to (Audit 213): a host name or IPv4 address,
 * optionally with a port — the same shape as an `http:fetch:<host>` permission.
 * No scheme, path, userinfo or wildcard, so the consent screen names exactly
 * where the secret can go.
 */
const SecretHostSchema = z
  .string()
  // `:443` is dropped: URL.host never carries the default HTTPS port, so a
  // host written with it could otherwise never match and the secret would
  // always be refused. Other ports stay and must match exactly.
  .transform((h) => h.trim().toLowerCase().replace(/\.$/, '').replace(/:443$/, ''))
  .refine((h) => {
    const m = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)(?::(\d{1,5}))?$/.test(h);
    if (!m) return false;
    const port = h.includes(':') ? Number(h.slice(h.lastIndexOf(':') + 1)) : null;
    return port === null || (port >= 1 && port <= 65535);
  }, 'Secret hosts must be exact host names, optionally with a port (no scheme, path or wildcard).');
/** Where a plugin's secret is stored. Only ctx.http.fetch ({{secret:name}}) and ctx.secrets.get (`secrets:read`) read it. */
/** A ':' cannot be part of a plugin slug, so no plugin option (`plugin_<slug>_<name>`) can ever be this key. */
export const pluginSecretKey = (slug: string, name: string) => `plugin_secret:${slug}:${name}`;
/** The key secrets had before: for the plugin `my-shop` it was also the key of the option `shop_secret_x` of the plugin `my`. */
const legacyPluginSecretKey = (slug: string, name: string) => `plugin_${slug.replace(/-/g, '_')}_secret_${name.replace(/-/g, '_')}`;

const SEALED = 'enc1:';
const sealPurpose = (slug: string, name: string) => `plugin-secret:${slug}:${name}`;
/** Seals a secret with AES-GCM when `MAYO_SECRET_KEY` is set (bound to the plugin and name); otherwise it stays as before. */
export function sealPluginSecret(slug: string, name: string, value: string): string {
  return secretKeyConfigured() ? SEALED + encryptSecret(value, sealPurpose(slug, name)) : value;
}
/** Opens a stored secret; a value written before sealing existed is returned as it is. */
export function openPluginSecret(slug: string, name: string, stored: string): string {
  return stored.startsWith(SEALED) ? decryptSecret(stored.slice(SEALED.length), sealPurpose(slug, name)) : stored;
}

/**
 * The value of one of the plugin's secrets, or null. A secret stored under the old key is moved to the new one on
 * the first read (never lost, and no plugin option can reach it any more).
 */
export async function readPluginSecret(db: MayoDB, slug: string, name: string): Promise<string | null> {
  const { siteSettings } = schemaFor(db);
  const current = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, pluginSecretKey(slug, name))));
  if (current) return openPluginSecret(slug, name, current.value);
  const legacyKey = legacyPluginSecretKey(slug, name);
  const old = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, legacyKey)));
  if (!old) return null;
  const nowIso = new Date().toISOString();
  await execRun(db.insert(siteSettings).values({ key: pluginSecretKey(slug, name), value: sealPluginSecret(slug, name, old.value), isPublic: false, updatedAt: nowIso }).onConflictDoNothing());
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, legacyKey)));
  return old.value;
}

/** Stores a secret and drops its old-key copy. */
export async function writePluginSecret(db: MayoDB, slug: string, name: string, value: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const nowIso = new Date().toISOString();
  const sealed = sealPluginSecret(slug, name, value);
  await execRun(
    db
      .insert(siteSettings)
      .values({ key: pluginSecretKey(slug, name), value: sealed, isPublic: false, updatedAt: nowIso })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: sealed, updatedAt: nowIso } })
  );
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, legacyPluginSecretKey(slug, name))));
}

export const PluginSettingFieldSchema = z
  .object({
    key: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .refine((k) => !FORBIDDEN_SETTING_KEYS.has(k), 'Reserved setting key.'),
    label: z.string().min(1).max(100),
    type: z.enum(['text', 'textarea', 'number', 'boolean', 'select', 'password']),
    options: z.array(z.string()).optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    /** Number fields only: the smallest / largest value the settings page accepts. */
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    /** Text, textarea and password fields only: longest accepted value (1-20000). */
    maxLength: z.number().int().min(1).max(20_000).optional(),
  })
  .superRefine((field, ctx) => {
    if (field.type === 'select' && !field.options?.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Select fields need at least one option.' });
    }
    // A password is stored as the plugin's own secret: the plugin uses it as {{secret:<key>}} in ctx.http.fetch.
    if (field.type === 'password' && (field.default !== undefined || !SECRET_NAME.test(field.key))) {
      ctx.addIssue({ code: 'custom', path: ['key'], message: 'Password settings have no default, and a key of lowercase letters, numbers, "-" and "_" (max 64).' });
    }
    if ((field.min !== undefined || field.max !== undefined) && field.type !== 'number') {
      ctx.addIssue({ code: 'custom', path: ['min'], message: 'min/max are only for number fields.' });
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      ctx.addIssue({ code: 'custom', path: ['max'], message: 'max must not be smaller than min.' });
    }
    if (field.maxLength !== undefined && !['text', 'textarea', 'password'].includes(field.type)) {
      ctx.addIssue({ code: 'custom', path: ['maxLength'], message: 'maxLength is only for text, textarea and password fields.' });
    }
    if (typeof field.default === 'string' && field.maxLength !== undefined && field.default.length > field.maxLength) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: 'Default is longer than maxLength.' });
    }
    if (typeof field.default === 'number' && ((field.min !== undefined && field.default < field.min) || (field.max !== undefined && field.default > field.max))) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: 'Default is outside min/max.' });
    }
    if (field.default === undefined) return;
    const expected = field.type === 'number' ? 'number' : field.type === 'boolean' ? 'boolean' : 'string';
    const ok =
      typeof field.default === expected &&
      (field.type !== 'number' || Number.isFinite(field.default)) &&
      (field.type !== 'select' || (field.options ?? []).includes(field.default as string));
    if (!ok) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: `Default does not fit a ${field.type} field.` });
    }
  });

export type PluginSettingField = z.infer<typeof PluginSettingFieldSchema>;

/** A hook a plugin provides: a name, or { name, description }. */
/** True for an http(s) URL with a host (manifest homepage/repository; never javascript:/data:). */
const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0;
  } catch {
    return false;
  }
};

const PROVIDED_HOOK_NAME = /^[a-z0-9_]+(?:[._-][a-z0-9_]+)*$/;
const ProvidedHookSchema = z.union([
  z.string().regex(PROVIDED_HOOK_NAME).max(64),
  z.object({ name: z.string().regex(PROVIDED_HOOK_NAME).max(64), description: z.string().max(300).optional() }),
]);

export const PluginManifestSchema = z.object({
  /** 2 for Plugin Platform v2 manifests; optional (every v2 field is optional, so v1 manifests still work). */
  manifestVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  version: z.string().min(1),
  /** Which Mayo versions this works on, e.g. ">=0.1.0 <2". Checked on install and activation. */
  mayo: z.string().max(60).refine(isMayoRange, 'mayo must be a version range such as ">=0.1.0".').optional(),
  /** Plugins this one needs, e.g. [{ slug: "shop", version: ">=1.2" }]: checked on activation; they start first. */
  requires: z
    .array(
      z.object({
        slug: z.string().regex(/^[a-z0-9-]+$/),
        version: z.string().max(60).refine(isMayoRange, 'requires version must be a range such as ">=1.0.0".').optional(),
      })
    )
    .max(20)
    .optional(),
  /** What deleting the plugin does with the data it owns: ask the admin (default), always keep it, or always remove it. */
  uninstall: z.enum(['ask', 'keep', 'drop']).optional(),
  /**
   * Declarative data-migration steps (task 135b), run in order on activation
   * through the plugin's sandboxed `migrate(ctx, { stepId, ... })` export and
   * recorded in `plugin_migrations`, so each step runs once. A step marked
   * `destructive` (it can delete or rewrite existing data) needs the admin's
   * explicit confirm before activation; ids are forever — renaming a step
   * makes it a new step, and changing a step's description/destructive flag
   * after it ran is refused as drift.
   */
  migrations: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
        description: z.string().min(1).max(300).optional(),
        destructive: z.boolean().optional().default(false),
      })
    )
    .max(100)
    .refine((l) => new Set(l.map((x) => x.id)).size === l.length, 'Migration step ids must be unique.')
    .optional(),
  description: z.string().optional().default(''),
  author: z.string().optional().default('mayo'),
  /** SPDX-style licence name (e.g. "MIT", "GPL-2.0-or-later"); shown to admins, checked by plugin:certify. */
  license: z.string().trim().min(1).max(60).optional(),
  /** Plugin home page / source repository (http(s) only); shown to admins, checked by plugin:certify. */
  homepage: z.string().max(300).refine(isHttpUrl, 'homepage must be an http(s) URL.').optional(),
  repository: z.string().max(300).refine(isHttpUrl, 'repository must be an http(s) URL.').optional(),
  entry: z.string().optional().default('index.ts'),
  defaultActive: z.boolean().optional().default(false),
  apiPrefix: z.string().optional(),
  adminPath: z.string().optional(),
  adminLabel: z.string().optional(),
  permissions: z.array(z.string()).optional().default([]),
  settings: z
    .array(PluginSettingFieldSchema)
    .refine((fields) => new Set(fields.map((f) => f.key)).size === fields.length, 'Setting keys must be unique.')
    .optional(),
  /**
   * Hooks this plugin fires for other plugins (Hooks v2): names without the slug prefix; the full
   * name is `<slug>/<name>`. A plugin may only emit/apply hooks it declares here.
   */
  provides: z
    .object({
      actions: z.array(ProvidedHookSchema).max(100).optional().default([]),
      filters: z.array(ProvidedHookSchema).max(100).optional().default([]),
      /** Services other plugins may call with the permission `services:<slug>/<name>` (plugin-services.ts). */
      services: z
        .array(z.object({ name: z.string().regex(SERVICE_NAME), description: z.string().min(1).max(300) }))
        .max(20)
        .optional(),
    })
    .optional(),
  /** Admin menus and pages, rendered by Mayo from this description (no plugin code in the admin). */
  admin: PluginAdminSchema.optional(),
  /** The plugin's own tables, in the Model Builder format (checked by pluginModelInputs; needs models:own). */
  models: z.array(z.record(z.string(), z.unknown())).max(MAX_PLUGIN_MODELS).optional(),
  /** Permissions this plugin adds to the roles editor, named `<slug>:<name>`. */
  capabilities: CapabilitiesSchema.optional(),
  /** Roles like "customer" or "student" (id `<slug>-<name>`), limited to subscriber + own capabilities. */
  roles: PluginRolesSchema.optional(),
  /** Post-editor blocks: a settings form that inserts one of this plugin's shortcodes. */
  blocks: PluginBlocksSchema.optional(),
  /** CSS, images and fonts in assets/, served at /plugin-assets/<slug>/ (never JavaScript). */
  assets: PluginAssetsSchema.optional(),
  /** Post types (with fields) and taxonomies, like register_post_type; needs content:types. */
  content: PluginContentSchema.optional(),
  /** REST routes it mounts under /api/v1/<slug>, published in the OpenAPI description; needs rest:register. */
  api: PluginApiSchema.optional(),
  /**
   * Secrets the plugin keeps (API keys, tokens): listed on the consent screen; read with
   * `secrets:read`. `hosts` ties a `{{secret:name}}` placeholder to those exact hosts
   * (Audit 213); without it the placeholder works for every host the plugin may call.
   */
  secrets: z
    .array(
      z.object({
        name: z.string().regex(SECRET_NAME),
        label: z.string().min(1).max(100),
        description: z.string().max(300).optional(),
        hosts: z
          .array(SecretHostSchema)
          .max(10)
          .refine((l) => new Set(l).size === l.length, 'Secret hosts must be unique.')
          .optional(),
      })
    )
    .max(20)
    .refine((l) => new Set(l.map((x) => x.name)).size === l.length, 'Secret names must be unique.')
    .optional(),
  /**
   * One-off background jobs this plugin may queue with `ctx.schedules.at`
   * (task 139): listed on the consent screen. When declared, queueing an
   * undeclared job name is refused; plugins that declare none keep the old
   * behaviour. Still needs the `schedules` permission.
   */
  jobs: z
    .array(z.object({ name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), description: z.string().min(1).max(300).optional() }))
    .max(50)
    .refine((l) => new Set(l.map((x) => x.name)).size === l.length, 'Job names must be unique.')
    .optional(),
  /**
   * Dashboard widgets (task 155): cards Mayo renders on the admin dashboard
   * from this description (no plugin code in the admin). `permission` limits
   * who sees the card; without it any signed-in admin user does.
   */
  dashboardWidgets: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
        title: z.string().min(1).max(80),
        description: z.string().min(1).max(300).optional(),
        permission: z.string().regex(/^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)*$/).max(80).optional(),
      })
    )
    .max(10)
    .refine((l) => new Set(l.map((x) => x.id)).size === l.length, 'Widget ids must be unique.')
    .optional(),
});

const MAX_HOOK_PAYLOAD = 64 * 1024;
const MAX_HOOK_DEPTH = 32;
/**
 * Hook calls a plugin has in flight. Plugins firing hooks at each other in a loop pile these up
 * quickly; past the limit further calls are refused (each listener also keeps its 1 s timeout).
 */
const hookDepth = new Map<string, number>();

async function withHookDepth<T>(slug: string, run: () => Promise<T>): Promise<T> {
  const depth = hookDepth.get(slug) ?? 0;
  if (depth >= MAX_HOOK_DEPTH) throw new Error(`Plugin "${slug}" has ${MAX_HOOK_DEPTH} hook calls in flight (a loop between plugins?).`);
  hookDepth.set(slug, depth + 1);
  try {
    return await run();
  } finally {
    hookDepth.set(slug, Math.max(0, (hookDepth.get(slug) ?? 1) - 1));
  }
}

/** Full name of a hook a plugin provides. */
export function providedHookName(slug: string, name: string): string {
  return `${slug}/${name}`;
}

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** JSON Schema of plugin.json (published as docs/plugins/plugin.schema.json; editors use it for autocomplete). */
export function pluginManifestJsonSchema(): Record<string, unknown> {
  return {
    $id: 'https://mayo.devyogesh.com/schemas/plugin.schema.json',
    title: 'Mayo plugin.json',
    ...(z.toJSONSchema(PluginManifestSchema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>),
  };
}

export interface DiscoveredPlugin {
  manifest: PluginManifest;
  directory: string;
  isBuiltin: boolean;
  isActive: boolean;
  sandboxed: boolean;
  security: SecurityScanReport;
  /** Set by install/rollback: the version kept for rollback, and permissions an update newly requests. */
  previousVersion?: string | null;
  permissionsAdded?: string[];
}

export interface PluginContext {
  engine: PluginEngine;
  db: MayoDB;
  createRouter: () => Router;
  mountApiRouter: (prefix: string, router: Router) => void;
}

export type PluginRegisterFn = (ctx: PluginContext) => void | Promise<void>;

export class PluginError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'PluginError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function scanDirectoryForManifests(
  dir: string,
  isBuiltin: boolean
): Array<{ manifest: PluginManifest; directory: string; isBuiltin: boolean }> {
  if (!existsSync(dir)) return [];

  const results: Array<{ manifest: PluginManifest; directory: string; isBuiltin: boolean }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(dir, entry.name, 'plugin.json');
    if (!existsSync(manifestPath)) continue;

    try {
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
      const parsed = PluginManifestSchema.safeParse(raw);
      if (parsed.success) {
        results.push({
          manifest: parsed.data,
          directory: join(dir, entry.name),
          isBuiltin,
        });
      }
    } catch {
      // Skip malformed plugin.json
    }
  }
  return results;
}

export function getBuiltinPluginsDir(): string {
  const srcPlugins = join(PACKAGE_DIR, 'src', 'plugins');
  if (existsSync(srcPlugins)) return srcPlugins;
  return join(PACKAGE_DIR, 'dist', 'plugins');
}

export function getCustomPluginsDir(
  baseDir: string = getSiteDir()
): string {
  return join(baseDir, 'plugins');
}

export async function syncPluginsWithDatabase(
  db: MayoDB,
  baseDir: string = getSiteDir()
): Promise<DiscoveredPlugin[]> {
  const builtin = scanDirectoryForManifests(getBuiltinPluginsDir(), true);
  const custom = scanDirectoryForManifests(getCustomPluginsDir(baseDir), false);

  const bySlug = new Map<string, { manifest: PluginManifest; directory: string; isBuiltin: boolean }>();
  for (const item of [...builtin, ...custom]) {
    bySlug.set(item.manifest.slug, item);
  }

  const nowIso = new Date().toISOString();
  const result: DiscoveredPlugin[] = [];

  for (const item of bySlug.values()) {
    const existing = await execGet(db.select().from(plugins).where(eq(plugins.slug, item.manifest.slug)));
    if (!existing) {
      await execRun(db.insert(plugins)
        .values({
          slug: item.manifest.slug,
          name: item.manifest.name,
          version: item.manifest.version,
          // defaultActive counts for built-in plugins only: a folder copied in by hand needs the permission screen.
          isActive: item.isBuiltin ? item.manifest.defaultActive : false,
          configJson: JSON.stringify({}),
          installedAt: nowIso,
        }));
    }

    const record = (await execGet(db.select().from(plugins).where(eq(plugins.slug, item.manifest.slug))))!;
    const security: SecurityScanReport = item.isBuiltin
      ? { status: 'safe', scannedFiles: 1, findings: [] }
      : scanPackageSecurity(item.directory, 'plugin');
    result.push({
      ...item,
      isActive: record.isActive,
      sandboxed: !item.isBuiltin,
      security,
    });
  }

  return result;
}

export async function installPluginFromZip(
  db: MayoDB,
  zipBuffer: Buffer,
  baseDir: string = getSiteDir()
): Promise<DiscoveredPlugin> {
  const customDir = getCustomPluginsDir(baseDir);
  mkdirSync(customDir, { recursive: true });

  let parsedManifest: PluginManifest | null = null;
  let previousVersion: string | null = null;
  let permissionsAdded: string[] = [];

  let security!: ReturnType<typeof scanPackageSecurity>;
  const { targetDir } = extractPackageZip(zipBuffer, 'plugin.json', (manifestRaw) => {
    let json: unknown;
    try {
      json = JSON.parse(manifestRaw);
    } catch {
      throw new PluginError('INVALID_PLUGIN_MANIFEST', 'plugin.json is not valid JSON.');
    }

    const parsed = PluginManifestSchema.safeParse(json);
    if (!parsed.success) {
      throw new PluginError(
        'INVALID_PLUGIN_MANIFEST',
        `Invalid plugin.json: ${parsed.error.issues.map((i) => plainIssueMessage(i)).join(' ')}`
      );
    }

    if (!SEMVER_RE.test(parsed.data.version)) {
      throw new PluginError('INVALID_PLUGIN_MANIFEST', `plugin.json version "${parsed.data.version}" must be a semantic version such as 1.2.3.`);
    }

    const unfit = incompatibility(parsed.data.name, parsed.data.mayo);
    if (unfit) throw new PluginError('INCOMPATIBLE_MAYO', unfit);

    const reserved = reservedPluginSlugMessage(parsed.data.slug);
    if (reserved) throw new PluginError('RESERVED_PLUGIN_SLUG', reserved);

    const permCheck = validateManifestPermissions(parsed.data.permissions ?? []);
    if (!permCheck.valid) {
      throw new PluginError(
        'INVALID_PLUGIN_PERMISSIONS',
        `Unknown or disallowed permissions in plugin.json: ${permCheck.invalid.join(', ')}`
      );
    }

    if (parsed.data.models?.length) {
      if (!(parsed.data.permissions ?? []).includes('models:own')) {
        throw new PluginError('INVALID_PLUGIN_MANIFEST', 'Plugins with "models" must request the "models:own" permission.');
      }
      try {
        pluginModelInputs(parsed.data.slug, parsed.data.models);
      } catch (err) {
        throw new PluginError('INVALID_PLUGIN_MANIFEST', err instanceof Error ? err.message : String(err));
      }
    }

    const content = parsed.data.content;
    if ((content?.postTypes.length ?? 0) + (content?.taxonomies.length ?? 0) > 0 && !(parsed.data.permissions ?? []).includes('content:types')) {
      throw new PluginError('INVALID_PLUGIN_MANIFEST', 'Plugins with "content" must request the "content:types" permission.');
    }
    const ownCaps = new Set((parsed.data.capabilities ?? []).map((c) => `${parsed.data.slug}:${c.name}`));
    for (const role of parsed.data.roles ?? []) {
      const missing = role.capabilities.find((c) => c.startsWith(`${parsed.data.slug}:`) && !ownCaps.has(c));
      if (missing) throw new PluginError('INVALID_PLUGIN_MANIFEST', `Role "${role.name}" uses capability "${missing}", which plugin.json "capabilities" does not declare.`);
    }
    const declared = new Set((parsed.data.models ?? []).map((m) => m.slug));
    const menuModels = (parsed.data.admin?.menu ?? []).flatMap((m) => m.children.flatMap((c) => (c.model ? [c.model] : [])));
    const unknownModel = menuModels.find((m) => !declared.has(m));
    const ownTaxonomies = new Set((parsed.data.content?.taxonomies ?? []).map((t) => t.slug));
    const unknownTaxonomy = (parsed.data.admin?.menu ?? []).flatMap((m) => m.children.flatMap((c) => (c.taxonomy ? [c.taxonomy] : []))).find((t) => !ownTaxonomies.has(t));
    if (unknownTaxonomy) {
      throw new PluginError('INVALID_PLUGIN_MANIFEST', `Admin menu links to taxonomy "${unknownTaxonomy}", which plugin.json "content.taxonomies" does not declare.`);
    }
    if (unknownModel) {
      throw new PluginError('INVALID_PLUGIN_MANIFEST', `Admin menu links to model "${unknownModel}", which plugin.json "models" does not declare.`);
    }

    parsedManifest = parsed.data;
    return join(customDir, parsed.data.slug);
  }, (stagingDir) => {
    if (!parsedManifest!.entry.endsWith('.cjs') && !parsedManifest!.entry.endsWith('.js')) {
      throw new PluginError(
        'UNSUPPORTED_PLUGIN_ENTRY',
        'Uploaded third-party plugins must use a .cjs or .js entry file (raw .ts/.mjs host imports are disabled for security).',
        400
      );
    }

    security = scanPackageSecurity(stagingDir, 'plugin');
    const prevManifest = readManifestAt(join(customDir, parsedManifest!.slug));
    if (prevManifest) {
      previousVersion = prevManifest.version;
      const before = new Set(prevManifest.permissions ?? []);
      permissionsAdded = (parsedManifest!.permissions ?? []).filter((p) => !before.has(p));
    }
    if (security.status === 'blocked') {
      const reasons = security.findings
        .filter((f) => f.severity === 'critical')
        .map((f) => `${f.file}: ${f.message}`)
        .join('; ');
      throw new PluginError(
        'SECURITY_VIOLATION',
        `Plugin upload blocked by security scanner: ${reasons}`,
        403
      );
    }
  }, (target) => join(customDir, PREVIOUS_DIR, basename(target)));

  const nowIso = new Date().toISOString();
  await execRun(db.insert(plugins)
    .values({
      slug: parsedManifest!.slug,
      name: parsedManifest!.name,
      version: parsedManifest!.version,
      isActive: false,
      configJson: JSON.stringify({}),
      installedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: plugins.slug,
      // New code may request new permissions: require fresh admin consent on re-upload.
      set: {
        name: parsedManifest!.name,
        version: parsedManifest!.version,
        isActive: false,
      },
    }));
  // After the consent is withdrawn above: no other copy may start the new code with the old consent.
  const slug = parsedManifest!.slug;
  await keepFolders(db, [`plugins/${slug}`, ...(previousVersion ? [`plugins/${PREVIOUS_DIR}/${slug}`] : [])], baseDir);

  const record = (await execGet(db.select().from(plugins).where(eq(plugins.slug, parsedManifest!.slug))))!;
  return {
    manifest: parsedManifest!,
    directory: targetDir,
    isBuiltin: false,
    isActive: record.isActive,
    sandboxed: true,
    security,
    previousVersion,
    permissionsAdded,
  };
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PREVIOUS_DIR = '.previous';

function readManifestAt(dir: string): PluginManifest | null {
  try {
    const parsed = PluginManifestSchema.safeParse(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Version of the copy kept by the last update, if any. */
export function getPreviousPluginVersion(slug: string, baseDir: string = getSiteDir()): string | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  return readManifestAt(join(getCustomPluginsDir(baseDir), PREVIOUS_DIR, slug))?.version ?? null;
}

/**
 * Swaps the installed plugin with the copy kept by the last update. The plugin is left inactive
 * (the admin re-approves its permissions), and the swapped-out version becomes the new rollback target.
 */
export async function rollbackCustomPlugin(db: MayoDB, slug: string, baseDir: string = getSiteDir()): Promise<DiscoveredPlugin> {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new PluginError('INVALID_PLUGIN_SLUG', `Invalid plugin slug '${slug}'.`, 400);
  const customDir = resolve(getCustomPluginsDir(baseDir));
  const current = join(customDir, slug);
  const prev = join(customDir, PREVIOUS_DIR, slug);
  const prevManifest = readManifestAt(prev);
  if (!prevManifest || prevManifest.slug !== slug || !existsSync(current)) {
    throw new PluginError('NO_PREVIOUS_VERSION', `Plugin '${slug}' has no previous version to roll back to.`, 404);
  }
  const tmp = join(customDir, PREVIOUS_DIR, `${slug}.swap-${Date.now()}`);
  renameSync(current, tmp);
  try {
    renameSync(prev, current);
  } catch (err) {
    renameSync(tmp, current);
    throw err;
  }
  renameSync(tmp, prev);
  await execRun(db.update(plugins).set({ version: prevManifest.version, name: prevManifest.name, isActive: false }).where(eq(plugins.slug, slug)));
  await keepFolders(db, [`plugins/${slug}`, `plugins/${PREVIOUS_DIR}/${slug}`], baseDir);
  const record = (await execGet(db.select().from(plugins).where(eq(plugins.slug, slug))))!;
  return {
    manifest: prevManifest,
    directory: current,
    isBuiltin: false,
    isActive: record.isActive,
    sandboxed: true,
    security: scanPackageSecurity(current, 'plugin'),
    previousVersion: getPreviousPluginVersion(slug, baseDir),
    permissionsAdded: [],
  };
}

export async function deleteCustomPlugin(
  db: MayoDB,
  slug: string,
  baseDir: string = getSiteDir()
): Promise<void> {
  if (!/^[a-z0-9-]+$/.test(slug)) {
    throw new PluginError('INVALID_PLUGIN_SLUG', `Invalid plugin slug '${slug}'.`, 400);
  }
  const customRoot = resolve(getCustomPluginsDir(baseDir));
  const pluginDir = resolve(customRoot, slug);
  if (!pluginDir.startsWith(customRoot + sep) || !existsSync(pluginDir)) {
    throw new PluginError(
      'CANNOT_DELETE_PLUGIN',
      `Custom uploaded plugin '${slug}' not found (built-in plugins cannot be deleted).`,
      400
    );
  }
  rmSync(pluginDir, { recursive: true, force: true });
  rmSync(join(customRoot, PREVIOUS_DIR, slug), { recursive: true, force: true });
  await execRun(db.delete(plugins).where(eq(plugins.slug, slug)));
  await forgetFolders(db, [`plugins/${slug}`, `plugins/${PREVIOUS_DIR}/${slug}`], baseDir);
  // Its pending one-off jobs would never run again.
  await deletePluginJobs(slug).catch(() => undefined);
}

export function getPluginProcessPid(slug: string): number | undefined {
  return activePluginWorkers.get(slug)?.getPid();
}

/** Ends every running plugin (server shutdown). Their database state is left as it is. */
export async function stopAllPluginRuntimes(): Promise<void> {
  await Promise.allSettled([...activePluginWorkers.keys()].map((slug) => deactivatePluginRuntime(slug)));
}

export async function deactivatePluginRuntime(
  slug: string,
  unmountApiPrefix?: (prefix: string) => void
): Promise<void> {
  pluginEngine.removeAllForPlugin(slug);
  removeRouteActionsForPlugin(slug);
  removePaymentGatewaysForPlugin(slug);
  releasePluginShortcodes(slug);
  releasePluginPages(slug);
  releaseVisitor(slug);
  releasePluginAssets(slug);
  stopPluginSchedules(slug);
  clearPluginNotices(slug);
  runningPermissionsBySlug.delete(slug);
  runningVersionBySlug.delete(slug);
  const handle = activePluginWorkers.get(slug);
  if (handle) {
    await handle.terminate();
    activePluginWorkers.delete(slug);
  }
  // Always unmount, whoever switched the plugin off: a marketplace update or a
  // revocation has no route handler to pass a callback, and a stale router
  // would keep answering (503) for a plugin that is no longer running.
  const prefixes = mountedPrefixesBySlug.get(slug);
  for (const prefix of prefixes ?? []) {
    unmountPluginApiPrefix(prefix);
    unmountApiPrefix?.(prefix);
  }
  unmountPluginApiPrefix(`/${slug}`);
  unmountApiPrefix?.(`/${slug}`);
  mountedPrefixesBySlug.delete(slug);
  forgetPluginRoutes(slug);
  clearPluginApi(slug);
}

export async function activatePluginRuntime(
  db: MayoDB,
  plugin: DiscoveredPlugin,
  mountApiRouter: (prefix: string, router: Router) => void,
  grantedPermissions: string[] = plugin.manifest.permissions ?? []
): Promise<void> {
  const unfit = incompatibility(plugin.manifest.name, plugin.manifest.mayo);
  if (unfit) throw new PluginError('INCOMPATIBLE_MAYO', unfit);
  const reserved = plugin.isBuiltin ? null : reservedPluginSlugMessage(plugin.manifest.slug);
  if (reserved) throw new PluginError('RESERVED_PLUGIN_SLUG', reserved);
  await deactivatePluginRuntime(plugin.manifest.slug);
  const tooMany = activePluginLimitMessage(activePluginWorkers.size, maxActivePlugins());
  if (tooMany) throw new PluginError('TOO_MANY_ACTIVE_PLUGINS', tooMany, 409);
  const pluginRoot = resolve(plugin.directory);
  const entryTs = resolve(pluginRoot, plugin.manifest.entry);
  if (!entryTs.startsWith(pluginRoot + sep)) {
    throw new PluginError('INVALID_PLUGIN_ENTRY', 'Plugin entry must stay inside the plugin directory.', 400);
  }
  const entryJs = entryTs.replace(/\.ts$/, '.js');
  const resolvedEntry = existsSync(entryTs) ? entryTs : existsSync(entryJs) ? entryJs : null;
  if (!resolvedEntry) return;

  const trackedMount = (_prefix: string, subRouter: Router) => {
    const forcedPrefix = `/${plugin.manifest.slug}`;
    const set = mountedPrefixesBySlug.get(plugin.manifest.slug) ?? new Set<string>();
    set.add(forcedPrefix);
    mountedPrefixesBySlug.set(plugin.manifest.slug, set);
    mountPluginApiRouter(forcedPrefix, subRouter);
    mountApiRouter(forcedPrefix, subRouter);
    notePluginRoutes(plugin.manifest.slug);
  };

  if (!plugin.isBuiltin) {
    if (!resolvedEntry.endsWith('.cjs') && !resolvedEntry.endsWith('.js')) {
      throw new PluginError(
        'UNSUPPORTED_PLUGIN_ENTRY',
        'Third-party plugins must use a .cjs or .js entry file.',
        400
      );
    }
    const security = scanPackageSecurity(plugin.directory, 'plugin');
    if (security.status === 'blocked') {
      throw new PluginError(
        'SECURITY_VIOLATION',
        'Plugin execution blocked by security scanner.',
        403
      );
    }
    const grantedSet = new Set(grantedPermissions);
    const declaredModels = grantedSet.has('models:own') ? pluginModelInputs(plugin.manifest.slug, plugin.manifest.models) : [];
    runningPermissionsBySlug.set(plugin.manifest.slug, [...grantedPermissions]);
    runningVersionBySlug.set(plugin.manifest.slug, plugin.manifest.version);
    const requirePerm = (perm: string) => {
      if (!grantedSet.has(perm)) {
        throw new Error(`Plugin "${plugin.manifest.slug}" lacks permission "${perm}".`);
      }
    };

    const worker = await activatePluginInWorkerSandbox(
      resolvedEntry,
      plugin.manifest.slug,
      pluginEngine.hooks,
      pluginEngine.filters,
      trackedMount,
      {
        pluginDir: plugin.directory,
        grantedPermissions,
        services: (plugin.manifest.provides?.services ?? []).map((s) => s.name),
        locale: await getLocaleConfig(db).then((c) => c.defaultLocale).catch(() => 'en'),
        apiHandler: async (method, args, caller, hook) => {
          // A write made inside a record_* handler does not announce itself again.
          const silent = Boolean(hook?.startsWith('record_'));
          const slug = plugin.manifest.slug;
          if (!takeWindowToken('rpc', slug, RPC_PER_MINUTE, 60_000)) {
            recordPluginHostCall(slug, method, true);
            throw new Error(`${method}: limit reached (${RPC_PER_MINUTE} host calls per minute per plugin).`);
          }
          recordPluginHostCall(slug, method);
          if (method === 'posts.list') {
            if (!grantedSet.has('posts:read:all')) requirePerm('posts:read');
            // Options: { type?: post type slug, limit?: 1-50 (default 50) }; newest first.
            const type = typeof args.type === 'string' && /^[a-z0-9_-]{1,64}$/.test(args.type) ? args.type : null;
            const limit = Math.min(Math.max(Number.isInteger(args.limit) ? Number(args.limit) : 50, 1), 50);
            const conditions = [
              ...(grantedSet.has('posts:read:all') ? [] : [eq(posts.status, 'published')]),
              ...(type ? [eq(posts.postTypeSlug, type)] : []),
            ];
            const rows = await execAll(
              db
                .select({ id: posts.id, title: posts.title, slug: posts.slug, status: posts.status, type: posts.postTypeSlug, excerpt: posts.excerpt, publishedAt: posts.publishedAt })
                .from(posts)
                .where(conditions.length ? and(...conditions) : undefined)
                .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
                .limit(limit)
            );
            return rows;
          }
          if (method === 'posts.get') {
            if (!grantedSet.has('posts:read:all')) requirePerm('posts:read');
            const idOrSlug = String(args.idOrSlug ?? '');
            const row = await execGet(db.select().from(posts).where(or(eq(posts.id, idOrSlug), eq(posts.slug, idOrSlug))));
            if (!row) return null;
            if (row.status !== 'published' && !grantedSet.has('posts:read:all')) {
              throw new Error(`Plugin "${slug}" lacks permission "posts:read:all".`);
            }
            return { id: row.id, title: row.title, slug: row.slug, status: row.status };
          }
          if (method === 'posts.create') {
            requirePerm('posts:write');
            if (!takeHourlyToken('drafts', slug, DRAFTS_PER_HOUR)) throw new Error(`posts.create: limit reached (${DRAFTS_PER_HOUR} drafts per hour per plugin).`);
            return createPluginPost(db, String(args.title ?? ''), caller?.userId, hook);
          }
          if (method === 'options.get' || method === 'options.set') {
            requirePerm('options:own');
            // For a slug without dashes this key would be the one of the plugin's secrets.
            if (/^secret_/i.test(String(args.key ?? ''))) throw new Error('Option names cannot start with "secret_".');
            if (method === 'options.get') {
              const key = `plugin_${slug}_${String(args.key ?? '')}`;
              return (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key))))?.value ?? null;
            }
            return setPluginOptionValue(db, slug, args.key, args.value);
          }
          if (method.startsWith('models.')) {
            // Only this plugin's own models (plugin.json "models"), by short name.
            requirePerm('models:own');
            const model = ownModelSlug(slug, declaredModels, args.model);
            if (!model) throw new Error(`Unknown model "${String(args.model)}": declare it in plugin.json "models".`);
            const conn = getDatabase();
            const id = typeof args.id === 'string' && args.id.length <= 100 ? args.id : null;
            if (method === 'models.list') {
              const q = (args.query ?? {}) as Record<string, unknown>;
              const filters: Record<string, string> = {};
              if (q.where && typeof q.where === 'object') {
                for (const [k, v] of Object.entries(q.where as Record<string, unknown>).slice(0, 20)) {
                  if (['string', 'number', 'boolean'].includes(typeof v)) filters[k] = String(v);
                }
              }
              return listRecords(conn, model, {
                page: Number.isInteger(q.page) ? Number(q.page) : undefined,
                limit: Number.isInteger(q.limit) ? Number(q.limit) : undefined,
                search: typeof q.search === 'string' ? q.search.slice(0, 200) : undefined,
                sort: typeof q.sort === 'string' ? q.sort.slice(0, 64) : undefined,
                filters,
              });
            }
            // Field problems travel in the message: only the message crosses into the sandbox.
            const explain = (err: unknown): never => {
              const issues = Array.isArray((err as { details?: unknown }).details)
                ? ((err as { details: Array<{ path?: string; message?: string }> }).details).map((d) => `${d.path ?? ''}: ${d.message ?? ''}`).join('; ')
                : '';
              throw new Error(`${err instanceof Error ? err.message : String(err)}${issues ? ` ${issues}` : ''}`);
            };
            if (method === 'models.create') return createRecord(conn, model, args.data, { canPublish: true, owner: caller?.userId ?? null, silent }).catch(explain);
            if (!id) throw new Error('A record id is required.');
            if (method === 'models.get') return getRecord(conn, model, id);
            if (method === 'models.update') return updateRecord(conn, model, id, args.data, { canPublish: true, silent }).catch(explain);
            if (method === 'models.adjust') {
              const by = Number(args.delta);
              const min = args.min === undefined ? 0 : Number(args.min);
              if (typeof args.field !== 'string' || !Number.isFinite(by) || !Number.isFinite(min)) throw new Error('models.adjust: a field name, a number "delta" and optionally a number "min" are required.');
              return adjustRecordNumber(conn, model, id, args.field, by, { min, silent }).catch(explain);
            }
            if (method === 'models.delete') return deleteRecord(conn, model, id, { silent });
            throw new Error(`Unknown method ${method}`);
          }
          if (method === 'mail.send') {
            // One recipient per call, rate limited per plugin. HTML is sanitised (no scripts, styles, images or
            // forms; absolute http/https/mailto links only) and always travels with a plain-text twin.
            requirePerm('mail:send');
            const m = (args.message ?? {}) as Record<string, unknown>;
            const to = typeof m.to === 'string' ? m.to.trim() : '';
            const subject = typeof m.subject === 'string' ? m.subject.trim() : '';
            const rawHtml = typeof m.html === 'string' ? m.html : '';
            if (rawHtml.length > EMAIL_HTML_MAX) throw new Error(`mail.send: "html" is too long (max ${EMAIL_HTML_MAX} characters).`);
            const html = rawHtml ? sanitizeEmailHtml(rawHtml) : '';
            if (rawHtml && !html) throw new Error('mail.send: "html" has no readable content left after sanitising.');
            const text = typeof m.text === 'string' && m.text ? m.text : html ? htmlToText(html) : '';
            if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(to) || to.length > 254) throw new Error('mail.send: "to" must be one email address.');
            if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) throw new Error('mail.send: "subject" is required (one line, max 200 characters).');
            if (!text || text.length > 20_000) throw new Error('mail.send: "text" or "html" is required (text max 20000 characters).');
            if (!takeMailToken(slug)) throw new Error(`mail.send: rate limit reached (${MAIL_PER_HOUR} emails per hour per plugin).`);
            return sendMail(html ? { to, subject, text, html } : { to, subject, text });
          }
          if (method === 'admin.notice') {
            requirePerm('admin:notices');
            const n = setPluginNotice(slug, args.id, args.notice);
            return { id: n.id };
          }
          if (method === 'admin.clearNotice') {
            requirePerm('admin:notices');
            return clearPluginNotice(slug, args.id);
          }
          if (method.startsWith('payments.')) {
            // Payments run in the host: the plugin only describes what to charge. Plugins touch their own orders only.
            const conn = getDatabase();
            const strip = (o: AdminOrder | null) => {
              if (!o) return null;
              // No customer email and no Stripe ids for plugins.
              const { customerEmail: _e, providerSessionId: _s, providerPaymentIntent: _p, providerSubscriptionId: _u, ...pub } = o;
              return pub;
            };
            if (method === 'payments.checkout') {
              requirePerm('payments:checkout');
              return createCheckout(conn, slug, args.input, caller ?? {}, async (userId) => {
                const { users } = schemaFor(db);
                return (await execGet(db.select({ email: users.email }).from(users).where(eq(users.id, userId))))?.email ?? null;
              });
            }
            if (method === 'payments.listProviders') {
              requirePerm('payments:checkout');
              return configuredBuiltinProviders();
            }
            if (method === 'payments.listCurrencies') {
              requirePerm('payments:checkout');
              return enabledCurrencies();
            }
            if (method === 'payments.listGateways') {
              requirePerm('payments:checkout');
              return listPaymentGateways().map((g) => ({ key: g.key, name: g.name, currencies: g.currencies, operations: g.operations }));
            }
            if (method === 'payments.numberFor') {
              requirePerm('payments:checkout');
              return numberFor(conn, slug, String(args.name ?? ''), String(args.key ?? ''));
            }
            if (method === 'payments.getOrder') {
              requirePerm('payments:checkout');
              return strip(await getOrder(conn, String(args.id ?? ''), { plugin: slug }));
            }
            if (method === 'payments.refund') {
              requirePerm('payments:refund');
              const amount = typeof args.amount === 'number' ? args.amount : undefined;
              return strip(await refundOrder(conn, String(args.id ?? ''), amount, `plugin:${slug}`, { plugin: slug }));
            }
            if (method === 'payments.cancelSubscription') {
              requirePerm('payments:refund');
              return strip(await cancelOrderSubscription(conn, String(args.id ?? ''), `plugin:${slug}`, { plugin: slug }));
            }
            throw new Error(`Unknown method ${method}`);
          }
          if (method === 'users.setRole') {
            // Only between subscriber and this plugin's own roles (plugin-roles.ts).
            requirePerm('users:roles:own');
            return setUserPluginRole(db, slug, args.userId, args.role);
          }
          if (method === 'options.readCore') {
            const key = String(args.key ?? '');
            requirePerm(`options:read:${key}`);
            // Also for plugins approved before secret keys were refused at grant time.
            if (isSecretSettingKey(key)) throw new Error(`Option '${key}' is a secret and cannot be read by plugins.`);
            return (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key))))?.value ?? null;
          }
          if (method === 'schedules.at' || method === 'schedules.cancel') {
            requirePerm('schedules');
            if (method === 'schedules.at') {
              const declared = plugin.manifest.jobs ?? [];
              if (declared.length > 0 && !declared.some((j) => j.name === args.name)) {
                throw new Error(`Plugin "${slug}" may only queue jobs it declares in plugin.json "jobs" (got "${String(args.name)}").`);
              }
              return await scheduleJob(slug, args.name, args.when, args.data);
            }
            return await cancelJob(slug, args.id);
          }
          if (method.startsWith('members.')) {
            // Levels are shared between plugins; a plugin changes only the levels it granted.
            if (method === 'members.has' || method === 'members.list') {
              requirePerm('members:read');
              return method === 'members.has' ? await hasLevel(args.userId, args.level) : await listLevels(args.userId);
            }
            if (method === 'members.restriction') {
              requirePerm('members:read');
              return (await postRestriction(args.postId))?.levels ?? [];
            }
            requirePerm('members:grant');
            if (method === 'members.grant') return await grantLevel(slug, args.userId, args.level, args.options);
            if (method === 'members.revoke') return await revokeLevel(slug, args.userId, args.level);
            if (method === 'members.restrict') return await restrictPost(slug, args.postId, args.levels);
            throw new Error(`Unknown method ${method}`);
          }
          if (method === 'storage.get' || method === 'storage.set' || method === 'storage.delete') {
            requirePerm('storage');
            if (method === 'storage.delete') return deletePluginStorageValue(db, slug, args.key);
            if (method === 'storage.get') {
              const key = `storage_${slug}_${String(args.key ?? '')}`;
              return (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key))))?.value ?? null;
            }
            return setPluginStorageValue(db, slug, args.key, args.value);
          }
          if (method.startsWith('files.')) {
            requirePerm('files:private');
            if (method === 'files.put') return putPluginFile(slug, args.name, args.content);
            if (method === 'files.delete') return deletePluginFile(slug, args.name);
            if (method === 'files.list') return listPluginFiles(slug);
            if (method === 'files.signedUrl') {
              const o = (args.options ?? {}) as Record<string, unknown>;
              if (!resolvePluginFile(slug, args.name)) throw new Error('files.signedUrl: no such file.');
              const { token, expiresAt } = await createDownloadToken(db, slug, args.name, { ttlSeconds: o.ttlSeconds, filename: o.filename, maxUses: o.maxUses });
              return { url: `/api/v1/downloads/${token}`, expiresAt: new Date(expiresAt).toISOString() };
            }
            throw new Error(`Unknown method ${method}`);
          }
          if (method === 'secrets.get') {
            // Only this plugin's own secret: the key is built from the plugin's slug, never from the arguments.
            requirePerm('secrets:read');
            const name = String(args.name ?? '');
            if (!SECRET_NAME.test(name)) throw new Error('secrets.get: invalid secret name.');
            return await readPluginSecret(db, slug, name);
          }
          if (method === 'http.fetch') {
            if (!takeHourlyToken('fetch', slug, FETCH_PER_HOUR)) throw new Error(`http.fetch: limit reached (${FETCH_PER_HOUR} requests per hour per plugin).`);
            const urlStr = String(args.url ?? '');
            // {{secret:name}} resolves to this plugin's own secret (`pluginSecretKey`) (readable by the plugin only with `secrets:read`).
            // A secret declared with `hosts` is refused for any other host before it is read (Audit 213).
            const resolveSecret = (name: string, host: string): Promise<string | null> => {
              const declared = (plugin.manifest.secrets ?? []).find((s) => s.name === name);
              if (declared?.hosts?.length && !secretHostsAllow(declared.hosts, host)) {
                throw new Error(`Secret "${name}" may only be sent to ${declared.hosts.join(', ')}, not ${host}.`);
              }
              return readPluginSecret(db, slug, name);
            };
            return await safePluginFetch(urlStr, requirePerm, { resolveSecret }, args.init);
          }
          if (method === 'services.call') {
            const name = String(args.name ?? '');
            requirePerm(`services:${name}`);
            return await withHookDepth(slug, () => callPluginService(slug, name, args.query));
          }
          if (method === 'hooks.emit' || method === 'filters.apply') {
            // Hooks v2: a plugin fires only hooks it declares in plugin.json "provides", in its own
            // namespace (<slug>/<name>). Listeners need the usual "hooks:<slug>/<name>" permission.
            const name = String(args.name ?? '');
            const kind = method === 'hooks.emit' ? 'actions' : 'filters';
            const declared = (plugin.manifest.provides?.[kind] ?? []).map((h) => (typeof h === 'string' ? h : h.name));
            const local = name.startsWith(`${slug}/`) ? name.slice(slug.length + 1) : null;
            if (!local || !declared.includes(local)) {
              throw new Error(`Plugin "${slug}" may only fire ${kind} it declares in plugin.json "provides" (got "${name}").`);
            }
            const size = JSON.stringify(method === 'hooks.emit' ? (args.payload ?? null) : [args.value ?? null, args.context ?? null]).length;
            if (size > MAX_HOOK_PAYLOAD) throw new Error(`Hook payload is larger than ${MAX_HOOK_PAYLOAD} bytes.`);
            return await withHookDepth(slug, async () => {
              if (method === 'hooks.emit') {
                await pluginEngine.hooks.emit(name, args.payload ?? null);
                return true;
              }
              return await pluginEngine.filters.apply(name, args.value ?? null, args.context ?? null);
            });
          }
          throw new Error(`Unknown plugin API method: ${method}`);
        },
        onFailure: (pluginSlug) => {
          recordPluginFailure(pluginSlug);
          void recordPluginHealthFailure(db, pluginSlug, 'Plugin did not answer in time or stopped.').catch(() => {
            // DB may already be closed during test/server teardown
          });
        },
        onCrashCooldown: (slug, restMs) => {
          const reason = `Plugin '${slug}' stopped answering 3 times within 60 seconds. It rests ${Math.round(restMs / 1000)} s and then starts again by itself.`;
          try {
            // Crash handler uses sync DB calls intentionally: it runs in a sync callback
            // from the child-process 'exit' event and must not await.
            // These will be awaited by the async-adapter's foreign-tx wait if a transaction
            // is active, but that is acceptable for a crash path.
            const nowIso = new Date().toISOString();
            void (async () => {
              const existing = await execGet(
                db.select().from(siteSettings).where(eq(siteSettings.key, 'plugin_notices'))
              );
              const notices = existing ? (JSON.parse(existing.value) as Array<Record<string, unknown>>) : [];
              notices.push({ slug, message: reason, createdAt: nowIso });
              await execRun(db.insert(siteSettings)
                .values({
                  key: 'plugin_notices',
                  value: JSON.stringify(notices.slice(-20)),
                  isPublic: false,
                  updatedAt: nowIso,
                })
                .onConflictDoUpdate({
                  target: siteSettings.key,
                  set: { value: JSON.stringify(notices.slice(-20)), updatedAt: nowIso },
                }));
            })();
          } catch {
            // DB may already be closed during test/server teardown
          }
        },
      }
    ).catch((err: unknown) => {
      // PluginError so the admin sees why activation failed; the global handler masks plain 500s.
      throw new PluginError('PLUGIN_INIT_FAILED', err instanceof Error ? err.message : String(err), 500);
    });
    activePluginWorkers.set(plugin.manifest.slug, worker);
    registerPluginAssets(plugin.manifest.slug, plugin.directory, plugin.manifest.assets);
    // Declared routes are published only when mounting them was approved.
    if (grantedSet.has('rest:register')) registerPluginApi(plugin.manifest);
    return;
  }

  let mod: { register?: PluginRegisterFn };
  if (resolvedEntry.endsWith('.cjs')) {
    const req = createRequire(import.meta.url);
    delete req.cache[resolvedEntry];
    mod = req(resolvedEntry) as { register?: PluginRegisterFn };
  } else {
    mod = (await import(/* @vite-ignore */ `${pathToFileURL(resolvedEntry).href}?t=${Date.now()}`)) as {
      register?: PluginRegisterFn;
    };
  }
  if (typeof mod.register === 'function') {
    await mod.register({
      engine: pluginEngine,
      hooks: pluginEngine.hooks,
      filters: pluginEngine.filters,
      db,
      createRouter: () => Router(),
      mountApiRouter: trackedMount,
    } as PluginContext);
  }
  registerPluginApi(plugin.manifest);
}
