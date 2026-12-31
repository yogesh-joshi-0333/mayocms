import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearMaintenanceSchedule,
  getMaintenanceState,
  setMaintenance,
  setMaintenanceSchedule,
} from '../../src/server/services/system/maintenance.js';
import { getJobsPauseState, setJobsPaused } from '../../src/server/services/jobs/job-pause.js';
import { parseAuditRetentionDays, AUDIT_RETENTION_CHOICES } from '../../src/server/services/audit/audit-log-service.js';
import { buildDiagnosticsBundle } from '../../src/server/services/system/diagnostics.js';
import { evaluateSiteHealth } from '../../src/server/services/system/site-health.js';
import { RECURRING_JOB_TYPES } from '../../src/server/services/jobs/job-queue.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'mayo-r10-'));

describe('core r10 settings/ops7 (unit)', () => {
  it('maintenance schedule: future window inactive, inside active, expired gone, manual kept', () => {
    const dir = tmp();
    try {
      const now = Date.parse('2027-01-10T00:00:00Z');
      const state = setMaintenanceSchedule(dir, {
        startsAt: '2027-01-10T02:00:00Z',
        endsAt: '2027-01-10T04:00:00Z',
        message: 'Planned work',
      }, () => now);
      expect(state.active).toBe(false);
      expect(state.scheduled).toMatchObject({ startsAt: '2027-01-10T02:00:00.000Z', activeNow: false });
      const inside = getMaintenanceState(dir, () => Date.parse('2027-01-10T03:00:00Z'));
      expect(inside.active).toBe(true);
      expect(inside.manual).toBe(false);
      expect(inside.message).toBe('Planned work');
      expect(inside.scheduled?.activeNow).toBe(true);
      expect(getMaintenanceState(dir, () => Date.parse('2027-01-10T05:00:00Z')).scheduled).toBeNull();
      // Manual on/off must not cancel a future schedule.
      setMaintenanceSchedule(dir, { startsAt: '2027-01-11T02:00:00Z', endsAt: '2027-01-11T03:00:00Z' }, () => now);
      setMaintenance(dir, true, 'Now', () => now);
      expect(setMaintenance(dir, false).scheduled).not.toBeNull();
      expect(clearMaintenanceSchedule(dir, () => now).scheduled).toBeNull();
      // Refusals: past end, end before start, over-long window, too far ahead.
      expect(() => setMaintenanceSchedule(dir, { startsAt: '2027-01-09T00:00:00Z', endsAt: '2027-01-09T01:00:00Z' }, () => now)).toThrow();
      expect(() => setMaintenanceSchedule(dir, { startsAt: '2027-01-11T03:00:00Z', endsAt: '2027-01-11T02:00:00Z' }, () => now)).toThrow();
      expect(() => setMaintenanceSchedule(dir, { startsAt: '2027-01-11T00:00:00Z', endsAt: '2027-01-20T00:00:00Z' }, () => now)).toThrow();
      expect(() => setMaintenanceSchedule(dir, { startsAt: '2028-06-01T00:00:00Z', endsAt: '2028-06-01T01:00:00Z' }, () => now)).toThrow();
      expect(() => setMaintenanceSchedule(dir, { startsAt: 'not-a-date', endsAt: '2027-01-11T01:00:00Z' }, () => now)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('jobs pause flag round-trips, cleans the reason, corrupt file fails open but is flagged', () => {
    const dir = tmp();
    try {
      expect(getJobsPauseState(dir)).toMatchObject({ paused: false });
      const on = setJobsPaused(dir, true, '  migrating\nservers  ', () => 1000);
      expect(on).toMatchObject({ paused: true, since: 1000, reason: 'migrating servers' });
      expect(getJobsPauseState(dir).paused).toBe(true);
      expect(setJobsPaused(dir, false).paused).toBe(false);
      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, 'data', 'jobs-paused.json'), '{broken');
      expect(getJobsPauseState(dir)).toMatchObject({ paused: false, corrupt: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('audit retention choices parse strictly; a corrupt value can never disable purging', () => {
    expect(AUDIT_RETENTION_CHOICES).toEqual([0, 30, 90, 180, 365, 730]);
    expect(parseAuditRetentionDays('90')).toBe(90);
    expect(parseAuditRetentionDays('0')).toBe(0);
    expect(parseAuditRetentionDays(undefined)).toBe(365);
    expect(parseAuditRetentionDays('garbage')).toBe(365);
    expect(parseAuditRetentionDays('-5')).toBe(365);
    expect(parseAuditRetentionDays('45')).toBe(365);
  });

  it('diagnostics bundle carries extra ops lines, scrubbed', () => {
    const text = buildDiagnosticsBundle({
      version: '0.1.0',
      checks: [],
      env: {},
      extraLines: ['jobs: paused since 2027-01-10', 'note token=supersecretvalue123456'],
    });
    expect(text).toContain('jobs: paused');
    expect(text).not.toContain('supersecretvalue123456');
  });

  it('site health warns on long maintenance and paused jobs only when told', () => {
    const base = {
      env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
      nodeVersion: 'v24.0.0',
      diskless: false,
      emailConfigured: true,
      jobs: { pending: 0, failed: 0, dead: 0 },
      lastBackupAt: new Date().toISOString(),
      backupsAvailable: true,
      updateAvailable: false,
    };
    const plain = evaluateSiteHealth(base);
    expect(plain.find((c) => c.id === 'maintenance')).toBeUndefined();
    expect(plain.find((c) => c.id === 'jobs-paused')).toBeUndefined();
    const now = new Date('2027-01-10T00:00:00Z');
    const warned = evaluateSiteHealth({
      ...base,
      now,
      maintenance: { active: true, since: now.getTime() - 48 * 3600_000, scheduledStartsAt: null },
      jobsPaused: { paused: true, since: now.getTime() - 3600_000 },
    });
    expect(warned.find((c) => c.id === 'maintenance')?.status).toBe('warn');
    expect(warned.find((c) => c.id === 'jobs-paused')?.status).toBe('warn');
    const scheduled = evaluateSiteHealth({
      ...base,
      now,
      maintenance: { active: false, since: null, scheduledStartsAt: '2027-01-11T02:00:00.000Z' },
      jobsPaused: { paused: false, since: null },
    });
    expect(scheduled.find((c) => c.id === 'maintenance')?.status).toBe('ok');
    expect(scheduled.find((c) => c.id === 'jobs-paused')?.status).toBe('ok');
  });

  it('recurring job catalogue names the built-in schedules with intervals', () => {
    const types = RECURRING_JOB_TYPES.map((r) => r.type);
    expect(types).toContain('post:publish-due');
    expect(types).toContain('content:trash-purge');
    expect(types).toContain('links:check');
    for (const r of RECURRING_JOB_TYPES) expect(r.intervalMs).toBeGreaterThan(0);
  });
});
