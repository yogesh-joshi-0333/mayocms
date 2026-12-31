import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvConfig, type EnvConfig } from '../../src/server/config/env.js';
import {
  copyBackupOffsite, getBackupDestinationHealth, listDatabaseBackups, pruneBackupsGfs,
  retryPendingOffsiteBackups, selectGfsKeep, type BackupInfo,
} from '../../src/server/services/db/backup-service.js';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { customPostTypes, menus, posts, redirects, roles, siteSettings, users } from '../../src/server/db/schema.js';
import { rewriteOriginInField, rewriteSiteOrigin } from '../../src/server/services/db/site-clone.js';

// Tasks 165/166: GFS retention, off-site pending retry + health, clone origin rewrite.
describe('backup GFS retention (165)', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mayo-gfs-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, '-');
  function makeDaily(days: number, now: Date): BackupInfo[] {
    const items: BackupInfo[] = [];
    for (let i = 0; i < days; i++) {
      const when = new Date(now.getTime() - i * 86_400_000);
      const fileName = `mayo-backup-${stamp(when)}-abc.db`;
      writeFileSync(join(dir, fileName), 'x');
      utimesSync(join(dir, fileName), when, when);
      items.push({ fileName, sizeBytes: 1, createdAt: when.toISOString() });
    }
    return items;
  }

  it('40 daily backups keep at most 18, spanning weeks and months, not only 10 days', () => {
    const now = new Date('2026-12-31T03:00:00.000Z');
    const items = makeDaily(40, now);
    const keep = selectGfsKeep(items, undefined, now);
    expect(keep.size).toBeLessThanOrEqual(18);
    expect(keep.has(items[0]!.fileName)).toBe(true); // today
    // A representative older than 3 weeks survives (monthly/weekly depth).
    expect([...keep].some((name) => name < items[21]!.fileName)).toBe(true);

    const deleted = pruneBackupsGfs(dir, undefined, now);
    expect(deleted).toBe(40 - keep.size);
    expect(listDatabaseBackups(dir)).toHaveLength(keep.size);
    expect(pruneBackupsGfs(dir, undefined, now)).toBe(0); // idempotent
  });

  it('keeps update-snapshot backups and fresh pre-restore safety backups', () => {
    const now = new Date('2026-12-31T03:00:00.000Z');
    const items = makeDaily(40, now);
    const old = items[39]!;
    const updates = join(dir, '..', `updates-${Date.now()}`, 'snap1');
    // Snapshot meta lives in data/updates next to data/backups: emulate that layout.
    const dataDir = mkdtempSync(join(tmpdir(), 'mayo-gfs-data-'));
    const backupsDir = join(dataDir, 'backups');
    mkdirSync(join(dataDir, 'updates', 'snap1'), { recursive: true });
    mkdirSync(backupsDir, { recursive: true });
    for (const item of items) writeFileSync(join(backupsDir, item.fileName), 'x');
    writeFileSync(join(dataDir, 'updates', 'snap1', 'meta.json'), JSON.stringify({ databaseBackup: old.fileName }));
    const preName = `pre-restore-${stamp(new Date(now.getTime() - 86_400_000))}-xyz.db`;
    writeFileSync(join(backupsDir, preName), 'x');
    pruneBackupsGfs(backupsDir, undefined, now);
    expect(existsSync(join(backupsDir, old.fileName))).toBe(true);
    expect(existsSync(join(backupsDir, preName))).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(join(updates, '..'), { recursive: true, force: true });
  });
});

describe('off-site pending retry and health (165)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-offsite-pending-'));
    writeFileSync(join(dir, 'mayo-backup-1.db'), 'sqlite-bytes');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const env = (): EnvConfig => ({
    ...loadEnvConfig(true),
    S3_ENDPOINT: 'https://s3.example.test', S3_REGION: 'eu-west-1',
    S3_ACCESS_KEY_ID: 'AKIDEXAMPLE', S3_SECRET_ACCESS_KEY: 'secret',
    S3_BUCKET: '', BACKUP_S3_BUCKET: 'private-backups', BACKUP_S3_PREFIX: '',
  });

  it('a failed copy is recorded pending with health, then a later retry lands and clears it', async () => {
    const failing = (async () => new Response('denied', { status: 403 })) as unknown as typeof fetch;
    await expect(copyBackupOffsite('mayo-backup-1.db', { backupsDir: dir, env: env(), fetchFn: failing })).rejects.toThrow(/403/);
    let health = getBackupDestinationHealth(dir, env());
    expect(health.configured).toBe(true);
    expect(health.bucket).toBe('private-backups');
    expect(health.pending).toHaveLength(1);
    expect(health.pending[0]).toMatchObject({ fileName: 'mayo-backup-1.db', attempts: 1 });
    expect(health.lastError).toContain('403');
    // Local file is intact and the sidecar is never listed as a backup.
    expect(listDatabaseBackups(dir).map((b) => b.fileName)).toEqual(['mayo-backup-1.db']);

    // Not due yet: no attempt. Due (clock moved past nextTryAt): lands and clears.
    const ok = (async () => new Response('', { status: 200 })) as unknown as typeof fetch;
    expect(await retryPendingOffsiteBackups({ backupsDir: dir, env: env(), fetchFn: ok })).toEqual({ tried: 0, cleared: 0, pending: 1 });
    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    expect(await retryPendingOffsiteBackups({ backupsDir: dir, env: env(), fetchFn: ok, now: later })).toEqual({ tried: 1, cleared: 1, pending: 0 });
    health = getBackupDestinationHealth(dir, env());
    expect(health.pending).toEqual([]);
    expect(health.lastSuccessAt).not.toBeNull();
    expect(health.lastError).toBeNull();
  });
});

describe('clone origin rewrite (165)', () => {
  it('rewrites whole origins only, in JSON strings and plain text', () => {
    const [json, n] = rewriteOriginInField(
      JSON.stringify([{ type: 'paragraph', text: 'See https://old.example.com/about and https://old.example.com.evil.test/x and https://other.test/' }]),
      'https://old.example.com', 'https://new.example.com',
    );
    expect(n).toBe(1);
    expect(json).toContain('https://new.example.com/about');
    expect(json).toContain('https://old.example.com.evil.test/x');
    expect(json).toContain('https://other.test/');
  });

  it('dry run counts, real run leaves no old origin in settings/content/menus/redirects', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const now = new Date().toISOString();
      await execRun(db.insert(roles).values({ id: 'super-admin', name: 'Super Admin', description: '', isSystem: true } as never));
      await execRun(db.insert(customPostTypes).values({ id: 'ct-post', slug: 'post', singularName: 'Post', pluralName: 'Posts' } as never));
      await execRun(db.insert(users).values({
        id: 'u1', username: 'admin', email: 'a@example.com', passwordHash: 'x', displayName: 'A', roleId: 'super-admin', status: 'active', createdAt: now, updatedAt: now,
      } as never));
      await execRun(db.insert(siteSettings).values({ key: 'site_url', value: 'https://old.example.com', isPublic: true, updatedAt: now }));
      await execRun(db.insert(posts).values({
        id: 'p1', postTypeSlug: 'post', title: 'Hi', slug: 'hi', status: 'published', authorId: 'u1',
        contentBlocks: JSON.stringify([{ type: 'image', src: 'https://old.example.com/uploads/a.png' }]),
        excerpt: 'From https://old.example.com/blog', ogImage: 'https://old.example.com/og.png',
        createdAt: now, updatedAt: now,
      } as never));
      await execRun(db.insert(menus).values({
        id: 'm1', name: 'Main', slug: 'main', location: 'header', updatedAt: now,
        itemsJson: JSON.stringify([{ id: 'i1', label: 'About', url: 'https://old.example.com/about' }, { id: 'i2', label: 'Ext', url: 'https://other.test/' }]),
      } as never));
      await execRun(db.insert(redirects).values({ id: 'r1', fromPath: '/old', toUrl: 'https://old.example.com/new', statusCode: 301, hits: 0, createdAt: now } as never));

      const dry = await rewriteSiteOrigin(db, 'https://old.example.com/', 'https://new.example.com', { dryRun: true });
      expect(dry.totalRows).toBe(4);
      expect(dry.tables).toMatchObject({ site_settings: 1, posts: 1, menus: 1, redirects: 1 });
      expect((await execAll(db.select().from(siteSettings)))[0]?.value).toBe('https://old.example.com');

      const done = await rewriteSiteOrigin(db, 'https://old.example.com', 'https://new.example.com');
      expect(done.totalRows).toBe(dry.totalRows);
      const all = JSON.stringify([
        await execAll(db.select().from(siteSettings)),
        await execAll(db.select().from(posts)),
        await execAll(db.select().from(menus)),
        await execAll(db.select().from(redirects)),
      ]);
      expect(all).not.toContain('old.example.com');
      expect(all).toContain('https://new.example.com/uploads/a.png');
      expect(all).toContain('https://other.test/');

      await expect(rewriteSiteOrigin(db, 'https://new.example.com', 'https://new.example.com')).rejects.toMatchObject({ code: 'INVALID_ORIGIN' });
      await expect(rewriteSiteOrigin(db, 'not a url', 'https://new.example.com')).rejects.toMatchObject({ code: 'INVALID_ORIGIN' });
      await expect(rewriteSiteOrigin(db, 'https://old.example.com/path', 'https://new.example.com')).rejects.toMatchObject({ code: 'INVALID_ORIGIN' });
    } finally {
      close();
    }
  });
});
