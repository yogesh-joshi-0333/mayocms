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

  /** This process only; the other servers are not told. */
  clearLocal(): void {
    this.store.clear();
  }

  invalidateAll(): void {
    this.store.clear();
    const shared = this.shared();
    if (shared) {
      void shared.bumpVersion(VERSION_NAME).catch((err: unknown) => {
        cacheLogger.error({ err }, 'Could not tell other servers to clear their page cache');
      });
    }
  }

  size(): number {
    return this.store.size;
  }
}

export const publicRouteCache = new RouteCache();
