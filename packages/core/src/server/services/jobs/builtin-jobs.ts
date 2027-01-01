/**
 * @module services/jobs/builtin-jobs.ts
 * @description Built-in background job handlers for scheduled post publishing
 * and asynchronous media image variant generation.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { mediaAssets } from '../../db/schema.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { getUploadsDir, getSiteDir } from '../../config/paths.js';
import { publishDueScheduledPosts, purgeExpiredTrash, readTrashRetentionDays, scheduleNextPublishJob } from '../content/scheduler.js';
import { purgeExpiredMediaTrash } from '../media/media-service.js';
import { cleanupScheduledChanges } from '../content/content-lifecycle.js';
import { fireHook } from '../plugins/core-hooks.js';
import { deliverWebhookJob, purgeOldWebhookDeliveries, scheduleNextWebhookPurge } from '../webhooks/webhook-service.js';
import { deliverFormWebhook, FORM_WEBHOOK_JOB } from '../../../plugins/form-builder/form-webhook.js';
import { runRevocationCheck, scheduleNextRevocationJob } from '../marketplace/revocations.js';
import { runExternalLinkCheck, scheduleNextLinkCheck } from '../content/link-checker.js';
import { enqueueJob, registerJobHandler, setJobRetryPolicy } from './job-queue.js';
import { sendNotificationDigests } from '../notifications/notification-service.js';
import { eq } from 'drizzle-orm';
import { getDatabase } from '../../db/client.js';

import { expireProposals, scheduleProposalExpiry } from '../ai/proposals.js';
import { completeScheduledTask } from './scheduler-registry.js';
import { runDueReminders, scheduleNextDueReminders } from '../content/due-reminders.js';

/** Webhook delivery retry delays: 1m, 5m, 30m, 2h, 12h (6 attempts total). */
export const WEBHOOK_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000];

/**
 * Retry delay per built-in job type (task 161). Recurring sweeps re-queue
 * themselves in a finally block, so their delays stay short: a long backoff
 * would only delay the next scheduled run. One-off work (media variants,
 * webhook delivery) waits longer because the cause is usually a busy or
 * unreachable outside service.
 */
export const BUILTIN_JOB_RETRY_DELAYS_MS: Record<string, number[]> = {
  'webhook:deliver': WEBHOOK_RETRY_DELAYS_MS,
  'form:webhook-deliver': WEBHOOK_RETRY_DELAYS_MS,
  'media:generate-variants': [30_000, 120_000, 600_000],
  'post:publish-due': [30_000, 60_000],
  'links:check': [300_000, 1_800_000],
  'marketplace:revocations': [300_000, 1_800_000],
  'content:trash-purge': [300_000, 3_600_000],
  'webhook:purge-deliveries': [300_000, 3_600_000],
  'ai:expire-proposals': [300_000, 3_600_000],
  'editorial:due-reminders': [300_000, 3_600_000],
  'notifications:digest': [300_000, 3_600_000],
};

/** Every job type registerBuiltinJobHandlers can run; other types belong to plugins in the server process. */
export const BUILTIN_JOB_HANDLER_TYPES = [
  'post:publish-due',
  'marketplace:revocations',
  'links:check',
  'ai:expire-proposals',
  'content:trash-purge',
  'webhook:purge-deliveries',
  'webhook:deliver',
  'form:webhook-deliver',
  'media:generate-variants',
  'editorial:due-reminders',
  'notifications:digest',
] as const;

export function registerBuiltinJobHandlers(): void {
  for (const [type, delays] of Object.entries(BUILTIN_JOB_RETRY_DELAYS_MS)) setJobRetryPolicy(type, delays);
  registerJobHandler('post:publish-due', async (payload, db) => {
    const opts = payload as { recurring?: boolean; intervalMs?: number } | null;
    try {
      await publishDueScheduledPosts(db);
    } finally {
      // Queue the next run even if this one failed, or one bad run would stop scheduled publishing.
      if (opts?.recurring) {
        const intervalMs = typeof opts.intervalMs === 'number' && opts.intervalMs >= 1000 ? opts.intervalMs : 60_000;
        await scheduleNextPublishJob(db, intervalMs, Date.now() + intervalMs);
      }
    }
  });

  registerJobHandler('marketplace:revocations', async (payload, db) => {
    try {
      await runRevocationCheck(db);
    } finally {
      await completeScheduledTask(db, 'marketplace:revocations', payload);
    }
  });

  registerJobHandler('links:check', async (payload, db) => {
    try {
      await runExternalLinkCheck(db);
    } finally {
      await completeScheduledTask(db, 'links:check', payload);
    }
  });

  registerJobHandler('ai:expire-proposals', async (payload, db) => {
    try {
      const conn = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
      await expireProposals(conn);
    } finally {
      // Daily sweep; lazy expiry on read covers a missed run.
      await completeScheduledTask(db, 'ai:expire-proposals', payload);
    }
  });

  registerJobHandler('content:trash-purge', async (payload, db) => {
    try {
      await purgeExpiredTrash(db);
      // Media trash shares the same retention setting and daily run.
      await purgeExpiredMediaTrash(db, getUploadsDir(), {
        retentionDays: await readTrashRetentionDays(db),
        onPurged: (mediaId) => fireHook('delete_attachment', { mediaId }),
      });
      // Same daily retention run: planned changes that can never apply
      // (corrupt, orphaned, trashed post, long stale) are dropped.
      await cleanupScheduledChanges(db);
    } finally {
      await completeScheduledTask(db, 'content:trash-purge', payload);
    }
  });

  registerJobHandler('editorial:due-reminders', async (_payload, db) => {
    try {
      await runDueReminders(db);
    } finally {
      await scheduleNextDueReminders(db);
    }
  });

  registerJobHandler('webhook:purge-deliveries', async (payload, db) => {
    try {
      await purgeOldWebhookDeliveries(db);
    } finally {
      await completeScheduledTask(db, 'webhook:purge-deliveries', payload);
    }
  });

  registerJobHandler('webhook:deliver', async (payload, db) => {
    const data = payload as { deliveryId?: string } | null;
    if (!data?.deliveryId) {
      throw new Error('webhook:deliver requires deliveryId');
    }
    await deliverWebhookJob(db, data.deliveryId);
  });

  registerJobHandler(FORM_WEBHOOK_JOB, async (payload, db) => {
    const data = payload as { formId?: string; submissionId?: string } | null;
    if (!data?.formId || !data?.submissionId) {
      throw new Error('form:webhook-deliver requires formId and submissionId');
    }
    await deliverFormWebhook(db, data.formId, data.submissionId);
  });

  registerJobHandler('notifications:digest', async (payload, db) => {
    try {
      await sendNotificationDigests(db);
    } finally {
      await completeScheduledTask(db, 'notifications:digest', payload);
    }
  });

  registerJobHandler('media:generate-variants', async (payload, db) => {
    const data = payload as { mediaId?: string; uploadsDir?: string } | null;
    if (!data?.mediaId) {
      throw new Error('media:generate-variants requires mediaId');
    }

    const row = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, data.mediaId)));
    if (!row) return;

    const uploadsDir = data.uploadsDir ?? getUploadsDir();
    const sourcePath = join(uploadsDir, row.fileName);
    if (!existsSync(sourcePath)) {
      throw new Error(`Source media file not found: ${row.fileName}`);
    }

    const buf = readFileSync(sourcePath);
    const baseNoExt = row.fileName.replace(/\.[^.]+$/, '');
    const thumbFileName = `${baseNoExt}-thumb.webp`;
    const medFileName = `${baseNoExt}-med.webp`;
    const largeFileName = `${baseNoExt}-large.webp`;
    const sharpOpts = { limitInputPixels: 40_000_000 };

    await sharp(buf, sharpOpts)
      .rotate()
      .resize({ width: 300, height: 300, fit: 'cover' })
      .webp({ quality: 80 })
      .toFile(join(uploadsDir, thumbFileName));

    await sharp(buf, sharpOpts)
      .rotate()
      .resize({ width: 800, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(join(uploadsDir, medFileName));

    await sharp(buf, sharpOpts)
      .rotate()
      .resize({ width: 1400, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toFile(join(uploadsDir, largeFileName));

    await execRun(db.update(mediaAssets)
      .set({
        variantsJson: JSON.stringify({
          thumbnail: `/uploads/${thumbFileName}`,
          medium: `/uploads/${medFileName}`,
          large: `/uploads/${largeFileName}`,
        }),
      })
      .where(eq(mediaAssets.id, row.id)));
  });
}

/** Daily digest run (tasks 79/80); one pending run at a time. */
export async function scheduleNextNotificationDigest(
  db: Parameters<typeof enqueueJob>[0],
  runAtMs: number = Date.now() + 24 * 60 * 60 * 1000,
): Promise<void> {
  await enqueueJob(db, { type: 'notifications:digest', uniqueKey: 'notifications:digest', runAt: new Date(runAtMs).toISOString() });
}
