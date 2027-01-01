import { describe, expect, it } from 'vitest';
import { getOpsChecks } from '../../src/server/services/system/diagnostics.js';
import { evaluateSiteHealth, type SiteHealthInput } from '../../src/server/services/system/site-health.js';

const NOW = Date.parse('2027-01-01T12:00:00Z');

describe('backup date sanity in doctor and site health (task 164)', () => {
  it('a damaged backup date warns instead of reading Infinity days or recent', () => {
    const doctor = getOpsChecks({
      jobs: { pending: 0, failed: 0, dead: 0 },
      lastBackupAt: 'not-a-date',
      backupsAvailable: true,
      nowMs: NOW,
    }).find((c) => c.name === 'backup')!;
    expect(doctor.status).toBe('warn');
    expect(doctor.detail).not.toContain('Infinity');
    expect(doctor.detail).toContain('cannot be read');

    const health = evaluateSiteHealth({
      env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
      nodeVersion: 'v24.11.0',
      diskless: false,
      emailConfigured: true,
      jobs: { pending: 0, failed: 0, dead: 0 },
      lastBackupAt: 'not-a-date',
      backupsAvailable: true,
      updateAvailable: false,
      now: new Date(NOW),
    } satisfies SiteHealthInput).find((c) => c.id === 'backup')!;
    expect(health.status).toBe('warn');
    expect(health.message).toContain('cannot be read');
  });

  it('a backup stamped far in the future warns about the clock, a small skew does not', () => {
    const future = getOpsChecks({
      jobs: { pending: 0, failed: 0, dead: 0 },
      lastBackupAt: new Date(NOW + 30 * 86_400_000).toISOString(),
      backupsAvailable: true,
      nowMs: NOW,
    }).find((c) => c.name === 'backup')!;
    expect(future.status).toBe('warn');
    expect(future.detail).toContain('future');

    const skew = getOpsChecks({
      jobs: { pending: 0, failed: 0, dead: 0 },
      lastBackupAt: new Date(NOW + 60_000).toISOString(),
      backupsAvailable: true,
      nowMs: NOW,
    }).find((c) => c.name === 'backup')!;
    expect(skew.status).toBe('ok');
  });
});
