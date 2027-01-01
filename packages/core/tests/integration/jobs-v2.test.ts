import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import {
  cancelJob,
  clearJobTimeouts,
  drainJobQueue,
  enqueueJob,
  getJobStats,
  JobValidationError,
  listJobs,
  processNextJob,
  purgeCompletedJobs,
  recoverStaleJobs,
  registerJobHandler,
  setJobTimeout,
} from '../../src/server/services/jobs/job-queue.js';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('Jobs v2 slice (160/161/163): timeouts, validation, stats, cancel, drain options', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-jobs-v2-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Jobs V2 Site',
        adminUsername: 'admin',
        adminEmail: 'admin@jobs-v2.test',
        adminPassword: 'Password123!',
      }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@jobs-v2.test', password: 'Password123!' }),
    });
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    clearJobTimeouts();
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('enqueue rejects invalid type, runAt, maxAttempts and unserialisable/oversized payloads', async () => {
    const { db } = getDatabase(dbPath);
    await expect(enqueueJob(db, { type: '' })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'x'.repeat(201) })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'ok:type', runAt: 'not-a-date' })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'ok:type', maxAttempts: Number.NaN })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'ok:type', maxAttempts: 10_000 })).rejects.toBeInstanceOf(JobValidationError);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(enqueueJob(db, { type: 'ok:type', payload: circular })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'ok:type', payload: { blob: 'a'.repeat(300_000) } })).rejects.toBeInstanceOf(
      JobValidationError
    );
    expect(await listJobs(db, { type: 'ok:type' })).toHaveLength(0);
  });

  it('a handler past its per-type timeout fails with JOB_TIMEOUT and its signal aborts', async () => {
    const { db } = getDatabase(dbPath);
    let aborted = false;
    let ctxSeen: { jobId?: string; attempt?: number } = {};
    registerJobHandler('v2:slow', async (_payload, _db, ctx) => {
      ctxSeen = { jobId: ctx?.jobId, attempt: ctx?.attempt };
      ctx?.signal.addEventListener('abort', () => {
        aborted = true;
      });
      await sleep(250);
    });
    setJobTimeout('v2:slow', 30);
    const job = await enqueueJob(db, { type: 'v2:slow', maxAttempts: 1 });
    const done = await processNextJob(db, new Date().toISOString(), { types: ['v2:slow'] });
    expect(done?.id).toBe(job.id);
    expect(done?.status).toBe('dead');
    expect(done?.lastError).toContain('JOB_TIMEOUT');
    expect(aborted).toBe(true);
    expect(ctxSeen).toEqual({ jobId: job.id, attempt: 1 });
    // The late handler finishing must not overwrite the timeout outcome.
    await sleep(300);
    const after = (await listJobs(db, { type: 'v2:slow' }))[0];
    expect(after?.status).toBe('dead');
    expect(after?.lastError).toContain('JOB_TIMEOUT');
    clearJobTimeouts();
  });

  it('clearing a timeout lets the same handler complete; invalid timeouts are refused', async () => {
    const { db } = getDatabase(dbPath);
    expect(() => setJobTimeout('v2:slow', 0)).toThrow(JobValidationError);
    expect(() => setJobTimeout('v2:slow', Number.POSITIVE_INFINITY)).toThrow(JobValidationError);
    setJobTimeout('v2:slow', null);
    const job = await enqueueJob(db, { type: 'v2:slow' });
    const done = await processNextJob(db, new Date().toISOString(), { types: ['v2:slow'] });
    expect(done?.id).toBe(job.id);
    expect(done?.status).toBe('completed');
  });

  it('processNextJob with a type filter only claims those types', async () => {
    const { db } = getDatabase(dbPath);
    registerJobHandler('v2:a', () => undefined);
    registerJobHandler('v2:b', () => undefined);
    const a = await enqueueJob(db, { type: 'v2:a' });
    const b = await enqueueJob(db, { type: 'v2:b' });
    const first = await processNextJob(db, new Date().toISOString(), { types: ['v2:b'] });
    expect(first?.id).toBe(b.id);
    const still = await listJobs(db, { type: 'v2:a' });
    expect(still.find((j) => j.id === a.id)?.status).toBe('pending');
    await drainJobQueue(db, 5, { types: ['v2:a'] });
  });

  it('drainJobQueue honours a bounded concurrency and still processes every job once', async () => {
    const { db } = getDatabase(dbPath);
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    registerJobHandler('v2:parallel', async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(40);
      active -= 1;
      runs += 1;
    });
    for (let i = 0; i < 6; i += 1) await enqueueJob(db, { type: 'v2:parallel', payload: { i } });
    const processed = await drainJobQueue(db, 20, { concurrency: 3, types: ['v2:parallel'] });
    expect(processed).toBe(6);
    expect(runs).toBe(6);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it('looking for interrupted jobs writes nothing when there are none (workers side by side deadlocked on MySQL)', async () => {
    const { db } = getDatabase(dbPath);
    const update = vi.spyOn(db as { update: (...args: never[]) => unknown }, 'update');
    try {
      expect(await recoverStaleJobs(db)).toEqual({ recovered: 0, dead: 0 });
      expect(update).not.toHaveBeenCalled();
    } finally {
      update.mockRestore();
    }
  });

  it('getJobStats counts every status/type and ages the oldest pending job', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    const old = await enqueueJob(db, { type: 'v2:stats', runAt: new Date(Date.now() - 3_600_000).toISOString() });
    const dead = await enqueueJob(db, { type: 'v2:stats' });
    await execRun(db.update(backgroundJobs).set({ status: 'dead' }).where(eq(backgroundJobs.id, dead.id)));
    const stats = await getJobStats(db);
    expect(stats.byStatus.pending).toBeGreaterThanOrEqual(1);
    expect(stats.byStatus.dead).toBeGreaterThanOrEqual(1);
    expect(stats.total).toBe(
      stats.byStatus.pending + stats.byStatus.running + stats.byStatus.completed + stats.byStatus.failed + stats.byStatus.dead
    );
    const row = stats.byType.find((t) => t.type === 'v2:stats');
    expect(row).toMatchObject({ total: 2, pending: 1, dead: 1 });
    expect(stats.oldestPendingAt).toBe(old.runAt);
    expect(stats.oldestPendingAgeSeconds).toBeGreaterThanOrEqual(3590);
    await cancelJob(db, old.id);
  });

  it('cancelJob only cancels pending/failed jobs', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    const pending = await enqueueJob(db, { type: 'v2:cancel' });
    expect(await cancelJob(db, pending.id)).toBe('cancelled');
    expect(await cancelJob(db, pending.id)).toBe('not_found');
    const done = await enqueueJob(db, { type: 'v2:cancel' });
    await execRun(db.update(backgroundJobs).set({ status: 'completed' }).where(eq(backgroundJobs.id, done.id)));
    expect(await cancelJob(db, done.id)).toBe('not_cancellable');
    const running = await enqueueJob(db, { type: 'v2:cancel' });
    await execRun(
      db.update(backgroundJobs).set({ status: 'running', lockedAt: new Date().toISOString() }).where(eq(backgroundJobs.id, running.id))
    );
    expect(await cancelJob(db, running.id)).toBe('running');
    await execRun(db.update(backgroundJobs).set({ status: 'dead' }).where(eq(backgroundJobs.id, running.id)));
  });

  it('purgeCompletedJobs returns how many it removed and keeps recent ones', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    const oldDone = await enqueueJob(db, { type: 'v2:purge' });
    const newDone = await enqueueJob(db, { type: 'v2:purge' });
    await execRun(
      db
        .update(backgroundJobs)
        .set({ status: 'completed', completedAt: new Date(Date.now() - 30 * 86_400_000).toISOString() })
        .where(eq(backgroundJobs.id, oldDone.id))
    );
    await execRun(
      db.update(backgroundJobs).set({ status: 'completed', completedAt: new Date().toISOString() }).where(eq(backgroundJobs.id, newDone.id))
    );
    const purged = await purgeCompletedJobs(db, new Date(Date.now() - 7 * 86_400_000).toISOString());
    expect(purged).toBeGreaterThanOrEqual(1);
    const left = await listJobs(db, { type: 'v2:purge' });
    expect(left.map((j) => j.id)).toEqual([newDone.id]);
  });

  it('stats, cancel and purge-completed routes require auth and work for an admin', async () => {
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs/stats`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs/nope/cancel`, { method: 'POST' })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs/purge-completed`, { method: 'POST' })).status).toBe(401);

    const headers = { Cookie: adminCookie };
    const statsRes = await fetch(`${baseUrl}/api/v1/tools/jobs/stats`, { headers });
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as { data: { stats: { total: number; byStatus: Record<string, number> } } };
    expect(stats.data.stats.total).toBeGreaterThan(0);
    expect(stats.data.stats.byStatus).toHaveProperty('dead');

    const { db } = getDatabase(dbPath);
    const job = await enqueueJob(db, { type: 'v2:route-cancel' });
    const cancelRes = await fetch(`${baseUrl}/api/v1/tools/jobs/${job.id}/cancel`, { method: 'POST', headers });
    expect(cancelRes.status).toBe(200);
    const again = await fetch(`${baseUrl}/api/v1/tools/jobs/${job.id}/cancel`, { method: 'POST', headers });
    expect(again.status).toBe(404);

    const bad = await fetch(`${baseUrl}/api/v1/tools/jobs/purge-completed?olderThanDays=0`, { method: 'POST', headers });
    expect(bad.status).toBe(400);
    const ok = await fetch(`${baseUrl}/api/v1/tools/jobs/purge-completed?olderThanDays=7`, { method: 'POST', headers });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { data: { purged: number } };
    expect(typeof body.data.purged).toBe('number');
  });
});
