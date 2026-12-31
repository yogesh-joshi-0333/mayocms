import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import {
  drainJobQueue,
  enqueueJob,
  listJobs,
  processNextJob,
  setJobRetryPolicy,
  clearJobRetryPolicies,
  registerJobHandler,
  startJobWorker,
  notifyDeadJob,
  resetDeadJobNotices,
} from '../../src/server/services/jobs/job-queue.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { startPostScheduler } from '../../src/server/services/content/scheduler.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Feature 2: Background Job Infrastructure', () => {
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

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-jobs-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Jobs Test Site',
        adminUsername: 'admin',
        adminEmail: 'admin@jobs.test',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@jobs.test', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('requires settings:manage auth for /api/v1/tools/jobs endpoints', async () => {
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs/process`, { method: 'POST' })).status).toBe(401);
    const bogus = await fetch(`${baseUrl}/api/v1/tools/jobs?status=bogus`, { headers: { Cookie: adminCookie } });
    expect(bogus.status).toBe(400);
    expect(((await bogus.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs?status=pending`, { headers: { Cookie: adminCookie } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs`, { headers: { Cookie: adminCookie } })).status).toBe(200);
  });

  it('processes scheduled post publishing jobs and async media variant jobs', async () => {
    const { db } = getDatabase(dbPath);
    const pastIso = new Date(Date.now() - 60_000).toISOString();

    const createPostRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Job Scheduled Post',
        slug: 'job-scheduled-post',
        status: 'scheduled',
        publishedAt: pastIso,
      }),
    });
    expect(createPostRes.status).toBe(201);
    const createdPost = (await createPostRes.json()) as { data: { post: { id: string } } };

    // Create a dummy PNG and media_assets row for async variant generation
    const uploadsDir = join(tempBaseDir, 'uploads');
    mkdirSync(uploadsDir, { recursive: true });
    const pngBuf = await sharp({
      create: { width: 120, height: 120, channels: 3, background: { r: 30, g: 120, b: 220 } },
    })
      .png()
      .toBuffer();
    const relName = 'test-async.webp';
    await sharp(pngBuf).webp().toFile(join(uploadsDir, relName));

    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: adminCookie } });
    const meBody = (await meRes.json()) as { data: { user: { id: string } } };

    const mediaId = 'media-job-1';
    await execRun(db.insert(schemaFor(db).mediaAssets)
      .values({
        id: mediaId,
        fileName: relName,
        originalName: 'test-async.png',
        mimeType: 'image/webp',
        fileSize: pngBuf.length,
        width: 120,
        height: 120,
        variantsJson: JSON.stringify({}),
        uploadedBy: meBody.data.user.id,
        createdAt: new Date().toISOString(),
      }));

    await enqueueJob(db, { type: 'post:publish-due', payload: {} });
    await enqueueJob(db, { type: 'media:generate-variants', payload: { mediaId, uploadsDir } });

    const procRes = await fetch(`${baseUrl}/api/v1/tools/jobs/process`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(procRes.status).toBe(200);
    const procBody = (await procRes.json()) as { data: { processed: number } };
    // Two enqueued here plus the recurring publish job seeded by the install.
    expect(procBody.data.processed).toBe(3);

    const { posts, mediaAssets } = schemaFor(db);
    const postRow = await execGet(db.select().from(posts).where(eq(posts.id, createdPost.data.post.id)));
    expect(postRow?.status).toBe('published');

    const mediaRow = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, mediaId)));
    const variants = JSON.parse(mediaRow!.variantsJson) as { thumbnail?: string; medium?: string; large?: string };
    expect(variants.thumbnail).toBe('/uploads/test-async-thumb.webp');
    expect(existsSync(join(uploadsDir, 'test-async-thumb.webp'))).toBe(true);
    expect(existsSync(join(uploadsDir, 'test-async-med.webp'))).toBe(true);
    expect(existsSync(join(uploadsDir, 'test-async-large.webp'))).toBe(true);
  });

  it('transitions failing jobs through failed -> dead and supports manual retry via API', async () => {
    const { db } = getDatabase(dbPath);
    let shouldFail = true;
    registerJobHandler('test:flaky', () => {
      if (shouldFail) throw new Error('Simulated transient failure');
    });

    const job = await enqueueJob(db, { type: 'test:flaky', payload: { n: 1 }, maxAttempts: 2 });

    // Attempt 1 -> failed
    const first = await processNextJob(db);
    expect(first?.id).toBe(job.id);
    expect(first?.status).toBe('failed');
    expect(first?.attempts).toBe(1);
    expect(first?.lastError).toContain('Simulated transient failure');

    // Force runAt to now so Attempt 2 runs immediately -> dead
    const futureNow = new Date(Date.now() + 120_000).toISOString();
    const second = await processNextJob(db, futureNow);
    expect(second?.status).toBe('dead');
    expect(second?.attempts).toBe(2);

    // Retry via API -> pending, then succeed
    shouldFail = false;
    const retryRes = await fetch(`${baseUrl}/api/v1/tools/jobs/${job.id}/retry`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(retryRes.status).toBe(200);

    const drained = await drainJobQueue(db);
    expect(drained).toBe(1);

    const jobsList = await listJobs(db, { type: 'test:flaky' });
    expect(jobsList[0]?.status).toBe('completed');
  });

  it('B10: startPostScheduler schedules a recurring post:publish-due job that publishes due posts', async () => {
    const { db } = getDatabase(dbPath);
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const res = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Recurring Queue Post',
        slug: 'recurring-queue-post',
        status: 'scheduled',
        publishedAt: pastIso,
        contentBlocks: [],
      }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { data: { post: { id: string } } };

    const stop = startPostScheduler(60_000);
    await new Promise((r) => setTimeout(r, 50));
    stop();

    const processed = await drainJobQueue(db);
    expect(processed).toBeGreaterThanOrEqual(1);

    const { posts } = schemaFor(db);
    const postRow = await execGet(db.select().from(posts).where(eq(posts.id, created.data.post.id)));
    expect(postRow?.status).toBe('published');

    // Next recurring job should be queued as pending for the future
    const pendingJobs = await listJobs(db, { type: 'post:publish-due', status: 'pending' });
    expect(pendingJobs.length).toBe(1);
  });
  it('C3: a job left running when the server stopped is retried after the stale timeout', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    const ran: string[] = [];
    registerJobHandler('test:stuck', (payload) => {
      ran.push((payload as { name: string }).name);
    });
    const longAgo = new Date(Date.now() - 20 * 60_000).toISOString();
    const justNow = new Date(Date.now() - 30_000).toISOString();
    const stale = await enqueueJob(db, { type: 'test:stuck', payload: { name: 'stale' } });
    const exhausted = await enqueueJob(db, { type: 'test:stuck', payload: { name: 'exhausted' } });
    const busy = await enqueueJob(db, { type: 'test:stuck', payload: { name: 'busy' } });
    await execRun(db.update(backgroundJobs).set({ status: 'running', lockedAt: longAgo }).where(eq(backgroundJobs.id, stale.id)));
    await execRun(db.update(backgroundJobs).set({ status: 'running', lockedAt: longAgo, attempts: 2 }).where(eq(backgroundJobs.id, exhausted.id)));
    await execRun(db.update(backgroundJobs).set({ status: 'running', lockedAt: justNow }).where(eq(backgroundJobs.id, busy.id)));

    await drainJobQueue(db);

    expect(ran).toEqual(['stale']);
    const byId = new Map((await listJobs(db, { type: 'test:stuck' })).map((j) => [j.id, j]));
    expect(byId.get(stale.id)?.status).toBe('completed');
    expect(byId.get(stale.id)?.attempts).toBe(2); // the interrupted run counts
    expect(byId.get(exhausted.id)?.status).toBe('dead');
    expect(byId.get(exhausted.id)?.attempts).toBe(3);
    expect(byId.get(exhausted.id)?.lastError).toMatch(/stopped/i);
    expect(byId.get(busy.id)?.status).toBe('running');
  });
  it('a job that is running now cannot be started again by "retry"', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    const job = await enqueueJob(db, { type: 'test:running-retry', payload: {} });
    await execRun(db.update(backgroundJobs).set({ status: 'running', lockedAt: new Date().toISOString() }).where(eq(backgroundJobs.id, job.id)));
    const res = await fetch(`${baseUrl}/api/v1/tools/jobs/${job.id}/retry`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(res.status).toBe(409);
    const after = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, job.id)));
    expect(after?.status).toBe('running');
  });
  it('lease fence: a worker that lost its claim cannot overwrite the new outcome', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    let jobId = '';
    registerJobHandler('test:fenced', async () => {
      // While this (slow) worker runs, the job is reclaimed elsewhere and finished.
      await execRun(db.update(backgroundJobs).set({ status: 'completed', lockedAt: null, lastError: 'other-worker' }).where(eq(backgroundJobs.id, jobId)));
    });
    const job = await enqueueJob(db, { type: 'test:fenced' });
    jobId = job.id;
    await drainJobQueue(db);
    const row = (await listJobs(db, { type: 'test:fenced' }))[0];
    expect(row?.status).toBe('completed');
    expect(row?.attempts).toBe(0); // the late worker's write was dropped
  });
  it('stopping the worker waits for the running job and claims no further jobs', async () => {
    const { db } = getDatabase(dbPath);
    let finished = false;
    registerJobHandler('test:slow', async () => {
      await new Promise((r) => setTimeout(r, 700));
      finished = true;
    });
    const first = await enqueueJob(db, { type: 'test:slow' });
    const second = await enqueueJob(db, { type: 'test:slow' });
    const stop = startJobWorker(20);
    for (let i = 0; i < 100; i++) {
      const j = (await listJobs(db, { type: 'test:slow' })).find((x) => x.id === first.id);
      if (j?.status === 'running') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await stop(5_000);
    expect(finished).toBe(true);
    const byId = new Map((await listJobs(db, { type: 'test:slow' })).map((j) => [j.id, j]));
    expect(byId.get(first.id)?.status).toBe('completed');
    expect(byId.get(second.id)?.status).toBe('pending');
  });

  it('per-type retry policy sets the delay, and payload secrets are redacted in the API', async () => {
    const { db } = getDatabase(dbPath);
    registerJobHandler('test:policy', () => { throw new Error('nope'); });
    setJobRetryPolicy('test:policy', [5 * 60_000, 3_600_000]);
    const job = await enqueueJob(db, { type: 'test:policy', payload: { apiKey: 'sk-123', nested: { password: 'x', ok: 1 } }, maxAttempts: 3 });
    expect(JSON.stringify(job.payload)).not.toContain('sk-123');
    let failed = await processNextJob(db);
    for (let i = 0; i < 20 && failed?.id !== job.id; i++) failed = await processNextJob(db);
    const delay = Date.parse(failed!.runAt) - Date.now();
    expect(delay).toBeGreaterThan(4 * 60_000);
    expect(delay).toBeLessThanOrEqual(5 * 60_000);
    clearJobRetryPolicies();
    const res = await fetch(`${baseUrl}/api/v1/tools/jobs?type=test:policy`, { headers: { Cookie: adminCookie } });
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('sk-123');
    expect(JSON.stringify(body)).toContain('[redacted]');
  });

  it('cancel/delete and purge-dead endpoints', async () => {
    const { db } = getDatabase(dbPath);
    registerJobHandler('test:die', () => { throw new Error('x'); });
    const pending = await enqueueJob(db, { type: 'test:cancel', runAt: new Date(Date.now() + 3_600_000).toISOString() });
    const del = await fetch(`${baseUrl}/api/v1/tools/jobs/${pending.id}`, { method: 'DELETE', headers: { Cookie: adminCookie } });
    expect(del.status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs/${pending.id}`, { method: 'DELETE', headers: { Cookie: adminCookie } })).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/v1/tools/jobs/${pending.id}`, { method: 'DELETE' })).status).toBe(401);

    const dying = await enqueueJob(db, { type: 'test:die', maxAttempts: 1 });
    let r = await processNextJob(db);
    for (let i = 0; i < 20 && r?.id !== dying.id; i++) r = await processNextJob(db);
    expect((await listJobs(db, { type: 'test:die', status: 'dead' })).length).toBe(1);
    const purge = await fetch(`${baseUrl}/api/v1/tools/jobs/purge-dead?type=test:die`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect((await purge.json()).data.purged).toBe(1);
    expect((await listJobs(db, { type: 'test:die' })).length).toBe(0);
  });

  it('emails super-admins once per hour per type when a job dies, without the payload', async () => {
    const { db } = getDatabase(dbPath);
    const sent: MailMessage[] = [];
    setMailTransport(async (m) => { sent.push(m); });
    resetDeadJobNotices();
    try {
      expect(await notifyDeadJob(db, 'test:notice', 3, 'boom')).toBe(true);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent[0]!.subject).toContain('test:notice');
      expect(sent[0]!.text).toContain('boom');
      const n = sent.length;
      expect(await notifyDeadJob(db, 'test:notice', 3, 'boom')).toBe(false);
      expect(sent.length).toBe(n);
    } finally {
      setMailTransport(null);
      resetDeadJobNotices();
    }
    // No mail configured: the bell row is still created (tasks 79/80), only email is skipped.
    expect(await notifyDeadJob(db, 'test:notice', 3, 'boom')).toBe(true);
  });
});
