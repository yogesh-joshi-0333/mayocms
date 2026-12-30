import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { scheduleNextPublishJob } from '../../src/server/services/content/scheduler.js';
import {
  enqueueJob,
  JobValidationError,
  listJobs,
  processNextJob,
  registerJobHandler,
} from '../../src/server/services/jobs/job-queue.js';

describe('Jobs exactly-once (160): uniqueKey de-duplication and lease token fence', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-jobs-once-'));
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
        siteTitle: 'Jobs Once Site',
        adminUsername: 'admin',
        adminEmail: 'admin@jobs-once.test',
        adminPassword: 'Password123!',
      }),
    });
  });

  afterAll(async () => {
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

  it('the same uniqueKey enqueued twice while pending returns the one waiting job', async () => {
    const { db } = getDatabase(dbPath);
    const first = await enqueueJob(db, { type: 'once:dedupe', payload: { n: 1 }, uniqueKey: 'once:dedupe' });
    const second = await enqueueJob(db, { type: 'once:dedupe', payload: { n: 2 }, uniqueKey: 'once:dedupe' });
    expect(second.id).toBe(first.id);
    expect(first.uniqueKey).toBe('once:dedupe');
    const waiting = await listJobs(db, { type: 'once:dedupe', status: 'pending' });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.payload).toEqual({ n: 1 });

    const other = await enqueueJob(db, { type: 'once:dedupe', uniqueKey: 'once:other' });
    expect(other.id).not.toBe(first.id);
    await expect(enqueueJob(db, { type: 'once:dedupe', uniqueKey: '' })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'once:dedupe', uniqueKey: 'x'.repeat(201) })).rejects.toBeInstanceOf(
      JobValidationError
    );
    await expect(enqueueJob(db, { type: 'once:dedupe', uniqueKey: 'has space' })).rejects.toBeInstanceOf(
      JobValidationError
    );
  });

  it('concurrent enqueues with the same uniqueKey create exactly one job', async () => {
    const { db } = getDatabase(dbPath);
    const [a, b, c] = await Promise.all([
      enqueueJob(db, { type: 'once:race', uniqueKey: 'once:race' }),
      enqueueJob(db, { type: 'once:race', uniqueKey: 'once:race' }),
      enqueueJob(db, { type: 'once:race', uniqueKey: 'once:race' }),
    ]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect(await listJobs(db, { type: 'once:race' })).toHaveLength(1);
  });

  it('claiming frees the uniqueKey, so a recurring handler can queue its next run', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    let leaseSeen: string | null | undefined;
    let keySeen: string | null | undefined;
    registerJobHandler('once:recur', async (_payload, handlerDb, ctx) => {
      const row = await execGet(handlerDb.select().from(backgroundJobs).where(eq(backgroundJobs.id, ctx.jobId)));
      leaseSeen = row?.leaseToken;
      keySeen = row?.uniqueKey;
      // The handler re-queues itself while it is still running (the recurring-job pattern).
      await enqueueJob(handlerDb, {
        type: 'once:recur',
        uniqueKey: 'once:recur',
        runAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
    });
    const first = await enqueueJob(db, { type: 'once:recur', uniqueKey: 'once:recur' });
    const done = await processNextJob(db, new Date().toISOString(), { types: ['once:recur'] });
    expect(done?.id).toBe(first.id);
    expect(done?.status).toBe('completed');
    expect(done?.uniqueKey).toBeNull();
    expect(typeof leaseSeen).toBe('string');
    expect(leaseSeen).not.toBe('');
    expect(keySeen).toBeNull();

    const rows = await listJobs(db, { type: 'once:recur' });
    expect(rows).toHaveLength(2);
    const next = rows.find((j) => j.id !== first.id);
    expect(next?.status).toBe('pending');
    expect(next?.uniqueKey).toBe('once:recur');
    const doneRow = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, first.id)));
    expect(doneRow?.leaseToken).toBeNull();
  });

  it('lease fence: a re-claim with the same lockedAt but a new lease token drops the late outcome', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    let jobId = '';
    registerJobHandler('once:fenced', async () => {
      // Another worker re-claimed the job in the same millisecond (same lockedAt) and holds a new lease.
      await execRun(
        db.update(backgroundJobs).set({ leaseToken: 'other-worker-lease' }).where(eq(backgroundJobs.id, jobId))
      );
    });
    const job = await enqueueJob(db, { type: 'once:fenced' });
    jobId = job.id;
    const result = await processNextJob(db, new Date().toISOString(), { types: ['once:fenced'] });
    expect(result?.status).toBe('running'); // the late worker's completion was dropped
    expect(result?.attempts).toBe(0);
    const row = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, job.id)));
    expect(row?.leaseToken).toBe('other-worker-lease');
  });

  it('singleton scheduling cannot queue two waiting publish jobs, even concurrently', async () => {
    const { db } = getDatabase(dbPath);
    await Promise.all([scheduleNextPublishJob(db), scheduleNextPublishJob(db), scheduleNextPublishJob(db)]);
    const waiting = await listJobs(db, { type: 'post:publish-due', status: 'pending' });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.uniqueKey).toBe('post:publish-due');
  });
});
