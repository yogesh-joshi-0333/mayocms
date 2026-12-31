/**
 * @module services/jobs/retry-settings.ts
 * @description Owner settings for background-job retries: how many tries a new
 * job gets when its caller does not say, the longest wait between tries, and
 * how often the "job gave up" mail may repeat. All three were fixed numbers
 * in code (3 tries, 60-second cap, one mail per type per hour); the defaults
 * keep exactly that behaviour, and a corrupt stored value falls back to it.
 * A caller that passes its own maxAttempts, and a per-type retry policy
 * registered in code, still win over these settings.
 */

import { inArray } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { siteSettings } from '../../db/schema.js';

export const JOB_DEFAULT_MAX_ATTEMPTS_CHOICES = [1, 3, 5, 10] as const;
export const JOB_RETRY_BACKOFF_CAP_SECONDS_CHOICES = [30, 60, 300, 900] as const;
/** 0 turns the "job gave up" mail off. */
export const JOB_DEAD_NOTICE_HOURS_CHOICES = [0, 1, 6, 24] as const;

export function parseJobDefaultMaxAttempts(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return (JOB_DEFAULT_MAX_ATTEMPTS_CHOICES as readonly number[]).includes(value) ? value : 3;
}

export function parseJobRetryBackoffCapSeconds(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return (JOB_RETRY_BACKOFF_CAP_SECONDS_CHOICES as readonly number[]).includes(value) ? value : 60;
}

export function parseJobDeadNoticeHours(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return (JOB_DEAD_NOTICE_HOURS_CHOICES as readonly number[]).includes(value) ? value : 1;
}

export interface RetrySettings {
  defaultMaxAttempts: number;
  backoffCapSeconds: number;
  deadNoticeHours: number;
}

export const DEFAULT_RETRY_SETTINGS: RetrySettings = {
  defaultMaxAttempts: 3,
  backoffCapSeconds: 60,
  deadNoticeHours: 1,
};

/** Saved retry settings, or today's defaults when unreadable. Never throws. */
export async function readRetrySettings(db: MayoDB): Promise<RetrySettings> {
  try {
    const rows = await execAll(
      db.select().from(siteSettings)
        .where(inArray(siteSettings.key, ['job_default_max_attempts', 'job_retry_backoff_cap_seconds', 'job_dead_notice_hours']))
    );
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      defaultMaxAttempts: parseJobDefaultMaxAttempts(map.job_default_max_attempts),
      backoffCapSeconds: parseJobRetryBackoffCapSeconds(map.job_retry_backoff_cap_seconds),
      deadNoticeHours: parseJobDeadNoticeHours(map.job_dead_notice_hours),
    };
  } catch {
    return { ...DEFAULT_RETRY_SETTINGS };
  }
}
