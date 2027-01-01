/**
 * @module routes/design.ts
 * @description Visual editor API (/api/v1/design): Theme Builder templates per post type and the
 * live widget preview the editor canvas shows (same values as the public page).
 */

import { Router, type Request, type Response } from 'express';
import { eq } from 'drizzle-orm';
import { join } from 'node:path';
import { getSiteDir } from '../config/paths.js';
import { execGet } from '../db/async-adapter.js';
import { getDatabase, schemaFor } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { can } from '../services/auth/policy.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import {
  getDesignTemplate,
  listDesignTemplates,
  saveDesignTemplate,
  widgetPreview,
} from '../services/content/design-layout.js';
import { lockedPostIds } from '../services/content/post-access.js';
import { getPostForPreview, getPublishedPosts, type PublicPostDTO } from '../services/content/public-content-service.js';
import { checkJsonSize } from '../services/shared/json-size.js';
import { isLayoutLockedRoleInDb } from '../services/system/brand.js';
import { API_VERSION } from '../http/api-version.js';
import { answerNotModified } from '../http/etag.js';
import { unexpectedInput, type InputIssue } from '../http/unexpected-input.js';

const META = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });
const POST_TYPE = /^[a-z0-9_-]{1,64}$/;

function fail(res: Response, status: number, code: string, message: string, details?: InputIssue[]): void {
  res.status(status).json({
    success: false,
    error: { code, message, ...(details ? { details } : {}), httpStatus: status },
    meta: META(),
  });
}

/** True (and answered 400) when the request carries input this route does not declare. */
function refused(req: Request, res: Response, query: string[] = [], bodyKeys?: string[]): boolean {
  const issues = unexpectedInput(req, { query, bodyKeys });
  if (!issues.length) return false;
  fail(res, 400, 'VALIDATION_ERROR', issues[0]!.message, issues);
  return true;
}

const SAMPLE_POST = (postType: string): PublicPostDTO => ({
  id: 'sample',
  postTypeSlug: postType,
  title: 'Sample title: your post title shows here',
  slug: 'sample',
  excerpt: 'A short summary of the post shows here.',
  contentBlocks: [],
  authorName: 'Author name',
  publishedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  seoTitle: null,
  seoDescription: null,
  featuredImageUrl: null,
  customFields: {},
});

export function designRouter(): Router {
  const router = Router();

  /** GET /templates  → { items: { [postType]: { enabled, updatedAt } } } */
  router.get('/templates', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (refused(req, res)) return;
    const all = await listDesignTemplates();
    const items = Object.fromEntries(Object.entries(all).map(([type, t]) => [type, { enabled: t.enabled, updatedAt: t.updatedAt ?? null, empty: !t.html.trim() }]));
    // Unpublished template state for this site only: revalidate, never shared-cache.
    res.setHeader('Cache-Control', 'private, no-cache');
    if (answerNotModified(req, res, items)) return;
    res.json({ success: true, data: { items }, meta: META() });
  });

  /** GET /templates/:postType → the template (or an empty, disabled one). */
  router.get('/templates/:postType', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (refused(req, res)) return;
    const type = String(req.params.postType);
    if (!POST_TYPE.test(type)) return fail(res, 400, 'INVALID_POST_TYPE', 'Invalid post type.');
    const t = (await getDesignTemplate(type)) ?? { enabled: false, html: '', css: '', project: null };
    res.setHeader('Cache-Control', 'private, no-cache');
    if (answerNotModified(req, res, t)) return;
    res.json({ success: true, data: { template: t }, meta: META() });
  });

  /** PUT /templates/:postType { enabled, html, css, project } — Theme Builder template for every post of that type. */
  router.put('/templates/:postType', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    // updatedAt is allowed (and ignored): the admin spreads the GET template back when toggling.
    if (refused(req, res, [], ['enabled', 'html', 'css', 'project', 'updatedAt'])) return;
    const type = String(req.params.postType);
    if (!POST_TYPE.test(type)) return fail(res, 400, 'INVALID_POST_TYPE', 'Invalid post type.');
    const b = (req.body ?? {}) as Record<string, unknown>;
    const issues: InputIssue[] = [];
    if (typeof b.enabled !== 'boolean') issues.push({ path: 'enabled', message: '"enabled" must be true or false.' });
    if (typeof b.html !== 'string' || b.html.length > 500_000) issues.push({ path: 'html', message: '"html" must be a string of at most 500,000 characters.' });
    if (typeof b.css !== 'string' || b.css.length > 200_000) issues.push({ path: 'css', message: '"css" must be a string of at most 200,000 characters.' });
    if (b.updatedAt !== undefined && typeof b.updatedAt !== 'string') issues.push({ path: 'updatedAt', message: '"updatedAt" must be a string.' });
    const project = b.project ?? null;
    // Measured iteratively: JSON.stringify overflows the stack on a deeply nested project.
    if (project !== null && (typeof project !== 'object' || Array.isArray(project) || !checkJsonSize(project, { maxChars: 2_000_000 }).ok)) {
      issues.push({ path: 'project', message: '"project" must be an object of at most 2 MB and not nested too deeply.' });
    }
    if (issues.length) return fail(res, 400, 'VALIDATION_ERROR', issues[0]!.message, issues);
    // Client limits (171): a layout-locked role may not change layout templates.
    const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
    if (await isLayoutLockedRoleInDb(db, req.userSession!.user.roleId)) {
      return fail(res, 403, 'LAYOUT_LOCKED', 'Your role may change words and pictures, but the layout of this site is locked. Ask an admin to change the layout.');
    }
    await saveDesignTemplate(type, { enabled: b.enabled as boolean, html: b.html as string, css: b.css as string, project: project as Record<string, unknown> | null });
    publicRouteCache.invalidateAll();
    res.json({ success: true, data: { saved: true }, meta: META() });
  });

  /**
   * GET /preview/:postType?id=…  → { post: { title, slug, url }, widgets: { [widget]: html } }
   * Real values for the editor canvas: the given post (any status the user can edit), or the newest
   * published post of that type, or sample text.
   */
  router.get('/preview/:postType', requirePermission('posts:read'), async (req: Request, res: Response) => {
    if (refused(req, res, ['id'])) return;
    const type = String(req.params.postType);
    if (!POST_TYPE.test(type)) return fail(res, 400, 'INVALID_POST_TYPE', 'Invalid post type.');
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (id.length > 128) return fail(res, 400, 'VALIDATION_ERROR', '"id" must be at most 128 characters.', [{ path: 'id', message: '"id" must be at most 128 characters.' }]);
    // Widget values can come from an unpublished post: never shared-cached or stored.
    res.setHeader('Cache-Control', 'private, no-store');
    let post: PublicPostDTO | null = null;
    if (id) {
      // Same rule as the content APIs: editors and up preview any post; others only published posts
      // or their own (no peeking at other people's drafts through the preview).
      const user = req.userSession!.user;
      // posts:delete is held by exactly the editor-level roles, so it keeps their access without role ids.
      const editorLevel = can(user, 'posts:delete');
      const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
      const { posts } = schemaFor(db);
      const row = await execGet(db.select({ id: posts.id, authorId: posts.authorId, status: posts.status, visibility: posts.visibility }).from(posts).where(eq(posts.id, id)));
      // A members-only or password post shows its text only to those who may read it (the same rule as the content API).
      const locked = row ? (await lockedPostIds([row], user, req.cookies as Record<string, string | undefined>)).has(row.id) : false;
      if (row && !locked && (editorLevel || row.status === 'published' || row.authorId === user.id)) post = await getPostForPreview(id);
    }
    if (post && post.postTypeSlug !== type) post = null;
    // The stand-in is the newest post anybody may read (never a members-only or password post).
    if (!post) post = (await getPublishedPosts(type, 10)).find((p) => !p.visibility || p.visibility === 'public') ?? null;
    const used = post ?? SAMPLE_POST(type);
    res.json({
      success: true,
      data: {
        post: { id: used.id, title: used.title, slug: used.slug, url: type === 'page' ? `/${used.slug}` : `/${type}/${used.slug}`, sample: !post },
        widgets: await widgetPreview(used),
      },
      meta: META(),
    });
  });

  return router;
}
