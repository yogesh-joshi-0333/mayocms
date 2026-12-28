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
}

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_TTL_MS = 10 * 60 * 1000; // 10 minutes
const VERSION_CHECK_MS = 2_000;
const VERSION_NAME = 'route-cache';

export class RouteCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  /** Pages being rendered right now: the first visitor renders, the others wait for it. */
  private readonly rendering = new Map<string, { done: Promise<void>; finish: () => void }>();
  private readonly building = new Map<string, Promise<string | null>>();
  private seenVersion: number | null = null;
  private versionCheckedAt = 0;

  constructor(
    maxEntries: number = DEFAULT_MAX_ENTRIES,
    ttlMs: number = DEFAULT_TTL_MS,
    private readonly shared: () => SharedState | null = getDbSharedState,
    private readonly versionCheckMs: number = VERSION_CHECK_MS
  ) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  /** Drops this server's pages if another server invalidated since the last check. True when cleared. */
  async syncShared(now: number = Date.now()): Promise<boolean> {
    const shared = this.shared();
    if (!shared || now - this.versionCheckedAt < this.versionCheckMs) return false;
    this.versionCheckedAt = now;
    const version = await shared.getVersion(VERSION_NAME);
    const changed = this.seenVersion !== null && version !== this.seenVersion;
    this.seenVersion = version;
    if (changed) this.store.clear();
    return changed;
  }

  get(key: string): CacheEntry | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }

    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  set(key: string, value: Omit<CacheEntry, 'expiresAt'>): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      ...value,
      expiresAt: Date.now() + this.ttlMs,
    });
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
  async cachedText(key: string, build: () => Promise<string | null>): Promise<string | null> {
    const hit = this.get(key);
    if (hit) return hit.html;
    const running = this.building.get(key);
    if (running) return running;
    const started = build()
      .then((text) => {
        if (text !== null) this.set(key, { html: text, statusCode: 200, contentType: 'text/plain' });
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
    this.store.clear();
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
    this.store.clear();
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
          this.store.delete(key);
          dropped += 1;
        }
        continue;
      }
      const keyPath = normaliseCachePath(key);
      if (wanted.has(keyPath) || wanted.has(withoutLocalePrefix(keyPath))) {
        this.store.delete(key);
        dropped += 1;
      }
    }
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
