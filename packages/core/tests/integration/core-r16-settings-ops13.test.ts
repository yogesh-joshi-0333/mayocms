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
import { createLogger } from '../../src/server/logger.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 16 settings/ops13: log level, theme-build memory and the media
// base address as server settings; a saved log level reaches loggers made
// earlier; heap-limit metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'LOG_LEVEL', 'THEME_BUILD_MEMORY_MB', 'MEDIA_BASE_URL'] as const;

interface Group { id: string; fields: Array<{ key: string; value: string; locked: boolean }> }

describe('core r16 settings/ops13 (integration)', () => {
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
  const saveOps = (values: Record<string, unknown>, cookie: string | null = owner) =>
    api('/settings/server/operations', cookie, 'PUT', { values });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r16-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    for (const k of ['LOG_LEVEL', 'THEME_BUILD_MEMORY_MB', 'MEDIA_BASE_URL']) delete process.env[k];
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops13', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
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
    await saveOps({ LOG_LEVEL: '', THEME_BUILD_MEMORY_MB: '512', MEDIA_BASE_URL: '' }).catch(() => undefined);
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('operations settings show today\u2019s defaults, save, apply at once and export', async () => {
    expect((await api('/settings/server', null)).status).toBe(401);
    expect((await saveOps({ LOG_LEVEL: 'error' }, null)).status).toBe(401);
    const listed = await api('/settings/server', owner);
    expect(listed.status).toBe(200);
    const groups = listed.data as unknown as Group[];
    expect(groups.map((g) => g.id)).toContain('operations');
    expect(field(groups, 'LOG_LEVEL')).toMatchObject({ value: '', locked: false });
    expect(field(groups, 'THEME_BUILD_MEMORY_MB')).toMatchObject({ value: '512', locked: false });
    expect(field(groups, 'MEDIA_BASE_URL')).toMatchObject({ value: '', locked: false });

    // A logger made before the save follows the saved level, child included.
    const probe = createLogger();
    const child = probe.child({ module: 'probe' });
    const automatic = probe.level;

    const saved = await saveOps({ LOG_LEVEL: 'error', THEME_BUILD_MEMORY_MB: '1024', MEDIA_BASE_URL: 'https://media.example.com' });
    expect(saved.status).toBe(200);
    const after = saved.data as unknown as Group[];
    expect(field(after, 'LOG_LEVEL').value).toBe('error');
    expect(field(after, 'THEME_BUILD_MEMORY_MB').value).toBe('1024');
    expect(field(after, 'MEDIA_BASE_URL').value).toBe('https://media.example.com');
    expect(getEnvConfig().LOG_LEVEL).toBe('error');
    expect(getEnvConfig().THEME_BUILD_MEMORY_MB).toBe(1024);
    expect(getEnvConfig().MEDIA_BASE_URL).toBe('https://media.example.com');
    expect(probe.level).toBe('error');
    expect(child.level).toBe('error');

    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    const serverExport = (exported.data as unknown as { server: Record<string, string> }).server;
    expect(serverExport.LOG_LEVEL).toBe('error');
    expect(serverExport.THEME_BUILD_MEMORY_MB).toBe('1024');
    expect(serverExport.MEDIA_BASE_URL).toBe('https://media.example.com');

    // Back to automatic: the empty value saves and the logger follows.
    const cleared = await saveOps({ LOG_LEVEL: '', THEME_BUILD_MEMORY_MB: '512', MEDIA_BASE_URL: '' });
    expect(cleared.status).toBe(200);
    expect(field(cleared.data as unknown as Group[], 'LOG_LEVEL').value).toBe('');
    expect(getEnvConfig().LOG_LEVEL).toBeUndefined();
    expect(probe.level).toBe(automatic);
    expect(child.level).toBe(automatic);
  });

  it('bad operations values are refused, nothing changes', async () => {
    expect((await saveOps({ LOG_LEVEL: 'shouty' })).status).toBe(422);
    expect((await saveOps({ THEME_BUILD_MEMORY_MB: '10' })).status).toBe(422);
    expect((await saveOps({ THEME_BUILD_MEMORY_MB: '99999' })).status).toBe(422);
    expect((await saveOps({ MEDIA_BASE_URL: 'not-an-address' })).status).toBe(422);
    expect((await saveOps({ MEDIA_BASE_URL: 'javascript:alert(1)' })).status).toBe(422);
    expect(getEnvConfig().THEME_BUILD_MEMORY_MB).toBe(512);
    expect(getEnvConfig().MEDIA_BASE_URL).toBe('');
    expect(getEnvConfig().LOG_LEVEL).toBeUndefined();
  });

  it('metrics carry the heap limit series', async () => {
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toMatch(/^mayo_process_heap_limit_bytes [1-9]\d*$/m);
    expect(text).toMatch(/^mayo_process_heap_available_bytes \d+$/m);
  });
});
