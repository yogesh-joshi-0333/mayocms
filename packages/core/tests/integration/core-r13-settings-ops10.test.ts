import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { backgroundJobs } from '../../src/server/db/schema.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';
import { enqueueJob, processNextJob, registerJobHandler } from '../../src/server/services/jobs/job-queue.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 13 settings/ops10: job retry settings + dead-job mail interval +
// backup-age metrics series.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL'] as const;

describe('core r13 settings/ops10 (integration)', () => {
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
    let json: { data?: Record<string, never>; error?: { message?: string } } = {};
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, text, json };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r13-'));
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
      body: JSON.stringify({ siteTitle: 'Ops10', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'Password123!' }),
    });
    expect(res.status).toBe(200);
    owner = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    registerJobHandler('r13:flaky', async () => { throw new Error('receiver down'); });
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

  it('settings: defaults, saved values hidden from signed-out reads, bad choices refused', async () => {
    const anon = await api('/settings', null);
    expect(anon.json.data).toMatchObject({
      jobDefaultMaxAttempts: 3, jobRetryBackoffCapSeconds: 60, jobDeadNoticeHours: 1,
      trashRetentionDays: 30, webhookAutoDisableAfter: 10,
    });
    expect((await api('/settings', owner, 'PATCH', { jobDefaultMaxAttempts: 5, jobRetryBackoffCapSeconds: 30, jobDeadNoticeHours: 0 })).status).toBe(200);
    expect((await api('/settings', owner)).json.data).toMatchObject({ jobDefaultMaxAttempts: 5, jobRetryBackoffCapSeconds: 30, jobDeadNoticeHours: 0 });
    expect((await api('/settings', null)).json.data).toMatchObject({ jobDefaultMaxAttempts: 3, jobRetryBackoffCapSeconds: 60, jobDeadNoticeHours: 1 });
    expect((await api('/settings', owner, 'PATCH', { jobDefaultMaxAttempts: 2 })).status).toBe(422);
    expect((await api('/settings', owner, 'PATCH', { jobRetryBackoffCapSeconds: 45 })).status).toBe(422);
    expect((await api('/settings', owner, 'PATCH', { jobDeadNoticeHours: 3 })).status).toBe(422);
    expect((await api('/settings', null, 'PATCH', { jobDefaultMaxAttempts: 5 })).status).toBe(401);
  });

  it('enqueue uses the saved default tries; an explicit caller value still wins', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const byDefault = await enqueueJob(db, { type: 'r13:flaky' });
    expect(byDefault.maxAttempts).toBe(5);
    const explicit = await enqueueJob(db, { type: 'r13:flaky', maxAttempts: 2 });
    expect(explicit.maxAttempts).toBe(2);
  });

  it('a failing job waits no longer than the saved backoff cap', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    // A job on its 6th try would wait 64s uncapped; the saved cap is 30s.
    const now = new Date().toISOString();
    await execRun(db.insert(backgroundJobs).values({
      id: 'r13-flaky-1', type: 'r13:flaky', payloadJson: '{}', status: 'pending',
      attempts: 5, maxAttempts: 10, runAt: now, createdAt: now, updatedAt: now,
    }));
    const beforeMs = Date.now();
    // Drain until our seeded job has run (earlier queued jobs may run first).
    for (let i = 0; i < 10; i += 1) {
      const rows = await execAll(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, 'r13-flaky-1')));
      if (rows[0]!.status === 'failed') break;
      await processNextJob(db);
    }
    const rows = await execAll(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, 'r13-flaky-1')));
    expect(rows[0]!.status).toBe('failed');
    const waitMs = Date.parse(rows[0]!.runAt) - beforeMs;
    expect(waitMs).toBeGreaterThan(25_000);
    expect(waitMs).toBeLessThan(35_000);
  });

  it('stats and CLI show the effective retry policy', async () => {
    const stats = await api('/tools/jobs/stats', owner);
    expect(stats.status).toBe(200);
    expect(stats.json.data).toMatchObject({
      retryPolicy: { defaultMaxAttempts: 5, backoffCapSeconds: 30, deadNoticeHours: 0 },
    });
    expect((await api('/tools/jobs/stats', null)).status).toBe(401);
    const cli = JSON.parse(await runCli(['jobs:retry-policy', '--json'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }));
    expect(cli).toMatchObject({ defaultMaxAttempts: 5, backoffCapSeconds: 30, deadNoticeHours: 0 });
    expect(Array.isArray(cli.registeredPolicies)).toBe(true);
  });

  it('metrics carry the backup-age series', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const backupsDir = join(siteDir, 'data', 'backups');
    mkdirSync(backupsDir, { recursive: true });
    const now = Date.now();
    const file = join(backupsDir, 'mayo-test.db');
    writeFileSync(file, 'x');
    utimesSync(file, new Date(now - 600_000), new Date(now - 600_000));
    const text = await renderMetrics(db, '0.1.0', now, backupsDir);
    expect(text).toContain('# TYPE mayo_backup_age_seconds gauge');
    expect(text).toContain('mayo_backup_age_seconds 600');
    const empty = await renderMetrics(db, '0.1.0', now, join(siteDir, 'data', 'no-backups'));
    expect(empty).toContain('mayo_backup_age_seconds -1');
  });
});
