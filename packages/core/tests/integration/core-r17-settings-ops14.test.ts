import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { getEnvConfig, loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { mediaPublicUrl } from '../../src/server/services/media/storage-provider.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 17 settings/ops14: the cloud-storage folder as a server setting
// (kept out of the storage account group, so an environment folder locks
// only itself), folder values that cannot climb out of the bucket, and
// peak-memory / CPU-split metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'S3_KEY_PREFIX', 'STORAGE_PROVIDER', 'S3_ENDPOINT', 'S3_BUCKET'] as const;

interface Group { id: string; fields: Array<{ key: string; value: string; locked: boolean }> }

describe('core r17 settings/ops14 (integration)', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let owner: string;
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  const api = async (path: string, cookie: string | null, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: { data?: never } = {};
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, text, data: json.data as never };
  };
  const field = (groups: Group[], key: string) => groups.flatMap((g) => g.fields).find((f) => f.key === key)!;
  const saveUploads = (values: Record<string, unknown>, cookie: string | null = owner) =>
    api('/settings/server/uploads', cookie, 'PUT', { values });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r17-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    for (const k of ['S3_KEY_PREFIX', 'STORAGE_PROVIDER', 'S3_ENDPOINT', 'S3_BUCKET']) delete process.env[k];
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops14', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'Password123!' }),
    });
    expect(res.status).toBe(200);
    owner = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  }, 60_000);

  afterAll(async () => {
    await saveUploads({ MAX_UPLOAD_SIZE_MB: '10', MAX_AUDIO_UPLOAD_SIZE_MB: '10', S3_KEY_PREFIX: '' }).catch(() => undefined);
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('cloud-storage folder shows empty, saves, applies at once and exports', async () => {
    expect((await api('/settings/server', null)).status).toBe(401);
    expect((await saveUploads({ S3_KEY_PREFIX: 'site-a/' }, null)).status).toBe(401);
    const listed = await api('/settings/server', owner);
    expect(listed.status).toBe(200);
    expect(field(listed.data as unknown as Group[], 'S3_KEY_PREFIX')).toMatchObject({ value: '', locked: false });

    const saved = await saveUploads({ MAX_UPLOAD_SIZE_MB: '10', MAX_AUDIO_UPLOAD_SIZE_MB: '10', S3_KEY_PREFIX: 'site-a/' });
    expect(saved.status).toBe(200);
    expect(field(saved.data as unknown as Group[], 'S3_KEY_PREFIX').value).toBe('site-a/');
    expect(getEnvConfig().S3_KEY_PREFIX).toBe('site-a/');

    // The saved folder reaches media addresses without a restart.
    process.env.STORAGE_PROVIDER = 's3';
    process.env.S3_ENDPOINT = 'https://s3.example.com';
    process.env.S3_BUCKET = 'media';
    loadEnvConfig(true);
    expect(mediaPublicUrl('pic.webp')).toBe('https://s3.example.com/media/site-a/pic.webp');
    for (const k of ['STORAGE_PROVIDER', 'S3_ENDPOINT', 'S3_BUCKET']) delete process.env[k];
    loadEnvConfig(true);

    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    expect((exported.data as unknown as { server: Record<string, string> }).server.S3_KEY_PREFIX).toBe('site-a/');

    const cleared = await saveUploads({ MAX_UPLOAD_SIZE_MB: '10', MAX_AUDIO_UPLOAD_SIZE_MB: '10', S3_KEY_PREFIX: '' });
    expect(cleared.status).toBe(200);
    expect(getEnvConfig().S3_KEY_PREFIX).toBe('');
  });

  it('folder values that climb out of the bucket are refused, nothing changes', async () => {
    expect((await saveUploads({ S3_KEY_PREFIX: '../other' })).status).toBe(422);
    expect((await saveUploads({ S3_KEY_PREFIX: 'a/../../b' })).status).toBe(422);
    expect((await saveUploads({ S3_KEY_PREFIX: 'a\\b' })).status).toBe(422);
    expect(getEnvConfig().S3_KEY_PREFIX).toBe('');
  });

  it('metrics carry peak memory and the CPU split', async () => {
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toMatch(/^mayo_process_max_resident_memory_bytes [1-9]\d*$/m);
    expect(text).toMatch(/^mayo_process_cpu_user_seconds_total [\d.]+$/m);
    expect(text).toMatch(/^mayo_process_cpu_system_seconds_total [\d.]+$/m);
  });
});
