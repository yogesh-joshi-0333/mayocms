/**
 * @module services/content/comment-service.ts
 * @description The one place a comment is created, moderated or deleted, so
 * the core API (`/api/v1/comments`) and the compatibility API
 * (`/wp-json/wp/v2/comments`) share exactly the same rules: comments can be
 * switched off, only a post the visitor could read may be commented on,
 * replies need an approved parent on the same post, moderation and the
 * `pre_comment_approved` filter decide the starting status, hooks fire, the
 * post author is emailed, and the cached post page is dropped when what
 * visitors see changes. The commenter's email is never sent to plugins.
 */

import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { fireHook } from '../plugins/core-hooks.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { postPublicPath } from './redirect-service.js';
import { lockedPostIds } from './post-access.js';
import { getCommentsOpen } from './content-lifecycle.js';
import { sendMail } from '../email/mailer.js';
import { getEnvConfig } from '../../config/env.js';

export type CommentStatus = 'pending' | 'approved' | 'spam' | 'trash';

export interface CommentRow {
  id: string;
  postId: string;
  authorName: string;
  authorEmail: string;
  userId: string | null;
  content: string;
  status: CommentStatus;
  parentId: string | null;
  createdAt: string;
}

export interface CommentActor {
  id: string;
  roleId: string;
  permissions: string[];
}

async function getBoolSetting(db: MayoDB, key: string, fallback: boolean): Promise<boolean> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
  if (!row) return fallback;
  return row.value === 'true';
}

/** The public addresses a comment shows on: the post's own path, plus the language-suffix-free form a translation is served under. */
function commentCachePaths(post: { slug: string; postTypeSlug: string; locale: string }): string[] {
  const paths = [postPublicPath(post.postTypeSlug, post.slug)];
  // The comments feeds list this comment too: the site feed and the post's own, in every format.
  for (const ext of ['xml', 'atom', 'json']) {
    paths.push(`xml:feed:/comments/feed.${ext}`);
    paths.push(`xml:feed:${postPublicPath(post.postTypeSlug, post.slug)}/comments/feed.${ext}`);
  }
  const suffix = `-${post.locale}`;
  if (post.locale && post.slug.toLowerCase().endsWith(suffix.toLowerCase()) && post.slug.length > suffix.length) {
    paths.push(postPublicPath(post.postTypeSlug, post.slug.slice(0, -suffix.length)));
  }
  return paths;
}

/**
 * Drops only the commented post's cached copies. A comment that was not
 * approved and still is not changes nothing a visitor can see, so the caller
 * does not call this then. If the post row is gone the safe answer is the
 * old one: drop everything.
 */
async function invalidateCommentPost(db: MayoDB, postId: string): Promise<void> {
  const { posts } = schemaFor(db);
  const post = await execGet(
    db.select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug, locale: posts.locale }).from(posts).where(eq(posts.id, postId))
  );
  if (post) publicRouteCache.invalidatePaths(commentCachePaths(post));
  else publicRouteCache.invalidateAll();
}

export type CreateCommentResult =
  | { ok: true; comment: CommentRow; postWpId: number | null }
  | { ok: false; reason: 'disabled' | 'closed' | 'post-not-found' | 'parent-invalid' };

export async function createComment(
  db: MayoDB,
  input: {
    postId: string;
    authorName: string;
    authorEmail: string;
    content: string;
    parentId?: string | null;
    user?: CommentActor | null;
    cookies?: Record<string, string | undefined>;
    ipAddress?: string | null;
  }
): Promise<CreateCommentResult> {
  if (!(await getBoolSetting(db, 'comments_enabled', true))) return { ok: false, reason: 'disabled' };
  const { comments, posts, users } = schemaFor(db);
  const isPrivileged =
    input.user?.roleId === 'super-admin' || !!input.user?.permissions.includes('comments:moderate');
  const post = await execGet(
    db
      .select({ id: posts.id, wpId: posts.wpId, title: posts.title, authorId: posts.authorId, status: posts.status, visibility: posts.visibility, slug: posts.slug, postTypeSlug: posts.postTypeSlug, locale: posts.locale })
      .from(posts)
      .where(eq(posts.id, input.postId))
  );
  // Only a post this visitor could read may be commented on: published, and not locked for them.
  // Editors and above may also comment on posts they are still working on. One answer for every refusal, so the
  // existence of a draft is not revealed.
  const readable = post && (isPrivileged || (post.status === 'published' && (await lockedPostIds([post], input.user ?? undefined, input.cookies)).size === 0));
  if (!post || !readable) return { ok: false, reason: 'post-not-found' };
  // Comments closed on this one post: refused here, before anything is stored,
  // so no hook fires and no mail is sent for a comment that must not exist.
  // (The core route used to save then delete it; the WP API never checked.)
  if (!(await getCommentsOpen(db, post.id))) return { ok: false, reason: 'closed' };
  // A reply goes under an approved comment of this same post.
  if (input.parentId) {
    const parent = await execGet(
      db.select({ id: comments.id }).from(comments).where(and(eq(comments.id, input.parentId), eq(comments.postId, post.id), eq(comments.status, 'approved')))
    );
    if (!parent) return { ok: false, reason: 'parent-invalid' };
  }

  const requiresModeration = await getBoolSetting(db, 'comment_moderation', true);
  const defaultStatus: CommentStatus = requiresModeration && !isPrivileged ? 'pending' : 'approved';
  // pre_comment_approved: a plugin (spam filter, word list) may decide the status before the comment is saved.
  // The context has no email and no IP address. Anything but pending/approved/spam keeps Mayo's choice.
  const filtered = await pluginEngine.filters
    .apply<unknown>('pre_comment_approved', defaultStatus, {
      postId: post.id,
      authorName: input.authorName,
      content: input.content,
      parentId: input.parentId ?? null,
      userId: input.user?.id ?? null,
    })
    .catch(() => defaultStatus);
  const status: CommentStatus =
    filtered === 'pending' || filtered === 'approved' || filtered === 'spam' ? filtered : defaultStatus;
  const comment: CommentRow = {
    id: randomUUID(),
    postId: post.id,
    authorName: input.authorName,
    authorEmail: input.authorEmail,
    userId: input.user?.id ?? null,
    content: input.content,
    status,
    parentId: input.parentId ?? null,
    createdAt: new Date().toISOString(),
  };
  await execRun(db.insert(comments).values({ ...comment, ipAddress: input.ipAddress ?? null }));

  if (status === 'approved') publicRouteCache.invalidatePaths(commentCachePaths(post));
  fireHook('comment_post', { commentId: comment.id, postId: post.id, status, authorName: input.authorName, userId: comment.userId, parentId: comment.parentId, content: input.content });

  // Tell the post's author, unless they wrote the comment or it was marked as spam. Mail never delays or fails the comment.
  if (status !== 'spam' && input.user?.id !== post.authorId) {
    const author = await execGet(db.select({ email: users.email }).from(users).where(eq(users.id, post.authorId)));
    if (author?.email) {
      void sendMail({
        to: author.email,
        replyTo: input.authorEmail,
        subject: `New comment on "${post.title}"`,
        text: [
          `${input.authorName} commented on "${post.title}":`,
          '',
          input.content,
          '',
          status === 'pending'
            ? 'It is waiting for your approval in Admin → Comments:'
            : 'It is already visible on your site. All comments:',
          `${getEnvConfig().SITE_URL.replace(/\/+$/, '')}/admin/comments`,
        ].join('\n'),
      }).catch(() => undefined);
    }
  }
  return { ok: true, comment, postWpId: post.wpId ?? null };
}

export async function getComment(db: MayoDB, id: string): Promise<CommentRow | null> {
  const { comments } = schemaFor(db);
  const row = await execGet(db.select().from(comments).where(eq(comments.id, id)));
  return row ? ({ ...row, status: row.status as CommentStatus } as CommentRow) : null;
}

/** Moderation/edit: status, words or author name. Null when there is no such comment. */
export async function updateComment(
  db: MayoDB,
  id: string,
  patch: { status?: CommentStatus; content?: string; authorName?: string }
): Promise<CommentRow | null> {
  const { comments } = schemaFor(db);
  const before = await getComment(db, id);
  if (!before) return null;
  const set: Record<string, string> = {};
  if (patch.status !== undefined) set.status = patch.status;
  if (patch.content !== undefined) set.content = patch.content;
  if (patch.authorName !== undefined) set.authorName = patch.authorName;
  if (Object.keys(set).length > 0) {
    await execRun(db.update(comments).set(set).where(eq(comments.id, id)));
  }
  const after = { ...before, ...patch };
  // Only a change into or out of `approved` (or edited words on an approved
  // comment) changes what visitors see on the post.
  const visibilityChanged =
    before.status !== after.status && (before.status === 'approved' || after.status === 'approved');
  const wordsChanged = after.status === 'approved' && (patch.content !== undefined || patch.authorName !== undefined);
  if (visibilityChanged || wordsChanged) await invalidateCommentPost(db, before.postId);
  if (before.status !== after.status) {
    fireHook('transition_comment_status', { commentId: id, postId: before.postId, oldStatus: before.status, newStatus: after.status });
  }
  return after;
}

/** Permanent delete. Null when there is no such comment. */
export async function deleteComment(db: MayoDB, id: string): Promise<CommentRow | null> {
  const { comments } = schemaFor(db);
  const gone = await getComment(db, id);
  if (!gone) return null;
  await execRun(db.delete(comments).where(eq(comments.id, id)));
  fireHook('delete_comment', { commentId: id, postId: gone.postId });
  if (gone.status === 'approved') await invalidateCommentPost(db, gone.postId);
  return gone;
}
