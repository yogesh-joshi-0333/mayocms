/**
 * @module services/content/post-access.ts
 * @description The one rule for who may read the body of a published members-only post. Every reader (REST API,
 * AI tools, compatibility API, comments, themes) must ask here or through `lockPostsForViewer`, so they cannot disagree.
 */
import { levelLockedPostIds } from '../plugins/plugin-members.js';

export interface PostReader {
  id: string;
  roleId: string;
  permissions?: string[];
}

/**
 * Of these posts, the ids whose body and custom fields `user` may not read: members-only posts when nobody is signed
 * in, and posts restricted to member levels the user does not hold. Editors and above, and a post's own author, read all.
 */
export async function lockedPostIds(
  rows: Array<{ id: string; visibility?: string | null; authorId?: string | null }>,
  user: PostReader | null | undefined
): Promise<Set<string>> {
  const members = rows.filter((r) => r.visibility === 'members');
  if (!user) return new Set(members.map((r) => r.id));
  return levelLockedPostIds(members.filter((r) => r.authorId !== user.id).map((r) => r.id), user);
}
