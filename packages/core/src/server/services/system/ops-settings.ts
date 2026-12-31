/**
 * @module services/system/ops-settings.ts
 * @description Owner-facing operations settings (Admin → Settings): how big and
 * how long-lived the public page cache is, and how often scheduled backups run
 * and how many are kept. Stored in `site_settings` like the other site settings
 * (registry entries in settings-registry.ts, validation in
 * site-settings-schema.ts, so export/import/reset carry them too). Every reader
 * falls back to the built-in default on a missing or corrupt stored value, so a
 * hand-edited row can never turn backups off or grow the cache without bound.
 */

import { inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';

export interface OpsSettings {
  /** Pages kept in memory; 0 turns the page cache off. */
  pageCacheMaxEntries: number;
  /** Minutes a cached page may be served before it is rendered again. */
  pageCacheTtlMinutes: number;
  /** Hours between scheduled backups; 0 turns scheduled backups off. */
  backupIntervalHours: number;
  /** Backups kept when a new one is made (older ones are pruned). */
  backupRetentionCount: number;
}

export const OPS_SETTING_DEFAULTS: OpsSettings = {
  pageCacheMaxEntries: 200,
  pageCacheTtlMinutes: 10,
  backupIntervalHours: 24,
  backupRetentionCount: 10,
};

export const BACKUP_INTERVAL_CHOICES = [0, 6, 12, 24, 72, 168] as const;

const intOr = (value: string | number | undefined | null): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(n) ? n : null;
};

export function parsePageCacheMaxEntries(value: string | number | undefined | null): number {
  const n = intOr(value);
  return n !== null && (n === 0 || (n >= 10 && n <= 5000)) ? n : OPS_SETTING_DEFAULTS.pageCacheMaxEntries;
}

export function parsePageCacheTtlMinutes(value: string | number | undefined | null): number {
  const n = intOr(value);
  return n !== null && n >= 1 && n <= 1440 ? n : OPS_SETTING_DEFAULTS.pageCacheTtlMinutes;
}

export function parseBackupIntervalHours(value: string | number | undefined | null): number {
  const n = intOr(value);
  return n !== null && (BACKUP_INTERVAL_CHOICES as readonly number[]).includes(n)
    ? n
    : OPS_SETTING_DEFAULTS.backupIntervalHours;
}

export function parseBackupRetentionCount(value: string | number | undefined | null): number {
  const n = intOr(value);
  return n !== null && n >= 3 && n <= 100 ? n : OPS_SETTING_DEFAULTS.backupRetentionCount;
}

export const OPS_SETTING_KEYS = [
  'page_cache_max_entries',
  'page_cache_ttl_minutes',
  'backup_interval_hours',
  'backup_retention_count',
] as const;

export function opsSettingsFromMap(map: Record<string, string | undefined>): OpsSettings {
  return {
    pageCacheMaxEntries: parsePageCacheMaxEntries(map.page_cache_max_entries),
    pageCacheTtlMinutes: parsePageCacheTtlMinutes(map.page_cache_ttl_minutes),
    backupIntervalHours: parseBackupIntervalHours(map.backup_interval_hours),
    backupRetentionCount: parseBackupRetentionCount(map.backup_retention_count),
  };
}

export async function readOpsSettings(db: MayoDB): Promise<OpsSettings> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(
    db.select().from(siteSettings).where(inArray(siteSettings.key, [...OPS_SETTING_KEYS]))
  );
  return opsSettingsFromMap(Object.fromEntries(rows.map((r) => [r.key, r.value])));
}

/** Applies the saved page-cache limits to the live cache. Safe to call often. */
export async function applyPageCacheSettings(db: MayoDB): Promise<OpsSettings> {
  const ops = await readOpsSettings(db);
  publicRouteCache.configure({
    maxEntries: ops.pageCacheMaxEntries,
    ttlMs: ops.pageCacheTtlMinutes * 60_000,
  });
  return ops;
}
