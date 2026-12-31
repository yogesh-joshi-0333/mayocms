import { describe, expect, it } from 'vitest';
import { evaluateSiteHealth, summarizeSiteHealth, type SiteHealthInput } from '../../src/server/services/system/site-health.js';

const good: SiteHealthInput = {
  env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
  nodeVersion: 'v24.11.0', diskless: false, emailConfigured: true,
  jobs: { pending: 0, failed: 0, dead: 0 }, lastBackupAt: '2026-12-24T00:00:00Z', backupsAvailable: true, updateAvailable: false,
  now: new Date('2026-12-25T00:00:00Z'),
};
const get = (i: SiteHealthInput, id: string) => evaluateSiteHealth(i).find((c) => c.id === id)!;

describe('site health', () => {
  it('is all ok when everything is set', () => {
    expect(evaluateSiteHealth(good).every((c) => c.status === 'ok')).toBe(true);
    expect(summarizeSiteHealth(evaluateSiteHealth(good))).toEqual({ status: 'ok', problems: 0 });
  });
  it('email', () => {
    const c = get({ ...good, emailConfigured: false }, 'email');
    expect(c.status).toBe('warn'); expect(c.fix).toBe('SMTP_HOST');
  });
  it('site url', () => {
    expect(get({ ...good, env: { ...good.env, SITE_URL: '' } }, 'site-url').fix).toBe('SITE_URL');
    expect(get({ ...good, env: { ...good.env, SITE_URL: 'http://a.com', NODE_ENV: 'production' } }, 'site-url').status).toBe('warn');
  });
  it('storage that does not last', () => {
    expect(get({ ...good, diskless: true }, 'storage').status).toBe('fail');
    expect(get({ ...good, diskless: true, env: { ...good.env, STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'https://s3', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'i', S3_SECRET_ACCESS_KEY: 's' } }, 'storage').status).toBe('ok');
    expect(get({ ...good, diskless: true, env: { ...good.env, STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'https://s3' } }, 'storage').status).toBe('fail');
  });
  it('jobs', () => {
    expect(get({ ...good, jobs: { pending: 0, failed: 2, dead: 1 } }, 'jobs').message).toContain('3');
    expect(get({ ...good, jobs: null }, 'jobs').status).toBe('fail');
  });
  it('backup age', () => {
    expect(get({ ...good, lastBackupAt: null }, 'backup').status).toBe('warn');
    expect(get({ ...good, lastBackupAt: '2026-12-01T00:00:00Z' }, 'backup').message).toContain('24 days');
    expect(get({ ...good, backupsAvailable: false, lastBackupAt: null }, 'backup').status).toBe('ok');
  });
  it('node, update, secret key', () => {
    expect(get({ ...good, nodeVersion: 'v18.0.0' }, 'node').status).toBe('fail');
    expect(get({ ...good, updateAvailable: true }, 'update').status).toBe('warn');
    expect(get({ ...good, env: { SITE_URL: 'https://a.com', MAYO_SECRET_KEY: 'short' } }, 'secret-key').status).toBe('fail');
    expect(get({ ...good, env: { SITE_URL: 'https://a.com' } }, 'secret-key').status).toBe('warn');
  });
  it('never leaks setting values', () => {
    const text = JSON.stringify(evaluateSiteHealth({ ...good, env: { ...good.env, S3_ENDPOINT: 'https://secret-host' } }));
    expect(text).not.toContain('xxxx'); expect(text).not.toContain('secret-host');
  });
  it('database', () => {
    expect(evaluateSiteHealth(good).some((c) => c.id === 'database')).toBe(false);
    const ok = get({ ...good, database: { ok: true, latencyMs: 4 } }, 'database');
    expect(ok.status).toBe('ok'); expect(ok.message).toContain('4 ms');
    expect(get({ ...good, database: { ok: true, latencyMs: 900 } }, 'database').status).toBe('warn');
    const bad = get({ ...good, database: { ok: false, latencyMs: 0 } }, 'database');
    expect(bad.status).toBe('fail'); expect(bad.fix).toBe('DATABASE_URL');
    const leak = get({ ...good, env: { ...good.env, DATABASE_URL: 'postgres://u:secret@h/db' }, database: { ok: false, latencyMs: 0 } }, 'database');
    expect(JSON.stringify(leak)).not.toContain('secret');
  });
});
