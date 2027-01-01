import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { enqueueJob } from '../../src/server/services/jobs/job-queue.js';
import { runCli } from '../../src/server/cli.js';

interface ToolsJson {
  data: {
    cache: { entries: number };
    dropped: number;
    scope: string;
    items: Array<{ type: string; status: string; nextRunAt: string | null }>;
    outcome: string;
    jobId: string;
    previousRunAt: string;
    summary: { count: number; totalBytes: number };
    dryRun: boolean;
    candidates: Array<{ fileName: string }>;
    deleted: string[];
  };
}

describe('core r8 settings/ops5 routes', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let dbPath: string;
  let cookie: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as ToolsJson };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r8-ops-'));
    dbPath = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await call('POST', '/setup/install', {
      siteTitle: 'R8 Ops',
      adminUsername: 'admin',
      adminEmail: 'admin@r8.test',
      adminPassword: 'Password123!',
    }, false);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin@r8.test', password: 'Password123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('cache stats and purge (paths, all, validation, audit)', async () => {
    publicRouteCache.set('/post/hello', { html: '<p>hi</p>', statusCode: 200, contentType: 'text/html' });
    publicRouteCache.set('/post/other', { html: '<p>yo</p>', statusCode: 200, contentType: 'text/html' });
    expect((await call('GET', '/tools/cache', undefined, false)).status).toBe(401);
    const stats = await call('GET', '/tools/cache');
    expect(stats.status).toBe(200);
    expect(stats.json.data.cache.entries).toBeGreaterThanOrEqual(2);

    expect((await call('POST', '/tools/cache/purge', { paths: ['no-slash'] })).status).toBe(400);
    expect((await call('POST', '/tools/cache/purge', { paths: [] })).status).toBe(400);
    expect((await call('POST', '/tools/cache/purge', { extra: 1 })).status).toBe(400);

    const one = await call('POST', '/tools/cache/purge', { paths: ['/post/hello'] });
    expect(one.status).toBe(200);
    expect(one.json.data).toMatchObject({ dropped: 1, scope: 'paths' });
    expect(publicRouteCache.get('/post/other')).not.toBeNull();

    // Purge by Cache-Tag (task 122): the tags pages are served with must be
    // purgeable through the API, dropping only the tagged copies.
    publicRouteCache.set('/post/hello', {
      html: '<p>hi</p>', statusCode: 200, contentType: 'text/html', tags: ['page', 'post:hello', 'type:post'],
    });
    expect((await call('POST', '/tools/cache/purge', { tags: [] })).status).toBe(400);
    expect((await call('POST', '/tools/cache/purge', { tags: ['bad tag'] })).status).toBe(400);
    const byTag = await call('POST', '/tools/cache/purge', { tags: ['post:hello'] });
    expect(byTag.status).toBe(200);
    expect(byTag.json.data).toMatchObject({ dropped: 1, scope: 'tags' });
    expect(publicRouteCache.get('/post/hello')).toBeNull();
    expect(publicRouteCache.get('/post/other')).not.toBeNull();

    const all = await call('POST', '/tools/cache/purge', {});
    expect(all.json.data.scope).toBe('all');
    expect(all.json.data.cache.entries).toBe(0);

    const { db } = getDatabase(dbPath);
    const { auditLog } = schemaFor(db);
    const rows = await execAll(db.select().from(auditLog).where(eq(auditLog.action, 'cache.purged')));
    expect(rows.length).toBe(3);
  });

  it('recurring jobs: list, bring forward, queue when missing, refuse others', async () => {
    const { db } = getDatabase(dbPath);
    const { backgroundJobs } = schemaFor(db);
    // Clean slate for the allowlisted types the scheduler may have seeded.
    await execRun(db.delete(backgroundJobs).where(eq(backgroundJobs.type, 'content:trash-purge')));
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const waiting = await enqueueJob(db, { type: 'content:trash-purge', uniqueKey: 'content:trash-purge', runAt: future });

    const list = await call('GET', '/tools/jobs/recurring');
    expect(list.status).toBe(200);
    const trash = list.json.data.items.find((i) => i.type === 'content:trash-purge');
    expect(trash).toMatchObject({ status: 'pending', nextRunAt: future });

    const run = await call('POST', `/tools/jobs/recurring/${encodeURIComponent('content:trash-purge')}/run`, {});
    expect(run.status).toBe(202);
    expect(run.json.data).toMatchObject({ outcome: 'brought-forward', jobId: waiting.id, previousRunAt: future });
    const rows = await execAll(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, waiting.id)));
    expect(Date.parse(rows[0]!.runAt)).toBeLessThanOrEqual(Date.now() + 1000);
    expect(rows[0]!.uniqueKey).toBe('content:trash-purge');

    // Missing chain restarts; non-allowlisted types are refused.
    await execRun(db.delete(backgroundJobs).where(eq(backgroundJobs.type, 'webhook:purge-deliveries')));
    const queued = await call('POST', `/tools/jobs/recurring/${encodeURIComponent('webhook:purge-deliveries')}/run`, {});
    expect(queued.json.data.outcome).toBe('queued');
    expect((await call('POST', `/tools/jobs/recurring/${encodeURIComponent('webhook:deliver')}/run`, {})).status).toBe(400);

    const { auditLog } = schemaFor(db);
    const audits = await execAll(
      db.select().from(auditLog).where(and(eq(auditLog.action, 'jobs.recurring_run')))
    );
    expect(audits.length).toBe(2);
  });

  it('backup prune preview deletes nothing, apply deletes candidates only, CLI agrees', async () => {
    const backupsDir = join(siteDir, 'data', 'backups');
    mkdirSync(backupsDir, { recursive: true });
    const mk = (name: string, daysAgo: number) => {
      const p = join(backupsDir, name);
      writeFileSync(p, 'x'.repeat(20));
      const t = new Date(Date.now() - daysAgo * 86_400_000);
      utimesSync(p, t, t);
    };
    mk('mayo-backup-r8-new.db', 0);
    mk('mayo-backup-r8-old.db', 90);
    mk('pre-restore-r8.db', 90);

    const list = await call('GET', '/tools/backups');
    expect(list.json.data.summary.count).toBeGreaterThanOrEqual(3);
    expect(list.json.data.summary.totalBytes).toBeGreaterThanOrEqual(60);

    expect((await call('POST', '/tools/backups/prune', { keepCount: 0 })).status).toBe(400);
    const preview = await call('POST', '/tools/backups/prune', { keepCount: 1, olderThanDays: 30 });
    expect(preview.status).toBe(200);
    expect(preview.json.data.dryRun).toBe(true);
    expect(preview.json.data.candidates.map((c) => c.fileName)).toContain('mayo-backup-r8-old.db');
    expect(existsSync(join(backupsDir, 'mayo-backup-r8-old.db'))).toBe(true);

    const cliPreview = await runCli(['backup:prune', '--keep', '1', '--older-than-days', '30'], { baseDir: siteDir, dbPath });
    expect(cliPreview).toContain('Preview only');
    expect(existsSync(join(backupsDir, 'mayo-backup-r8-old.db'))).toBe(true);

    const applied = await call('POST', '/tools/backups/prune', { keepCount: 1, olderThanDays: 30, dryRun: false });
    expect(applied.json.data.deleted).toContain('mayo-backup-r8-old.db');
    expect(existsSync(join(backupsDir, 'mayo-backup-r8-old.db'))).toBe(false);
    expect(existsSync(join(backupsDir, 'pre-restore-r8.db'))).toBe(true);
    expect(existsSync(join(backupsDir, 'mayo-backup-r8-new.db'))).toBe(true);

    const { db } = getDatabase(dbPath);
    const { auditLog } = schemaFor(db);
    const audits = await execAll(db.select().from(auditLog).where(eq(auditLog.action, 'backup.pruned')));
    expect(audits.length).toBe(1); // preview is not audited as a deletion
  });
});
