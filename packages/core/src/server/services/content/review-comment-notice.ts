/**
 * @module services/content/review-comment-notice.ts
 * @description Emails the people a review comment concerns (task 70): the
 * post's author and whoever the post is assigned to, unless they wrote the
 * comment themselves. Direct mail like the comment-author notice; when the
 * notification centre lands this should route through it so per-user
 * preferences apply. Mail never delays or fails saving the comment.
 */

import { inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { isEmailConfigured, sendMail } from '../email/mailer.js';
import { getAssignment } from './content-lifecycle.js';

export type ReviewCommentNotice = 'queued' | 'skipped-self' | 'skipped-inactive' | 'not-configured';

/**
 * Queues the notice in the background and says what happened, so the editor
 * can word it honestly ("they have been emailed" only when mail is set up
 * and somebody other than the writer is being told).
 */
export async function notifyReviewComment(
  db: MayoDB,
  post: { id: string; title: string; authorId: string; postTypeSlug: string },
  writer: { id: string; displayName: string; email?: string },
  body: string
): Promise<ReviewCommentNotice> {
  const assignment = await getAssignment(db, post.id).catch(() => null);
  // The writer is never emailed about their own comment, whether they are
  // the post's author, its assignee, or both. Compare ids trimmed and
  // case-insensitively: MariaDB/MySQL varchar ids come back exactly as
  // stored, but the assignment JSON and the session may not agree on case.
  const writerId = writer.id.trim().toLowerCase();
  const recipientIds = [...new Set(
    [post.authorId, assignment?.assigneeId]
      .filter((id): id is string => Boolean(id?.trim()))
      .map((id) => id.trim())
  )].filter((id) => id.toLowerCase() !== writerId);
  if (recipientIds.length === 0) return 'skipped-self';
  if (!isEmailConfigured()) return 'not-configured';

  const { users } = schemaFor(db);
  const recipients = await execAll(
    db.select({ id: users.id, email: users.email, status: users.status }).from(users).where(inArray(users.id, recipientIds))
  ).catch(() => []);
  // Belt and braces: drop the writer again by id and by email, and mail
  // each address once even if author and assignee rows share one.
  const writerEmail = writer.email?.trim().toLowerCase();
  const seen = new Set<string>();
  const active = recipients.filter((r) => {
    if (r.status !== 'active' || !r.email) return false;
    if (String(r.id).trim().toLowerCase() === writerId) return false;
    const email = r.email.trim().toLowerCase();
    if (writerEmail && email === writerEmail) return false;
    if (seen.has(email)) return false;
    seen.add(email);
    return true;
  });
  if (active.length === 0) return 'skipped-inactive';

  const text = [
    `${writer.displayName} left a review comment on "${post.title}":`,
    '',
    body,
    '',
    'Open it in Admin → Content to reply or mark it resolved.',
  ].join('\n');
  for (const recipient of active) {
    void sendMail({
      to: recipient.email,
      subject: `Review comment on "${post.title}"`,
      text,
    }).catch(() => undefined);
  }
  return 'queued';
}
