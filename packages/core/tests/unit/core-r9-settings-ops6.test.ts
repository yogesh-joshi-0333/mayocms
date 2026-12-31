import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';
import {
  parseBackupIntervalHours,
  parseBackupRetentionCount,
  parsePageCacheMaxEntries,
  parsePageCacheTtlMinutes,
} from '../../src/server/services/system/ops-settings.js';
import { measureStorageUsage, measureStorageUsageWithDatabase, serverDatabaseBytes } from '../../src/server/services/system/storage-usage.js';
import type { DatabaseConnection } from '../../src/server/db/client.js';
import { evaluateSiteHealth, type SiteHealthInput } from '../../src/server/services/system/site-health.js';

describe('ops settings parsing', () => {
  it('accepts only the offered values and falls back safely on corrupt stored values', () => {
    expect(parsePageCacheMaxEntries('0')).toBe(0);
    expect(parsePageCacheMaxEntries('500')).toBe(500);
    expect(parsePageCacheMaxEntries('5')).toBe(200);
    expect(parsePageCacheMaxEntries('junk')).toBe(200);
    expect(parsePageCacheTtlMinutes('60')).toBe(60);
    expect(parsePageCacheTtlMinutes('0')).toBe(10);
    expect(parsePageCacheTtlMinutes('99999')).toBe(10);
    expect(parseBackupIntervalHours('0')).toBe(0);
    expect(parseBackupIntervalHours('168')).toBe(168);
    expect(parseBackupIntervalHours('7')).toBe(24);
    expect(parseBackupRetentionCount('3')).toBe(3);
    expect(parseBackupRetentionCount('2')).toBe(10);
    expect(parseBackupRetentionCount(undefined)).toBe(10);
  });
});

describe('route cache configure', () => {
  it('shrinks live, applies the new lifetime to new entries, and 0 turns it off', () => {
    const cache = new RouteCache(3, 60_000, () => null);
    for (const k of ['/a', '/b', '/c']) cache.set(k, { html: k, statusCode: 200, contentType: 'text/html' });
    expect(cache.configure({ maxEntries: 2, ttlMs: 120_000 })).toEqual({ maxEntries: 2, ttlMs: 120_000 });
    expect(cache.size()).toBe(2);
    expect(cache.get('/a')).toBeNull();
    cache.set('/d', { html: 'd', statusCode: 200, contentType: 'text/html' });
    expect(cache.get('/d')!.expiresAt).toBeGreaterThan(Date.now() + 60_000);
    cache.configure({ maxEntries: 0, ttlMs: 120_000 });
    expect(cache.size()).toBe(0);
    cache.set('/e', { html: 'e', statusCode: 200, contentType: 'text/html' });
    expect(cache.get('/e')).toBeNull();
    expect(cache.config()).toEqual({ maxEntries: 0, ttlMs: 120_000 });
  });
});

describe('storage usage', () => {
  it('counts sections without following links and reports truncation', () => {
    const site = mkdtempSync(join(tmpdir(), 'mayo-r9-storage-'));
    try {
      mkdirSync(join(site, 'uploads', 'sub'), { recursive: true });
      writeFileSync(join(site, 'uploads', 'a.txt'), '12345');
      writeFileSync(join(site, 'uploads', 'sub', 'b.txt'), '123');
      mkdirSync(join(site, 'data', 'backups'), { recursive: true });
      writeFileSync(join(site, 'data', 'mayo.db'), '1234567');
      writeFileSync(join(site, 'data', 'backups', 'b1.db'), '12');
      try { symlinkSync(join(site, 'uploads'), join(site, 'uploads', 'link')); } catch { /* no links on this OS */ }
      const usage = measureStorageUsage(site);
      const byId = Object.fromEntries(usage.sections.map((s) => [s.id, s]));
      expect(byId.uploads).toMatchObject({ files: 2, bytes: 8 });
      expect(byId.database).toMatchObject({ files: 1, bytes: 7 });
      expect(byId.backups).toMatchObject({ files: 1, bytes: 2 });
      expect(usage.totalBytes).toBe(17);
      expect(usage.truncated).toBe(false);
      expect(measureStorageUsage(site, { maxEntries: 1 }).truncated).toBe(true);
      expect(JSON.stringify(usage)).not.toContain(site);
    } finally {
      rmSync(site, { recursive: true, force: true });
    }
  });

  it('adds the server-reported database size on PostgreSQL/MySQL, where no .db file exists', async () => {
    const site = mkdtempSync(join(tmpdir(), 'mayo-r9-storage-server-'));
    try {
      // pg returns pg_database_size (bigint) as a string.
      const pg = {
        dialect: 'postgres',
        postgres: { pool: { query: async (text: string) => {
          expect(text).toContain('pg_database_size(current_database())');
          return { rows: [{ bytes: '8388608' }] };
        } } },
      } as unknown as DatabaseConnection;
      const pgUsage = await measureStorageUsageWithDatabase(site, pg);
      expect(pgUsage.sections.find((s) => s.id === 'database')).toMatchObject({ files: 0, bytes: 8_388_608 });
      expect(pgUsage.totalBytes).toBe(8_388_608);

      // mysql2 returns the information_schema SUM (decimal) as a string.
      const my = {
        dialect: 'mysql',
        mysql: { pool: { query: async (text: string) => {
          expect(text).toContain('information_schema.tables');
          expect(text).toContain('table_schema = DATABASE()');
          return [[{ bytes: '1048576' }]];
        } } },
      } as unknown as DatabaseConnection;
      expect(await serverDatabaseBytes(my)).toBe(1_048_576);
      expect((await measureStorageUsageWithDatabase(site, my)).totalBytes).toBe(1_048_576);

      // SQLite is counted from its file, and a server that does not answer
      // degrades to the file walk instead of failing the storage report.
      expect(await serverDatabaseBytes({ dialect: 'sqlite', sqlite: {} } as unknown as DatabaseConnection)).toBe(0);
      const down = {
        dialect: 'postgres',
        postgres: { pool: { query: async () => { throw new Error('down'); } } },
      } as unknown as DatabaseConnection;
      expect(await serverDatabaseBytes(down)).toBe(0);
      expect((await measureStorageUsageWithDatabase(site, down)).totalBytes).toBe(0);
    } finally {
      rmSync(site, { recursive: true, force: true });
    }
  });
});

describe('site health ops lines', () => {
  const good: SiteHealthInput = {
    env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
    nodeVersion: 'v24.0.0', diskless: false, emailConfigured: true,
    jobs: { pending: 0, failed: 0, dead: 0, stuck: 0 }, lastBackupAt: '2026-12-24T00:00:00Z',
    backupsAvailable: true, updateAvailable: false, now: new Date('2026-12-25T00:00:00Z'),
  };
  const get = (i: SiteHealthInput, id: string) => evaluateSiteHealth(i).find((c) => c.id === id)!;

  it('warns on stuck jobs, an overdue scheduled backup and low disk', () => {
    expect(get({ ...good, jobs: { pending: 0, failed: 0, dead: 0, stuck: 2 } }, 'jobs').status).toBe('warn');
    expect(get({ ...good, jobs: { pending: 0, failed: 0, dead: 0, stuck: 2 } }, 'jobs').message).toContain('stuck');
    // Every 6 hours, newest a day old: overdue even though under the old 7-day line.
    expect(get({ ...good, backupIntervalHours: 6 }, 'backup').status).toBe('warn');
    // Turned off on purpose: no warning for age.
    expect(get({ ...good, backupIntervalHours: 0, lastBackupAt: '2026-01-01T00:00:00Z' }, 'backup').status).toBe('ok');
    expect(get({ ...good, disk: { freeBytes: 10_000_000, totalBytes: 10_000_000_000 } }, 'disk').status).toBe('warn');
    expect(get({ ...good, disk: { freeBytes: 5_000_000_000, totalBytes: 10_000_000_000 } }, 'disk').status).toBe('ok');
    expect(evaluateSiteHealth(good).some((c) => c.id === 'disk')).toBe(false);
  });
});
