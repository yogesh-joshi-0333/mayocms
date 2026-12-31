import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { getEnvConfig, loadEnvConfig } from '../../src/server/config/env.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 15 settings/ops12: idle-timeout + HSTS server settings, running
// jobs in the health report and site health, external-memory metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'SESSION_IDLE_TIMEOUT_HOURS', 'HSTS_MAX_AGE', 'HSTS_INCLUDE_SUBDOMAINS'] as const;

interface Group { id: string; fields: Array<{ key: string; value: string; locked: boolean }> }

describe('core r15 settings/ops12 (integration)', () => {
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
  const saveSecurity = (values: Record<string, unknown>, cookie: string | null = owner) =>
    api('/settings/server/security', cookie, 'PUT', { values });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r15-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    for (const k of ['SESSION_IDLE_TIMEOUT_HOURS', 'HSTS_MAX_AGE', 'HSTS_INCLUDE_SUBDOMAINS']) delete process.env[k];
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops12', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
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
    await saveSecurity({ SESSION_IDLE_TIMEOUT_HOURS: '0', HSTS_MAX_AGE: '15552000', HSTS_INCLUDE_SUBDOMAINS: 'true' }).catch(() => undefined);
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('idle timeout and HSTS show today\u2019s defaults, save, apply and export', async () => {
    expect((await api('/settings/server', null)).status).toBe(401);
    const listed = await api('/settings/server', owner);
    expect(listed.status).toBe(200);
    const groups = listed.data as unknown as Group[];
    expect(field(groups, 'SESSION_IDLE_TIMEOUT_HOURS')).toMatchObject({ value: '0', locked: false });
    expect(field(groups, 'HSTS_MAX_AGE')).toMatchObject({ value: '15552000', locked: false });
    expect(field(groups, 'HSTS_INCLUDE_SUBDOMAINS')).toMatchObject({ value: 'true', locked: false });

    const saved = await saveSecurity({ SESSION_IDLE_TIMEOUT_HOURS: '12', HSTS_MAX_AGE: '31536000', HSTS_INCLUDE_SUBDOMAINS: 'false' });
    expect(saved.status).toBe(200);
    const after = saved.data as unknown as Group[];
    expect(field(after, 'SESSION_IDLE_TIMEOUT_HOURS').value).toBe('12');
    expect(field(after, 'HSTS_MAX_AGE').value).toBe('31536000');
    expect(field(after, 'HSTS_INCLUDE_SUBDOMAINS').value).toBe('false');
    // Consumers read getEnvConfig(), so the saved values are in use at once.
    expect(getEnvConfig().SESSION_IDLE_TIMEOUT_HOURS).toBe(12);
    expect(getEnvConfig().HSTS_MAX_AGE).toBe(31536000);
    expect(getEnvConfig().HSTS_INCLUDE_SUBDOMAINS).toBe('false');

    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    const serverExport = (exported.data as unknown as { server: Record<string, string> }).server;
    expect(serverExport.SESSION_IDLE_TIMEOUT_HOURS).toBe('12');
    expect(serverExport.HSTS_MAX_AGE).toBe('31536000');
    expect(serverExport.HSTS_INCLUDE_SUBDOMAINS).toBe('false');
  });

  it('out-of-range idle timeout and HSTS values are refused, nothing changes', async () => {
    expect((await saveSecurity({ SESSION_IDLE_TIMEOUT_HOURS: '99999' })).status).toBe(422);
    expect((await saveSecurity({ SESSION_IDLE_TIMEOUT_HOURS: '-1' })).status).toBe(422);
    expect((await saveSecurity({ HSTS_MAX_AGE: '-1' })).status).toBe(422);
    expect((await saveSecurity({ HSTS_INCLUDE_SUBDOMAINS: 'maybe' })).status).toBe(422);
    expect(getEnvConfig().SESSION_IDLE_TIMEOUT_HOURS).toBe(12);
    expect(getEnvConfig().HSTS_MAX_AGE).toBe(31536000);
  });

  it('health report and site health count a running job', async () => {
    const { db } = getDatabase();
    const { backgroundJobs } = schemaFor(db);
    const now = new Date().toISOString();
    await execRun(db.insert(backgroundJobs).values({
      id: 'r15-running-job', type: 'r15-probe', payloadJson: '{}', status: 'running',
      runAt: now, lockedAt: now, createdAt: now, updatedAt: now,
    }));
    const health = await api('/health', owner);
    expect(health.status).toBe(200);
    expect((health.data as unknown as { jobs: Record<string, number> }).jobs.running).toBeGreaterThanOrEqual(1);
    const siteHealth = await api('/tools/site-health', owner);
    expect(siteHealth.status).toBe(200);
    const checks = (siteHealth.data as unknown as { checks: Array<{ id: string; status: string; message: string }> }).checks;
    const jobs = checks.find((c) => c.id === 'jobs')!;
    expect(jobs.status).toBe('ok');
    expect(jobs.message).toMatch(/running now/);
    const node = checks.find((c) => c.id === 'node')!;
    expect(node.status).toBe('ok');
  });

  it('metrics carry the external-memory series', async () => {
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toMatch(/^mayo_process_external_memory_bytes \d+$/m);
    expect(text).toMatch(/^mayo_process_array_buffers_bytes \d+$/m);
    expect(text).toContain('mayo_jobs{status="running"}');
  });
});
