import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { auditLog } from '../../src/server/db/schema.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { enqueueJob } from '../../src/server/services/jobs/job-queue.js';

describe('round 9 settings/ops: ops settings, storage, backup destination, stuck jobs', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };

  const send = async (method: string, path: string, body?: unknown, withCookie = true) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(withCookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: { data?: Record<string, never>; error?: { code?: string } } = {};
    try { json = JSON.parse(text) as typeof json; } catch { /* html */ }
    return { status: res.status, text, json };
  };
  const db = () => getDatabase(join(site, 'data', 'mayo.db')).db;

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-r9-ops-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'test-secret-key-0123456789-abcdefghij-xyz';
    resetLoginRateLimits();
    publicRouteCache.configure({ maxEntries: 200, ttlMs: 600_000 });
    publicRouteCache.invalidateAll();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Ops', adminUsername: 'admin', adminEmail: 'a@e.test', adminPassword: 'Password123!',
    }, false);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie).not.toBe('');
  }, 120_000);

  afterAll(async () => {
    publicRouteCache.configure({ maxEntries: 200, ttlMs: 600_000 });
    publicRouteCache.invalidateAll();
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.secret]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('ops settings default, validate, apply to the live cache and travel in an export', async () => {
    const got = await send('GET', '/api/v1/settings');
    expect(got.json.data).toMatchObject({
      pageCacheMaxEntries: 200, pageCacheTtlMinutes: 10, backupIntervalHours: 24, backupRetentionCount: 10,
    });
    expect((await send('PATCH', '/api/v1/settings', { backupIntervalHours: 7 })).status).toBe(422);
    expect((await send('PATCH', '/api/v1/settings', { pageCacheMaxEntries: 5 })).status).toBe(422);
    expect((await send('PATCH', '/api/v1/settings', { backupRetentionCount: 2 })).status).toBe(422);

    const saved = await send('PATCH', '/api/v1/settings', {
      pageCacheMaxEntries: 50, pageCacheTtlMinutes: 30, backupIntervalHours: 6, backupRetentionCount: 5,
    });
    expect(saved.status).toBe(200);
    expect(publicRouteCache.config()).toEqual({ maxEntries: 50, ttlMs: 30 * 60_000 });
    // Signed-out readers see defaults for these private settings, never the saved values.
    const anon = await send('GET', '/api/v1/settings', undefined, false);
    expect(anon.json.data).toMatchObject({ pageCacheMaxEntries: 200, backupIntervalHours: 24 });

    const exported = await send('GET', '/api/v1/settings/export');
    expect((exported.json.data as unknown as { site: Record<string, unknown> }).site).toMatchObject({
      pageCacheMaxEntries: 50, backupIntervalHours: 6, backupRetentionCount: 5,
    });
  });

  it('storage and backup destination report counts only, behind sign-in', async () => {
    expect((await send('GET', '/api/v1/tools/storage', undefined, false)).status).toBe(401);
    const storage = await send('GET', '/api/v1/tools/storage');
    expect(storage.status).toBe(200);
    const usage = (storage.json.data as unknown as { usage: { sections: Array<{ id: string }>; totalBytes: number } }).usage;
    expect(usage.sections.map((s) => s.id)).toEqual(['uploads', 'backups', 'database', 'themes', 'plugins']);
    expect(usage.totalBytes).toBeGreaterThan(0);
    expect(storage.text).not.toContain(site);

    const dest = await send('GET', '/api/v1/tools/backups/destination');
    expect(dest.status).toBe(200);
    expect((dest.json.data as unknown as { destination: unknown }).destination).toMatchObject({
      local: { writable: true, backupCount: 0 },
      offsite: { configured: false, sameAsMediaBucket: false },
      schedule: { intervalHours: 6, retentionCount: 5, overdue: true },
    });
    expect(dest.text).not.toContain(site);

    const cliStorage = JSON.parse(await runCli(['storage', '--json'], { baseDir: site, dbPath: join(site, 'data', 'mayo.db') }));
    expect(cliStorage.usage.totalBytes).toBeGreaterThan(0);
    const cliDest = JSON.parse(await runCli(['backup:destination', '--json'], { baseDir: site, dbPath: join(site, 'data', 'mayo.db') }));
    expect(cliDest.destination.schedule.intervalHours).toBe(6);
  });

  it('stuck jobs are counted, recovered once and audited; CLI agrees', async () => {
    const job = await enqueueJob(db(), { type: 'links:check' });
    const { backgroundJobs } = schemaFor(db());
    await execRun(db().update(backgroundJobs)
      .set({ status: 'running', lockedAt: new Date(Date.now() - 60 * 60_000).toISOString(), attempts: 0, maxAttempts: 3 })
      .where(eq(backgroundJobs.id, job.id)));

    const stats = await send('GET', '/api/v1/tools/jobs/stats');
    expect((stats.json.data as unknown as { stats: { stuckRunning: number } }).stats.stuckRunning).toBe(1);

    const recovered = await send('POST', '/api/v1/tools/jobs/recover-stale', {});
    expect(recovered.status).toBe(200);
    expect(recovered.json.data).toMatchObject({ recovered: 1, dead: 0 });
    const again = await send('POST', '/api/v1/tools/jobs/recover-stale', {});
    expect(again.json.data).toMatchObject({ recovered: 0, dead: 0 });

    const rows = await execAll(db().select().from(auditLog).where(eq(auditLog.action, 'jobs.recovered_stale')));
    expect(rows.length).toBeGreaterThanOrEqual(2);

    // A stuck job with no tries left gives up through the CLI path.
    await execRun(db().insert(backgroundJobs).values({
      id: randomUUID(), type: 'links:check', payloadJson: '{}', status: 'running',
      attempts: 2, maxAttempts: 3, runAt: new Date().toISOString(),
      lockedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    }));
    const cli = JSON.parse(await runCli(['jobs:recover-stale', '--json'], { baseDir: site, dbPath: join(site, 'data', 'mayo.db') }));
    expect(cli).toEqual({ recovered: 0, dead: 1 });
  });
});
