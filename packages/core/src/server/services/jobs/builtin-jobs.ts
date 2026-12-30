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
import { getUploadsDir } from '../../config/paths.js';
import { publishDueScheduledPosts, purgeExpiredTrash, readTrashRetentionDays, scheduleNextPublishJob, scheduleNextTrashPurge } from '../content/scheduler.js';
import { purgeExpiredMediaTrash } from '../media/media-service.js';
import { fireHook } from '../plugins/core-hooks.js';
import { deliverWebhookJob, purgeOldWebhookDeliveries, scheduleNextWebhookPurge } from '../webhooks/webhook-service.js';
import { runRevocationCheck, scheduleNextRevocationJob } from '../marketplace/revocations.js';
import { runExternalLinkCheck, scheduleNextLinkCheck } from '../content/link-checker.js';
import { enqueueJob, registerJobHandler, setJobRetryPolicy } from './job-queue.js';
import { sendNotificationDigests } from '../notifications/notification-service.js';
import { eq } from 'drizzle-orm';
import { getDatabase } from '../../db/client.js';
import { getSiteDir } from '../../config/paths.js';
import { expireProposals, scheduleProposalExpiry } from '../ai/proposals.js';

/** Webhook delivery retry delays: 1m, 5m, 30m, 2h, 12h (6 attempts total). */
export const WEBHOOK_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000];

export function registerBuiltinJobHandlers(): void {
  setJobRetryPolicy('webhook:deliver', WEBHOOK_RETRY_DELAYS_MS);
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

  registerJobHandler('marketplace:revocations', async (_payload, db) => {
    try {
      await runRevocationCheck(db);
    } finally {
      await scheduleNextRevocationJob(db);
    }
  });

  registerJobHandler('links:check', async (_payload, db) => {
    try {
      await runExternalLinkCheck(db);
    } finally {
      await scheduleNextLinkCheck(db);
    }
  });

  registerJobHandler('ai:expire-proposals', async (_payload, db) => {
    try {
      const conn = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
      await expireProposals(conn);
    } finally {
      // Daily sweep; lazy expiry on read covers a missed run.
      await scheduleProposalExpiry(db);
    }
  });

  registerJobHandler('content:trash-purge', async (_payload, db) => {
    try {
      await purgeExpiredTrash(db);
      // Media trash shares the same retention setting and daily run.
      await purgeExpiredMediaTrash(db, getUploadsDir(), {
        retentionDays: await readTrashRetentionDays(db),
        onPurged: (mediaId) => fireHook('delete_attachment', { mediaId }),
      });
    } finally {
      await scheduleNextTrashPurge(db);
    }
  });

  registerJobHandler('webhook:purge-deliveries', async (_payload, db) => {
    try {
      await purgeOldWebhookDeliveries(db);
    } finally {
      await scheduleNextWebhookPurge(db);
    }
  });

  registerJobHandler('webhook:deliver', async (payload, db) => {
    const data = payload as { deliveryId?: string } | null;
    if (!data?.deliveryId) {
      throw new Error('webhook:deliver requires deliveryId');
    }
    await deliverWebhookJob(db, data.deliveryId);
  });

  registerJobHandler('notifications:digest', async (_payload, db) => {
    try {
      await sendNotificationDigests(db);
    } finally {
      await scheduleNextNotificationDigest(db);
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
