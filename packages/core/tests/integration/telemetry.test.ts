import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runWorkerCycle } from '../../src/server/services/jobs/job-queue.js';
import { getSharedState, holdsSingletonLease } from '../../src/server/services/shared/shared-state.js';
import {
  bucket,
  getTelemetryState,
  maybeSendTelemetry,
  setTelemetryEnabled,
  TELEMETRY_INTERVAL_MS,
} from '../../src/server/services/system/telemetry.js';

const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

describe('M8: opt-in anonymous telemetry', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let adminCookie: string;
  let editorCookie: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, tel: process.env.MAYO_TELEMETRY };
  const db = () => getDatabase().db;

  const setForcedOff = (off: boolean) => {
    if (off) process.env.MAYO_TELEMETRY = 'off';
    else delete process.env.MAYO_TELEMETRY;
    loadEnvConfig(true);
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-telemetry-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    setForcedOff(false);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const health = (await (await fetch(`${baseUrl}/api/v1/setup/health`)).json()) as { data: { telemetryAvailable: boolean } };
    expect(health.data.telemetryAvailable).toBe(true);

    const install = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Secret Site Title',
        adminUsername: 'admin',
        adminEmail: 'owner@secret-host.test',
        adminPassword: 'Password123!',
        telemetry: true,
      }),
    });
    expect(install.status).toBe(200);
    adminCookie = cookieOf(await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@secret-host.test', password: 'Password123!' }),
    }));
    const mk = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
      body: JSON.stringify({ username: 'editor1', email: 'ed@secret-host.test', displayName: 'Ed', password: 'Password123!', roleId: 'editor' }),
    });
    expect(mk.status).toBe(201);
    editorCookie = cookieOf(await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ed@secret-host.test', password: 'Password123!' }),
    }));
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r) => server.close(() => r()));
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_TELEMETRY', prev.tel]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true });
  });

  it('buckets counts', () => {
    expect([0, 1, 10, 11, 100, 101, 1000, 1001].map(bucket)).toEqual(['0', '1-10', '1-10', '11-100', '11-100', '101-1000', '101-1000', '1000+']);
  });

  it('setup opt-in creates a random install id; opting out deletes it; reset replaces it', async () => {
    const on = await getTelemetryState(db());
    expect(on.enabled).toBe(true);
    expect(on.installId).toMatch(/^[0-9a-f-]{36}$/);

    const reset = await setTelemetryEnabled(db(), true, { resetId: true });
    expect(reset.installId).not.toBe(on.installId);

    const off = await setTelemetryEnabled(db(), false);
    expect(off).toMatchObject({ enabled: false, installId: null });
    const send = vi.fn();
    expect(await maybeSendTelemetry(db(), { fetchImpl: send as unknown as typeof fetch })).toBe(false);
    expect(send).not.toHaveBeenCalled();
    await setTelemetryEnabled(db(), true);
  });

  it('settings API and preview need settings:manage; preview has no PII', async () => {
    expect((await fetch(`${baseUrl}/api/v1/settings/telemetry`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/settings/telemetry`, { headers: { Cookie: editorCookie } })).status).toBe(403);
    const put403 = await fetch(`${baseUrl}/api/v1/settings/telemetry`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: editorCookie, Origin: baseUrl },
      body: JSON.stringify({ enabled: false }),
    });
    expect(put403.status).toBe(403);

    const res = await fetch(`${baseUrl}/api/v1/settings/telemetry`, { headers: { Cookie: adminCookie } });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { enabled: boolean; installId: string; payload: Record<string, unknown> } };
    expect(data.enabled).toBe(true);
    expect(data.payload).toMatchObject({
      schema: 1,
      installId: data.installId,
      database: (process.env.DATABASE_CLIENT === 'postgres' || process.env.DATABASE_CLIENT === 'mysql' ? process.env.DATABASE_CLIENT : 'sqlite'),
      multiServer: false,
      os: expect.stringMatching(/^(win32|darwin|linux|other)$/),
      nodeMajor: Number(process.versions.node.split('.')[0]),
      counts: { users: '1-10', plugins: expect.any(String), models: '0', posts: expect.any(String) },
      themeType: 'default',
      features: { members: false, multilingual: false, s3: false },
    });
    expect(Object.keys(data.payload).sort()).toEqual(
      ['counts', 'database', 'features', 'installId', 'mayoVersion', 'multiServer', 'nodeMajor', 'os', 'schema', 'themeType']
    );
    const text = JSON.stringify(data.payload);
    for (const pii of ['Secret Site Title', 'secret-host', 'owner', 'admin', '127.0.0.1', 'localhost', siteDir]) {
      expect(text).not.toContain(pii);
    }

    const bad = await fetch(`${baseUrl}/api/v1/settings/telemetry`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
      body: JSON.stringify({ enabled: 'yes' }),
    });
    // Settings validation answers 422 with details naming the field (was 400).
    expect(bad.status).toBe(422);
    const badJson = (await bad.json()) as { error: { details: Array<{ path: string }> } };
    expect(badJson.error.details.map((d) => d.path)).toContain('enabled');
  });

  it('sends at most once a week, without cookies, and failures are silent', async () => {
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    const fetchImpl = send as unknown as typeof fetch;
    const t0 = Date.now();
    expect(await maybeSendTelemetry(db(), { now: t0, fetchImpl })).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://mayo.devyogesh.com/api/telemetry');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' });
    expect(new Headers(init.headers).has('cookie')).toBe(false);
    expect(JSON.parse(String(init.body))).toHaveProperty('installId');

    expect(await maybeSendTelemetry(db(), { now: t0 + TELEMETRY_INTERVAL_MS - 1000, fetchImpl })).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);

    // A failing endpoint is not retried until next week.
    const failing = vi.fn(async () => { throw new Error('ECONNREFUSED'); });
    const later = t0 + TELEMETRY_INTERVAL_MS + 1000;
    expect(await maybeSendTelemetry(db(), { now: later, fetchImpl: failing as unknown as typeof fetch })).toBe(false);
    expect(await maybeSendTelemetry(db(), { now: later + 60_000, fetchImpl: failing as unknown as typeof fetch })).toBe(false);
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('the worker sends only on the lease holder', async () => {
    await setTelemetryEnabled(db(), false);
    await setTelemetryEnabled(db(), true); // clears last-sent, so it is due now
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', send);
    try {
      // Another server holds the lease.
      await getSharedState().acquireLease('singleton', 'other-server', 60 * 60_000, Date.now() + 60_000);
      await runWorkerCycle(db(), true);
      expect(send).not.toHaveBeenCalled();

      await holdsSingletonLease(Date.now() + 2 * 60 * 60_000); // take the lease back
      await runWorkerCycle(db(), true);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('MAYO_TELEMETRY=off forces it off and hides the toggle', async () => {
    setForcedOff(true);
    try {
      const health = (await (await fetch(`${baseUrl}/api/v1/setup/health`)).json()) as { data: { telemetryAvailable: boolean } };
      expect(health.data.telemetryAvailable).toBe(false);
      const state = await getTelemetryState(db());
      expect(state).toMatchObject({ enabled: false, forcedOff: true });
      expect((await setTelemetryEnabled(db(), true)).enabled).toBe(false);
      const send = vi.fn();
      expect(await maybeSendTelemetry(db(), { now: Date.now() + 10 * TELEMETRY_INTERVAL_MS, fetchImpl: send as unknown as typeof fetch })).toBe(false);
      expect(send).not.toHaveBeenCalled();
    } finally {
      setForcedOff(false);
    }
  });
});

describe('MAYO_TELEMETRY_URL', () => {
  it('treats an empty value as the default endpoint instead of failing startup', async () => {
    const { EnvSchema } = await import('../../src/server/config/env.js');
    const parsed = EnvSchema.safeParse({ MAYO_TELEMETRY_URL: '' });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.MAYO_TELEMETRY_URL).toBe('https://mayo.devyogesh.com/api/telemetry');
  });
});
