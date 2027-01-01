/**
 * @module config/env.ts
 * @description Central Zod-validated global configuration loader.
 * Loads `.env` (if present) without overriding existing shell environment variables,
 * and provides typed defaults across the entire server runtime.
 */

import { plainIssueMessage } from '../http/validation-message.js';
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { OFFICIAL_MARKETPLACE_URL, parseMarketplaceKeys } from '../services/marketplace/package-signing.js';
import { isAbsolute, join, resolve } from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import { getSiteDir } from './paths.js';
import { applyDatabaseUrlAlias } from '../db/database-url.js';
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
  // Log PostgreSQL/MySQL queries taking at least this many ms (shape only, no values). 0 = off.
  DATABASE_LOG_SLOW_MS: z.coerce.number().int().min(0).max(3_600_000).default(0),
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
  // Task 72: size cap for MP4/WebM video uploads (stored as-is, held in memory while checked).
  MAX_VIDEO_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(200).default(50),
  // Passkey user verification (fingerprint/face/PIN): required (default), preferred or discouraged.
  PASSKEY_USER_VERIFICATION: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.enum(['required', 'preferred', 'discouraged']).default('required')),
  // Refuse every upload when no working antivirus scanner is available (av-scan.ts).
  // The documented environment value is 1; the saved admin setting is true/false. Both mean the same.
  MEDIA_REQUIRE_AV: z.preprocess(
    (v) => (v === '1' || v === 'true' ? 'true' : v === '0' || v === '' ? 'false' : v),
    z.enum(['true', 'false']).default('false')
  ),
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
  // Plugin limits (services/plugins/plugin-limits.ts): how many may run at once, and the
  // ctx.storage / private-file space one plugin may use. Saved admin values apply at once.
  MAYO_MAX_ACTIVE_PLUGINS: z.coerce.number().int().min(1).max(1000).default(20),
  MAYO_PLUGIN_STORAGE_MAX_MB: z.coerce.number().int().min(1).max(102_400).default(10),
  MAYO_PLUGIN_FILES_MAX_MB: z.coerce.number().int().min(1).max(102_400).default(100),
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

const httpUrl = (value: string): URL | null => {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed : null;
  } catch { return null; }
};
const isOriginValue = (value: string): boolean => {
  const parsed = httpUrl(value);
  return parsed !== null && parsed.origin === value.replace(/\/$/, '').toLowerCase();
};
const isProxyValue = (value: string): boolean => {
  if (['', 'true', 'false'].includes(value) || /^\d$/.test(value)) return true;
  return value.split(',').every((part) => {
    const [address = '', bits, more] = part.trim().split('/');
    const version = isIP(address);
    return version > 0 && more === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (version === 4 ? 32 : 128)));
  });
};
const badPrefix = (value: string): boolean =>
  value.startsWith('/') || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value) || value.split('/').includes('..');

/**
 * Cross-field and format checks the per-variable schema cannot express (task 156/158).
 * Returns one readable line per problem, naming the variable; never includes a value,
 * so a secret can never reach a startup log through this list. Completeness that an
 * admin can still fix after boot (a half-filled storage account) is reported by the
 * hosting checks instead of stopping the server; a value that is simply wrong stops it.
 */
export function validateEnvConfig(data: EnvConfig): string[] {
  const issues: string[] = [];
  const add = (key: string, message: string) => issues.push(`${key}: ${message}`);
  if (!isOriginValue(data.SITE_URL)) add('SITE_URL', 'enter only the site address, like https://example.com, without a path, query or password');
  for (const key of ['CORS_ORIGIN', 'CORS_PUBLIC_ORIGIN'] as const) {
    if (data[key] && !data[key].split(',').every((part) => isOriginValue(part.trim()))) {
      add(key, 'enter full addresses like https://app.example.com separated by commas (a wildcard is not allowed)');
    }
  }
  if (!isProxyValue(data.TRUST_PROXY)) add('TRUST_PROXY', 'enter a number from 0 to 9, true, false, or proxy IP addresses separated by commas');
  const marketplace = httpUrl(data.MARKETPLACE_URL);
  if (!marketplace || (marketplace.protocol !== 'https:' && !['localhost', '127.0.0.1', '::1'].includes(marketplace.hostname))) {
    add('MARKETPLACE_URL', 'enter an https address (http is allowed only on this computer)');
  }
  for (const key of ['S3_ENDPOINT', 'S3_PUBLIC_URL', 'MEDIA_BASE_URL'] as const) {
    if (data[key] && !httpUrl(data[key])) add(key, 'enter a full address that starts with https:// (or http://), without a password in it');
  }
  if (data.SMTP_HOST && !/^[a-zA-Z0-9.:_-]+$/.test(data.SMTP_HOST)) add('SMTP_HOST', 'enter a server name like smtp.example.com, without https://');
  if (!z.string().email().safeParse(data.SMTP_FROM).success) add('SMTP_FROM', 'enter an email address');
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(data.SESSION_COOKIE_NAME)) add('SESSION_COOKIE_NAME', 'use only letters, numbers and - _ . characters');
  if (data.STRIPE_CHECKOUT_HOST && !/^[a-zA-Z0-9.-]+$/.test(data.STRIPE_CHECKOUT_HOST)) add('STRIPE_CHECKOUT_HOST', 'enter a host name like pay.example.com, without https://');
  if (!data.PAYMENTS_CURRENCIES.split(',').every((c) => /^[a-z]{3}$/.test(c.trim()))) {
    add('PAYMENTS_CURRENCIES', 'enter currency codes like usd,eur,inr separated by commas');
  }
  if (data.DATABASE_CLIENT !== 'sqlite') {
    const scheme = data.DATABASE_CLIENT === 'postgres' ? /^postgres(ql)?:\/\// : /^(mysql|mariadb):\/\//;
    if (!data.DATABASE_URL) add('DATABASE_URL', `a database address is required when DATABASE_CLIENT=${data.DATABASE_CLIENT}`);
    else if (!scheme.test(data.DATABASE_URL)) add('DATABASE_URL', `the address must start with ${data.DATABASE_CLIENT === 'postgres' ? 'postgres://' : 'mysql://'} when DATABASE_CLIENT=${data.DATABASE_CLIENT}`);
  }
  if (data.BACKUP_S3_BUCKET && data.BACKUP_S3_BUCKET === data.S3_BUCKET) {
    add('BACKUP_S3_BUCKET', 'use a different, private bucket: the media bucket is public and backups hold account data');
  }
  for (const key of ['S3_KEY_PREFIX', 'BACKUP_S3_PREFIX'] as const) {
    if (badPrefix(data[key])) add(key, 'enter a folder inside the bucket, like site-a/, without a leading / or ..');
  }
  return issues;
}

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
    dotenv.config({ path: envPath, override: false, quiet: true });
  }

  // Hosts name the database address in their own way (POSTGRES_URL, MYSQL_URL ...): use it as DATABASE_URL.
  const aliasUsed = applyDatabaseUrlAlias();
  if (aliasUsed) console.info(`Database address taken from ${aliasUsed}.`);

  // A saved value that no longer fits must never stop Mayo from starting.
  // Saved folder/currency values are cleaned the way their readers clean them,
  // so one legacy saved value does not discard every other saved setting.
  const cleanedSaved = { ...savedSettings };
  for (const key of ['S3_KEY_PREFIX', 'BACKUP_S3_PREFIX'] as const) {
    if (cleanedSaved[key] !== undefined) {
      const parts: string[] = [];
      for (const part of cleanedSaved[key].split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') parts.pop();
        else parts.push(part);
      }
      cleanedSaved[key] = parts.length ? parts.join('/') + '/' : '';
    }
  }
  if (cleanedSaved.PAYMENTS_CURRENCIES !== undefined) {
    cleanedSaved.PAYMENTS_CURRENCIES = [...new Set(cleanedSaved.PAYMENTS_CURRENCIES.split(',').map((c) => c.trim().toLowerCase()).filter((c) => /^[a-z]{3}$/.test(c)))].join(',');
  }
  const merged = EnvSchema.safeParse({ ...process.env, ...cleanedSaved });
  const parsed = merged.success && validateEnvConfig(merged.data).length === 0 ? merged : EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => {
        const key = i.path.join('.');
        const raw = process.env[key];
        // Never echo a secret-named value into a startup log, even a malformed one.
        const shown = raw !== undefined && !/KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|DATABASE_URL|DSN/i.test(key) ? ` (got "${raw}")` : '';
        return `${key}: ${plainIssueMessage(i, 'the value').replace(/\.$/, '')}${shown}`;
      })
    );
  }
  const crossField = validateEnvConfig(parsed.data);
  if (crossField.length) throw new ConfigError(crossField);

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
