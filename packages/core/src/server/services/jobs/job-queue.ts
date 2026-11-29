/**
 * @module services/jobs/job-queue.ts
 * @description SQLite-backed background job queue with atomic claiming,
 * exponential backoff retries, dead-letter state, and worker polling.
 */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { getDatabase, type MayoDB } from '../../db/client.js';
import { backgroundJobs } from '../../db/schema.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';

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
    payload,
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

export function enqueueJob(
  db: MayoDB,
  options: {
    type: string;
    payload?: unknown;
    runAt?: string;
    maxAttempts?: number;
  }
): JobDTO {
  const nowIso = new Date().toISOString();
  const id = randomUUID();
  const runAt = options.runAt ?? nowIso;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);

  db.insert(backgroundJobs)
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
    })
    .run();

  const row = db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)).get()!;
  return toJobDTO(row);
}

export function listJobs(
  db: MayoDB,
  options: { status?: JobStatus; type?: string; limit?: number } = {}
): JobDTO[] {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const conditions = [];
  if (options.status) conditions.push(eq(backgroundJobs.status, options.status));
  if (options.type) conditions.push(eq(backgroundJobs.type, options.type));

  const query =
    conditions.length > 0
      ? db.select().from(backgroundJobs).where(and(...conditions))
      : db.select().from(backgroundJobs);

  return query.orderBy(desc(backgroundJobs.createdAt)).limit(limit).all().map(toJobDTO);
}

export function retryJob(db: MayoDB, id: string): JobDTO | null {
  const existing = db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)).get();
  if (!existing) return null;

  const nowIso = new Date().toISOString();
  db.update(backgroundJobs)
    .set({
      status: 'pending',
      attempts: 0,
      runAt: nowIso,
      lockedAt: null,
      lastError: null,
      updatedAt: nowIso,
    })
    .where(eq(backgroundJobs.id, id))
    .run();

  const updated = db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)).get()!;
  return toJobDTO(updated);
}

export async function processNextJob(
  db: MayoDB,
  nowIso: string = new Date().toISOString()
): Promise<JobDTO | null> {
  // Claim one due job atomically inside a transaction
  const claimed = db.transaction((tx) => {
    const candidate = tx
      .select()
      .from(backgroundJobs)
      .where(and(inArray(backgroundJobs.status, ['pending', 'failed']), lte(backgroundJobs.runAt, nowIso)))
      .orderBy(backgroundJobs.runAt)
      .limit(1)
      .get();

    if (!candidate) return null;

    const updated = tx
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
      )
      .returning()
      .get();

    return updated ?? null;
  });

  if (!claimed) return null;

  const handler = handlers.get(claimed.type);
  const nextAttempts = claimed.attempts + 1;

  try {
    if (!handler) {
      throw new Error(`No handler registered for job type '${claimed.type}'.`);
    }
    const payload = JSON.parse(claimed.payloadJson) as unknown;
    await handler(payload, db);

    const finishedIso = new Date().toISOString();
    db.update(backgroundJobs)
      .set({
        status: 'completed',
        attempts: nextAttempts,
        completedAt: finishedIso,
        lockedAt: null,
        lastError: null,
        updatedAt: finishedIso,
      })
      .where(eq(backgroundJobs.id, claimed.id))
      .run();
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const failedIso = new Date().toISOString();
    const isDead = nextAttempts >= claimed.maxAttempts;
    const backoffMs = Math.min(60_000, Math.pow(2, nextAttempts) * 1000);
    const nextRunAt = new Date(Date.now() + backoffMs).toISOString();

    db.update(backgroundJobs)
      .set({
        status: isDead ? 'dead' : 'failed',
        attempts: nextAttempts,
        runAt: isDead ? claimed.runAt : nextRunAt,
        lockedAt: null,
        lastError: errMsg,
        updatedAt: failedIso,
      })
      .where(eq(backgroundJobs.id, claimed.id))
      .run();
  }

  const finalRow = db.select().from(backgroundJobs).where(eq(backgroundJobs.id, claimed.id)).get()!;
  return toJobDTO(finalRow);
}

export async function drainJobQueue(db: MayoDB, maxJobs: number = 20): Promise<number> {
  let processed = 0;
  for (let i = 0; i < maxJobs; i++) {
    const job = await processNextJob(db);
    if (!job) break;
    processed += 1;
  }
  return processed;
}

export function startJobWorker(intervalMs: number = 5_000): () => void {
  let active = false;
  const timer = setInterval(() => {
    if (active) return;
    try {
      const baseDir = getSiteDir();
      if (!existsSync(join(baseDir, 'data', 'installed.lock'))) return;
      const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
      const { db } = getDatabase(dbPath);
      active = true;
      void drainJobQueue(db)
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
  return () => clearInterval(timer);
}
