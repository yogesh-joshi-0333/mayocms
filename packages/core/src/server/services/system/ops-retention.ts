/**
 * @module services/system/ops-retention.ts
 * @description Owner choices for two operations clean-ups that used to be
 * fixed numbers in code: how long finished background jobs are kept as
 * history, and how old the newest backup may get before Site Health warns.
 * Only a listed choice is honoured, so a corrupt stored value can never
 * delete history early or silence the backup warning by accident; it falls
 * back to the behaviour Mayo shipped with (7 days for both).
 */

import { inArray } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { siteSettings } from '../../db/schema.js';

export const JOB_HISTORY_RETENTION_CHOICES = [0, 7, 30, 90, 180] as const;
export const DEFAULT_JOB_HISTORY_RETENTION_DAYS = 7;
export const BACKUP_AGE_ALERT_CHOICES = [0, 1, 3, 7, 14, 30] as const;
export const DEFAULT_BACKUP_AGE_ALERT_DAYS = 7;

function parseChoice(value: string | number | undefined | null, choices: readonly number[], fallback: number): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return choices.includes(n) ? n : fallback;
}

/** Days finished jobs are kept: 0 = keep forever, else 7 (default) / 30 / 90 / 180. */
export function parseJobHistoryRetentionDays(value: string | number | undefined | null): number {
  return parseChoice(value, JOB_HISTORY_RETENTION_CHOICES, DEFAULT_JOB_HISTORY_RETENTION_DAYS);
}

/** Warn when the newest backup is older than this many days: 0 = never warn on age, else 1 / 3 / 7 (default) / 14 / 30. */
export function parseBackupAgeAlertDays(value: string | number | undefined | null): number {
  return parseChoice(value, BACKUP_AGE_ALERT_CHOICES, DEFAULT_BACKUP_AGE_ALERT_DAYS);
}

export interface OpsRetention {
  jobHistoryRetentionDays: number;
  backupAgeAlertDays: number;
}

/** Both saved choices in one read; a read failure keeps the shipped defaults. */
export async function readOpsRetention(db: MayoDB): Promise<OpsRetention> {
  try {
    const rows = await execAll(
      db.select({ key: siteSettings.key, value: siteSettings.value })
        .from(siteSettings)
        .where(inArray(siteSettings.key, ['job_history_retention_days', 'backup_age_alert_days'])),
    );
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      jobHistoryRetentionDays: parseJobHistoryRetentionDays(map.job_history_retention_days),
      backupAgeAlertDays: parseBackupAgeAlertDays(map.backup_age_alert_days),
    };
  } catch {
    return {
      jobHistoryRetentionDays: DEFAULT_JOB_HISTORY_RETENTION_DAYS,
      backupAgeAlertDays: DEFAULT_BACKUP_AGE_ALERT_DAYS,
    };
  }
}
