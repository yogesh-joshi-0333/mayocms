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

const SiteConfigSchema = z
  .object({
    port: z.number().int().min(1).max(65535).optional(),
    host: z.string().trim().min(1).optional(),
    siteUrl: z.url().optional(),
    database: z
      .object({
        client: z.enum(['sqlite', 'postgres', 'mysql']).optional(),
        url: z.string().trim().min(1).optional(),
        path: z.string().trim().min(1).optional(),
      })
      .strict()
      .optional(),
    uploadsDir: z.string().trim().min(1).optional(),
    logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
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
export async function loadSiteConfig(siteDir: string): Promise<string | null> {
  const envPath = join(siteDir, '.env');
  if (existsSync(envPath)) dotenv.config({ path: envPath, override: false, quiet: true });

  const file = findSiteFile(siteDir, 'mayo.config');
  if (!file) {
    resolvePathSettings(siteDir);
    return null;
  }

  let raw: unknown;
  try {
    raw = (await importSiteModule(file)).default;
  } catch (err) {
    throw new ConfigError([`could not load the file: ${err instanceof Error ? err.message : String(err)}`], file);
  }
  const parsed = SiteConfigSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => `${i.path.join('.') || '(config)'}: ${i.message}`),
      file
    );
  }

  const c = parsed.data;
  const values: Record<string, string | number | undefined> = {
    PORT: c.port,
    HOST: c.host,
    SITE_URL: c.siteUrl,
    DATABASE_CLIENT: c.database?.client,
    DATABASE_URL: c.database?.url,
    DATABASE_PATH: c.database?.path,
    UPLOADS_DIR: c.uploadsDir,
    LOG_LEVEL: c.logLevel,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && process.env[key] === undefined) process.env[key] = String(value);
  }
  resolvePathSettings(siteDir);
  return file;
}
