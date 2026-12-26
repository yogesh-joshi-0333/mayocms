/**
 * @module services/content/post-access.ts
 * @description The one rule for who may read the body of a published members-only post. Every reader (REST API,
 * AI tools, compatibility API, comments, themes) must ask here or through `lockPostsForViewer`, so they cannot disagree.
 */
import { inArray } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { levelLockedPostIds } from '../plugins/plugin-members.js';
import { unlockedPostIds } from './post-password.js';

export interface PostReader {
  id: string;
  roleId: string;
  permissions?: string[];
}

/**
 * Of these posts, the ids whose body and custom fields `user` may not read: members-only posts when nobody is signed
 * in, posts restricted to member levels the user does not hold, and password-protected posts the request's unlock
 * cookies (`cookies`) do not open. Editors and above, and a post's own author, read all.
 */
export async function lockedPostIds(
  rows: Array<{ id: string; visibility?: string | null; authorId?: string | null }>,
  user: PostReader | null | undefined,
  cookies?: Record<string, string | undefined>
): Promise<Set<string>> {
  const members = rows.filter((r) => r.visibility === 'members');
  const locked = !user
    ? new Set(members.map((r) => r.id))
    : await levelLockedPostIds(members.filter((r) => r.authorId !== user.id).map((r) => r.id), user);
  const protectedRows = rows.filter(
    (r) => r.visibility === 'password' && !(user && (r.authorId === user.id || user.permissions?.includes('posts:edit-others')))
  );
  if (protectedRows.length > 0) {
    const { db } = getDatabase();
    const { posts } = schemaFor(db);
    const hashes = await execAll(
      db.select({ id: posts.id, visibility: posts.visibility, postPasswordHash: posts.postPasswordHash }).from(posts).where(inArray(posts.id, protectedRows.map((r) => r.id)))
    );
    const open = await unlockedPostIds(db, hashes, cookies);
    for (const r of protectedRows) if (!open.has(r.id)) locked.add(r.id);
  }
  return locked;
}
