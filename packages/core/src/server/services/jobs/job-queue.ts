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
import { sendMail, isEmailConfigured } from '../email/mailer.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';
import { scheduleNextPublishJob } from '../content/scheduler.js';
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
  lockedAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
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

export type JobHandler = (payload: unknown, db: MayoDB) => Promise<void> | void;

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
    lockedAt: row.lockedAt,
    completedAt: row.completedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function enqueueJob(
  db: MayoDB,
  options: {
    type: string;
    payload?: unknown;
    runAt?: string;
    maxAttempts?: number;
  }
): Promise<JobDTO> {
  const nowIso = new Date().toISOString();
  const id = randomUUID();
  const runAt = options.runAt ?? nowIso;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);

  await execRun(db.insert(backgroundJobs)
    .values({
      id,
      type: options.type,
      payloadJson: JSON.stringify(options.payload ?? {}),
      status: 'pending',
      attempts: 0,
      maxAttempts,
      runAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    }));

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
    .set({ status: 'dead', attempts: sql`${backgroundJobs.attempts} + 1`, lockedAt: null, lastError: INTERRUPTED_ERROR, updatedAt: nowIso })
    .where(and(stale, gte(sql`${backgroundJobs.attempts} + 1`, backgroundJobs.maxAttempts))));
  await execRun(db.update(backgroundJobs)
    .set({ status: 'failed', attempts: sql`${backgroundJobs.attempts} + 1`, runAt: nowIso, lockedAt: null, lastError: INTERRUPTED_ERROR, updatedAt: nowIso })
    .where(stale));
}

export async function processNextJob(
  db: MayoDB,
  nowIso: string = new Date().toISOString()
): Promise<JobDTO | null> {
  await recoverStaleJobs(db, nowIso);
  // Claim one due job atomically inside a transaction
  const claimed = await execTransaction(db, async (tx) => {
    const candidate = await execGet(tx
      .select()
      .from(backgroundJobs)
      .where(and(inArray(backgroundJobs.status, ['pending', 'failed']), lte(backgroundJobs.runAt, nowIso)))
      .orderBy(backgroundJobs.runAt)
      .limit(1));

    if (!candidate) return null;

    const updated = await execUpdateReturning(tx
      .update(backgroundJobs)
      .set({
        status: 'running',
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

    return updated ?? null;
  });

  if (!claimed) return null;

  // Lease fence: only the worker still holding this exact claim may record the outcome. If the job went
  // stale and another worker re-claimed it, this (late) worker's result is dropped.
  const holdsLease = and(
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
    await handler(payload, db);

    const finishedIso = new Date().toISOString();
    await execRun(db.update(backgroundJobs)
      .set({
        status: 'completed',
        attempts: nextAttempts,
        completedAt: finishedIso,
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
        lockedAt: null,
        lastError: errMsg,
        updatedAt: failedIso,
      })
      .where(holdsLease));
    // Job type and error only (payloads can hold private data).
    fireHook('job_failed', { jobId: claimed.id, type: claimed.type, attempts: nextAttempts, dead: isDead, error: errMsg.slice(0, 500) });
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
 * Emails the active super-admins when a job runs out of retries. At most one mail per job type per hour,
 * so a failing recurring job cannot flood inboxes. The payload is never included. Never throws.
 */
export async function notifyDeadJob(db: MayoDB, type: string, attempts: number, error: string): Promise<boolean> {
  try {
    const now = Date.now();
    const last = lastDeadNotice.get(type);
    if (last !== undefined && now - last < DEAD_NOTICE_INTERVAL_MS) return false;
    if (!isEmailConfigured()) return false;
    lastDeadNotice.set(type, now);
    const admins = await execAll(db.select({ email: users.email }).from(users)
      .where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'))));
    for (const a of admins) {
      await sendMail({
        to: a.email,
        subject: `Background job "${type}" failed permanently`,
        text: [
          `The background job type "${type}" ran out of retries after ${attempts} attempts.`,
          '',
          `Last error: ${error.slice(0, 300)}`,
          '',
          'Review it under Admin → Tools → Jobs, where you can retry or delete it.',
        ].join('\n'),
      });
    }
    return admins.length > 0;
  } catch {
    return false;
  }
}

/** Set while the worker is stopping: the running job finishes, no new job is claimed. */
let workerStopping = false;

export async function drainJobQueue(db: MayoDB, maxJobs: number = 20): Promise<number> {
  let processed = 0;
  for (let i = 0; i < maxJobs; i++) {
    if (workerStopping) break;
    const job = await processNextJob(db);
    if (!job) break;
    processed += 1;
  }
  return processed;
}

const PRUNE_EVERY_MS = 60 * 60 * 1000;
const KEEP_COMPLETED_MS = 7 * 24 * 60 * 60 * 1000;

/** Deletes completed jobs finished before `olderThanIso`. */
export async function pruneCompletedJobs(db: MayoDB, olderThanIso: string): Promise<void> {
  await execRun(db.delete(backgroundJobs)
    .where(and(eq(backgroundJobs.status, 'completed'), lt(backgroundJobs.completedAt, olderThanIso))));
}

/** Every server drains the queue (claims are atomic); only the lease holder does the singleton chores. */
export async function runWorkerCycle(db: MayoDB, prune: boolean): Promise<void> {
  if (await holdsSingletonLease()) {
    // Re-seed the recurring publish job if it was lost (e.g. it went dead before this fix).
    await scheduleNextPublishJob(db);
    if (prune) {
      await pruneCompletedJobs(db, new Date(Date.now() - KEEP_COMPLETED_MS).toISOString());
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
