import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { enqueueJob } from '../../src/server/services/jobs/job-queue.js';
import { setScheduledChange } from '../../src/server/services/content/content-lifecycle.js';
import { runCli } from '../../src/server/cli.js';

describe('round 7 settings/ops4 routes: retry-bulk, backup verify, site health', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r7-ops4-'));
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
        siteTitle: 'R7 Ops Site',
        adminUsername: 'admin',
        adminEmail: 'admin@r7-ops.test',
        adminPassword: 'Password123!',
      }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@r7-ops.test', password: 'Password123!' }),
    });
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(adminCookie).not.toBe('');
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

  const post = (path: string, body?: unknown, cookie = adminCookie) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body ?? {}),
    });

  it('retry-bulk requires auth, validates ids, and requeues only failed/dead', async () => {
    expect((await post('/api/v1/tools/jobs/retry-bulk', { ids: ['x'] }, '')).status).toBe(401);
    expect((await post('/api/v1/tools/jobs/retry-bulk', { ids: [] })).status).toBe(400);
    expect((await post('/api/v1/tools/jobs/retry-bulk', { ids: Array.from({ length: 101 }, (_, i) => `j${i}`) })).status).toBe(400);
    expect((await post('/api/v1/tools/jobs/retry-bulk', { ids: ['x'], extra: true })).status).toBe(400);

    const { db, sqlite } = getDatabase(dbPath);
    const failed = await enqueueJob(db, { type: 'webhook:deliver' });
    sqlite!.prepare("UPDATE background_jobs SET status='dead', attempts=5 WHERE id=?").run(failed.id);
    const res = await post('/api/v1/tools/jobs/retry-bulk', { ids: [failed.id, 'missing'] });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { retried: string[]; notFound: string[] } };
    expect(json.data.retried).toEqual([failed.id]);
    expect(json.data.notFound).toEqual(['missing']);
    const audit = sqlite!.prepare("SELECT action FROM audit_log WHERE action='jobs.retried_selected'").get() as { action: string } | undefined;
    expect(audit?.action).toBe('jobs.retried_selected');
  });

  it('backup verify passes a good backup, refuses a corrupt one, and CLI drill agrees', async () => {
    const created = await post('/api/v1/tools/backups', {});
    expect(created.status).toBe(201);
    const { data } = (await created.json()) as { data: { backup: { fileName: string } } };
    const ok = await post(`/api/v1/tools/backups/${encodeURIComponent(data.backup.fileName)}/verify`);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { data: { verified: boolean } }).data.verified).toBe(true);

    const backupsDir = join(tempBaseDir, 'data', 'backups');
    mkdirSync(backupsDir, { recursive: true });
    writeFileSync(join(backupsDir, 'mayo-backup-corrupt.db'), 'not a database');
    const bad = await post('/api/v1/tools/backups/mayo-backup-corrupt.db/verify');
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('BACKUP_CORRUPT');
    expect((await post(`/api/v1/tools/backups/${encodeURIComponent(data.backup.fileName)}/verify`, {}, '')).status).toBe(401);

    const cli = await runCli(['backup:verify', data.backup.fileName], { baseDir: tempBaseDir, dbPath });
    expect(cli).toContain('can be restored');
    await expect(runCli(['backup:verify', 'mayo-backup-corrupt.db'], { baseDir: tempBaseDir, dbPath })).rejects.toThrow();
    const audit = getDatabase(dbPath).sqlite!
      .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='backup.verified'").get() as { n: number };
    expect(audit.n).toBeGreaterThanOrEqual(2);
  });

  it('site health reports a broken scheduled change', async () => {
    const { db } = getDatabase(dbPath);
    await setScheduledChange(db, 'no-such-post', {
      at: '2027-01-05T00:00:00.000Z', title: 'Planned', requestedBy: 'u1', createdAt: new Date().toISOString(),
    });
    const res = await fetch(`${baseUrl}/api/v1/tools/site-health`, { headers: { Cookie: adminCookie } });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { checks: Array<{ id: string; status: string }> } };
    expect(json.data.checks.find((c) => c.id === 'scheduled-changes')?.status).toBe('warn');
  });
});
