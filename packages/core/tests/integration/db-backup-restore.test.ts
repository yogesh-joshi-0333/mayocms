import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { getBackupsDir } from '../../src/server/services/db/backup-service.js';
import { itSqliteOnly } from '../helpers/dialect.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Feature 1: Automated Database Backup & Restoration', () => {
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

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-backup-'));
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
        siteTitle: 'Backup Test Site',
        adminUsername: 'admin',
        adminEmail: 'admin@backup.test',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@backup.test', password: 'Password123!' }),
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

  it('requires settings:manage authentication for backup endpoints', async () => {
    expect((await fetch(`${baseUrl}/api/v1/tools/backups`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/tools/backups`, { method: 'POST' })).status).toBe(401);
  });

  // SQLite only: backups are copies of the SQLite file (PostgreSQL/MySQL use their own dump tools).
  itSqliteOnly('creates, lists, downloads, prunes, and restores SQLite backups safely', async () => {
    // Create Post A before backup
    const postARes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Before Backup Post', slug: 'before-backup', status: 'published' }),
    });
    expect(postARes.status).toBe(201);

    // Create Backup 1
    const createRes = await fetch(`${baseUrl}/api/v1/tools/backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({}),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { backup: { fileName: string; sizeBytes: number } };
    };
    const backupName = created.data.backup.fileName;
    expect(backupName).toMatch(/^mayo-backup-.*\.db$/);
    expect(created.data.backup.sizeBytes).toBeGreaterThan(0);

    // Download and verify SQLite magic header
    const dlRes = await fetch(`${baseUrl}/api/v1/tools/backups/${encodeURIComponent(backupName)}/download`, {
      headers: { Cookie: adminCookie },
    });
    expect(dlRes.status).toBe(200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    expect(dlBuf.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');

    // Create Post B after backup
    const postBRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'After Backup Post', slug: 'after-backup', status: 'published' }),
    });
    expect(postBRes.status).toBe(201);

    // Restore from Backup 1 -> Post A remains, Post B is gone, safety pre-restore backup created
    const restoreRes = await fetch(`${baseUrl}/api/v1/tools/backups/${encodeURIComponent(backupName)}/restore`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as {
      data: { restoredFrom: string; safetyBackup: { fileName: string } | null };
    };
    expect(restoreBody.data.restoredFrom).toBe(backupName);
    expect(restoreBody.data.safetyBackup?.fileName).toMatch(/^pre-restore-.*\.db$/);

    const listPostsRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      headers: { Cookie: adminCookie },
    });
    const listPostsBody = (await listPostsRes.json()) as {
      data: { items: Array<{ slug: string }> };
    };
    const slugs = listPostsBody.data.items.map((p) => p.slug);
    expect(slugs).toContain('before-backup');
    expect(slugs).not.toContain('after-backup');

    // Retention pruning: create with maxRetained = 2
    const pruneRes = await fetch(`${baseUrl}/api/v1/tools/backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ maxRetained: 2 }),
    });
    expect(pruneRes.status).toBe(201);
    const listBackupsRes = await fetch(`${baseUrl}/api/v1/tools/backups`, {
      headers: { Cookie: adminCookie },
    });
    const listBackupsBody = (await listBackupsRes.json()) as {
      data: { items: Array<{ fileName: string }> };
    };
    expect(listBackupsBody.data.items.length).toBeLessThanOrEqual(2);
  });

  // SQLite only: restores a SQLite backup file.
  itSqliteOnly('rejects invalid filenames and corrupt backup files on restore/delete', async () => {
    const badPathRes = await fetch(`${baseUrl}/api/v1/tools/backups/..%2Fevil.db/restore`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(badPathRes.status).toBe(400);

    const backupsDir = getBackupsDir(tempBaseDir);
    writeFileSync(join(backupsDir, 'corrupt-test.db'), 'NOT_A_SQLITE_DB');
    const corruptRes = await fetch(`${baseUrl}/api/v1/tools/backups/corrupt-test.db/restore`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(corruptRes.status).toBe(400);

    const delRes = await fetch(`${baseUrl}/api/v1/tools/backups/corrupt-test.db`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
  });

  // SQLite only: backup:create copies the SQLite file.
  itSqliteOnly('supports CLI backup:create and backup:list', async () => {
    const outCreate = await runCli(['backup:create'], { baseDir: tempBaseDir, dbPath });
    expect(outCreate).toContain('Created backup mayo-backup-');

    const outList = await runCli(['backup:list'], { baseDir: tempBaseDir, dbPath });
    expect(outList).toContain('mayo-backup-');
  });
});
