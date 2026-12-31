/**
 * @module services/jobs/recurring-jobs.ts
 * @description The core recurring maintenance jobs an admin may bring forward
 * ("run now") from Admin → Tools. A fixed allowlist: plugin, webhook-delivery
 * and one-off jobs are never started this way, so a button cannot be turned
 * into a way to run arbitrary queued work early.
 */

import { and, eq, inArray } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execRun } from '../../db/async-adapter.js';
import { backgroundJobs } from '../../db/schema.js';
import { enqueueJob } from './job-queue.js';

export interface RecurringJobType {
  type: string;
  label: string;
  description: string;
}

export const RECURRING_JOB_TYPES: readonly RecurringJobType[] = [
  {
    type: 'post:publish-due',
    label: 'Publish scheduled posts',
    description: 'Publishes posts whose scheduled time has arrived.',
  },
  {
    type: 'content:trash-purge',
    label: 'Empty expired trash',
    description: 'Permanently deletes trashed posts and media past the retention setting.',
  },
  {
    type: 'webhook:purge-deliveries',
    label: 'Clean old webhook deliveries',
    description: 'Deletes webhook delivery records past their retention window.',
  },
  {
    type: 'links:check',
    label: 'Check outside links',
    description: 'Re-checks links to other sites and refreshes the broken-links report.',
  },
];

export function isRecurringJobType(type: string): boolean {
  return RECURRING_JOB_TYPES.some((j) => j.type === type);
}

export interface RecurringJobState extends RecurringJobType {
  status: 'pending' | 'running' | 'not-scheduled';
  /** When the waiting run is due; null when running or not scheduled. */
  nextRunAt: string | null;
}

/** Each recurring job with its waiting/running state, for Admin → Tools. */
export async function listRecurringJobs(db: MayoDB): Promise<RecurringJobState[]> {
  const rows = await execAll(
    db
      .select({ type: backgroundJobs.type, status: backgroundJobs.status, runAt: backgroundJobs.runAt })
      .from(backgroundJobs)
      .where(
        and(
          inArray(backgroundJobs.type, RECURRING_JOB_TYPES.map((j) => j.type)),
          inArray(backgroundJobs.status, ['pending', 'running'])
        )
      )
  );
  return RECURRING_JOB_TYPES.map((job) => {
    const mine = rows.filter((r) => r.type === job.type);
    const running = mine.some((r) => r.status === 'running');
    const pending = mine
      .filter((r) => r.status === 'pending')
      .map((r) => r.runAt)
      .sort();
    return {
      ...job,
      status: running ? 'running' : pending.length > 0 ? 'pending' : 'not-scheduled',
      nextRunAt: running ? null : (pending[0] ?? null),
    };
  });
}

export type RunRecurringResult =
  | { outcome: 'brought-forward'; jobId: string; previousRunAt: string }
  | { outcome: 'queued'; jobId: string }
  | { outcome: 'already-running' }
  | { outcome: 'unknown-type' };

/**
 * Brings one recurring job forward to now. The waiting job itself is moved
 * (status re-checked in the update, so a job claimed in between is never run
 * twice and its de-duplication key and payload stay intact, which keeps the
 * recurring chain alive). When no run is waiting — it went dead or was
 * deleted — a fresh one is queued with the same unique key the scheduler
 * uses, so the chain restarts instead of silently staying stopped.
 */
export async function runRecurringJobNow(
  db: MayoDB,
  type: string,
  now: Date = new Date()
): Promise<RunRecurringResult> {
  if (!isRecurringJobType(type)) return { outcome: 'unknown-type' };
  const rows = await execAll(
    db
      .select({ id: backgroundJobs.id, status: backgroundJobs.status, runAt: backgroundJobs.runAt })
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.type, type), inArray(backgroundJobs.status, ['pending', 'running'])))
  );
  if (rows.some((r) => r.status === 'running')) return { outcome: 'already-running' };
  const pending = rows
    .filter((r) => r.status === 'pending')
    .sort((a, b) => a.runAt.localeCompare(b.runAt))[0];
  const nowIso = now.toISOString();
  if (pending) {
    await execRun(
      db
        .update(backgroundJobs)
        .set({ runAt: nowIso, updatedAt: nowIso })
        .where(and(eq(backgroundJobs.id, pending.id), eq(backgroundJobs.status, 'pending')))
    );
    const after = await execAll(
      db
        .select({ status: backgroundJobs.status, runAt: backgroundJobs.runAt })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.id, pending.id))
    );
    // Claimed between the read and the update: it is running, not brought forward.
    if (after[0]?.status === 'running') return { outcome: 'already-running' };
    return { outcome: 'brought-forward', jobId: pending.id, previousRunAt: pending.runAt };
  }
  const job = await enqueueJob(db, {
    type,
    uniqueKey: type,
    runAt: nowIso,
    payload: type === 'post:publish-due' ? { recurring: true, intervalMs: 60_000 } : {},
  });
  return { outcome: 'queued', jobId: job.id };
}
