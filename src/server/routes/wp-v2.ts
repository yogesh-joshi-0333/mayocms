/**
 * @module routes/wp-v2.ts
 * @description WordPress-compatible REST API v2 compatibility layer (/wp-json/wp/v2/*).
 * Maps standard WordPress REST requests & responses onto astro-press SQLite services,
 * supporting Application Passwords (Basic Auth) and admin session cookies.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, desc, eq, or } from 'drizzle-orm';
import { getDatabase } from '../db/client.js';
import { mediaAssets, posts, postTerms, siteSettings, terms } from '../db/schema.js';
import { optionalAuth, requireAuth, requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { syncPostToFts, deletePostFromFts } from '../services/content/search-service.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';

interface InlineNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: InlineNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

function renderSimpleInline(nodes?: InlineNode[]): string {
  if (!Array.isArray(nodes)) return '';
  return nodes
    .map((n) => (typeof n.text === 'string' ? n.text : Array.isArray(n.content) ? renderSimpleInline(n.content) : ''))
    .join('');
}

function getDbPath(): string {
  const baseDir = process.env.ASTROPRESS_BASE_DIR ?? process.cwd();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'astro-press.db');
}

type InternalStatus = 'draft' | 'pending' | 'published' | 'private' | 'scheduled' | 'archived' | 'trash';

function toInternalStatus(wpStatus: unknown): InternalStatus {
  const s = String(wpStatus ?? 'draft');
  if (s === 'publish') return 'published';
  if (s === 'future') return 'scheduled';
  if (['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'].includes(s)) {
    return s as InternalStatus;
  }
  return 'draft';
}

function toWpStatus(internalStatus: string): string {
  if (internalStatus === 'published') return 'publish';
  if (internalStatus === 'scheduled') return 'future';
  return internalStatus;
}

function blocksToHtml(contentBlocksJson: string): string {
  try {
    const blocks = JSON.parse(contentBlocksJson) as InlineNode[];
    if (!Array.isArray(blocks)) return '';
    return blocks
      .map((b) => {
        if (b.type === 'heading') {
          const lvl = Math.min(Math.max(Number(b.attrs?.level ?? 2), 1), 6);
          return `<h${lvl}>${renderSimpleInline(b.content)}</h${lvl}>`;
        }
        if (b.type === 'paragraph') {
          return `<p>${renderSimpleInline(b.content)}</p>`;
        }
        return renderSimpleInline(b.content);
      })
      .join('\n');
  } catch {
    return '';
  }
}

function htmlOrTextToBlocks(rawContent: string): Array<Record<string, unknown>> {
  const plain = rawContent.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return [];
  return [{ type: 'paragraph', content: [{ type: 'text', text: plain }] }];
}

function formatWpPost(row: typeof posts.$inferSelect) {
  const iso = row.publishedAt ?? row.createdAt;
  return {
    id: row.id,
    date: iso,
    date_gmt: iso,
    modified: row.updatedAt,
    modified_gmt: row.updatedAt,
    slug: row.slug,
    status: toWpStatus(row.status),
    type: row.postTypeSlug,
    title: { rendered: row.title },
    content: { rendered: blocksToHtml(row.contentBlocks), protected: false },
    excerpt: { rendered: row.excerpt ? `<p>${row.excerpt}</p>` : '', protected: false },
    author: row.authorId,
    featured_media: row.featuredImageId ?? 0,
    parent: row.parentId ?? 0,
    sticky: Boolean(row.isSticky),
  };
}

export function wpJsonRouter(): Router {
  const router = Router();

  // Discovery index: GET /wp-json
  router.get('/', (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = db.select().from(siteSettings).where(eq(siteSettings.isPublic, true)).all();
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));

    res.status(200).json({
      name: map.site_title ?? 'Astro-Press',
      description: map.site_tagline ?? '',
      url: map.site_url ?? '',
      namespaces: ['wp/v2'],
      authentication: { 'application-passwords': { endpoints: { authorization: '/admin/users' } } },
      routes: {
        '/wp/v2/posts': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/pages': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/categories': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/tags': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/media': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/users/me': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/types': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/statuses': { namespace: 'wp/v2', methods: ['GET'] },
      },
    });
  });

  const v2 = Router();

  v2.get('/types', (_req: Request, res: Response) => {
    res.status(200).json({
      post: { name: 'Posts', slug: 'post', rest_base: 'posts', hierarchical: false },
      page: { name: 'Pages', slug: 'page', rest_base: 'pages', hierarchical: true },
    });
  });

  v2.get('/statuses', (_req: Request, res: Response) => {
    res.status(200).json({
      publish: { name: 'Published', slug: 'publish', public: true },
      future: { name: 'Scheduled', slug: 'future', public: false },
      draft: { name: 'Draft', slug: 'draft', public: false },
      pending: { name: 'Pending', slug: 'pending', public: false },
      private: { name: 'Private', slug: 'private', public: false },
      trash: { name: 'Trash', slug: 'trash', public: false },
    });
  });

  v2.get('/users/me', requireAuth(), (req: Request, res: Response) => {
    const u = req.userSession!.user;
    res.status(200).json({
      id: u.id,
      username: u.username,
      name: u.displayName,
      email: u.email,
      roles: [u.roleId],
    });
  });

  v2.get('/categories', (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = db.select().from(terms).where(eq(terms.taxonomySlug, 'category')).all();
    res.status(200).json(
      rows.map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        taxonomy: 'category',
        parent: t.parentId ?? 0,
      }))
    );
  });

  v2.get('/tags', (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = db.select().from(terms).where(eq(terms.taxonomySlug, 'post_tag')).all();
    res.status(200).json(
      rows.map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        taxonomy: 'post_tag',
      }))
    );
  });

  v2.get('/media', (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = db.select().from(mediaAssets).orderBy(desc(mediaAssets.createdAt)).limit(50).all();
    res.status(200).json(
      rows.map((m) => ({
        id: m.id,
        date: m.createdAt,
        slug: m.fileName,
        mime_type: m.mimeType,
        alt_text: m.altText ?? '',
        source_url: `/uploads/${m.fileName}`,
      }))
    );
  });

  const mountPostTypeEndpoints = (restBase: 'posts' | 'pages', postTypeSlug: 'post' | 'page') => {
    v2.get(`/${restBase}`, optionalAuth(), (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const perPage = Math.min(Math.max(Number(req.query.per_page ?? 20), 1), 100);
      const requestedStatus = req.query.status ? toInternalStatus(req.query.status) : 'published';

      if (requestedStatus !== 'published') {
        const user = req.userSession?.user;
        if (!user || (!['super-admin', 'admin', 'editor'].includes(user.roleId) && !user.permissions.includes('posts:create'))) {
          res.status(401).json({ code: 'rest_forbidden', message: 'Authentication required for non-public statuses.' });
          return;
        }
      }

      const rows = db
        .select()
        .from(posts)
        .where(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.status, requestedStatus)))
        .orderBy(desc(posts.isSticky), desc(posts.publishedAt), desc(posts.createdAt))
        .limit(perPage)
        .all();

      res.setHeader('X-WP-Total', String(rows.length));
      res.setHeader('X-WP-TotalPages', '1');
      res.status(200).json(rows.map(formatWpPost));
    });

    v2.get(`/${restBase}/:id`, optionalAuth(), (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const idOrSlug = String(req.params.id);
      const row = db
        .select()
        .from(posts)
        .where(and(eq(posts.postTypeSlug, postTypeSlug), or(eq(posts.id, idOrSlug), eq(posts.slug, idOrSlug))))
        .get();

      if (!row) {
        res.status(404).json({ code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
        return;
      }
      if (row.status !== 'published') {
        const user = req.userSession?.user;
        if (!user || (!['super-admin', 'admin', 'editor'].includes(user.roleId) && row.authorId !== user.id)) {
          res.status(403).json({ code: 'rest_forbidden', message: 'Sorry, you are not allowed to view this post.' });
          return;
        }
      }
      res.status(200).json(formatWpPost(row));
    });

    v2.post(`/${restBase}`, requirePermission('posts:create'), (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      const title =
        typeof body.title === 'object' && body.title !== null
          ? String((body.title as { raw?: string }).raw ?? '')
          : String(body.title ?? '').trim();
      if (!title) {
        res.status(400).json({ code: 'rest_invalid_param', message: 'Title is required.' });
        return;
      }

      const status = toInternalStatus(body.status ?? 'draft');
      const user = req.userSession!.user;
      const canPublish = user.roleId === 'super-admin' || user.permissions.includes('posts:publish');
      if (!canPublish && ['published', 'scheduled', 'private'].includes(status)) {
        res.status(403).json({ code: 'rest_cannot_publish', message: 'Contributors cannot publish directly.' });
        return;
      }

      const rawContent =
        typeof body.content === 'object' && body.content !== null
          ? String((body.content as { raw?: string }).raw ?? '')
          : String(body.content ?? '');
      const slugBase =
        typeof body.slug === 'string' && body.slug.trim()
          ? body.slug.trim()
          : title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `item-${Date.now()}`;

      const { db, sqlite } = getDatabase(getDbPath());
      const id = randomUUID();
      const nowIso = new Date().toISOString();
      const blocks = htmlOrTextToBlocks(rawContent);
      const excerpt =
        typeof body.excerpt === 'object' && body.excerpt !== null
          ? String((body.excerpt as { raw?: string }).raw ?? '')
          : typeof body.excerpt === 'string'
            ? body.excerpt
            : null;

      db.insert(posts)
        .values({
          id,
          postTypeSlug,
          title,
          slug: slugBase,
          excerpt,
          contentBlocks: JSON.stringify(blocks),
          parentId: typeof body.parent === 'string' ? body.parent : null,
          isSticky: Boolean(body.sticky),
          authorId: user.id,
          status,
          publishedAt: status === 'published' ? nowIso : typeof body.date === 'string' ? body.date : null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      if (Array.isArray(body.categories)) {
        for (const catId of body.categories) {
          db.insert(postTerms).values({ postId: id, termId: String(catId) }).onConflictDoNothing().run();
        }
      }

      const created = db.select().from(posts).where(eq(posts.id, id)).get()!;
      syncPostToFts(sqlite, created);
      publicRouteCache.invalidateAll();
      void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug, title, status, isNew: true });

      res.status(201).json(formatWpPost(created));
    });

    const handleWpUpdate = (req: Request, res: Response) => {
      const { db, sqlite } = getDatabase(getDbPath());
      const id = String(req.params.id);
      const existing = db
        .select()
        .from(posts)
        .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
        .get();
      if (!existing) {
        res.status(404).json({ code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
        return;
      }
      const user = req.userSession!.user;
      if (!['super-admin', 'admin', 'editor'].includes(user.roleId) && existing.authorId !== user.id) {
        res.status(403).json({ code: 'rest_cannot_edit', message: 'You can only edit your own posts.' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const nextStatus = body.status !== undefined ? toInternalStatus(body.status) : existing.status;
      const canPublish = user.roleId === 'super-admin' || user.permissions.includes('posts:publish');
      if (!canPublish && ['published', 'scheduled', 'private'].includes(nextStatus)) {
        res.status(403).json({ code: 'rest_cannot_publish', message: 'Contributors cannot publish directly.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const nextTitle =
        body.title !== undefined
          ? typeof body.title === 'object' && body.title !== null
            ? String((body.title as { raw?: string }).raw ?? existing.title)
            : String(body.title)
          : existing.title;
      const nextBlocks =
        body.content !== undefined
          ? JSON.stringify(
              htmlOrTextToBlocks(
                typeof body.content === 'object' && body.content !== null
                  ? String((body.content as { raw?: string }).raw ?? '')
                  : String(body.content ?? '')
              )
            )
          : existing.contentBlocks;

      db.update(posts)
        .set({
          title: nextTitle,
          contentBlocks: nextBlocks,
          status: nextStatus,
          isSticky: body.sticky !== undefined ? Boolean(body.sticky) : existing.isSticky,
          publishedAt:
            nextStatus === 'published' && !existing.publishedAt ? nowIso : existing.publishedAt,
          updatedAt: nowIso,
        })
        .where(eq(posts.id, id))
        .run();

      const updated = db.select().from(posts).where(eq(posts.id, id)).get()!;
      syncPostToFts(sqlite, updated);
      publicRouteCache.invalidateAll();
      res.status(200).json(formatWpPost(updated));
    };

    v2.put(`/${restBase}/:id`, requirePermission('posts:update'), handleWpUpdate);
    v2.patch(`/${restBase}/:id`, requirePermission('posts:update'), handleWpUpdate);

    v2.delete(`/${restBase}/:id`, requirePermission('posts:delete'), (req: Request, res: Response) => {
      const { db, sqlite } = getDatabase(getDbPath());
      const id = String(req.params.id);
      const existing = db
        .select()
        .from(posts)
        .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
        .get();
      if (!existing) {
        res.status(404).json({ code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
        return;
      }
      const user = req.userSession!.user;
      if (!['super-admin', 'admin', 'editor'].includes(user.roleId) && existing.authorId !== user.id) {
        res.status(403).json({ code: 'rest_cannot_delete', message: 'You can only delete your own posts.' });
        return;
      }
      db.delete(posts).where(eq(posts.id, id)).run();
      deletePostFromFts(sqlite, id);
      publicRouteCache.invalidateAll();
      res.status(200).json({ deleted: true, previous: formatWpPost(existing) });
    });
  };

  mountPostTypeEndpoints('posts', 'post');
  mountPostTypeEndpoints('pages', 'page');

  router.use('/wp/v2', v2);
  return router;
}
