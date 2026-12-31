import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setSavedSettings } from '../../src/server/config/env.js';
import { mediaPublicUrl } from '../../src/server/services/media/storage-provider.js';
import { buildDiagnosticsBundle, getSecurityChecks } from '../../src/server/services/system/diagnostics.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';
import { settingsCatalogue } from '../../src/server/services/system/settings-registry.js';
import type { MayoDB } from '../../src/server/db/client.js';

// Round 17 settings/ops14: the cloud-storage folder as a server setting
// (the R16 leftover, kept out of the storage account group so an
// environment-only folder does not lock the whole group), a folder that
// cannot climb out of the bucket, a diagnostics bundle that names the
// email/storage/session settings that are present, doctor permission
// checks for the data and backups folders, and peak-memory / CPU-split
// process metrics.
describe('core r17 settings/ops14 (unit)', () => {
  afterEach(() => setSavedSettings({}));

  it('uploads group carries the cloud-storage folder with today’s default', () => {
    const uploads = SERVER_SETTING_GROUPS.find((g) => g.id === 'uploads')!;
    expect(uploads.fields.map((f) => f.key)).toContain('S3_KEY_PREFIX');
    // Not an account group: an environment folder locks only itself.
    expect(uploads.account).toBeFalsy();
    const entry = settingsCatalogue().find((e) => e.key === 'S3_KEY_PREFIX' && e.scope === 'server')!;
    expect(entry).toMatchObject({ type: 'text', default: '', secret: false, public: false, restartRequired: false });
  });

  it('a storage folder cannot climb out of the bucket in a media address', () => {
    setSavedSettings({
      STORAGE_PROVIDER: 's3',
      S3_ENDPOINT: 'https://s3.example.com',
      S3_BUCKET: 'media',
      S3_KEY_PREFIX: '../other-site',
    });
    expect(mediaPublicUrl('2026/12/pic.webp')).toBe('https://s3.example.com/media/other-site/2026/12/pic.webp');
    setSavedSettings({
      STORAGE_PROVIDER: 's3',
      S3_ENDPOINT: 'https://s3.example.com',
      S3_BUCKET: 'media',
      S3_KEY_PREFIX: 'site-a/./nested/../x',
    });
    expect(mediaPublicUrl('pic.webp')).toBe('https://s3.example.com/media/site-a/x/pic.webp');
    // A plain folder keeps working exactly as before.
    setSavedSettings({
      STORAGE_PROVIDER: 's3',
      S3_ENDPOINT: 'https://s3.example.com',
      S3_BUCKET: 'media',
      S3_KEY_PREFIX: 'site-a/',
    });
    expect(mediaPublicUrl('pic.webp')).toBe('https://s3.example.com/media/site-a/pic.webp');
  });

  it('diagnostics bundle names present email, storage and session settings, never values', () => {
    const text = buildDiagnosticsBundle({
      version: '0.1.0',
      checks: [],
      env: {
        SMTP_HOST: 'smtp.example.com',
        SMTP_PASS: 'mail-secret-value-1234',
        S3_BUCKET: 'media',
        S3_ENDPOINT: '',
        SESSION_TTL_DAYS: '7',
        LOG_LEVEL: 'warn',
        PATH: '/usr/bin',
        UNRELATED_THING: 'x',
      },
    });
    expect(text).toContain('SMTP_HOST');
    expect(text).toContain('SMTP_PASS (secret)');
    expect(text).toContain('S3_BUCKET');
    expect(text).toContain('SESSION_TTL_DAYS');
    expect(text).toContain('LOG_LEVEL');
    // Empty means not set, and unrelated names stay out.
    expect(text).not.toContain('S3_ENDPOINT');
    expect(text).not.toContain('UNRELATED_THING');
    expect(text).not.toContain('mail-secret-value-1234');
    expect(text).not.toContain('smtp.example.com');
  });

  it('doctor warns when the data or backups folder is readable by everyone', () => {
    if (process.platform === 'win32') return; // no owner-only file mode there
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r17-'));
    try {
      mkdirSync(join(dir, 'data', 'backups'), { recursive: true });
      // data writable by everyone lets anyone swap the database file;
      // backups readable by everyone expose account data. A plain 755
      // data folder is the normal install and must not warn.
      chmodSync(join(dir, 'data'), 0o777);
      chmodSync(join(dir, 'data', 'backups'), 0o755);
      const checks = getSecurityChecks(dir, { MAYO_SECRET_KEY: 'x'.repeat(40), NODE_ENV: 'production' }, 'linux');
      expect(checks.find((c) => c.name === 'permissions data')?.status).toBe('warn');
      expect(checks.find((c) => c.name === 'permissions data/backups')?.status).toBe('warn');
      chmodSync(join(dir, 'data'), 0o755);
      chmodSync(join(dir, 'data', 'backups'), 0o700);
      const ok = getSecurityChecks(dir, { MAYO_SECRET_KEY: 'x'.repeat(40), NODE_ENV: 'production' }, 'linux');
      expect(ok.find((c) => c.name === 'permissions data')?.status).toBe('ok');
      expect(ok.find((c) => c.name === 'permissions data/backups')?.status).toBe('ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('metrics carry peak memory and the user/system CPU split', async () => {
    const text = await renderMetrics({} as MayoDB, '0.1.0');
    expect(text).toContain('# TYPE mayo_process_max_resident_memory_bytes gauge');
    expect(text).toMatch(/^mayo_process_max_resident_memory_bytes [1-9]\d*$/m);
    expect(text).toContain('# TYPE mayo_process_cpu_user_seconds_total counter');
    expect(text).toMatch(/^mayo_process_cpu_user_seconds_total [\d.]+$/m);
    expect(text).toContain('# TYPE mayo_process_cpu_system_seconds_total counter');
    expect(text).toMatch(/^mayo_process_cpu_system_seconds_total [\d.]+$/m);
  });
});
