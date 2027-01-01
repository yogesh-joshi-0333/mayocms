/**
 * @module services/cache/route-cache.ts
 * @description In-memory LRU route cache for public Astro SSR HTML responses.
 * Automatically invalidated when posts or site settings are mutated. With MAYO_SHARED_STATE=db,
 * invalidating also bumps a version in the database; other servers notice it within
 * VERSION_CHECK_MS (syncShared) and drop their copies.
 *
 * Related: TASK-505, architecture/scalability-and-performance.md
 */

import { createLogger } from '../../logger.js';
import { getDbSharedState, type SharedState } from '../shared/shared-state.js';

const cacheLogger = createLogger();

interface CacheEntry {
  html: string;
  statusCode: number;
  contentType: string;
  expiresAt: number;
  /** Byte size of `html` (UTF-8), counted against the cache's MB cap (task 122). */
  bytes: number;
  /** Purge tags (task 122), e.g. `post:hello`, `type:post`, `sitemap`. */
  tags: readonly string[];
}

const DEFAULT_MAX_ENTRIES = 200;
/** 32 MB of HTML by default: a 1 GB host must not spend its memory on cached pages. */
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_TTL_MS = 10 * 60 * 1000; // 10 minutes
const VERSION_CHECK_MS = 2_000;
const VERSION_NAME = 'route-cache';

export interface RouteCacheStats {
  entries: number;
  bytes: number;
  maxBytes: number;
  maxEntries: number;
  ttlMs: number;
  /** Rough in-memory size of the held pages (key + body), for spotting a cache that grows too large. */
  approxBytes: number;
  hits: number;
  misses: number;
  evictions: number;
  expired: number;
  invalidated: number;
  rendering: number;
  /** Whole percent, or null before the first lookup. */
  hitRatePercent: number | null;
}

export class RouteCache {
  private readonly store = new Map<string, CacheEntry>();
  private maxEntries: number;
  private maxBytes: number;
  private totalBytes = 0;
  private ttlMs: number;
  /** Pages being rendered right now: the first visitor renders, the others wait for it. */
  private readonly rendering = new Map<string, { done: Promise<void>; finish: () => void }>();
  private readonly building = new Map<string, Promise<string | null>>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private expired = 0;
  private invalidated = 0;
  private seenVersion: number | null = null;
  private versionCheckedAt = 0;

  constructor(
    maxEntries: number = DEFAULT_MAX_ENTRIES,
    ttlMs: number = DEFAULT_TTL_MS,
    private readonly shared: () => SharedState | null = getDbSharedState,
    private readonly versionCheckMs: number = VERSION_CHECK_MS,
    maxBytes: number = DEFAULT_MAX_BYTES
  ) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.maxBytes = Math.max(0, maxBytes);
  }

  /** Drops this server's pages if another server invalidated since the last check. True when cleared. */
  async syncShared(now: number = Date.now()): Promise<boolean> {
    const shared = this.shared();
    if (!shared || now - this.versionCheckedAt < this.versionCheckMs) return false;
    this.versionCheckedAt = now;
    const version = await shared.getVersion(VERSION_NAME);
    const changed = this.seenVersion !== null && version !== this.seenVersion;
    this.seenVersion = version;
    if (changed) { this.invalidated += this.store.size; this.store.clear(); this.totalBytes = 0; }
    return changed;
  }

  /** Current limits (admin settings can change them live; see ops-settings.ts). */
  config(): { maxEntries: number; ttlMs: number } {
    return { maxEntries: this.maxEntries, ttlMs: this.ttlMs };
  }

  /**
   * Applies new limits at once: shrinking drops the least recently used pages,
   * the new lifetime applies to pages stored from now on, and a limit of 0
   * turns the cache off (nothing is kept, every visitor renders fresh).
   */
  configure(next: { maxEntries: number; ttlMs: number }): { maxEntries: number; ttlMs: number } {
    this.maxEntries = Math.max(0, Math.floor(next.maxEntries));
    this.ttlMs = Math.max(1_000, Math.floor(next.ttlMs));
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.drop(oldestKey);
    }
    return this.config();
  }

  get(key: string): CacheEntry | null {
    if (this.maxEntries === 0) return null;
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }

    if (entry.expiresAt <= Date.now()) {
      this.drop(key);
      this.expired += 1;
      this.misses += 1;
      return null;
    }
    this.hits += 1;

    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  set(key: string, value: Omit<CacheEntry, 'expiresAt' | 'bytes'> & { bytes?: number }): void {
    if (this.maxEntries === 0) return;
    const bytes = value.bytes ?? Buffer.byteLength(value.html, 'utf8');
    if (this.maxBytes > 0 && bytes > this.maxBytes) {
      // Too large to keep: the older, smaller copy of this page is stale now,
      // so it goes too instead of being served until it expires.
      this.drop(key);
      return;
    }
    if (this.store.has(key)) this.drop(key);
    while (this.store.size >= this.maxEntries || (this.maxBytes > 0 && this.totalBytes + bytes > this.maxBytes)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.drop(oldestKey);
      this.evictions += 1;
    }
    this.store.set(key, {
      html: value.html,
      statusCode: value.statusCode,
      contentType: value.contentType,
      tags: [...new Set((value.tags ?? []).map((t) => t.trim()).filter(Boolean))].slice(0, 20),
      bytes,
      expiresAt: Date.now() + this.ttlMs,
    });
    this.totalBytes += bytes;
  }

  /**
   * Drops every entry carrying one of `tags` (task 122 tag-based invalidation);
   * returns how many went. Other servers are told through the shared version
   * (they drop everything, as with paths). Empty list drops and bumps nothing.
   */
  invalidateTags(tags: readonly string[]): number {
    const wanted = new Set(tags.map((t) => t.trim()).filter(Boolean));
    if (wanted.size === 0) return 0;
    let dropped = 0;
    for (const [key, entry] of [...this.store]) {
      if (entry.tags.some((t) => wanted.has(t))) {
        this.drop(key);
        dropped += 1;
      }
    }
    this.invalidated += dropped;
    this.bumpSharedVersion();
    return dropped;
  }

  /**
   * Called on a cache miss. Returns a finish function for the first visitor of this page
   * (call it when the response is over), or null when someone already renders it.
   */
  startRender(key: string): (() => void) | null {
    if (this.rendering.has(key)) return null;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const entry: { done: Promise<void>; finish: () => void } = { done, finish: () => {} };
    const release = (): void => {
      if (this.rendering.get(key) === entry) this.rendering.delete(key);
      finish();
    };
    entry.finish = release;
    this.rendering.set(key, entry);
    return release;
  }

  /** Waits until the visitor who renders this page is done, but never longer than `maxMs`. */
  async waitForRender(key: string, maxMs: number): Promise<void> {
    const entry = this.rendering.get(key);
    if (!entry) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxMs);
      timer.unref?.();
    });
    await Promise.race([entry.done, limit]);
    if (timer) clearTimeout(timer);
  }

  /**
   * Feed and sitemap text: built once, kept like a page (same limit, same clearing),
   * and built once for many visitors at the same time. A null result and a failed build are not kept.
   */
  async cachedText(key: string, build: () => Promise<string | null>, tags: readonly string[] = []): Promise<string | null> {
    const hit = this.get(key);
    if (hit) return hit.html;
    const running = this.building.get(key);
    if (running) return running;
    const started = build()
      .then((text) => {
        if (text !== null) this.set(key, { html: text, statusCode: 200, contentType: 'text/plain', tags });
        return text;
      })
      .finally(() => {
        if (this.building.get(key) === started) this.building.delete(key);
      });
    this.building.set(key, started);
    return started;
  }

  /** This process only; the other servers are not told. */
  clearLocal(): void {
    this.dropAllLocal();
  }

  private dropAllLocal(): void {
    this.invalidated += this.store.size;
    this.store.clear();
    this.totalBytes = 0;
  }

  private drop(key: string): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    this.store.delete(key);
    this.totalBytes -= entry.bytes;
    return true;
  }

  /** Counts for Admin → Tools and /metrics. No page addresses are ever included. */
  stats(): RouteCacheStats {
    let approxBytes = 0;
    for (const [key, entry] of this.store) approxBytes += key.length + entry.html.length;
    const lookups = this.hits + this.misses;
    return {
      entries: this.store.size,
      bytes: this.totalBytes,
      maxBytes: this.maxBytes,
      maxEntries: this.maxEntries,
      ttlMs: this.ttlMs,
      approxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      expired: this.expired,
      invalidated: this.invalidated,
      rendering: this.rendering.size,
      hitRatePercent: lookups === 0 ? null : Math.round((this.hits / lookups) * 100),
    };
  }

  private bumpSharedVersion(): void {
    const shared = this.shared();
    if (shared) {
      void shared.bumpVersion(VERSION_NAME).catch((err: unknown) => {
        cacheLogger.error({ err }, 'Could not tell other servers to clear their page cache');
      });
    }
  }

  /** Drops every entry; returns how many there were. */
  invalidateAll(): number {
    const dropped = this.store.size;
    this.invalidated += dropped;
    this.store.clear();
    this.totalBytes = 0;
    this.bumpSharedVersion();
    return dropped;
  }

  /**
   * Drops only the entries for `paths`, leaving the rest of the cache warm; returns how many
   * entries were dropped on this server. A path matches its cached copies however they were
   * keyed: with a `?page=` suffix, a `#consent=` suffix (or both), a trailing slash, or one
   * locale prefix segment (`/gu/post/hello` for `/post/hello`). Literal `xml:` keys match
   * exactly (`xml:feed`), and an `xml:` key ending in `:` matches by prefix
   * (`xml:sitemap:` drops `xml:sitemap:`, `xml:sitemap:1`, …). Other servers are still told
   * through the shared version (they drop everything: the version carries no paths), so the
   * version is bumped whenever at least one path is given, even if nothing was held here.
   * An empty list drops nothing and bumps nothing: the caller decided nothing changed.
   */
  invalidatePaths(paths: readonly string[]): number {
    const wanted = new Set<string>();
    const xmlExact = new Set<string>();
    const xmlPrefixes: string[] = [];
    for (const raw of paths) {
      const path = raw.trim();
      if (!path) continue;
      if (path.startsWith('xml:')) {
        if (path.endsWith(':')) xmlPrefixes.push(path);
        else xmlExact.add(path);
      } else {
        wanted.add(normaliseCachePath(path));
      }
    }
    if (wanted.size === 0 && xmlExact.size === 0 && xmlPrefixes.length === 0) return 0;

    let dropped = 0;
    for (const key of [...this.store.keys()]) {
      if (key.startsWith('xml:')) {
        if (xmlExact.has(key) || xmlPrefixes.some((prefix) => key.startsWith(prefix))) {
          this.drop(key);
          dropped += 1;
        }
        continue;
      }
      const keyPath = normaliseCachePath(key);
      if (wanted.has(keyPath) || wanted.has(withoutLocalePrefix(keyPath))) {
        this.drop(key);
        dropped += 1;
      }
    }
    this.invalidated += dropped;
    this.bumpSharedVersion();
    return dropped;
  }

  size(): number {
    return this.store.size;
  }
}

export const publicRouteCache = new RouteCache();

/** A locale code as Mayo stores it (`gu`, `en-GB`); see LOCALE_CODE_RE in i18n-service. */
const LOCALE_SEGMENT = /^[a-z]{2}(?:-[a-zA-Z]{2,4})?$/;

/**
 * The path part of a cache key or a caller's path, in one form for comparison: the
 * `#consent=` and `?page=` suffixes the page cache keys carry are removed, percent-escapes
 * are decoded (a redirect stored as `/café` is cached under the encoded request path), and
 * a trailing slash is dropped (`/` itself stays).
 */
function normaliseCachePath(raw: string): string {
  let path = raw.trim().replace(/#consent=[^#]*$/, '').replace(/\?page=[^?#]*$/, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape stays as it is; it can still match an equally malformed key.
  }
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/\/{2,}/g, '/');
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/** `/gu/post/hello` -> `/post/hello`, `/gu` -> `/`; a first segment that is no locale stays. */
function withoutLocalePrefix(path: string): string {
  const segments = path.split('/').filter(Boolean);
  if (segments.length === 0 || !LOCALE_SEGMENT.test(segments[0]!)) return path;
  return segments.length === 1 ? '/' : `/${segments.slice(1).join('/')}`;
}
