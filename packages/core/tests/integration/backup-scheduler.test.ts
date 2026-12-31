import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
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

  it('two schedulers checking at once make one backup, not two', async () => {
    // The in-process guard must be taken before the settings read: on
    // PostgreSQL/MariaDB that read is a network round trip, and a second
    // check starting inside it used to see no recent backup and back up too.
    const stopSecond = startBackupScheduler(24 * HOUR, 10, 50);
    stop = startBackupScheduler(24 * HOUR, 10, 50);
    try {
      await vi.waitFor(() => expect(listDatabaseBackups(getBackupsDir(tempBaseDir)).length).toBe(1), { timeout: 5000, interval: 50 });
      await new Promise((r) => setTimeout(r, 500));
      expect(listDatabaseBackups(getBackupsDir(tempBaseDir))).toHaveLength(1);
    } finally {
      stopSecond();
    }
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

  it('scheduled retention is GFS within the owner cap: a 40-day spread is not cut to the newest 10 days', async () => {
    const dir = getBackupsDir(tempBaseDir);
    mkdirSync(dir, { recursive: true });
    const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, '-');
    const seeded: string[] = [];
    for (let i = 1; i <= 40; i++) {
      const when = new Date(Date.now() - i * 24 * HOUR - HOUR);
      const name = `mayo-backup-${stamp(when)}-abc.db`;
      seeded.push(name);
      writeFileSync(join(dir, name), 'x');
      utimesSync(join(dir, name), when, when);
    }

    stop = startBackupScheduler(24 * HOUR, 10, 50);
    // Default owner cap is 10: GFS depth is trimmed to fit it, but the keep
    // set still spans weeks (newest-N pruning would keep only ages 0-9 days).
    await vi.waitFor(() => expect(listDatabaseBackups(dir).length).toBeLessThanOrEqual(10), { timeout: 5000, interval: 50 });
    const left = listDatabaseBackups(dir).map((b) => b.fileName);
    expect(left).toHaveLength(10);
    expect(left.some((name) => !seeded.includes(name))).toBe(true); // the new scheduled backup
    const keptSeededAgesDays = left
      .filter((name) => seeded.includes(name))
      .map((name) => (Date.now() - Date.parse(name.slice('mayo-backup-'.length, 'mayo-backup-'.length + 19).replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3') + 'Z')) / (24 * HOUR));
    expect(Math.max(...keptSeededAgesDays)).toBeGreaterThan(13);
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

  it('copies the scheduled backup to BACKUP_S3_BUCKET when one is set', async () => {
    const puts: Array<{ url: string; bytes: number }> = [];
    const s3 = createServer((req, res) => {
      let bytes = 0;
      req.on('data', (c: Buffer) => (bytes += c.length));
      req.on('end', () => {
        puts.push({ url: `${req.method} ${req.url}`, bytes });
        res.end();
      });
    });
    await new Promise<void>((resolve) => s3.listen(0, '127.0.0.1', () => resolve()));
    const port = (s3.address() as { port: number }).port;
    const keys = ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'BACKUP_S3_BUCKET'] as const;
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, { S3_ENDPOINT: `http://127.0.0.1:${port}`, S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret', BACKUP_S3_BUCKET: 'offsite' });
    loadEnvConfig(true);
    try {
      stop = startBackupScheduler(24 * HOUR, 10, 50);
      await vi.waitFor(() => expect(puts).toHaveLength(1), { timeout: 5000, interval: 50 });
      const [backup] = listDatabaseBackups(getBackupsDir(tempBaseDir));
      expect(puts[0]!.url).toBe(`PUT /offsite/mayo-backups/${backup!.fileName}`);
      expect(puts[0]!.bytes).toBe(backup!.sizeBytes);
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
      loadEnvConfig(true);
      await new Promise<void>((resolve) => s3.close(() => resolve()));
    }
  });
});
