/**
 * @module config/site-config.ts
 * @description Optional `mayo.config.ts` / `.js` / `.mjs` in the site folder. Its values become
 * defaults for the environment settings in env.ts: shell variables and `.env` still win.
 * Node 26 strips TypeScript types natively, so `.ts` loads without a build step.
 */

import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { ConfigError } from './env.js';

const httpUrl = (value: string): URL | null => {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed : null;
  } catch { return null; }
};
/** A full http(s) address without a password in it (z.url() alone would accept any scheme). */
const webAddress = z.string().trim().refine((v) => httpUrl(v) !== null, 'a full address that starts with https:// (or http://), without a password in it');
/** The site address itself: scheme and host only, like the admin setting. */
const originAddress = webAddress.refine(
  (v) => httpUrl(v)?.origin === v.replace(/\/$/, '').toLowerCase(),
  'only the site address, like https://example.com, without a path'
);

const SiteConfigSchema = z
  .object({
    port: z.number().int().min(1).max(65535).optional(),
    host: z.string().trim().min(1).optional(),
    siteUrl: originAddress.optional(),
    database: z
      .object({
        client: z.enum(['sqlite', 'postgres', 'mysql']).optional(),
        url: z.string().trim().min(1).optional(),
        path: z.string().trim().min(1).optional(),
      })
      .strict()
      .refine((v) => !v.client || v.client === 'sqlite' || Boolean(v.url), {
        message: 'url is required when client is postgres or mysql',
        path: ['url'],
      })
      .refine((v) => !v.url || !v.client || v.client === 'sqlite' || (v.client === 'postgres' ? /^postgres(ql)?:\/\//.test(v.url) : /^(mysql|mariadb):\/\//.test(v.url)), {
        message: 'url must match the client (postgres:// for postgres, mysql:// for mysql)',
        path: ['url'],
      })
      .optional(),
    uploadsDir: z.string().trim().min(1).optional(),
    logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
    /** Mail server (no password here: SMTP_PASS in the environment, or Admin → Settings → Email). */
    mail: z
      .object({
        host: z.string().trim().regex(/^[a-zA-Z0-9.:_-]+$/, 'a server name like smtp.example.com, without https://').optional(),
        port: z.number().int().min(1).max(65535).optional(),
        user: z.string().trim().min(1).optional(),
        from: z.string().trim().email('an email address').optional(),
      })
      .strict()
      .optional(),
    /** File storage (no secret key here: S3_SECRET_ACCESS_KEY in the environment, or Admin → Settings → File storage). */
    storage: z
      .object({
        provider: z.enum(['local', 's3', 'vercel-blob']).optional(),
        endpoint: webAddress.optional(),
        region: z.string().trim().min(1).optional(),
        bucket: z.string().trim().min(1).optional(),
        accessKeyId: z.string().trim().min(1).optional(),
        publicUrl: webAddress.optional(),
        backupBucket: z.string().trim().min(1).optional(),
        backupPrefix: z.string().trim().min(1)
          .refine((v) => !v.startsWith('/') && !v.includes('\\') && !v.split('/').includes('..'), 'a folder inside the bucket, like mayo-backups/, without a leading / or ..')
          .optional(),
      })
      .strict()
      .refine((v) => !v.backupBucket || v.backupBucket !== v.bucket, {
        message: 'backupBucket must be a different, private bucket than bucket (the media bucket is public)',
        path: ['backupBucket'],
      })
      .optional(),
  })
  .strict();

export type MayoConfig = z.infer<typeof SiteConfigSchema>;

/** Typed helper for `mayo.config.ts`: `export default defineConfig({ port: 5000 })`. */
export function defineConfig(config: MayoConfig): MayoConfig {
  return config;
}

/** First existing `<dir>/<base>.ts|.js|.mjs`, or null. Shared by the config, routes, controllers and middleware. */
export function findSiteFile(dir: string, base: string): string | null {
  for (const ext of ['.ts', '.js', '.mjs']) {
    const file = join(dir, `${base}${ext}`);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * Imports a site module (trusted developer code) by absolute path. The `?v=<mtime>` query makes an
 * edited file load fresh in dev hot reload (Node caches ES modules by URL).
 * shortcut: files the module itself imports stay cached; restart after editing shared helpers.
 */
export async function importSiteModule(file: string): Promise<Record<string, unknown>> {
  return (await import(`${pathToFileURL(file).href}?v=${statSync(file, { bigint: true }).mtimeNs}`)) as Record<string, unknown>;
}

/** Relative paths are relative to the site folder (as in env.ts), not to the current directory. */
function resolvePathSettings(siteDir: string): void {
  for (const key of ['DATABASE_PATH', 'UPLOADS_DIR']) {
    const value = process.env[key];
    if (value && value !== ':memory:' && !isAbsolute(value)) process.env[key] = resolve(siteDir, value);
  }
}

/**
 * Loads `.env` and then `mayo.config.*` from the site folder, filling only environment variables
 * that are still unset. Returns the config file path, or null when there is none.
 * Throws ConfigError (shown as a clear startup message) when the file is broken or invalid.
 */
/** Flattened config values as loaded at boot; the restart banner compares the file against these. */
let bootConfig: Record<string, string> | null = null;

function flattenConfig(c: MayoConfig): Record<string, string> {
  const flat: Record<string, string> = {};
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined) return;
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(prefix ? `${prefix}.${k}` : k, v);
    } else flat[prefix] = String(value);
  };
  walk('', c);
  return flat;
}

async function readConfigFile(siteDir: string): Promise<{ file: string | null; config: MayoConfig }> {
  const file = findSiteFile(siteDir, 'mayo.config');
  if (!file) return { file: null, config: {} };
  let raw: unknown;
  try {
    raw = (await importSiteModule(file)).default;
  } catch (err) {
    throw new ConfigError([`could not load the file: ${err instanceof Error ? err.message : String(err)}`], file);
  }
  const parsed = SiteConfigSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || '(config)'}: ${i.message}`), file);
  }
  return { file, config: parsed.data };
}

/**
 * Config keys whose file value changed since boot (task 158): they only apply after a restart,
 * so the admin shows a banner until then. Saved admin settings apply at once and never appear here.
 * When the config was never loaded in this process, the first check is the baseline.
 */
export async function restartRequiredSettings(siteDir: string): Promise<{ required: boolean; keys: string[] }> {
  const { config } = await readConfigFile(siteDir);
  const now = flattenConfig(config);
  if (bootConfig === null) {
    bootConfig = now;
    return { required: false, keys: [] };
  }
  const keys = [...new Set([...Object.keys(bootConfig), ...Object.keys(now)])]
    .filter((key) => bootConfig![key] !== now[key])
    .sort();
  return { required: keys.length > 0, keys };
}

export async function loadSiteConfig(siteDir: string): Promise<string | null> {
  const envPath = join(siteDir, '.env');
  if (existsSync(envPath)) dotenv.config({ path: envPath, override: false, quiet: true });

  const { file, config: c } = await readConfigFile(siteDir);
  bootConfig = flattenConfig(c);
  if (!file) {
    resolvePathSettings(siteDir);
    return null;
  }

  const values: Record<string, string | number | undefined> = {
    PORT: c.port,
    HOST: c.host,
    SITE_URL: c.siteUrl,
    DATABASE_CLIENT: c.database?.client,
    DATABASE_URL: c.database?.url,
    DATABASE_PATH: c.database?.path,
    UPLOADS_DIR: c.uploadsDir,
    LOG_LEVEL: c.logLevel,
    SMTP_HOST: c.mail?.host,
    SMTP_PORT: c.mail?.port,
    SMTP_USER: c.mail?.user,
    SMTP_FROM: c.mail?.from,
    STORAGE_PROVIDER: c.storage?.provider,
    S3_ENDPOINT: c.storage?.endpoint,
    S3_REGION: c.storage?.region,
    S3_BUCKET: c.storage?.bucket,
    S3_ACCESS_KEY_ID: c.storage?.accessKeyId,
    S3_PUBLIC_URL: c.storage?.publicUrl,
    BACKUP_S3_BUCKET: c.storage?.backupBucket,
    BACKUP_S3_PREFIX: c.storage?.backupPrefix,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && process.env[key] === undefined) process.env[key] = String(value);
  }
  resolvePathSettings(siteDir);
  return file;
}
