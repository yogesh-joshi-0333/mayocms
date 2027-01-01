/**
 * @module services/content/scheduler.ts
 * @description 60-second background scheduler that automatically publishes
 * scheduled posts when `publishedAt <= now`.
 */

import { join } from 'node:path';
import { and, asc, eq, inArray, like, lte } from 'drizzle-orm';
import { getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { backgroundJobs, posts, siteSettings } from '../../db/schema.js';
import { execAll, execGet, execRun, execUpdateReturning } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { ensureScheduledTasks } from '../jobs/scheduler-registry.js';
import { enqueueJob, notifyDeadJob } from '../jobs/job-queue.js';
import { deletePostFromFts, syncPostToFts } from './search-service.js';
import { clearPostLifecycle, clearScheduledChangeIfCurrent, dueScheduledChanges, type ScheduledChange } from './content-lifecycle.js';
import { applyMenuAutoAdd } from './menu-meta.js';
import { canMutatePost, canSavePostStatus } from './content-rules.js';
import { can } from '../auth/policy.js';
import { archivePostRevision } from './revision-service.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';
import { holdsSingletonLease } from '../shared/shared-state.js';

import { scheduleNextRevocationJob } from '../marketplace/revocations.js';
import { scheduleNextLinkCheck } from './link-checker.js';
const schedulerLogger = createLogger();

/** Catch-up batch: after downtime, at most this many due posts are published per tick (oldest due first). */
export const SCHEDULE_BATCH_SIZE = 100;
/**
 * How many due posts one tick scans while filling the batch. Posts waiting
 * out a retry backoff (or needing attention) are skipped, not counted
 * against the batch: a full batch of blocked oldest posts must not starve
 * every newer due post forever. The scan cap bounds one tick's work.
 */
export const SCHEDULE_SCAN_LIMIT = 5000;
/** Retry delays after a failed publish; a fourth failure needs a human. */
export const SCHEDULE_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];

export interface ScheduleFailureState {
  attempts: number;
  error: string;
  nextAttemptAt: string | null;
  needsAttention: boolean;
}

const stateKey = (postId: string) => `schedule_state:${postId}`;

/** The failure state of a scheduled post (null when its last publish did not fail). */
export async function getScheduleFailure(db: MayoDB, postId: string): Promise<ScheduleFailureState | null> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, stateKey(postId))));
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value) as ScheduleFailureState;
  } catch {
    return null;
  }
}

export async function clearScheduleFailure(db: MayoDB, postId: string): Promise<void> {
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, stateKey(postId))));
}

async function recordScheduleFailure(db: MayoDB, postId: string, title: string, err: unknown, nowMs: number): Promise<void> {
  const prev = await getScheduleFailure(db, postId);
  const attempts = (prev?.attempts ?? 0) + 1;
  const delay = SCHEDULE_BACKOFF_MS[attempts - 1];
  const state: ScheduleFailureState = {
    attempts,
    error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    nextAttemptAt: delay === undefined ? null : new Date(nowMs + delay).toISOString(),
    needsAttention: delay === undefined,
  };
  const value = JSON.stringify(state);
  await execRun(
    db.insert(siteSettings).values({ key: stateKey(postId), value, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value } })
  );
  schedulerLogger.error({ postId, attempts }, 'Scheduled publish failed');
  if (state.needsAttention) void notifyDeadJob(db, 'post:publish', attempts, `"${title}": ${state.error}`);
}

export interface PostExpiry {
  /** ISO time when the post leaves the public site. */
  at: string;
  /** What the post becomes: back to draft, or archived. */
  action: 'draft' | 'archived';
}

const expiryKey = (postId: string) => `post_expiry:${postId}`;

export async function getPostExpiry(db: MayoDB, postId: string): Promise<PostExpiry | null> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, expiryKey(postId))));
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value) as PostExpiry;
  } catch {
    return null;
  }
}

export async function setPostExpiry(db: MayoDB, postId: string, expiry: PostExpiry): Promise<void> {
  const value = JSON.stringify(expiry);
  await execRun(
    db.insert(siteSettings).values({ key: expiryKey(postId), value, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value } })
  );
}

export async function clearPostExpiry(db: MayoDB, postId: string): Promise<void> {
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, expiryKey(postId))));
}

/**
 * Takes published posts whose end date has passed off the public site.
 * Runs on every tick, so a server that was off catches up when it starts again.
 */
export async function expireDuePosts(db: MayoDB, nowIso: string = new Date().toISOString()): Promise<number> {
  const rows = await execAll(db.select().from(siteSettings).where(like(siteSettings.key, 'post_expiry:%')));
  let expired = 0;
  for (const row of rows) {
    let expiry: PostExpiry | null = null;
    try {
      expiry = JSON.parse(row.value ?? '') as PostExpiry;
    } catch {
      expiry = null;
    }
    if (!expiry || expiry.at > nowIso) continue;
    // A corrupt/foreign action value must never be written as a status verbatim.
    if (expiry.action !== 'draft' && expiry.action !== 'archived') {
      await clearPostExpiry(db, row.key.slice('post_expiry:'.length));
      continue;
    }
    const id = row.key.slice('post_expiry:'.length);
    const changed = await execUpdateReturning(
      db.update(posts)
        .set({ status: expiry.action, updatedAt: nowIso })
        .where(and(eq(posts.id, id), eq(posts.status, 'published'))),
      () => db.select().from(posts).where(eq(posts.id, id))
    );
    // A post that is not published now (already draft/trashed) just loses the stale rule.
    await clearPostExpiry(db, id);
    if (!changed) continue;
    const connection = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
    if (connection.dialect === 'sqlite') deletePostFromFts(connection.sqlite!, changed.id);
    await pluginEngine.hooks.emit('save_post', {
      postId: changed.id,
      postTypeSlug: changed.postTypeSlug,
      title: changed.title,
      status: expiry.action,
      isNew: false,
      actorId: null,
      source: 'scheduler',
    }).catch((err: unknown) => schedulerLogger.error({ err, postId: changed.id }, 'save_post hook failed after post expiry'));
    await pluginEngine.hooks.emit('transition_post_status', {
      postId: changed.id,
      postTypeSlug: changed.postTypeSlug,
      oldStatus: 'published',
      newStatus: expiry.action,
      actorId: null,
      source: 'scheduler',
    }).catch((err: unknown) => schedulerLogger.error({ err, postId: changed.id }, 'transition_post_status hook failed after post expiry'));
    expired += 1;
  }
  if (expired > 0) publicRouteCache.invalidateAll();
  return expired;
}

/**
 * Swaps in planned versions of live pages whose time has come (task 71).
 * The old version stays live until then; a revision of it is archived first.
 * A post that is no longer published/private just loses the stale plan.
 * Runs every tick, so downtime is caught up in due order.
 */
/**
 * Re-checks, at apply time, that whoever planned a scheduled change may
 * still change the live post: the account must exist and be active, hold
 * posts:update, be allowed to edit this post, and hold publish rights for
 * its current status (the same checks as planning it). Rights can be lost
 * between planning and the due time; then the plan is dropped, not applied.
 */
async function requesterMayApplyChange(
  db: MayoDB,
  change: ScheduledChange,
  row: { authorId: string; status: string }
): Promise<boolean> {
  const { users, rolePermissions } = schemaFor(db);
  const user = await execGet(
    db.select({ id: users.id, roleId: users.roleId, status: users.status }).from(users).where(eq(users.id, change.requestedBy))
  );
  if (!user || user.status !== 'active') return false;
  const grants = await execAll(
    db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, user.roleId))
  );
  const actor = { id: user.id, roleId: user.roleId, permissions: grants.map((g) => g.permissionId) };
  return can(actor, 'posts:update') && canMutatePost(actor, row.authorId) && canSavePostStatus(actor, row.status);
}

export async function applyDueScheduledChanges(db: MayoDB, nowIso: string = new Date().toISOString()): Promise<number> {
  const due = await dueScheduledChanges(db, nowIso);
  let applied = 0;
  for (const { postId, change } of due) {
    try {
      const row = await execGet(db.select().from(posts).where(eq(posts.id, postId)));
      if (!row || (row.status !== 'published' && row.status !== 'private')) {
        await clearScheduledChangeIfCurrent(db, postId, change.createdAt); // stale plan
        continue;
      }
      if (!(await requesterMayApplyChange(db, change, row))) {
        schedulerLogger.error({ postId, requestedBy: change.requestedBy }, 'Scheduled change dropped: requester may no longer change the live post');
        await clearScheduledChangeIfCurrent(db, postId, change.createdAt);
        continue;
      }
      // Archive first; if that fails the plan stays for the next tick instead
      // of applying with no way back.
      await archivePostRevision(db, {
        postId,
        authorId: change.requestedBy,
        title: row.title,
        contentBlocksJson: row.contentBlocks,
      });
      const values: Partial<typeof posts.$inferInsert> = { updatedAt: nowIso };
      if (change.title !== undefined) values.title = change.title;
      if (change.excerpt !== undefined) values.excerpt = change.excerpt;
      if (change.seoTitle !== undefined) values.seoTitle = change.seoTitle;
      if (change.seoDescription !== undefined) values.seoDescription = change.seoDescription;
      if (change.ogImage !== undefined) values.ogImage = change.ogImage;
      if (change.contentBlocks !== undefined) values.contentBlocks = JSON.stringify(change.contentBlocks);
      // Status guard: a post trashed/unpublished since the read keeps its
      // current state; the plan is then stale and dropped.
      const updated = await execUpdateReturning(
        db.update(posts).set(values).where(and(eq(posts.id, postId), eq(posts.status, row.status))),
        () => db.select().from(posts).where(eq(posts.id, postId))
      );
      // Only the applied plan is cleared: a replacement set while this one
      // was applying stays planned.
      await clearScheduledChangeIfCurrent(db, postId, change.createdAt);
      if (!updated) continue;
      const connection = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
      if (connection.dialect === 'sqlite') {
        syncPostToFts(connection.sqlite!, {
          id: postId,
          postTypeSlug: row.postTypeSlug,
          slug: row.slug,
          title: values.title ?? row.title,
          excerpt: values.excerpt !== undefined ? values.excerpt : row.excerpt,
          contentBlocks: values.contentBlocks ?? row.contentBlocks,
          status: row.status,
          visibility: row.visibility,
        });
      }
      await pluginEngine.hooks.emit('save_post', {
        postId,
        postTypeSlug: row.postTypeSlug,
        title: values.title ?? row.title,
        status: row.status,
        isNew: false,
        actorId: change.requestedBy,
        source: 'scheduler',
      }).catch((err: unknown) => schedulerLogger.error({ err, postId }, 'save_post hook failed after scheduled change'));
      applied += 1;
    } catch (err) {
      // One bad plan never blocks the rest, and it is kept for a retry.
      schedulerLogger.error({ err, postId }, 'Scheduled change failed; plan kept for retry');
    }
  }
  if (applied > 0) publicRouteCache.invalidateAll();
  return applied;
}

export async function publishDueScheduledPosts(
  db: MayoDB,
  nowIso: string = new Date().toISOString()
): Promise<number> {
  await expireDuePosts(db, nowIso).catch((err: unknown) => schedulerLogger.error({ err }, 'Post expiry sweep failed'));
  await applyDueScheduledChanges(db, nowIso).catch((err: unknown) => schedulerLogger.error({ err }, 'Scheduled change sweep failed'));
  // Fill the batch with posts that may be attempted now, oldest due first,
  // paging past blocked ones (backoff / needs attention).
  const due: Array<{ id: string; publishedAt: string | null; authorId: string; title: string }> = [];
  for (let offset = 0; offset < SCHEDULE_SCAN_LIMIT && due.length < SCHEDULE_BATCH_SIZE; offset += SCHEDULE_BATCH_SIZE) {
    const page = await execAll(db
      .select({ id: posts.id, publishedAt: posts.publishedAt, authorId: posts.authorId, title: posts.title })
      .from(posts)
      .where(and(eq(posts.status, 'scheduled'), lte(posts.publishedAt, nowIso)))
      .orderBy(asc(posts.publishedAt), asc(posts.id))
      .limit(SCHEDULE_BATCH_SIZE)
      .offset(offset));
    if (page.length === 0) break;
    const failureRows = await execAll(
      db.select().from(siteSettings).where(inArray(siteSettings.key, page.map((item) => stateKey(item.id))))
    );
    const failures = new Map<string, ScheduleFailureState>();
    for (const row of failureRows) {
      try {
        failures.set(row.key.slice('schedule_state:'.length), JSON.parse(row.value ?? '') as ScheduleFailureState);
      } catch { /* a corrupt failure row counts as no failure, as in getScheduleFailure */ }
    }
    for (const item of page) {
      const failure = failures.get(item.id);
      if (failure && (failure.needsAttention || (failure.nextAttemptAt !== null && failure.nextAttemptAt > nowIso))) continue;
      due.push(item);
      if (due.length >= SCHEDULE_BATCH_SIZE) break;
    }
    if (page.length < SCHEDULE_BATCH_SIZE) break;
  }

  if (due.length === 0) return 0;

  const connection = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  let published = 0;
  const nowMs = Date.parse(nowIso);
  const { users } = schemaFor(db);
  for (const item of due) {
    // Checked before the flip: a post by an inactive author must never be
    // published, not even briefly between a flip and a revert.
    const author = await execGet(db.select({ status: users.status }).from(users).where(eq(users.id, item.authorId)));
    if (!author || author.status !== 'active') {
      await recordScheduleFailure(db, item.id, item.title, new Error('The author account is no longer active, so this was not published.'), nowMs);
      continue;
    }
    // A published post must not keep a future published_at: every public surface
    // (search on all engines included) hides published_at > now, so a post
    // published by a clock ahead of the database/search clock would be
    // "published" yet invisible. Keep the scheduled date when it is in the
    // past (catch-up after downtime); cap it at the real publication moment.
    const realNowIso = new Date().toISOString();
    const publishedAt = item.publishedAt && item.publishedAt <= realNowIso ? item.publishedAt : realNowIso;
    // The status guard skips posts someone changed since the select (e.g. back to draft).
    const row = await execUpdateReturning(
      db.update(posts)
        .set({ status: 'published', publishedAt, updatedAt: nowIso })
        .where(and(eq(posts.id, item.id), eq(posts.status, 'scheduled'))),
      () => db.select().from(posts).where(eq(posts.id, item.id))
    );
    if (!row) continue;
    try {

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
      if (row.postTypeSlug === 'page' && !row.parentId && row.visibility === 'public') {
        await applyMenuAutoAdd(db, { id: row.id, title: row.title }).catch(() => 0);
      }
      await clearScheduleFailure(db, item.id);
      published += 1;
    } catch (err) {
      // Keep the post scheduled (with a visible error) so the next tick can retry it.
      await execRun(
        db.update(posts).set({ status: 'scheduled', publishedAt: item.publishedAt, updatedAt: nowIso })
          .where(and(eq(posts.id, item.id), eq(posts.status, 'published')))
      );
      await recordScheduleFailure(db, item.id, row.title, err, nowMs);
    }
  }

  if (published > 0) publicRouteCache.invalidateAll();
  return published;
}

/** Trash retention choices in days; 0 = keep trash forever. Default is 30. */
export const TRASH_RETENTION_OPTIONS = [0, 7, 30, 90] as const;

/** Reads the trash_retention_days setting. Missing or unsupported means the 30-day default. */
export function parseTrashRetentionDays(value: string | undefined | null): number {
  const days = Number.parseInt(value ?? '', 10);
  return (TRASH_RETENTION_OPTIONS as readonly number[]).includes(days) ? days : 30;
}

/**
 * Deletes content that has sat in the trash longer than the retention setting
 * (updatedAt is when it was trashed or last changed). Default 30 days;
 * trash_retention_days 0 keeps trash forever. At most one batch per run; term links, revisions and
 * custom fields go with the row (foreign-key cascade), as in a manual delete.
 */
export async function readTrashRetentionDays(db: MayoDB): Promise<number> {
  const setting = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'trash_retention_days')));
  return parseTrashRetentionDays(setting?.value);
}

export async function purgeExpiredTrash(db: MayoDB, nowMs: number = Date.now()): Promise<number> {
  const days = await readTrashRetentionDays(db);
  if (days === 0) return 0;
  const cutoff = new Date(nowMs - days * 24 * 60 * 60 * 1000).toISOString();
  const due = await execAll(
    db.select({ id: posts.id, postTypeSlug: posts.postTypeSlug, parentId: posts.parentId }).from(posts)
      .where(and(eq(posts.status, 'trash'), lte(posts.updatedAt, cutoff)))
      .orderBy(asc(posts.updatedAt))
      .limit(SCHEDULE_BATCH_SIZE)
  );
  const connection = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  let purged = 0;
  for (const item of due) {
    // Awaited, like a manual delete: listeners still see the post.
    await pluginEngine.hooks.emit('before_delete_post', { postId: item.id, postTypeSlug: item.postTypeSlug });
    // Status guard: a post restored since the select is kept.
    await execRun(db.delete(posts).where(and(eq(posts.id, item.id), eq(posts.status, 'trash'))));
    const stillThere = await execGet(db.select({ id: posts.id }).from(posts).where(eq(posts.id, item.id)));
    if (stillThere) continue;
    await clearPostLifecycle(db, item.id).catch(() => undefined);
    await clearPostExpiry(db, item.id).catch(() => undefined);
    await clearScheduleFailure(db, item.id).catch(() => undefined);
    // Children move up one level, as in a manual delete.
    await execRun(db.update(posts).set({ parentId: item.parentId }).where(eq(posts.parentId, item.id)));
    // Working state (autosaves, lock, planned change, assignment, reviews)
    // must not outlive the post, as in a manual permanent delete.
    if (connection.dialect === 'sqlite') deletePostFromFts(connection.sqlite!, item.id);
    void pluginEngine.hooks.emit('deleted_post', { postId: item.id, postTypeSlug: item.postTypeSlug });
    purged += 1;
  }
  if (purged > 0) publicRouteCache.invalidateAll();
  return purged;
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
    uniqueKey: 'post:publish-due',
    payload: { recurring: true, intervalMs },
    runAt: new Date(runAtMs).toISOString(),
  });
}

export async function scheduleNextTrashPurge(db: MayoDB, runAtMs: number = Date.now() + 60 * 60 * 1000): Promise<void> {
  const pending = await execGet(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs)
      .where(and(eq(backgroundJobs.type, 'content:trash-purge'), eq(backgroundJobs.status, 'pending')))
  );
  if (pending) return;
  await enqueueJob(db, { type: 'content:trash-purge', uniqueKey: 'content:trash-purge', runAt: new Date(runAtMs).toISOString() });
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
        await scheduleNextLinkCheck(db, Date.now() + 6 * 60 * 60 * 1000);
        await scheduleNextTrashPurge(db, Date.now() + 60 * 60 * 1000);
        const { scheduleNextDueReminders } = await import('./due-reminders.js');
        await scheduleNextDueReminders(db, Date.now() + 5 * 60 * 1000);
        const { scheduleNextWebhookPurge } = await import('../webhooks/webhook-service.js');
        await scheduleNextWebhookPurge(db, Date.now() + 2 * 60 * 60 * 1000);
      })
      .catch((err: unknown) => {
        schedulerLogger.error({ err }, 'Failed to enqueue recurring scheduled-post job');
      });
  } catch {
    // Ignore if DB is not yet initialized (pre-setup)
  }

  return () => {};
}
