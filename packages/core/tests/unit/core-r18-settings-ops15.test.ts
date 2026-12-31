import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setSavedSettings } from '../../src/server/config/env.js';
import { mediaPublicUrl } from '../../src/server/services/media/storage-provider.js';
import { buildDiagnosticsBundle, getSecurityChecks } from '../../src/server/services/system/diagnostics.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';
import { settingsCatalogue } from '../../src/server/services/system/settings-registry.js';
import type { MayoDB } from '../../src/server/db/client.js';

// Round 18 settings/ops15: the Vercel Blob store ID as a server setting
// (kept out of the storage account group, so an environment store ID does
// not lock the whole group), a store ID that cannot bend the public media
// host, doctor checks for world-writable .env/database files and a stale
// or too-short previous secret key, a diagnostics bundle host line, and
// active-resources / available-memory process metrics.
describe('core r18 settings/ops15 (unit)', () => {
  afterEach(() => setSavedSettings({}));

  it('uploads group carries the Blob store ID with today’s default', () => {
    const uploads = SERVER_SETTING_GROUPS.find((g) => g.id === 'uploads')!;
    expect(uploads.fields.map((f) => f.key)).toContain('BLOB_STORE_ID');
    // Not an account group: an environment store ID locks only itself.
    expect(uploads.account).toBeFalsy();
    const field = uploads.fields.find((f) => f.key === 'BLOB_STORE_ID')!;
    expect(field.check?.('store_aBc123')).toBeNull();
    expect(field.check?.('aBc123')).toBeNull();
    expect(field.check?.('evil.example.com/x')).not.toBeNull();
    expect(field.check?.('store_')).not.toBeNull();
    const entry = settingsCatalogue().find((e) => e.key === 'BLOB_STORE_ID' && e.scope === 'server')!;
    expect(entry).toMatchObject({ type: 'text', default: '', secret: false, public: false, restartRequired: false });
  });

  it('a saved Blob store ID reaches media addresses and cannot bend the host', () => {
    setSavedSettings({ STORAGE_PROVIDER: 'vercel-blob', BLOB_STORE_ID: 'store_aBc123' });
    expect(mediaPublicUrl('2026/12/pic.webp')).toBe('https://abc123.public.blob.vercel-storage.com/2026/12/pic.webp');
    // An environment value with host/path characters must not move media
    // to another host: only the store-name characters survive.
    setSavedSettings({ STORAGE_PROVIDER: 'vercel-blob', BLOB_STORE_ID: 'evil.example.com/x' });
    expect(mediaPublicUrl('pic.webp')).toBe('https://evilexamplecomx.public.blob.vercel-storage.com/pic.webp');
  });

  it('doctor fails world-writable .env and database files, ok at 600', () => {
    if (process.platform === 'win32') return; // no owner-only file mode there
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r18-'));
    try {
      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, '.env'), 'x=1\n');
      writeFileSync(join(dir, 'data', 'mayo.db'), 'db');
      chmodSync(join(dir, '.env'), 0o666);
      chmodSync(join(dir, 'data', 'mayo.db'), 0o622);
      const env = { MAYO_SECRET_KEY: 'x'.repeat(40), NODE_ENV: 'production' };
      const checks = getSecurityChecks(dir, env, 'linux');
      expect(checks.find((c) => c.name === 'permissions .env')?.status).toBe('fail');
      expect(checks.find((c) => c.name === 'permissions data/mayo.db')?.status).toBe('fail');
      chmodSync(join(dir, '.env'), 0o600);
      chmodSync(join(dir, 'data', 'mayo.db'), 0o600);
      const ok = getSecurityChecks(dir, env, 'linux');
      expect(ok.find((c) => c.name === 'permissions .env')?.status).toBe('ok');
      expect(ok.find((c) => c.name === 'permissions data/mayo.db')?.status).toBe('ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('doctor warns on a too-short or unchanged previous secret key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r18-'));
    try {
      const key = 'x'.repeat(40);
      const short = getSecurityChecks(dir, { MAYO_SECRET_KEY: key, MAYO_SECRET_KEY_PREVIOUS: 'short', NODE_ENV: 'production' }, 'linux');
      expect(short.find((c) => c.name === 'previous secret key')?.status).toBe('warn');
      const same = getSecurityChecks(dir, { MAYO_SECRET_KEY: key, MAYO_SECRET_KEY_PREVIOUS: key, NODE_ENV: 'production' }, 'linux');
      expect(same.find((c) => c.name === 'previous secret key')?.status).toBe('warn');
      const rotated = getSecurityChecks(dir, { MAYO_SECRET_KEY: key, MAYO_SECRET_KEY_PREVIOUS: 'y'.repeat(40), NODE_ENV: 'production' }, 'linux');
      expect(rotated.find((c) => c.name === 'previous secret key')?.status).toBe('ok');
      const none = getSecurityChecks(dir, { MAYO_SECRET_KEY: key, NODE_ENV: 'production' }, 'linux');
      expect(none.find((c) => c.name === 'previous secret key')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('diagnostics bundle names the host size without a hostname or values', () => {
    const text = buildDiagnosticsBundle({ version: '0.1.0', checks: [], env: { MAYO_SECRET_KEY: 'topsecretvalue-topsecretvalue-1234' } });
    expect(text).toMatch(/^host: \d+ cpu\(s\), \d+ MB memory \(\d+ MB free\), os \S+$/m);
    expect(text).not.toContain('topsecretvalue');
  });

  it('metrics carry active resources and available memory', async () => {
    const text = await renderMetrics({} as MayoDB, '0.1.0');
    expect(text).toContain('# TYPE mayo_process_active_resources gauge');
    expect(text).toMatch(/^mayo_process_active_resources [1-9]\d*$/m);
    expect(text).toContain('# TYPE mayo_process_available_memory_bytes gauge');
    expect(text).toMatch(/^mayo_process_available_memory_bytes [1-9]\d*$/m);
  });
});
