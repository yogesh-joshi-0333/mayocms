/**
 * @module services/system/server-settings.ts
 * @description Server settings a Super Admin can change under Admin → Settings, on top of the environment. Saved values
 * reach the rest of Mayo through `getEnvConfig()`, so they work at once and without a restart. A value the server's
 * environment sets wins and is shown as locked. Passwords and keys are encrypted (`secret-box.ts`) and never returned.
 *
 * Left out on purpose: the database connection, host and port, MAYO_SECRET_KEY, marketplace keys, MAYO_DISABLE_FILE_EDIT (a mistake
 * or a stolen login there costs the whole server) and payment keys (environment only, docs/payments.md).
 */

import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { EnvSchema, getEnvConfig, setSavedSettings, type EnvConfig } from '../../config/env.js';
import { getSiteDir, getUploadsDir } from '../../config/paths.js';
import { getDatabase } from '../../db/client.js';
import { applySavedLogLevel, createLogger } from '../../logger.js';
import { aiTables } from '../ai/proposals.js';
import { decryptSecret, encryptSecret } from '../ai/secret-box.js';
import { ToolError } from '../ai/tool-registry.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { sendMail } from '../email/mailer.js';
import { getBrandName } from './brand.js';
import { isSystemInstalled } from '../installer/health-check.js';
import { getStorageProvider } from '../media/storage-provider.js';
import { corsOriginsProblem } from '../../http/cors-profiles.js';

type Key = keyof EnvConfig;

interface Field {
  key: Key;
  label: string;
  help: string;
  type: 'text' | 'number' | 'secret' | 'select';
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  /** Extra check on a value that is not empty; returns what is wrong. */
  check?: (value: string) => string | null;
}

interface Group {
  id: string;
  title: string;
  description: string;
  fields: Field[];
  /** An account at another service: the environment sets all of it or none, so its password never goes to a saved address. */
  account?: boolean;
  /** Label of the test button. */
  test?: string;
  /** Check of the whole group, on the values that will be in use. */
  check?: (values: Record<string, string>, hasSecret: (key: Key) => boolean) => string | null;
}

const url = (value: string): URL | null => {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed : null;
  } catch {
    return null;
  }
};
const isOrigin = (value: string) => url(value)?.origin === value.replace(/\/$/, '').toLowerCase();
const webAddress = (value: string) => (url(value) ? null : 'Enter a full address that starts with https:// (or http://).');
const isEmail = (value: string) => z.string().email().safeParse(value).success;
const isProxy = (value: string) => {
  const [address = '', bits, more] = value.split('/');
  const version = isIP(address);
  return version > 0 && more === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (version === 4 ? 32 : 128)));
};

const bucketName = (v: string) =>
  /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(v) && !v.includes('..') ? null : 'Enter the bucket name only, like my-site-media (lowercase letters, numbers and hyphens).';

/** The admin groups; the settings registry (settings-registry.ts) derives its server entries from these. */
export const SERVER_SETTING_GROUPS: Group[] = [
  {
    id: 'address',
    title: 'Site address',
    description: 'The public address of this site. Mayo puts it in links, emails, the sitemap and feeds.',
    fields: [
      {
        key: 'SITE_URL',
        label: 'Site address',
        type: 'text',
        placeholder: 'https://example.com',
        help: 'The address visitors type, without a page at the end. Changing it does not move your site: the domain must already point here. Passkeys only work on the address they were made for, so people need their password after a change.',
        check: (v) => (isOrigin(v) ? null : 'Enter only the address, like https://example.com, without a path.'),
      },
    ],
  },
  {
    id: 'email',
    title: 'Email',
    description: "Mayo sends password reset links, invitations and form notifications through your mail provider. Copy these details from the provider's SMTP settings.",
    account: true,
    test: 'Send test email to me',
    fields: [
      { key: 'SMTP_HOST', label: 'SMTP server', type: 'text', placeholder: 'smtp.example.com', help: 'Leave empty to turn email off.', check: (v) => (/^[a-zA-Z0-9.:_-]+$/.test(v) ? null : 'Enter a server name like smtp.example.com, without https://.') },
      { key: 'SMTP_PORT', label: 'Port', type: 'number', help: '587 for most providers, or 465. Both are encrypted.' },
      { key: 'SMTP_USER', label: 'Username', type: 'text', help: 'Often your full email address.' },
      { key: 'SMTP_PASS', label: 'Password', type: 'secret', help: 'Some providers, such as Gmail, need an "app password" made for this, not your normal password.' },
      { key: 'SMTP_FROM', label: 'Send from', type: 'text', placeholder: 'hello@example.com', help: 'The sender people see. Your provider must allow this address.', check: (v) => (isEmail(v) ? null : 'Enter an email address.') },
    ],
    check: (v) => (v.SMTP_HOST && v.SMTP_FROM === EnvSchema.shape.SMTP_FROM.parse(undefined) ? 'Send from (SMTP_FROM): enter your own sender address.' : null),
  },
  {
    id: 'storage',
    title: 'File storage',
    description: 'Where uploaded images and files are kept. Use cloud storage when the server does not keep its files, for example on serverless hosting. Any S3-compatible service works, and it may charge for storage and traffic.',
    account: true,
    test: 'Test cloud storage',
    fields: [
      { key: 'STORAGE_PROVIDER', label: 'Keep uploads', type: 'select', options: [{ value: 'local', label: 'On this server' }, { value: 's3', label: 'In S3-compatible cloud storage' }, { value: 'vercel-blob', label: 'In Vercel Blob (sites on Vercel)' }], help: 'Files you already uploaded are NOT moved. Copy them to the new place first, or their pictures will be missing.' },
      { key: 'S3_ENDPOINT', label: 'Endpoint', type: 'text', placeholder: 'https://s3.eu-central-1.amazonaws.com', help: 'The address of the storage service, without the bucket name.', check: webAddress },
      { key: 'S3_REGION', label: 'Region', type: 'text', help: 'For example eu-central-1. Some services use "auto".', check: (v) => (/^[a-z0-9][a-z0-9-]*$/i.test(v) ? null : 'Enter a region like eu-central-1, or auto.') },
      { key: 'S3_BUCKET', label: 'Media bucket', type: 'text', help: 'Visitors load pictures from this bucket, so its files must be publicly readable.', check: bucketName },
      { key: 'S3_ACCESS_KEY_ID', label: 'Access key ID', type: 'text', help: 'Use a key that can only reach these buckets.' },
      { key: 'S3_SECRET_ACCESS_KEY', label: 'Secret access key', type: 'secret', help: 'Shown once by the storage service when you create the key.' },
      { key: 'S3_PUBLIC_URL', label: 'Public file address (optional)', type: 'text', placeholder: 'https://media.example.com', help: 'Only when files are served from another address, such as a CDN.', check: webAddress },
      { key: 'BACKUP_S3_BUCKET', label: 'Backup bucket (optional)', type: 'text', help: 'Each scheduled backup is also copied here. It must be a different, PRIVATE bucket: backups hold account data.', check: bucketName },
      { key: 'BACKUP_S3_PREFIX', label: 'Backup folder', type: 'text', help: 'Folder inside the backup bucket.', check: (v) => (!v.startsWith('/') && !v.includes('\\') && !v.split('/').includes('..') ? null : 'Enter a folder inside the bucket, like mayo-backups/, without a leading / or ..') },
    ],
    check: (v, hasSecret) => {
      if (v.BACKUP_S3_BUCKET && v.BACKUP_S3_BUCKET === v.S3_BUCKET) return 'Backup bucket (BACKUP_S3_BUCKET): use a different, private bucket. The media bucket is public.';
      if (v.STORAGE_PROVIDER === 'vercel-blob' && !getEnvConfig().BLOB_STORE_ID) return 'Keep uploads (STORAGE_PROVIDER): connect a Blob store to this project in Vercel first.';
      if (v.STORAGE_PROVIDER !== 's3' && !v.BACKUP_S3_BUCKET) return null;
      const missing = [['Endpoint (S3_ENDPOINT)', v.S3_ENDPOINT], ['Media bucket (S3_BUCKET)', v.STORAGE_PROVIDER !== 's3' || v.S3_BUCKET], ['Access key ID (S3_ACCESS_KEY_ID)', v.S3_ACCESS_KEY_ID], ['Secret access key (S3_SECRET_ACCESS_KEY)', hasSecret('S3_SECRET_ACCESS_KEY')]].filter(([, set]) => !set);
      return missing.length ? `Cloud storage also needs: ${missing.map(([label]) => label).join(', ')}.` : null;
    },
  },
  {
    id: 'uploads',
    title: 'Upload limits',
    description: 'The largest files people may upload to the media library, and the folder cloud uploads go in.',
    fields: [
      { key: 'MAX_UPLOAD_SIZE_MB', label: 'Images and PDFs (MB)', type: 'number', help: 'From 1 to 100. Your hosting may have its own, lower limit.' },
      { key: 'MAX_AUDIO_UPLOAD_SIZE_MB', label: 'Audio, MP3 and M4A (MB)', type: 'number', help: 'From 1 to 100.' },
      { key: 'MAX_VIDEO_UPLOAD_SIZE_MB', label: 'Video, MP4 and WebM (MB)', type: 'number', help: 'From 1 to 200.' },
      {
        // Deliberately not in the storage account group above: a folder set
        // in the environment must lock only itself, not the whole account.
        key: 'S3_KEY_PREFIX',
        label: 'Cloud storage folder (optional)',
        type: 'text',
        placeholder: 'site-a/',
        help: 'Folder inside the media bucket every upload goes under, for sharing one bucket between sites. Only used with S3-compatible cloud storage. Files you already uploaded are NOT moved: changing this makes their pictures missing until you copy them into the new folder.',
        check: (v) => (v.includes('\\') || v.split('/').some((part) => part === '.' || part === '..') ? 'Enter a plain folder like site-a/ or sites/site-a/, without . or .. parts.' : null),
      },
      // Outside the storage account group on purpose: Vercel sets this in the
      // environment, and that must lock only itself, not the whole group.
      {
        key: 'BLOB_STORE_ID',
        label: 'Vercel Blob store ID (optional)',
        type: 'text',
        placeholder: 'store_…',
        help: 'Only for sites on Vercel that keep uploads in Vercel Blob. Copy it from the connected Blob store; existing files are not moved.',
        check: (v) => (/^(store_)?[A-Za-z0-9]+$/.test(v) ? null : 'Enter the store ID only, like store_aBc123, without an address.'),
      },
      { key: 'MEDIA_REQUIRE_AV', label: 'Require an antivirus scan for uploads', type: 'select', options: [{ value: 'false', label: 'Off' }, { value: 'true', label: 'On' }], help: 'On: every upload is refused when the server has no working antivirus scanner (clamscan or clamdscan). Turn it on only when a scanner is installed, or nobody can upload. Off: uploads are scanned when a scanner exists and skipped when none does.' },
    ],
  },
  {
    id: 'security',
    title: 'Security',
    description: 'Sign-in time and limits against password guessing and spam. The defaults suit most sites.',
    fields: [
      { key: 'SESSION_TTL_DAYS', label: 'Stay signed in (days)', type: 'number', help: 'From 1 to 365. Applies to new sign-ins.' },
      { key: 'SESSION_IDLE_TIMEOUT_HOURS', label: 'Sign out after no use (hours)', type: 'number', help: 'From 0 to 8760. 0 (default) turns it off: only the stay-signed-in time above ends a session. When set, a session with no use for this long is signed out.' },
      { key: 'NEW_DEVICE_ALERT', label: 'Email on sign-in from a new browser', type: 'select', options: [{ value: 'false', label: 'Off' }, { value: 'true', label: 'On' }], help: 'Sends the person one email when they sign in with a browser they have not used before. Needs working email settings.' },
      {
        key: 'PASSKEY_USER_VERIFICATION',
        label: 'Passkey fingerprint, face or PIN check',
        type: 'select',
        options: [
          { value: 'required', label: 'Always required' },
          { value: 'preferred', label: 'Preferred, when the device offers it' },
          { value: 'discouraged', label: 'Not asked for' },
        ],
        help: 'What a passkey sign-in asks the device to check. "Always required" is the safest; choose "Preferred" only if some devices cannot do the check and their owners are locked out.',
      },
      { key: 'LOGIN_RATE_LIMIT_MAX', label: 'Failed logins allowed', type: 'number', help: 'Per account and address, every 15 minutes. 0 turns the limit off, which lets anyone guess passwords without end.' },
      { key: 'PUBLIC_RATE_LIMIT_MAX', label: 'Form and comment requests per minute', type: 'number', help: 'Per visitor, also for password resets. 0 turns the limit off.' },
      { key: 'SEARCH_RATE_LIMIT_MAX', label: 'Searches per minute', type: 'number', help: 'Per visitor. 0 turns the limit off.' },
      { key: 'AI_RATE_LIMIT_MAX', label: 'AI calls per minute', type: 'number', help: 'Per application password or user, for MCP and AI-flagged API calls. 0 turns the limit off.' },
      { key: 'AI_RATE_LIMIT_DAILY_MAX', label: 'AI calls per day', type: 'number', help: 'The same AI calls per day. 0 turns the limit off.' },
      { key: 'HSTS_MAX_AGE', label: 'Always use HTTPS for (seconds)', type: 'number', help: 'How long browsers remember to use HTTPS for this site (Strict-Transport-Security, sent only on HTTPS visits). The default is 15552000 (180 days). 0 turns the header off, which lets a first visit use plain HTTP.' },
      { key: 'HSTS_INCLUDE_SUBDOMAINS', label: 'Always use HTTPS for sub-domains too', type: 'select', options: [{ value: 'true', label: 'On' }, { value: 'false', label: 'Off' }], help: 'On (default) adds includeSubDomains to the header above. Turn it off only when a sub-domain still uses plain HTTP.' },
      {
        key: 'TRUST_PROXY',
        label: 'Proxies in front of Mayo',
        type: 'text',
        placeholder: '1',
        help: 'Only when Mayo runs behind nginx, Caddy, a load balancer or a CDN: how many there are, or their IP addresses separated by commas. Leave empty if there is none. Without it, all visitors share one limit; a number that is too high lets visitors fake their address.',
        check: (v) => (/^\d$/.test(v) || v.split(',').every((part) => isProxy(part.trim())) ? null : 'Enter a number from 0 to 9, or IP addresses separated by commas.'),
      },
      {
        key: 'CORS_ORIGIN',
        label: 'Your own websites that may use the API',
        type: 'text',
        placeholder: 'https://app.example.com',
        help: 'Full addresses separated by commas, only for sites you control: they can act for people who are signed in here. Leave empty if you have no separate front end.',
        check: corsOriginsProblem,
      },
      {
        key: 'CORS_PUBLIC_ORIGIN',
        label: 'Other websites that may read the API',
        type: 'text',
        placeholder: 'https://reader.example.com',
        help: 'Full addresses separated by commas. These sites can only read public answers in a browser: never sign-in details, and they cannot save anything. Leave empty if no other site needs this.',
        check: corsOriginsProblem,
      },
    ],
    check: (v) => {
      const perMinute = Number(v.AI_RATE_LIMIT_MAX);
      const perDay = Number(v.AI_RATE_LIMIT_DAILY_MAX);
      return perMinute > 0 && perDay > 0 && perDay < perMinute
        ? 'AI calls per day (AI_RATE_LIMIT_DAILY_MAX) is lower than AI calls per minute, so the daily limit would always win. Raise the daily limit or lower the minute limit.'
        : null;
    },
  },
  {
    id: 'operations',
    title: 'Server operation',
    description: 'How much Mayo writes to its log, how much memory building a theme may use, and the address media links start with. The defaults suit most sites.',
    fields: [
      {
        key: 'LOG_LEVEL',
        label: 'Log detail',
        type: 'select',
        options: [
          { value: '', label: 'Automatic (debug in development, info in production)' },
          { value: 'fatal', label: 'Fatal only' },
          { value: 'error', label: 'Errors' },
          { value: 'warn', label: 'Warnings and errors' },
          { value: 'info', label: 'Normal (info)' },
          { value: 'debug', label: 'Debug (a lot; for finding a problem)' },
          { value: 'trace', label: 'Trace (the most; for finding a problem)' },
          { value: 'silent', label: 'Silent (no log at all)' },
        ],
        help: 'Applies at once, without a restart. Turn it up while you look for a problem, then put it back: debug and trace fill the log quickly, and silent hides the errors you would need.',
      },
      {
        key: 'THEME_BUILD_MEMORY_MB',
        label: 'Memory for building a theme (MB)',
        type: 'number',
        help: 'From 64 to 16384. Only used when a theme is installed from its source and built on this server, in its own process. Raise it when a theme build runs out of memory and the server has room; ready-built themes do not use it.',
      },
      {
        key: 'MEDIA_BASE_URL',
        label: 'Media address (optional)',
        type: 'text',
        placeholder: 'https://media.example.com',
        help: 'Only when uploaded files are served from another address, such as a CDN in front of this site. It replaces the start of every media link, so the files must really be reachable there. Leave empty to serve media from this site (or from the cloud storage address above).',
        check: webAddress,
      },
    ],
  },
  {
    id: 'payments',
    title: 'Payments',
    description: 'Currencies plugins may charge in. Payment keys stay in the server environment only, never here.',
    fields: [
      {
        key: 'PAYMENTS_CURRENCIES',
        label: 'Checkout currencies',
        type: 'text',
        placeholder: 'usd,eur,gbp,inr',
        help: 'Three-letter currency codes separated by commas. A checkout in a currency that is not listed is refused. Your payment provider must also support each currency.',
        check: (v) => {
          const codes = v.split(',').map((c) => c.trim().toLowerCase());
          if (codes.some((c) => !/^[a-z]{3}$/.test(c))) return 'Enter three-letter currency codes separated by commas, like usd,eur,inr.';
          if (new Set(codes).size !== codes.length) return 'Each currency may be listed only once.';
          return null;
        },
      },
    ],
  },
  {
    id: 'plugins',
    title: 'Plugins',
    description: 'How much room plugins may use. Each running plugin is its own process, so the count is what a small server feels first.',
    fields: [
      { key: 'MAYO_MAX_ACTIVE_PLUGINS', label: 'Plugins that may run at once', type: 'number', help: 'From 1 to 1000. The default 20 suits a server with about 1 GB of memory; raise it only when the host has room. Lowering it does not stop plugins that already run.' },
      { key: 'MAYO_PLUGIN_STORAGE_MAX_MB', label: 'Storage per plugin (MB)', type: 'number', help: 'The settings/data space (ctx.storage) one plugin may fill. Lowering it does not delete what a plugin already stored; it only refuses new writes past the limit.' },
      { key: 'MAYO_PLUGIN_FILES_MAX_MB', label: 'Private files per plugin (MB)', type: 'number', help: 'The private-file space (ctx.files) one plugin may fill. Existing files are not deleted when this is lowered.' },
    ],
  },
  {
    id: 'database',
    title: 'Database',
    description: 'Finding a slow database. The connection itself stays in the server environment.',
    fields: [
      { key: 'DATABASE_LOG_SLOW_MS', label: 'Log queries slower than (ms)', type: 'number', help: 'PostgreSQL/MySQL only; 0 turns it off. A line holds the time and the query shape, never values. 200 is a useful start; a very low number logs nearly every query and fills the log.' },
    ],
  },
];

interface Stored {
  values: Record<string, string>;
  secrets: Record<string, string>;
}

// The name/value table for settings that carry a secret: unlike site_settings, no settings list or export reads it.
async function readStored(): Promise<Stored> {
  const sql = await aiTables(getDatabase());
  const [row] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'server'");
  return row ? (JSON.parse(String(row.value)) as Stored) : { values: {}, secrets: {} };
}

const defaultOf = (key: Key): string => String(EnvSchema.shape[key].parse(undefined) ?? '');

/** Set by the server: a value other than the default. A local SITE_URL is only what the installer filled in. */
function setByServer(key: Key): boolean {
  const value = (process.env[key] ?? '').trim();
  if (!value || value === defaultOf(key)) return false;
  return !(key === 'SITE_URL' && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(value));
}
const isLocked = (group: Group, key: Key): boolean => (group.account ? group.fields.some((f) => setByServer(f.key)) : setByServer(key));

function openSecret(key: string, box: string): string {
  try {
    return decryptSecret(box, `setting:${key}`);
  } catch (err) {
    createLogger().error({ err, key }, 'A saved setting cannot be decrypted. Enter it again under Settings.');
    return '';
  }
}

const REFRESH_MS = 10_000;
let refreshedAt = 0;
let current = '{}';

/** Loads the saved settings into `getEnvConfig()`; every few seconds, because another copy of Mayo may have changed them. */
export async function refreshServerSettings(force = false): Promise<void> {
  if (!force && Date.now() - refreshedAt < REFRESH_MS) return;
  refreshedAt = Date.now();
  const values: Record<string, string> = {};
  if (isSystemInstalled(getSiteDir())) {
    const stored = await readStored();
    for (const group of SERVER_SETTING_GROUPS) {
      for (const { key } of group.fields) {
        if (isLocked(group, key)) continue;
        if (stored.values[key] !== undefined) values[key] = stored.values[key];
        else if (stored.secrets[key]) values[key] = openSecret(key, stored.secrets[key]);
      }
    }
  }
  const next = JSON.stringify(values);
  if (next !== current) {
    current = next;
    setSavedSettings(values);
    publicRouteCache.invalidateAll(); // pages hold the site address and media addresses
  }
  applySavedLogLevel(); // loggers made at import time follow the saved level too
}

/** What the admin screen shows. Secrets are only "saved" or "not saved". */
export async function listServerSettings() {
  await refreshServerSettings(true);
  const env = getEnvConfig();
  return SERVER_SETTING_GROUPS.map(({ id, title, description, test, ...group }) => ({
    id,
    title,
    description,
    test: test ?? null,
    fields: group.fields.map(({ check: _check, ...field }) => ({
      ...field,
      default: field.type === 'secret' ? '' : defaultOf(field.key),
      locked: isLocked({ id, title, description, ...group }, field.key),
      ...(field.type === 'secret' ? { value: '', hasValue: Boolean(env[field.key]) } : { value: String(env[field.key] ?? ''), hasValue: true }),
    })),
  }));
}

const Input = z.object({ values: z.record(z.string(), z.union([z.string().max(2000), z.number()])) });

/** Fields that say which account at another service a saved password belongs to. */
const ACCOUNT_KEYS: Key[] = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID'];

/** The one write of the saved-settings row; callers build the whole next value first. */
async function writeStored(next: Stored): Promise<void> {
  const sql = await aiTables(getDatabase());
  await sql.run("DELETE FROM mayo_ai_settings WHERE name = 'server'");
  await sql.run("INSERT INTO mayo_ai_settings (name, value) VALUES ('server', ?)", [JSON.stringify(next)]);
  await refreshServerSettings(true);
}

/** Puts one group's planned values into `next` (the default is not stored, so the site follows a later Mayo). */
function applyPlanned(next: Stored, group: Group, values: Record<string, string>): void {
  for (const { key, type } of group.fields) {
    if (type === 'secret' || isLocked(group, key)) continue;
    if (values[key] === defaultOf(key)) delete next.values[key];
    else next.values[key] = values[key]!;
  }
}

/**
 * Validates one group's sent values against the values in use and returns what saving
 * them would store — without writing. A secret that is left out stays; '' removes it.
 * If an account field changes, that group's saved secrets are forgotten in the plan:
 * a password belongs to the service and account it was entered for, and another
 * account must never receive it. Save, import and import dry-run all plan through
 * here, so a dry run refuses exactly what the import would refuse.
 */
function planGroupSave(
  group: Group,
  stored: Stored,
  env: EnvConfig,
  sentValues: Record<string, string | number | undefined>
): { values: Record<string, string>; secrets: Record<string, string> } {
  const values: Record<string, string> = {};
  const newSecrets: Record<string, string> = {};
  for (const field of group.fields) {
    const sent = sentValues[field.key];
    if (field.type === 'secret') {
      if (sent !== undefined && !isLocked(group, field.key)) newSecrets[field.key] = String(sent);
      continue;
    }
    if (isLocked(group, field.key) || sent === undefined) {
      values[field.key] = String(env[field.key] ?? '');
      continue;
    }
    const value = String(sent).trim() || defaultOf(field.key);
    const shape = EnvSchema.shape[field.key].safeParse(value);
    // An empty value whose default is empty means "automatic" (LOG_LEVEL): the env shape has no empty member.
    const problem = /[\r\n\0]/.test(value) ? 'Enter one line.' : !value && defaultOf(field.key) === '' ? null : !shape.success ? (shape.error.issues[0]?.message ?? 'Invalid value.') : value ? (value === defaultOf(field.key) ? null : (field.check?.(value) ?? null)) : null;
    if (problem) throw new ToolError('VALIDATION_ERROR', `${field.label} (${field.key}): ${problem}`, 422, false, [{ path: field.key, message: problem }]);
    values[field.key] = field.key === 'SITE_URL' ? new URL(value).origin : value;
  }
  if (group.fields.every((f) => isLocked(group, f.key))) throw new ToolError('SET_BY_SERVER', "These settings are set in the server's environment, so they cannot be changed here.", 409);

  const secrets = { ...stored.secrets };
  if (group.account) {
    if (group.fields.some((f) => ACCOUNT_KEYS.includes(f.key) && (stored.values[f.key] ?? defaultOf(f.key)) !== values[f.key])) {
      for (const f of group.fields) delete secrets[f.key];
    }
  }
  for (const [key, value] of Object.entries(newSecrets)) {
    if (value) secrets[key] = encryptSecret(value, `setting:${key}`); // a clear 503 when MAYO_SECRET_KEY is missing
    else delete secrets[key];
  }
  const problem = group.check?.(values, (key) => Boolean(secrets[key]));
  if (problem) throw new ToolError('VALIDATION_ERROR', problem, 422, false, [{ path: group.id, message: problem }]);
  return { values, secrets };
}

/** Saves one group. A secret that is left out stays; '' removes it. */
export async function saveServerSettings(groupId: string, input: unknown): Promise<void> {
  const group = SERVER_SETTING_GROUPS.find((g) => g.id === groupId);
  if (!group) throw new ToolError('NOT_FOUND', 'There is no such group of settings.', 404);
  const parsed = Input.safeParse(input);
  if (!parsed.success) throw new ToolError('VALIDATION_ERROR', 'Invalid settings.', 422, false, parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const stored = await readStored();
  const { values, secrets } = planGroupSave(group, stored, getEnvConfig(), parsed.data.values);
  const next: Stored = { values: { ...stored.values }, secrets };
  applyPlanned(next, group, values);
  await writeStored(next);
}

/** What to do about a failed test email, with the mail server's own words after it. */
function mailProblem(raw: string): string {
  const advice = /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ECONNRESET|timed? ?out|too long/i.test(raw)
    ? 'The mail server did not answer. Check the server name and the port.'
    : /\b(530|534|535)\b|authenticat|credentials/i.test(raw)
      ? 'The mail server refused the sign-in. Check the user name and the password.'
      : 'The email was not sent.';
  return `${advice} Details: ${raw}`;
}

/** Tries the saved settings for real; returns what to tell the person. */
export async function testServerSettings(groupId: string, userEmail: string): Promise<string> {
  await refreshServerSettings(true);
  if (groupId === 'email') {
    const brand = await getBrandName(getDatabase().db);
    const result = await sendMail({ to: userEmail, subject: `Test email from your ${brand} site`, text: 'It works: this site can send email.' });
    if (result.sent) {
      const { markEmailTested } = await import('./first-steps.js');
      await markEmailTested(getDatabase().db).catch(() => undefined);
    }
    if (result.sent) return `Test email sent to ${userEmail}. Check the inbox and the spam folder.`;
    throw new ToolError('TEST_FAILED', result.reason === 'not_configured' ? 'Save the email settings first.' : mailProblem(result.error ?? 'unknown error'), 502);
  }
  if (groupId === 'storage') {
    if (getEnvConfig().STORAGE_PROVIDER === 'local') throw new ToolError('TEST_FAILED', 'Uploads are kept on this server. Choose cloud storage and save first.', 400);
    const key = `mayo-test-${randomUUID()}.txt`;
    try {
      const store = getStorageProvider(getUploadsDir(getSiteDir()));
      await store.putObject(key, Buffer.from('mayo'), 'text/plain');
      const seen = await fetch(store.getPublicUrl(key), { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false);
      await store.deleteObject(key);
      if (seen) return 'It works: a test file was saved, read from its public address and deleted.';
    } catch (err) {
      throw new ToolError('TEST_FAILED', `Cloud storage did not accept the test file: ${err instanceof Error ? err.message : String(err)}`, 502);
    }
    throw new ToolError('TEST_FAILED', 'Files can be saved, but visitors cannot see them. Allow public reading of the media bucket, or correct the public file address.', 502);
  }
  throw new ToolError('NOT_FOUND', 'There is nothing to test here.', 404);
}

/** Saved (non-secret) server values, for a settings export. Environment-locked values are not saved, so not exported. */
export async function exportSavedServerSettings(): Promise<Record<string, string>> {
  const stored = await readStored();
  const known = new Set(SERVER_SETTING_GROUPS.flatMap((g) => g.fields.filter((f) => f.type !== 'secret').map((f) => f.key as string)));
  return Object.fromEntries(Object.entries(stored.values).filter(([key]) => known.has(key)));
}

/**
 * Plans an import of exported server values: every group is validated (field checks,
 * the group's cross-field check, the account guard) into one next stored value, and
 * nothing is written. A group the environment locks is skipped and named instead of
 * failing the import. Throws the same 422 the import would throw, so the dry run and
 * the import agree.
 */
async function planImport(values: Record<string, string>): Promise<{ next: Stored; applied: string[]; skippedLocked: string[] }> {
  await refreshServerSettings(true);
  const stored = await readStored();
  const env = getEnvConfig();
  const next: Stored = { values: { ...stored.values }, secrets: { ...stored.secrets } };
  const applied: string[] = [];
  const skippedLocked: string[] = [];
  for (const group of SERVER_SETTING_GROUPS) {
    const mine = Object.fromEntries(group.fields.filter((f) => f.type !== 'secret' && values[f.key] !== undefined).map((f) => [f.key, values[f.key]]));
    if (!Object.keys(mine).length) continue;
    if (group.fields.every((f) => isLocked(group, f.key))) {
      skippedLocked.push(...Object.keys(mine));
      continue;
    }
    // Guard compares against the saved account; secrets carry over from earlier groups in the plan.
    const planned = planGroupSave(group, { values: stored.values, secrets: next.secrets }, env, mine);
    applyPlanned(next, group, planned.values);
    next.secrets = planned.secrets;
    applied.push(...Object.keys(mine));
  }
  return { next, applied, skippedLocked };
}

/** Refuses an import file the import itself would refuse, changing nothing (the dry run). */
export async function validateSavedServerSettingsImport(values: Record<string, string>): Promise<void> {
  await planImport(values);
}

/**
 * Applies exported server values all at once: every group is validated first and the
 * saved settings are written in one write, so a file that is invalid in any group
 * changes nothing — no half-applied import without a history entry to revert.
 */
export async function importSavedServerSettings(values: Record<string, string>): Promise<{ applied: string[]; skippedLocked: string[] }> {
  const { next, applied, skippedLocked } = await planImport(values);
  if (applied.length) await writeStored(next);
  return { applied, skippedLocked };
}


/**
 * Replaces all saved non-secret values with `values` (validated like a save).
 * Only for reset/revert, where the snapshot came from this same site. The account
 * guard applies here too: if the snapshot's mail/storage account differs from the
 * account now saved (a reset clears it; reverting that reset brings the old one
 * back), the group's saved secrets are forgotten, so a password entered for one
 * account is never sent to another. Secrets whose account is unchanged stay.
 * Everything is validated before the one write, so a refusal changes nothing.
 */
export async function replaceSavedServerSettings(values: Record<string, string>): Promise<{ skippedLocked: string[] }> {
  const stored = await readStored();
  const skippedLocked: string[] = [];
  const nextValues: Record<string, string> = {};
  const nextSecrets = { ...stored.secrets };
  for (const group of SERVER_SETTING_GROUPS) {
    const mine: Record<string, string> = {};
    for (const field of group.fields) {
      if (field.type === 'secret') continue;
      const raw = values[field.key];
      if (raw !== undefined && isLocked(group, field.key)) skippedLocked.push(field.key);
      const value = (raw === undefined || isLocked(group, field.key) ? defaultOf(field.key) : raw.trim()) || defaultOf(field.key);
      const shape = EnvSchema.shape[field.key].safeParse(value);
      const problem = /[\r\n\0]/.test(value) ? 'Enter one line.' : !value && defaultOf(field.key) === '' ? null : !shape.success ? (shape.error.issues[0]?.message ?? 'Invalid value.') : value === defaultOf(field.key) ? null : (field.check?.(value) ?? null);
      if (problem) throw new ToolError('VALIDATION_ERROR', `${field.label} (${field.key}): ${problem}`, 422, false, [{ path: field.key, message: problem }]);
      mine[field.key] = field.key === 'SITE_URL' ? new URL(value).origin : value;
      if (mine[field.key] !== defaultOf(field.key) && !isLocked(group, field.key)) nextValues[field.key] = mine[field.key]!;
    }
    if (group.account && !group.fields.every((f) => isLocked(group, f.key))) {
      if (group.fields.some((f) => ACCOUNT_KEYS.includes(f.key) && (stored.values[f.key] ?? defaultOf(f.key)) !== mine[f.key])) {
        for (const f of group.fields) delete nextSecrets[f.key];
      }
    }
    const problem = group.check?.(mine, (key) => Boolean(nextSecrets[key]));
    // A group back at its defaults (reset) must not fail its own cross-field check.
    if (problem && Object.keys(mine).some((key) => mine[key] !== defaultOf(key as Key))) {
      throw new ToolError('VALIDATION_ERROR', problem, 422, false, [{ path: group.id, message: problem }]);
    }
  }
  await writeStored({ values: nextValues, secrets: nextSecrets });
  return { skippedLocked };
}
