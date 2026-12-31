import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';
import { planBackupPrune, pruneBackups } from '../../src/server/services/db/backup-service.js';
import { RECURRING_JOB_TYPES, isRecurringJobType } from '../../src/server/services/jobs/recurring-jobs.js';

describe('core r8 settings/ops5 services', () => {
  it('route cache counts hits, misses, expiry, eviction and invalidations', () => {
    const cache = new RouteCache(2, 10, () => null);
    cache.set('/a', { html: 'aa', statusCode: 200, contentType: 'text/html' });
    cache.set('/b', { html: 'bbb', statusCode: 200, contentType: 'text/html' });
    expect(cache.get('/a')?.html).toBe('aa');
    expect(cache.get('/missing')).toBeNull();
    cache.set('/c', { html: 'c', statusCode: 200, contentType: 'text/html' }); // evicts /b (LRU after /a read)
    expect(cache.get('/b')).toBeNull();
    expect(cache.invalidatePaths(['/a'])).toBe(1);
    const s = cache.stats();
    expect(s.entries).toBe(1);
    expect(s.maxEntries).toBe(2);
    expect(s.hits).toBe(1);
    expect(s.misses).toBe(2);
    expect(s.evictions).toBe(1);
    expect(s.invalidated).toBe(1);
    expect(s.approxBytes).toBeGreaterThan(0);
    expect(s.hitRatePercent).toBe(33);
  });

  it('backup prune plan keeps newest, young, safety and update-snapshot backups', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r8-backups-'));
    try {
      const backups = join(dir, 'backups');
      mkdirSync(backups, { recursive: true });
      const mk = (name: string, daysAgo: number) => {
        const p = join(backups, name);
        writeFileSync(p, 'x'.repeat(10));
        const t = new Date(Date.now() - daysAgo * 86_400_000);
        utimesSync(p, t, t);
      };
      mk('mayo-backup-new.db', 0);
      mk('mayo-backup-mid.db', 40);
      mk('mayo-backup-old.db', 90);
      mk('pre-restore-old.db', 90);
      mk('mayo-backup-snapshot.db', 90);
      const updates = join(dir, 'updates', 'u1');
      mkdirSync(updates, { recursive: true });
      writeFileSync(join(updates, 'meta.json'), JSON.stringify({ databaseBackup: 'mayo-backup-snapshot.db' }));

      const plan = planBackupPrune(backups, { keepCount: 1, olderThanDays: 30 });
      expect(plan.candidates.map((c) => c.fileName).sort()).toEqual(['mayo-backup-mid.db', 'mayo-backup-old.db']);
      expect(plan.protected.map((c) => c.fileName).sort()).toEqual(['mayo-backup-snapshot.db', 'pre-restore-old.db']);
      expect(plan.kept.map((c) => c.fileName)).toEqual(['mayo-backup-new.db']);
      expect(plan.candidateBytes).toBe(20);

      const dry = pruneBackups(backups, { keepCount: 1, olderThanDays: 30, dryRun: true });
      expect(dry.deleted).toEqual([]);
      const done = pruneBackups(backups, { keepCount: 1, olderThanDays: 30, dryRun: false });
      expect(done.deleted.sort()).toEqual(['mayo-backup-mid.db', 'mayo-backup-old.db']);
      expect(done.bytesFreed).toBe(20);
      // Second run: nothing left to prune, protected files remain.
      expect(pruneBackups(backups, { keepCount: 1, olderThanDays: 30, dryRun: false }).deleted).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recurring job allowlist is core maintenance only', () => {
    expect(RECURRING_JOB_TYPES.map((j) => j.type)).toEqual([
      'post:publish-due',
      'content:trash-purge',
      'webhook:purge-deliveries',
      'links:check',
    ]);
    expect(isRecurringJobType('webhook:deliver')).toBe(false);
    expect(isRecurringJobType('plugin:whatever')).toBe(false);
  });
});
