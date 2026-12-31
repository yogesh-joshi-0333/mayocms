import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 14 settings/ops11: settings-history retention setting, CLI history
// list, process CPU / heap-total / event-loop metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL'] as const;

describe('core r14 settings/ops11 (integration)', () => {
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
    let json: { data?: Record<string, never> & unknown[]; error?: { message?: string } } = {};
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, text, json };
  };
  const history = async () => {
    const r = await api('/settings/history', owner);
    expect(r.status).toBe(200);
    return r.json.data as unknown as Array<{ action: string }>;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r14-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops11', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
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
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('setting: default 20, saved value hidden from signed-out reads, bad choice refused', async () => {
    expect((await api('/settings', owner)).json.data).toMatchObject({ settingsHistoryKeep: 20 });
    expect((await api('/settings', owner, 'PATCH', { settingsHistoryKeep: 7 })).status).toBe(422);
    expect((await api('/settings', null, 'PATCH', { settingsHistoryKeep: 50 })).status).toBe(401);
    expect((await api('/settings', owner, 'PATCH', { settingsHistoryKeep: 50 })).status).toBe(200);
    expect((await api('/settings', owner)).json.data).toMatchObject({ settingsHistoryKeep: 50 });
    expect((await api('/settings', null)).json.data).toMatchObject({ settingsHistoryKeep: 20 });
    const exported = await api('/settings/export', owner);
    expect((exported.json.data as unknown as { site: Record<string, unknown> }).site.settingsHistoryKeep).toBe(50);
  });

  it('history is capped by the saved limit and lowering it prunes at once', async () => {
    for (let i = 0; i < 7; i++) {
      const r = await api('/settings/import', owner, 'POST', {
        file: { version: 1, exportedAt: new Date().toISOString(), site: { siteTitle: `Ops11 ${i}` }, server: {} },
      });
      expect(r.status).toBe(200);
    }
    expect(await history()).toHaveLength(7);
    expect((await api('/settings', owner, 'PATCH', { settingsHistoryKeep: 5 })).status).toBe(200);
    expect(await history()).toHaveLength(5);
    // An import that raises the limit keeps more from then on.
    const r = await api('/settings/import', owner, 'POST', {
      file: { version: 1, exportedAt: new Date().toISOString(), site: { settingsHistoryKeep: 50, siteTitle: 'Ops11 again' }, server: {} },
    });
    expect(r.status).toBe(200);
    expect(await history()).toHaveLength(6);
  });

  it('CLI settings:history lists entries with changed keys only, no values', async () => {
    const cli = JSON.parse(await runCli(['settings:history', '--json'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }));
    expect(cli.history).toHaveLength(6);
    expect(cli.history[0].action).toBe('import');
    expect(cli.history[0].changedKeys).toContain('siteTitle');
    expect(JSON.stringify(cli)).not.toContain('Ops11 again');
    const text = await runCli(['settings:history'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH });
    expect(text).toContain('import');
    expect(text).not.toContain('Ops11');
  });

  it('metrics carry cpu, heap-total and event-loop series', async () => {
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toMatch(/^mayo_process_cpu_seconds_total [0-9.]+$/m);
    expect(text).toMatch(/^mayo_process_heap_total_bytes [1-9][0-9]*$/m);
    expect(text).toMatch(/^mayo_event_loop_delay_mean_seconds [0-9.]+$/m);
    expect(text).toMatch(/^mayo_event_loop_delay_max_seconds [0-9.]+$/m);
    expect(text).toContain('# TYPE mayo_process_cpu_seconds_total counter');
  });
});
