/**
 * @module routes/comments.ts
 * @description WordPress-equivalent Comments & Moderation API (/api/v1/comments).
 */

import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { comments, posts, siteSettings } from '../db/schema.js';
import { optionalAuth, requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getSiteDir } from '../config/paths.js';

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

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

function getBoolSetting(key: string, fallback: boolean): boolean {
  const { db } = getDatabase(getDbPath());
  const row = db.select().from(siteSettings).where(eq(siteSettings.key, key)).get();
  if (!row) return fallback;
  return row.value === 'true';
}

export function commentsRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('posts:update'), (req: Request, res: Response) => {
    const status = String(req.query.status ?? 'all');
    const { db } = getDatabase(getDbPath());

    const rows = db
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
      .where(
        status !== 'all'
          ? eq(comments.status, status as 'approved' | 'pending' | 'spam' | 'trash')
          : undefined
      )
      .orderBy(desc(comments.createdAt))
      .all();

    res.status(200).json({
      success: true,
      data: { items: rows },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.post('/', optionalAuth(), createRateLimiter({ name: 'comments', max: getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), (req: Request, res: Response) => {
    if (!getBoolSetting('comments_enabled', true)) {
      res.status(403).json({
        success: false,
        error: { code: 'COMMENTS_DISABLED', message: 'Comments are currently closed.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const parsed = CreateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid comment submission.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    // Honeypot anti-spam trap
    if (parsed.data._hp && parsed.data._hp.trim().length > 0) {
      res.status(201).json({
        success: true,
        data: { message: 'Comment submitted.' },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const post = db.select({ id: posts.id }).from(posts).where(eq(posts.id, parsed.data.postId)).get();
    if (!post) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const requiresModeration = getBoolSetting('comment_moderation', true);
    const isPrivileged =
      req.userSession?.user.roleId === 'super-admin' ||
      req.userSession?.user.roleId === 'admin' ||
      req.userSession?.user.roleId === 'editor';

    const status = requiresModeration && !isPrivileged ? 'pending' : 'approved';
    const id = randomUUID();
    const nowIso = new Date().toISOString();

    db.insert(comments)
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
      })
      .run();

    if (status === 'approved') {
      publicRouteCache.invalidateAll();
    }

    res.status(201).json({
      success: true,
      data: {
        id,
        status,
        message:
          status === 'pending'
            ? 'Your comment is awaiting moderation.'
            : 'Comment published!',
      },
      meta: { timestamp: nowIso, version: '1.0.0' },
    });
  });

  router.patch('/:id', requirePermission('posts:update'), (req: Request, res: Response) => {
    const id = String(req.params.id);
    const parsed = ModerateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    db.update(comments).set({ status: parsed.data.status }).where(eq(comments.id, id)).run();
    publicRouteCache.invalidateAll();

    res.status(200).json({
      success: true,
      data: { id, status: parsed.data.status },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.delete('/:id', requirePermission('posts:delete'), (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    db.delete(comments).where(eq(comments.id, id)).run();
    publicRouteCache.invalidateAll();

    res.status(200).json({
      success: true,
      data: { deletedId: id },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  return router;
}
