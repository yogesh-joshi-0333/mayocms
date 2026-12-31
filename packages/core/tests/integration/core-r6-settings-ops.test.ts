import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { runCli } from '../../src/server/cli.js';
import { resetMaintenanceCache } from '../../src/server/middleware/maintenance.js';
import {
  clearJobHandlers,
  drainJobQueue,
  enqueueJob,
  getJobStats,
  JobValidationError,
  recoverStaleJobs,
  registerJobHandler,
} from '../../src/server/services/jobs/job-queue.js';

describe('core r6 settings/ops: jobs service, tools/settings routes, CLI', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  const db = () => getDatabase(dbPath).db;
  const api = (path: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, ...(init.headers ?? {}) },
    });
  const auditActions = async () => {
    const { auditLog } = schemaFor(db());
    return (await execAll(db().select().from(auditLog))).map((r) => r.action);
  };

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r6-ops-'));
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
        siteTitle: 'R6 Ops Site',
        adminUsername: 'admin',
        adminEmail: 'admin@r6-ops.test',
        adminPassword: 'Password123!',
      }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@r6-ops.test', password: 'Password123!' }),
    });
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    clearJobHandlers();
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true });
  });

  it('enqueue refuses a runAt more than a year ahead; drain validates its options', async () => {
    await expect(
      enqueueJob(db(), { type: 'r6:far', runAt: new Date(Date.now() + 400 * 86_400_000).toISOString() })
    ).rejects.toThrow(JobValidationError);
    await expect(drainJobQueue(db(), 0)).rejects.toThrow(JobValidationError);
    await expect(drainJobQueue(db(), 5, { concurrency: 99 })).rejects.toThrow(JobValidationError);
    await expect(drainJobQueue(db(), 5, { types: ['bad type!'] })).rejects.toThrow(JobValidationError);
  });

  it('stats separate due work from scheduled work; stale recovery reports counts', async () => {
    await enqueueJob(db(), { type: 'r6:due' });
    await enqueueJob(db(), { type: 'r6:later', runAt: new Date(Date.now() + 3_600_000).toISOString() });
    const stats = await getJobStats(db());
    expect(stats.duePending).toBeGreaterThanOrEqual(1);
    expect(stats.scheduledPending).toBeGreaterThanOrEqual(1);
    expect(stats.oldestDuePendingAt).not.toBeNull();
    expect(stats.nextScheduledAt).not.toBeNull();

    const { backgroundJobs } = schemaFor(db());
    const stale = await enqueueJob(db(), { type: 'r6:stale', maxAttempts: 1 });
    await execRun(
      db()
        .update(backgroundJobs)
        .set({ status: 'running', lockedAt: new Date(Date.now() - 3_600_000).toISOString(), uniqueKey: null })
        .where(eq(backgroundJobs.id, stale.id))
    );
    const recovered = await recoverStaleJobs(db());
    expect(recovered).toEqual({ recovered: 1, dead: 1 });
  });

  it('tools jobs routes validate filters/process body and audit actions', async () => {
    expect((await api('/api/v1/tools/jobs?limit=0')).status).toBe(400);
    expect((await api('/api/v1/tools/jobs?limit=abc')).status).toBe(400);
    expect((await api('/api/v1/tools/jobs?type=bad%20type!')).status).toBe(400);
    const listed = await api('/api/v1/tools/jobs?limit=1&type=r6:due');
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { data: { items: unknown[] } }).data.items).toHaveLength(1);

    expect((await api('/api/v1/tools/jobs/process', { method: 'POST', body: JSON.stringify({ maxJobs: 0 }) })).status).toBe(400);
    expect((await api('/api/v1/tools/jobs/process', { method: 'POST', body: JSON.stringify({ types: ['bad type!'] }) })).status).toBe(400);
    expect((await api('/api/v1/tools/jobs/process', { method: 'POST', body: JSON.stringify({ surprise: true }) })).status).toBe(400);

    let ran = 0;
    registerJobHandler('r6:due', () => {
      ran += 1;
    });
    const processed = await api('/api/v1/tools/jobs/process', {
      method: 'POST',
      body: JSON.stringify({ maxJobs: 5, types: ['r6:due'] }),
    });
    expect(processed.status).toBe(200);
    expect(ran).toBe(1);

    const dead = await enqueueJob(db(), { type: 'r6:dead' });
    const { backgroundJobs } = schemaFor(db());
    await execRun(db().update(backgroundJobs).set({ status: 'dead' }).where(eq(backgroundJobs.id, dead.id)));
    expect((await api('/api/v1/tools/jobs/purge-dead?type=bad%20type!', { method: 'POST' })).status).toBe(400);
    const purged = await api('/api/v1/tools/jobs/purge-dead?type=r6:dead', { method: 'POST' });
    expect(((await purged.json()) as { data: { purged: number } }).data.purged).toBeGreaterThanOrEqual(1);

    const actions = await auditActions();
    expect(actions).toContain('jobs.processed');
    expect(actions).toContain('jobs.purged');
  });

  it('maintenance and backup creation are audited; bad maxRetained is refused', async () => {
    expect(
      (await api('/api/v1/tools/maintenance', { method: 'PUT', body: JSON.stringify({ enabled: true, message: 'x'.repeat(301) }) })).status
    ).toBe(400);
    expect((await api('/api/v1/tools/maintenance', { method: 'PUT', body: JSON.stringify({ enabled: true, message: 'Soon' }) })).status).toBe(200);
    // Visitors are turned away, but the sign-in screen still gets the site's public name.
    resetMaintenanceCache();
    expect((await fetch(`${baseUrl}/`)).status).toBe(503);
    expect((await fetch(`${baseUrl}/api/v1/settings`)).status).toBe(200);
    expect((await api('/api/v1/tools/maintenance', { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status).toBe(200);
    resetMaintenanceCache();
    expect((await api('/api/v1/tools/backups', { method: 'POST', body: JSON.stringify({ maxRetained: 2 }) })).status).toBe(400);
    expect((await api('/api/v1/tools/backups', { method: 'POST', body: JSON.stringify({ maxRetained: 10 }) })).status).toBe(201);
    const actions = await auditActions();
    expect(actions).toContain('maintenance.updated');
    expect(actions).toContain('backup.created');
  });

  it('public settings fall back safely when stored values are corrupt; locale/telemetry changes audit', async () => {
    const { siteSettings } = schemaFor(db());
    const put = async (key: string, value: string) =>
      execRun(
        db()
          .insert(siteSettings)
          .values({ key, value, isPublic: true, updatedAt: new Date().toISOString() })
          .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: true } })
      );
    await put('posts_per_page', '-5');
    await put('timezone', 'Not/AZone');
    await put('primary_color', 'red;}</style><script>');
    await put('help_url', 'javascript:alert(1)');
    await put('form_submission_retention_days', '999999');
    const res = await fetch(`${baseUrl}/api/v1/settings`);
    const data = ((await res.json()) as { data: Record<string, unknown> }).data;
    expect(data.postsPerPage).toBe(10);
    expect(data.timezone).toBe('UTC');
    expect(data.primaryColor).toBe('#2563eb');
    expect(data.helpUrl).toBe('');
    expect(data.formSubmissionRetentionDays).toBe(3650);

    const locales = await api('/api/v1/settings/locales', {
      method: 'PUT',
      body: JSON.stringify({ defaultLocale: 'en', supportedLocales: Array.from({ length: 51 }, (_, i) => `l${i}`) }),
    });
    expect(locales.status).toBe(422);
    expect(
      (await api('/api/v1/settings/locales', { method: 'PUT', body: JSON.stringify({ defaultLocale: 'en', supportedLocales: ['en', 'gu'] }) })).status
    ).toBe(200);
    expect((await api('/api/v1/settings/telemetry', { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status).toBe(200);
    const actions = await auditActions();
    expect(actions).toContain('settings.locales_updated');
    expect(actions).toContain('settings.telemetry_updated');
  });

  it('CLI jobs and maintenance commands work without the admin', async () => {
    const opts = { baseDir: tempBaseDir, dbPath, isTTY: false };
    const stats = JSON.parse(await runCli(['jobs:stats', '--json'], opts)) as { stats: { total: number } };
    expect(stats.stats.total).toBeGreaterThan(0);
    const list = JSON.parse(await runCli(['jobs:list', '--status', 'pending', '--limit', '5', '--json'], opts)) as {
      jobs: Array<{ id: string; status: string }>;
    };
    expect(list.jobs.every((j) => j.status === 'pending')).toBe(true);
    await expect(runCli(['jobs:list', '--status', 'bogus'], opts)).rejects.toMatchObject({ exitCode: 2 });
    await expect(runCli(['jobs:run', '--type', 'plugin:unknown'], opts)).rejects.toThrow(/no handler|built-in/i);

    const job = await enqueueJob(db(), { type: 'r6:cli', runAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await runCli(['jobs:retry', job.id], opts)).toContain(job.id);
    await expect(runCli(['jobs:cancel', job.id], opts)).rejects.toMatchObject({ exitCode: 4 });
    expect(await runCli(['jobs:cancel', job.id, '--yes'], opts)).toContain('cancelled');
    await expect(runCli(['jobs:purge-dead'], opts)).rejects.toMatchObject({ exitCode: 4 });
    expect(await runCli(['jobs:purge-dead', '--yes'], opts)).toMatch(/purged/i);

    expect(await runCli(['maintenance:on', '--message', 'CLI maintenance'], opts)).toContain('on');
    const maint = JSON.parse(await runCli(['maintenance:status', '--json'], opts)) as { manual: boolean; message: string };
    expect(maint.manual).toBe(true);
    expect(maint.message).toBe('CLI maintenance');
    expect(await runCli(['maintenance:off'], opts)).toContain('off');

    const diag = JSON.parse(await runCli(['diagnostics', '--json'], opts)) as { version: string; checks: unknown[] };
    expect(diag.version).toBeTruthy();
    expect(Array.isArray(diag.checks)).toBe(true);
    const actions = await auditActions();
    expect(actions).toContain('jobs.retried');
    expect(actions).toContain('jobs.cancelled');
  });
});
