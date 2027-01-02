/**
 * @module routes/comments.ts
 * @description WordPress-equivalent Comments & Moderation API (/api/v1/comments).
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { randomUUID } from 'node:crypto';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, asc, count, desc, eq, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun } from '../db/async-adapter.js';
import { comments, posts, siteSettings, users } from '../db/schema.js';
import { optionalAuth, requirePermission } from '../middleware/auth.js';
import { getSiteDir } from '../config/paths.js';
import { lockedPostIds } from '../services/content/post-access.js';
import { notify } from '../services/notifications/notification-service.js';
import { getApprovedCommentsPage } from '../services/content/public-content-service.js';
import { sendMail } from '../services/email/mailer.js';
import { createComment, deleteComment, updateComment } from '../services/content/comment-service.js';
import { API_VERSION } from '../http/api-version.js';
import { applyFields, ListQueryError, paginationMeta, parseListQuery, sendListQueryError } from '../http/list-query.js';
import { setPaginationLinks } from '../http/respond.js';
import { answerNotModified, ifMatchOk } from '../http/etag.js';
import { cursorLinkHeader, decodeCursor, encodeCursor } from '../http/cursor.js';
import { cleanAuthorUrl, commentAuthorUrls, deleteCommentAuthorUrl, saveCommentAuthorUrl } from '../services/content/comment-author-url.js';
import { recordAudit } from '../services/audit/audit-log-service.js';

import { fireHook } from '../services/plugins/core-hooks.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { postPublicPath } from '../services/content/redirect-service.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
const CreateCommentSchema = z.object({
  postId: z.string().min(1),
  authorName: z.string().trim().min(1).max(80),
  authorEmail: z.string().trim().email().max(120),
  authorUrl: z.string().trim().max(300).optional(),
  content: z.string().trim().min(2).max(2000),
  parentId: z.string().optional(),
  _hp: z.string().optional(),
});

// A moderator may change the status, the words, or both in one call; at
// least one field must be present (checked in the route, after stripping).
const ModerateCommentSchema = z.object({
  status: z.enum(['approved', 'pending', 'spam', 'trash']).optional(),
  authorName: z.string().trim().min(1).max(80).optional(),
  authorEmail: z.string().trim().email().max(120).optional(),
  content: z.string().trim().min(2).max(2000).optional(),
});

const ReplyCommentSchema = z.object({
  content: z.string().trim().min(2).max(2000),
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

/** One comment in the moderation-list shape; the single read and its ETag use exactly this. */
async function commentShape(id: string) {
  const { db } = getDatabase(getDbPath());
  return execGet(db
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
    .where(eq(comments.id, id)));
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
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const postId = typeof req.query.postId === 'string' ? req.query.postId.trim() : '';
    if (search.length > 200 || postId.length > 64) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Search is too long.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Paged like /api/v1/users: a busy site has thousands of comments, and a spam wave must not slow the admin.
    // Cursor mode (task 140): ?cursor= from a previous answer's nextCursor walks the same
    // newest-first order by keyset, so comments arriving mid-walk cannot repeat or hide rows.
    // Shared list contract: an unknown or repeated sort, a sort direction or fields= is a 422 with
    // details instead of a silent newest-first answer. page/limit/perPage keep the forgiving clamping.
    let list: ReturnType<typeof parseListQuery>;
    try {
      list = parseListQuery(req.query, { sorts: ['newest', 'oldest'], defaultSort: 'newest' });
      // order is refused here, so it is read without a req.query.<name> access (kept out of the OpenAPI list).
      const directed = Object.hasOwn(req.query, 'order') || (typeof req.query.sort === 'string' && /^[+-]/.test(req.query.sort));
      if (directed) {
        throw new ListQueryError([{ path: 'sort', code: 'unknown_order', message: 'Comments sort by newest or oldest; order and +/- are not used.' }]);
      }
      if (list.sort === 'oldest' && req.query.cursor !== undefined) {
        throw new ListQueryError([{ path: 'sort', code: 'sort_with_cursor', message: 'A cursor walk is always newest first; use pages for sort=oldest.' }]);
      }
    } catch (err) {
      if (sendListQueryError(res, err)) return;
      throw err;
    }
    // Same clamping as parseListQuery; read here by name so the OpenAPI document keeps page/limit/perPage.
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(req.query.limit ?? req.query.perPage)) || 50));
    const { db } = getDatabase(getDbPath());
    const postIdFilter = typeof req.query.postId === 'string' && req.query.postId ? eq(comments.postId, req.query.postId) : undefined;
    const statusFilter = status !== 'all' ? eq(comments.status, status as 'approved' | 'pending' | 'spam' | 'trash') : undefined;
    // ?sort=oldest works with pages; a cursor walk is always newest first (checked above).
    const oldestFirst = list.sort === 'oldest';
    let cursorFilter;
    if (req.query.cursor !== undefined) {
      const cursor = decodeCursor(req.query.cursor, 2);
      if (!cursor) {
        res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'That cursor is not valid. Start again from the first page.', httpStatus: 422 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      cursorFilter = or(lt(comments.createdAt, String(cursor[0])), and(eq(comments.createdAt, String(cursor[0])), lt(comments.id, String(cursor[1]))));
    }
    // "!" escapes LIKE wildcards the same way on SQLite, PostgreSQL and MySQL/MariaDB
    // (a backslash escape is a string-literal escape on MySQL/MariaDB, so ESCAPE '\'
    // does not mean a backslash there and %/_ stayed wildcards).
    const likeEsc = (v: string) => v.toLowerCase().replace(/[!%_]/g, (c) => '!' + c);
    const searchFilter = search ? or(
      sql`lower(${comments.content}) like ${'%' + likeEsc(search) + '%'} escape '!'`,
      sql`lower(${comments.authorName}) like ${'%' + likeEsc(search) + '%'} escape '!'`,
      sql`lower(${comments.authorEmail}) like ${'%' + likeEsc(search) + '%'} escape '!'`,
    ) : undefined;
    const parentFilter = typeof req.query.parentId === 'string' && req.query.parentId ? eq(comments.parentId, req.query.parentId) : undefined;
    const parts = [postIdFilter, statusFilter, cursorFilter, searchFilter, parentFilter].filter(Boolean);
    const filter = parts.length ? and(...parts) : undefined;

    const rows = await execAll(db
      .select({
        id: comments.id,
        postId: comments.postId,
        postTitle: posts.title,
        postSlug: posts.slug,
        postTypeSlug: posts.postTypeSlug,
        parentId: comments.parentId,
        authorName: comments.authorName,
        authorEmail: comments.authorEmail,
        content: comments.content,
        status: comments.status,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .innerJoin(posts, eq(comments.postId, posts.id))
      .where(filter)
      .orderBy(...(oldestFirst ? [asc(comments.createdAt), asc(comments.id)] : [desc(comments.createdAt), desc(comments.id)]))
      .limit(perPage + 1)
      .offset(req.query.cursor !== undefined ? 0 : (page - 1) * perPage));
    const totalParts = [postIdFilter, statusFilter, searchFilter, parentFilter].filter(Boolean);
    const totalRow = await execGet(db.select({ total: count() }).from(comments).innerJoin(posts, eq(comments.postId, posts.id)).where(totalParts.length ? and(...totalParts) : undefined));
    const items = rows.slice(0, perPage);
    const last = items[items.length - 1];
    const nextCursor = !oldestFirst && rows.length > perPage && last ? encodeCursor([last.createdAt, last.id]) : null;
    if (nextCursor) res.set('Link', cursorLinkHeader('/api/v1/comments', req.query as Record<string, unknown>, nextCursor));

    const total = Number(totalRow?.total ?? 0);
    setPaginationLinks(req, res, paginationMeta(total, { page, limit: perPage }));
    const authorUrls = await commentAuthorUrls(db, rows.map((r) => r.id));
    const itemsWithUrl = items.map((r) => ({ ...r, authorUrl: authorUrls.get(r.id) ?? null }));
    res.status(200).json({
      success: true,
      data: { items: itemsWithUrl, total: Number(totalRow?.total ?? 0), page, perPage, nextCursor },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });


  // Bulk moderation for a spam wave: same rules, hooks and cache drops as the
  // single-comment routes, with a per-item result instead of failing the batch.
  router.post('/bulk', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const parsed = BulkCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid bulk request.'), httpStatus: 400, details: parsed.error.flatten() },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { action } = parsed.data;
    const ids = [...new Set(parsed.data.ids)];
    const { db } = getDatabase(getDbPath());
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    const cachePosts = new Set<string>();
    for (const id of ids) {
      const before = await execGet(db.select({ status: comments.status, postId: comments.postId }).from(comments).where(eq(comments.id, id)));
      if (!before) { results.push({ id, ok: false, error: 'Comment not found.' }); continue; }
      if (action === 'delete') {
        await execRun(db.delete(comments).where(eq(comments.id, id)));
        fireHook('delete_comment', { commentId: id, postId: before.postId });
        if (before.status === 'approved') cachePosts.add(before.postId);
      } else if (before.status !== action) {
        await execRun(db.update(comments).set({ status: action }).where(eq(comments.id, id)));
        fireHook('transition_comment_status', { commentId: id, postId: before.postId, oldStatus: before.status, newStatus: action });
        if (before.status === 'approved' || action === 'approved') cachePosts.add(before.postId);
      }
      results.push({ id, ok: true });
    }
    for (const postId of cachePosts) await invalidateCommentPost(postId);
    const okCount = results.filter((r) => r.ok).length;
    await recordAudit(db, { actorId: req.userSession!.user.id, action: `comment.bulk.${action}`, targetType: 'comment', targetId: null, details: { requested: ids.length, ok: okCount, failed: ids.length - okCount, ids: ids.slice(0, 200) } });
    res.status(200).json({
      success: true,
      data: { action, ok: okCount, failed: ids.length - okCount, results },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // Tab badges in Admin -> Comments without four list calls.
  router.get('/counts', requirePermission('comments:moderate'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select({ status: comments.status, n: count() }).from(comments)
      .innerJoin(posts, eq(comments.postId, posts.id)).groupBy(comments.status));
    const data = { all: 0, pending: 0, approved: 0, spam: 0, trash: 0 };
    for (const row of rows) {
      const n = Number(row.n ?? 0);
      data.all += n;
      if (row.status in data) data[row.status as keyof typeof data] += n;
    }
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  // Approved comments of one post for visitors and theme scripts, paged. Same reading rule as
  // posting: a draft, members-only or password post answers 404 to a visitor who may not read
  // it, so its existence (and its comments) is not confirmed. Emails and IPs never leave here.
  router.get('/public', optionalAuth(), createRateLimiter({ name: 'comments-public', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response) => {
    const postId = typeof req.query.postId === 'string' ? req.query.postId.trim() : '';
    if (!postId || postId.length > 100) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'A postId is required.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const isPrivileged =
      req.userSession?.user.roleId === 'super-admin' || !!req.userSession?.user.permissions.includes('comments:moderate');
    const post = await execGet(
      db.select({ id: posts.id, status: posts.status, visibility: posts.visibility }).from(posts).where(eq(posts.id, postId))
    );
    const readable =
      post &&
      (isPrivileged ||
        (post.status === 'published' &&
          (await lockedPostIds([post], req.userSession?.user, req.cookies as Record<string, string | undefined>)).size === 0));
    if (!post || !readable) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(100, Math.max(1, Math.trunc(Number(req.query.perPage)) || 20));
    const result = await getApprovedCommentsPage(post.id, page, perPage);
    // A public post's approved comments are the same for everyone and may be cached briefly;
    // anything a signed-in viewer unlocked stays private.
    res.setHeader('Cache-Control', post.visibility === 'public' && post.status === 'published' ? 'public, max-age=60' : 'private, no-store');
    res.status(200).json({
      success: true,
      data: { items: result.items, total: result.total, page: result.page, perPage: result.perPage, totalPages: Math.max(1, Math.ceil(result.total / result.perPage)) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.get('/:id', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const comment = await commentShape(String(req.params.id));
    if (!comment) {
      res.status(404).json({
        success: false,
        error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (answerNotModified(req, res, comment)) return;
    res.status(200).json({ success: true, data: comment, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.post('/', optionalAuth(), createRateLimiter({ name: 'comments', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response) => {
    const parsed = CreateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid comment submission.'), httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const authorUrl = parsed.data.authorUrl ? cleanAuthorUrl(parsed.data.authorUrl) : null;
    if (parsed.data.authorUrl && !authorUrl) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Website must be a plain http:// or https:// address.', httpStatus: 400 },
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
    const result = await createComment(db, {
      postId: parsed.data.postId,
      authorName: parsed.data.authorName,
      authorEmail: parsed.data.authorEmail,
      content: parsed.data.content,
      parentId: parsed.data.parentId ?? null,
      user: req.userSession?.user ?? null,
      cookies: req.cookies as Record<string, string | undefined>,
      ipAddress: req.ip ?? req.socket.remoteAddress ?? null,
    });
    if (!result.ok) {
      const [status, code, message] =
        result.reason === 'disabled'
          ? [403, 'COMMENTS_DISABLED', 'Comments are currently closed.']
          : result.reason === 'closed'
            ? [403, 'COMMENTS_CLOSED', 'Comments are closed on this post.']
          : result.reason === 'parent-invalid'
            ? [400, 'VALIDATION_ERROR', 'You can only reply to an approved comment on this post.']
            : [404, 'POST_NOT_FOUND', 'Post not found.'];
      res.status(status).json({
        success: false,
        error: { code, message, httpStatus: status },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (authorUrl) await saveCommentAuthorUrl(db, result.comment.id, authorUrl);
    const comment = result.comment;
    res.status(201).json({
      success: true,
      data: {
        id: comment.id,
        status: comment.status === 'spam' ? 'pending' : comment.status,
        message: comment.status !== 'approved' ? 'Your comment is awaiting moderation.' : 'Comment published!',
      },
      meta: { timestamp: comment.createdAt, version: API_VERSION },
    });
  });

  // Empty one moderation bucket for good (spam or trash only; approved and
  // pending comments are never bulk-deleted). Hooks fire per comment, like
  // the single delete; neither bucket is visitor-visible, so no cache drop.
  router.post('/empty', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const parsed = z.object({ status: z.enum(['spam', 'trash']) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Only spam or trash can be emptied.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select({ id: comments.id, postId: comments.postId }).from(comments).where(eq(comments.status, parsed.data.status)));
    if (rows.length > 0) {
      await execRun(db.delete(comments).where(eq(comments.status, parsed.data.status)));
      for (const row of rows) fireHook('delete_comment', { commentId: row.id, postId: row.postId });
    }
    res.status(200).json({
      success: true,
      data: { deleted: rows.length, status: parsed.data.status },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.patch('/:id', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const parsed = ModerateCommentSchema.safeParse(req.body);
    if (!parsed.success || Object.keys(parsed.data).length === 0) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Give a status, author name, author email or content to change.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const before = await execGet(
      db
        .select({
          status: comments.status, postId: comments.postId,
          authorName: comments.authorName, authorEmail: comments.authorEmail, content: comments.content,
        })
        .from(comments)
        .where(eq(comments.id, id))
    );
    if (!before) {
      res.status(404).json({
        success: false,
        error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (req.header('if-match') && !ifMatchOk(req, res, await commentShape(id), 'comment')) return;
    const after = { ...before, ...parsed.data };
    await execRun(db.update(comments).set(parsed.data).where(eq(comments.id, id)));
    const statusChanged = before.status !== after.status;
    const wordsChanged =
      before.authorName !== after.authorName || before.authorEmail !== after.authorEmail || before.content !== after.content;
    // What visitors see changes when approval flips, or when an approved
    // comment's words/name are edited under them.
    if ((statusChanged && (before.status === 'approved' || after.status === 'approved')) || (wordsChanged && after.status === 'approved')) {
      await invalidateCommentPost(before.postId);
    }
    if (statusChanged) {
      fireHook('transition_comment_status', { commentId: id, postId: before.postId, oldStatus: before.status, newStatus: after.status });
    }
    if (wordsChanged) {
      // No email in the payload, like comment_post.
      fireHook('edit_comment', { commentId: id, postId: before.postId, status: after.status, authorName: after.authorName, content: after.content });
    }

    res.status(200).json({
      success: true,
      data: { id, status: after.status, authorName: after.authorName, authorEmail: after.authorEmail, content: after.content },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // A moderator answers a comment as their own signed-in account (the name
  // and email come from the account, never from the request body). Replying
  // to a pending comment approves it too, like WordPress, so the reply is
  // never shown under a parent visitors cannot see.
  router.post('/:id/reply', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const parentId = String(req.params.id);
    const parsed = ReplyCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Write a reply of 2 to 2000 characters.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const parent = await execGet(
      db.select({ postId: comments.postId, status: comments.status }).from(comments).where(eq(comments.id, parentId))
    );
    if (!parent) {
      res.status(404).json({
        success: false,
        error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (parent.status !== 'approved' && parent.status !== 'pending') {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'You can only reply to an approved or pending comment.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const user = req.userSession!.user;
    const authorName = (user.displayName || user.username).slice(0, 80);
    const id = randomUUID();
    const nowIso = new Date().toISOString();
    if (parent.status === 'pending') {
      await execRun(db.update(comments).set({ status: 'approved' }).where(eq(comments.id, parentId)));
      fireHook('transition_comment_status', { commentId: parentId, postId: parent.postId, oldStatus: 'pending', newStatus: 'approved' });
    }
    await execRun(db.insert(comments).values({
      id,
      postId: parent.postId,
      authorName,
      authorEmail: user.email,
      userId: user.id,
      content: parsed.data.content,
      status: 'approved',
      parentId,
      ipAddress: req.ip ?? req.socket.remoteAddress ?? null,
      createdAt: nowIso,
    }));
    await invalidateCommentPost(parent.postId);
    fireHook('comment_post', { commentId: id, postId: parent.postId, status: 'approved', authorName, userId: user.id, parentId, content: parsed.data.content });

    // Tell the post's author, unless they wrote the reply. Mail never delays or fails the reply.
    const post = await execGet(db.select({ title: posts.title, authorId: posts.authorId }).from(posts).where(eq(posts.id, parent.postId)));
    if (post && post.authorId !== user.id) {
      const author = await execGet(db.select({ email: users.email }).from(users).where(eq(users.id, post.authorId)));
      if (author?.email) {
        void sendMail({
          to: author.email,
          subject: `New comment on "${post.title}"`,
          text: [`${authorName} replied to a comment on "${post.title}":`, '', parsed.data.content].join('\n'),
        }).catch(() => undefined);
      }
    }

    res.status(201).json({
      success: true,
      data: { id, parentId, postId: parent.postId, status: 'approved', authorName, authorEmail: user.email, content: parsed.data.content },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/comments/:id/move { postId }: move a comment (and its replies)
   * to another post. A reply moved without its parent becomes top-level.
   */
  router.post('/:id/move', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const parsed = z.object({ postId: z.string().min(1).max(64) }).safeParse(req.body);
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'postId is required.', httpStatus: 400 }, meta });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const comment = await execGet(db.select({ id: comments.id, postId: comments.postId, parentId: comments.parentId, status: comments.status }).from(comments).where(eq(comments.id, id)));
    if (!comment) {
      res.status(404).json({ success: false, error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 }, meta });
      return;
    }
    const target = await execGet(db.select({ id: posts.id, status: posts.status }).from(posts).where(eq(posts.id, parsed.data.postId)));
    if (!target) {
      res.status(404).json({ success: false, error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 }, meta });
      return;
    }
    if (target.status === 'trash') {
      res.status(400).json({ success: false, error: { code: 'POST_TRASHED', message: 'Cannot move a comment to a trashed post.', httpStatus: 400 }, meta });
      return;
    }
    const replies = await execAll(db.select({ id: comments.id }).from(comments).where(eq(comments.parentId, id)));
    const fromPostId = comment.postId;
    await execRun(db.update(comments).set({ postId: target.id, parentId: null }).where(eq(comments.id, id)));
    for (const reply of replies) {
      await execRun(db.update(comments).set({ postId: target.id }).where(eq(comments.id, reply.id)));
    }
    if (comment.status === 'approved') {
      await invalidateCommentPost(fromPostId);
      await invalidateCommentPost(target.id);
    }
    res.status(200).json({
      success: true,
      data: { id, postId: target.id, fromPostId, movedReplies: replies.length },
      meta,
    });
  });

  router.delete('/:id', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const shape = await commentShape(id);
    if (!shape) {
      res.status(404).json({ success: false, error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    if (req.header('if-match') && !ifMatchOk(req, res, shape, 'comment')) return;
    const gone = await deleteComment(db, id);
    if (!gone) {
      res.status(404).json({
        success: false,
        error: { code: 'COMMENT_NOT_FOUND', message: 'Comment not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // deleteComment already removed the row, fired delete_comment and dropped
    // the cached post page; only the author-URL side row is left to clear.
    await deleteCommentAuthorUrl(db, id);

    res.status(200).json({
      success: true,
      data: { deletedId: id },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
