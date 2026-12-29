import { randomUUID } from 'node:crypto';
import { asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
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

/** 301/308 permanent, 302/307 temporary (307/308 keep the request method), 410 Gone (no target). */
export type RedirectStatusCode = 301 | 302 | 307 | 308 | 410;
export const REDIRECT_STATUS_CODES: readonly RedirectStatusCode[] = [301, 302, 307, 308, 410];
export const MAX_REDIRECT_FROM_LENGTH = 300;
export const MAX_REDIRECT_TO_LENGTH = 1000;

// Backslash (browsers read it as '/') and C0/DEL control characters.
const UNSAFE_URL_CHARS = /[\\\u0000-\u001f\u007f]/;

/**
 * Paths owned by the app itself; redirects, developer/no-code routes and plugin pages must
 * never shadow them. Prefix mounts reserve everything under them; single core addresses
 * reserve only themselves, so a site can still answer e.g.
 * `/.well-known/assetlinks.json` or `/.well-known/change-password` itself.
 */
const RESERVED_PREFIXES = [
  '/admin',
  '/admin-assets',
  '/api',
  '/setup',
  '/uploads',
  '/wp-json',
  '/_astro',
  '/theme-assets',
  '/plugin-assets',
  '/__mayo',
];
const RESERVED_EXACT = new Set([
  '/.well-known/security.txt',
  '/healthz',
  '/readyz',
  '/metrics',
  '/csp-report',
  '/favicon.svg',
  '/favicon.ico',
  '/robots.txt',
  '/sitemap.xml',
  '/feed.xml',
  '/feed.atom',
  '/feed.json',
]);
/** Archive feeds (`/category/<slug>/feed.xml` and friends) are the app's too. */
const RESERVED_FEED_RE = /^\/(?:category|tag|author)\/[^/]+\/feed\.(?:xml|atom|json)$/;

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
  // Paged sitemaps (/sitemap-2.xml) are core routes too, but /sitemap-guide is a normal page.
  if (/^\/sitemap-[^/]+\.xml$/.test(p)) return true;
  return RESERVED_EXACT.has(p) || RESERVED_FEED_RE.test(p) || RESERVED_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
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
  if (fromPath.length > MAX_REDIRECT_FROM_LENGTH) {
    throw new RedirectError('INVALID_FROM_PATH', `Source path can be at most ${MAX_REDIRECT_FROM_LENGTH} characters.`, 400);
  }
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
  if (trimmed.length > MAX_REDIRECT_TO_LENGTH) {
    throw new RedirectError('INVALID_TO_URL', `Target URL can be at most ${MAX_REDIRECT_TO_LENGTH} characters.`, 400);
  }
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

/**
 * The stored target for a status code: a 410 has none (a target with it is a mistake), every other
 * code needs a valid one. `undefined` on update keeps the stored target unless the code becomes 410.
 */
function resolveTarget(statusCode: RedirectStatusCode, raw: string | undefined, existing = ''): string {
  if (statusCode === 410) {
    if (raw !== undefined && raw.trim() !== '' && raw !== existing) {
      throw new RedirectError('INVALID_TO_URL', 'A 410 (Gone) redirect has no target URL.', 400);
    }
    return '';
  }
  return validateRedirectTarget(raw ?? existing);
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
  excludeId?: string,
  pending?: Map<string, string>
): Promise<void> {
  const { redirects } = schemaFor(db);
  if (!toUrl) return; // 410: nothing to loop through.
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
  if (pending) for (const [k, v] of pending) byFrom.set(k, v);
  byFrom.set(fromPath, toUrl);

  const visited = new Set<string>([fromPath]);
  let cursor: string | null = directTarget;
  for (let steps = 0; steps < 25 && cursor; steps++) {
    if (visited.has(cursor)) {
      throw new RedirectError('REDIRECT_LOOP', `Redirect loop detected involving '${cursor}'.`, 400);
    }
    visited.add(cursor);
    const nextTo = byFrom.get(cursor);
    cursor = nextTo ? extractComparablePath(nextTo) : null; // '' is a 410: the chain ends there.
  }
}

export async function countRedirects(db: MayoDB): Promise<number> {
  const { redirects } = schemaFor(db);
  const row = await execGet(db.select({ n: count() }).from(redirects));
  return Number(row?.n ?? 0);
}

/** Without options it returns every redirect (internal callers); the route pages it. */
export async function listRedirects(db: MayoDB, options: { limit?: number; offset?: number } = {}) {
  const { redirects } = schemaFor(db);
  return execAll(
    db
      .select()
      .from(redirects)
      .orderBy(desc(redirects.createdAt), desc(redirects.id))
      .limit(options.limit ?? 100000)
      .offset(options.offset ?? 0)
  );
}

export async function createRedirect(
  db: MayoDB,
  input: { fromPath: string; toUrl?: string; statusCode: RedirectStatusCode }
) {
  const { redirects } = schemaFor(db);
  const fromPath = normalizeSourcePath(input.fromPath);
  const toUrl = resolveTarget(input.statusCode, input.toUrl);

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
  await clearNotFound(db, fromPath).catch(() => {});
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id))))!;
}

export async function updateRedirect(
  db: MayoDB,
  id: string,
  input: { fromPath?: string; toUrl?: string; statusCode?: RedirectStatusCode }
) {
  const { redirects } = schemaFor(db);
  const existing = await execGet(db.select().from(redirects).where(eq(redirects.id, id)));
  if (!existing) {
    throw new RedirectError('REDIRECT_NOT_FOUND', 'Redirect not found.', 404);
  }

  const nextFrom = input.fromPath !== undefined ? normalizeSourcePath(input.fromPath) : existing.fromPath;
  const nextCode = input.statusCode ?? (existing.statusCode as RedirectStatusCode);
  const nextTo = resolveTarget(nextCode, input.toUrl, existing.toUrl);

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

/** The public path of a post: pages live at the root, other types under their slug. */
export function postPublicPath(postTypeSlug: string, slug: string): string {
  return postTypeSlug === 'page' ? `/${slug}` : `/${postTypeSlug}/${slug}`;
}

/**
 * Keeps old links alive when a published post gets a new slug: adds a 301 from the old address to the
 * new one. Redirects that already pointed at the old address are moved on to the new one (no chains),
 * and a stale redirect from the new address is dropped (it would loop). Owners can switch it off with the
 * site setting `auto_redirect_on_slug_change` = `false`. Returns true when a redirect was created.
 */
export async function redirectOnSlugChange(
  db: MayoDB,
  input: { postTypeSlug: string; oldSlug: string; newSlug: string; wasPublic: boolean }
): Promise<boolean> {
  if (!input.wasPublic || input.oldSlug === input.newSlug) return false;
  const { redirects, siteSettings } = schemaFor(db);
  const flag = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'auto_redirect_on_slug_change')));
  if (flag?.value === 'false') return false;

  const from = postPublicPath(input.postTypeSlug, input.oldSlug);
  const to = postPublicPath(input.postTypeSlug, input.newSlug);
  if (isReservedPath(from)) return false;

  const all = await execAll(db.select().from(redirects));
  for (const row of all) {
    const rowFrom = normalizeRedirectPath(row.fromPath);
    if (rowFrom === to) {
      await execRun(db.delete(redirects).where(eq(redirects.id, row.id)));
    } else if (row.toUrl === from) {
      await execRun(db.update(redirects).set({ toUrl: to }).where(eq(redirects.id, row.id)));
    }
  }
  const taken = all.some((r) => normalizeRedirectPath(r.fromPath) === from);
  if (taken) {
    invalidateRedirectCache();
    return false;
  }
  await execRun(
    db.insert(redirects).values({ id: randomUUID(), fromPath: from, toUrl: to, statusCode: 301, hits: 0, createdAt: new Date().toISOString() })
  );
  invalidateRedirectCache();
  await clearNotFound(db, from).catch(() => {});
  return true;
}

export const MAX_REDIRECT_CSV_ROWS = 10_000;

function csvCell(value: string | number): string {
  let text = String(value);
  // Spreadsheet formula injection: a cell that starts with these is read as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** All redirects as CSV (`from,to,status,hits`). */
export async function exportRedirectsCsv(db: MayoDB): Promise<string> {
  const rows = await execAll(db.select().from(schemaFor(db).redirects).orderBy(desc(schemaFor(db).redirects.createdAt)));
  const lines = rows.map((r) => [r.fromPath, r.toUrl, r.statusCode, r.hits].map(csvCell).join(','));
  return ['from,to,status,hits', ...lines].join('\n') + '\n';
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export interface RedirectImportReport {
  dryRun: boolean;
  total: number;
  created: number;
  /** Source paths that were (or, on a dry run, would be) created, for selective cache invalidation. Capped at 51: past that the caller drops the whole cache anyway. */
  createdPaths: string[];
  errors: Array<{ line: number; fromPath: string; code: string; message: string }>;
}

/**
 * Imports redirects from CSV (`from,to[,status]`, header optional). Every row goes through the same checks as
 * a single create (reserved paths, unsafe targets, loops, duplicates). With `dryRun` nothing is written.
 */
export async function importRedirectsCsv(db: MayoDB, csv: string, dryRun: boolean): Promise<RedirectImportReport> {
  let rows = parseCsv(csv.replace(/^\uFEFF/, ''));
  let firstLine = 1;
  if (rows[0] && rows[0][0]?.trim().toLowerCase() === 'from') {
    rows = rows.slice(1);
    firstLine = 2;
  }
  if (rows.length > MAX_REDIRECT_CSV_ROWS) {
    throw new RedirectError('CSV_TOO_LARGE', `A file can hold at most ${MAX_REDIRECT_CSV_ROWS} redirects.`, 413);
  }
  const report: RedirectImportReport = { dryRun, total: rows.length, created: 0, createdPaths: [], errors: [] };
  const seen = new Set<string>();
  const pending = new Map<string, string>();
  for (let i = 0; i < rows.length; i++) {
    const [from = '', to = '', code = ''] = rows[i]!.map((c) => c.trim());
    const line = i + firstLine;
    try {
      const status = code === '' ? 301 : Number(code);
      if (!(REDIRECT_STATUS_CODES as readonly number[]).includes(status)) {
        throw new RedirectError('INVALID_STATUS', `Status must be one of ${REDIRECT_STATUS_CODES.join(', ')}.`, 400);
      }
      const key = normalizeSourcePath(from);
      if (seen.has(key)) throw new RedirectError('REDIRECT_EXISTS', `'${key}' appears twice in the file.`, 409);
      if (dryRun) {
        const target = resolveTarget(status as RedirectStatusCode, to);
        const { redirects } = schemaFor(db);
        if (await execGet(db.select({ id: redirects.id }).from(redirects).where(eq(redirects.fromPath, key)))) {
          throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${key}' already exists.`, 409);
        }
        await assertNoLoop(db, key, target, undefined, pending);
        pending.set(key, target);
      } else {
        await createRedirect(db, { fromPath: from, toUrl: to, statusCode: status as RedirectStatusCode });
      }
      seen.add(key);
      report.created += 1;
      if (report.createdPaths.length <= 50) report.createdPaths.push(key);
    } catch (err) {
      if (!(err instanceof RedirectError)) throw err;
      report.errors.push({ line, fromPath: from, code: err.code, message: err.message });
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// The 404 log (#118): public addresses that answered 404, counted, so the owner can turn the ones
// people still ask for into redirects. Path and counts only: no IP, user agent or referrer is kept.
//
// Recording is buffered in memory and flushed periodically, never written per request: the log is
// fed by unauthenticated visitors, so a flood of 404s must not become a flood of database queries.
// One flush writes at most MAX_NOT_FOUND_PATHS aggregated upserts plus one count (and one prune
// when over the cap), however many 404s arrived in the window. Counts are therefore approximate
// across processes and a crash loses at most one window — fine for a "missing pages" hint list.
// ---------------------------------------------------------------------------

/** Distinct missing paths kept; past this the least-hit, longest-unseen lines make room. */
export const MAX_NOT_FOUND_PATHS = 500;
/** How often buffered 404 counts are written to the database. */
export const NOT_FOUND_FLUSH_MS = 30_000;
/** Asset files a browser or bot asks for; a missing one is not a page the owner can redirect usefully. */
const ASSET_EXTENSION = /\.(?:ico|png|jpe?g|gif|svg|webp|avif|css|js|mjs|map|woff2?|ttf|otf|eot)$/i;

interface PendingNotFound {
  hits: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

const pendingNotFound = new Map<string, PendingNotFound>();
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDb: MayoDB | null = null;
let flushInFlight: Promise<void> | null = null;

/** Distinct paths currently buffered in memory, not yet written (tests and diagnostics). */
export function pendingNotFoundPaths(): number {
  return pendingNotFound.size;
}

/** Drops the in-memory buffer and its timer without writing (tests; shutdown after a flush). */
export function resetNotFoundBuffer(): void {
  pendingNotFound.clear();
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
  pendingDb = null;
}

function scheduleNotFoundFlush(db: MayoDB): void {
  pendingDb = db;
  if (pendingTimer) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const target = pendingDb;
    if (target) flushNotFoundLog(target).catch(() => {});
  }, NOT_FOUND_FLUSH_MS);
  // Never keep the process alive just to write 404 counts.
  pendingTimer.unref?.();
}

/**
 * Counts one public 404 in the in-memory buffer; no database query runs on the request path.
 * Reserved, over-long and asset paths are skipped, and a new distinct path is dropped while the
 * buffer is full (hits for paths already buffered still count). Never throws to the caller.
 */
export async function recordNotFound(db: MayoDB, requestPath: string): Promise<void> {
  let path: string;
  try {
    path = normalizeRedirectPath(requestPath);
  } catch {
    return;
  }
  if (path.length > MAX_REDIRECT_FROM_LENGTH || UNSAFE_URL_CHARS.test(path)) return;
  if (isReservedPath(path) || ASSET_EXTENSION.test(path)) return;
  const now = new Date().toISOString();
  const buffered = pendingNotFound.get(path);
  if (buffered) {
    buffered.hits += 1;
    buffered.lastSeenAt = now;
  } else {
    if (pendingNotFound.size >= MAX_NOT_FOUND_PATHS) return;
    pendingNotFound.set(path, { hits: 1, firstSeenAt: now, lastSeenAt: now });
  }
  scheduleNotFoundFlush(db);
}

/**
 * Writes the buffered counts in one bounded batch (one upsert per distinct path, then a single
 * count and, only when over the cap, one prune). Safe to call when the buffer is empty; concurrent
 * calls share one flush. On a write failure the counts are re-buffered for the next window.
 */
export async function flushNotFoundLog(db: MayoDB): Promise<void> {
  if (flushInFlight) return flushInFlight;
  if (pendingNotFound.size === 0) return;
  const batch = new Map(pendingNotFound);
  pendingNotFound.clear();
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
  flushInFlight = (async () => {
    const { notFoundLog } = schemaFor(db);
    for (const [path, entry] of batch) {
      await execRun(
        db
          .insert(notFoundLog)
          .values({ path, hits: entry.hits, firstSeenAt: entry.firstSeenAt, lastSeenAt: entry.lastSeenAt })
          .onConflictDoUpdate({
            target: notFoundLog.path,
            set: { hits: sql`${notFoundLog.hits} + ${entry.hits}`, lastSeenAt: entry.lastSeenAt },
          })
      );
    }
    const [row] = await execAll(db.select({ total: count() }).from(notFoundLog));
    const excess = Number(row?.total ?? 0) - MAX_NOT_FOUND_PATHS;
    if (excess <= 0) return;
    const stale = await execAll(
      db.select({ path: notFoundLog.path }).from(notFoundLog).orderBy(asc(notFoundLog.hits), asc(notFoundLog.lastSeenAt)).limit(excess)
    );
    if (stale.length) await execRun(db.delete(notFoundLog).where(inArray(notFoundLog.path, stale.map((r) => r.path))));
  })();
  try {
    await flushInFlight;
  } catch (err) {
    // Keep the counts for the next window instead of losing them, still within the buffer cap.
    for (const [path, entry] of batch) {
      const buffered = pendingNotFound.get(path);
      if (buffered) {
        buffered.hits += entry.hits;
        if (entry.firstSeenAt < buffered.firstSeenAt) buffered.firstSeenAt = entry.firstSeenAt;
      } else if (pendingNotFound.size < MAX_NOT_FOUND_PATHS) {
        pendingNotFound.set(path, entry);
      }
    }
    if (pendingNotFound.size) scheduleNotFoundFlush(db);
    throw err;
  } finally {
    flushInFlight = null;
  }
}

/** The most-hit missing pages first (the top 100 by default); buffered counts are flushed first. */
export async function listNotFound(db: MayoDB, limit = 100) {
  // The owner opening the list is the one moment freshness matters, and this route needs
  // settings:manage, so visitors cannot use it to force writes. A failed flush still lists
  // what is stored.
  await flushNotFoundLog(db).catch(() => {});
  const { notFoundLog } = schemaFor(db);
  return execAll(
    db.select().from(notFoundLog).orderBy(desc(notFoundLog.hits), desc(notFoundLog.lastSeenAt)).limit(Math.min(Math.max(limit, 1), 100))
  );
}

/** Drops one log line (a redirect now covers it, or the owner dismissed it), buffered or stored. */
export async function clearNotFound(db: MayoDB, path: string): Promise<void> {
  const { notFoundLog } = schemaFor(db);
  let normalized: string;
  try {
    normalized = normalizeRedirectPath(path);
  } catch {
    return;
  }
  pendingNotFound.delete(normalized);
  await execRun(db.delete(notFoundLog).where(eq(notFoundLog.path, normalized)));
}

/** Empties the 404 log, buffered counts included. */
export async function clearAllNotFound(db: MayoDB): Promise<void> {
  resetNotFoundBuffer();
  await execRun(db.delete(schemaFor(db).notFoundLog));
}
