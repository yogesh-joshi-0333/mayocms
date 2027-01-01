import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { backgroundJobs, customPostTypes, posts, roles, taxonomies, terms, users } from '../../src/server/db/schema.js';
import {
  enqueueJob, getJob, getJobRetryPolicy, getJobStats, isValidJobQueue, listJobHandlerTypes, redactPayload,
} from '../../src/server/services/jobs/job-queue.js';
import { BUILTIN_JOB_HANDLER_TYPES, registerBuiltinJobHandlers } from '../../src/server/services/jobs/builtin-jobs.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';
import { scrubLine } from '../../src/server/services/system/diagnostics.js';
import { rewriteSiteOrigin } from '../../src/server/services/db/site-clone.js';

// Lane F partly-close leftovers: tasks 160/161/163/164/165/166.
describe('lane F ops leftovers', () => {
  it('160/161: every built-in handler type is listed for the CLI drain, with a retry policy', () => {
    registerBuiltinJobHandlers();
    for (const type of listJobHandlerTypes()) {
      expect(BUILTIN_JOB_HANDLER_TYPES, type).toContain(type);
    }
    expect(BUILTIN_JOB_HANDLER_TYPES).toContain('notifications:digest');
    expect(BUILTIN_JOB_HANDLER_TYPES).toContain('editorial:due-reminders');
    expect(getJobRetryPolicy('notifications:digest')).not.toBeNull();
    expect(getJobRetryPolicy('editorial:due-reminders')).not.toBeNull();
  });

  it('160: queue names starting with a digit are refused by the shared check (route filter must not 500)', () => {
    expect(isValidJobQueue('default')).toBe(true);
    expect(isValidJobQueue('mail-2')).toBe(true);
    expect(isValidJobQueue('9abc')).toBe(false);
    expect(isValidJobQueue('Bad Queue')).toBe(false);
    expect(isValidJobQueue('')).toBe(false);
  });

  it('161: inspector redaction covers auth/dsn keys, secret query strings and the last error', async () => {
    const redacted = redactPayload({
      auth: 'auth-value-123',
      dsn: 'postgres://user:dsn-pass@db.example/app',
      callback: 'https://hooks.example/x?token=query-secret-123&ok=1',
      nested: { accessKey: 'access-value-123' },
      postId: 'p1',
    }) as Record<string, unknown>;
    const text = JSON.stringify(redacted);
    expect(text).not.toContain('auth-value-123');
    expect(text).not.toContain('dsn-pass');
    expect(text).not.toContain('query-secret-123');
    expect(text).not.toContain('access-value-123');
    expect(redacted.postId).toBe('p1');

    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const job = await enqueueJob(db, { type: 'test:lane-f', payload: { postId: 'p1' } });
      await execRun(db.update(backgroundJobs).set({
        status: 'dead',
        lastError: 'connect postgres://user:error-pass@db.example/app failed token=error-secret-123',
      }));
      const inspected = await getJob(db, job.id);
      expect(inspected?.lastError).not.toContain('error-pass');
      expect(inspected?.lastError).not.toContain('error-secret-123');
    } finally {
      close();
    }
  });

  it('163: oldest-pending alert and metrics count a due failed job, not only pending', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const now = Date.now();
      const old = new Date(now - 2 * 3600_000).toISOString();
      await execRun(db.insert(backgroundJobs).values({
        id: 'failed-due', type: 'test:lane-f', payloadJson: '{}', status: 'failed',
        attempts: 1, maxAttempts: 3, runAt: old, createdAt: old, updatedAt: old,
      }));
      const stats = await getJobStats(db, now);
      expect(stats.duePending).toBe(1);
      expect(stats.oldestDuePendingAgeSeconds).toBeGreaterThanOrEqual(7190);
      expect(stats.oldestPendingAlert).toBe(true);

      const metrics = await renderMetrics(db, '0.1.0', now);
      expect(metrics).toMatch(/mayo_jobs_due_pending 1/);
      const oldest = /mayo_jobs_oldest_pending_seconds (\d+)/.exec(metrics);
      expect(Number(oldest?.[1])).toBeGreaterThanOrEqual(7190);
    } finally {
      close();
    }
  });

  it('164: diagnostics scrub covers auth= and dsn= values', () => {
    expect(scrubLine('auth=auth-value-123 retry')).not.toContain('auth-value-123');
    expect(scrubLine('dsn=postgres://user:dsn-pass@db.example/app')).not.toContain('dsn-pass');
  });

  it('165: origin rewrite also covers canonical URLs, term SEO fields and avatars', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const now = new Date().toISOString();
      await execRun(db.insert(roles).values({ id: 'super-admin', name: 'Super Admin', description: '', isSystem: true } as never));
      await execRun(db.insert(customPostTypes).values({ id: 'ct-post', slug: 'post', singularName: 'Post', pluralName: 'Posts' } as never));
      await execRun(db.insert(users).values({
        id: 'u1', username: 'admin', email: 'a@example.com', passwordHash: 'x', displayName: 'A',
        avatarUrl: 'https://old.example.com/avatar.png', roleId: 'super-admin', status: 'active', createdAt: now, updatedAt: now,
      } as never));
      await execRun(db.insert(posts).values({
        id: 'p1', postTypeSlug: 'post', title: 'Hi', slug: 'hi', status: 'published', authorId: 'u1',
        contentBlocks: '[]', canonicalUrl: 'https://old.example.com/hi', createdAt: now, updatedAt: now,
      } as never));
      await execRun(db.insert(taxonomies).values({ id: 'tx1', slug: 'category', name: 'Categories' } as never));
      await execRun(db.insert(terms).values({
        id: 't1', taxonomySlug: 'category', name: 'News', slug: 'news',
        description: 'From https://old.example.com/news', canonicalUrl: 'https://old.example.com/category/news',
        seoDescription: 'See https://old.example.com/news', createdAt: now, updatedAt: now,
      } as never));

      const done = await rewriteSiteOrigin(db, 'https://old.example.com', 'https://new.example.com');
      expect(done.tables).toMatchObject({ posts: 1, terms: 1, users: 1 });
      const all = JSON.stringify([
        await execAll(db.select().from(posts)),
        await execAll(db.select().from(terms)),
        await execAll(db.select().from(users)),
      ]);
      expect(all).not.toContain('old.example.com');
      expect(all).toContain('https://new.example.com/hi');
      expect(all).toContain('https://new.example.com/avatar.png');
    } finally {
      close();
    }
  });

  it('166: the disaster-recovery runbook is one document, not two copies joined', () => {
    const text = readFileSync(join(process.cwd(), '..', '..', 'docs', 'disaster-recovery.md'), 'utf8');
    expect(text.match(/^# Disaster recovery$/gm)).toHaveLength(1);
    expect(text.match(/30 minutes/g)?.length).toBe(1);
    expect(text).toContain('backup:rewrite-origin');
    expect(text).toContain('backup:bundle-restore');
    expect(text).toContain('grandfather-father-son');
  });
});
