/**
 * @module routes/comments.ts
 * @description WordPress-equivalent Comments & Moderation API (/api/v1/comments).
 */

import { fireHook } from '../services/plugins/core-hooks.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun } from '../db/async-adapter.js';
import { comments, posts, siteSettings } from '../db/schema.js';
import { optionalAuth, requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { postPublicPath } from '../services/content/redirect-service.js';
import { getSiteDir } from '../config/paths.js';
import { lockedPostIds } from '../services/content/post-access.js';
import { notify } from '../services/notifications/notification-service.js';
import { API_VERSION } from '../http/api-version.js';

const CreateCommentSchema = z.object({
  postId: z.string().min(1),
  authorName: z.string().trim().min(1).max(80),
  authorEmail: z.string().trim().email().max(120),
  content: z.string().trim().min(2).max(2000),
  parentId: z.string().optional(),
  _hp: z.string().optional(),
});

const ModerateCommentSchema = z.object({
  status: z.enum(['approved', 'pending', 'spam', 'trash']),
});

const BulkCommentSchema = z.object({
  action: z.enum(['approved', 'pending', 'spam', 'trash', 'delete']),
  ids: z.array(z.string().min(1).max(64)).min(1).max(200),
});

type CommentStatus = 'pending' | 'approved' | 'spam';

function isNewCommentStatus(value: unknown): value is CommentStatus {
  return value === 'pending' || value === 'approved' || value === 'spam';
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

async function getBoolSetting(key: string, fallback: boolean): Promise<boolean> {
  const { db } = getDatabase(getDbPath());
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
  if (!row) return fallback;
  return row.value === 'true';
}

/** The public addresses a comment shows on: the post's own path, plus the language-suffix-free form a translation is served under. */
function commentCachePaths(post: { slug: string; postTypeSlug: string; locale: string }): string[] {
  const paths = [postPublicPath(post.postTypeSlug, post.slug)];
  const suffix = `-${post.locale}`;
  if (post.locale && post.slug.toLowerCase().endsWith(suffix.toLowerCase()) && post.slug.length > suffix.length) {
    paths.push(postPublicPath(post.postTypeSlug, post.slug.slice(0, -suffix.length)));
  }
  return paths;
}

/**
 * Drops only the commented post's cached copies (task 218 step 1). A comment that was not
 * approved and still is not changes nothing a visitor can see, so the caller does not call
 * this then. If the post row is gone the safe answer is the old one: drop everything.
 */
async function invalidateCommentPost(postId: string): Promise<void> {
  const { db } = getDatabase(getDbPath());
  const post = await execGet(
    db.select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug, locale: posts.locale }).from(posts).where(eq(posts.id, postId))
  );
  if (post) publicRouteCache.invalidatePaths(commentCachePaths(post));
  else publicRouteCache.invalidateAll();
}

export function commentsRouter(): Router {
  const router = Router();

  // All comments (incl. pending/spam and commenters' emails) and moderation: editors and up, like WordPress.
  router.get('/', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const status = String(req.query.status ?? 'all');
    if (!['all', 'pending', 'approved', 'spam', 'trash'].includes(status)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown comment status filter.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Paged like /api/v1/users: a busy site has thousands of comments, and a spam wave must not slow the admin.
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(req.query.perPage)) || 50));
    const { db } = getDatabase(getDbPath());
    const filter = status !== 'all' ? eq(comments.status, status as 'approved' | 'pending' | 'spam' | 'trash') : undefined;

    const rows = await execAll(db
      .select({
        id: comments.id,
        postId: comments.postId,
        postTitle: posts.title,
        postSlug: posts.slug,
        postTypeSlug: posts.postTypeSlug,
        authorName: comments.authorName,
        authorEmail: comments.authorEmail,
        content: comments.content,
        status: comments.status,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .innerJoin(posts, eq(comments.postId, posts.id))
      .where(filter)
      .orderBy(desc(comments.createdAt), desc(comments.id))
      .limit(perPage)
      .offset((page - 1) * perPage));
    const totalRow = await execGet(db.select({ total: count() }).from(comments).innerJoin(posts, eq(comments.postId, posts.id)).where(filter));

    res.status(200).json({
      success: true,
      data: { items: rows, total: Number(totalRow?.total ?? 0), page, perPage },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.post('/', optionalAuth(), createRateLimiter({ name: 'comments', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response) => {
    if (!(await getBoolSetting('comments_enabled', true))) {
      res.status(403).json({
        success: false,
        error: { code: 'COMMENTS_DISABLED', message: 'Comments are currently closed.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const parsed = CreateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid comment submission.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    // Honeypot anti-spam trap
    if (parsed.data._hp && parsed.data._hp.trim().length > 0) {
      res.status(201).json({
        success: true,
        data: { message: 'Comment submitted.' },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const isPrivileged =
      req.userSession?.user.roleId === 'super-admin' || !!req.userSession?.user.permissions.includes('comments:moderate');
    const post = await execGet(
      db
        .select({ id: posts.id, title: posts.title, authorId: posts.authorId, status: posts.status, visibility: posts.visibility, slug: posts.slug, postTypeSlug: posts.postTypeSlug, locale: posts.locale })
        .from(posts)
        .where(eq(posts.id, parsed.data.postId))
    );
    // Only a post this visitor could read may be commented on: published, and not locked for them.
    // Editors and above may also comment on posts they are still working on. One answer for every refusal, so the
    // existence of a draft is not revealed.
    const readable = post && (isPrivileged || (post.status === 'published' && (await lockedPostIds([post], req.userSession?.user, req.cookies as Record<string, string | undefined>)).size === 0));
    if (!post || !readable) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // A reply goes under an approved comment of this same post.
    if (parsed.data.parentId) {
      const parent = await execGet(
        db.select({ id: comments.id }).from(comments).where(and(eq(comments.id, parsed.data.parentId), eq(comments.postId, post.id), eq(comments.status, 'approved')))
      );
      if (!parent) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'You can only reply to an approved comment on this post.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    const requiresModeration = await getBoolSetting('comment_moderation', true);

    const defaultStatus: CommentStatus = requiresModeration && !isPrivileged ? 'pending' : 'approved';
    // pre_comment_approved: a plugin (spam filter, word list) may decide the status before the comment is saved.
    // The context has no email and no IP address. Anything but pending/approved/spam keeps Mayo's choice.
    const filtered = await pluginEngine.filters
      .apply<unknown>('pre_comment_approved', defaultStatus, {
        postId: post.id,
        authorName: parsed.data.authorName,
        content: parsed.data.content,
        parentId: parsed.data.parentId ?? null,
        userId: req.userSession?.user.id ?? null,
      })
      .catch(() => defaultStatus);
    const status: CommentStatus = isNewCommentStatus(filtered) ? filtered : defaultStatus;
    const id = randomUUID();
    const nowIso = new Date().toISOString();

    await execRun(db.insert(comments)
      .values({
        id,
        postId: parsed.data.postId,
        authorName: parsed.data.authorName,
        authorEmail: parsed.data.authorEmail,
        userId: req.userSession?.user.id ?? null,
        content: parsed.data.content,
        status,
        parentId: parsed.data.parentId ?? null,
        ipAddress: req.ip ?? req.socket.remoteAddress ?? null,
        createdAt: nowIso,
      }));

    if (status === 'approved') {
      publicRouteCache.invalidatePaths(commentCachePaths(post));
    }
    // The commenter's email is personal data: not sent to plugins.
    fireHook('comment_post', { commentId: id, postId: parsed.data.postId, status, authorName: parsed.data.authorName, userId: req.userSession?.user.id ?? null, parentId: parsed.data.parentId ?? null, content: parsed.data.content });

    // Tell the post's author, unless they wrote the comment or it was marked as spam.
    // Bell + email follow the author's preference; never delays or fails the comment.
    if (status !== 'spam' && req.userSession?.user.id !== post.authorId) {
      void notify(db, {
        userIds: [post.authorId],
        category: 'comments',
        title: `New comment on "${post.title}"`,
        body: `${parsed.data.authorName} commented: ${parsed.data.content} ${status === 'pending' ? 'It is waiting for your approval in Admin → Comments.' : 'It is already visible on your site.'}`,
        link: '/admin/comments',
      }).catch(() => undefined);
    }

    res.status(201).json({
      success: true,
      // A spam verdict is not shown to the sender: it reads like any comment waiting for approval.
      data: {
        id,
        status: status === 'spam' ? 'pending' : status,
        message:
          status !== 'approved'
            ? 'Your comment is awaiting moderation.'
            : 'Comment published!',
      },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/comments/bulk  { action, ids[] }
   * Same per-item contract as content bulk (task 54): each id is checked and
   * applied on its own, hooks and cache invalidation match the single-item
   * routes, and every failure comes back with its reason.
   */
  router.post('/bulk', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const parsed = BulkCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid bulk request.', httpStatus: 400, details: parsed.error.flatten() },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { action } = parsed.data;
    const ids = [...new Set(parsed.data.ids)];
    const { db } = getDatabase(getDbPath());
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const id of ids) {
      try {
        const before = await execGet(db.select({ status: comments.status, postId: comments.postId }).from(comments).where(eq(comments.id, id)));
        if (!before) { results.push({ id, ok: false, error: 'Comment not found.' }); continue; }
        if (action === 'delete') {
          await execRun(db.delete(comments).where(eq(comments.id, id)));
          fireHook('delete_comment', { commentId: id, postId: before.postId });
          if (before.status === 'approved') await invalidateCommentPost(before.postId);
        } else {
          await execRun(db.update(comments).set({ status: action }).where(eq(comments.id, id)));
          if (before.status !== action && (before.status === 'approved' || action === 'approved')) {
            await invalidateCommentPost(before.postId);
          }
          if (before.status !== action) {
            fireHook('transition_comment_status', { commentId: id, postId: before.postId, oldStatus: before.status, newStatus: action });
          }
        }
        results.push({ id, ok: true });
      } catch (err) {
        results.push({ id, ok: false, error: err instanceof Error ? err.message : 'Failed.' });
      }
    }
    const ok = results.filter((r) => r.ok).length;
    res.status(200).json({
      success: true,
      data: { action, ok, failed: ids.length - ok, results },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.patch('/:id', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const parsed = ModerateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const before = await execGet(db.select({ status: comments.status, postId: comments.postId }).from(comments).where(eq(comments.id, id)));
    if (!before) {
      res.status(404).json({
        success: false,
        error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    await execRun(db.update(comments).set({ status: parsed.data.status }).where(eq(comments.id, id)));
    // Only a change into or out of `approved` changes what visitors see on the post.
    if (before.status !== parsed.data.status && (before.status === 'approved' || parsed.data.status === 'approved')) {
      await invalidateCommentPost(before.postId);
    }
    if (before && before.status !== parsed.data.status) {
      fireHook('transition_comment_status', { commentId: id, postId: before.postId, oldStatus: before.status, newStatus: parsed.data.status });
    }

    res.status(200).json({
      success: true,
      data: { id, status: parsed.data.status },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.delete('/:id', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const gone = await execGet(db.select({ postId: comments.postId, status: comments.status }).from(comments).where(eq(comments.id, id)));
    if (!gone) {
      res.status(404).json({
        success: false,
        error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    await execRun(db.delete(comments).where(eq(comments.id, id)));
    fireHook('delete_comment', { commentId: id, postId: gone.postId });
    if (gone.status === 'approved') await invalidateCommentPost(gone.postId);

    res.status(200).json({
      success: true,
      data: { deletedId: id },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
