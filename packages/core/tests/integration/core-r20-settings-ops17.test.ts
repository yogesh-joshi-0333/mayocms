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
import { maxActivePlugins, pluginFilesMaxBytes, pluginStorageMaxBytes } from '../../src/server/services/plugins/plugin-limits.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 20 settings/ops17: plugin limits and the slow-query log threshold
// as server settings, plus limit gauges in metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'MAYO_MAX_ACTIVE_PLUGINS', 'MAYO_PLUGIN_STORAGE_MAX_MB', 'MAYO_PLUGIN_FILES_MAX_MB', 'DATABASE_LOG_SLOW_MS'] as const;

interface Group { id: string; fields: Array<{ key: string; value: string; locked: boolean }> }

describe('core r20 settings/ops17 (integration)', () => {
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
  const save = (group: string, values: Record<string, unknown>, cookie: string | null = owner) =>
    api(`/settings/server/${group}`, cookie, 'PUT', { values });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r20-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    for (const k of KEYS.slice(4)) delete process.env[k];
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops17', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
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
    await save('plugins', { MAYO_MAX_ACTIVE_PLUGINS: '20', MAYO_PLUGIN_STORAGE_MAX_MB: '10', MAYO_PLUGIN_FILES_MAX_MB: '100' }).catch(() => undefined);
    await save('database', { DATABASE_LOG_SLOW_MS: '0' }).catch(() => undefined);
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('plugin limits show defaults, save, apply at once and export', async () => {
    expect((await api('/settings/server', null)).status).toBe(401);
    expect((await save('plugins', { MAYO_MAX_ACTIVE_PLUGINS: '5' }, null)).status).toBe(401);
    const listed = await api('/settings/server', owner);
    expect(listed.status).toBe(200);
    const groups = listed.data as unknown as Group[];
    expect(field(groups, 'MAYO_MAX_ACTIVE_PLUGINS')).toMatchObject({ value: '20', locked: false });
    expect(field(groups, 'MAYO_PLUGIN_STORAGE_MAX_MB')).toMatchObject({ value: '10', locked: false });
    expect(field(groups, 'MAYO_PLUGIN_FILES_MAX_MB')).toMatchObject({ value: '100', locked: false });
    expect(field(groups, 'DATABASE_LOG_SLOW_MS')).toMatchObject({ value: '0', locked: false });

    const saved = await save('plugins', { MAYO_MAX_ACTIVE_PLUGINS: '7', MAYO_PLUGIN_STORAGE_MAX_MB: '25', MAYO_PLUGIN_FILES_MAX_MB: '250' });
    expect(saved.status).toBe(200);
    expect(maxActivePlugins()).toBe(7);
    expect(pluginStorageMaxBytes()).toBe(25 * 1024 * 1024);
    expect(pluginFilesMaxBytes()).toBe(250 * 1024 * 1024);

    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    expect((exported.data as unknown as { server: Record<string, string> }).server.MAYO_MAX_ACTIVE_PLUGINS).toBe('7');
  });

  it('slow-query threshold saves and applies; bad values are refused, nothing changes', async () => {
    expect((await save('database', { DATABASE_LOG_SLOW_MS: '250' })).status).toBe(200);
    expect(getEnvConfig().DATABASE_LOG_SLOW_MS).toBe(250);
    expect((await save('database', { DATABASE_LOG_SLOW_MS: '-1' })).status).toBe(422);
    expect((await save('database', { DATABASE_LOG_SLOW_MS: 'junk' })).status).toBe(422);
    expect((await save('plugins', { MAYO_MAX_ACTIVE_PLUGINS: '0', MAYO_PLUGIN_STORAGE_MAX_MB: '25', MAYO_PLUGIN_FILES_MAX_MB: '250' })).status).toBe(422);
    expect((await save('plugins', { MAYO_MAX_ACTIVE_PLUGINS: '1001', MAYO_PLUGIN_STORAGE_MAX_MB: '25', MAYO_PLUGIN_FILES_MAX_MB: '250' })).status).toBe(422);
    expect(getEnvConfig().DATABASE_LOG_SLOW_MS).toBe(250);
    expect(maxActivePlugins()).toBe(7);
  });

  it('metrics carry the plugin limit and slow-query threshold', async () => {
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toContain('mayo_plugin_active_limit 7');
    expect(text).toContain('mayo_database_slow_query_ms 250');
    expect(text).toContain('mayo_database_up 1');
  });
});
