import { randomUUID } from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import { getEnvConfig } from '../../config/env.js';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

export class RedirectError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'RedirectError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

// Backslash (browsers read it as '/') and C0/DEL control characters.
const UNSAFE_URL_CHARS = /[\\\u0000-\u001f\u007f]/;

/** Paths owned by the app itself; redirects must never shadow them. */
const RESERVED_PREFIXES = ['/admin', '/api', '/setup', '/uploads', '/wp-json', '/_astro', '/theme-assets', '/plugin-assets', '/__mayo', '/robots.txt', '/sitemap.xml', '/feed.xml'];

function safeDecode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** True when `path` is one of the app's own routes, matched on segment boundaries (`/admin-old` is not). */
export function isReservedPath(path: string): boolean {
  const p = safeDecode(path).toLowerCase();
  return RESERVED_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

/** Normalises a source path to its decoded form without query, hash or trailing slash. */
export function normalizeRedirectPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    throw new RedirectError('INVALID_FROM_PATH', 'Source path must start with a single "/".', 400);
  }
  const withoutQuery = safeDecode(trimmed.split(/[?#]/)[0] ?? '/');
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.replace(/\/+$/, '');
  }
  return withoutQuery;
}

function normalizeSourcePath(raw: string): string {
  const fromPath = normalizeRedirectPath(raw);
  if (UNSAFE_URL_CHARS.test(fromPath)) {
    throw new RedirectError('INVALID_FROM_PATH', 'Source path contains invalid characters.', 400);
  }
  if (isReservedPath(fromPath)) {
    throw new RedirectError('RESERVED_FROM_PATH', `Source path '${fromPath}' is reserved by the application.`, 400);
  }
  return fromPath;
}

export function validateRedirectTarget(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new RedirectError('INVALID_TO_URL', 'Target URL is required.', 400);
  }
  if (UNSAFE_URL_CHARS.test(trimmed)) {
    throw new RedirectError('INVALID_TO_URL', 'Target URL must not contain backslashes or control characters.', 400);
  }
  if (trimmed.startsWith('/')) {
    const base = 'http://local.invalid';
    let host: string;
    try {
      host = new URL(trimmed, base).host;
    } catch {
      host = '';
    }
    if (trimmed.startsWith('//') || host !== 'local.invalid') {
      throw new RedirectError('INVALID_TO_URL', 'Relative target must stay on this site.', 400);
    }
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RedirectError('INVALID_TO_URL', 'Target URL must be a relative path or an http(s) URL.', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RedirectError('INVALID_TO_URL', 'External target URL must use http or https.', 400);
  }
  return parsed.href;
}

/** The local path a target points at (relative, or absolute on SITE_URL's host), else null. */
function extractComparablePath(toUrl: string): string | null {
  if (toUrl.startsWith('/')) {
    return normalizeRedirectPath(toUrl);
  }
  try {
    const target = new URL(toUrl);
    if (target.host === new URL(getEnvConfig().SITE_URL).host) {
      return normalizeRedirectPath(target.pathname);
    }
  } catch {
    // Unparseable SITE_URL: treat the target as external.
  }
  return null;
}

async function assertNoLoop(
  db: MayoDB,
  fromPath: string,
  toUrl: string,
  excludeId?: string
): Promise<void> {
  const { redirects } = schemaFor(db);
  const directTarget = extractComparablePath(toUrl);
  if (!directTarget) return;
  if (directTarget === fromPath) {
    throw new RedirectError('REDIRECT_LOOP', 'Redirect cannot point to itself.', 400);
  }

  const all = await execAll(db.select().from(redirects));
  const byFrom = new Map<string, string>();
  for (const row of all) {
    if (excludeId && row.id === excludeId) continue;
    byFrom.set(normalizeRedirectPath(row.fromPath), row.toUrl);
  }
  byFrom.set(fromPath, toUrl);

  const visited = new Set<string>([fromPath]);
  let cursor: string | null = directTarget;
  for (let steps = 0; steps < 25 && cursor; steps++) {
    if (visited.has(cursor)) {
      throw new RedirectError('REDIRECT_LOOP', `Redirect loop detected involving '${cursor}'.`, 400);
    }
    visited.add(cursor);
    const nextTo = byFrom.get(cursor);
    cursor = nextTo ? extractComparablePath(nextTo) : null;
  }
}

export async function listRedirects(db: MayoDB) {
  const { redirects } = schemaFor(db);
  return execAll(db.select().from(redirects).orderBy(desc(redirects.createdAt)));
}

export async function createRedirect(
  db: MayoDB,
  input: { fromPath: string; toUrl: string; statusCode: 301 | 302 }
) {
  const { redirects } = schemaFor(db);
  const fromPath = normalizeSourcePath(input.fromPath);
  const toUrl = validateRedirectTarget(input.toUrl);

  const existing = await execGet(db.select().from(redirects).where(eq(redirects.fromPath, fromPath)));
  if (existing) {
    throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${fromPath}' already exists.`, 409);
  }

  await assertNoLoop(db, fromPath, toUrl);

  const id = randomUUID();
  const createdAt = new Date().toISOString();
  await execRun(
    db.insert(redirects).values({
      id,
      fromPath,
      toUrl,
      statusCode: input.statusCode,
      hits: 0,
      createdAt,
    })
  );
  invalidateRedirectCache();
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id))))!;
}

export async function updateRedirect(
  db: MayoDB,
  id: string,
  input: { fromPath?: string; toUrl?: string; statusCode?: 301 | 302 }
) {
  const { redirects } = schemaFor(db);
  const existing = await execGet(db.select().from(redirects).where(eq(redirects.id, id)));
  if (!existing) {
    throw new RedirectError('REDIRECT_NOT_FOUND', 'Redirect not found.', 404);
  }

  const nextFrom = input.fromPath !== undefined ? normalizeSourcePath(input.fromPath) : existing.fromPath;
  const nextTo = input.toUrl !== undefined ? validateRedirectTarget(input.toUrl) : existing.toUrl;
  const nextCode = input.statusCode ?? (existing.statusCode as 301 | 302);

  if (nextFrom !== existing.fromPath) {
    const conflict = await execGet(db.select().from(redirects).where(eq(redirects.fromPath, nextFrom)));
    if (conflict) {
      throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${nextFrom}' already exists.`, 409);
    }
  }

  await assertNoLoop(db, nextFrom, nextTo, id);

  await execRun(
    db
      .update(redirects)
      .set({ fromPath: nextFrom, toUrl: nextTo, statusCode: nextCode })
      .where(eq(redirects.id, id))
  );
  invalidateRedirectCache();
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id))))!;
}

export async function deleteRedirect(db: MayoDB, id: string): Promise<void> {
  const { redirects } = schemaFor(db);
  const existing = await execGet(db.select({ id: redirects.id }).from(redirects).where(eq(redirects.id, id)));
  if (!existing) {
    throw new RedirectError('REDIRECT_NOT_FOUND', 'Redirect not found.', 404);
  }
  await execRun(db.delete(redirects).where(eq(redirects.id, id)));
  invalidateRedirectCache();
}

type RedirectEntry = { id: string; toUrl: string; statusCode: number };
let redirectCache: { db: MayoDB; byPath: Map<string, RedirectEntry> } | null = null;
let redirectCacheGeneration = 0;

/** Drops the in-memory redirect map; the next request reloads it. */
export function invalidateRedirectCache(): void {
  redirectCache = null;
  redirectCacheGeneration += 1;
}

async function loadRedirectMap(db: MayoDB): Promise<Map<string, RedirectEntry>> {
  // Keyed by connection so a restored or re-initialised database is never served stale rules.
  if (redirectCache?.db === db) return redirectCache.byPath;
  const { redirects } = schemaFor(db);
  const generation = redirectCacheGeneration;
  const rows = await execAll(db.select().from(redirects));
  const byPath = new Map<string, RedirectEntry>();
  for (const row of rows) {
    // Rows saved before paths were stored decoded still match.
    byPath.set(normalizeRedirectPath(row.fromPath), { id: row.id, toUrl: row.toUrl, statusCode: row.statusCode });
  }
  // A write during the SELECT invalidated this snapshot: use it once, don't cache it.
  if (generation === redirectCacheGeneration) redirectCache = { db, byPath };
  return byPath;
}

/** Looks up a redirect for the request path; hit counting runs in the background. */
export async function matchAndRecordRedirect(
  db: MayoDB,
  requestPath: string,
  onHitError: (err: unknown) => void = () => {}
): Promise<{ toUrl: string; statusCode: number } | null> {
  let normalized: string;
  try {
    normalized = normalizeRedirectPath(requestPath);
  } catch {
    return null;
  }

  const match = (await loadRedirectMap(db)).get(normalized);
  if (!match) return null;

  const { redirects } = schemaFor(db);
  execRun(
    db
      .update(redirects)
      .set({ hits: sql`${redirects.hits} + 1` })
      .where(eq(redirects.id, match.id))
  ).catch(onHitError);

  return { toUrl: match.toUrl, statusCode: match.statusCode };
}
