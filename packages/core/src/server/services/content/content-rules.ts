/**
 * @module services/content/content-rules.ts
 * @description Who may publish and who may edit a post. Every API that writes posts (admin
 * content API, MCP) must use these so one route can't grant more than another.
 */

import { can } from '../auth/policy.js';

interface RuleUser {
  id: string;
  roleId: string;
  permissions: string[];
}

/** Statuses that make content public (or scheduled to be), so they need publish rights. */
export const PUBLISH_STATUSES: readonly string[] = ['published', 'scheduled', 'private'];

export function canPublish(user: RuleUser): boolean {
  return can(user, 'posts:publish');
}

/** Holders of `posts:edit-others` (editors and up by default) may edit any post; everyone else only their own. */
export function canMutatePost(user: RuleUser, authorId: string): boolean {
  if (can(user, 'posts:edit-others')) return true;
  return user.id === authorId;
}

/**
 * Whether `user` may save (or delete) a post that is now `currentStatus`, moving it to `nextStatus`. Without
 * publish rights, public or scheduled content may not be changed and nothing may become so: an edit to a
 * published post goes live at once, without review (WordPress refuses contributors the same).
 */
export function canSavePostStatus(user: RuleUser, currentStatus: string, nextStatus: string = currentStatus): boolean {
  if (canPublish(user)) return true;
  return !PUBLISH_STATUSES.includes(currentStatus) && !PUBLISH_STATUSES.includes(nextStatus);
}

export type PostStatus = 'draft' | 'pending' | 'published' | 'private' | 'scheduled' | 'archived' | 'trash';

export const POST_STATUSES: readonly PostStatus[] = ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'];

/**
 * Allowed status moves (a same-status save is always allowed). Trashed content must be restored to
 * draft or pending first; it can't jump straight back to public, scheduled or archived.
 */
export const POST_TRANSITIONS: Readonly<Record<PostStatus, readonly PostStatus[]>> = {
  draft: ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'],
  pending: ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'],
  published: ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'],
  private: ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'],
  scheduled: ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'],
  archived: ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'],
  trash: ['draft', 'pending', 'trash'],
};

export function canTransitionStatus(from: string, to: string): boolean {
  const allowed = POST_TRANSITIONS[from as PostStatus];
  return allowed ? allowed.includes(to as PostStatus) : false;
}

export type StatusChangeDenial = { code: 'INVALID_TRANSITION' | 'FORBIDDEN'; httpStatus: 422 | 403 };

/**
 * One check for every post write path (admin API, WP REST, MCP/AI): the transition table first, then the
 * publish-rights rule. Returns null when the move is allowed.
 */
export function checkStatusChange(user: RuleUser, from: string, to: string): StatusChangeDenial | null {
  if (!canTransitionStatus(from, to)) return { code: 'INVALID_TRANSITION', httpStatus: 422 };
  if (!canSavePostStatus(user, from, to)) return { code: 'FORBIDDEN', httpStatus: 403 };
  return null;
}
