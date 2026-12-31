import { describe, it, expect, afterEach } from 'vitest';
import { getJobRetryPolicy, setJobRetryPolicy, clearJobRetryPolicies } from '../../src/server/services/jobs/job-queue.js';
import { BUILTIN_JOB_RETRY_DELAYS_MS, registerBuiltinJobHandlers } from '../../src/server/services/jobs/builtin-jobs.js';
import { getOpsChecks } from '../../src/server/services/system/diagnostics.js';

afterEach(() => clearJobRetryPolicies());

describe('built-in job retry policies (task 161)', () => {
  it('registers a policy for every built-in job type', () => {
    registerBuiltinJobHandlers();
    for (const [type, delays] of Object.entries(BUILTIN_JOB_RETRY_DELAYS_MS)) {
      expect(getJobRetryPolicy(type), type).toEqual(delays);
      expect(delays.length).toBeGreaterThan(0);
      expect(delays.every((d) => d > 0)).toBe(true);
    }
    expect(Object.keys(BUILTIN_JOB_RETRY_DELAYS_MS)).toContain('media:generate-variants');
    expect(getJobRetryPolicy('plugin:unknown')).toBeNull();
  });

  it('drops non-finite delays and caps absurd ones instead of storing them', () => {
    setJobRetryPolicy('x:y', [Number.NaN, -5, 10 ** 12]);
    expect(getJobRetryPolicy('x:y')).toEqual([0, 7 * 24 * 60 * 60 * 1000]);
    setJobRetryPolicy('x:y', []);
    expect(getJobRetryPolicy('x:y')).toBeNull();
  });
});

describe('doctor ops checks (tasks 163/164)', () => {
  const now = Date.parse('2026-12-31T00:00:00Z');
  const fresh = { lastBackupAt: '2026-12-30T00:00:00Z', backupsAvailable: true, nowMs: now };

  it('warns on dead jobs and an old backup, without failing', () => {
    const checks = getOpsChecks({ jobs: { pending: 1, failed: 2, dead: 3 }, lastBackupAt: '2026-12-01T00:00:00Z', backupsAvailable: true, nowMs: now });
    expect(checks.map((c) => [c.name, c.status])).toEqual([
      ['jobs', 'warn'],
      ['backup', 'warn'],
    ]);
    expect(checks[0]!.detail).toContain('3 background job(s) failed permanently');
    expect(checks[1]!.detail).toContain('30 days old');
  });

  it('warns when the oldest pending job looks stuck, and when no backup exists', () => {
    const checks = getOpsChecks({ jobs: { pending: 5, failed: 0, dead: 0 }, oldestPendingAgeSeconds: 3 * 3600, lastBackupAt: null, backupsAvailable: true, nowMs: now });
    expect(checks[0]).toMatchObject({ name: 'jobs', status: 'warn' });
    expect(checks[0]!.detail).toContain('180 minutes old');
    expect(checks[1]).toMatchObject({ name: 'backup', status: 'warn' });
  });

  it('is ok for a healthy queue and a recent backup; host backups are not a warning', () => {
    expect(getOpsChecks({ jobs: { pending: 0, failed: 0, dead: 0 }, ...fresh }).every((c) => c.status === 'ok')).toBe(true);
    const host = getOpsChecks({ jobs: null, lastBackupAt: null, backupsAvailable: false, nowMs: now });
    expect(host[0]).toMatchObject({ name: 'jobs', status: 'warn' });
    expect(host[1]).toMatchObject({ name: 'backup', status: 'ok' });
  });
});
