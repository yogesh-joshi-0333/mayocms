import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { enqueueJob, retryJobsByIds } from '../../src/server/services/jobs/job-queue.js';
import {
  cleanupScheduledChanges,
  getScheduledChange,
  scheduledChangeHealth,
  setScheduledChange,
} from '../../src/server/services/content/content-lifecycle.js';
import { evaluateSiteHealth, type SiteHealthInput } from '../../src/server/services/system/site-health.js';
import { onSqlite } from '../helpers/dialect.js';

const NOW = '2026-12-31T00:00:00.000Z';
const change = (at: string) => ({ at, title: 'Planned', requestedBy: 'u1', createdAt: '2026-12-01T00:00:00.000Z' });

describe.skipIf(!onSqlite)('round 7 settings/ops4: selected bulk retry + scheduled-change retention', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r7-ops4-'));
    mkdirSync(join(dir, 'backups'), { recursive: true });
    closeDatabase();
  });
  afterEach(() => {
    closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  });

  function freshDb() {
    const conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db);
    return conn;
  }

  it('retryJobsByIds requeues only failed/dead, dedupes, and reports skipped/missing', async () => {
    const conn = freshDb();
    const raw = requireSqlite(conn);
    const failed = await enqueueJob(conn.db, { type: 'webhook:deliver' });
    const dead = await enqueueJob(conn.db, { type: 'webhook:deliver' });
    const running = await enqueueJob(conn.db, { type: 'webhook:deliver' });
    const done = await enqueueJob(conn.db, { type: 'webhook:deliver' });
    raw.prepare("UPDATE background_jobs SET status='failed', attempts=2, last_error='boom' WHERE id=?").run(failed.id);
    raw.prepare("UPDATE background_jobs SET status='dead', attempts=5, last_error='boom' WHERE id=?").run(dead.id);
    raw.prepare("UPDATE background_jobs SET status='running' WHERE id=?").run(running.id);
    raw.prepare("UPDATE background_jobs SET status='completed' WHERE id=?").run(done.id);

    const result = await retryJobsByIds(conn.db, [failed.id, dead.id, failed.id, running.id, done.id, 'missing-id']);
    expect(result.retried).toEqual([failed.id, dead.id]);
    expect(result.skipped).toEqual([
      { id: running.id, status: 'running' },
      { id: done.id, status: 'completed' },
    ]);
    expect(result.notFound).toEqual(['missing-id']);
    const rows = raw.prepare('SELECT id, status, attempts, last_error FROM background_jobs').all() as Array<Record<string, unknown>>;
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(failed.id)).toMatchObject({ status: 'pending', attempts: 0, last_error: null });
    expect(byId.get(dead.id)).toMatchObject({ status: 'pending', attempts: 0, last_error: null });
    expect(byId.get(running.id)).toMatchObject({ status: 'running' });
    conn.close();
  });

  it('cleanupScheduledChanges removes corrupt, orphan, trashed and stale plans, keeps live ones', async () => {
    const conn = freshDb();
    const raw = requireSqlite(conn);
    raw.pragma('foreign_keys = OFF');
    const insPost = raw.prepare(
      "INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, author_id, status) VALUES (?, 'post', ?, ?, '{}', 'u1', ?)"
    );
    insPost.run('live', 'Live', 'live', 'published');
    insPost.run('trashed', 'Trashed', 'trashed', 'trash');
    insPost.run('stale', 'Stale', 'stale', 'published');
    insPost.run('soon', 'Soon', 'soon', 'published');
    await setScheduledChange(conn.db, 'live', change('2027-01-05T00:00:00.000Z'));
    await setScheduledChange(conn.db, 'soon', change('2026-12-30T00:00:00.000Z')); // due yesterday: scheduler catch-up, keep
    await setScheduledChange(conn.db, 'trashed', change('2027-01-05T00:00:00.000Z'));
    await setScheduledChange(conn.db, 'stale', change('2026-10-01T00:00:00.000Z')); // >30 days overdue
    await setScheduledChange(conn.db, 'gone', change('2027-01-05T00:00:00.000Z')); // orphan
    raw.prepare("INSERT INTO site_settings (key, value) VALUES ('post_scheduled_change:corrupt', 'not json')").run();
    raw.prepare(
      "INSERT INTO site_settings (key, value) VALUES ('post_scheduled_change:bad-date', ?)"
    ).run(JSON.stringify(change('not-a-date')));

    expect(await scheduledChangeHealth(conn.db, NOW)).toEqual({ total: 7, overdue: 2, broken: 4 });
    const result = await cleanupScheduledChanges(conn.db, { nowIso: NOW });
    expect(result).toEqual({ removed: 5, corrupt: 2, orphaned: 1, trashed: 1, stale: 1 });
    expect(await getScheduledChange(conn.db, 'live')).not.toBeNull();
    expect(await getScheduledChange(conn.db, 'soon')).not.toBeNull();
    expect(await getScheduledChange(conn.db, 'stale')).toBeNull();
    expect(await scheduledChangeHealth(conn.db, NOW)).toEqual({ total: 2, overdue: 1, broken: 0 });
    // Idempotent: a second sweep removes nothing.
    expect((await cleanupScheduledChanges(conn.db, { nowIso: NOW })).removed).toBe(0);
    conn.close();
  });

  it('site health warns on overdue/broken scheduled changes only when reported', () => {
    const good: SiteHealthInput = {
      env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
      nodeVersion: 'v24.1.0', diskless: false, emailConfigured: true,
      jobs: { pending: 0, failed: 0, dead: 0 }, lastBackupAt: '2026-12-30T00:00:00Z',
      backupsAvailable: true, updateAvailable: false, now: new Date(NOW),
    };
    expect(evaluateSiteHealth(good).some((c) => c.id === 'scheduled-changes')).toBe(false);
    const ok = evaluateSiteHealth({ ...good, scheduledChanges: { total: 2, overdue: 0, broken: 0 } })
      .find((c) => c.id === 'scheduled-changes')!;
    expect(ok.status).toBe('ok');
    const warn = evaluateSiteHealth({ ...good, scheduledChanges: { total: 3, overdue: 1, broken: 2 } })
      .find((c) => c.id === 'scheduled-changes')!;
    expect(warn.status).toBe('warn');
    expect(warn.message).toContain('1');
    expect(warn.message).toContain('2');
  });
});
