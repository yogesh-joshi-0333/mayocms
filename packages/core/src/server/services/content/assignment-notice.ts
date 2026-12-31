/**
 * @module services/content/assignment-notice.ts
 * @description Editorial assignment email (task 70): tell the assignee, once,
 * when a post is assigned to them or the note/due date changes. Direct mail
 * like the comment-author notice; when the notification centre (79/80) lands,
 * route this through it so preferences apply.
 */
import { getEnvConfig } from '../../config/env.js';
import { isEmailConfigured, sendMail } from '../email/mailer.js';
import type { PostAssignment } from './content-lifecycle.js';

export type AssignmentNotification = 'queued' | 'skipped-self' | 'skipped-unchanged' | 'skipped-inactive' | 'not-configured';

/** Why an assignment save does or does not email the assignee. Pure, so the rule is testable. */
export function assignmentNotificationDecision(input: {
  previous: PostAssignment | null;
  next: PostAssignment;
  actorId: string;
  emailConfigured: boolean;
  assigneeActive?: boolean;
}): AssignmentNotification {
  if (input.next.assigneeId === input.actorId) return 'skipped-self';
  if (input.assigneeActive === false) return 'skipped-inactive';
  const prev = input.previous;
  if (
    prev &&
    prev.assigneeId === input.next.assigneeId &&
    (prev.note ?? '') === (input.next.note ?? '') &&
    (prev.dueAt ?? null) === (input.next.dueAt ?? null)
  ) {
    return 'skipped-unchanged';
  }
  if (!input.emailConfigured) return 'not-configured';
  return 'queued';
}

/**
 * Emails the assignee in the background (mail never delays or fails the save)
 * and answers what happened, for the editor to show honestly. The mail is
 * dispatched synchronously — no database lookup in between — so it cannot
 * drift in after later work on a slower database (MariaDB/PostgreSQL) and
 * be mistaken for that work's mail; the caller passes the site name it
 * already read while saving.
 */
export function notifyAssignee(input: {
  previous: PostAssignment | null;
  next: PostAssignment;
  actor: { id: string; displayName: string };
  assignee: { email: string; displayName: string; status?: string };
  post: { id: string; title: string; postTypeSlug: string };
  siteName?: string;
}): AssignmentNotification {
  const decision = assignmentNotificationDecision({
    previous: input.previous,
    next: input.next,
    actorId: input.actor.id,
    emailConfigured: isEmailConfigured() && Boolean(input.assignee.email),
    assigneeActive: input.assignee.status === undefined || input.assignee.status === 'active',
  });
  if (decision !== 'queued') return decision;
  const site = input.siteName?.trim() || 'Mayo';
  const base = getEnvConfig().SITE_URL.replace(/\/+$/, '');
  const lines = [
    `Hi ${input.assignee.displayName},`,
    '',
    `${input.actor.displayName} assigned "${input.post.title}" to you on ${site}.`,
  ];
  if (input.next.note) lines.push('', `Note: ${input.next.note}`);
  if (input.next.dueAt) lines.push('', `Due: ${new Date(input.next.dueAt).toUTCString()}`);
  lines.push('', `Open it in the editor: ${base}/admin/content/${input.post.postTypeSlug}/edit/${input.post.id}`);
  void sendMail({
    to: input.assignee.email,
    subject: `Assigned to you: "${input.post.title}"`,
    text: lines.join('\n'),
  }).catch(() => undefined); // sendMail never throws; this only guards the transport
  return decision;
}
