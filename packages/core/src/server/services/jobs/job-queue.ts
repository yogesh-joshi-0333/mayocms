/**
 * @module services/jobs/job-queue.ts
 * @description SQLite-backed background job queue with atomic claiming,
 * exponential backoff retries, dead-letter state, and worker polling.
 */

import { fireHook } from '../plugins/core-hooks.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, or, sql, notInArray } from 'drizzle-orm';
import { getDatabase, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction, execUpdateReturning } from '../../db/async-adapter.js';
import { backgroundJobs, users, siteSettings } from '../../db/schema.js';
import { notify } from '../notifications/notification-service.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';
import { scheduleNextPublishJob } from '../content/scheduler.js';
import { purgeExpiredIdempotencyKeys } from '../http/idempotency.js';
import { getSharedState, holdsSingletonLease } from '../shared/shared-state.js';
import { getJobsPauseState } from './job-pause.js';
import { scrubLine, scrubProviderKeys } from '../system/diagnostics.js';
import { readOpsRetention } from '../system/ops-retention.js';
import { recordHeartbeat } from './cron-heartbeat.js';
import { getPausedJobTypes } from './job-type-pause.js';
import { readWorkerSettings } from './worker-settings.js';
import { readRetrySettings } from './retry-settings.js';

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
  /** Higher runs first among due jobs (task 160); 0 = normal. */
  priority: number;
  /** Named queue (task 160). */
  queue: string;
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
/** Priority bounds (task 160): enough room for urgent/normal/bulk without a runaway value starving the queue forever. */
export const MIN_JOB_PRIORITY = -100;
export const MAX_JOB_PRIORITY = 100;
export const DEFAULT_JOB_QUEUE = 'default';
const JOB_QUEUE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

/** True when a queue name is one enqueueJob will accept (routes check filters with this, so junk is a 400, not a 500). */
export function isValidJobQueue(queue: unknown): queue is string {
  return typeof queue === 'string' && JOB_QUEUE_PATTERN.test(queue);
}

/** A queue name, checked; throws JobValidationError on junk. */
export function assertValidJobQueue(queue: string): string {
  if (!isValidJobQueue(queue)) {
    throw new JobValidationError('Job queue must be 1-64 characters of lower-case letters, digits, "_" or "-", starting with a letter.');
  }
  return queue;
}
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
  if (!isValidJobType(type)) {
    throw new JobValidationError(
      `Job type must be 1-${MAX_JOB_TYPE_LENGTH} characters of letters, digits, ':', '.', '_' or '-', starting with a letter or digit.`
    );
  }
}

/** True when a job type name is one the queue will accept (routes and the CLI check before querying). */
export function isValidJobType(type: unknown): type is string {
  return typeof type === 'string' && type.length <= MAX_JOB_TYPE_LENGTH && JOB_TYPE_PATTERN.test(type);
}

/** A job may be scheduled at most this far ahead; further is a typo, not a plan. */
export const MAX_JOB_RUN_AT_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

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
  assertValidJobType(type);
  const clean = delaysMs.filter((d) => Number.isFinite(d)).map((d) => Math.min(7 * 24 * 60 * 60 * 1000, Math.max(0, Math.floor(d))));
  if (clean.length === 0) retryPolicies.delete(type);
  else retryPolicies.set(type, clean);
}

/** The retry delays registered for a job type, or null when the default backoff applies. */
export function getJobRetryPolicy(type: string): number[] | null {
  const policy = retryPolicies.get(type);
  return policy ? [...policy] : null;
}

export function clearJobRetryPolicies(): void {
  retryPolicies.clear();
}

/** Per-type retry policies registered in code, for the admin/CLI policy view. */
export function listJobRetryPolicies(): Array<{ type: string; delaysMs: number[] }> {
  return [...retryPolicies.entries()]
    .map(([type, delaysMs]) => ({ type, delaysMs: [...delaysMs] }))
    .sort((a, b) => a.type.localeCompare(b.type));
}

/**
 * Wait before the next try: a per-type policy registered in code wins;
 * otherwise the wait doubles each try up to the owner's cap (60 seconds by
 * default, the old fixed cap). A nonsense cap falls back to 60 seconds.
 */
export function jobBackoffMs(type: string, attempt: number, capMs: number = 60_000): number {
  // Attempts are 1-based; a damaged count must still give a real wait,
  // never NaN (which would make the next run time throw when stored).
  const tries = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  const policy = retryPolicies.get(type);
  if (policy) return policy[Math.min(tries, policy.length) - 1] ?? 0;
  const cap = Number.isFinite(capMs) && capMs > 0 ? capMs : 60_000;
  return Math.min(cap, Math.pow(2, tries) * 1000);
}

const SECRET_KEY =
  /pass(word)?|secret|token|api[_-]?key|access[_-]?key|authorization|cookie|signature|private|session|csrf|credential|(^|[_-])(auth|dsn)([_-]|$)|database[_-]?url|connection[_-]?string/i;
const SECRET_KEY_WORD =
  /(^|[_-])(otp|pin|mfa|totp|2fa)([_-]|$)|^(otp|pin|mfa|totp)(code)?$|^(verification|reset|one[-_]?time|recovery|backup|security|access|auth|invite|two[-_]?factor)(code|[_-]code)?$/i;
/** Key-shaped names (signingKey, ssh_key, key) and other credential names the broad pattern misses. */
const SECRET_KEY_NAME = /(?:^|[_-])key$|Key$|dsn$|Dsn$|magic[-_]?link|^(salt|hmac|jwt|bearer)$|basic[-_]?auth/i;
/** A string that is itself a credential, whatever key it sits under. */
const SECRET_VALUE =
  /^\s*(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\s*$|^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@|^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Copy of a payload with values of secret-looking keys replaced, for the admin API. */
export function redactPayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') {
    if (SECRET_VALUE.test(value)) return '[redacted]';
    // A secret can hide in a URL query under an innocent key
    // (a callback URL carrying a token in its query string).
    if (/[?&][^=\s&]*(?:token|secret|password|passwd|auth|sig|signature|key|code|otp|pin|session|credential)[^=\s&]*=/i.test(value)) return scrubLine(value);
    return scrubProviderKeys(value);
  }
  if (Array.isArray(value)) return value.map((v) => redactPayload(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) || SECRET_KEY_WORD.test(k) || SECRET_KEY_NAME.test(k) ? '[redacted]' : redactPayload(v, depth + 1);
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
  assertValidJobType(type);
  if (typeof handler !== 'function') {
    throw new JobValidationError(`Job handler for '${type}' must be a function.`);
  }
  handlers.set(type, handler);
}

/** Job types this process can actually run (the CLI refuses the rest instead of burning their retries). */
export function listJobHandlerTypes(): string[] {
  return [...handlers.keys()].sort();
}

export function hasJobHandler(type: string): boolean {
  return handlers.has(type);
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
    priority: row.priority ?? 0,
    queue: row.queue ?? DEFAULT_JOB_QUEUE,
    uniqueKey: row.uniqueKey ?? null,
    lockedAt: row.lockedAt,
    completedAt: row.completedAt,
    lastError: row.lastError ? scrubLine(row.lastError) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// Claim order breaks equal priority/runAt ties by createdAt, then id. Ids
// are random, so jobs enqueued in the same millisecond would claim in
// random order unless createdAt itself is strictly increasing within this
// process. A burst can stamp createdAt a few milliseconds ahead of the
// clock; runAt keeps the real time, so nothing is delayed. Across servers
// the order stays best-effort, like the per-queue claim cap.
let lastEnqueueMs = 0;
function nextEnqueueStamp(): string {
  lastEnqueueMs = Math.max(Date.now(), lastEnqueueMs + 1);
  return new Date(lastEnqueueMs).toISOString();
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
    /** Higher runs first among due jobs (task 160); whole number -100..100, default 0. */
    priority?: number;
    /** Named queue (task 160), default 'default'. */
    queue?: string;
  }
): Promise<JobDTO> {
  assertValidJobType(options.type);
  if (options.uniqueKey !== undefined) assertValidUniqueKey(options.uniqueKey);
  if (options.runAt !== undefined && !Number.isFinite(Date.parse(options.runAt))) {
    throw new JobValidationError('Job runAt must be a valid date/time.');
  }
  if (options.runAt !== undefined && Date.parse(options.runAt) - Date.now() > MAX_JOB_RUN_AT_AHEAD_MS) {
    throw new JobValidationError('Job runAt is more than a year ahead; check the date.');
  }
  if (
    options.priority !== undefined &&
    (!Number.isInteger(options.priority) || options.priority < MIN_JOB_PRIORITY || options.priority > MAX_JOB_PRIORITY)
  ) {
    throw new JobValidationError(`Job priority must be a whole number from ${MIN_JOB_PRIORITY} to ${MAX_JOB_PRIORITY}.`);
  }
  const queue = options.queue === undefined ? DEFAULT_JOB_QUEUE : assertValidJobQueue(options.queue);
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
  // The owner's default tries apply only when the caller does not say
  // (webhook delivery, for example, passes its own and keeps it).
  const maxAttempts = options.maxAttempts ?? (await readRetrySettings(db)).defaultMaxAttempts;
  // Stamped after the await above, as close to the insert as possible, so
  // concurrent enqueues keep the order they actually reach the queue.
  const stampIso = nextEnqueueStamp();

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
        priority: options.priority ?? 0,
        queue,
        uniqueKey: options.uniqueKey ?? null,
        createdAt: stampIso,
        updatedAt: stampIso,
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

export type JobSortField = 'createdAt' | 'runAt' | 'attempts' | 'type';
export const JOB_SORT_FIELDS: JobSortField[] = ['createdAt', 'runAt', 'attempts', 'type'];

export interface JobListOptions {
  status?: JobStatus;
  type?: string;
  queue?: string;
  limit?: number;
  /** `overdue` = waiting past its run time; `upcoming` = waiting for a future run time. */
  due?: 'overdue' | 'upcoming';
  /** Case-insensitive substring of the type, unique key or last error. */
  search?: string;
  sort?: { field: JobSortField; direction: 'asc' | 'desc' };
  /** Clock override for the due filter (tests). */
  nowIso?: string;
}

export async function listJobs(db: MayoDB, options: JobListOptions = {}): Promise<JobDTO[]> {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const conditions = [];
  if (options.status) conditions.push(eq(backgroundJobs.status, options.status));
  if (options.type) conditions.push(eq(backgroundJobs.type, options.type));
  if (options.queue) conditions.push(eq(backgroundJobs.queue, assertValidJobQueue(options.queue)));
  if (options.due) {
    const nowIso = options.nowIso ?? new Date().toISOString();
    conditions.push(inArray(backgroundJobs.status, ['pending', 'failed']));
    conditions.push(options.due === 'overdue' ? lte(backgroundJobs.runAt, nowIso) : gt(backgroundJobs.runAt, nowIso));
  }
  if (options.search) {
    const needle = `%${options.search.replace(/[%_\\]/g, '\\$&')}%`;
    conditions.push(
      or(
        sql`lower(${backgroundJobs.type}) like lower(${needle})`,
        sql`lower(${backgroundJobs.uniqueKey}) like lower(${needle})`,
        sql`lower(${backgroundJobs.lastError}) like lower(${needle})`
      )
    );
  }
  const sortColumn =
    options.sort?.field === 'runAt'
      ? backgroundJobs.runAt
      : options.sort?.field === 'attempts'
        ? backgroundJobs.attempts
        : options.sort?.field === 'type'
          ? backgroundJobs.type
          : backgroundJobs.createdAt;
  // Default stays newest first; an explicit sort without a direction sign is ascending.
  const order = options.sort
    ? options.sort.direction === 'desc'
      ? desc(sortColumn)
      : asc(sortColumn)
    : desc(backgroundJobs.createdAt);

  const query =
    conditions.length > 0
      ? db.select().from(backgroundJobs).where(and(...conditions))
      : db.select().from(backgroundJobs);

  return (await execAll(query.orderBy(order, desc(backgroundJobs.id)).limit(limit))).map(toJobDTO);
}

/** Farthest ahead a job may be rescheduled (matches the plugin job delay cap). */
export const MAX_JOB_RESCHEDULE_MS = 366 * 24 * 60 * 60_000;

/**
 * Moves a waiting job to a new run time (and optionally a new attempt cap).
 * Only pending/failed jobs can move: a running job is already claimed, and
 * completed/dead jobs are history (retry a dead one instead). A failed job
 * goes back to pending; its attempt count is kept, so rescheduling cannot
 * be used to dodge the dead-letter limit.
 */
export async function rescheduleJob(
  db: MayoDB,
  id: string,
  options: { runAt?: string; maxAttempts?: number },
  nowMs: number = Date.now()
): Promise<JobDTO | null | 'running' | 'not_reschedulable'> {
  if (options.runAt === undefined && options.maxAttempts === undefined) {
    throw new JobValidationError('Give runAt, maxAttempts, or both.');
  }
  if (options.runAt !== undefined) {
    const at = Date.parse(options.runAt);
    if (!Number.isFinite(at)) throw new JobValidationError('Job runAt must be a valid date/time.');
    if (at - nowMs > MAX_JOB_RESCHEDULE_MS) {
      throw new JobValidationError('Job runAt is more than 366 days ahead.');
    }
  }
  if (
    options.maxAttempts !== undefined &&
    (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1 || options.maxAttempts > MAX_JOB_ATTEMPTS)
  ) {
    throw new JobValidationError(`Job maxAttempts must be a whole number from 1 to ${MAX_JOB_ATTEMPTS}.`);
  }
  const existing = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  if (!existing) return null;
  if (existing.status === 'running') return 'running';
  if (existing.status !== 'pending' && existing.status !== 'failed') return 'not_reschedulable';
  if (options.maxAttempts !== undefined && options.maxAttempts <= existing.attempts) {
    throw new JobValidationError(
      `Job maxAttempts must be more than the ${existing.attempts} attempt(s) already used, or the job would die at once.`
    );
  }
  const nowIso = new Date(nowMs).toISOString();
  await execRun(
    db
      .update(backgroundJobs)
      .set({
        status: 'pending',
        runAt: options.runAt !== undefined ? new Date(Date.parse(options.runAt)).toISOString() : existing.runAt,
        maxAttempts: options.maxAttempts ?? existing.maxAttempts,
        leaseToken: null,
        lockedAt: null,
        updatedAt: nowIso,
      })
      .where(and(eq(backgroundJobs.id, id), inArray(backgroundJobs.status, ['pending', 'failed'])))
  );
  const updated = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  if (!updated) return null;
  // It started between the check and the update: nothing was changed.
  if (updated.status === 'running' && updated.updatedAt !== nowIso) return 'running';
  return toJobDTO(updated);
}

/** One job by id (payload redacted like the list), or null. */
export async function getJob(db: MayoDB, id: string): Promise<JobDTO | null> {
  const row = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  return row ? toJobDTO(row) : null;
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

export const MAX_BULK_RETRY = 500;

/**
 * Puts failed and dead jobs back in the queue in one action (after the cause is fixed,
 * e.g. mail settings), optionally only one type. Capped so one click cannot flood the
 * queue with years of dead jobs; run it again for the next batch. Running, pending and
 * completed jobs are never touched, and the status is re-checked in the update itself.
 */
export async function retryFailedJobs(
  db: MayoDB,
  options: { type?: string; limit?: number } = {}
): Promise<{ retried: number; moreRemaining: boolean }> {
  const limit = Math.min(MAX_BULK_RETRY, Math.max(1, Math.floor(options.limit ?? MAX_BULK_RETRY)));
  const where = options.type
    ? and(inArray(backgroundJobs.status, ['failed', 'dead']), eq(backgroundJobs.type, options.type))
    : inArray(backgroundJobs.status, ['failed', 'dead']);
  const rows = await execAll(db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(where).orderBy(backgroundJobs.createdAt).limit(limit + 1));
  const batch = rows.slice(0, limit);
  if (batch.length === 0) return { retried: 0, moreRemaining: false };
  const nowIso = new Date().toISOString();
  await execRun(db.update(backgroundJobs)
    .set({ status: 'pending', attempts: 0, runAt: nowIso, leaseToken: null, lockedAt: null, lastError: null, updatedAt: nowIso })
    .where(and(inArray(backgroundJobs.id, batch.map((r) => r.id)), inArray(backgroundJobs.status, ['failed', 'dead']))));
  const left = await execAll(db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(where).limit(1));
  return { retried: batch.length, moreRemaining: left.length > 0 };
}

export interface BulkRetryResult {
  retried: string[];
  skipped: Array<{ id: string; status: JobStatus }>;
  notFound: string[];
}

/**
 * Requeues the named failed/dead jobs (admin bulk retry of a selection).
 * Unlike retryJob, waiting/running/finished jobs are never touched: the
 * status is re-checked in the update, so a job claimed in between is
 * reported as skipped, not run twice. Duplicate ids count once.
 */
export async function retryJobsByIds(db: MayoDB, ids: string[]): Promise<BulkRetryResult> {
  const result: BulkRetryResult = { retried: [], skipped: [], notFound: [] };
  const nowIso = new Date().toISOString();
  for (const id of [...new Set(ids)]) {
    const existing = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
    if (!existing) {
      result.notFound.push(id);
      continue;
    }
    if (existing.status !== 'failed' && existing.status !== 'dead') {
      result.skipped.push({ id, status: existing.status as JobStatus });
      continue;
    }
    await execRun(db.update(backgroundJobs)
      .set({ status: 'pending', attempts: 0, runAt: nowIso, leaseToken: null, lockedAt: null, lastError: null, updatedAt: nowIso })
      .where(and(eq(backgroundJobs.id, id), inArray(backgroundJobs.status, ['failed', 'dead']))));
    const after = await execGet(db.select({ status: backgroundJobs.status }).from(backgroundJobs).where(eq(backgroundJobs.id, id)));
    if (after?.status === 'pending') result.retried.push(id);
    else if (after) result.skipped.push({ id, status: after.status as JobStatus });
    else result.notFound.push(id);
  }
  return result;
}

/** Removes a job that is not running (cancel pending/failed, or delete dead/completed). */
export async function deleteJob(db: MayoDB, id: string): Promise<'deleted' | 'not_found' | 'running'> {
  const existing = await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  if (!existing) return 'not_found';
  if (existing.status === 'running') return 'running';
  await execRun(db.delete(backgroundJobs)
    .where(and(eq(backgroundJobs.id, id), sql`${backgroundJobs.status} <> 'running'`)));
  const after = await execGet(db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(eq(backgroundJobs.id, id)));
  // It started between the check and the delete: nothing was removed.
  return after ? 'running' : 'deleted';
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

/** Reads the jobs_oldest_pending_alert_minutes setting. Missing or invalid means 60; 0 turns the warning off. */
export function parseJobsAlertMinutes(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === '') return 60;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 60;
  return Math.min(n, 10080);
}

/** A job still 'running' this long after it was claimed was cut off mid-run. */
export const STALE_RUNNING_JOB_MS = 15 * 60 * 1000;

export interface JobStats {
  total: number;
  byStatus: Record<JobStatus, number>;
  byType: Array<{ type: string; total: number; pending: number; failed: number; dead: number }>;
  byQueue: Array<{ queue: string; total: number; pending: number; running: number; completed: number; failed: number; dead: number }>;
  oldestPendingAt: string | null;
  oldestPendingAgeSeconds: number | null;
  oldestRunningAt: string | null;
  oldestRunningAgeSeconds: number | null;
  /** Minutes after which a waiting job counts as stuck (setting; 0 = warning off). */
  alertThresholdMinutes: number;
  /** True when the oldest waiting job has waited past the threshold (task 163). */
  oldestPendingAlert: boolean;
  /** Waiting jobs whose time has come (pending or failed, runAt in the past): the real backlog. */
  duePending: number;
  /** Pending jobs scheduled for later; they are not stuck, however old their row is. */
  scheduledPending: number;
  oldestDuePendingAt: string | null;
  oldestDuePendingAgeSeconds: number | null;
  /** When the next scheduled job falls due, or null. */
  nextScheduledAt: string | null;
  /** Running far longer than any job should: cut off mid-run, waiting to be recovered. */
  stuckRunning: number;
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
  const queueRows = await execAll<{ queue: string; status: JobStatus; n: number | string }>(
    db
      .select({ queue: backgroundJobs.queue, status: backgroundJobs.status, n: sql<number>`count(*)` })
      .from(backgroundJobs)
      .groupBy(backgroundJobs.queue, backgroundJobs.status)
  );
  const queues = new Map<string, JobStats['byQueue'][number]>();
  for (const row of queueRows) {
    const entry = queues.get(row.queue) ?? { queue: row.queue, total: 0, pending: 0, running: 0, completed: 0, failed: 0, dead: 0 };
    entry.total += Number(row.n);
    if (row.status in entry) entry[row.status] += Number(row.n);
    queues.set(row.queue, entry);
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
  const alertRow = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'jobs_oldest_pending_alert_minutes'))).catch(() => null);
  const alertThresholdMinutes = parseJobsAlertMinutes(alertRow?.value);
  const oldestPendingAgeSeconds = ageSeconds(oldestPendingAt, nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const dueRows = await execAll<{ n: number | string; v: string | null }>(
    db
      .select({ n: sql<number>`count(*)`, v: sql<string | null>`min(${backgroundJobs.runAt})` })
      .from(backgroundJobs)
      .where(and(inArray(backgroundJobs.status, ['pending', 'failed']), lte(backgroundJobs.runAt, nowIso)))
  );
  const scheduledRows = await execAll<{ n: number | string; v: string | null }>(
    db
      .select({ n: sql<number>`count(*)`, v: sql<string | null>`min(${backgroundJobs.runAt})` })
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.status, 'pending'), sql`${backgroundJobs.runAt} > ${nowIso}`))
  );
  const oldestDuePendingAt = dueRows[0]?.v ?? null;
  const oldestDuePendingAgeSeconds = ageSeconds(oldestDuePendingAt, nowMs);
  const stuckCutoff = new Date(nowMs - STALE_RUNNING_JOB_MS).toISOString();
  const stuckRows = await execAll<{ n: number | string }>(
    db
      .select({ n: sql<number>`count(*)` })
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.status, 'running'), lt(backgroundJobs.lockedAt, stuckCutoff)))
  );
  return {
    stuckRunning: Number(stuckRows[0]?.n ?? 0),
    total,
    byStatus,
    byType: [...types.values()].sort((a, b) => b.total - a.total || a.type.localeCompare(b.type)),
    byQueue: [...queues.values()].sort((a, b) => b.total - a.total || a.queue.localeCompare(b.queue)),
    oldestPendingAt,
    oldestPendingAgeSeconds,
    oldestRunningAt,
    oldestRunningAgeSeconds: ageSeconds(oldestRunningAt, nowMs),
    alertThresholdMinutes,
    // Alert on the due backlog (pending or failed past its run time): a
    // failed job waiting to retry is stuck work too, and a job scheduled
    // for tomorrow is not stuck however long ago its row was created.
    oldestPendingAlert:
      alertThresholdMinutes > 0 && oldestDuePendingAgeSeconds !== null && oldestDuePendingAgeSeconds > alertThresholdMinutes * 60,
    duePending: Number(dueRows[0]?.n ?? 0),
    scheduledPending: Number(scheduledRows[0]?.n ?? 0),
    oldestDuePendingAt,
    oldestDuePendingAgeSeconds,
    nextScheduledAt: scheduledRows[0]?.v ?? null,
  };
}

/**
 * A job still 'running' this long after it was claimed was cut off (the server
 * stopped or crashed mid-run). No built-in or plugin job runs anywhere near this
 * long (outbound requests time out after seconds), so another live server is
 * not still working on it.
 */
const INTERRUPTED_ERROR = 'Interrupted: the server stopped while this job was running.';

/**
 * Hands interrupted jobs back to the queue: the cut-off run counts as an
 * attempt, so a job that kills the server every time still ends up 'dead'.
 */
export async function recoverStaleJobs(
  db: MayoDB,
  nowIso: string = new Date().toISOString(),
  staleMs: number = STALE_RUNNING_JOB_MS
): Promise<{ recovered: number; dead: number }> {
  const windowMs = Number.isFinite(staleMs) && staleMs > 0 ? staleMs : STALE_RUNNING_JOB_MS;
  const cutoffIso = new Date(Date.parse(nowIso) - windowMs).toISOString();
  const stale = and(eq(backgroundJobs.status, 'running'), lt(backgroundJobs.lockedAt, cutoffIso));
  const staleRows = await execAll(
    db
      .select({ attempts: backgroundJobs.attempts, maxAttempts: backgroundJobs.maxAttempts })
      .from(backgroundJobs)
      .where(stale)
  );
  // This runs before every job: with nothing to recover it must not write, or workers side by side lock each other out on MySQL.
  if (staleRows.length === 0) return { recovered: 0, dead: 0 };
  // In a transaction because execTransaction tries again after a deadlock.
  await execTransaction(db, async (tx) => {
    await execRun(tx.update(backgroundJobs)
      .set({ status: 'dead', attempts: sql`${backgroundJobs.attempts} + 1`, leaseToken: null, lockedAt: null, lastError: INTERRUPTED_ERROR, updatedAt: nowIso })
      .where(and(stale, gte(sql`${backgroundJobs.attempts} + 1`, backgroundJobs.maxAttempts))));
    await execRun(tx.update(backgroundJobs)
      .set({ status: 'failed', attempts: sql`${backgroundJobs.attempts} + 1`, runAt: nowIso, leaseToken: null, lockedAt: null, lastError: INTERRUPTED_ERROR, updatedAt: nowIso })
      .where(stale));
  });
  const dead = staleRows.filter((r) => r.attempts + 1 >= r.maxAttempts).length;
  return { recovered: staleRows.length, dead };
}

export async function processNextJob(
  db: MayoDB,
  nowIso: string = new Date().toISOString(),
  options: { types?: string[]; excludeTypes?: string[]; staleMs?: number; queue?: string } = {}
): Promise<JobDTO | null> {
  await recoverStaleJobs(db, nowIso, options.staleMs);
  const typeFilter = options.types && options.types.length > 0 ? inArray(backgroundJobs.type, options.types) : undefined;
  const queueFilter = options.queue ? eq(backgroundJobs.queue, assertValidJobQueue(options.queue)) : undefined;
  const excludeFilter = options.excludeTypes && options.excludeTypes.length > 0
    ? notInArray(backgroundJobs.type, options.excludeTypes)
    : undefined;
  // Claim one due job atomically inside a transaction
  const claimOnce = () => execTransaction(db, async (tx) => {
    // A registered per-queue cap holds in every drain, not only a drain of
    // that queue alone: queues already running at their cap are skipped, so
    // other queues keep moving. Counted inside the claim transaction; two
    // servers claiming in the same instant can still both pass the count,
    // so the cap is exact in one process and best-effort across servers.
    let fullQueueFilter = undefined;
    if (queueConcurrency.size > 0) {
      const runningRows = await execAll<{ queue: string; n: number | string }>(
        tx
          .select({ queue: backgroundJobs.queue, n: sql<number>`count(*)` })
          .from(backgroundJobs)
          .where(and(eq(backgroundJobs.status, 'running'), inArray(backgroundJobs.queue, [...queueConcurrency.keys()])))
          .groupBy(backgroundJobs.queue)
      );
      const full = runningRows
        .filter((row) => Number(row.n) >= (queueConcurrency.get(row.queue) ?? 1))
        .map((row) => row.queue);
      if (full.length > 0) fullQueueFilter = notInArray(backgroundJobs.queue, full);
    }
    const candidate = await execGet(tx
      .select()
      .from(backgroundJobs)
      .where(and(inArray(backgroundJobs.status, ['pending', 'failed']), lte(backgroundJobs.runAt, nowIso), typeFilter, queueFilter, excludeFilter, fullQueueFilter))
      .orderBy(desc(backgroundJobs.priority), backgroundJobs.runAt, backgroundJobs.createdAt, backgroundJobs.id)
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
    const backoffMs = jobBackoffMs(claimed.type, nextAttempts, (await readRetrySettings(db)).backoffCapSeconds * 1000);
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
      error: scrubLine(errMsg).slice(0, 500),
      ...(err instanceof JobTimeoutError ? { code: err.code } : {}),
    });
    if (isDead) void notifyDeadJob(db, claimed.type, nextAttempts, errMsg);
  }

  const finalRow = (await execGet(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, claimed.id))))!;
  return toJobDTO(finalRow);
}

const DEFAULT_DEAD_NOTICE_INTERVAL_MS = 60 * 60 * 1000;
const lastDeadNotice = new Map<string, number>();

/** Test hook: forget which job types were already announced. */
export function resetDeadJobNotices(): void { lastDeadNotice.clear(); }

/**
 * Tells the active super-admins when a job runs out of retries: a bell row for each
 * (tasks 79/80, so it shows even when no mail is configured) plus email per each
 * person's preference. At most one notice per job type per owner-set interval (an
 * hour by default; 0 turns the notice off), so a failing recurring job cannot flood
 * inboxes. The payload is never included. Never throws. True when a notice was made.
 */
export async function notifyDeadJob(db: MayoDB, type: string, attempts: number, error: string): Promise<boolean> {
  let reservedAt: number | null = null;
  try {
    const { deadNoticeHours } = await readRetrySettings(db);
    if (deadNoticeHours === 0) return false;
    const intervalMs = deadNoticeHours * DEFAULT_DEAD_NOTICE_INTERVAL_MS;
    const now = Date.now();
    const last = lastDeadNotice.get(type);
    if (last !== undefined && now - last < intervalMs) return false;
    // Reserve the slot before awaiting, so two jobs of this type dying in
    // the same moment send one notice between them, not two. The
    // reservation is handed back below when no notice actually went out,
    // so a mail outage does not silence the next notice.
    lastDeadNotice.set(type, now);
    reservedAt = now;
    const release = () => { if (lastDeadNotice.get(type) === now) lastDeadNotice.delete(type); };
    const admins = await execAll(db.select({ id: users.id }).from(users)
      .where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'))));
    if (admins.length === 0) { release(); return false; }
    const result = await notify(db, {
      userIds: admins.map((a) => a.id),
      category: 'jobs',
      title: `Background job "${type}" failed permanently`,
      body: [
        `The background job type "${type}" ran out of retries after ${attempts} attempts.`,
        '',
        `Last error: ${scrubLine(error).slice(0, 300)}`,
        '',
        'Review it under Admin → Tools → Jobs, where you can retry or delete it.',
      ].join('\n'),
      link: '/admin/tools?tab=jobs',
    });
    if (result.created === 0) release();
    return result.created > 0;
  } catch {
    // Hand this call's reservation back: a failed notice must not throttle
    // the next one (an earlier notice's throttle is left alone).
    if (reservedAt !== null && lastDeadNotice.get(type) === reservedAt) lastDeadNotice.delete(type);
    return false;
  }
}

/** Set while the worker is stopping: the running job finishes, no new job is claimed. */
let workerStopping = false;

export const MAX_DRAIN_CONCURRENCY = 8;

/**
 * Per-queue drain concurrency (task 160): how many jobs of that named queue may
 * run at once. The cap is checked at claim time in every drain (a mixed drain
 * skips a queue already at its cap), and a drain of that queue alone also uses
 * it as its concurrency when the caller does not pass its own. In-code
 * registry only (no admin setting yet); queue and priority themselves are
 * stored in their own columns, never in the payload.
 */
const queueConcurrency = new Map<string, number>();

export function setQueueConcurrency(queue: string, concurrency: number | null): void {
  assertValidJobQueue(queue);
  if (concurrency === null) {
    queueConcurrency.delete(queue);
    return;
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_DRAIN_CONCURRENCY) {
    throw new JobValidationError(`Queue concurrency must be a whole number from 1 to ${MAX_DRAIN_CONCURRENCY}, or null to clear it.`);
  }
  queueConcurrency.set(queue, concurrency);
}

export function getQueueConcurrency(queue: string): number {
  return queueConcurrency.get(queue) ?? 1;
}

export function clearQueueConcurrency(): void {
  queueConcurrency.clear();
}

/**
 * Runs up to `maxJobs` due jobs. Default is one at a time (the worker's behaviour);
 * a caller may raise `concurrency` (claims are atomic, so no job runs twice) and/or
 * restrict to `types` to drain one queue of work without touching the rest. A drain
 * restricted to a named `queue` uses that queue's registered concurrency (see
 * setQueueConcurrency) unless the caller passes its own.
 */
export const MAX_DRAIN_JOBS = 1000;
export const MAX_DRAIN_TYPES = 50;

export async function drainJobQueue(
  db: MayoDB,
  maxJobs: number = 20,
  options: {
    concurrency?: number;
    types?: string[];
    excludeTypes?: string[];
    staleMs?: number;
    /** Automatic runs (worker, signed scheduler) skip paused job types; a
     *  person running waiting jobs by hand does not pass this. */
    respectTypePause?: boolean;
    respectPause?: boolean;
    siteDir?: string;
    queue?: string;
  } = {}
): Promise<number> {
  if (!Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 1000) throw new JobValidationError('maxJobs must be a whole number from 1 to 1000.');
  if (options.concurrency !== undefined && (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > MAX_DRAIN_CONCURRENCY)) throw new JobValidationError(`concurrency must be a whole number from 1 to ${MAX_DRAIN_CONCURRENCY}.`);
  for (const t of [...(options.types ?? []), ...(options.excludeTypes ?? [])]) assertValidJobType(t);
  // Automatic drains honour the pause switch; an explicit admin run-now does
  // not pass respectPause, so held work can still be run by hand.
  if (options.respectPause && getJobsPauseState(options.siteDir ?? getSiteDir()).paused) return 0;
  const excludeTypes = [
    ...(options.excludeTypes ?? []),
    ...(options.respectTypePause ? getPausedJobTypes().types.map((t) => t.type) : []),
  ];
  const concurrency = Math.min(
    MAX_DRAIN_CONCURRENCY,
    Math.max(1, Math.floor(options.concurrency ?? (options.queue ? getQueueConcurrency(options.queue) : 1)) || 1)
  );
  let reserved = 0;
  let processed = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (workerStopping || reserved >= maxJobs) return;
      reserved += 1;
      const job = await processNextJob(db, new Date().toISOString(), { types: options.types, excludeTypes, staleMs: options.staleMs, queue: options.queue });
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
export interface JobHistoryPreview {
  retentionDays: number;
  /** Finished jobs older than the retention choice (0 when history is kept forever). */
  expiredCompleted: number;
  completedTotal: number;
}

/** Counts what the history clean-up would delete under the owner's saved choice. Deletes nothing. */
export async function previewJobHistory(db: MayoDB, nowMs: number = Date.now()): Promise<JobHistoryPreview> {
  const { jobHistoryRetentionDays } = await readOpsRetention(db);
  const total = await execAll(db.select({ n: sql<number>`count(*)` }).from(backgroundJobs).where(eq(backgroundJobs.status, 'completed')));
  let expiredCompleted = 0;
  if (jobHistoryRetentionDays > 0) {
    const cutoff = new Date(nowMs - jobHistoryRetentionDays * 86_400_000).toISOString();
    const rows = await execAll(
      db.select({ n: sql<number>`count(*)` }).from(backgroundJobs)
        .where(and(eq(backgroundJobs.status, 'completed'), lt(backgroundJobs.completedAt, cutoff))),
    );
    expiredCompleted = Number(rows[0]?.n ?? 0);
  }
  return { retentionDays: jobHistoryRetentionDays, expiredCompleted, completedTotal: Number(total[0]?.n ?? 0) };
}

/** Deletes finished jobs past the owner's retention choice (0 days = keep forever, deletes nothing). */
export async function pruneJobHistory(db: MayoDB, nowMs: number = Date.now()): Promise<{ retentionDays: number; purged: number }> {
  const { jobHistoryRetentionDays } = await readOpsRetention(db);
  if (jobHistoryRetentionDays === 0) return { retentionDays: 0, purged: 0 };
  const purged = await pruneCompletedJobs(db, new Date(nowMs - jobHistoryRetentionDays * 86_400_000).toISOString());
  return { retentionDays: jobHistoryRetentionDays, purged };
}

export async function runWorkerCycle(db: MayoDB, prune: boolean, source: 'cron' | 'worker' = 'worker'): Promise<void> {
  try {
    await runWorkerCycleInner(db, prune);
    await recordHeartbeat(source, true);
  } catch (err) {
    await recordHeartbeat(source, false);
    throw err;
  }
}

async function runWorkerCycleInner(db: MayoDB, prune: boolean): Promise<void> {
  if (await holdsSingletonLease()) {
    // Re-seed the recurring publish job if it was lost (e.g. it went dead before this fix).
    await scheduleNextPublishJob(db);
    if (prune) {
      await pruneJobHistory(db);
      await purgeExpiredIdempotencyKeys(db);
      await getSharedState().cleanup();
      // Hourly check; sends at most once a week and only when an admin opted in.
      const { maybeSendTelemetry } = await import('../system/telemetry.js');
      await maybeSendTelemetry(db);
    }
  }
  const worker = await readWorkerSettings(db);
  await drainJobQueue(db, 20, {
    concurrency: worker.concurrency,
    staleMs: worker.staleMinutes * 60_000,
    respectTypePause: true,
  });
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

/** Built-in recurring schedules, with the interval each one re-queues itself at. */
export const RECURRING_JOB_TYPES: Array<{ type: string; label: string; intervalMs: number }> = [
  { type: 'post:publish-due', label: 'Publish scheduled posts', intervalMs: 60_000 },
  { type: 'content:trash-purge', label: 'Delete old trash for good', intervalMs: 86_400_000 },
  { type: 'webhook:purge-deliveries', label: 'Clear old webhook delivery logs', intervalMs: 86_400_000 },
  { type: 'marketplace:revocations', label: 'Check marketplace revocations', intervalMs: 86_400_000 },
  { type: 'ai:expire-proposals', label: 'Expire old assistant proposals', intervalMs: 86_400_000 },
  { type: 'links:check', label: 'Check outside links', intervalMs: 7 * 86_400_000 },
];

export interface RecurringJobOverview {
  type: string;
  label: string;
  intervalMs: number;
  /** Status of the waiting/running copy, or null when no copy is queued. */
  status: JobStatus | null;
  /** When the queued copy is due (ISO), or null. */
  nextRunAt: string | null;
  /** When a copy last finished (ISO), or null when none is recorded. */
  lastCompletedAt: string | null;
  /** Due more than two intervals ago, or missing entirely after having run before. */
  overdue: boolean;
}

/**
 * One line per built-in schedule: is the next run queued, when is it due,
 * when did it last finish, and is it overdue. Read-only; run-now stays a
 * separate, explicit action.
 */
export async function getRecurringJobOverview(db: MayoDB, nowMs: number = Date.now()): Promise<RecurringJobOverview[]> {
  const out: RecurringJobOverview[] = [];
  for (const entry of RECURRING_JOB_TYPES) {
    const waiting = await execGet(
      db.select().from(backgroundJobs)
        .where(and(eq(backgroundJobs.type, entry.type), inArray(backgroundJobs.status, ['pending', 'failed', 'running'])))
        .orderBy(backgroundJobs.runAt)
        .limit(1),
    );
    const doneRows = await execAll<{ v: string | null }>(
      db.select({ v: sql<string | null>`max(${backgroundJobs.completedAt})` })
        .from(backgroundJobs)
        .where(and(eq(backgroundJobs.type, entry.type), eq(backgroundJobs.status, 'completed'))),
    );
    const lastCompletedAt = doneRows[0]?.v ?? null;
    const nextRunAt = waiting?.runAt ?? null;
    const dueMs = nextRunAt ? Date.parse(nextRunAt.includes('T') ? nextRunAt : `${nextRunAt.replace(' ', 'T')}Z`) : NaN;
    const overdue = waiting
      ? Number.isFinite(dueMs) && nowMs - dueMs > 2 * entry.intervalMs && waiting.status !== 'running'
      : lastCompletedAt !== null;
    out.push({
      ...entry,
      status: (waiting?.status as JobStatus | undefined) ?? null,
      nextRunAt,
      lastCompletedAt,
      overdue,
    });
  }
  return out;
}

export interface JobFailureSummary {
  type: string;
  failed: number;
  dead: number;
  /** Newest failure time in the window (ISO). */
  lastAt: string;
  /** Newest error, scrubbed of secret-looking text and cut short. */
  lastError: string | null;
}

/**
 * Failures grouped by job type over the last `days` days, newest first, so a
 * repeating failure reads as one problem instead of a page of job rows.
 * Error text is scrubbed before it leaves the server.
 */
export async function getJobFailureSummary(
  db: MayoDB,
  options: { days?: number; limit?: number; nowMs?: number } = {},
): Promise<JobFailureSummary[]> {
  const days = Math.min(90, Math.max(1, Math.floor(options.days ?? 7) || 7));
  const limit = Math.min(50, Math.max(1, Math.floor(options.limit ?? 20) || 20));
  const since = new Date((options.nowMs ?? Date.now()) - days * 86_400_000).toISOString();
  const rows = await execAll(db.select().from(backgroundJobs)
    .where(and(inArray(backgroundJobs.status, ['failed', 'dead']), gte(backgroundJobs.updatedAt, since)))
    .orderBy(desc(backgroundJobs.updatedAt))
    .limit(1000));
  const byType = new Map<string, JobFailureSummary>();
  for (const row of rows) {
    const entry = byType.get(row.type) ?? {
      type: row.type, failed: 0, dead: 0, lastAt: row.updatedAt,
      lastError: row.lastError ? scrubLine(row.lastError).slice(0, 300) : null,
    };
    if (row.status === 'dead') entry.dead += 1;
    else entry.failed += 1;
    byType.set(row.type, entry);
  }
  return [...byType.values()]
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.type.localeCompare(b.type))
    .slice(0, limit);
}

export async function countJobs(
  db: MayoDB,
  options: { status?: JobStatus; type?: string; queue?: string } = {}

): Promise<number> {
  const conditions = [];
  if (options.status) conditions.push(eq(backgroundJobs.status, options.status));
  if (options.type) conditions.push(eq(backgroundJobs.type, options.type));
  if (options.queue) conditions.push(eq(backgroundJobs.queue, assertValidJobQueue(options.queue)));
  const query =
    conditions.length > 0
      ? db.select({ n: sql<number>`count(*)` }).from(backgroundJobs).where(and(...conditions))
      : db.select({ n: sql<number>`count(*)` }).from(backgroundJobs);
  const row = await execGet(query);
  return Number(row?.n ?? 0);
}
