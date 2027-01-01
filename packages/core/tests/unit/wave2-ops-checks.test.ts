import { describe, expect, it } from 'vitest';
import { getOpsChecks } from '../../src/server/services/system/diagnostics.js';

describe('ops checks name every job problem (task 163)', () => {
  it('dead jobs do not hide a stuck pending queue or retrying failures', () => {
    const checks = getOpsChecks({
      jobs: { pending: 4, failed: 2, dead: 3 },
      oldestPendingAgeSeconds: 3 * 3600,
      lastBackupAt: new Date().toISOString(),
      backupsAvailable: true,
    });
    const jobs = checks.find((c) => c.name === 'jobs')!;
    expect(jobs.status).toBe('warn');
    expect(jobs.detail).toContain('3 background job(s) failed permanently');
    expect(jobs.detail).toContain('2 background job(s) failed and are waiting to retry');
    expect(jobs.detail).toContain('180 minutes old');
  });

  it('a healthy queue still reads ok in one line', () => {
    const checks = getOpsChecks({
      jobs: { pending: 1, failed: 0, dead: 0 },
      oldestPendingAgeSeconds: 60,
      lastBackupAt: new Date().toISOString(),
      backupsAvailable: true,
    });
    expect(checks.find((c) => c.name === 'jobs')).toMatchObject({ status: 'ok' });
  });
});
