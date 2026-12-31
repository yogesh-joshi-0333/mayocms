import { describe, expect, it } from 'vitest';
import { getCapabilities, getHostingChecks } from '../../src/server/services/system/hosting.js';

const KEY = 'k'.repeat(32);
const full = { DATABASE_URL: 'postgres://u:p@h/db', MAYO_PACKAGES_STORE: 'db', STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'https://s3.example.com', S3_BUCKET: 'media', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret', SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_USER: 'u@example.com', SMTP_PASS: 'pw', SMTP_FROM: 'hello@example.com', NODE_ENV: 'production', MAYO_SECRET_KEY: KEY, CRON_SECRET: 'c'.repeat(20), SITE_URL: 'https://example.com' };
const status = (env: Record<string, string>, name: string, o = {}) => getHostingChecks(env, o).find((c) => c.name === name)?.status;

describe('getCapabilities (HO5)', () => {
  it('turns off disk actions when packages are kept in the database', () => {
    const c = getCapabilities({ MAYO_PACKAGES_STORE: 'db' });
    expect(c.diskless).toBe(true);
    for (const k of ['updates', 'localBackups', 'themeBuilding'] as const) {
      expect(c[k].available).toBe(false);
      expect(c[k].reason).toBeTruthy();
    }
    expect(c.addedPackages.available).toBe(true);
  });
  it('explains refused packages on a read-only host', () => {
    expect(getCapabilities({ MAYO_PACKAGES_READONLY: '1' }).addedPackages.available).toBe(false);
  });
  it('keeps everything on a normal server', () => {
    const c = getCapabilities({}, { supervised: true });
    expect([c.updates, c.localBackups, c.themeBuilding, c.addedPackages].every((x) => x.available)).toBe(true);
  });
  it('no local backups when the database is a server', () => {
    expect(getCapabilities({ DATABASE_URL: 'postgres://x' }).localBackups.available).toBe(false);
  });
});

describe('getHostingChecks (HO13)', () => {
  it('is all ok with every setting', () => {
    expect(getHostingChecks(full).every((c) => c.status === 'ok')).toBe(true);
  });
  it('names the missing setting, in turn', () => {
    const without = (k: string) => Object.fromEntries(Object.entries(full).filter(([x]) => x !== k));
    expect(status(without('DATABASE_URL'), 'database')).toBe('fail');
    expect(status(without('MAYO_SECRET_KEY'), 'secret key')).toBe('fail');
    expect(status(without('STORAGE_PROVIDER'), 'uploads')).toBe('fail');
    expect(status(without('CRON_SECRET'), 'scheduled jobs')).toBe('warn');
    expect(status(without('SITE_URL'), 'site address')).toBe('warn');
    expect(status({ ...full, SITE_URL: 'http://example.com' }, 'https')).toBe('warn');
    expect(getHostingChecks(without('CRON_SECRET')).find((c) => c.name === 'scheduled jobs')?.setting).toBe('CRON_SECRET');
  });
  it('warns when two-factor is on without a secret key', () => {
    expect(status({ ...full, MAYO_SECRET_KEY: '' }, 'two-factor sign-in', { twoFactorOn: true })).toBe('fail');
    expect(status(full, 'two-factor sign-in', { twoFactorOn: true })).toBeUndefined();
  });
  it('never contains a value', () => {
    expect(JSON.stringify(getHostingChecks({ ...full, DATABASE_URL: '' }))).not.toContain('SECRETPW');
    expect(JSON.stringify(getHostingChecks(full))).not.toContain(KEY);
  });
});
