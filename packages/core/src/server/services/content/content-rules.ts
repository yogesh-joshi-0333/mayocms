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
