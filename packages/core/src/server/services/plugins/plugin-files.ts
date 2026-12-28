/**
 * @module services/plugins/plugin-files.ts
 * @description Protected downloads for plugins (permission `files:private`): files a plugin keeps
 * outside /uploads (`<site>/data/private-files/<slug>/<name>`), never served directly. After its own
 * permission check (purchase, licence, membership) the plugin asks for a signed, short-lived link:
 * `/api/v1/downloads/<payload>.<hmac>`. The HMAC key is generated once and kept privately in
 * site_settings (`download_secret`).
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { siteSettings } from '../../db/schema.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { getSiteDir } from '../../config/paths.js';
import { PLUGIN_FILES_MAX_COUNT, pluginFilesMaxBytes } from './plugin-limits.js';

/** Biggest file a plugin may store through ctx.files.put (it travels over the worker channel). */
export const PLUGIN_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const DOWNLOAD_TTL_DEFAULT_S = 15 * 60;
export const DOWNLOAD_TTL_MAX_S = 24 * 60 * 60;

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9-]+$/;

/** One flat file name: letters, digits, dot, dash, underscore; no folders, no '..'. */
export function isValidPluginFileName(name: unknown): name is string {
  return typeof name === 'string' && NAME_RE.test(name) && !name.includes('..');
}

export function pluginFilesDir(slug: string, siteDir: string = getSiteDir()): string {
  if (!SLUG_RE.test(slug)) throw new Error(`Invalid plugin slug '${slug}'.`);
  return join(siteDir, 'data', 'private-files', slug);
}

function filePath(slug: string, name: unknown, siteDir?: string): string {
  if (!isValidPluginFileName(name)) {
    throw new Error('files: name must be 1-128 letters, digits, ".", "-" or "_" (no folders).');
  }
  return join(pluginFilesDir(slug, siteDir), name);
}

/**
 * Stores (or replaces) a private file from base64 content. Totals are capped
 * too (Audit 220): at most `PLUGIN_FILES_MAX_COUNT` files and
 * `MAYO_PLUGIN_FILES_MAX_MB` (default 100 MB) per plugin. Replacing a file
 * counts its new size once, and shrinking is always allowed.
 */
export function putPluginFile(
  slug: string,
  name: unknown,
  base64: unknown,
  siteDir?: string,
  limits: { maxTotalBytes?: number; maxFiles?: number } = {}
): { name: string; size: number } {
  const path = filePath(slug, name, siteDir);
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw new Error('files.put: content must be a base64 string.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > PLUGIN_FILE_MAX_BYTES) throw new Error('files.put: file is larger than 10 MB.');
  const maxTotalBytes = limits.maxTotalBytes ?? pluginFilesMaxBytes();
  const maxFiles = limits.maxFiles ?? PLUGIN_FILES_MAX_COUNT;
  const existing = listPluginFiles(slug, siteDir);
  const old = existing.find((f) => f.name === name);
  if (!old && existing.length >= maxFiles) {
    throw new Error(`files.put: private-files limit reached (${maxFiles} files per plugin). Delete a file first.`);
  }
  const totalAfter = existing.reduce((sum, f) => sum + f.size, 0) - (old?.size ?? 0) + bytes.length;
  if (totalAfter > maxTotalBytes && bytes.length > (old?.size ?? 0)) {
    throw new Error(
      `files.put: private-files limit reached (${Math.round(maxTotalBytes / (1024 * 1024))} MB per plugin; raise MAYO_PLUGIN_FILES_MAX_MB if the host has room).`
    );
  }
  mkdirSync(pluginFilesDir(slug, siteDir), { recursive: true });
  writeFileSync(path, bytes);
  return { name: name as string, size: bytes.length };
}

export function deletePluginFile(slug: string, name: unknown, siteDir?: string): boolean {
  const path = filePath(slug, name, siteDir);
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

export function listPluginFiles(slug: string, siteDir?: string): { name: string; size: number }[] {
  const dir = pluginFilesDir(slug, siteDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => isValidPluginFileName(n))
    .map((n) => ({ name: n, size: statSync(join(dir, n)).size }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Full path of an existing private file, else null. */
export function resolvePluginFile(slug: string, name: unknown, siteDir?: string): string | null {
  if (!SLUG_RE.test(slug) || !isValidPluginFileName(name)) return null;
  const path = join(pluginFilesDir(slug, siteDir), name);
  return existsSync(path) && statSync(path).isFile() ? path : null;
}

async function getDownloadSecret(db: MayoDB): Promise<string> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'download_secret')));
  if (row?.value) return row.value;
  const secret = randomBytes(32).toString('hex');
  await execRun(
    db.insert(siteSettings).values({ key: 'download_secret', value: secret, isPublic: false }).onConflictDoNothing()
  );
  // Another request may have won the insert race; re-read so both use the same key.
  const stored = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'download_secret')));
  return stored?.value ?? secret;
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(`download:${payload}`).digest('base64url');
}

export interface DownloadGrant {
  plugin: string;
  name: string;
  /** File name the browser saves as (defaults to name). */
  filename: string;
  expiresAt: number;
}

/** Signs a link for one of the plugin's private files. ttlSeconds: 1..86400 (default 900). */
export async function createDownloadToken(
  db: MayoDB,
  slug: string,
  name: unknown,
  opts: { ttlSeconds?: unknown; filename?: unknown } = {},
  now: number = Date.now()
): Promise<{ token: string; expiresAt: number }> {
  if (!SLUG_RE.test(slug)) throw new Error(`Invalid plugin slug '${slug}'.`);
  if (!isValidPluginFileName(name)) throw new Error('files.signedUrl: invalid file name.');
  const ttl = opts.ttlSeconds === undefined ? DOWNLOAD_TTL_DEFAULT_S : opts.ttlSeconds;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > DOWNLOAD_TTL_MAX_S) {
    throw new Error(`files.signedUrl: ttlSeconds must be a whole number from 1 to ${DOWNLOAD_TTL_MAX_S}.`);
  }
  const filename = opts.filename === undefined ? name : opts.filename;
  if (!isValidPluginFileName(filename)) throw new Error('files.signedUrl: invalid download file name.');
  const expiresAt = now + ttl * 1000;
  const payload = Buffer.from(JSON.stringify({ p: slug, f: name, n: filename, e: expiresAt })).toString('base64url');
  return { token: `${payload}.${sign(await getDownloadSecret(db), payload)}`, expiresAt };
}

/** The grant inside a valid, unexpired token, otherwise null. */
export async function verifyDownloadToken(db: MayoDB, token: string, now: number = Date.now()): Promise<DownloadGrant | null> {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts as [string, string];
  const expected = Buffer.from(sign(await getDownloadSecret(db), payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let data: { p?: unknown; f?: unknown; n?: unknown; e?: unknown };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof data.p !== 'string' || !SLUG_RE.test(data.p)) return null;
  if (!isValidPluginFileName(data.f) || !isValidPluginFileName(data.n)) return null;
  if (typeof data.e !== 'number' || !Number.isFinite(data.e) || data.e <= now) return null;
  return { plugin: data.p, name: data.f, filename: data.n, expiresAt: data.e };
}
