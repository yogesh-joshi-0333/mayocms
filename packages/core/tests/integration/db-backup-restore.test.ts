import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { listAudit } from '../../src/server/services/audit/audit-log-service.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { getBackupsDir, listDatabaseBackups, pruneOldBackups } from '../../src/server/services/db/backup-service.js';
import { RESTORE_LIMITS } from '../../src/server/services/db/logical-backup.js';
import { onSqlite } from '../helpers/dialect.js';

// SQLite sites back up by copying the database file (*.db); PostgreSQL/MySQL sites get logical backups (*.json.gz).
const EXT = onSqlite ? '.db' : '.json.gz';
const extRe = onSqlite ? '\\.db$' : '\\.json\\.gz$';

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

  it('only a super-admin downloads or restores a backup (it holds every password hash and secret)', async () => {
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ username: 'siteadmin', email: 'siteadmin@backup.test', displayName: 'Site Admin', password: 'Password123!', roleId: 'admin' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'siteadmin', password: 'Password123!' }),
    });
    const siteAdmin = extractCookie(login.headers.get('set-cookie'));
    const as = (cookie: string, method: string, path: string) =>
      fetch(`${baseUrl}/api/v1/tools/backups${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: method === 'GET' ? undefined : '{}' });

    const created = await as(siteAdmin, 'POST', '');
    expect(created.status).toBe(201);
    const name = encodeURIComponent(((await created.json()) as { data: { backup: { fileName: string } } }).data.backup.fileName);
    expect((await as(siteAdmin, 'GET', '')).status).toBe(200);
    expect((await as(siteAdmin, 'GET', `/${name}/download`)).status).toBe(403);
    expect((await as(siteAdmin, 'POST', `/${name}/restore`)).status).toBe(403);
    expect((await as(adminCookie, 'GET', `/${name}/download`)).status).toBe(200);
    expect((await as(adminCookie, 'DELETE', `/${name}`)).status).toBe(200);
  });

  it('creates, lists, downloads, prunes, and restores backups safely', async () => {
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
    expect(backupName).toMatch(new RegExp(`^mayo-backup-.*${extRe}`));
    expect(created.data.backup.sizeBytes).toBeGreaterThan(0);

    // Download and verify SQLite magic header
    const dlRes = await fetch(`${baseUrl}/api/v1/tools/backups/${encodeURIComponent(backupName)}/download`, {
      headers: { Cookie: adminCookie },
    });
    expect(dlRes.status).toBe(200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    if (onSqlite) expect(dlBuf.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');
    else expect([...dlBuf.subarray(0, 2)]).toEqual([0x1f, 0x8b]); // gzip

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
    expect(restoreBody.data.safetyBackup?.fileName).toMatch(new RegExp(`^pre-restore-.*${extRe}`));

    const listPostsRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      headers: { Cookie: adminCookie },
    });
    const listPostsBody = (await listPostsRes.json()) as {
      data: { items: Array<{ slug: string }> };
    };
    const slugs = listPostsBody.data.items.map((p) => p.slug);
    expect(slugs).toContain('before-backup');
    expect(slugs).not.toContain('after-backup');

    // A request cannot ask for so few backups that older ones are deleted:
    // maxRetained under 3 is refused outright now (400), nothing is pruned.
    const pruneRes = await fetch(`${baseUrl}/api/v1/tools/backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ maxRetained: 2 }),
    });
    expect(pruneRes.status).toBe(400);
    // One more ordinary backup, so pruning to the newest two has work to do.
    await new Promise((r) => setTimeout(r, 1100)); // file names carry the second
    const extraRes = await fetch(`${baseUrl}/api/v1/tools/backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({}),
    });
    expect(extraRes.status).toBe(201);
    const listBackupsRes = await fetch(`${baseUrl}/api/v1/tools/backups`, {
      headers: { Cookie: adminCookie },
    });
    const listBackupsBody = (await listBackupsRes.json()) as {
      data: { items: Array<{ fileName: string }> };
    };
    expect(listBackupsBody.data.items.length).toBeGreaterThan(2);
    const newest = listBackupsBody.data.items[0]!.fileName;
    pruneOldBackups(getBackupsDir(), 2);
    const left = listDatabaseBackups(getBackupsDir()).map((i) => i.fileName);
    expect(left).toHaveLength(2);
    expect(left).toContain(newest);
  });

  it('rejects invalid filenames and corrupt backup files on restore/delete', async () => {
    const badPathRes = await fetch(`${baseUrl}/api/v1/tools/backups/..%2Fevil.db/restore`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(badPathRes.status).toBe(400);

    const backupsDir = getBackupsDir(tempBaseDir);
    for (const name of ['corrupt-test.db', 'corrupt-test.json.gz']) {
      writeFileSync(join(backupsDir, name), 'NOT_A_BACKUP');
      const corruptRes = await fetch(`${baseUrl}/api/v1/tools/backups/${name}/restore`, {
        method: 'POST',
        headers: { Cookie: adminCookie },
      });
      // (A .db file on PostgreSQL/MySQL is refused as the wrong engine, also 400.)
      expect(corruptRes.status, name).toBe(400);
    }
    // gzip JSON whose data no longer matches the manifest checksum.
    writeFileSync(
      join(backupsDir, 'tampered.json.gz'),
      gzipSync(JSON.stringify({ manifest: { format: 'mayo-logical-backup', formatVersion: 1, dialect: 'sqlite', schemaVersion: 1, createdAt: '', tables: {}, sha256: '0' }, data: { core: {}, runtime: {} } }))
    );
    const tampered = await fetch(`${baseUrl}/api/v1/tools/backups/tampered.json.gz/restore`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(tampered.status).toBe(400);
    expect(((await tampered.json()) as { error: { message: string } }).error.message).toMatch(/checksum/);

    // A small file that unpacks to far more than a restore accepts is refused while it is read.
    const saved = { ...RESTORE_LIMITS };
    RESTORE_LIMITS.bytes = 5_000;
    try {
      writeFileSync(join(backupsDir, 'bomb.json.gz'), gzipSync(`${'x'.repeat(200_000)}\n`));
      const bomb = await fetch(`${baseUrl}/api/v1/tools/backups/bomb.json.gz/restore`, { method: 'POST', headers: { Cookie: adminCookie } });
      expect(bomb.status).toBe(400);
      expect(((await bomb.json()) as { error: { message: string } }).error.message).toMatch(/larger than a restore accepts/);
    } finally {
      Object.assign(RESTORE_LIMITS, saved);
    }

    const delRes = await fetch(`${baseUrl}/api/v1/tools/backups/corrupt-test${EXT}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
  });

  it('supports CLI backup, backup:list and backup:restore', async () => {
    const outCreate = await runCli(['backup'], { baseDir: tempBaseDir, dbPath });
    expect(outCreate).toMatch(new RegExp(`Created backup mayo-backup-\\S*${extRe.replace('$', '')}`));
    const name = /Created backup (\S+)/.exec(outCreate)![1]!;

    const outList = await runCli(['backup:list'], { baseDir: tempBaseDir, dbPath });
    expect(outList).toContain(name);
    expect(await runCli(['backup:restore', name, '--yes'], { baseDir: tempBaseDir, dbPath })).toBe(`Restored database from ${name}`);
    expect((await listAudit(getDatabase(dbPath).db, { newest: true, limit: 1 }))[0]).toMatchObject({ action: 'backup.restored', targetId: name, actorId: null });
  });

  it('lists at most the newest 500 backups', async () => {
    const dir = getBackupsDir(tempBaseDir);
    mkdirSync(dir, { recursive: true });
    const base = Date.now() + 60_000; // newer than the real backups above, oldest dummy first
    for (let i = 0; i < 505; i++) {
      const file = join(dir, `cap-${String(i).padStart(4, '0')}.db`);
      writeFileSync(file, 'x');
      const when = new Date(base + i * 1000);
      utimesSync(file, when, when);
    }
    const res = await fetch(`${baseUrl}/api/v1/tools/backups`, { headers: { Cookie: adminCookie } });
    expect(res.status).toBe(200);
    const items = ((await res.json()) as { data: { items: Array<{ fileName: string }> } }).data.items;
    expect(items).toHaveLength(500);
    expect(items[0]?.fileName).toBe('cap-0504.db');
    expect(items.map((b) => b.fileName)).toContain('cap-0005.db');
    expect(items.map((b) => b.fileName)).not.toContain('cap-0004.db');
  });
});
