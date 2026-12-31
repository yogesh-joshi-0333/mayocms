import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EnvSchema, validateEnvConfig } from '../../src/server/config/env.js';
import { effectiveHostingEnv, getHostingChecks } from '../../src/server/services/system/hosting.js';
import { getMaintenanceState, setMaintenance } from '../../src/server/services/system/maintenance.js';
import { evaluateSiteHealth } from '../../src/server/services/system/site-health.js';
import { migrateSettingsExport } from '../../src/server/services/system/settings-transfer.js';

const env = (over: Record<string, string> = {}) => EnvSchema.parse(over);

describe('config cross-field validation (156/158)', () => {
  it('accepts the defaults and a normal production config', () => {
    expect(validateEnvConfig(env())).toEqual([]);
    expect(validateEnvConfig(env({ SITE_URL: 'https://example.com', NODE_ENV: 'production' }))).toEqual([]);
  });
  it('names the variable for a wrong site address, wildcard CORS and junk proxy', () => {
    // Wildcard CORS is refused at schema parse, naming the variable.
    expect(() => env({ CORS_ORIGIN: '*' })).toThrow(/CORS_ORIGIN/);
    const issues = validateEnvConfig(env({
      SITE_URL: 'https://example.com/blog', TRUST_PROXY: 'yes please',
    }));
    expect(issues.join(' ')).toMatch(/SITE_URL/);
    expect(issues.join(' ')).toMatch(/TRUST_PROXY/);
  });
  it('refuses a database client without a matching address, and the public bucket for backups', () => {
    expect(validateEnvConfig(env({ DATABASE_CLIENT: 'postgres' })).join(' ')).toMatch(/DATABASE_URL/);
    expect(validateEnvConfig(env({ DATABASE_CLIENT: 'mysql', DATABASE_URL: 'postgres://u:p@h/db' })).join(' ')).toMatch(/DATABASE_URL/);
    expect(validateEnvConfig(env({ S3_BUCKET: 'media', BACKUP_S3_BUCKET: 'media' })).join(' ')).toMatch(/BACKUP_S3_BUCKET/);
    expect(validateEnvConfig(env({ BACKUP_S3_PREFIX: '../escape' })).join(' ')).toMatch(/BACKUP_S3_PREFIX/);
  });
  it('never puts a value in an issue line', () => {
    const issues = validateEnvConfig(env({ SITE_URL: 'https://user:hunter2@example.com' }));
    expect(issues.join(' ')).not.toContain('hunter2');
  });
});

describe('settings import file hardening (159)', () => {
  it('refuses null parts and null/empty numbers by name instead of crashing or storing 0', () => {
    expect(() => migrateSettingsExport({ version: 1, site: null, server: {} })).toThrow(/site/);
    expect(() => migrateSettingsExport({ version: 1, site: {}, server: null })).toThrow(/server/);
    expect(() => migrateSettingsExport({ version: 1, site: { postsPerPage: null }, server: {} })).toThrow(/postsPerPage/);
    expect(() => migrateSettingsExport({ version: 1, site: { postsPerPage: '' }, server: {} })).toThrow(/postsPerPage/);
    expect(() => migrateSettingsExport({ version: 1, site: { siteTitle: true }, server: {} })).toThrow(/siteTitle/);
    expect(() => migrateSettingsExport({ version: 1, exportedAt: 'not a date', site: {}, server: {} })).toThrow(/exportedAt/);
  });
  it('refuses a favicon address the form would refuse', () => {
    expect(() => migrateSettingsExport({ version: 1, site: { faviconUrl: 'javascript:alert(1)' }, server: {} })).toThrow(/favicon/);
    expect(migrateSettingsExport({ version: 1, site: { faviconUrl: '/uploads/icon.png' }, server: {} }).site.faviconUrl).toBe('/uploads/icon.png');
  });
});

describe('hosting checks judge the effective config (HO13/163)', () => {
  it('saved settings count: storage and email from the config, host secrets from the process', () => {
    const merged = effectiveHostingEnv(
      { MAYO_PACKAGES_STORE: 'db', CRON_SECRET: 'c'.repeat(20), MAYO_SECRET_KEY: 'k'.repeat(32), DATABASE_URL: 'postgres://u:p@h/db' },
      {
        STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'https://s3.example.com', S3_BUCKET: 'media',
        S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 's3cr3t-value', SMTP_HOST: 'smtp.example.com',
        SMTP_FROM: 'hello@example.com', SMTP_USER: 'u@example.com', SMTP_PASS: 'pw',
        SITE_URL: 'https://example.com', NODE_ENV: 'production',
      }
    );
    const checks = getHostingChecks(merged);
    expect(checks.find((c) => c.name === 'uploads')?.status).toBe('ok');
    expect(checks.find((c) => c.name === 'email')?.status).toBe('ok');
    expect(JSON.stringify(checks)).not.toContain('s3cr3t-value');
  });
  it('half-set storage, backup in the public bucket and a short cron secret are named', () => {
    const checks = getHostingChecks({
      STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'https://s3.example.com', S3_BUCKET: 'media',
      BACKUP_S3_BUCKET: 'media', CRON_SECRET: 'short', SITE_URL: 'https://example.com/blog',
    });
    expect(checks.find((c) => c.name === 'uploads')?.status).toBe('fail');
    expect(checks.find((c) => c.name === 'backup storage')?.status).toBe('fail');
    expect(checks.find((c) => c.name === 'scheduled jobs')?.status).toBe('warn');
    expect(checks.find((c) => c.name === 'site address')?.status).toBe('warn');
  });
});

describe('site health node line and stuck jobs (163)', () => {
  const base = {
    env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
    diskless: false, emailConfigured: true, lastBackupAt: null, backupsAvailable: false,
    updateAvailable: false, jobs: { pending: 0, failed: 0, dead: 0 },
  };
  it('Node 22 is not supported; 24.11+ and 26.13+ are', () => {
    const node = (v: string) => evaluateSiteHealth({ ...base, nodeVersion: v }).find((c) => c.id === 'node')?.status;
    expect(node('v22.1.0')).toBe('fail');
    expect(node('v24.10.0')).toBe('fail');
    expect(node('v24.22.1')).toBe('ok');
    expect(node('v26.13.0')).toBe('ok');
    expect(node('v25.0.0')).toBe('fail');
  });
  it('a job waiting over an hour warns even with no failures', () => {
    const jobs = evaluateSiteHealth({
      ...base, nodeVersion: 'v24.22.1',
      jobs: { pending: 1, failed: 0, dead: 0, oldestPendingAgeSeconds: 7200 },
    }).find((c) => c.id === 'jobs');
    expect(jobs?.status).toBe('warn');
  });
});

describe('maintenance window (ops)', () => {
  it('turns itself off at the end time and caps Retry-After', () => {
    const site = mkdtempSync(join(tmpdir(), 'mayo-maint-'));
    const on = setMaintenance(site, true, 'Back soon', () => 1_000_000, 1_000_000 + 30 * 60_000);
    expect(on).toMatchObject({ active: true, manual: true, endsAt: 1_000_000 + 30 * 60_000 });
    expect(on.retryAfterSeconds).toBe(1800);
    expect(getMaintenanceState(site, 1_000_000 + 31 * 60_000)).toMatchObject({ active: false, manual: false });
  });
  it('refuses an end time in the past or over a week away', () => {
    const site = mkdtempSync(join(tmpdir(), 'mayo-maint-'));
    expect(() => setMaintenance(site, true, '', () => 1000, 999)).toThrow(RangeError);
    expect(() => setMaintenance(site, true, '', () => 1000, 1000 + 8 * 24 * 3600_000)).toThrow(RangeError);
    expect(getMaintenanceState(site, 1000).active).toBe(false);
  });
});
