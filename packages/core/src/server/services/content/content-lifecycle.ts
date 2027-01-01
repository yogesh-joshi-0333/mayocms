/**
 * @module services/content/content-lifecycle.ts
 * @description Per-post working state that needs no new tables (tasks 57/60/70/71):
 * per-user autosaves, the advisory edit lock, a scheduled change to a live
 * page, and editorial assignment + review comments. Stored as JSON rows in
 * `site_settings` under prefixed keys, like schedule failure state and post
 * expiry in scheduler.ts, so it works on SQLite/PostgreSQL/MySQL unchanged.
 */

import { randomUUID } from 'node:crypto';
import { eq, inArray, like } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

async function readJson<T>(db: MayoDB, key: string): Promise<T | null> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

async function writeJson(db: MayoDB, key: string, value: unknown): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const text = JSON.stringify(value);
  await execRun(
    db.insert(siteSettings).values({ key, value: text, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: text } })
  );
}

// Mayo is one Node process, so a per-post in-process queue serialises the
// read-then-write rows below (lock, scheduled change, assignment, review
// comments): simultaneous writers in this process can no longer overwrite
// each other's update. Across several servers the lock stays advisory, as
// documented.
const postQueues = new Map<string, Promise<unknown>>();
function serialisePost<T>(postId: string, work: () => Promise<T>): Promise<T> {
  const prev = postQueues.get(postId) ?? Promise.resolve();
  const run = prev.then(work, work);
  const settled = run.then(() => undefined, () => undefined);
  postQueues.set(postId, settled);
  // Do not keep one map entry per post forever.
  void settled.then(() => { if (postQueues.get(postId) === settled) postQueues.delete(postId); });
  return run;
}

async function deleteKey(db: MayoDB, key: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
}

// --- Autosave (task 57): one row per user per post, never touches the post ---

export interface PostAutosave {
  title?: string;
  excerpt?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  contentBlocks?: Array<Record<string, unknown>>;
  customFields?: Record<string, unknown>;
  termIds?: string[];
  /** The post version the autosave was written against. */
  baseUpdatedAt?: string;
  savedAt: string;
}

export const AUTOSAVE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const autosaveKey = (postId: string, userId: string) => `post_autosave:${postId}:${userId}`;

export async function saveAutosave(db: MayoDB, postId: string, userId: string, data: Omit<PostAutosave, 'savedAt'>): Promise<PostAutosave> {
  const autosave: PostAutosave = { ...data, savedAt: new Date().toISOString() };
  await writeJson(db, autosaveKey(postId, userId), autosave);
  return autosave;
}

/** The user's autosave, or null. Autosaves older than 30 days are dropped. */
export async function getAutosave(db: MayoDB, postId: string, userId: string, nowMs: number = Date.now()): Promise<PostAutosave | null> {
  const autosave = await readJson<PostAutosave>(db, autosaveKey(postId, userId));
  if (!autosave) return null;
  if (nowMs - Date.parse(autosave.savedAt) > AUTOSAVE_MAX_AGE_MS) {
    await deleteKey(db, autosaveKey(postId, userId));
    return null;
  }
  return autosave;
}

export async function clearAutosave(db: MayoDB, postId: string, userId: string): Promise<void> {
  await deleteKey(db, autosaveKey(postId, userId));
}

// --- Edit lock (task 57): advisory, heartbeat-renewed, expires on its own ---

export interface PostLock {
  userId: string;
  displayName: string;
  lockedAt: string;
  expiresAt: string;
}

export const LOCK_TTL_MS = 90_000;
const lockKey = (postId: string) => `post_lock:${postId}`;

/** The live lock on a post, or null when free or expired. */
export async function getPostLock(db: MayoDB, postId: string, nowMs: number = Date.now()): Promise<PostLock | null> {
  const lock = await readJson<PostLock>(db, lockKey(postId));
  if (!lock || Date.parse(lock.expiresAt) <= nowMs) return null;
  return lock;
}

/**
 * Takes or renews the lock. Returns the lock when held by `userId` afterwards,
 * or the other person's live lock with `held: false`.
 */
async function acquirePostLockInner(
  db: MayoDB,
  postId: string,
  user: { id: string; displayName: string },
  nowMs: number = Date.now()
): Promise<{ held: boolean; lock: PostLock }> {
  const existing = await getPostLock(db, postId, nowMs);
  if (existing && existing.userId !== user.id) return { held: false, lock: existing };
  const lock: PostLock = {
    userId: user.id,
    displayName: user.displayName,
    lockedAt: existing?.lockedAt ?? new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + LOCK_TTL_MS).toISOString(),
  };
  await writeJson(db, lockKey(postId), lock);
  return { held: true, lock };
}

/** Releases the lock when `userId` holds it. False when someone else does. */
export function acquirePostLock(
  db: MayoDB,
  postId: string,
  user: { id: string; displayName: string },
  nowMs: number = Date.now()
): Promise<{ held: boolean; lock: PostLock }> {
  return serialisePost(postId, () => acquirePostLockInner(db, postId, user, nowMs));
}

export async function releasePostLock(db: MayoDB, postId: string, userId: string): Promise<boolean> {
  return serialisePost(postId, () => releasePostLockInner(db, postId, userId));
}

async function releasePostLockInner(db: MayoDB, postId: string, userId: string): Promise<boolean> {
  const existing = await getPostLock(db, postId);
  if (existing && existing.userId !== userId) return false;
  await deleteKey(db, lockKey(postId));
  return true;
}

// --- Scheduled change (task 71): a planned version of a live page ---

export interface ScheduledChange {
  at: string;
  title?: string;
  excerpt?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  ogImage?: string | null;
  contentBlocks?: Array<Record<string, unknown>>;
  requestedBy: string;
  createdAt: string;
}

const scheduledChangeKey = (postId: string) => `post_scheduled_change:${postId}`;

export async function getScheduledChange(db: MayoDB, postId: string): Promise<ScheduledChange | null> {
  return readJson<ScheduledChange>(db, scheduledChangeKey(postId));
}

export function setScheduledChange(db: MayoDB, postId: string, change: ScheduledChange): Promise<void> {
  return serialisePost(postId, () => writeJson(db, scheduledChangeKey(postId), change));
}

export function clearScheduledChange(db: MayoDB, postId: string): Promise<void> {
  return serialisePost(postId, () => deleteKey(db, scheduledChangeKey(postId)));
}

/**
 * Clears the planned change only when it is still the one identified by
 * `createdAt`. The scheduler applies a plan it read earlier; an editor who
 * replaced the plan in the meantime must not lose the replacement when the
 * old plan finishes. Returns true when a row was removed.
 */
export function clearScheduledChangeIfCurrent(db: MayoDB, postId: string, createdAt: string): Promise<boolean> {
  return serialisePost(postId, async () => {
    const current = await getScheduledChange(db, postId);
    if (!current || current.createdAt !== createdAt) return false;
    await deleteKey(db, scheduledChangeKey(postId));
    return true;
  });
}

/** Every scheduled change whose time has come, oldest first (catch-up after downtime). */
export async function dueScheduledChanges(
  db: MayoDB,
  nowIso: string
): Promise<Array<{ postId: string; change: ScheduledChange }>> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings).where(like(siteSettings.key, 'post_scheduled_change:%')));
  const due: Array<{ postId: string; change: ScheduledChange }> = [];
  for (const row of rows) {
    let change: ScheduledChange | null = null;
    try {
      change = JSON.parse(row.value ?? '') as ScheduledChange;
    } catch {
      change = null;
    }
    if (change && typeof change.at === 'string' && !Number.isNaN(Date.parse(change.at)) && change.at <= nowIso) {
      due.push({ postId: row.key.slice('post_scheduled_change:'.length), change });
    }
  }
  return due.sort((a, b) => a.change.at.localeCompare(b.change.at));
}

/** A planned change this many days past its time is stale, not catch-up. */
export const SCHEDULED_CHANGE_STALE_DAYS = 30;

export interface ScheduledChangeHealth {
  total: number;
  /** Due time has passed and the scheduler has not applied it yet. */
  overdue: number;
  /** Corrupt/invalid rows, or plans whose post is gone or in the trash. */
  broken: number;
}

interface ScheduledChangeRow {
  key: string;
  postId: string;
  change: ScheduledChange | null;
  postStatus: string | null;
}

async function scheduledChangeRows(db: MayoDB): Promise<ScheduledChangeRow[]> {
  const { siteSettings, posts } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings).where(like(siteSettings.key, 'post_scheduled_change:%')));
  const out: ScheduledChangeRow[] = [];
  for (const row of rows) {
    if (!row.key.startsWith('post_scheduled_change:')) continue;
    const postId = row.key.slice('post_scheduled_change:'.length);
    let change: ScheduledChange | null = null;
    try {
      const parsed = JSON.parse(row.value ?? '') as ScheduledChange;
      if (parsed && typeof parsed.at === 'string' && !Number.isNaN(Date.parse(parsed.at))) change = parsed;
    } catch {
      change = null;
    }
    const post = await execGet(db.select({ status: posts.status }).from(posts).where(eq(posts.id, postId)));
    out.push({ key: row.key, postId, change, postStatus: post?.status ?? null });
  }
  return out;
}

/** Counts for site health / doctor. Reads only; cleanup is separate. */
export async function scheduledChangeHealth(db: MayoDB, nowIso: string = new Date().toISOString()): Promise<ScheduledChangeHealth> {
  const rows = await scheduledChangeRows(db);
  return {
    total: rows.length,
    overdue: rows.filter((r) => r.change && r.change.at <= nowIso).length,
    broken: rows.filter((r) => !r.change || r.postStatus === null || r.postStatus === 'trash').length,
  };
}

export interface ScheduledChangeCleanup {
  removed: number;
  corrupt: number;
  orphaned: number;
  trashed: number;
  stale: number;
}

/**
 * Retention sweep for planned changes that can never apply cleanly: corrupt
 * or undated rows, plans for deleted or trashed posts, and plans more than
 * `staleDays` past their time (the scheduler applies due plans within a
 * minute, so one that old was abandoned; applying month-old wording unseen
 * is worse than dropping it). Future plans and recent catch-up are kept.
 * Runs with the daily trash purge.
 */
export async function cleanupScheduledChanges(
  db: MayoDB,
  options: { nowIso?: string; staleDays?: number } = {}
): Promise<ScheduledChangeCleanup> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const staleBefore = new Date(Date.parse(nowIso) - (options.staleDays ?? SCHEDULED_CHANGE_STALE_DAYS) * 86_400_000).toISOString();
  const result: ScheduledChangeCleanup = { removed: 0, corrupt: 0, orphaned: 0, trashed: 0, stale: 0 };
  for (const row of await scheduledChangeRows(db)) {
    const reason = !row.change ? 'corrupt'
      : row.postStatus === null ? 'orphaned'
      : row.postStatus === 'trash' ? 'trashed'
      : row.change.at < staleBefore ? 'stale'
      : null;
    if (!reason) continue;
    await deleteKey(db, row.key);
    result[reason] += 1;
    result.removed += 1;
  }
  return result;
}

// --- Editorial workflow (task 70): assignment + review comments ---

export interface PostAssignment {
  assigneeId: string;
  assigneeName: string;
  note?: string;
  dueAt?: string | null;
  /** The dueAt value a reminder email was already sent for (task 70). */
  dueRemindedFor?: string | null;
  assignedBy: string;
  assignedAt: string;
}

export interface ReviewComment {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
  resolved: boolean;
  createdAt: string;
  resolvedAt?: string | null;
  /** Top-level comment this one replies to; null/absent = top-level (one reply level). */
  parentId?: string | null;
  /** When the author last edited the words; absent = never edited. */
  editedAt?: string | null;
}

export const REVIEW_COMMENTS_MAX = 100;
const assignmentKey = (postId: string) => `post_assignment:${postId}`;
const reviewKey = (postId: string) => `post_review:${postId}`;

export async function getAssignment(db: MayoDB, postId: string): Promise<PostAssignment | null> {
  return readJson<PostAssignment>(db, assignmentKey(postId));
}

export function setAssignment(db: MayoDB, postId: string, assignment: PostAssignment): Promise<void> {
  return serialisePost(postId, () => writeJson(db, assignmentKey(postId), assignment));
}

export function clearAssignment(db: MayoDB, postId: string): Promise<void> {
  return serialisePost(postId, () => deleteKey(db, assignmentKey(postId)));
}

/** Every assignment with a due date, soonest first (editorial calendar, task 70). */
export async function listDueAssignments(db: MayoDB): Promise<Array<{ postId: string; assignment: PostAssignment }>> {
  const rows = await rowsUnder<PostAssignment>(db, 'post_assignment:');
  return rows
    .filter((r) => r.value.dueAt)
    .map((r) => ({ postId: r.postId, assignment: r.value }))
    .sort((a, b) => String(a.assignment.dueAt).localeCompare(String(b.assignment.dueAt)));
}


/** Stamps that a due reminder was sent for this exact due time. */
export function markDueReminded(db: MayoDB, postId: string, dueAt: string): Promise<void> {
  return serialisePost(postId, async () => {
    const current = await getAssignment(db, postId);
    if (!current || current.dueAt !== dueAt) return;
    await writeJson(db, assignmentKey(postId), { ...current, dueRemindedFor: dueAt });
  });
}

export async function listReviewComments(db: MayoDB, postId: string): Promise<ReviewComment[]> {
  return (await readJson<ReviewComment[]>(db, reviewKey(postId))) ?? [];
}

async function addReviewCommentInner(
  db: MayoDB,
  postId: string,
  author: { id: string; displayName: string },
  body: string,
  parentId?: string | null
): Promise<ReviewComment | null> {
  const items = await listReviewComments(db, postId);
  if (items.length >= REVIEW_COMMENTS_MAX) return null;
  // Replies sit one level deep: the parent must exist on this post and be top-level.
  if (parentId) {
    const parent = items.find((c) => c.id === parentId);
    if (!parent || parent.parentId) return null;
  }
  const comment: ReviewComment = {
    id: randomUUID(),
    authorId: author.id,
    authorName: author.displayName,
    body,
    resolved: false,
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    parentId: parentId ?? null,
    editedAt: null,
  };
  await writeJson(db, reviewKey(postId), [...items, comment]);
  return comment;
}

/**
 * Edits and/or resolves one review comment in a single write. Only the
 * author may change the words (nobody rewrites someone else's review);
 * resolving stays open to any editor. Null = unknown comment,
 * 'forbidden' = body edit by a non-author.
 */
async function patchReviewCommentInner(
  db: MayoDB,
  postId: string,
  commentId: string,
  patch: { body?: string; resolved?: boolean },
  actorId: string
): Promise<ReviewComment | null | 'forbidden'> {
  const items = await listReviewComments(db, postId);
  const comment = items.find((c) => c.id === commentId);
  if (!comment) return null;
  if (patch.body !== undefined && comment.authorId !== actorId) return 'forbidden';
  if (patch.body !== undefined && patch.body !== comment.body) {
    comment.body = patch.body;
    comment.editedAt = new Date().toISOString();
  }
  if (patch.resolved !== undefined) {
    comment.resolved = patch.resolved;
    comment.resolvedAt = patch.resolved ? new Date().toISOString() : null;
  }
  await writeJson(db, reviewKey(postId), items);
  return comment;
}

async function setReviewCommentResolvedInner(
  db: MayoDB,
  postId: string,
  commentId: string,
  resolved: boolean
): Promise<ReviewComment | null> {
  const items = await listReviewComments(db, postId);
  const comment = items.find((c) => c.id === commentId);
  if (!comment) return null;
  comment.resolved = resolved;
  comment.resolvedAt = resolved ? new Date().toISOString() : null;
  await writeJson(db, reviewKey(postId), items);
  return comment;
}

/** Deletes one review comment: its author, or someone who may edit other people's posts. */
async function deleteReviewCommentInner(
  db: MayoDB,
  postId: string,
  commentId: string,
  actor: { id: string; canEditOthers: boolean }
): Promise<'deleted' | 'not-found' | 'forbidden'> {
  const items = await listReviewComments(db, postId);
  const comment = items.find((c) => c.id === commentId);
  if (!comment) return 'not-found';
  if (comment.authorId !== actor.id && !actor.canEditOthers) return 'forbidden';
  await writeJson(db, reviewKey(postId), items.filter((c) => c.id !== commentId));
  return 'deleted';
}

// Review comments live in one JSON row per post, so every read-then-write
// goes through the per-post queue: two editors commenting at the same moment
// must both keep their comment (unserialised, 11 of 12 simultaneous adds
// were overwritten).
export function addReviewComment(
  db: MayoDB, postId: string, author: { id: string; displayName: string }, body: string, parentId?: string | null
): Promise<ReviewComment | null> {
  return serialisePost(postId, () => addReviewCommentInner(db, postId, author, body, parentId));
}

export function patchReviewComment(
  db: MayoDB, postId: string, commentId: string, patch: { body?: string; resolved?: boolean }, actorId: string
): Promise<ReviewComment | null | 'forbidden'> {
  return serialisePost(postId, () => patchReviewCommentInner(db, postId, commentId, patch, actorId));
}

export function setReviewCommentResolved(
  db: MayoDB, postId: string, commentId: string, resolved: boolean
): Promise<ReviewComment | null> {
  return serialisePost(postId, () => setReviewCommentResolvedInner(db, postId, commentId, resolved));
}

export function deleteReviewComment(
  db: MayoDB, postId: string, commentId: string, actor: { id: string; canEditOthers: boolean }
): Promise<'deleted' | 'not-found' | 'forbidden'> {
  return serialisePost(postId, () => deleteReviewCommentInner(db, postId, commentId, actor));
}

async function rowsUnder<T>(db: MayoDB, prefix: string): Promise<Array<{ key: string; postId: string; value: T }>> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings).where(like(siteSettings.key, `${prefix}%`)));
  return rows.flatMap((row) => {
    if (!row.key.startsWith(prefix)) return [];
    try {
      return [{ key: row.key, postId: row.key.slice(prefix.length), value: JSON.parse(row.value) as T }];
    } catch {
      return [];
    }
  });
}

/**
 * Every editorial assignment, soonest due first (no due date last), for the
 * calendar / due-date list (task 70). Capped so one call stays bounded.
 */
export async function listAssignments(db: MayoDB, limit = 200): Promise<Array<{ postId: string } & PostAssignment>> {
  const rows = await rowsUnder<PostAssignment>(db, 'post_assignment:');
  return rows
    .map((r) => ({ postId: r.postId, ...r.value }))
    .sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.assignedAt.localeCompare(b.assignedAt))
    .slice(0, Math.min(Math.max(limit, 1), 500));
}

/** What the editorial workflow holds about one person (personal-data export). */
export async function lifecycleDataOfUser(db: MayoDB, userId: string) {
  const assignments = await rowsUnder<PostAssignment>(db, 'post_assignment:');
  const reviews = await rowsUnder<ReviewComment[]>(db, 'post_review:');
  return {
    assignments: assignments.filter((r) => r.value.assigneeId === userId).map((r) => ({ postId: r.postId, ...r.value })),
    reviewComments: reviews.flatMap((r) => r.value.filter((c) => c.authorId === userId).map((c) => ({ postId: r.postId, ...c }))),
  };
}

/** Erasure: the person's name goes from assignments and review comments (the words stay); their autosaves and edit locks are deleted. */
export async function anonymiseLifecycleUser(db: MayoDB, userId: string, deletedName: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(like(siteSettings.key, `post_autosave:%:${userId}`)));
  for (const row of await rowsUnder<PostLock>(db, 'post_lock:')) {
    if (row.value.userId === userId) await deleteKey(db, row.key);
  }
  for (const row of await rowsUnder<PostAssignment>(db, 'post_assignment:')) {
    if (row.value.assigneeId === userId) await writeJson(db, row.key, { ...row.value, assigneeName: deletedName });
  }
  for (const row of await rowsUnder<ReviewComment[]>(db, 'post_review:')) {
    if (!row.value.some((c) => c.authorId === userId)) continue;
    await writeJson(db, row.key, row.value.map((c) => (c.authorId === userId ? { ...c, authorName: deletedName } : c)));
  }
}

/** Removes every lifecycle row for a post (used when the post is deleted for good). */
// --- Per-post comments open/closed: only a closed post stores a row, so
// every existing post stays open with no migration or backfill. ---
const commentsClosedKey = (postId: string) => `comments_closed:${postId}`;

export async function getCommentsOpen(db: MayoDB, postId: string): Promise<boolean> {
  return (await readJson<boolean>(db, commentsClosedKey(postId))) !== true;
}

/** Which of these posts have comments closed (one query for a list page). */
export async function closedCommentPostIds(db: MayoDB, postIds: string[]): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select({ key: siteSettings.key }).from(siteSettings)
    .where(inArray(siteSettings.key, postIds.map(commentsClosedKey))));
  return new Set(rows.map((r) => r.key.slice('comments_closed:'.length)));
}

export async function setCommentsOpen(db: MayoDB, postId: string, open: boolean): Promise<void> {
  if (open) await deleteKey(db, commentsClosedKey(postId));
  else await writeJson(db, commentsClosedKey(postId), true);
}

export async function clearPostLifecycle(db: MayoDB, postId: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(like(siteSettings.key, `post_autosave:${postId}:%`)));
  for (const key of [lockKey(postId), scheduledChangeKey(postId), assignmentKey(postId), reviewKey(postId), commentsClosedKey(postId)]) {
    await deleteKey(db, key);
  }
}
