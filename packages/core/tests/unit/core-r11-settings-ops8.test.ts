import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJobHistoryRetentionDays, parseBackupAgeAlertDays } from '../../src/server/services/system/ops-retention.js';
import { evaluateCronHeartbeat, parseHeartbeat } from '../../src/server/services/jobs/cron-heartbeat.js';
import { getMaintenanceState, setMaintenance, isMaintenanceBypassIp, validateAllowedIps } from '../../src/server/services/system/maintenance.js';
import { evaluateSiteHealth, type SiteHealthInput } from '../../src/server/services/system/site-health.js';

const good: SiteHealthInput = {
  env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
  nodeVersion: 'v24.0.0', diskless: false, emailConfigured: true,
  jobs: { pending: 0, failed: 0, dead: 0 }, lastBackupAt: '2026-12-24T00:00:00Z',
  backupsAvailable: true, updateAvailable: false, now: new Date('2026-12-25T00:00:00Z'),
};

describe('core r11 settings/ops8 (unit)', () => {
  it('retention parsers honour only listed choices, corrupt falls back to today\'s defaults', () => {
    expect(parseJobHistoryRetentionDays(undefined)).toBe(7);
    expect(parseJobHistoryRetentionDays('30')).toBe(30);
    expect(parseJobHistoryRetentionDays('0')).toBe(0);
    expect(parseJobHistoryRetentionDays('999')).toBe(7);
    expect(parseJobHistoryRetentionDays('junk')).toBe(7);
    expect(parseBackupAgeAlertDays(undefined)).toBe(7);
    expect(parseBackupAgeAlertDays('3')).toBe(3);
    expect(parseBackupAgeAlertDays('0')).toBe(0);
    expect(parseBackupAgeAlertDays('-1')).toBe(7);
  });

  it('cron heartbeat: never/stale/fresh, corrupt reads as never', () => {
    const now = Date.parse('2026-12-25T12:00:00Z');
    expect(parseHeartbeat('not json')).toBeNull();
    expect(parseHeartbeat(JSON.stringify({ at: 'junk', ok: true }))).toBeNull();
    expect(evaluateCronHeartbeat(null, now).status).toBe('never');
    expect(evaluateCronHeartbeat({ at: new Date(now - 60_000).toISOString(), ok: true }, now).status).toBe('fresh');
    expect(evaluateCronHeartbeat({ at: new Date(now - 2 * 3600_000).toISOString(), ok: true }, now).status).toBe('stale');
    const failed = evaluateCronHeartbeat({ at: new Date(now - 60_000).toISOString(), ok: false }, now);
    expect(failed.status).toBe('fresh');
    expect(failed.ok).toBe(false);
    expect(failed.ageSeconds).toBe(60);
  });

  it('maintenance allowlist: exact + CIDR v4/v6, refuses everyone-ranges and junk', () => {
    expect(validateAllowedIps(['203.0.113.7', '198.51.100.0/24', '2001:db8::1', '2001:db8:1::/48'])).toEqual({
      ok: true, ips: ['203.0.113.7', '198.51.100.0/24', '2001:db8::1', '2001:db8:1::/48'],
    });
    expect(validateAllowedIps(['0.0.0.0/0']).ok).toBe(false);
    expect(validateAllowedIps(['::/0']).ok).toBe(false);
    expect(validateAllowedIps(['not-an-ip']).ok).toBe(false);
    expect(validateAllowedIps(['203.0.113.7/33']).ok).toBe(false);
    expect(validateAllowedIps(Array.from({ length: 21 }, (_, i) => `203.0.113.${i}`)).ok).toBe(false);
    expect(validateAllowedIps([' 203.0.113.7 ', '203.0.113.7'])).toEqual({ ok: true, ips: ['203.0.113.7'] });

    const list = ['203.0.113.7', '198.51.100.0/24', '2001:db8::/32'];
    expect(isMaintenanceBypassIp('203.0.113.7', list)).toBe(true);
    expect(isMaintenanceBypassIp('::ffff:203.0.113.7', list)).toBe(true);
    expect(isMaintenanceBypassIp('198.51.100.99', list)).toBe(true);
    expect(isMaintenanceBypassIp('198.51.101.1', list)).toBe(false);
    expect(isMaintenanceBypassIp('2001:db8:abcd::1', list)).toBe(true);
    expect(isMaintenanceBypassIp('2001:db9::1', list)).toBe(false);
    expect(isMaintenanceBypassIp(undefined, list)).toBe(false);
    expect(isMaintenanceBypassIp('203.0.113.7', [])).toBe(false);
  });

  it('maintenance flag keeps allowlist, off clears it, corrupt entries dropped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r11-maint-'));
    try {
      const on = setMaintenance(dir, true, 'Back soon', Date.now, ['203.0.113.7']);
      expect(on.allowedIps).toEqual(['203.0.113.7']);
      expect(getMaintenanceState(dir).allowedIps).toEqual(['203.0.113.7']);
      // Turning on again without a list keeps the saved list.
      expect(setMaintenance(dir, true, 'Still').allowedIps).toEqual(['203.0.113.7']);
      const off = setMaintenance(dir, false);
      expect(off.active).toBe(false);
      expect(off.allowedIps).toEqual([]);
      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, 'data', 'maintenance.json'), JSON.stringify({ enabled: true, allowedIps: ['203.0.113.7', 'junk', 42, '0.0.0.0/0'] }));
      expect(getMaintenanceState(dir).allowedIps).toEqual(['203.0.113.7']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('site health: backup alert threshold + cron heartbeat checks', () => {
    const get = (i: SiteHealthInput, id: string) => evaluateSiteHealth(i).find((c) => c.id === id);
    // 10-day-old backup: warns at default 7, ok when owner chose 14, ok when alerts off (0).
    const old = { ...good, lastBackupAt: '2026-12-15T00:00:00Z' };
    expect(get(old, 'backup')!.status).toBe('warn');
    expect(get({ ...old, backupAgeAlertDays: 14 }, 'backup')!.status).toBe('ok');
    expect(get({ ...old, backupAgeAlertDays: 0 }, 'backup')!.status).toBe('ok');
    expect(get({ ...good, backupAgeAlertDays: 0, lastBackupAt: null }, 'backup')!.status).toBe('warn');
    // No cron info supplied = no check (long-lived hosts run the worker themselves).
    expect(get(good, 'cron')).toBeUndefined();
    expect(get({ ...good, cron: { status: 'never', ageSeconds: null, ok: null } }, 'cron')!.status).toBe('warn');
    expect(get({ ...good, cron: { status: 'stale', ageSeconds: 7200, ok: true } }, 'cron')!.status).toBe('warn');
    expect(get({ ...good, cron: { status: 'fresh', ageSeconds: 60, ok: true } }, 'cron')!.status).toBe('ok');
    expect(get({ ...good, cron: { status: 'fresh', ageSeconds: 60, ok: false } }, 'cron')!.status).toBe('warn');
  });
});
