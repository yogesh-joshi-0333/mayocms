/**
 * @module services/jobs/job-queue.ts
 * @description SQLite-backed background job queue with atomic claiming,
 * exponential backoff retries, dead-letter state, and worker polling.
 */

import { fireHook } from '../plugins/core-hooks.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import { getDatabase, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction, execUpdateReturning } from '../../db/async-adapter.js';
import { backgroundJobs, users } from '../../db/schema.js';
import { notify } from '../notifications/notification-service.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';
import { scheduleNextPublishJob } from '../content/scheduler.js';
import { purgeExpiredIdempotencyKeys } from '../http/idempotency.js';
import { getSharedState, holdsSingletonLease } from '../shared/shared-state.js';

const jobLogger = createLogger();

export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'dead';

export interface JobDTO {
  id: string;
  type: string;
  payload: unknown;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  /** De-duplication key while the job waits; freed when a worker claims it. Never the lease token. */
  uniqueKey: string | null;
  lockedAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A job definition the queue refuses before anything is stored. */
export class JobValidationError extends Error {
  readonly code = 'JOB_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'JobValidationError';
  }
}

export const MAX_JOB_TYPE_LENGTH = 200;
export const MAX_JOB_UNIQUE_KEY_LENGTH = 200;
export const MAX_JOB_ATTEMPTS = 25;
/** Payloads are instructions (ids, small data), never documents; media/webhook payloads are far below this. */
export const MAX_JOB_PAYLOAD_BYTES = 256 * 1024;
const JOB_TYPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]*$/;

const JOB_UNIQUE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._/-]*$/;

function assertValidUniqueKey(uniqueKey: string): void {
  if (
    typeof uniqueKey !== 'string' ||
    uniqueKey.length > MAX_JOB_UNIQUE_KEY_LENGTH ||
    !JOB_UNIQUE_KEY_PATTERN.test(uniqueKey)
  ) {
    throw new JobValidationError(
      `Job uniqueKey must be 1-${MAX_JOB_UNIQUE_KEY_LENGTH} characters of letters, digits, ':', '.', '_', '/' or '-', starting with a letter or digit.`
    );
  }
}

function assertValidJobType(type: string): void {
  if (typeof type !== 'string' || type.length > MAX_JOB_TYPE_LENGTH || !JOB_TYPE_PATTERN.test(type)) {
    throw new JobValidationError(
      `Job type must be 1-${MAX_JOB_TYPE_LENGTH} characters of letters, digits, ':', '.', '_' or '-', starting with a letter or digit.`
    );
  }
}

/** Per-type run limits (ms). No entry = no limit (the stale-job recovery still applies). */
const jobTimeouts = new Map<string, number>();

/** Sets (or with null, removes) the run limit for one job type. Past it the job fails with JOB_TIMEOUT. */
export function setJobTimeout(type: string, timeoutMs: number | null): void {
  assertValidJobType(type);
  if (timeoutMs === null) {
    jobTimeouts.delete(type);
    return;
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
    throw new JobValidationError('Job timeout must be a positive number of milliseconds, or null to remove it.');
  }
  jobTimeouts.set(type, Math.floor(timeoutMs));
}

export function getJobTimeout(type: string): number | null {
  return jobTimeouts.get(type) ?? null;
}

export function clearJobTimeouts(): void {
  jobTimeouts.clear();
}

class JobTimeoutError extends Error {
  readonly code = 'JOB_TIMEOUT';
  constructor(type: string, timeoutMs: number) {
    super(`JOB_TIMEOUT: job type '${type}' ran longer than ${timeoutMs} ms and was given up on.`);
    this.name = 'JobTimeoutError';
  }
}

/** Retry delays (ms) per job type, indexed by attempt number; the last entry repeats. */
const retryPolicies = new Map<string, number[]>();

export function setJobRetryPolicy(type: string, delaysMs: number[]): void {
  if (delaysMs.length === 0) retryPolicies.delete(type);
  else retryPolicies.set(type, delaysMs.map((d) => Math.max(0, d)));
}

export function clearJobRetryPolicies(): void {
  retryPolicies.clear();
}

function backoffFor(type: string, attempt: number): number {
  const policy = retryPolicies.get(type);
  if (policy) return policy[Math.min(attempt, policy.length) - 1] ?? 0;
  return Math.min(60_000, Math.pow(2, attempt) * 1000);
}

const SECRET_KEY = /pass(word)?|secret|token|api[_-]?key|authorization|cookie|signature|private/i;

/** Copy of a payload with values of secret-looking keys replaced, for the admin API. */
export function redactPayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (Array.isArray(value)) return value.map((v) => redactPayload(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '[redacted]' : redactPayload(v, depth + 1);
    }
    return out;
  }
  return value;
}

export interface JobContext {
  jobId: string;
  type: string;
  /** 1-based number of this run. */
  attempt: number;
  /** Aborted when the per-type timeout (setJobTimeout) passes; long handlers should stop work on abort. */
  signal: AbortSignal;
}

export type JobHandler = (payload: unknown, db: MayoDB, ctx: JobContext) => Promise<void> | void;

const handlers = new Map<string, JobHandler>();

export function registerJobHandler(type: string, handler: JobHandler): void {
  handlers.set(type, handler);
}

export function clearJobHandlers(): void {
  handlers.clear();
}

function toJobDTO(row: typeof backgroundJobs.$inferSelect): JobDTO {
  let payload: unknown = {};
  try {
    payload = JSON.parse(row.payloadJson);
  } catch {
    payload = {};
  }
  return {
    id: row.id,
    type: row.type,
    payload: redactPayload(payload),
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    runAt: row.runAt,
    uniqueKey: row.uniqueKey ?? null,
    lockedAt: row.lockedAt,
    completedAt: row.completedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Queues a job. With `uniqueKey`, at most one job with that key waits in the
 * queue: enqueueing the same key again while it is pending returns the
 * waiting job unchanged (its payload and runAt win), even when two servers
 * enqueue at the same moment — the unique index decides, the loser reads the
 * winner back. Claiming frees the key, so a recurring handler can queue its
 * next run while it runs; a failed job keeps no key (the next run may
 * already be queued), but still retries by status as before.
 */
export async function enqueueJob(
  db: MayoDB,
  options: {
    type: string;
    payload?: unknown;
    runAt?: string;
    maxAttempts?: number;
    uniqueKey?: string;
  }
): Promise<JobDTO> {
  assertValidJobType(options.type);
  if (options.uniqueKey !== undefined) assertValidUniqueKey(options.uniqueKey);
  if (options.runAt !== undefined && !Number.isFinite(Date.parse(options.runAt))) {
    throw new JobValidationError('Job runAt must be a valid date/time.');
  }
  if (
    options.maxAttempts !== undefined &&
    (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1 || options.maxAttempts > MAX_JOB_ATTEMPTS)
  ) {
    throw new JobValidationError(`Job maxAttempts must be a whole number from 1 to ${MAX_JOB_ATTEMPTS}.`);
  }
  let payloadJson: string;
  try {
    payloadJson = JSON.stringify(options.payload ?? {});
  } catch {
    throw new JobValidationError('Job payload must be JSON-serialisable data.');
  }
  if (Buffer.byteLength(payloadJson, 'utf8') > MAX_JOB_PAYLOAD_BYTES) {
    throw new JobValidationError(`Job payload is larger than ${MAX_JOB_PAYLOAD_BYTES} bytes; store the data and pass its id.`);
  }
  const nowIso = new Date().toISOString();
  const id = randomUUID();
  const runAt = options.runAt ?? nowIso;
  const maxAttempts = options.maxAttempts ?? 3;

  try {
    await execRun(db.insert(backgroundJobs)
      .values({
        id,
        type: options.type,
        payloadJson,
        status: 'pending',
        attempts: 0,
        maxAttempts,
        runAt,
        uniqueKey: options.uniqueKey ?? null,
        createdAt: nowIso,
        updatedAt: nowIso,
      }));
  } catch (err) {
    // A concurrent enqueue with the same uniqueKey won the unique index:
    // return that waiting job instead of queueing a second copy.
    if (options.uniqueKey !== undefined) {
      const existing = await execGet(
        db.select().from(backgroundJobs).where(eq(backgroundJobs.uniqueKey, options.uniqueKey))
      );
      if (existing) return toJobDTO(existing);
    }
    throw err;
  }

  const row = (await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id))))!;
  return toJobDTO(row);
}

export async function listJobs(
  db: MayoDB,
  options: { status?: JobStatus; type?: string; limit?: number } = {}
): Promise<JobDTO[]> {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const conditions = [];
  if (options.status) conditions.push(eq(backgroundJobs.status, options.status));
  if (options.type) conditions.push(eq(backgroundJobs.type, options.type));

  const query =
    conditions.length > 0
      ? db.select().from(backgroundJobs).where(and(...conditions))
      : db.select().from(backgroundJobs);

  return (await execAll(query.orderBy(desc(backgroundJobs.createdAt)).limit(limit))).map(toJobDTO);
}

/** Puts a job back in the queue. A job that is running now is left alone ('running'), so it cannot run twice. */
export async function retryJob(db: MayoDB, id: string): Promise<JobDTO | null | 'running'> {
  const existing = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  if (!existing) return null;
  if (existing.status === 'running') return 'running';

  const nowIso = new Date().toISOString();
  await execRun(db.update(backgroundJobs)
    .set({
      status: 'pending',
      attempts: 0,
      runAt: nowIso,
      leaseToken: null,
      lockedAt: null,
      lastError: null,
      updatedAt: nowIso,
    })
    .where(and(eq(backgroundJobs.id, id), sql`${backgroundJobs.status} <> 'running'`)));

  const updated = (await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id))))!;
  // It started between the check and the update: nothing was changed.
  if (updated.status === 'running') return 'running';
  return toJobDTO(updated);
}

/** Removes a job that is not running (cancel pending/failed, or delete dead/completed). */
export async function deleteJob(db: MayoDB, id: string): Promise<'deleted' | 'not_found' | 'running'> {
  const existing = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  if (!existing) return 'not_found';
  if (existing.status === 'running') return 'running';
  await execRun(db.delete(backgroundJobs)
    .where(and(eq(backgroundJobs.id, id), sql`${backgroundJobs.status} <> 'running'`)));
  return 'deleted';
}

/** Deletes every dead job (optionally of one type). Returns how many were removed. */
export async function purgeDeadJobs(db: MayoDB, type?: string): Promise<number> {
  const where = type
    ? and(eq(backgroundJobs.status, 'dead'), eq(backgroundJobs.type, type))
    : eq(backgroundJobs.status, 'dead');
  const rows = await execAll(db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(where));
  if (rows.length === 0) return 0;
  await execRun(db.delete(backgroundJobs).where(where));
  return rows.length;
}

/**
 * Cancels a job that has not finished: only pending/failed jobs can be cancelled.
 * Completed/dead jobs are history (delete them instead); a running job is left to finish.
 */
export async function cancelJob(
  db: MayoDB,
  id: string
): Promise<'cancelled' | 'not_found' | 'running' | 'not_cancellable'> {
  const existing = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  if (!existing) return 'not_found';
  if (existing.status === 'running') return 'running';
  if (existing.status !== 'pending' && existing.status !== 'failed') return 'not_cancellable';
  await execRun(db.delete(backgroundJobs)
    .where(and(eq(backgroundJobs.id, id), inArray(backgroundJobs.status, ['pending', 'failed']))));
  const after = await execGet(db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  // It started between the check and the delete: nothing was removed.
  return after ? 'running' : 'cancelled';
}

export interface JobStats {
  total: number;
  byStatus: Record<JobStatus, number>;
  byType: Array<{ type: string; total: number; pending: number; failed: number; dead: number }>;
  oldestPendingAt: string | null;
  oldestPendingAgeSeconds: number | null;
  oldestRunningAt: string | null;
  oldestRunningAgeSeconds: number | null;
}

function ageSeconds(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const t = Date.parse(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  return Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / 1000)) : null;
}

/** Whole-queue counts for the admin jobs card and monitoring (the job list itself is capped). */
export async function getJobStats(db: MayoDB, nowMs: number = Date.now()): Promise<JobStats> {
  const byStatus: Record<JobStatus, number> = { pending: 0, running: 0, completed: 0, failed: 0, dead: 0 };
  const typeRows = await execAll<{ type: string; status: JobStatus; n: number | string }>(
    db
      .select({ type: backgroundJobs.type, status: backgroundJobs.status, n: sql<number>`count(*)` })
      .from(backgroundJobs)
      .groupBy(backgroundJobs.type, backgroundJobs.status)
  );
  const types = new Map<string, JobStats['byType'][number]>();
  let total = 0;
  for (const row of typeRows) {
    const n = Number(row.n);
    total += n;
    if (row.status in byStatus) byStatus[row.status] += n;
    const entry = types.get(row.type) ?? { type: row.type, total: 0, pending: 0, failed: 0, dead: 0 };
    entry.total += n;
    if (row.status === 'pending' || row.status === 'failed' || row.status === 'dead') entry[row.status] += n;
    types.set(row.type, entry);
  }
  const oldestPendingRows = await execAll<{ v: string | null }>(
    db
      .select({ v: sql<string | null>`min(${backgroundJobs.runAt})` })
      .from(backgroundJobs)
      .where(eq(backgroundJobs.status, 'pending'))
  );
  const oldestRunningRows = await execAll<{ v: string | null }>(
    db
      .select({ v: sql<string | null>`min(${backgroundJobs.lockedAt})` })
      .from(backgroundJobs)
      .where(eq(backgroundJobs.status, 'running'))
  );
  const oldestPendingAt = oldestPendingRows[0]?.v ?? null;
  const oldestRunningAt = oldestRunningRows[0]?.v ?? null;
  return {
    total,
    byStatus,
    byType: [...types.values()].sort((a, b) => b.total - a.total || a.type.localeCompare(b.type)),
    oldestPendingAt,
    oldestPendingAgeSeconds: ageSeconds(oldestPendingAt, nowMs),
    oldestRunningAt,
    oldestRunningAgeSeconds: ageSeconds(oldestRunningAt, nowMs),
  };
}

/**
 * A job still 'running' this long after it was claimed was cut off (the server
 * stopped or crashed mid-run). No built-in or plugin job runs anywhere near this
 * long (outbound requests time out after seconds), so another live server is
 * not still working on it.
 */
export const STALE_RUNNING_JOB_MS = 15 * 60 * 1000;
const INTERRUPTED_ERROR = 'Interrupted: the server stopped while this job was running.';

/**
 * Hands interrupted jobs back to the queue: the cut-off run counts as an
 * attempt, so a job that kills the server every time still ends up 'dead'.
 */
export async function recoverStaleJobs(db: MayoDB, nowIso: string = new Date().toISOString()): Promise<void> {
  const cutoffIso = new Date(Date.parse(nowIso) - STALE_RUNNING_JOB_MS).toISOString();
  const stale = and(eq(backgroundJobs.status, 'running'), lt(backgroundJobs.lockedAt, cutoffIso));
  await execRun(db.update(backgroundJobs)
    .set({ status: 'dead', attempts: sql`${backgroundJobs.attempts} + 1`, leaseToken: null, lockedAt: null, lastError: INTERRUPTED_ERROR, updatedAt: nowIso })
    .where(and(stale, gte(sql`${backgroundJobs.attempts} + 1`, backgroundJobs.maxAttempts))));
  await execRun(db.update(backgroundJobs)
    .set({ status: 'failed', attempts: sql`${backgroundJobs.attempts} + 1`, runAt: nowIso, leaseToken: null, lockedAt: null, lastError: INTERRUPTED_ERROR, updatedAt: nowIso })
    .where(stale));
}

export async function processNextJob(
  db: MayoDB,
  nowIso: string = new Date().toISOString(),
  options: { types?: string[] } = {}
): Promise<JobDTO | null> {
  await recoverStaleJobs(db, nowIso);
  const typeFilter = options.types && options.types.length > 0 ? inArray(backgroundJobs.type, options.types) : undefined;
  // Claim one due job atomically inside a transaction
  const claimOnce = () => execTransaction(db, async (tx) => {
    const candidate = await execGet(tx
      .select()
      .from(backgroundJobs)
      .where(and(inArray(backgroundJobs.status, ['pending', 'failed']), lte(backgroundJobs.runAt, nowIso), typeFilter))
      .orderBy(backgroundJobs.runAt)
      .limit(1));

    if (!candidate) return null;

    const taken = await execUpdateReturning(tx
      .update(backgroundJobs)
      .set({
        status: 'running',
        // A fresh lease token per claim: the outcome fence below matches on
        // this token, not on lockedAt, so a re-claim in the same millisecond
        // (or with a skewed clock) still fences the previous worker out.
        // Claiming also frees the uniqueKey for the next occurrence.
        leaseToken: randomUUID(),
        uniqueKey: null,
        lockedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(backgroundJobs.id, candidate.id),
          inArray(backgroundJobs.status, ['pending', 'failed'])
        )
      ),
      () => tx.select().from(backgroundJobs).where(eq(backgroundJobs.id, candidate.id)));

    // Another worker took this job between the read and the update: look for the next one.
    return taken ?? ('lost' as const);
  });
  let claimed = await claimOnce();
  while (claimed === 'lost') claimed = await claimOnce();

  if (!claimed) return null;

  // Lease fence: only the worker still holding this exact claim may record the outcome. If the job went
  // stale and another worker re-claimed it (new lease token), this (late) worker's result is dropped.
  // Rows claimed before lease tokens existed have none; those keep the old lockedAt fence.
  const holdsLease = claimed.leaseToken
    ? and(
        eq(backgroundJobs.id, claimed.id),
        eq(backgroundJobs.status, 'running'),
        eq(backgroundJobs.leaseToken, claimed.leaseToken)
      )
    : and(
        eq(backgroundJobs.id, claimed.id),
        eq(backgroundJobs.status, 'running'),
        eq(backgroundJobs.lockedAt, claimed.lockedAt ?? nowIso)
      );
  const handler = handlers.get(claimed.type);
  const nextAttempts = claimed.attempts + 1;

  try {
    if (!handler) {
      throw new Error(`No handler registered for job type '${claimed.type}'.`);
    }
    const payload = JSON.parse(claimed.payloadJson) as unknown;
    const controller = new AbortController();
    const ctx: JobContext = { jobId: claimed.id, type: claimed.type, attempt: nextAttempts, signal: controller.signal };
    const timeoutMs = getJobTimeout(claimed.type);
    if (timeoutMs === null) {
      await handler(payload, db, ctx);
    } else {
      // The handler cannot be killed, so past the limit it is abandoned: its signal
      // aborts, the outcome is recorded as JOB_TIMEOUT, and a late settle is ignored
      // (the lease fence also stops it overwriting a newer claim).
      let timer: NodeJS.Timeout | undefined;
      let runError: unknown;
      let runFailed = false;
      const run = Promise.resolve()
        .then(() => handler(payload, db, ctx))
        .catch((err: unknown) => {
          // Kept, not rethrown: after a timeout nobody awaits this promise, and an
          // unhandled rejection from the abandoned handler must not crash the server.
          runFailed = true;
          runError = err;
        });
      try {
        await Promise.race([
          run,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new JobTimeoutError(claimed.type, timeoutMs));
            }, timeoutMs);
            timer.unref();
          }),
        ]);
        if (runFailed) throw runError;
      } finally {
        clearTimeout(timer);
      }
    }

    const finishedIso = new Date().toISOString();
    await execRun(db.update(backgroundJobs)
      .set({
        status: 'completed',
        attempts: nextAttempts,
        completedAt: finishedIso,
        leaseToken: null,
        lockedAt: null,
        lastError: null,
        updatedAt: finishedIso,
      })
      .where(holdsLease));
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const failedIso = new Date().toISOString();
    const isDead = nextAttempts >= claimed.maxAttempts;
    const backoffMs = backoffFor(claimed.type, nextAttempts);
    const nextRunAt = new Date(Date.now() + backoffMs).toISOString();

    await execRun(db.update(backgroundJobs)
      .set({
        status: isDead ? 'dead' : 'failed',
        attempts: nextAttempts,
        runAt: isDead ? claimed.runAt : nextRunAt,
        leaseToken: null,
        lockedAt: null,
        lastError: errMsg,
        updatedAt: failedIso,
      })
      .where(holdsLease));
    // Job type and error only (payloads can hold private data).
    fireHook('job_failed', {
      jobId: claimed.id,
      type: claimed.type,
      attempts: nextAttempts,
      dead: isDead,
      error: errMsg.slice(0, 500),
      ...(err instanceof JobTimeoutError ? { code: err.code } : {}),
    });
    if (isDead) void notifyDeadJob(db, claimed.type, nextAttempts, errMsg);
  }

  const finalRow = (await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, claimed.id))))!;
  return toJobDTO(finalRow);
}

const DEAD_NOTICE_INTERVAL_MS = 60 * 60 * 1000;
const lastDeadNotice = new Map<string, number>();

/** Test hook: forget which job types were already announced. */
export function resetDeadJobNotices(): void { lastDeadNotice.clear(); }

/**
 * Tells the active super-admins when a job runs out of retries: bell row plus
 * email per each person's preference (tasks 79/80). At most one notice per job
 * type per hour, so a failing recurring job cannot flood inboxes. The payload
 * is never included. Never throws.
 */
export async function notifyDeadJob(db: MayoDB, type: string, attempts: number, error: string): Promise<boolean> {
  try {
    const now = Date.now();
    const last = lastDeadNotice.get(type);
    if (last !== undefined && now - last < DEAD_NOTICE_INTERVAL_MS) return false;
    lastDeadNotice.set(type, now);
    const admins = await execAll(db.select({ id: users.id }).from(users)
      .where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'))));
    if (admins.length === 0) return false;
    const result = await notify(db, {
      userIds: admins.map((a) => a.id),
      category: 'jobs',
      title: `Background job "${type}" failed permanently`,
      body: `The background job type "${type}" ran out of retries after ${attempts} attempts. Last error: ${error.slice(0, 300)} Review it under Admin → Tools → Jobs, where you can retry or delete it.`,
      link: '/admin/tools',
    });
    return result.created > 0;
  } catch (err) {
    jobLogger.error({ err, type }, 'Dead-job notification failed');
    return false;
  }
}

/** Set while the worker is stopping: the running job finishes, no new job is claimed. */
let workerStopping = false;

export const MAX_DRAIN_CONCURRENCY = 8;

/**
 * Runs up to `maxJobs` due jobs. Default is one at a time (the worker's behaviour);
 * a caller may raise `concurrency` (claims are atomic, so no job runs twice) and/or
 * restrict to `types` to drain one queue of work without touching the rest.
 */
export async function drainJobQueue(
  db: MayoDB,
  maxJobs: number = 20,
  options: { concurrency?: number; types?: string[] } = {}
): Promise<number> {
  const concurrency = Math.min(
    MAX_DRAIN_CONCURRENCY,
    Math.max(1, Math.floor(options.concurrency ?? 1) || 1)
  );
  let reserved = 0;
  let processed = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (workerStopping || reserved >= maxJobs) return;
      reserved += 1;
      const job = await processNextJob(db, new Date().toISOString(), { types: options.types });
      if (!job) {
        reserved -= 1;
        return;
      }
      processed += 1;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return processed;
}

const PRUNE_EVERY_MS = 60 * 60 * 1000;
const KEEP_COMPLETED_MS = 7 * 24 * 60 * 60 * 1000;

/** Deletes completed jobs finished before `olderThanIso`. Returns how many were removed. */
export async function pruneCompletedJobs(db: MayoDB, olderThanIso: string): Promise<number> {
  const where = and(eq(backgroundJobs.status, 'completed'), lt(backgroundJobs.completedAt, olderThanIso));
  const rows = await execAll(db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(where));
  if (rows.length === 0) return 0;
  await execRun(db.delete(backgroundJobs).where(where));
  return rows.length;
}

/** Same as pruneCompletedJobs, named like purgeDeadJobs for the admin API. */
export const purgeCompletedJobs = pruneCompletedJobs;

/** Every server drains the queue (claims are atomic); only the lease holder does the singleton chores. */
export async function runWorkerCycle(db: MayoDB, prune: boolean): Promise<void> {
  if (await holdsSingletonLease()) {
    // Re-seed the recurring publish job if it was lost (e.g. it went dead before this fix).
    await scheduleNextPublishJob(db);
    if (prune) {
      await pruneCompletedJobs(db, new Date(Date.now() - KEEP_COMPLETED_MS).toISOString());
      await purgeExpiredIdempotencyKeys(db);
      await getSharedState().cleanup();
      // Hourly check; sends at most once a week and only when an admin opted in.
      const { maybeSendTelemetry } = await import('../system/telemetry.js');
      await maybeSendTelemetry(db);
    }
  }
  await drainJobQueue(db);
}

/**
 * Starts the polling worker. The returned stop function stops claiming new jobs
 * and resolves once the cycle in flight has finished (or after `graceMs`), so the
 * caller can close the database without cutting a running job off.
 */
export function startJobWorker(intervalMs: number = 5_000): (graceMs?: number) => Promise<void> {
  workerStopping = false;
  let active = false;
  let current: Promise<void> | null = null;
  let lastPruneAt = 0;
  const timer = setInterval(() => {
    if (active) return;
    try {
      const baseDir = getSiteDir();
      if (!existsSync(join(baseDir, 'data', 'installed.lock'))) return;
      const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
      const { db } = getDatabase(dbPath);
      active = true;
      const prune = Date.now() - lastPruneAt >= PRUNE_EVERY_MS;
      if (prune) lastPruneAt = Date.now();
      current = runWorkerCycle(db, prune)
        .catch((err: unknown) => {
          jobLogger.error({ err }, 'Background job worker cycle failed');
        })
        .finally(() => {
          active = false;
        });
    } catch {
      active = false;
    }
  }, intervalMs);

  timer.unref();
  return async (graceMs: number = 8_000) => {
    clearInterval(timer);
    workerStopping = true;
    if (!current || !active) return;
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      current,
      new Promise<void>((done) => { grace = setTimeout(done, graceMs); }),
    ]);
    clearTimeout(grace);
  };
}
