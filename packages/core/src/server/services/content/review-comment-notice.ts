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
  writer: { id: string; displayName: string },
  body: string
): Promise<ReviewCommentNotice> {
  const assignment = await getAssignment(db, post.id).catch(() => null);
  const recipientIds = [...new Set([post.authorId, assignment?.assigneeId].filter((id): id is string => Boolean(id)))]
    .filter((id) => id !== writer.id);
  if (recipientIds.length === 0) return 'skipped-self';
  if (!isEmailConfigured()) return 'not-configured';

  const { users } = schemaFor(db);
  const recipients = await execAll(
    db.select({ email: users.email, status: users.status }).from(users).where(inArray(users.id, recipientIds))
  ).catch(() => []);
  const active = recipients.filter((r) => r.status === 'active' && r.email);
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
