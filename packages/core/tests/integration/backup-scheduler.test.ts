import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { getBackupsDir, listDatabaseBackups, startBackupScheduler } from '../../src/server/services/db/backup-service.js';

const HOUR = 60 * 60 * 1000;

// Scan C1: the daily backup only ran after 24 hours of uptime, so a server restarted every night never backed up.
// The scheduler now checks often and backs up when the newest backup is older than the interval.
describe('scheduled backups survive restarts (scan C1)', () => {
  let server: Server;
  let tempBaseDir: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;
  let stop: (() => void) | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-backup-sched-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Scheduler', adminUsername: 'admin', adminEmail: 'admin@sched.test', adminPassword: 'Password123!' }),
    });
    expect(res.status).toBeLessThan(300);
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    rmSync(getBackupsDir(tempBaseDir), { recursive: true, force: true });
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

  it('backs up soon after start when there is no backup yet, without waiting a whole interval', async () => {
    stop = startBackupScheduler(24 * HOUR, 10, 50);
    await vi.waitFor(() => expect(listDatabaseBackups(getBackupsDir(tempBaseDir)).length).toBe(1), { timeout: 5000, interval: 50 });
    // The fresh backup is recent, so later checks do not add more.
    await new Promise((r) => setTimeout(r, 400));
    expect(listDatabaseBackups(getBackupsDir(tempBaseDir))).toHaveLength(1);
  });

  it('backs up when the newest backup is older than the interval (server restarted yesterday)', async () => {
    const dir = getBackupsDir(tempBaseDir);
    mkdirSync(dir, { recursive: true });
    const old = join(dir, 'mayo-backup-old.db');
    writeFileSync(old, 'old');
    const yesterday = new Date(Date.now() - 25 * HOUR);
    utimesSync(old, yesterday, yesterday);

    stop = startBackupScheduler(24 * HOUR, 10, 50);
    await vi.waitFor(() => expect(listDatabaseBackups(dir).map((b) => b.fileName)).toHaveLength(2), { timeout: 5000, interval: 50 });
    await new Promise((r) => setTimeout(r, 300));
    expect(listDatabaseBackups(dir)).toHaveLength(2);
  });

  it('does not back up while the newest backup is younger than the interval', async () => {
    const dir = getBackupsDir(tempBaseDir);
    mkdirSync(dir, { recursive: true });
    const recent = join(dir, 'mayo-backup-recent.db');
    writeFileSync(recent, 'recent');
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR);
    utimesSync(recent, twoHoursAgo, twoHoursAgo);

    stop = startBackupScheduler(24 * HOUR, 10, 50);
    await new Promise((r) => setTimeout(r, 500));
    expect(readdirSync(dir)).toEqual(['mayo-backup-recent.db']);
  });
});
