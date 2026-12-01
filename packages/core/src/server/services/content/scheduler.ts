/**
 * @module services/content/scheduler.ts
 * @description 60-second background scheduler that automatically publishes
 * scheduled posts when `publishedAt <= now`.
 */

import { join } from 'node:path';
import { and, eq, lte } from 'drizzle-orm';
import { getDatabase, type MayoDB } from '../../db/client.js';
import { backgroundJobs, posts } from '../../db/schema.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { enqueueJob } from '../jobs/job-queue.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';

const schedulerLogger = createLogger();

export async function publishDueScheduledPosts(
  db: MayoDB,
  nowIso: string = new Date().toISOString()
): Promise<number> {
  const due = await execAll(db
    .select({ id: posts.id, postTypeSlug: posts.postTypeSlug, title: posts.title })
    .from(posts)
    .where(and(eq(posts.status, 'scheduled'), lte(posts.publishedAt, nowIso))));

  if (due.length === 0) return 0;

  for (const item of due) {
    await execRun(db.update(posts)
      .set({ status: 'published', updatedAt: nowIso })
      .where(eq(posts.id, item.id)));

    await pluginEngine.hooks.emit('transition_post_status', {
      postId: item.id,
      postTypeSlug: item.postTypeSlug,
      oldStatus: 'scheduled',
      newStatus: 'published',
    });
  }

  publicRouteCache.invalidateAll();
  return due.length;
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
    void scheduleNextPublishJob(db, intervalMs, Date.now()).catch((err: unknown) => {
      schedulerLogger.error({ err }, 'Failed to enqueue recurring scheduled-post job');
    });
  } catch {
    // Ignore if DB is not yet initialized (pre-setup)
  }

  return () => {};
}
