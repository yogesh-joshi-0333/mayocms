/**
 * @module config/env.ts
 * @description Central Zod-validated global configuration loader.
 * Loads `.env` (if present) without overriding existing shell environment variables,
 * and provides typed defaults across the entire server runtime.
 */

import { existsSync } from 'node:fs';
import { OFFICIAL_MARKETPLACE_URL } from '../services/marketplace/package-signing.js';
import { isAbsolute, join, resolve } from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import { getSiteDir } from './paths.js';
import { applyDatabaseUrlAlias } from '../db/database-url.js';
import { parseMarketplaceKeys } from '../services/marketplace/package-signing.js';
import { corsOriginsProblem } from '../http/cors-profiles.js';

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4444),
  SITE_URL: z.string().trim().default('http://localhost:4444'),
  // CORS profiles (task 144): CORS_ORIGIN is the credentialed admin profile (the owner's own front
  // end, may save when signed in); CORS_PUBLIC_ORIGIN is read-only and never credentialed. Exact
  // origins only: a wildcard or malformed entry stops startup instead of being silently ignored.
  CORS_ORIGIN: z.string().trim().default('').superRefine((raw, ctx) => {
    const problem = corsOriginsProblem(raw);
    if (problem) ctx.addIssue({ code: 'custom', message: `CORS_ORIGIN: ${problem}` });
  }),
  CORS_PUBLIC_ORIGIN: z.string().trim().default('').superRefine((raw, ctx) => {
    const problem = corsOriginsProblem(raw);
    if (problem) ctx.addIssue({ code: 'custom', message: `CORS_PUBLIC_ORIGIN: ${problem}` });
  }),
  DATABASE_CLIENT: z.enum(['sqlite', 'postgres', 'mysql']).default('sqlite'),
  DATABASE_URL: z.string().trim().default(''),
  DATABASE_PATH: z.string().trim().default('./data/mayo.db'),
  UPLOADS_DIR: z.string().trim().default('./uploads'),
  STORAGE_PROVIDER: z.enum(['local', 's3', 'vercel-blob']).default('local'),
  BLOB_STORE_ID: z.string().trim().default(''),
  S3_ENDPOINT: z.string().trim().default(''),
  S3_REGION: z.string().trim().default('us-east-1'),
  S3_BUCKET: z.string().trim().default(''),
  S3_ACCESS_KEY_ID: z.string().trim().default(''),
  S3_SECRET_ACCESS_KEY: z.string().trim().default(''),
  S3_PUBLIC_URL: z.string().trim().default(''),
  // Folder inside the bucket all media goes under (e.g. `site-a/`), and a CDN/base address that overrides every media link.
  S3_KEY_PREFIX: z.string().trim().default(''),
  MEDIA_BASE_URL: z.string().trim().default(''),
  // Off-site copy of each scheduled backup: a private bucket reached with the S3_* endpoint and keys.
  BACKUP_S3_BUCKET: z.string().trim().default(''),
  BACKUP_S3_PREFIX: z.string().trim().default('mayo-backups/'),
  MARKETPLACE_URL: z.string().trim().default(OFFICIAL_MARKETPLACE_URL),
  // Trusted marketplace publisher keys: "keyId:base64,..." (Ed25519, raw 32 bytes or SPKI).
  // When set, marketplace installs must carry a valid signature from one of these keys.
  MAYO_MARKETPLACE_KEYS: z.string().trim().default('').superRefine((raw, ctx) => {
    try {
      parseMarketplaceKeys(raw);
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: (err as Error).message });
    }
  }),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(100).default(10),
  /** Most JavaScript memory the build of a source theme may use; it runs in its own process. */
  THEME_BUILD_MEMORY_MB: z.coerce.number().int().min(64).max(16384).default(512),
  // W13: size cap for MP3/M4A uploads (separate, since an episode is bigger than a photo; the same default).
  MAX_AUDIO_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(100).default(10),
  SESSION_COOKIE_NAME: z.string().trim().min(1).default('mayo_session'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  // Sign a session out after this many hours without use, even inside SESSION_TTL_DAYS. 0 (default) turns it off.
  SESSION_IDLE_TIMEOUT_HOURS: z.coerce.number().int().min(0).max(8760).default(0),
  NEW_DEVICE_ALERT: z.enum(['true', 'false']).default('false'),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(0).max(1000).default(5),
  // Requests per minute per client IP for public write endpoints (comments, forms, passkeys,
  // setup, password reset). 0 disables. Search uses SEARCH_RATE_LIMIT_MAX.
  PUBLIC_RATE_LIMIT_MAX: z.coerce.number().int().min(0).max(10000).default(20),
  SEARCH_RATE_LIMIT_MAX: z.coerce.number().int().min(0).max(10000).default(60),
  // AI clients (MCP, AI-flagged /api/v1/ai calls, assistant chat) per application password
  // (or per user for a session): calls per minute and per day. 0 disables that budget.
  AI_RATE_LIMIT_MAX: z.coerce.number().int().min(0).max(10000).default(30),
  AI_RATE_LIMIT_DAILY_MAX: z.coerce.number().int().min(0).max(1000000).default(1000),
  // Reverse proxy support: "" (off), "true", a hop count like "1", or an IP/CIDR list.
  // Without it, behind nginx/Caddy every visitor appears as the proxy's IP.
  TRUST_PROXY: z.string().trim().default(''),
  // Strict-Transport-Security max-age in seconds, sent only on HTTPS requests. 0 turns the header off.
  HSTS_MAX_AGE: z.coerce.number().int().min(0).max(63072000).default(15552000),
  // Add includeSubDomains to the HSTS header (default on; turn off if a sub-domain is still plain HTTP).
  HSTS_INCLUDE_SUBDOMAINS: z.enum(['true', 'false']).default('true'),
  // "db" when several Mayo servers share one database: rate limits, login challenges, the
  // page-cache version and the background-work lease live in the database. "memory" (default)
  // keeps them in this process, which is faster for a single server.
  // Opt-in anonymous telemetry (off until an admin opts in). "off" forces it off and hides the toggle.
  MAYO_TELEMETRY: z.string().trim().default(''),
  // An empty MAYO_TELEMETRY_URL= line means "use the default", not a startup error.
  MAYO_TELEMETRY_URL: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().url().default('https://mayo.devyogesh.com/api/telemetry')),
  MAYO_SHARED_STATE: z.enum(['memory', 'db']).default('memory'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .optional(),
  SMTP_HOST: z.string().trim().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: z.string().trim().default(''),
  SMTP_PASS: z.string().trim().default(''),
  SMTP_FROM: z.string().trim().default('noreply@yourdomain.com'),
  // Payments (Stripe). Secrets live in the environment only: never in the database, settings or exports.
  /** "stripe" or "razorpay"; empty picks the one whose keys are set (Stripe first). */
  PAYMENTS_PROVIDER: z.enum(['', 'stripe', 'razorpay']).default(''),
  RAZORPAY_KEY_ID: z.string().trim().default(''),
  RAZORPAY_KEY_SECRET: z.string().trim().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().trim().default(''),
  STRIPE_SECRET_KEY: z.string().trim().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().trim().default(''),
  STRIPE_API_VERSION: z.string().trim().default(''),
  /** Only if your Stripe account uses a custom Checkout domain, e.g. pay.example.com. */
  STRIPE_CHECKOUT_HOST: z.string().trim().default(''),
  /** Currencies plugins may charge in (ISO 4217, lower case, comma separated). */
  PAYMENTS_CURRENCIES: z.string().trim().default('usd,eur,gbp,inr,aud,cad,sgd,jpy'),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

/** Invalid settings; `issues` has one readable line per bad variable. */
export class ConfigError extends Error {
  /** `source`: the config file at fault (mayo.config.*); unset for environment variables. */
  constructor(
    public readonly issues: string[],
    public readonly source?: string
  ) {
    super(`Invalid ${source ? `configuration in ${source}` : 'environment configuration'}: ${issues.join('; ')}`);
    this.name = 'ConfigError';
  }
}

let cachedConfig: EnvConfig | null = null;
let savedSettings: Record<string, string> = {};

/** Values saved in the admin (services/system/server-settings.ts), only for keys the environment leaves open. */
export function setSavedSettings(values: Record<string, string>): void {
  savedSettings = values;
  cachedConfig = null;
}

export const getSavedSetting = (key: string): string | undefined => savedSettings[key];

/**
 * Loads `.env` from the current working directory (if present) and parses configuration.
 */
export function loadEnvConfig(forceReload: boolean = false): EnvConfig {
  if (cachedConfig && !forceReload) {
    return cachedConfig;
  }

  const siteDir = getSiteDir();
  const envPath = join(siteDir, '.env');
  if (existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }

  // Hosts name the database address in their own way (POSTGRES_URL, MYSQL_URL ...): use it as DATABASE_URL.
  const aliasUsed = applyDatabaseUrlAlias();
  if (aliasUsed) console.info(`Database address taken from ${aliasUsed}.`);

  // A saved value that no longer fits must never stop Mayo from starting.
  const merged = EnvSchema.safeParse({ ...process.env, ...savedSettings });
  const parsed = merged.success ? merged : EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => {
        const key = i.path.join('.');
        const raw = process.env[key];
        return `${key}: ${i.message}${raw !== undefined ? ` (got "${raw}")` : ''}`;
      })
    );
  }

  const data = parsed.data;
  if (data.DATABASE_PATH !== ':memory:' && !isAbsolute(data.DATABASE_PATH)) {
    data.DATABASE_PATH = resolve(siteDir, data.DATABASE_PATH);
  }
  if (!isAbsolute(data.UPLOADS_DIR)) {
    data.UPLOADS_DIR = resolve(siteDir, data.UPLOADS_DIR);
  }

  cachedConfig = data;
  return cachedConfig;
}

export function getEnvConfig(): EnvConfig {
  return loadEnvConfig(false);
}

/** Startup warning when a public SITE_URL runs without production mode, else null. */
export function nodeEnvWarning(nodeEnv: string, siteUrl: string): string | null {
  if (nodeEnv === 'production') return null;
  let host = '';
  try { host = new URL(siteUrl).hostname.toLowerCase(); } catch { return null; }
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return null;
  return `NODE_ENV is "${nodeEnv}" but SITE_URL is a public address (${siteUrl}). Set NODE_ENV=production in .env for a live site.`;
}
