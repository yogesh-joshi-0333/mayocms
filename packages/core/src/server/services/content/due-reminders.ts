/**
 * @module services/content/due-reminders.ts
 * @description Editorial due-date reminders (task 70): once per due date,
 * the assignee of a post due within the next day (or already overdue)
 * gets one email. The reminded-for stamp lives beside the assignment, so
 * a changed due date earns a fresh reminder and repeats never spam.
 */

import { and, eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { enqueueJob } from '../jobs/job-queue.js';
import { isEmailConfigured, sendMail } from '../email/mailer.js';
import { listAssignments, markDueReminded } from './content-lifecycle.js';

/** Remind when the due time is at most this far ahead (overdue included). */
export const DUE_REMINDER_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface DueReminderResult {
  checked: number;
  reminded: number;
  skipped: number;
}

/**
 * Sends due reminders for every assignment whose due time is inside the
 * window and that has not been reminded for that exact due time.
 * Inactive assignees and trashed/published posts are skipped (the work
 * is done or the person cannot act); mail failure leaves the stamp
 * unset so the next run retries.
 */
export async function runDueReminders(db: MayoDB, nowMs: number = Date.now()): Promise<DueReminderResult> {
  const { posts, users } = schemaFor(db);
  const assignments = await listAssignments(db);
  let reminded = 0;
  let skipped = 0;
  for (const a of assignments) {
    if (!a.dueAt || a.dueRemindedFor === a.dueAt) { skipped++; continue; }
    const dueMs = Date.parse(a.dueAt);
    if (!Number.isFinite(dueMs) || dueMs - nowMs > DUE_REMINDER_WINDOW_MS) { skipped++; continue; }
    const post = await execGet(db.select({ title: posts.title, status: posts.status, postTypeSlug: posts.postTypeSlug }).from(posts).where(eq(posts.id, a.postId)));
    if (!post || post.status === 'trash' || post.status === 'published') { skipped++; continue; }
    const assignee = await execGet(db.select({ email: users.email, displayName: users.displayName, status: users.status }).from(users).where(eq(users.id, a.assigneeId)));
    if (!assignee || assignee.status !== 'active' || !assignee.email) { skipped++; continue; }
    if (!isEmailConfigured()) { skipped++; continue; }
    const overdue = dueMs < nowMs;
    const result = await sendMail({
      to: assignee.email,
      subject: overdue ? `Overdue: ${post.title}` : `Due soon: ${post.title}`,
      text: [
        `Hello ${assignee.displayName},`,
        '',
        overdue
          ? `“${post.title}” was due at ${a.dueAt} and is still ${post.status}.`
          : `“${post.title}” is due at ${a.dueAt}.`,
        a.note ? `Note: ${a.note}` : '',
        'Open the admin editor to finish it, or ask for a new due date.',
      ].filter(Boolean).join('\n'),
    }).catch(() => ({ sent: false as const }));
    if (!result.sent) { skipped++; continue; }
    await markDueReminded(db, a.postId, a.dueAt);
    reminded++;
  }
  return { checked: assignments.length, reminded, skipped };
}

/** Queues the hourly due-reminder sweep unless one is already waiting. */
export async function scheduleNextDueReminders(db: MayoDB, runAtMs: number = Date.now() + 60 * 60 * 1000): Promise<void> {
  const { backgroundJobs } = schemaFor(db);
  const existing = await execAll(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs)
      .where(and(eq(backgroundJobs.type, 'editorial:due-reminders'), eq(backgroundJobs.status, 'pending')))
  );
  if (existing.length > 0) return;
  await enqueueJob(db, { type: 'editorial:due-reminders', uniqueKey: 'editorial:due-reminders', runAt: new Date(runAtMs).toISOString() });
}
