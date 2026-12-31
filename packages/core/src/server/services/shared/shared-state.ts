/**
 * @module services/shared/shared-state.ts
 * @description State that must be shared when several Mayo servers use one database (B10):
 * fixed-window rate-limit counters, one-time values (passkey challenges, 2FA login tickets),
 * a lease that picks the one server doing singleton work, and version counters for caches.
 *
 * MAYO_SHARED_STATE=memory (default) keeps it in this process; =db keeps it in the
 * `shared_state` table so every server sees the same values. Callers use getSharedState()
 * and never branch on the mode.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { and, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import { getEnvConfig } from '../../config/env.js';
import { getSiteDir } from '../../config/paths.js';
import { dialectOf, getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { isSystemInstalled } from '../installer/health-check.js';

export interface SharedState {
  /** Counts one hit for `key` in `space`; a window starts at the first hit and lasts `windowMs`. */
  hit(space: string, key: string, windowMs: number, now?: number): Promise<{ count: number; resetAt: number }>;
  /** Stores a value until it expires (overwrites an existing one). */
  put(space: string, key: string, value: string, ttlMs: number, now?: number): Promise<void>;
  /** Reads a value without changing it; null when missing or expired. */
  peek(space: string, key: string, now?: number): Promise<string | null>;
  /** Hit counts of the live keys among `keys`, without counting a hit; a missing or expired key is left out. */
  counts(space: string, keys: string[], now?: number): Promise<Map<string, number>>;
  /** Removes and returns the value atomically: of two concurrent callers only one gets it. */
  take(space: string, key: string, now?: number): Promise<string | null>;
  /** True when `holder` now holds the lease (newly acquired, renewed, or taken over after expiry). */
  acquireLease(name: string, holder: string, ttlMs: number, now?: number): Promise<boolean>;
  bumpVersion(name: string): Promise<void>;
  getVersion(name: string): Promise<number>;
  /** Deletes expired entries. */
  cleanup(now?: number): Promise<void>;
}

/** Memory mode refuses new one-time values past this many per space (bounded memory). */
export const MAX_ENTRIES_PER_SPACE = 10_000;

export class SharedStateFullError extends Error {
  constructor(space: string) {
    super(`Too many pending entries in '${space}'.`);
    this.name = 'SharedStateFullError';
  }
}

interface Entry {
  value: string;
  count: number;
  expiresAt: number;
}

export class MemorySharedState implements SharedState {
  private readonly spaces = new Map<string, Map<string, Entry>>();

  private space(name: string): Map<string, Entry> {
    let map = this.spaces.get(name);
    if (!map) {
      map = new Map();
      this.spaces.set(name, map);
    }
    return map;
  }

  private static prune(map: Map<string, Entry>, now: number): void {
    for (const [k, v] of map) if (v.expiresAt <= now) map.delete(k);
  }

  async hit(space: string, key: string, windowMs: number, now: number = Date.now()) {
    const map = this.space(space);
    let entry = map.get(key);
    if (!entry || entry.expiresAt <= now) {
      if (!entry && map.size >= MAX_ENTRIES_PER_SPACE) {
        MemorySharedState.prune(map, now);
        // Still full: evict the oldest key so memory stays bounded.
        if (map.size >= MAX_ENTRIES_PER_SPACE) {
          const oldest = map.keys().next().value;
          if (oldest !== undefined) map.delete(oldest);
        }
      }
      entry = { value: '', count: 0, expiresAt: now + windowMs };
      map.set(key, entry);
    }
    entry.count += 1;
    return { count: entry.count, resetAt: entry.expiresAt };
  }

  async put(space: string, key: string, value: string, ttlMs: number, now: number = Date.now()) {
    const map = this.space(space);
    if (!map.has(key) && map.size >= MAX_ENTRIES_PER_SPACE) {
      MemorySharedState.prune(map, now);
      if (map.size >= MAX_ENTRIES_PER_SPACE) throw new SharedStateFullError(space);
    }
    map.set(key, { value, count: 0, expiresAt: now + ttlMs });
  }

  async peek(space: string, key: string, now: number = Date.now()) {
    const entry = this.space(space).get(key);
    return entry && entry.expiresAt > now ? entry.value : null;
  }

  async counts(space: string, keys: string[], now: number = Date.now()) {
    const map = this.space(space);
    return new Map(keys.flatMap((key) => {
      const entry = map.get(key);
      return entry && entry.expiresAt > now ? [[key, entry.count] as const] : [];
    }));
  }

  async take(space: string, key: string, now: number = Date.now()) {
    const map = this.space(space);
    const entry = map.get(key);
    map.delete(key);
    return entry && entry.expiresAt > now ? entry.value : null;
  }

  async acquireLease(name: string, holder: string, ttlMs: number, now: number = Date.now()) {
    const map = this.space('lease');
    const entry = map.get(name);
    if (entry && entry.value !== holder && entry.expiresAt > now) return false;
    map.set(name, { value: holder, count: 0, expiresAt: now + ttlMs });
    return true;
  }

  async bumpVersion(name: string) {
    const map = this.space('version');
    const entry = map.get(name) ?? { value: '', count: 0, expiresAt: Number.MAX_SAFE_INTEGER };
    entry.count += 1;
    map.set(name, entry);
  }

  async getVersion(name: string) {
    return this.space('version').get(name)?.count ?? 0;
  }

  async cleanup(now: number = Date.now()) {
    for (const map of this.spaces.values()) MemorySharedState.prune(map, now);
  }

  /** Entries currently held in a space (tests). */
  size(space: string): number {
    return this.spaces.get(space)?.size ?? 0;
  }

  /** Clears spaces whose name starts with `prefix` (tests). */
  clear(prefix: string = ''): void {
    for (const [name, map] of this.spaces) if (name.startsWith(prefix)) map.clear();
  }
}

/**
 * SQLite and PostgreSQL: every write is a single atomic statement (upsert / DELETE … RETURNING).
 * MySQL has no RETURNING, so the few reads-after-write run in a transaction (the upsert's row
 * lock holds other servers off until commit) or check the affected row count.
 */
export class DbSharedState implements SharedState {
  private readonly mysql: boolean;

  constructor(private readonly db: MayoDB) {
    this.mysql = dialectOf(db) === 'mysql';
  }

  private get table() {
    return schemaFor(this.db).sharedState;
  }

  async hit(space: string, key: string, windowMs: number, now: number = Date.now()) {
    const t = this.table;
    const k = `${space}:${key}`;
    const expired = sql`${t.expiresAt} <= ${now}`;
    const upsert = (db: MayoDB) =>
      db
        .insert(t)
        .values({ key: k, count: 1, expiresAt: now + windowMs })
        .onConflictDoUpdate({
          target: t.key,
          set: {
            count: sql`CASE WHEN ${expired} THEN 1 ELSE ${t.count} + 1 END`,
            expiresAt: sql`CASE WHEN ${expired} THEN ${now + windowMs} ELSE ${t.expiresAt} END`,
          },
        });
    const row = this.mysql
      ? await execTransaction(this.db, async (tx) => {
          await execRun(upsert(tx));
          return execGet(tx.select({ count: t.count, expiresAt: t.expiresAt }).from(t).where(eq(t.key, k)));
        })
      : await execGet(upsert(this.db).returning({ count: t.count, expiresAt: t.expiresAt }));
    return { count: Number(row?.count ?? 1), resetAt: Number(row?.expiresAt ?? now + windowMs) };
  }

  async put(space: string, key: string, value: string, ttlMs: number, now: number = Date.now()) {
    const t = this.table;
    await execRun(
      this.db
        .insert(t)
        .values({ key: `${space}:${key}`, value, expiresAt: now + ttlMs })
        .onConflictDoUpdate({ target: t.key, set: { value, count: 0, expiresAt: now + ttlMs } })
    );
  }

  async peek(space: string, key: string, now: number = Date.now()) {
    const t = this.table;
    const row = await execGet(this.db.select({ value: t.value, expiresAt: t.expiresAt }).from(t).where(eq(t.key, `${space}:${key}`)));
    return row && Number(row.expiresAt) > now ? row.value : null;
  }

  async counts(space: string, keys: string[], now: number = Date.now()) {
    if (keys.length === 0) return new Map<string, number>();
    const t = this.table;
    const rows = await execAll(this.db.select({ key: t.key, count: t.count }).from(t).where(and(inArray(t.key, keys.map((key) => `${space}:${key}`)), gt(t.expiresAt, now))));
    return new Map(rows.map((r) => [r.key.slice(space.length + 1), Number(r.count)] as const));
  }

  async take(space: string, key: string, now: number = Date.now()) {
    const t = this.table;
    const k = `${space}:${key}`;
    let row: { value: string; expiresAt: number } | undefined;
    if (this.mysql) {
      // Whoever deletes the row wins; a racing server sees 0 affected rows.
      row = await execGet(this.db.select({ value: t.value, expiresAt: t.expiresAt }).from(t).where(eq(t.key, k)));
      if (row) {
        const [res] = (await this.db.delete(t).where(and(eq(t.key, k), eq(t.value, row.value)))) as unknown as [{ affectedRows: number }];
        if (res.affectedRows !== 1) row = undefined;
      }
    } else {
      row = await execGet(this.db.delete(t).where(eq(t.key, k)).returning({ value: t.value, expiresAt: t.expiresAt }));
    }
    return row && Number(row.expiresAt) > now ? row.value : null;
  }

  async acquireLease(name: string, holder: string, ttlMs: number, now: number = Date.now()) {
    const t = this.table;
    if (this.mysql) {
      const k = `lease:${name}`;
      const row = await execTransaction(this.db, async (tx) => {
        await execRun(tx.insert(t).values({ key: k, value: holder, expiresAt: now + ttlMs }).onConflictDoNothing());
        await execRun(
          tx
            .update(t)
            .set({ value: holder, expiresAt: now + ttlMs })
            .where(and(eq(t.key, k), or(eq(t.value, holder), lte(t.expiresAt, now))))
        );
        return execGet(tx.select({ value: t.value }).from(t).where(eq(t.key, k)));
      });
      return row?.value === holder;
    }
    const row = await execGet(
      this.db
        .insert(t)
        .values({ key: `lease:${name}`, value: holder, expiresAt: now + ttlMs })
        .onConflictDoUpdate({
          target: t.key,
          set: { value: holder, expiresAt: now + ttlMs },
          setWhere: sql`${t.value} = ${holder} OR ${t.expiresAt} <= ${now}`,
        })
        .returning({ value: t.value })
    );
    return row?.value === holder;
  }

  async bumpVersion(name: string) {
    const t = this.table;
    await execRun(
      this.db
        .insert(t)
        .values({ key: `version:${name}`, count: 1, expiresAt: Number.MAX_SAFE_INTEGER })
        .onConflictDoUpdate({ target: t.key, set: { count: sql`${t.count} + 1` } })
    );
  }

  async getVersion(name: string) {
    const t = this.table;
    const row = await execGet(this.db.select({ count: t.count }).from(t).where(eq(t.key, `version:${name}`)));
    return Number(row?.count ?? 0);
  }

  async cleanup(now: number = Date.now()) {
    const t = this.table;
    await execRun(this.db.delete(t).where(lte(t.expiresAt, now)));
  }
}

export const memorySharedState = new MemorySharedState();
let dbSharedState: { db: MayoDB; state: DbSharedState } | null = null;

/**
 * The database-backed store when MAYO_SHARED_STATE=db, otherwise null.
 * Before the setup wizard has run there are no tables yet (and one person installing), so memory is used.
 */
export function getDbSharedState(): SharedState | null {
  if (getEnvConfig().MAYO_SHARED_STATE !== 'db' || !isSystemInstalled()) return null;
  const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  if (dbSharedState?.db !== db) dbSharedState = { db, state: new DbSharedState(db) };
  return dbSharedState.state;
}

export function getSharedState(): SharedState {
  return getDbSharedState() ?? memorySharedState;
}

/** Identifies this server process as a lease holder. */
export const INSTANCE_ID = randomUUID();
const SINGLETON_LEASE_MS = 30_000;

/**
 * True when this server should run singleton work (post scheduler seeding, job pruning,
 * backups, shared-state cleanup). Always true in memory mode. The job worker renews the lease
 * every few seconds; if this server stops, another one takes over once it expires.
 */
export async function holdsSingletonLease(now: number = Date.now()): Promise<boolean> {
  return getSharedState().acquireLease('singleton', INSTANCE_ID, SINGLETON_LEASE_MS, now);
}
