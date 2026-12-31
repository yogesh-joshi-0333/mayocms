import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { backgroundJobs, siteSettings } from '../../src/server/db/schema.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { listJobs } from '../../src/server/services/jobs/job-queue.js';
import {
  completeScheduledTask,
  ensureScheduledTasks,
  listScheduledTasks,
  SCHEDULED_TASKS,
} from '../../src/server/services/jobs/scheduler-registry.js';

describe('scheduler registry (task 162): site-timezone cron, catch-up, run-now/enable', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const db = () => getDatabase(dbPath).db;
  const waiting = async (type: string) =>
    (await listJobs(db(), { type, status: 'pending', limit: 50 })).filter((j) => j.uniqueKey === type);

  beforeAll(async () => {
    prev.site = process.env.MAYO_SITE_DIR;
    prev.db = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-scheduler-registry-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();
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
        siteTitle: 'Scheduler Site',
        timezone: 'Europe/Berlin',
        adminUsername: 'admin',
        adminEmail: 'admin@scheduler.test',
        adminPassword: 'Password123!',
      }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@scheduler.test', password: 'Password123!' }),
    });
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('queues every registered task once at its site-zone wall-clock time', async () => {
    // Clear anything startup queued, then ensure at a fixed moment:
    // 2026-03-28 13:00 Berlin; trash purge is daily 02:30 Berlin and the
    // next day is the spring-forward day (02:30 does not exist).
    await execRun(db().delete(backgroundJobs));
    await execRun(db().delete(siteSettings).where(eq(siteSettings.key, 'scheduler_task:content:trash-purge')));
    const now = Date.parse('2026-03-28T12:00:00Z');
    await ensureScheduledTasks(db(), now);
    await ensureScheduledTasks(db(), now); // second start: no duplicates
    for (const def of SCHEDULED_TASKS) {
      expect(await waiting(def.id), def.id).toHaveLength(1);
    }
    const trash = (await waiting('content:trash-purge'))[0]!;
    expect(trash.runAt).toBe('2026-03-29T01:30:00.000Z'); // 03:30 CEST, once that day
    expect(trash.payload).toMatchObject({ schedulerTask: 'content:trash-purge', scheduledFor: trash.runAt });
    const listed = await listScheduledTasks(db(), now);
    expect(listed.find((t) => t.id === 'content:trash-purge')).toMatchObject({
      enabled: true,
      timeZone: 'Europe/Berlin',
      cron: '30 2 * * *',
      nextRunAt: '2026-03-29T01:30:00.000Z',
    });
  });

  it('a missed run after downtime runs once, not once per missed day', async () => {
    // Pretend the trash purge last queued for 2026-03-25 and nothing waits.
    await execRun(db().delete(backgroundJobs).where(eq(backgroundJobs.type, 'content:trash-purge')));
    const state = JSON.stringify({ enabled: true, lastScheduledFor: '2026-03-25T01:30:00.000Z', lastRunAt: null });
    await execRun(
      db().insert(siteSettings).values({ key: 'scheduler_task:content:trash-purge', value: state, isPublic: false })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: state } })
    );
    const now = Date.parse('2026-03-30T12:00:00Z'); // several occurrences missed
    await ensureScheduledTasks(db(), now);
    await ensureScheduledTasks(db(), now);
    const jobs = await waiting('content:trash-purge');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.runAt).toBe(new Date(now).toISOString()); // catch up now
    expect(jobs[0]!.payload).toMatchObject({ scheduledFor: '2026-03-30T00:30:00.000Z' }); // latest missed only
  });

  it('finishing a scheduled run queues the next occurrence; a manual run does not move it', async () => {
    const before = (await waiting('content:trash-purge'))[0]!;
    await completeScheduledTask(db(), 'content:trash-purge', { manual: true }, Date.parse('2026-03-30T12:05:00Z'));
    expect((await waiting('content:trash-purge'))[0]!.id).toBe(before.id);
    // Scheduled completion (the waiting job was claimed, so remove it first).
    await execRun(db().delete(backgroundJobs).where(eq(backgroundJobs.id, before.id)));
    await completeScheduledTask(
      db(),
      'content:trash-purge',
      { schedulerTask: 'content:trash-purge', scheduledFor: '2026-03-30T00:30:00.000Z' },
      Date.parse('2026-03-30T12:10:00Z')
    );
    const next = await waiting('content:trash-purge');
    expect(next).toHaveLength(1);
    expect(next[0]!.runAt).toBe('2026-03-31T00:30:00.000Z'); // 02:30 CEST
  });

  it('API: list, run-now, disable cancels the waiting job, enable re-queues future only', async () => {
    const headers = { Cookie: adminCookie, 'Content-Type': 'application/json', Origin: baseUrl };
    const list = await fetch(`${baseUrl}/api/v1/tools/jobs/scheduled`, { headers });
    expect(list.status).toBe(200);
    const items = (await list.json()).data.items as Array<{ id: string; enabled: boolean }>;
    expect(items.map((t) => t.id)).toEqual(SCHEDULED_TASKS.map((t) => t.id));

    const scheduledBefore = (await waiting('webhook:purge-deliveries'))[0];
    const run = await fetch(`${baseUrl}/api/v1/tools/jobs/scheduled/${encodeURIComponent('webhook:purge-deliveries')}/run`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(run.status).toBe(200);
    const manual = (await listJobs(db(), { type: 'webhook:purge-deliveries', status: 'pending', limit: 50 })).filter(
      (j) => j.uniqueKey === 'manual:webhook:purge-deliveries'
    );
    expect(manual).toHaveLength(1);
    expect((await waiting('webhook:purge-deliveries'))[0]?.id).toBe(scheduledBefore?.id);

    const off = await fetch(`${baseUrl}/api/v1/tools/jobs/scheduled/${encodeURIComponent('webhook:purge-deliveries')}/enable`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: false }),
    });
    expect(off.status).toBe(200);
    expect((await off.json()).data.task).toMatchObject({ enabled: false, nextRunAt: null });
    expect(await waiting('webhook:purge-deliveries')).toHaveLength(0);
    await ensureScheduledTasks(db()); // a restart must not resurrect a disabled task
    expect(await waiting('webhook:purge-deliveries')).toHaveLength(0);

    const on = await fetch(`${baseUrl}/api/v1/tools/jobs/scheduled/${encodeURIComponent('webhook:purge-deliveries')}/enable`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: true }),
    });
    expect(on.status).toBe(200);
    const requeued = await waiting('webhook:purge-deliveries');
    expect(requeued).toHaveLength(1);
    expect(Date.parse(requeued[0]!.runAt)).toBeGreaterThan(Date.now());

    const unknown = await fetch(`${baseUrl}/api/v1/tools/jobs/scheduled/nope%3Anothing/run`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(unknown.status).toBe(404);
    const badBody = await fetch(`${baseUrl}/api/v1/tools/jobs/scheduled/${encodeURIComponent('links:check')}/enable`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: 'yes' }),
    });
    expect(badBody.status).toBe(400);
    const anon = await fetch(`${baseUrl}/api/v1/tools/jobs/scheduled`);
    expect([401, 403]).toContain(anon.status);
  });

  it('changing the site time zone re-queues a future waiting job at the new wall-clock time', async () => {
    const now = Date.parse('2026-04-01T00:00:00Z');
    await execRun(db().delete(backgroundJobs).where(eq(backgroundJobs.type, 'content:trash-purge')));
    const state = JSON.stringify({ enabled: true, lastScheduledFor: '2026-03-31T00:30:00.000Z', lastRunAt: null });
    await execRun(
      db().insert(siteSettings).values({ key: 'scheduler_task:content:trash-purge', value: state, isPublic: false })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: state } })
    );
    await ensureScheduledTasks(db(), now);
    expect((await waiting('content:trash-purge'))[0]!.runAt).toBe('2026-04-01T00:30:00.000Z'); // 02:30 Berlin
    await execRun(db().update(siteSettings).set({ value: 'Asia/Kolkata' }).where(eq(siteSettings.key, 'timezone')));
    try {
      await ensureScheduledTasks(db(), now);
      const jobs = await waiting('content:trash-purge');
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.runAt).toBe('2026-04-01T21:00:00.000Z'); // 2026-04-02 02:30 IST
    } finally {
      await execRun(db().update(siteSettings).set({ value: 'Europe/Berlin' }).where(eq(siteSettings.key, 'timezone')));
    }
    const rows = await execAll(
      db().select({ key: siteSettings.key }).from(siteSettings)
        .where(and(eq(siteSettings.key, 'scheduler_task:content:trash-purge')))
    );
    expect(rows).toHaveLength(1);
  });

  it('the notification digest is a registry task, and disabling cancels a stray waiting job', async () => {
    // The digest used the old schedule-next chain; on the registry it must
    // be listed and queued like every other wall-clock task (daily 08:00
    // site time), or it never runs.
    expect(SCHEDULED_TASKS.find((t) => t.id === 'notifications:digest')).toMatchObject({ cron: '0 8 * * *' });
    await execRun(db().delete(backgroundJobs).where(eq(backgroundJobs.type, 'notifications:digest')));
    await execRun(db().delete(siteSettings).where(eq(siteSettings.key, 'scheduler_task:notifications:digest')));
    const now = Date.parse('2026-04-01T00:00:00Z'); // 02:00 Berlin
    await ensureScheduledTasks(db(), now);
    const queued = await waiting('notifications:digest');
    expect(queued).toHaveLength(1);
    expect(queued[0]!.runAt).toBe('2026-04-01T06:00:00.000Z'); // 08:00 CEST
    // A waiting job left behind for a disabled task must not still run:
    // ensuring the schedule cancels it.
    const off = JSON.stringify({ enabled: false, lastScheduledFor: queued[0]!.runAt, lastRunAt: null });
    await execRun(
      db().insert(siteSettings).values({ key: 'scheduler_task:notifications:digest', value: off, isPublic: false })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: off } })
    );
    await ensureScheduledTasks(db(), now);
    expect(await waiting('notifications:digest')).toHaveLength(0);
  });
});
