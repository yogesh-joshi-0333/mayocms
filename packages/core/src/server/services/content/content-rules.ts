/**
 * @module services/content/content-rules.ts
 * @description Who may publish and who may edit a post. Every API that writes posts (admin
 * content API, MCP) must use these so one route can't grant more than another.
 */

interface RuleUser {
  id: string;
  roleId: string;
  permissions: string[];
}

/** Statuses that make content public (or scheduled to be), so they need publish rights. */
export const PUBLISH_STATUSES: readonly string[] = ['published', 'scheduled', 'private'];

export function canPublish(user: RuleUser): boolean {
  return user.roleId === 'super-admin' || user.permissions.includes('posts:publish');
}

/** Editors and above may edit any post; everyone else only their own. */
export function canMutatePost(user: RuleUser, authorId: string): boolean {
  if (['super-admin', 'admin', 'editor'].includes(user.roleId)) return true;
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
