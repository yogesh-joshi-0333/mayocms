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

// Round 18 settings/ops15: the Vercel Blob store ID as a server setting
// (outside the storage account group), choosing Blob storage with a saved
// store ID, and active-resources / available-memory metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'BLOB_STORE_ID', 'STORAGE_PROVIDER'] as const;

interface Group { id: string; fields: Array<{ key: string; value: string; locked: boolean }> }

describe('core r18 settings/ops15 (integration)', () => {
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
  const saveStorage = (values: Record<string, unknown>) =>
    api('/settings/server/storage', owner, 'PUT', { values });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r18-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    for (const k of ['BLOB_STORE_ID', 'STORAGE_PROVIDER']) delete process.env[k];
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops15', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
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
    await saveStorage({ STORAGE_PROVIDER: 'local' }).catch(() => undefined);
    await saveUploads({ MAX_UPLOAD_SIZE_MB: '10', MAX_AUDIO_UPLOAD_SIZE_MB: '10', BLOB_STORE_ID: '' }).catch(() => undefined);
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('Blob store ID shows empty, saves, lets Blob storage be chosen and exports', async () => {
    expect((await api('/settings/server', null)).status).toBe(401);
    expect((await saveUploads({ BLOB_STORE_ID: 'store_aBc123' }, null)).status).toBe(401);
    const listed = await api('/settings/server', owner);
    expect(listed.status).toBe(200);
    expect(field(listed.data as unknown as Group[], 'BLOB_STORE_ID')).toMatchObject({ value: '', locked: false });

    // Without a store ID, choosing Blob storage is still refused.
    expect((await saveStorage({ STORAGE_PROVIDER: 'vercel-blob' })).status).toBe(422);

    const saved = await saveUploads({ MAX_UPLOAD_SIZE_MB: '10', MAX_AUDIO_UPLOAD_SIZE_MB: '10', BLOB_STORE_ID: 'store_aBc123' });
    expect(saved.status).toBe(200);
    expect(field(saved.data as unknown as Group[], 'BLOB_STORE_ID').value).toBe('store_aBc123');
    expect(getEnvConfig().BLOB_STORE_ID).toBe('store_aBc123');

    // The saved ID satisfies the storage group's own check, and media
    // addresses use it without a restart.
    expect((await saveStorage({ STORAGE_PROVIDER: 'vercel-blob' })).status).toBe(200);
    expect(mediaPublicUrl('pic.webp')).toBe('https://abc123.public.blob.vercel-storage.com/pic.webp');
    expect((await saveStorage({ STORAGE_PROVIDER: 'local' })).status).toBe(200);

    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    expect((exported.data as unknown as { server: Record<string, string> }).server.BLOB_STORE_ID).toBe('store_aBc123');

    const cleared = await saveUploads({ MAX_UPLOAD_SIZE_MB: '10', MAX_AUDIO_UPLOAD_SIZE_MB: '10', BLOB_STORE_ID: '' });
    expect(cleared.status).toBe(200);
    expect(getEnvConfig().BLOB_STORE_ID).toBe('');
  });

  it('store IDs with an address in them are refused, nothing changes', async () => {
    expect((await saveUploads({ BLOB_STORE_ID: 'evil.example.com/x' })).status).toBe(422);
    expect((await saveUploads({ BLOB_STORE_ID: 'https://abc123.public.blob.vercel-storage.com' })).status).toBe(422);
    expect(getEnvConfig().BLOB_STORE_ID).toBe('');
  });

  it('metrics carry active resources and available memory', async () => {
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toMatch(/^mayo_process_active_resources [1-9]\d*$/m);
    expect(text).toMatch(/^mayo_process_available_memory_bytes [1-9]\d*$/m);
  });
});
