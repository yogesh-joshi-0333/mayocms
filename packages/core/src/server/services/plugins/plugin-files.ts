/**
 * @module services/plugins/plugin-files.ts
 * @description Protected downloads for plugins (permission `files:private`): files a plugin keeps
 * outside /uploads (`<site>/data/private-files/<slug>/<name>`), never served directly. After its own
 * permission check (purchase, licence, membership) the plugin asks for a signed, short-lived link:
 * `/api/v1/downloads/<payload>.<hmac>`. The HMAC key is generated once and kept privately in
 * site_settings (`download_secret`).
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { and, eq, like } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { siteSettings } from '../../db/schema.js';
import { execAll, execGet, execRun, execUpdateReturning } from '../../db/async-adapter.js';
import { getSiteDir } from '../../config/paths.js';
import { PLUGIN_FILES_MAX_COUNT, pluginFilesMaxBytes } from './plugin-limits.js';

/** Biggest file a plugin may store through ctx.files.put (it travels over the worker channel). */
export const PLUGIN_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const DOWNLOAD_TTL_DEFAULT_S = 15 * 60;
export const DOWNLOAD_TTL_MAX_S = 24 * 60 * 60;
/** Most downloads one signed link may allow when the plugin sets `maxUses` (#100). */
export const DOWNLOAD_MAX_USES = 1000;

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9-]+$/;
/** Names Windows reserves as devices, with or without an extension (CON.txt is still CON). */
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/** One flat file name: letters, digits, dot, dash, underscore; no folders, no '..'. */
export function isValidPluginFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    NAME_RE.test(name) &&
    !name.includes('..') &&
    !name.endsWith('.') &&
    !WINDOWS_RESERVED.test(name)
  );
}

/**
 * The plugin's private folder, refusing a symlinked folder: files must stay
 * under <site>/data/private-files/<slug>, never wherever a link points.
 */
function privateDir(slug: string, siteDir?: string): string {
  const dir = pluginFilesDir(slug, siteDir);
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) {
    throw new Error(`files: the private folder of plugin "${slug}" is a symbolic link; refusing to use it.`);
  }
  return dir;
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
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
  // Strict base64 with correct padding, length-capped before decoding so a
  // huge string is refused without allocating its decoded copy first.
  const maxEncoded = Math.ceil(PLUGIN_FILE_MAX_BYTES / 3) * 4;
  if (
    typeof base64 !== 'string' ||
    base64.length > maxEncoded ||
    base64.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
  ) {
    throw new Error('files.put: content must be a base64 string.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64) throw new Error('files.put: content must be a base64 string.');
  if (bytes.length > PLUGIN_FILE_MAX_BYTES) throw new Error('files.put: file is larger than 10 MB.');
  const maxTotalBytes = limits.maxTotalBytes ?? pluginFilesMaxBytes();
  const maxFiles = limits.maxFiles ?? PLUGIN_FILES_MAX_COUNT;
  if (isSymlink(path)) throw new Error('files.put: that name is a symbolic link; refusing to write through it.');
  const existing = listPluginFiles(slug, siteDir);
  // Windows/macOS file systems are case-insensitive: Book.pdf replaces book.pdf.
  const old = existing.find((f) => f.name.toLowerCase() === (name as string).toLowerCase());
  if (!old && existing.length >= maxFiles) {
    throw new Error(`files.put: private-files limit reached (${maxFiles} files per plugin). Delete a file first.`);
  }
  const totalAfter = existing.reduce((sum, f) => sum + f.size, 0) - (old?.size ?? 0) + bytes.length;
  if (totalAfter > maxTotalBytes && bytes.length > (old?.size ?? 0)) {
    throw new Error(
      `files.put: private-files limit reached (${Math.round(maxTotalBytes / (1024 * 1024))} MB per plugin; raise it under Settings → Plugins (MAYO_PLUGIN_FILES_MAX_MB) if the host has room).`
    );
  }
  mkdirSync(privateDir(slug, siteDir), { recursive: true });
  writeFileSync(path, bytes);
  return { name: name as string, size: bytes.length };
}

export function deletePluginFile(slug: string, name: unknown, siteDir?: string): boolean {
  privateDir(slug, siteDir);
  const path = filePath(slug, name, siteDir);
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

export function listPluginFiles(slug: string, siteDir?: string): { name: string; size: number }[] {
  const dir = privateDir(slug, siteDir);
  if (!existsSync(dir)) return [];
  const out: { name: string; size: number }[] = [];
  for (const n of readdirSync(dir)) {
    if (!isValidPluginFileName(n)) continue;
    try {
      const stat = lstatSync(join(dir, n));
      // Only real files count: a symlink, folder or vanished entry is not a
      // stored private file and must not crash or inflate the totals.
      if (stat.isFile()) out.push({ name: n, size: stat.size });
    } catch {
      // Vanished between listing and stat: not a stored file.
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Full path of an existing private file, else null. */
export function resolvePluginFile(slug: string, name: unknown, siteDir?: string): string | null {
  if (!SLUG_RE.test(slug) || !isValidPluginFileName(name)) return null;
  try {
    const dir = privateDir(slug, siteDir);
    const path = join(dir, name);
    if (!existsSync(path) || isSymlink(path) || !lstatSync(path).isFile()) return null;
    const real = realpathSync(path);
    return real.startsWith(realpathSync(dir) + sep) ? real : null;
  } catch {
    return null;
  }
}

async function getDownloadSecret(db: MayoDB): Promise<string> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'download_secret')));
  // A short stored value (damaged or imported) is a guessable signing key:
  // replace it. Links signed with it stop working, which is the point.
  if (row?.value && row.value.length >= 32) return row.value;
  const secret = randomBytes(32).toString('hex');
  if (row) {
    await execRun(db.update(siteSettings).set({ value: secret, isPublic: false }).where(eq(siteSettings.key, 'download_secret')));
    return secret;
  }
  await execRun(
    db.insert(siteSettings).values({ key: 'download_secret', value: secret, isPublic: false }).onConflictDoNothing()
  );
  // Another request may have won the insert race; re-read so both use the same key.
  const stored = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'download_secret')));
  return stored?.value && stored.value.length >= 32 ? stored.value : secret;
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
  /** Downloads this link allows, or null for no limit within its lifetime. */
  maxUses: number | null;
  /** This link's own id, for counting its uses; null on links made without a limit. */
  tokenId: string | null;
}

const usesKey = (tokenId: string) => `download_uses:${tokenId}`;

/** Forgets use counters of links that have expired (their tokens can never be used again). */
async function pruneExpiredUses(db: MayoDB, now: number): Promise<void> {
  const rows = await execAll(db.select().from(siteSettings).where(like(siteSettings.key, 'download_uses:%')));
  for (const row of rows) {
    let expiresAt = 0;
    try {
      expiresAt = Number((JSON.parse(row.value ?? '{}') as { e?: unknown }).e) || 0;
    } catch {
      expiresAt = 0;
    }
    if (expiresAt <= now) await execRun(db.delete(siteSettings).where(eq(siteSettings.key, row.key)));
  }
}

/**
 * Signs a link for one of the plugin's private files. ttlSeconds: 1..86400 (default 900).
 * maxUses (1..1000): the link stops working after that many downloads (#100); without it
 * the link works until it expires.
 */
export async function createDownloadToken(
  db: MayoDB,
  slug: string,
  name: unknown,
  opts: { ttlSeconds?: unknown; filename?: unknown; maxUses?: unknown } = {},
  now: number = Date.now()
): Promise<{ token: string; expiresAt: number }> {
  if (!SLUG_RE.test(slug)) throw new Error(`Invalid plugin slug '${slug}'.`);
  if (!isValidPluginFileName(name)) throw new Error('files.signedUrl: invalid file name.');
  const ttl = opts.ttlSeconds === undefined ? DOWNLOAD_TTL_DEFAULT_S : opts.ttlSeconds;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > DOWNLOAD_TTL_MAX_S) {
    throw new Error(`files.signedUrl: ttlSeconds must be a whole number from 1 to ${DOWNLOAD_TTL_MAX_S}.`);
  }
  const maxUses = opts.maxUses === undefined ? null : opts.maxUses;
  if (maxUses !== null && (typeof maxUses !== 'number' || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > DOWNLOAD_MAX_USES)) {
    throw new Error(`files.signedUrl: maxUses must be a whole number from 1 to ${DOWNLOAD_MAX_USES}.`);
  }
  const filename = opts.filename === undefined ? name : opts.filename;
  if (!isValidPluginFileName(filename)) throw new Error('files.signedUrl: invalid download file name.');
  const expiresAt = now + ttl * 1000;
  const tokenId = maxUses === null ? null : randomBytes(16).toString('hex');
  if (tokenId) {
    await pruneExpiredUses(db, now);
    // The counter starts at signing time, so claiming a use is only ever a compare-and-swap.
    await execRun(
      db.insert(siteSettings).values({ key: usesKey(tokenId), value: JSON.stringify({ u: 0, e: expiresAt }), isPublic: false }).onConflictDoNothing()
    );
  }
  const payload = Buffer.from(
    JSON.stringify({ p: slug, f: name, n: filename, e: expiresAt, ...(tokenId ? { j: tokenId, m: maxUses } : {}) })
  ).toString('base64url');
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
  let data: { p?: unknown; f?: unknown; n?: unknown; e?: unknown; j?: unknown; m?: unknown };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof data.p !== 'string' || !SLUG_RE.test(data.p)) return null;
  if (!isValidPluginFileName(data.f) || !isValidPluginFileName(data.n)) return null;
  if (typeof data.e !== 'number' || !Number.isInteger(data.e) || data.e <= now) return null;
  const limited = data.j !== undefined || data.m !== undefined;
  if (limited && (typeof data.j !== 'string' || !/^[a-f0-9]{32}$/.test(data.j))) return null;
  if (limited && (typeof data.m !== 'number' || !Number.isInteger(data.m) || data.m < 1 || data.m > DOWNLOAD_MAX_USES)) return null;
  return {
    plugin: data.p,
    name: data.f,
    filename: data.n,
    expiresAt: data.e,
    maxUses: limited ? (data.m as number) : null,
    tokenId: limited ? (data.j as string) : null,
  };
}

const readUses = (value: string | null | undefined): number | null => {
  try {
    const u = (JSON.parse(value ?? '{}') as { u?: unknown }).u;
    // A damaged counter (negative, fractional, text) fails closed: it must
    // never grant more downloads than the link allows.
    return typeof u === 'number' && Number.isInteger(u) && u >= 0 ? u : null;
  } catch {
    return null;
  }
};

/**
 * True when a limited link still has a use left, without spending it. HEAD and Range
 * requests check this so a spent link answers 404 for them too, but only a full GET
 * that serves the file spends a use (claimDownloadUse).
 */
export async function hasDownloadUse(db: MayoDB, grant: DownloadGrant): Promise<boolean> {
  if (grant.maxUses === null || !grant.tokenId) return true;
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, usesKey(grant.tokenId))));
  if (!row) return false; // No counter: the link was not made here, or its count was pruned.
  const uses = readUses(row.value);
  return uses !== null && uses < grant.maxUses;
}

/**
 * Spends one use of a limited link. True when the download may go ahead. The counter lives
 * in site_settings (`download_uses:<id>`) and is changed with a compare-and-swap update,
 * so two downloads at the same moment cannot both take the last use. Links without a
 * limit always pass and write nothing.
 */
export async function claimDownloadUse(db: MayoDB, grant: DownloadGrant, now: number = Date.now()): Promise<boolean> {
  if (grant.maxUses === null || !grant.tokenId) return true;
  const key = usesKey(grant.tokenId);
  for (let attempt = 0; attempt < 10; attempt++) {
    const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
    if (!row) return false; // No counter: the link was not made here, or its count was pruned.
    const uses = readUses(row.value);
    if (uses === null || uses >= grant.maxUses) return false;
    const next = JSON.stringify({ u: uses + 1, e: grant.expiresAt });
    const changed = await execUpdateReturning(
      db.update(siteSettings).set({ value: next, updatedAt: new Date(now).toISOString() }).where(and(eq(siteSettings.key, key), eq(siteSettings.value, row.value))),
      () => db.select().from(siteSettings).where(eq(siteSettings.key, key))
    );
    // MySQL rereads after the update, so check the value is the one we wrote.
    if (changed && (changed as { value?: string }).value === next) return true;
    if (changed && !(changed as { value?: string }).value) return true;
  }
  return false;
}
