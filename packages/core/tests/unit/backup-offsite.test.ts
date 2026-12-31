import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvConfig, type EnvConfig } from '../../src/server/config/env.js';
import { copyBackupOffsite, DEFAULT_GFS_POLICY, getBackupDestinationHealth, MAX_OFFSITE_PENDING, pruneBackupsGfs, pruneOldBackups, retryPendingOffsiteBackups, selectGfsKeep, type BackupInfo } from '../../src/server/services/db/backup-service.js';

// R4 "backup to S3": plugins cannot read backup files, so core copies each scheduled backup to a private bucket.
function envWith(overrides: Partial<EnvConfig>): EnvConfig {
  return {
    ...loadEnvConfig(true),
    S3_ENDPOINT: 'https://s3.example.test',
    S3_REGION: 'eu-west-1',
    S3_ACCESS_KEY_ID: 'AKIDEXAMPLE',
    S3_SECRET_ACCESS_KEY: 'secret',
    S3_BUCKET: '',
    BACKUP_S3_BUCKET: '',
    BACKUP_S3_PREFIX: 'mayo-backups/',
    ...overrides,
  };
}

describe('copyBackupOffsite', () => {
  let dir: string;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('', { status: 200 });
  }) as unknown as typeof fetch;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-offsite-'));
    writeFileSync(join(dir, 'mayo-backup-1.db'), 'sqlite-bytes');
    calls.length = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('does nothing when no backup bucket is set', async () => {
    expect(await copyBackupOffsite('mayo-backup-1.db', { backupsDir: dir, env: envWith({}), fetchFn: fakeFetch })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('uploads the backup file with a signed PUT under the prefix', async () => {
    const env = envWith({ BACKUP_S3_BUCKET: 'private-backups', BACKUP_S3_PREFIX: '/site-a' });
    const key = await copyBackupOffsite('mayo-backup-1.db', { backupsDir: dir, env, fetchFn: fakeFetch });
    expect(key).toBe('site-a/mayo-backup-1.db');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://s3.example.test/private-backups/site-a/mayo-backup-1.db');
    expect(calls[0]!.init.method).toBe('PUT');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-west-1\/s3\/aws4_request/);
    expect(Buffer.from(calls[0]!.init.body as Uint8Array).toString()).toBe('sqlite-bytes');
  });

  it('puts the file at the bucket root with an empty prefix', async () => {
    const env = envWith({ BACKUP_S3_BUCKET: 'private-backups', BACKUP_S3_PREFIX: '' });
    expect(await copyBackupOffsite('mayo-backup-1.db', { backupsDir: dir, env, fetchFn: fakeFetch })).toBe('mayo-backup-1.db');
  });

  it('refuses the public media bucket', async () => {
    const env = envWith({ BACKUP_S3_BUCKET: 'media', S3_BUCKET: 'media' });
    await expect(copyBackupOffsite('mayo-backup-1.db', { backupsDir: dir, env, fetchFn: fakeFetch })).rejects.toMatchObject({ code: 'BACKUP_BUCKET_PUBLIC' });
    expect(calls).toHaveLength(0);
  });

  it('records a failed copy as pending and retries it later, local file intact', async () => {
    const env = envWith({ BACKUP_S3_BUCKET: 'private-backups' });
    const failing = (async () => new Response('denied', { status: 403 })) as unknown as typeof fetch;
    await expect(copyBackupOffsite('mayo-backup-1.db', { backupsDir: dir, env, fetchFn: failing })).rejects.toThrow(/403/);
    const health = getBackupDestinationHealth(dir, env);
    expect(health.pending).toHaveLength(1);
    expect(health.pending[0]!.fileName).toBe('mayo-backup-1.db');
    const retried = await retryPendingOffsiteBackups({ backupsDir: dir, env, fetchFn: fakeFetch, nowMs: Date.now() + 2 * 60 * 60 * 1000 });
    expect(retried).toEqual({ tried: 1, cleared: 1, pending: 0 });
    expect(getBackupDestinationHealth(dir, env).lastSuccessAt).not.toBeNull();
  });

  it('GFS keeps at most 17 of 40 daily backups, spanning the whole period', () => {
    const items: BackupInfo[] = Array.from({ length: 40 }, (_, i) => {
      const day = new Date(Date.UTC(2026, 0, 40 - i)).toISOString();
      return { fileName: `mayo-backup-${day.replace(/[:.]/g, '-')}-abc.db`, sizeBytes: 1, createdAt: day };
    });
    const keep = selectGfsKeep(items, undefined, Date.UTC(2026, 1, 10));
    expect(keep.size).toBeLessThanOrEqual(17);
    expect(keep.has(items[0]!.fileName)).toBe(true);
    expect(keep.has(items[39]!.fileName)).toBe(true); // monthly depth reaches day 40
  });

  it('GFS pruning stays within the owner retention cap, keeping the newest', () => {
    const names: string[] = [];
    for (let i = 0; i < 40; i++) {
      const day = new Date(Date.UTC(2026, 0, 40 - i)).toISOString();
      const name = `mayo-backup-${day.replace(/[:.]/g, '-')}-abc.db`;
      names.push(name);
      writeFileSync(join(dir, name), 'x');
    }
    pruneBackupsGfs(dir, DEFAULT_GFS_POLICY, Date.UTC(2026, 1, 10), 10);
    const left = readdirSync(dir).filter((n) => n.endsWith('.db'));
    expect(left.length).toBeLessThanOrEqual(10);
    expect(left).toContain(names[0]);
  });

  it('caps the pending offsite list, dropping the oldest entries', async () => {
    const env = envWith({ BACKUP_S3_BUCKET: 'private-backups' });
    const failing = (async () => new Response('denied', { status: 403 })) as unknown as typeof fetch;
    for (let i = 1; i <= MAX_OFFSITE_PENDING + 2; i++) {
      writeFileSync(join(dir, `mayo-backup-${i}.db`), 'x');
      await expect(copyBackupOffsite(`mayo-backup-${i}.db`, { backupsDir: dir, env, fetchFn: failing })).rejects.toThrow(/403/);
    }
    const pending = getBackupDestinationHealth(dir, env).pending.map((e) => e.fileName);
    expect(pending).toHaveLength(MAX_OFFSITE_PENDING);
    expect(pending).not.toContain('mayo-backup-1.db');
    expect(pending).not.toContain('mayo-backup-2.db');
    expect(pending).toContain(`mayo-backup-${MAX_OFFSITE_PENDING + 2}.db`);
  });

  it('pending offsite files do not defeat the owner retention cap', () => {
    const names: string[] = [];
    for (let i = 0; i < 20; i++) {
      const day = new Date(Date.UTC(2026, 0, 20 - i)).toISOString();
      const name = `mayo-backup-${day.replace(/[:.]/g, '-')}-abc.db`;
      names.push(name);
      writeFileSync(join(dir, name), 'x');
    }
    writeFileSync(join(dir, '.offsite-pending.json'), JSON.stringify({
      bucket: 'private-backups', lastSuccessAt: null, lastError: 'denied',
      pending: [...names].reverse().map((fileName) => ({ fileName, attempts: 1, lastError: 'denied', nextTryAt: '2026-01-21T00:00:00.000Z' })),
    }));
    pruneBackupsGfs(dir, DEFAULT_GFS_POLICY, Date.UTC(2026, 0, 21), 10);
    const left = readdirSync(dir).filter((n) => n.endsWith('.db'));
    expect(left.length).toBeLessThanOrEqual(10);
    expect(left).toContain(names[0]);
    // Pending entries for pruned files are gone, so health never claims a
    // copy is still waiting for a file that no longer exists.
    const pending = getBackupDestinationHealth(dir, envWith({})).pending.map((e) => e.fileName);
    for (const fileName of pending) expect(left).toContain(fileName);
  });

  it('plain retention pruning also stays within the cap when copies are pending', () => {
    const names: string[] = [];
    for (let i = 0; i < 8; i++) {
      const day = new Date(Date.UTC(2026, 0, 8 - i)).toISOString();
      const name = `mayo-backup-${day.replace(/[:.]/g, '-')}-abc.db`;
      names.push(name);
      writeFileSync(join(dir, name), 'x');
    }
    writeFileSync(join(dir, '.offsite-pending.json'), JSON.stringify({
      bucket: 'private-backups', lastSuccessAt: null, lastError: 'denied',
      pending: [...names].reverse().map((fileName) => ({ fileName, attempts: 1, lastError: 'denied', nextTryAt: '2026-01-09T00:00:00.000Z' })),
    }));
    pruneOldBackups(dir, 3);
    const left = readdirSync(dir).filter((n) => n.endsWith('.db'));
    expect(left).toHaveLength(3);
    expect(left).toContain(names[0]);
  });

  it('plain retention pruning never deletes the newest backup for pending copies', () => {
    rmSync(join(dir, 'mayo-backup-1.db'));
    const nameForDay = (day: number) => {
      const stamp = new Date(Date.UTC(2026, 0, day)).toISOString().replace(/[:.]/g, '-');
      return `mayo-backup-${stamp}-abc.db`;
    };
    // Three pending copies already fill the cap of 3; the just-created
    // (newest, not yet pending) backup must still survive pruning, or a
    // manual backup deletes itself and then fails with ENOENT.
    const pending = [nameForDay(5), nameForDay(6), nameForDay(7)];
    const newest = nameForDay(8);
    for (const name of [...pending, newest]) writeFileSync(join(dir, name), 'x');
    writeFileSync(join(dir, '.offsite-pending.json'), JSON.stringify({
      bucket: 'private-backups', lastSuccessAt: null, lastError: 'denied',
      pending: pending.map((fileName) => ({ fileName, attempts: 1, lastError: 'denied', nextTryAt: '2026-01-09T00:00:00.000Z' })),
    }));
    pruneOldBackups(dir, 3);
    const left = readdirSync(dir).filter((n) => n.endsWith('.db'));
    expect(left).toHaveLength(3);
    expect(left).toContain(newest);
    expect(left).toContain(nameForDay(7));
    expect(left).toContain(nameForDay(6));
    expect(left).not.toContain(nameForDay(5));
    const stillPending = getBackupDestinationHealth(dir, envWith({})).pending.map((e) => e.fileName);
    expect(stillPending).not.toContain(nameForDay(5));
  });

  it('plain retention pruning never deletes the just-created backup it is told to keep', () => {
    rmSync(join(dir, 'mayo-backup-1.db'));
    const nameForDay = (day: number) => {
      const stamp = new Date(Date.UTC(2026, 0, day)).toISOString().replace(/[:.]/g, '-');
      return `mayo-backup-${stamp}-abc.db`;
    };
    // The new file is not the newest by name stamp (clock moved back, or a
    // same-second tie), and pending copies fill the cap: it must survive.
    const pending = [nameForDay(6), nameForDay(7), nameForDay(8)];
    const justCreated = nameForDay(5);
    for (const name of [...pending, justCreated]) writeFileSync(join(dir, name), 'x');
    writeFileSync(join(dir, '.offsite-pending.json'), JSON.stringify({
      bucket: 'private-backups', lastSuccessAt: null, lastError: 'denied',
      pending: pending.map((fileName) => ({ fileName, attempts: 1, lastError: 'denied', nextTryAt: '2026-01-09T00:00:00.000Z' })),
    }));
    pruneOldBackups(dir, 2, justCreated);
    const left = readdirSync(dir).filter((n) => n.endsWith('.db'));
    expect(left).toHaveLength(2);
    expect(left).toContain(justCreated);
    expect(left).toContain(nameForDay(8));
  });

  it('GFS pruning never deletes the just-created backup it is told to keep', () => {
    rmSync(join(dir, 'mayo-backup-1.db'));
    const nameForDay = (day: number) => {
      const stamp = new Date(Date.UTC(2026, 0, day)).toISOString().replace(/[:.]/g, '-');
      return `mayo-backup-${stamp}-abc.db`;
    };
    // Clock moved back: the new file stamps older than the existing ones.
    const justCreated = nameForDay(5);
    for (const day of [5, 6, 7, 8]) writeFileSync(join(dir, nameForDay(day)), 'x');
    pruneBackupsGfs(dir, DEFAULT_GFS_POLICY, Date.UTC(2026, 0, 9), 2, justCreated);
    const left = readdirSync(dir).filter((n) => n.endsWith('.db'));
    expect(left).toHaveLength(2);
    expect(left).toContain(justCreated);
    expect(left).toContain(nameForDay(8));
  });

  it('refuses unsafe names and reports a failed upload', async () => {
    const env = envWith({ BACKUP_S3_BUCKET: 'private-backups' });
    await expect(copyBackupOffsite('../mayo.db', { backupsDir: dir, env, fetchFn: fakeFetch })).rejects.toMatchObject({ code: 'INVALID_BACKUP_NAME' });
    const failing = (async () => new Response('denied', { status: 403 })) as unknown as typeof fetch;
    await expect(copyBackupOffsite('mayo-backup-1.db', { backupsDir: dir, env, fetchFn: failing })).rejects.toThrow(/403/);
  });
});
