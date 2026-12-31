/**
 * @module services/jobs/worker-settings.ts
 * @description Owner settings for the background worker: how many jobs it runs
 * at once and how long a job may stay "running" before it counts as cut off
 * and is handed back to the queue. Both were fixed numbers in code (1 at a
 * time, 15 minutes); the defaults keep exactly that behaviour, and a corrupt
 * stored value falls back to it rather than unbounding the worker or
 * recovering jobs that are still legitimately running.
 */

import { inArray } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { siteSettings } from '../../db/schema.js';

export const JOB_WORKER_CONCURRENCY_CHOICES = [1, 2, 3, 4, 6, 8] as const;
export const JOB_STALE_MINUTES_CHOICES = [5, 15, 30, 60] as const;

export function parseJobWorkerConcurrency(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return (JOB_WORKER_CONCURRENCY_CHOICES as readonly number[]).includes(value) ? value : 1;
}

export function parseJobStaleMinutes(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return (JOB_STALE_MINUTES_CHOICES as readonly number[]).includes(value) ? value : 15;
}

export interface WorkerSettings {
  concurrency: number;
  staleMinutes: number;
}

/** Saved worker settings, or today's defaults when unreadable. Never throws. */
export async function readWorkerSettings(db: MayoDB): Promise<WorkerSettings> {
  try {
    const rows = await execAll(
      db.select().from(siteSettings)
        .where(inArray(siteSettings.key, ['job_worker_concurrency', 'job_stale_minutes']))
    );
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      concurrency: parseJobWorkerConcurrency(map.job_worker_concurrency),
      staleMinutes: parseJobStaleMinutes(map.job_stale_minutes),
    };
  } catch {
    return { concurrency: 1, staleMinutes: 15 };
  }
}
