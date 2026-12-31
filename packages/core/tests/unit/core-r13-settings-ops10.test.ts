import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseJobDeadNoticeHours,
  parseJobDefaultMaxAttempts,
  parseJobRetryBackoffCapSeconds,
} from '../../src/server/services/jobs/retry-settings.js';
import {
  clearJobRetryPolicies,
  jobBackoffMs,
  listJobRetryPolicies,
  setJobRetryPolicy,
} from '../../src/server/services/jobs/job-queue.js';
import { backupAgeSeconds } from '../../src/server/services/system/metrics.js';

// Round 13 settings/ops10: job retry policy as owner settings (release-batch
// leftover "code-registered only, no admin setting"), dead-job mail interval,
// and the backup-age metrics series (release-batch leftover).
describe('core r13 settings/ops10 (unit)', () => {
  it('retry setting parsers fall back to today’s behaviour on corrupt values', () => {
    expect(parseJobDefaultMaxAttempts(undefined)).toBe(3);
    expect(parseJobDefaultMaxAttempts('1')).toBe(1);
    expect(parseJobDefaultMaxAttempts('10')).toBe(10);
    expect(parseJobDefaultMaxAttempts('2')).toBe(3);
    expect(parseJobDefaultMaxAttempts('0')).toBe(3);
    expect(parseJobDefaultMaxAttempts('junk')).toBe(3);
    expect(parseJobRetryBackoffCapSeconds(undefined)).toBe(60);
    expect(parseJobRetryBackoffCapSeconds('30')).toBe(30);
    expect(parseJobRetryBackoffCapSeconds('900')).toBe(900);
    expect(parseJobRetryBackoffCapSeconds('45')).toBe(60);
    expect(parseJobDeadNoticeHours(undefined)).toBe(1);
    expect(parseJobDeadNoticeHours('0')).toBe(0);
    expect(parseJobDeadNoticeHours('24')).toBe(24);
    expect(parseJobDeadNoticeHours('3')).toBe(1);
  });

  it('backoff doubles up to the owner cap; a registered per-type policy still wins', () => {
    clearJobRetryPolicies();
    expect(jobBackoffMs('r13:plain', 1)).toBe(2_000);
    expect(jobBackoffMs('r13:plain', 4)).toBe(16_000);
    expect(jobBackoffMs('r13:plain', 9)).toBe(60_000);
    expect(jobBackoffMs('r13:plain', 9, 30_000)).toBe(30_000);
    expect(jobBackoffMs('r13:plain', 9, 900_000)).toBe(512_000);
    // A nonsense cap never unbounds or zeroes the wait.
    expect(jobBackoffMs('r13:plain', 9, 0)).toBe(60_000);
    expect(jobBackoffMs('r13:plain', 9, Number.NaN)).toBe(60_000);

    setJobRetryPolicy('r13:custom', [5_000, 7_000]);
    expect(jobBackoffMs('r13:custom', 1, 30_000)).toBe(5_000);
    expect(jobBackoffMs('r13:custom', 9, 30_000)).toBe(7_000);
    expect(listJobRetryPolicies()).toEqual([{ type: 'r13:custom', delaysMs: [5_000, 7_000] }]);
    clearJobRetryPolicies();
    expect(listJobRetryPolicies()).toEqual([]);
  });

  it('backup age is seconds since the newest backup file, -1 when there is none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r13-metrics-'));
    try {
      const now = 1_700_000_000_000;
      expect(backupAgeSeconds(dir, now)).toBe(-1);
      expect(backupAgeSeconds(join(dir, 'missing'), now)).toBe(-1);
      writeFileSync(join(dir, 'notes.txt'), 'not a backup');
      expect(backupAgeSeconds(dir, now)).toBe(-1);
      const old = join(dir, 'mayo-old.db');
      const fresh = join(dir, 'mayo-new.json.gz');
      writeFileSync(old, 'x');
      writeFileSync(fresh, 'x');
      utimesSync(old, new Date(now - 3_600_000), new Date(now - 3_600_000));
      utimesSync(fresh, new Date(now - 120_000), new Date(now - 120_000));
      expect(backupAgeSeconds(dir, now)).toBe(120);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
