/**
 * @module services/content/scheduler.ts
 * @description 60-second background scheduler that automatically publishes
 * scheduled posts when `publishedAt <= now`.
 */

import { join } from 'node:path';
import { and, eq, lte } from 'drizzle-orm';
import { getDatabase, type MayoDB } from '../../db/client.js';
import { backgroundJobs, posts } from '../../db/schema.js';
import { execAll, execGet, execUpdateReturning } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { scheduleNextRevocationJob } from '../marketplace/revocations.js';
import { enqueueJob } from '../jobs/job-queue.js';
import { syncPostToFts } from './search-service.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';
import { holdsSingletonLease } from '../shared/shared-state.js';

const schedulerLogger = createLogger();

export async function publishDueScheduledPosts(
  db: MayoDB,
  nowIso: string = new Date().toISOString()
): Promise<number> {
  const due = await execAll(db
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.status, 'scheduled'), lte(posts.publishedAt, nowIso))));

  if (due.length === 0) return 0;

  const connection = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  let published = 0;
  for (const item of due) {
    // The status guard skips posts someone changed since the select (e.g. back to draft).
    const row = await execUpdateReturning(
      db.update(posts)
        .set({ status: 'published', updatedAt: nowIso })
        .where(and(eq(posts.id, item.id), eq(posts.status, 'scheduled'))),
      () => db.select().from(posts).where(eq(posts.id, item.id))
    );
    if (!row) continue;
    published += 1;

    // PostgreSQL and MySQL search read the posts table directly; SQLite keeps a separate FTS index.
    if (connection.dialect === 'sqlite') {
      syncPostToFts(connection.sqlite!, {
        id: row.id,
        postTypeSlug: row.postTypeSlug,
        slug: row.slug,
        title: row.title,
        excerpt: row.excerpt,
        contentBlocks: row.contentBlocks,
        status: row.status,
        visibility: row.visibility,
      });
    }

    await pluginEngine.hooks.emit('save_post', {
      postId: row.id,
      postTypeSlug: row.postTypeSlug,
      title: row.title,
      status: row.status,
      isNew: false,
      actorId: null,
      source: 'scheduler',
    });
    await pluginEngine.hooks.emit('transition_post_status', {
      postId: row.id,
      postTypeSlug: row.postTypeSlug,
      oldStatus: 'scheduled',
      newStatus: 'published',
      actorId: null,
      source: 'scheduler',
    });
  }

  if (published > 0) publicRouteCache.invalidateAll();
  return published;
}

export async function scheduleNextPublishJob(
  db: MayoDB,
  intervalMs: number = 60_000,
  runAtMs: number = Date.now()
): Promise<void> {
  const existing = await execGet(
    db
      .select({ id: backgroundJobs.id })
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.type, 'post:publish-due'), eq(backgroundJobs.status, 'pending')))
  );
  if (existing) return;

  await enqueueJob(db, {
    type: 'post:publish-due',
    payload: { recurring: true, intervalMs },
    runAt: new Date(runAtMs).toISOString(),
  });
}

export function startPostScheduler(intervalMs: number = 60_000): () => void {
  try {
    const baseDir = getSiteDir();
    const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
    const { db } = getDatabase(dbPath);
    void holdsSingletonLease()
      .then(async (leader) => {
        if (!leader) return;
        await scheduleNextPublishJob(db, intervalMs, Date.now());
        await scheduleNextRevocationJob(db, Date.now() + 60_000);
      })
      .catch((err: unknown) => {
        schedulerLogger.error({ err }, 'Failed to enqueue recurring scheduled-post job');
      });
  } catch {
    // Ignore if DB is not yet initialized (pre-setup)
  }

  return () => {};
}
