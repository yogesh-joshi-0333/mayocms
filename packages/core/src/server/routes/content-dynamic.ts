/**
 * @module routes/content-dynamic.ts
 * @description Dynamic REST API router for Custom Post Types (/api/v1/content/:postType).
 * Handles CRUD, pagination, filtering, and Custom Field validation/hydration.
 *
 * Related: TASK-304, FR-CPT-001, FR-CPT-002, architecture/api-design.md
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { redirectOnSlugChange, postPublicPath } from '../services/content/redirect-service.js';
import { normalizeCanonicalOverride, normalizeSeoRobots, SEO_ROBOTS_VALUES } from '../../shared/seo.js';
import { expandShortcodes } from '../services/plugins/shortcodes.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, asc, desc, eq, isNull, ne, or, sql, type SQL, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase, schemaFor } from '../db/client.js';
import { execAll, execGet, execRun, execTransaction, execUpdateReturning } from '../db/async-adapter.js';
import { type CustomFieldDefinitionRow } from '../db/schema.js';
import { optionalAuth, requireAuth, requirePermission } from '../middleware/auth.js';
import {
  deserializeFieldValue,
  validateCustomFields,
} from '../services/schema/field-validator.js';
import { getPostTypeBySlug } from '../services/schema/schema-service.js';
import {
  archivePostRevision,
  countPostRevisions,
  diffBlocks,
  getPostRevision,
  listPostRevisions,
  parseRevisionContent,
  pruneOldRevisions,
} from '../services/content/revision-service.js';
import {
  acquirePostLock,
  addReviewComment,
  clearAssignment,
  clearAutosave,
  clearPostLifecycle,
  deleteReviewComment,
  clearScheduledChange,
  getAssignment,
  getAutosave,
  closedCommentPostIds,
  getCommentsOpen,
  setCommentsOpen,
  getPostLock,
  getScheduledChange,
  listDueAssignments,
  listAssignments,
  listReviewComments,
  patchReviewComment,
  releasePostLock,
  saveAutosave,
  setAssignment,
  setScheduledChange,
} from '../services/content/content-lifecycle.js';
import { notifyReviewComment } from '../services/content/review-comment-notice.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { invalidatePostEdit, invalidatePostEdits, invalidatePostPaths, postCachePathsFor } from '../services/cache/post-cache.js';
import { notifyAssignee } from '../services/content/assignment-notice.js';
import { applyMenuAutoAdd } from '../services/content/menu-meta.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { deletePostFromFts, syncPostToFts } from '../services/content/search-service.js';
import { validateContentBlocks } from '../services/content/block-validator.js';
import { layoutLockViolation } from '../services/system/brand.js';
import { sanitizePluginHtml, stripAllTags } from '../services/content/html-sanitizer.js';
import {
  getPostTranslations,
  linkPostTranslation,
  LOCALE_CODE_RE,
} from '../services/content/i18n-service.js';
import { getSiteDir } from '../config/paths.js';
import { mediaPublicUrl } from '../services/media/storage-provider.js';
import { lockedPostIds } from '../services/content/post-access.js';
import { getDefaultCategoryId } from '../services/content/default-category.js';
import {
  POST_PASSWORD_MAX,
  POST_PASSWORD_MIN,
  POST_UNLOCK_MAX_TRIES,
  POST_UNLOCK_TTL_MS,
  POST_UNLOCK_WINDOW_MS,
  checkPostPassword,
  createPostUnlockToken,
  hashPostPassword,
  postUnlockCookieName,
} from '../services/content/post-password.js';
import { getSharedState } from '../services/shared/shared-state.js';
import { secureCookie } from '../config/secure-cookie.js';
import { clearPostExpiry, clearScheduleFailure, getPostExpiry, getScheduleFailure, setPostExpiry } from '../services/content/scheduler.js';
import { clampPreviewTtl, createPreviewToken, revokePreviewLinks } from '../services/content/preview-service.js';
import { canMutatePost as canMutatePostRule, canPublish, canSavePostStatus, checkStatusChange, PUBLISH_STATUSES } from '../services/content/content-rules.js';
import { can } from '../services/auth/policy.js';
import { recordAudit } from '../services/audit/audit-log-service.js';
import { API_VERSION } from '../http/api-version.js';
import { setPaginationLinks } from '../http/respond.js';
import { answerNotModified } from '../http/etag.js';
import { slugifyText } from '../services/slugify.js';
import { appendMenuOrder, MENU_ORDER_MAX, MENU_ORDER_MIN, reorderInGroup } from '../services/content/ordering-service.js';


const BulkSchema = z.object({
  action: z.enum(['publish', 'unpublish', 'pending', 'private', 'trash', 'restore', 'delete', 'author', 'add-terms', 'remove-terms', 'set-terms', 'schedule', 'set-locale', 'embeds', 'duplicate', 'set-parent', 'set-featured-image', 'visibility', 'archive', 'unarchive', 'stick', 'unstick']),
  ids: z.array(z.string().min(1).max(64)).min(1).max(200),
  /** For action `author`: the user who becomes the author. */
  authorId: z.string().min(1).max(64).optional(),
  /** For actions `add-terms` / `remove-terms`. */
  termIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  /** For action `set-parent`: the new parent, or null for the top level. The key itself is required. */
  parentId: z.string().min(1).max(64).nullable().optional(),
  /** For action `set-featured-image`: the media id, or null to clear. The key itself is required. */
  featuredImageId: z.string().min(1).max(64).nullable().optional(),
  /** For action `schedule`: when the items go live (must be in the future). */
  publishedAt: z.string().min(1).max(64).optional(),
  /** For action `set-locale`: the new language code. */
  locale: z.string().min(1).max(16).optional(),
  /** For action `embeds`: click-to-load override; null follows the site setting. Key required. */
  embedsClickToLoad: z.boolean().nullable().optional(),
  visibility: z.enum(['public','members','password']).optional(),
});

const LIST_STATUSES = ['all', 'draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'];
const LIST_SORTS = ['createdAt', 'updatedAt', 'publishedAt', 'title', 'menuOrder'];
const LIST_FIELDS = ['id','postTypeSlug','title','slug','excerpt','featuredImageId','seoTitle','seoDescription','ogImage','canonicalUrl','seoRobots','contentBlocks','parentId','isSticky','menuOrder','commentsOpen','embedsClickToLoad','locale','status','visibility','author','publishedAt','createdAt','updatedAt','customFields'];

/** A `from`/`to` list bound: a date (whole day) or a date-time, as ISO text; null when unreadable. */
function listDateBound(value: string, endOfDay: boolean): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) return null;
    return endOfDay ? `${value}T23:59:59.999Z` : `${value}T00:00:00.000Z`;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

const STATUS = z.enum(['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash']);

/** Every post field, with no defaults. */
const PostFieldsSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(250),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/, 'Slug may only contain lowercase letters, numbers, and hyphens')
    .max(200)
    .optional(),
  excerpt: z.string().trim().max(500).optional().nullable(),
  contentBlocks: z.array(z.record(z.string(), z.unknown())).optional(),
  featuredImageId: z.string().optional().nullable(),
  parentId: z.string().optional().nullable(),
  // Stored as UTC ISO text: the scheduler compares it as text, so any other form would never come due.
  publishedAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date and time.')
    .transform((v) => new Date(v).toISOString())
    .optional()
    .nullable(),
  isSticky: z.boolean().optional(),
  /** Manual (drag) order within the post type and parent; lower shows first. */
  menuOrder: z.number().int().min(MENU_ORDER_MIN).max(MENU_ORDER_MAX).optional(),
  /** Whether visitors may comment on this post; omitted = open (the global comments switch still applies). */
  commentsOpen: z.boolean().optional(),
  /** Embed click-to-load override for this post/page; null (default) follows the global setting. */
  embedsClickToLoad: z.boolean().optional().nullable(),
  status: STATUS.optional(),
  visibility: z.enum(['public', 'members', 'password']).optional(),
  /** Needed when visibility is `password` and no password is set yet; `null` clears it. */
  password: z.string().min(POST_PASSWORD_MIN).max(POST_PASSWORD_MAX).optional().nullable(),
  seoTitle: z.string().trim().max(160).optional().nullable(),
  seoDescription: z.string().trim().max(320).optional().nullable(),
  ogImage: z.string().trim().max(500).optional().nullable(),
  /** Canonical override (task 116): absolute http(s) address or same-site path. */
  canonicalUrl: z.string().trim().max(500).refine((v) => normalizeCanonicalOverride(v) !== null, 'Enter an http(s) address or a path starting with /.').transform((v) => normalizeCanonicalOverride(v)).optional().nullable(),
  /** Per-post robots (task 116); null follows the site default. */
  seoRobots: z.enum(SEO_ROBOTS_VALUES).optional().nullable(),
  locale: z.string().regex(LOCALE_CODE_RE, 'Invalid locale code').optional(),
  translationGroupId: z.string().optional().nullable(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  termIds: z.array(z.string()).optional(),
});

/** Creating fills in sensible defaults. */
const CreatePostSchema = PostFieldsSchema.extend({
  contentBlocks: PostFieldsSchema.shape.contentBlocks.default([]),
  isSticky: PostFieldsSchema.shape.isSticky.default(false),
  status: STATUS.optional().default('draft'),
  visibility: z.enum(['public', 'members', 'password']).optional().default('public'),
  locale: PostFieldsSchema.shape.locale.default('en'),
}).strict(); // reject unknown fields: a wrong name like `content` instead of `contentBlocks` must error, not silently drop the body

/**
 * Updating has NO defaults: a field left out of a PATCH keeps its value. (Deriving this from
 * CreatePostSchema.partial() kept the defaults and reset status, content, sticky and locale.)
 */
const UpdatePostSchema = PostFieldsSchema.partial().extend({
  /** The `updatedAt` the caller loaded. When the post was saved since, the update is refused (409 POST_CONFLICT). */
  baseUpdatedAt: z.string().optional(),
}).strict();

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

/**
 * Checks the references a create/update carries (parent, featured image,
 * terms) before anything is written: each must exist, a parent must be the
 * same post type and must not make a cycle. Without this a bad id was stored
 * dangling (parent) or failed the write with a 500 (term/featured image FK).
 * Returns the refusal to send, or null when every reference is sound.
 */
export async function checkPostReferences(
  db: ReturnType<typeof getDatabase>['db'],
  postTypeSlug: string,
  input: { parentId?: string | null; featuredImageId?: string | null; termIds?: string[] },
  selfId?: string
): Promise<{ code: string; message: string } | null> {
  const { posts, terms, mediaAssets } = schemaFor(db);
  if (input.parentId) {
    if (selfId && input.parentId === selfId) return { code: 'PARENT_CYCLE', message: 'A post cannot be its own ancestor.' };
    const parent = await execGet(
      db.select({ id: posts.id, parentId: posts.parentId }).from(posts)
        .where(and(eq(posts.id, input.parentId), eq(posts.postTypeSlug, postTypeSlug)))
    );
    if (!parent) return { code: 'PARENT_INVALID', message: 'Parent not found in this post type.' };
    if (selfId) {
      let cursor: string | null = parent.parentId;
      for (let depth = 0; cursor && depth < 50; depth++) {
        if (cursor === selfId) return { code: 'PARENT_CYCLE', message: 'A post cannot be its own ancestor.' };
        const row = await execGet(db.select({ parentId: posts.parentId }).from(posts).where(eq(posts.id, cursor)));
        cursor = row?.parentId ?? null;
      }
      if (cursor) return { code: 'PARENT_CYCLE', message: 'That parent chain is too deep.' };
    }
  }
  if (input.featuredImageId) {
    const image = await execGet(db.select({ id: mediaAssets.id, deletedAt: mediaAssets.deletedAt }).from(mediaAssets).where(eq(mediaAssets.id, input.featuredImageId)));
    if (!image || image.deletedAt) return { code: 'FEATURED_IMAGE_INVALID', message: 'Featured image not found.' };
  }
  if (input.termIds && input.termIds.length > 0) {
    const wanted = [...new Set(input.termIds)];
    const found = await execAll(db.select({ id: terms.id }).from(terms).where(inArray(terms.id, wanted)));
    if (found.length !== wanted.length) return { code: 'TERM_INVALID', message: 'One of the terms was not found.' };
  }
  return null;
}

function refuseReference(res: Response, refusal: { code: string; message: string }): void {
  res.status(422).json({
    success: false,
    error: { code: refusal.code, message: refusal.message, httpStatus: 422 },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

/** Re-index one post in the SQLite full-text table from its stored row. */
async function ftsSyncById(conn: ReturnType<typeof getDatabase>, posts: any, id: string): Promise<void> {
  const r = await execGet(
    conn.db.select({ id: posts.id, postTypeSlug: posts.postTypeSlug, slug: posts.slug, title: posts.title, excerpt: posts.excerpt, contentBlocks: posts.contentBlocks, status: posts.status, visibility: posts.visibility })
      .from(posts).where(eq(posts.id, id))
  );
  if (r) syncPostToFts(conn.sqlite!, r);
}

function slugifyTitle(title: string): string {
  const base = slugifyText(title);
  return base || `item-${randomUUID().slice(0, 8)}`;
}

async function hydrateCustomFieldsForPosts(
  postIds: string[],
  definitions: Array<{ id: string; fieldKey: string; fieldType: CustomFieldDefinitionRow['fieldType'] }>
): Promise<Map<string, Record<string, unknown>>> {
  const result = new Map<string, Record<string, unknown>>();
  for (const id of postIds) {
    result.set(id, {});
  }
  if (postIds.length === 0 || definitions.length === 0) {
    return result;
  }

  const defMap = new Map(definitions.map((d) => [d.id, d]));
  const { db } = getDatabase(getDbPath());
  const { postCustomFields } = schemaFor(db);

  // In slices, so a long list never passes a database's limit on query parameters.
  for (let at = 0; at < postIds.length; at += 500) {
    const rows = await execAll(db.select().from(postCustomFields).where(inArray(postCustomFields.postId, postIds.slice(at, at + 500))));
    for (const row of rows) {
      const def = defMap.get(row.fieldDefinitionId);
      if (def) result.get(row.postId)![def.fieldKey] = deserializeFieldValue(def.fieldType, row.fieldValue);
    }
  }

  return result;
}

function canMutatePost(req: Request, authorId: string): boolean {
  const user = req.userSession?.user;
  return user ? canMutatePostRule(user, authorId) : false;
}

/** List ordering: the chosen field, unpublished (null publishedAt) last, id as a stable tiebreak. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function listOrderBy(posts: any, field: string, order: string): SQL[] {
  const dir = order === 'asc' ? asc : desc;
  const primary =
    field === 'menuOrder' ? dir(posts.menuOrder)
    : field === 'title' ? dir(sql`lower(${posts.title})`)
    : field === 'publishedAt' ? dir(posts.publishedAt)
    : field === 'updatedAt' ? dir(posts.updatedAt)
    : dir(posts.createdAt);
  const nullsLast = field === 'publishedAt' ? [sql`case when ${posts.publishedAt} is null then 1 else 0 end`] : [];
  // Manual order falls back to the title for rows never reordered (all 0).
  const tiebreak = field === 'menuOrder' ? [asc(sql`lower(${posts.title})`), asc(posts.id)] : [asc(posts.id)];
  return [...nullsLast, primary, ...tiebreak];
}

export function contentDynamicRouter(): Router {
  const router = Router();

  /**
   * GET /api/v1/content/:postType
   * Lists posts for a registered post type with pagination, status, and search filters.
   */
  // Editorial assignments with due dates (task 70), for the calendar. Before
  // /:postType so "assignments" is never read as a post type.
  router.get('/assignments', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const dueBefore = typeof req.query.dueBefore === 'string' && Number.isFinite(Date.parse(req.query.dueBefore))
      ? new Date(req.query.dueBefore).toISOString() : null;
    const mine = req.query.mine === '1' || req.query.mine === 'true';
    const all = await listAssignments(db);
    const filtered = all.filter((a) =>
      (!mine || a.assigneeId === req.userSession!.user.id) &&
      (!dueBefore || (a.dueAt !== null && a.dueAt !== undefined && a.dueAt <= dueBefore)));
    const ids = filtered.map((a) => a.postId);
    const rows = ids.length
      ? await execAll(db.select({ id: posts.id, title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug, status: posts.status }).from(posts).where(inArray(posts.id, ids)))
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = filtered.flatMap((a) => {
      const post = byId.get(a.postId);
      return post ? [{ ...a, title: post.title, slug: post.slug, postType: post.postTypeSlug, status: post.status }] : [];
    });
    res.status(200).json({ success: true, data: { items }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.get('/:postType', optionalAuth(), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const { db } = getDatabase(getDbPath());
    const { posts, users } = schemaFor(db);

    const cpt = await getPostTypeBySlug(db, postTypeSlug);
    if (!cpt) {
      res.status(404).json({
        success: false,
        error: {
          code: 'POST_TYPE_NOT_FOUND',
          message: `Post type '${postTypeSlug}' does not exist.`,
          httpStatus: 404,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? req.query.perPage ?? '20'), 10) || 20));
    const requestedStatus = String(req.query.status ?? 'published');
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 200) : '';
    // Shared list contract (task 140): `-title`/`+title` prefix form as well as sort+order.
    const sortRaw = String(req.query.sort ?? 'createdAt');
    const sortField = sortRaw.replace(/^[+-]/, '');
    const sortOrder = req.query.order !== undefined ? String(req.query.order).toLowerCase() : sortRaw.startsWith('+') ? 'asc' : 'desc';
    const fieldsRaw = req.query.fields === undefined ? null : String(req.query.fields).split(',').map((s) => s.trim()).filter(Boolean);
    const unknownFields = fieldsRaw ? fieldsRaw.filter((name) => !LIST_FIELDS.includes(name)) : [];
    const requestedLocale = typeof req.query.locale === 'string' ? req.query.locale.trim() : '';
    const stickyRaw = typeof req.query.sticky === 'string' ? req.query.sticky : '';
    const visibilityRaw = typeof req.query.visibility === 'string' ? req.query.visibility.trim() : '';
    const fromRaw = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const toRaw = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const fromBound = fromRaw ? listDateBound(fromRaw, false) : null;
    const toBound = toRaw ? listDateBound(toRaw, true) : null;
    // Non-published status queries require authenticated posts:read / posts:update.
    // This check runs before filter validation: an anonymous caller asking for
    // a non-published status is refused first, bogus or not.
    if (requestedStatus !== 'published') {
      const canViewNonPublished =
        req.userSession?.user.roleId === 'super-admin' ||
        req.userSession?.user.permissions.includes('posts:update') ||
        req.userSession?.user.permissions.includes('posts:create');

      if (!canViewNonPublished) {
        res.status(403).json({
          success: false,
          error: {
            code: 'AUTH_FORBIDDEN',
            message: 'Viewing draft or archived posts requires editor permissions.',
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    if (fieldsRaw && (fieldsRaw.length === 0 || fieldsRaw.length > 50 || unknownFields.length > 0)) {
      const message =
        unknownFields.length > 0
          ? `Unknown field(s): ${unknownFields.join(', ')}. Use one of: ${LIST_FIELDS.join(', ')}.`
          : 'fields= needs 1-50 comma-separated field names.';
      res.status(422).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message,
          httpStatus: 422,
          details: [{ path: 'fields', code: unknownFields.length > 0 ? 'unknown_field' : 'invalid_fields', message }],
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Refusals name the offending filter in error.details (task 140), like fields= above.
    const badFilter: { path: string; code: string; message: string } | null =
      !LIST_STATUSES.includes(requestedStatus) ? { path: 'status', code: 'unknown_status', message: 'Unknown status filter.' }
      : !LIST_SORTS.includes(sortField) ? { path: 'sort', code: 'unknown_sort', message: 'Unknown sort field. Use createdAt, updatedAt, publishedAt, title or menuOrder.' }
      : !['asc', 'desc'].includes(sortOrder) ? { path: 'order', code: 'unknown_order', message: 'Unknown sort order. Use asc or desc.' }
      : requestedLocale && !LOCALE_CODE_RE.test(requestedLocale) ? { path: 'locale', code: 'invalid_locale', message: 'Invalid locale code.' }
      : stickyRaw && !['1', '0', 'true', 'false'].includes(stickyRaw) ? { path: 'sticky', code: 'invalid_sticky', message: 'sticky must be 1 or 0.' }
      : visibilityRaw && !['public', 'members', 'password'].includes(visibilityRaw) ? { path: 'visibility', code: 'unknown_visibility', message: 'Unknown visibility filter. Use public, members or password.' }
      : fromRaw && !fromBound ? { path: 'from', code: 'invalid_date', message: 'from must be a date or date-time.' }
      : toRaw && !toBound ? { path: 'to', code: 'invalid_date', message: 'to must be a date or date-time.' }
      : fromBound && toBound && fromBound > toBound ? { path: 'from', code: 'invalid_range', message: 'from must not be after to.' }
      : null;
    if (badFilter) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: badFilter.message, httpStatus: 400, details: [badFilter] },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const conditions: SQL[] = [eq(posts.postTypeSlug, postTypeSlug)];
    if (requestedLocale) {
      conditions.push(eq(posts.locale, requestedLocale));
    }
    const authorId = typeof req.query.authorId === 'string' ? req.query.authorId.trim() : '';
    if (authorId) conditions.push(eq(posts.authorId, authorId));
    const termId = typeof req.query.termId === 'string' ? req.query.termId.trim() : '';
    if (termId) {
      conditions.push(sql`exists (select 1 from post_terms where post_terms.post_id = ${posts.id} and post_terms.term_id = ${termId})`);
    }
    const parentId = typeof req.query.parentId === 'string' ? req.query.parentId.trim() : '';
    if (parentId === 'root') conditions.push(isNull(posts.parentId));
    else if (parentId) conditions.push(eq(posts.parentId, parentId));
    if (stickyRaw) conditions.push(eq(posts.isSticky, stickyRaw === '1' || stickyRaw === 'true'));
    if (visibilityRaw) conditions.push(eq(posts.visibility, visibilityRaw as 'public' | 'members' | 'password'));
    // created_at may be ISO text or the database default 'YYYY-MM-DD HH:MM:SS'; compare in ISO shape.
    if (fromBound) conditions.push(sql`replace(${posts.createdAt}, ' ', 'T') >= ${fromBound}`);
    if (toBound) conditions.push(sql`replace(${posts.createdAt}, ' ', 'T') <= ${toBound}`);
    if (requestedStatus === 'all') {
      // "All" is everything that is not thrown away; status=trash lists the trash.
      conditions.push(ne(posts.status, 'trash'));
    } else {
      conditions.push(
        eq(posts.status, requestedStatus as 'draft' | 'published' | 'scheduled' | 'archived' | 'trash')
      );
    }
    // Authors/contributors see other people's posts only once published (WordPress rule).
    const viewer = req.userSession?.user;
    if (viewer && requestedStatus !== 'published' && !can(viewer, 'posts:edit-others')) {
      conditions.push(
        requestedStatus === 'all'
          ? (or(eq(posts.status, 'published'), eq(posts.authorId, viewer.id)) as SQL)
          : eq(posts.authorId, viewer.id)
      );
    }
    if (search) {
      // % and _ typed by the user are literal characters, not wildcards.
      const pattern = `%${search.replace(/[!%_]/g, '!$&')}%`;
      conditions.push(sql`(${posts.title} LIKE ${pattern} ESCAPE '!' OR ${posts.slug} LIKE ${pattern} ESCAPE '!' OR ${posts.excerpt} LIKE ${pattern} ESCAPE '!')`);
    }

    // ?summary=1: list rows without the text blocks (they are not read from the database at all).
    const summaryOnly = String(req.query.summary ?? '') === '1';
    const whereClause = and(...conditions);

    const countRow = await execGet(
      db
        .select({ count: sql<number>`count(*)` })
        .from(posts)
        .where(whereClause)
    );
    const total = Number(countRow?.count ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;

    const rows = await execAll(
      db
        .select({
          id: posts.id,
          postTypeSlug: posts.postTypeSlug,
          title: posts.title,
          slug: posts.slug,
          excerpt: posts.excerpt,
          featuredImageId: posts.featuredImageId,
          contentBlocks: summaryOnly ? sql<string>`'[]'` : posts.contentBlocks,
          parentId: posts.parentId,
          isSticky: posts.isSticky,
          menuOrder: posts.menuOrder,
          embedsClickToLoad: posts.embedsClickToLoad,
          locale: posts.locale,
          status: posts.status,
          visibility: posts.visibility,
          seoTitle: posts.seoTitle,
          seoDescription: posts.seoDescription,
          ogImage: posts.ogImage,
          canonicalUrl: posts.canonicalUrl,
          seoRobots: posts.seoRobots,
          publishedAt: posts.publishedAt,
          createdAt: posts.createdAt,
          updatedAt: posts.updatedAt,
          authorId: users.id,
          authorName: users.displayName,
        })
        .from(posts)
        .innerJoin(users, eq(posts.authorId, users.id))
        .where(whereClause)
        .orderBy(...listOrderBy(posts, sortField, sortOrder))
        .limit(limit)
        .offset(offset)
    );

    const customFieldMap = await hydrateCustomFieldsForPosts(
      rows.map((r) => r.id),
      cpt.fields
    );

    const lockedIds = await lockedPostIds(rows, req.userSession?.user, req.cookies as Record<string, string | undefined>);
    const commentsClosed = await closedCommentPostIds(db, rows.map((r) => r.id));
    const items = rows.map((row) => {
      const locked = lockedIds.has(row.id);
      return {
        id: row.id,
        postTypeSlug: row.postTypeSlug,
        title: row.title,
        slug: row.slug,
        excerpt: row.excerpt,
        // Featured image and SEO fields were already read for the list but
        // dropped from the answer; a locked post keeps them hidden, like
        // its blocks and custom fields.
        featuredImageId: locked ? null : row.featuredImageId,
        seoTitle: locked ? null : row.seoTitle,
        seoDescription: locked ? null : row.seoDescription,
        ogImage: locked ? null : row.ogImage,
        contentBlocks: locked ? [] : (JSON.parse(row.contentBlocks) as unknown[]),
        parentId: row.parentId,
        isSticky: row.isSticky,
        menuOrder: row.menuOrder ?? 0,
        commentsOpen: !commentsClosed.has(row.id),
        embedsClickToLoad: row.embedsClickToLoad ?? null,
        canonicalUrl: row.canonicalUrl ?? null,
        seoRobots: normalizeSeoRobots(row.seoRobots),
        locale: row.locale,
        status: row.status,
        visibility: row.visibility,
        author: { id: row.authorId, displayName: row.authorName },
        publishedAt: row.publishedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        customFields: locked ? {} : (customFieldMap.get(row.id) ?? {}),
      };
    });

    const kept = fieldsRaw ? [...new Set(['id', ...fieldsRaw])] : null;
    const visibleItems = kept
      ? items.map((item) => Object.fromEntries(kept.filter((name) => name in item).map((name) => [name, item[name as keyof typeof item]])))
      : items;
    setPaginationLinks(req, res, { page, totalPages });
    res.status(200).json({
      success: true,
      data: {
        items: visibleItems,
        pagination: { total, page, limit, totalPages },
        sort: { field: sortField, order: sortOrder },
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination: { total, page, limit, totalPages } },
    });
  });

  /**
   * POST /api/v1/content/:postType
   * Creates a new post entry and validates all attached Custom Fields.
   */
  router.post('/:postType', requirePermission('posts:create'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const { db } = getDatabase(getDbPath());
    const { postCustomFields, posts, postTerms } = schemaFor(db);

    const cpt = await getPostTypeBySlug(db, postTypeSlug);
    if (!cpt) {
      res.status(404).json({
        success: false,
        error: {
          code: 'POST_TYPE_NOT_FOUND',
          message: `Post type '${postTypeSlug}' does not exist.`,
          httpStatus: 404,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const parsed = CreatePostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid post payload.'),
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const input = parsed.data;
    if (input.status === 'scheduled' && !input.publishedAt) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Choose the date and time to publish.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const blockCheck = validateContentBlocks(input.contentBlocks);
    if (!blockCheck.valid) {
      const big = blockCheck.tooLarge === true;
      res.status(big ? 413 : 400).json({
        success: false,
        error: { code: big ? 'PAYLOAD_TOO_LARGE' : 'INVALID_BLOCKS', message: blockCheck.message, httpStatus: big ? 413 : 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const fieldValidation = validateCustomFields(cpt.fields, input.customFields);
    if (!fieldValidation.valid) {
      res.status(400).json({
        success: false,
        error: {
          code: 'CUSTOM_FIELD_VALIDATION_ERROR',
          message: 'One or more custom fields failed validation.',
          details: fieldValidation.issues,
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    // A future date with status published would go live at once (public
    // queries filter by status); it is a scheduled post.
    if (input.status === 'published' && input.publishedAt && input.publishedAt > new Date().toISOString()) input.status = 'scheduled';
    let slug = input.slug || slugifyTitle(input.title);
    const duplicate = await execGet(
      db
        .select({ id: posts.id })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.slug, slug)))
    );

    if (duplicate) {
      if (input.slug) {
        res.status(409).json({
          success: false,
          error: {
            code: 'POST_SLUG_EXISTS',
            message: `A '${postTypeSlug}' with slug '${slug}' already exists.`,
            httpStatus: 409,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      slug = `${slug.slice(0, 190)}-${randomUUID().slice(0, 8)}`;
    }

    if (!canPublish(req.userSession!.user) && PUBLISH_STATUSES.includes(input.status)) {
      res.status(403).json({
        success: false,
        error: {
          code: 'AUTH_FORBIDDEN',
          message: 'Your role cannot publish content directly. Save as draft or pending review.',
          httpStatus: 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (input.password && input.visibility !== 'password') {
      res.status(422).json({
        success: false,
        error: { code: 'PASSWORD_VISIBILITY_CONFLICT', message: 'A password can only be set when visibility is "password" (it cannot be combined with members-only).', httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (input.visibility === 'password' && !input.password) {
      res.status(422).json({
        success: false,
        error: { code: 'PASSWORD_REQUIRED', message: 'Enter a password for this protected post.', httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const refusal = await checkPostReferences(db, postTypeSlug, input);
    if (refusal) return refuseReference(res, refusal);
    const postPasswordHash = input.visibility === 'password' && input.password ? await hashPostPassword(input.password) : null;

    // New items append to their parent group unless an order was given.
    let menuOrder = input.menuOrder;
    if (menuOrder === undefined) {
      const top = await execGet(
        db.select({ top: sql<number>`max(${posts.menuOrder})` }).from(posts)
          .where(and(eq(posts.postTypeSlug, postTypeSlug), input.parentId ? eq(posts.parentId, input.parentId) : isNull(posts.parentId)))
      );
      menuOrder = appendMenuOrder(top?.top === null || top?.top === undefined ? null : Number(top.top));
    }
    const postId = randomUUID();
    const nowIso = new Date().toISOString();
    // A future publish date means scheduled, whatever status was asked for:
    // public queries filter on status, so 'published' + future date would be live now.
    const effectiveStatus = input.status === 'published' && input.publishedAt && input.publishedAt > nowIso ? 'scheduled' : input.status;
    const publishedAt =
      effectiveStatus === 'published'
        ? input.publishedAt ?? nowIso
        : effectiveStatus === 'scheduled'
          ? input.publishedAt!
          : null;

    await execTransaction(db, async (tx) => {
      await execRun(
        tx.insert(posts).values({
          id: postId,
          postTypeSlug,
          title: input.title,
          slug,
          excerpt: input.excerpt ?? null,
          contentBlocks: JSON.stringify(input.contentBlocks),
          featuredImageId: input.featuredImageId ?? null,
          parentId: input.parentId ?? null,
          isSticky: input.isSticky ?? false,
          menuOrder,
          embedsClickToLoad: input.embedsClickToLoad ?? null,
          authorId: req.userSession!.user.id,
          status: effectiveStatus,
          visibility: input.visibility ?? 'public',
          postPasswordHash,
          publishedAt,
          seoTitle: input.seoTitle ?? null,
          seoDescription: input.seoDescription ?? null,
          ogImage: input.ogImage ?? null,
          canonicalUrl: input.canonicalUrl ?? null,
          seoRobots: input.seoRobots ?? null,
          locale: input.locale ?? 'en',
          translationGroupId: input.translationGroupId ?? null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );

      for (const entry of fieldValidation.entries) {
        await execRun(
          tx.insert(postCustomFields).values({
            postId,
            fieldDefinitionId: entry.fieldDefinitionId,
            fieldValue: entry.serializedValue,
          })
        );
      }

      const termIds = [...new Set(input.termIds ?? [])];
      // A new post with no category gets the default category (Settings → Reading).
      if (postTypeSlug === 'post') {
        const { terms: termsTable } = schemaFor(db);
        const chosen = termIds.length > 0
          ? await execAll(db.select({ taxonomySlug: termsTable.taxonomySlug }).from(termsTable).where(inArray(termsTable.id, termIds)))
          : [];
        if (!chosen.some((row) => row.taxonomySlug === 'category')) {
          const fallback = await getDefaultCategoryId(db);
          if (fallback && !termIds.includes(fallback)) termIds.push(fallback);
        }
      }
      for (const termId of termIds) {
        await execRun(tx.insert(postTerms).values({ postId, termId }).onConflictDoNothing());
      }
    });

    if (input.commentsOpen === false) await setCommentsOpen(db, postId, false);
    const hydrated = (await hydrateCustomFieldsForPosts([postId], cpt.fields)).get(postId) ?? {};
    const searchConnection = getDatabase(getDbPath());
    if (searchConnection.dialect === 'sqlite') syncPostToFts(searchConnection.sqlite!, {
      id: postId,
      postTypeSlug,
      slug,
      title: input.title,
      excerpt: input.excerpt ?? null,
      contentBlocks: JSON.stringify(input.contentBlocks),
      status: effectiveStatus,
      visibility: input.visibility ?? 'public',
    });
    // Only a published post changes anything a visitor can see; a draft save keeps the cache warm.
    if (input.status === 'published') await invalidatePostEdit(db, postId);
    void pluginEngine.hooks.emit('save_post', { postId, postTypeSlug, title: input.title, status: input.status, isNew: true, actorId: req.userSession?.user.id ?? null, source: 'rest' });
    void pluginEngine.hooks.emit('transition_post_status', { postId, postTypeSlug, oldStatus: null, newStatus: input.status, actorId: req.userSession?.user.id ?? null, source: 'rest' });
    // Menus that opted into auto-add gain a new top-level public page.
    if (postTypeSlug === 'page' && input.status === 'published' && !input.parentId && (input.visibility ?? 'public') === 'public') {
      await applyMenuAutoAdd(db, { id: postId, title: input.title }).catch(() => 0);
    }

    res.status(201).json({
      success: true,
      data: {
        post: {
          id: postId,
          postTypeSlug,
          title: input.title,
          slug,
          excerpt: input.excerpt ?? null,
          contentBlocks: input.contentBlocks,
          parentId: input.parentId ?? null,
          isSticky: input.isSticky ?? false,
          menuOrder,
          commentsOpen: input.commentsOpen ?? true,
          embedsClickToLoad: input.embedsClickToLoad ?? null,
          canonicalUrl: input.canonicalUrl ?? null,
          seoRobots: input.seoRobots ?? null,
          status: input.status,
          publishedAt,
          createdAt: nowIso,
          updatedAt: nowIso,
          customFields: hydrated,
        },
      },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/content/:postType/counts - how many items sit in each status,
   * for the admin list filter. Same gate and scoping as a non-published list:
   * authors/contributors count everyone's published items but only their own
   * in every other status. Registered before /:id, so a post slugged
   * "counts" is reached by id, like "bulk" for writes.
   */
  router.get('/:postType/counts', requireAuth(), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const user = req.userSession!.user;
    const canViewNonPublished =
      user.roleId === 'super-admin' || user.permissions.includes('posts:update') || user.permissions.includes('posts:create');
    if (!canViewNonPublished) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'Viewing draft or archived posts requires editor permissions.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    if (!(await getPostTypeBySlug(db, postTypeSlug))) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_TYPE_NOT_FOUND', message: `Post type '${postTypeSlug}' does not exist.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const scoped = !can(user, 'posts:edit-others');
    const rows = await execAll(
      db
        .select({ status: posts.status, count: sql<number>`count(*)` })
        .from(posts)
        .where(
          scoped
            ? and(eq(posts.postTypeSlug, postTypeSlug), or(eq(posts.status, 'published'), eq(posts.authorId, user.id)))
            : eq(posts.postTypeSlug, postTypeSlug)
        )
        .groupBy(posts.status)
    );
    const counts: Record<string, number> = { all: 0, draft: 0, pending: 0, published: 0, private: 0, scheduled: 0, archived: 0, trash: 0 };
    for (const row of rows) {
      if (row.status in counts) counts[row.status] = Number(row.count);
      if (row.status !== 'trash') counts.all += Number(row.count);
    }
    res.status(200).json({ success: true, data: counts, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/content/:postType/empty-trash - permanently deletes every
   * trashed item of this type the caller may delete (own only without
   * posts:edit-others). Same per-item hooks/FTS/reparenting as bulk delete.
   */
  router.post('/:postType/empty-trash', requirePermission('posts:delete'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const user = req.userSession!.user;
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    if (!(await getPostTypeBySlug(db, postTypeSlug))) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_TYPE_NOT_FOUND', message: `Post type '${postTypeSlug}' does not exist.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const rows = await execAll(
      db
        .select({ id: posts.id, authorId: posts.authorId, parentId: posts.parentId })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.status, 'trash')))
    );
    let deleted = 0;
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    const conn = getDatabase(getDbPath());
    for (const row of rows) {
      if (!canMutatePost(req, row.authorId) || !canSavePostStatus(user, 'trash')) {
        results.push({ id: row.id, ok: false, error: 'You can only delete your own content.' });
        continue;
      }
      await pluginEngine.hooks.emit('before_delete_post', { postId: row.id, postTypeSlug });
      await execRun(db.update(posts).set({ parentId: row.parentId }).where(eq(posts.parentId, row.id)));
      await execRun(db.delete(posts).where(eq(posts.id, row.id)));
      // Working state must not outlive the post, as in bulk and single delete.
      await clearPostLifecycle(db, row.id).catch(() => undefined);
      await clearPostExpiry(db, row.id).catch(() => undefined);
      await clearScheduleFailure(db, row.id).catch(() => undefined);
      if (conn.dialect === 'sqlite') deletePostFromFts(conn.sqlite!, row.id);
      void pluginEngine.hooks.emit('deleted_post', { postId: row.id, postTypeSlug });
      deleted += 1;
      results.push({ id: row.id, ok: true });
    }
    if (deleted > 0) publicRouteCache.invalidateAll();
    await recordAudit(db, { actorId: user.id, action: 'content.empty-trash', targetType: postTypeSlug, targetId: null, details: { deleted, skipped: rows.length - deleted } });
    res.status(200).json({
      success: true,
      data: { deleted, skipped: rows.length - deleted, results },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/content/:postType/slug-check?slug=&excludeId=
   * Editor slug availability within the post type (same scope as create/update
   * conflict checks). Registered before /:id, so a post slugged "slug-check"
   * is reached by id. Signed-in editors only: taken slugs of drafts stay private.
   */
  router.get('/:postType/slug-check', requireAuth(), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const user = req.userSession!.user;
    if (!can(user, 'posts:create') && !can(user, 'posts:update')) {
      res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: 'Your role cannot do this.', httpStatus: 403 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const slug = typeof req.query.slug === 'string' ? req.query.slug.trim() : '';
    if (!/^[a-z0-9-]{1,200}$/.test(slug)) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Slug may only contain lowercase letters, numbers, and hyphens.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    if (!(await getPostTypeBySlug(db, postTypeSlug))) {
      res.status(404).json({ success: false, error: { code: 'POST_TYPE_NOT_FOUND', message: `Post type '${postTypeSlug}' does not exist.`, httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { posts } = schemaFor(db);
    const excludeId = typeof req.query.excludeId === 'string' ? req.query.excludeId : '';
    const taken = await execGet(
      db.select({ id: posts.id }).from(posts)
        .where(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.slug, slug), ...(excludeId ? [ne(posts.id, excludeId)] : [])))
    );
    res.status(200).json({ success: true, data: { slug, available: !taken }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/content/:postType/:id
   * Fetches a single post by ID (or slug).
   */
  /** GET /api/v1/content/:postType/assignments - due assignments for the calendar (task 70). */
  router.get('/:postType/assignments', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const due = await listDueAssignments(db);
    const items = [];
    for (const { postId, assignment } of due.slice(0, 500)) {
      const row = await execGet(
        db.select({ id: posts.id, title: posts.title, status: posts.status, authorId: posts.authorId })
          .from(posts).where(and(eq(posts.id, postId), eq(posts.postTypeSlug, postTypeSlug)))
      );
      if (!row || row.status === 'trash' || !canMutatePost(req, row.authorId)) continue;
      items.push({ id: row.id, title: row.title, status: row.status, dueAt: assignment.dueAt, assigneeName: assignment.assigneeName });
      if (items.length >= 100) break;
    }
    res.status(200).json({ success: true, data: { items }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.get('/:postType/:id', optionalAuth(), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const idOrSlug = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const { posts, postTerms, terms, users, mediaAssets } = schemaFor(db);

    const cpt = await getPostTypeBySlug(db, postTypeSlug);
    if (!cpt) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_TYPE_NOT_FOUND', message: `Post type '${postTypeSlug}' does not exist.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const row = await execGet(
      db
        .select({
          id: posts.id,
          postTypeSlug: posts.postTypeSlug,
          title: posts.title,
          slug: posts.slug,
          excerpt: posts.excerpt,
          contentBlocks: posts.contentBlocks,
          parentId: posts.parentId,
          isSticky: posts.isSticky,
          menuOrder: posts.menuOrder,
          embedsClickToLoad: posts.embedsClickToLoad,
          locale: posts.locale,
          status: posts.status,
          visibility: posts.visibility,
          seoTitle: posts.seoTitle,
          seoDescription: posts.seoDescription,
          ogImage: posts.ogImage,
          canonicalUrl: posts.canonicalUrl,
          seoRobots: posts.seoRobots,
          featuredImageId: posts.featuredImageId,
          featuredImageFileName: mediaAssets.fileName,
          publishedAt: posts.publishedAt,
          createdAt: posts.createdAt,
          updatedAt: posts.updatedAt,
          authorId: users.id,
          authorName: users.displayName,
        })
        .from(posts)
        .innerJoin(users, eq(posts.authorId, users.id))
        .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
        .where(and(eq(posts.postTypeSlug, postTypeSlug), or(eq(posts.id, idOrSlug), eq(posts.slug, idOrSlug))))
    );

    if (!row) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    // For editing: the text as it is stored. Without this, plugin output (shortcodes, the_content) would be loaded into
    // the editor and saved over the original.
    const forEditing = req.query.context === 'edit';
    if (forEditing && !canMutatePost(req, row.authorId)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'You can only edit your own content.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (row.status !== 'published') {
      // Unpublished posts: editors and up see any; authors/contributors only their own (as in the lists).
      const viewer = req.userSession?.user;
      const canView =
        !!viewer &&
        (can(viewer, 'posts:edit-others') ||
          (row.authorId === viewer.id && (viewer.permissions.includes('posts:update') || viewer.permissions.includes('posts:create'))));
      if (!canView) {
        res.status(403).json({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: 'Insufficient permissions.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    const customFields = (await hydrateCustomFieldsForPosts([row.id], cpt.fields)).get(row.id) ?? {};

    const postTermsRows = await execAll(
      db
        .select({ id: terms.id, name: terms.name, slug: terms.slug, taxonomySlug: terms.taxonomySlug })
        .from(postTerms)
        .innerJoin(terms, eq(postTerms.termId, terms.id))
        .where(eq(postTerms.postId, row.id))
    );

    let finalTitle = row.title;
    let finalExcerpt = row.excerpt;
    const isMembersLocked = (await lockedPostIds([row], req.userSession?.user, req.cookies as Record<string, string | undefined>)).has(row.id);
    let finalContentBlocks = isMembersLocked ? [] : (JSON.parse(row.contentBlocks) as unknown[]);

    if (row.status === 'published' && !isMembersLocked && !forEditing) {
      finalTitle = stripAllTags(
        await pluginEngine.filters.apply('the_title', row.title, { post: row })
      );
      if (row.excerpt) {
        finalExcerpt = stripAllTags(
          await pluginEngine.filters.apply('the_excerpt', row.excerpt, { post: row })
        );
      }
      const filteredContent = await pluginEngine.filters.apply(
        'the_content',
        finalContentBlocks,
        { post: row }
      );
      if (typeof filteredContent === 'string') {
        const cleanHtml = sanitizePluginHtml(filteredContent);
        finalContentBlocks = [{ type: 'paragraph', content: [{ type: 'text', text: stripAllTags(cleanHtml) }] }];
      } else if (Array.isArray(filteredContent)) {
        finalContentBlocks = await expandShortcodes(filteredContent, { id: row.id, slug: row.slug, title: row.title, postTypeSlug: row.postTypeSlug });
      }
    }

    const data = {
      post: {
        id: row.id,
        postTypeSlug: row.postTypeSlug,
        title: finalTitle,
        slug: row.slug,
        excerpt: finalExcerpt,
        contentBlocks: finalContentBlocks,
        parentId: row.parentId,
        isSticky: row.isSticky,
        menuOrder: row.menuOrder ?? 0,
        commentsOpen: await getCommentsOpen(db, row.id),
        embedsClickToLoad: row.embedsClickToLoad ?? null,
        locale: row.locale,
        status: row.status,
        visibility: row.visibility,
        seoTitle: row.seoTitle,
        seoDescription: row.seoDescription,
        ogImage: row.ogImage,
        canonicalUrl: row.canonicalUrl ?? null,
        seoRobots: normalizeSeoRobots(row.seoRobots),
        featuredImageId: row.featuredImageId,
        featuredImageUrl: row.featuredImageFileName ? mediaPublicUrl(row.featuredImageFileName) : null,
        author: { id: row.authorId, displayName: row.authorName },
        publishedAt: row.publishedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        customFields: isMembersLocked ? {} : customFields,
        terms: postTermsRows,
      },
    };
    if (answerNotModified(req, res, data)) return;
    res.status(200).json({
      success: true,
      data,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PATCH /api/v1/content/:postType/:id
   */
  router.patch('/:postType/:id', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const { postCustomFields, posts, postTerms } = schemaFor(db);

    const cpt = await getPostTypeBySlug(db, postTypeSlug);
    if (!cpt) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_TYPE_NOT_FOUND', message: `Post type '${postTypeSlug}' does not exist.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const existing = await execGet(
      db
        .select()
        .from(posts)
        .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
    );

    if (!existing) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (!canMutatePost(req, existing.authorId)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'You can only edit your own content.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const parsed = UpdatePostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid post update payload.'),
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const input = parsed.data;
    // Old archives (terms/slug/author before the edit) must be dropped too; captured while they still stand.
    const beforeCachePaths = existing.status === 'published' ? ((await postCachePathsFor(db, id)) ?? []) : [];
    if (input.baseUpdatedAt !== undefined && input.baseUpdatedAt !== existing.updatedAt) {
      res.status(409).json({
        success: false,
        error: { code: 'POST_CONFLICT', message: 'This was changed somewhere else after you opened it. Reload it to see the latest version.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if ((input.status ?? existing.status) === 'scheduled' && !(input.publishedAt === undefined ? existing.publishedAt : input.publishedAt)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Choose the date and time to publish.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (input.slug !== undefined && input.slug !== existing.slug) {
      const taken = await execGet(
        db
          .select({ id: posts.id })
          .from(posts)
          .where(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.slug, input.slug)))
      );
      if (taken && taken.id !== id) {
        res.status(409).json({
          success: false,
          error: { code: 'POST_SLUG_EXISTS', message: `A '${postTypeSlug}' with slug '${input.slug}' already exists.`, httpStatus: 409 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }
    // Publishing with a future date schedules instead of going live now.
    const effectiveDate = input.publishedAt === undefined ? existing.publishedAt : input.publishedAt;
    if ((input.status === 'published' || (input.status === undefined && existing.status === 'published' && input.publishedAt !== undefined))
      && effectiveDate && effectiveDate > new Date().toISOString()) input.status = 'scheduled';
    const denial = checkStatusChange(req.userSession!.user, existing.status, input.status ?? existing.status);
    if (denial) {
      const invalid = denial.code === 'INVALID_TRANSITION';
      res.status(denial.httpStatus).json({
        success: false,
        error: {
          code: invalid ? 'INVALID_TRANSITION' : 'AUTH_FORBIDDEN',
          message: invalid
            ? `Cannot move a post from '${existing.status}' to '${input.status}'.`
            : 'Your role cannot change published content; ask an editor.',
          httpStatus: denial.httpStatus,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const nowIso = new Date().toISOString();

    let validatedEntries: ReturnType<typeof validateCustomFields> | null = null;
    if (input.customFields !== undefined) {
      validatedEntries = validateCustomFields(cpt.fields, input.customFields);
      if (!validatedEntries.valid) {
        res.status(400).json({
          success: false,
          error: {
            code: 'CUSTOM_FIELD_VALIDATION_ERROR',
            message: 'One or more custom fields failed validation.',
            details: validatedEntries.issues,
            httpStatus: 400,
          },
          meta: { timestamp: nowIso, version: API_VERSION },
        });
        return;
      }
    }

    if (input.parentId !== undefined && input.parentId === id) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'A post cannot be its own parent.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const refusal = await checkPostReferences(db, postTypeSlug, input, id);
    if (refusal) return refuseReference(res, refusal);

    const nextVisibility = input.visibility ?? existing.visibility;
    if (nextVisibility !== 'password' && input.password) {
      res.status(422).json({
        success: false,
        error: { code: 'PASSWORD_VISIBILITY_CONFLICT', message: 'A password can only be set when visibility is "password" (it cannot be combined with members-only).', httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (nextVisibility === 'password' && !input.password && !existing.postPasswordHash) {
      res.status(422).json({
        success: false,
        error: { code: 'PASSWORD_REQUIRED', message: 'Enter a password for this protected post.', httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const updateValues: Partial<typeof posts.$inferInsert> = { updatedAt: nowIso };
    if (nextVisibility !== 'password') updateValues.postPasswordHash = null;
    else if (input.password) updateValues.postPasswordHash = await hashPostPassword(input.password);
    if (input.title !== undefined) updateValues.title = input.title;
    if (input.slug !== undefined) updateValues.slug = input.slug;
    if (input.excerpt !== undefined) updateValues.excerpt = input.excerpt;
    if (input.contentBlocks !== undefined) {
      const blockCheck = validateContentBlocks(input.contentBlocks);
      if (!blockCheck.valid) {
        const big = blockCheck.tooLarge === true;
        res.status(big ? 413 : 400).json({
          success: false,
          error: { code: big ? 'PAYLOAD_TOO_LARGE' : 'INVALID_BLOCKS', message: blockCheck.message, httpStatus: big ? 413 : 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const layoutViolation = await layoutLockViolation(db, req.userSession!.user.roleId, existing.contentBlocks, input.contentBlocks);
      if (layoutViolation) {
        res.status(403).json({
          success: false,
          error: { code: 'LAYOUT_LOCKED', message: layoutViolation, httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      updateValues.contentBlocks = JSON.stringify(input.contentBlocks);
    }
    if (input.featuredImageId !== undefined) updateValues.featuredImageId = input.featuredImageId;
    if (input.parentId !== undefined) updateValues.parentId = input.parentId;
    if (input.isSticky !== undefined) updateValues.isSticky = input.isSticky;
    if (input.menuOrder !== undefined) updateValues.menuOrder = input.menuOrder;
    if (input.embedsClickToLoad !== undefined) updateValues.embedsClickToLoad = input.embedsClickToLoad;
    if (input.publishedAt !== undefined) updateValues.publishedAt = input.publishedAt;
    if (input.seoTitle !== undefined) updateValues.seoTitle = input.seoTitle;
    if (input.seoDescription !== undefined) updateValues.seoDescription = input.seoDescription;
    if (input.ogImage !== undefined) updateValues.ogImage = input.ogImage;
    if (input.canonicalUrl !== undefined) updateValues.canonicalUrl = input.canonicalUrl;
    if (input.seoRobots !== undefined) updateValues.seoRobots = input.seoRobots;
    if (input.locale !== undefined) updateValues.locale = input.locale;
    if (input.translationGroupId !== undefined) updateValues.translationGroupId = input.translationGroupId;
    if (input.visibility !== undefined) updateValues.visibility = input.visibility;
    if (input.status !== undefined) {
      if (!canPublish(req.userSession!.user) && PUBLISH_STATUSES.includes(input.status)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'AUTH_FORBIDDEN',
            message: 'Your role cannot publish content directly.',
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      updateValues.status = input.status;
      if (input.status === 'published' && !existing.publishedAt && input.publishedAt === undefined) {
        updateValues.publishedAt = nowIso;
      }
    }
    // Moving the date into the future takes a published post back to scheduled
    // (and asking for 'published' with a future date schedules it): it must not stay live.
    {
      const nextStatus = updateValues.status ?? existing.status;
      const nextDate = updateValues.publishedAt !== undefined ? updateValues.publishedAt : existing.publishedAt;
      if (nextStatus === 'published' && nextDate && nextDate > nowIso) updateValues.status = 'scheduled';
    }

    const saveConflict = new Error('POST_CONFLICT');
    try {
    await execTransaction(db, async (tx) => {
      // Archive snapshot if editing an already-published post (TASK-402)
      if (existing.status === 'published') {
        await archivePostRevision(tx as unknown as typeof db, {
          postId: id,
          authorId: req.userSession!.user.id,
          title: existing.title,
          contentBlocksJson: existing.contentBlocks,
        });
      }

      if (input.baseUpdatedAt !== undefined) {
        // The version is checked in the write itself, so two saves at the same moment cannot both pass.
        const saved = await execUpdateReturning<{ id: string }>(
          tx.update(posts).set(updateValues).where(and(eq(posts.id, id), eq(posts.updatedAt, input.baseUpdatedAt))),
          () => tx.select({ id: posts.id }).from(posts).where(eq(posts.id, id)),
        );
        if (!saved) throw saveConflict;
      } else {
        await execRun(tx.update(posts).set(updateValues).where(eq(posts.id, id)));
      }
      if (validatedEntries && validatedEntries.valid) {
        await execRun(tx.delete(postCustomFields).where(eq(postCustomFields.postId, id)));
        for (const entry of validatedEntries.entries) {
          await execRun(
            tx.insert(postCustomFields).values({
              postId: id,
              fieldDefinitionId: entry.fieldDefinitionId,
              fieldValue: entry.serializedValue,
            })
          );
        }
      }
      if (input.termIds !== undefined) {
        await execRun(tx.delete(postTerms).where(eq(postTerms.postId, id)));
        for (const termId of input.termIds) {
          await execRun(tx.insert(postTerms).values({ postId: id, termId }).onConflictDoNothing());
        }
      }
    });
    } catch (err) {
      if (err !== saveConflict) throw err;
      res.status(409).json({
        success: false,
        error: { code: 'POST_CONFLICT', message: 'This was changed somewhere else after you opened it. Reload it to see the latest version.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const customFields = (await hydrateCustomFieldsForPosts([id], cpt.fields)).get(id) ?? {};
    const searchConnection = getDatabase(getDbPath());
    if (searchConnection.dialect === 'sqlite') syncPostToFts(searchConnection.sqlite!, {
      id,
      postTypeSlug,
      slug: updateValues.slug ?? existing.slug,
      title: updateValues.title ?? existing.title,
      excerpt: updateValues.excerpt !== undefined ? updateValues.excerpt : existing.excerpt,
      contentBlocks: updateValues.contentBlocks ?? existing.contentBlocks,
      status: updateValues.status ?? existing.status,
      visibility: updateValues.visibility ?? existing.visibility,
    });
    if (input.slug !== undefined && input.slug !== existing.slug) {
      await redirectOnSlugChange(db, {
        postTypeSlug,
        oldSlug: existing.slug,
        newSlug: input.slug,
        wasPublic: existing.status === 'published' && existing.visibility === 'public',
      }).catch(() => false);
    }
    if (input.commentsOpen !== undefined) await setCommentsOpen(db, id, input.commentsOpen);
    if (existing.status === 'published' || (updateValues.status ?? existing.status) === 'published') {
      await invalidatePostEdit(db, id, [postPublicPath(postTypeSlug, existing.slug)]);
    }
    // A real save supersedes this user's autosave of the same post.
    await clearAutosave(db, id, req.userSession!.user.id).catch(() => undefined);
    void pluginEngine.hooks.emit('save_post', {
      postId: id,
      postTypeSlug,
      title: updateValues.title ?? existing.title,
      status: updateValues.status ?? existing.status,
      isNew: false,
      actorId: req.userSession?.user.id ?? null,
      source: 'rest',
    });
    const finalStatus = updateValues.status ?? existing.status;
    if ((finalStatus === 'published') !== (existing.status === 'published')) {
      await recordAudit(db, { actorId: req.userSession!.user.id, action: finalStatus === 'published' ? 'content.published' : 'content.unpublished', targetType: postTypeSlug, targetId: id, details: { from: existing.status, to: finalStatus } });
    }
    if (finalStatus !== existing.status) {
      void pluginEngine.hooks.emit('transition_post_status', {
        postId: id,
        postTypeSlug,
        oldStatus: existing.status,
        newStatus: finalStatus,
        actorId: req.userSession?.user.id ?? null,
        source: 'rest',
      });
    }
    if (
      postTypeSlug === 'page' && input.status === 'published' && existing.status !== 'published' &&
      !(input.parentId !== undefined ? input.parentId : existing.parentId) &&
      (input.visibility ?? existing.visibility) === 'public'
    ) {
      await applyMenuAutoAdd(db, { id, title: updateValues.title ?? existing.title }).catch(() => 0);
    }
    const { postPasswordHash: _hash, ...existingPublic } = existing;
    const { postPasswordHash: _newHash, ...updatedPublic } = updateValues;
    res.status(200).json({
      success: true,
      data: {
        post: {
          ...existingPublic,
          ...updatedPublic,
          contentBlocks: JSON.parse(
            updateValues.contentBlocks ?? existing.contentBlocks
          ) as unknown[],
          commentsOpen: input.commentsOpen ?? (await getCommentsOpen(db, id)),
          customFields,
        },
      },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/content/:postType/:id/revisions
   * Lists archived revisions for a post.
   */
  /**
   * POST /api/v1/content/:postType/:id/preview-link
   * Signed 1-hour link to view a draft on the real theme. Same access rule as editing.
   */
  /**
   * POST /api/v1/content/:postType/:id/unlock  { password, next? }
   * Opens a password-protected post for this browser for 24 hours (signed HttpOnly cookie). Five tries per client
   * and post per 15 minutes; the sixth answers 429. A plain HTML form post is redirected back to `next`.
   */
  router.post('/:postType/:id/unlock', async (req: Request, res: Response) => {
    const { postType, id } = req.params as { postType: string; id: string };
    const body = (req.body ?? {}) as { password?: unknown; next?: unknown };
    const wantsHtml = req.is('application/x-www-form-urlencoded') !== false && req.is('application/x-www-form-urlencoded') !== null;
    const nextUrl = typeof body.next === 'string' && /^\/(?![/\\])/.test(body.next) ? body.next : null;
    const fail = (status: number, code: string, message: string) => {
      if (wantsHtml && nextUrl && (status === 403 || status === 429)) {
        // A plain form post: back to the page with a note, not a wall of JSON.
        const u = new URL(nextUrl, 'http://x');
        u.searchParams.set('pw', status === 429 ? 'slow' : 'wrong');
        res.setHeader('Cache-Control', 'private, no-store');
        res.redirect(303, u.pathname + u.search + u.hash);
        return;
      }
      res.status(status).json({
        success: false,
        error: { code, message, httpStatus: status },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    };
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const row = await execGet(
      db
        .select({ id: posts.id, status: posts.status, visibility: posts.visibility, postPasswordHash: posts.postPasswordHash })
        .from(posts)
        .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postType)))
    );
    if (!row || row.status !== 'published' || row.visibility !== 'password' || !row.postPasswordHash) {
      fail(404, 'POST_NOT_FOUND', 'Post not found.');
      return;
    }
    const now = Date.now();
    // Only wrong passwords count: readers behind one address (an office, a class) can all open the post.
    const tryKey = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const blockedUntil = Number(await getSharedState().peek(`pwlock:${id}`, tryKey, now));
    if (blockedUntil) {
      const retryAfter = Math.max(1, Math.ceil((blockedUntil - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      fail(429, 'RATE_LIMITED', `Too many tries. Please try again in ${retryAfter} seconds.`);
      return;
    }
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || password.length > POST_PASSWORD_MAX || !(await checkPostPassword(row.postPasswordHash, password))) {
      const { count, resetAt } = await getSharedState().hit(`pwtry:${id}`, tryKey, POST_UNLOCK_WINDOW_MS, now);
      if (count >= POST_UNLOCK_MAX_TRIES) {
        await getSharedState().put(`pwlock:${id}`, tryKey, String(resetAt), Math.max(1000, resetAt - now), now);
      }
      fail(403, 'WRONG_POST_PASSWORD', 'That password is not right.');
      return;
    }
    res.cookie(postUnlockCookieName(id), await createPostUnlockToken(db, id, row.postPasswordHash, now), {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie(req),
      maxAge: POST_UNLOCK_TTL_MS,
      path: '/',
    });
    res.setHeader('Cache-Control', 'private, no-store');
    const next = typeof body.next === 'string' && /^\/(?![/\\])/.test(body.next) ? body.next : null;
    if (wantsHtml && next) {
      res.redirect(303, next);
      return;
    }
    res.status(200).json({ success: true, data: { unlocked: true, expiresInSeconds: POST_UNLOCK_TTL_MS / 1000 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.post('/:postType/:id/preview-link', requireAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const row = await execGet(
      db
        .select({ id: posts.id, authorId: posts.authorId, status: posts.status })
        .from(posts)
        .where(and(eq(posts.id, String(req.params.id)), eq(posts.postTypeSlug, String(req.params.postType))))
    );
    if (!row || row.status === 'trash') {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Content item not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (!canMutatePost(req, row.authorId)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'You can only preview content you can edit.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Optional lifetime in hours (clamped to 15 min .. 7 days).
    const hours = Number((req.body as { ttlHours?: unknown } | undefined)?.ttlHours);
    const ttlMs = Number.isFinite(hours) && hours > 0 ? hours * 3_600_000 : undefined;
    const token = await createPreviewToken(db, row.id, Date.now(), ttlMs);
    // The answer carries a preview token: never store it.
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({
      success: true,
      data: { url: `/__preview?token=${encodeURIComponent(token)}`, expiresInSeconds: Math.round(clampPreviewTtl(ttlMs) / 1000) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * DELETE /api/v1/content/:postType/:id/preview-link
   * Revokes every preview link issued so far for this post (they answer 410 afterwards).
   */
  router.delete('/:postType/:id/preview-link', requireAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const row = await execGet(
      db
        .select({ id: posts.id, authorId: posts.authorId })
        .from(posts)
        .where(and(eq(posts.id, String(req.params.id)), eq(posts.postTypeSlug, String(req.params.postType))))
    );
    if (!row) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Content item not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (!canMutatePost(req, row.authorId)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'You can only revoke previews of content you can edit.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    await revokePreviewLinks(db, row.id);
    res.status(200).json({ success: true, data: { revoked: true }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/content/:postType/:id/schedule-status
   * Shows why a scheduled post did not publish (attempts, last error, next retry).
   */
  router.get('/:postType/:id/schedule-status', requireAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const row = await execGet(
      db
        .select({ id: posts.id, authorId: posts.authorId, status: posts.status, publishedAt: posts.publishedAt })
        .from(posts)
        .where(and(eq(posts.id, String(req.params.id)), eq(posts.postTypeSlug, String(req.params.postType))))
    );
    if (!row || !canMutatePost(req, row.authorId)) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Content item not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const failure = await getScheduleFailure(db, row.id);
    res.status(200).json({
      success: true,
      data: {
        status: row.status,
        publishAt: row.publishedAt,
        failure,
        expiry: await getPostExpiry(db, row.id),
        scheduledChange: await getScheduledChange(db, row.id),
        assignment: await getAssignment(db, row.id),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/content/:postType/:id/schedule-retry
   * Clears the failure state so the next scheduler tick tries the post again.
   */
  router.post('/:postType/:id/schedule-retry', requireAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const row = await execGet(
      db
        .select({ id: posts.id, authorId: posts.authorId })
        .from(posts)
        .where(and(eq(posts.id, String(req.params.id)), eq(posts.postTypeSlug, String(req.params.postType))))
    );
    if (!row || !canMutatePost(req, row.authorId)) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Content item not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    await clearScheduleFailure(db, row.id);
    res.status(200).json({ success: true, data: { retrying: true }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET/PUT/DELETE /api/v1/content/:postType/:id/expiry
   * End date: at that time a published post becomes draft or archived (scheduler sweep, survives downtime).
   */
  const expiryRoute = async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });
    const row = await execGet(
      db
        .select({ id: posts.id, authorId: posts.authorId })
        .from(posts)
        .where(and(eq(posts.id, String(req.params.id)), eq(posts.postTypeSlug, String(req.params.postType))))
    );
    if (!row || !canMutatePost(req, row.authorId)) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Content item not found.', httpStatus: 404 },
        meta: meta(),
      });
      return;
    }
    if (req.method === 'PUT') {
      const parsed = z.object({ at: z.string().datetime(), action: z.enum(['draft', 'archived']).default('draft') }).safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Give an end date (ISO time) and an action: draft or archived.', httpStatus: 400 },
          meta: meta(),
        });
        return;
      }
      if (Date.parse(parsed.data.at) <= Date.now()) {
        res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose an end date in the future.', httpStatus: 400 }, meta: meta() });
        return;
      }
      await setPostExpiry(db, row.id, { at: new Date(parsed.data.at).toISOString(), action: parsed.data.action });
    } else if (req.method === 'DELETE') {
      await clearPostExpiry(db, row.id);
    }
    res.status(200).json({ success: true, data: { expiry: await getPostExpiry(db, row.id) }, meta: meta() });
  };
  router.get('/:postType/:id/expiry', requireAuth(), expiryRoute);
  router.put('/:postType/:id/expiry', requireAuth(), expiryRoute);
  router.delete('/:postType/:id/expiry', requireAuth(), expiryRoute);


  // --- Content lifecycle (tasks 57/60/70/71): autosave, edit lock,
  // scheduled change, editorial assignment and review comments. Same access
  // rule as editing the post (posts:update + canMutatePost); state lives in
  // content-lifecycle.ts.
  const loadEditable = async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const row = await execGet(
      db.select().from(posts)
        .where(and(eq(posts.id, String(req.params.id)), eq(posts.postTypeSlug, String(req.params.postType))))
    );
    if (!row || !canMutatePost(req, row.authorId)) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Content item not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return null;
    }
    return { db, row };
  };
  const lifecycleMeta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });
  const badRequest = (res: Response, message: string) => {
    res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message, httpStatus: 400 }, meta: lifecycleMeta() });
  };
  const blocksOk = (res: Response, blocks: Array<Record<string, unknown>> | undefined): boolean => {
    if (blocks === undefined) return true;
    const check = validateContentBlocks(blocks);
    if (check.valid) return true;
    res.status(check.tooLarge ? 413 : 400).json({
      success: false,
      error: { code: check.tooLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_BLOCKS', message: check.message, httpStatus: check.tooLarge ? 413 : 400 },
      meta: lifecycleMeta(),
    });
    return false;
  };

  const AutosaveSchema = z.object({
    title: z.string().trim().max(250).optional(),
    excerpt: z.string().trim().max(500).optional().nullable(),
    seoTitle: z.string().trim().max(160).optional().nullable(),
    seoDescription: z.string().trim().max(320).optional().nullable(),
    contentBlocks: z.array(z.record(z.string(), z.unknown())).optional(),
    customFields: z.record(z.string(), z.unknown()).optional(),
    termIds: z.array(z.string().max(64)).max(200).optional(),
    baseUpdatedAt: z.string().max(64).optional(),
  });
  router.put('/:postType/:id/autosave', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const parsed = AutosaveSchema.safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(res, 'Invalid autosave payload.');
    if (!blocksOk(res, parsed.data.contentBlocks)) return;
    const autosave = await saveAutosave(found.db, found.row.id, req.userSession!.user.id, parsed.data);
    res.status(200).json({
      success: true,
      data: { autosave: { ...autosave, stale: Boolean(autosave.baseUpdatedAt && autosave.baseUpdatedAt !== found.row.updatedAt) } },
      meta: lifecycleMeta(),
    });
  });
  router.get('/:postType/:id/autosave', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const autosave = await getAutosave(found.db, found.row.id, req.userSession!.user.id);
    res.status(200).json({
      success: true,
      data: { autosave: autosave ? { ...autosave, stale: Boolean(autosave.baseUpdatedAt && autosave.baseUpdatedAt !== found.row.updatedAt) } : null },
      meta: lifecycleMeta(),
    });
  });
  router.delete('/:postType/:id/autosave', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    await clearAutosave(found.db, found.row.id, req.userSession!.user.id);
    res.status(200).json({ success: true, data: { autosave: null }, meta: lifecycleMeta() });
  });

  router.post('/:postType/:id/lock', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const user = req.userSession!.user;
    const { held, lock } = await acquirePostLock(found.db, found.row.id, { id: user.id, displayName: user.displayName });
    if (!held) {
      res.status(409).json({
        success: false,
        error: { code: 'POST_LOCKED', message: `${lock.displayName} is editing this right now.`, httpStatus: 409, details: { lock: { ...lock, mine: false } } },
        data: { lock: { ...lock, mine: false } },
        meta: lifecycleMeta(),
      });
      return;
    }
    res.status(200).json({ success: true, data: { lock: { ...lock, mine: true } }, meta: lifecycleMeta() });
  });
  router.get('/:postType/:id/lock', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const lock = await getPostLock(found.db, found.row.id);
    res.status(200).json({
      success: true,
      data: { lock: lock ? { ...lock, mine: lock.userId === req.userSession!.user.id } : null },
      meta: lifecycleMeta(),
    });
  });
  router.delete('/:postType/:id/lock', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const released = await releasePostLock(found.db, found.row.id, req.userSession!.user.id);
    if (!released) {
      const lock = await getPostLock(found.db, found.row.id);
      res.status(409).json({
        success: false,
        error: { code: 'POST_LOCKED', message: 'Someone else holds the edit lock.', httpStatus: 409, details: { lock } },
        data: { lock: lock ? { ...lock, mine: false } : null },
        meta: lifecycleMeta(),
      });
      return;
    }
    res.status(200).json({ success: true, data: { lock: null }, meta: lifecycleMeta() });
  });

  const ScheduledChangeSchema = z.object({
    at: z.string().datetime(),
    title: z.string().trim().min(1).max(250).optional(),
    excerpt: z.string().trim().max(500).optional().nullable(),
    seoTitle: z.string().trim().max(160).optional().nullable(),
    seoDescription: z.string().trim().max(320).optional().nullable(),
    ogImage: z.string().trim().max(500).optional().nullable(),
    contentBlocks: z.array(z.record(z.string(), z.unknown())).optional(),
  });
  // A scheduled change edits the live page later, so planning or cancelling
  // one needs the same publish rights as editing it now (canSavePostStatus):
  // a contributor refused a direct edit must not get it via the scheduler.
  const mayScheduleChange = (req: Request, res: Response, status: string): boolean => {
    if (canSavePostStatus(req.userSession!.user, status)) return true;
    res.status(403).json({
      success: false,
      error: { code: 'AUTH_FORBIDDEN', message: 'Your role cannot change published content; ask an editor.', httpStatus: 403 },
      meta: lifecycleMeta(),
    });
    return false;
  };
  router.put('/:postType/:id/scheduled-change', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    if (!mayScheduleChange(req, res, found.row.status)) return;
    const parsed = ScheduledChangeSchema.safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(res, 'Give a date and time (ISO) and the fields to change then.');
    if (Date.parse(parsed.data.at) <= Date.now()) return badRequest(res, 'Choose a date and time in the future.');
    const { at: _at, ...fields } = parsed.data;
    if (Object.keys(fields).length === 0) return badRequest(res, 'Choose at least one field to change then.');
    if (!blocksOk(res, parsed.data.contentBlocks)) return;
    if (parsed.data.contentBlocks !== undefined) {
      const layoutViolation = await layoutLockViolation(found.db, req.userSession!.user.roleId, found.row.contentBlocks, parsed.data.contentBlocks);
      if (layoutViolation) {
        res.status(403).json({ success: false, error: { code: 'LAYOUT_LOCKED', message: layoutViolation, httpStatus: 403 }, meta: lifecycleMeta() });
        return;
      }
    }
    const change = {
      ...parsed.data,
      at: new Date(parsed.data.at).toISOString(),
      requestedBy: req.userSession!.user.id,
      createdAt: new Date().toISOString(),
    };
    await setScheduledChange(found.db, found.row.id, change);
    res.status(200).json({ success: true, data: { scheduledChange: change }, meta: lifecycleMeta() });
  });
  router.get('/:postType/:id/scheduled-change', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    res.status(200).json({ success: true, data: { scheduledChange: await getScheduledChange(found.db, found.row.id) }, meta: lifecycleMeta() });
  });
  router.delete('/:postType/:id/scheduled-change', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    if (!mayScheduleChange(req, res, found.row.status)) return;
    await clearScheduledChange(found.db, found.row.id);
    res.status(200).json({ success: true, data: { scheduledChange: null }, meta: lifecycleMeta() });
  });

  router.put('/:postType/:id/assignment', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const parsed = z.object({
      assigneeId: z.string().min(1).max(64),
      note: z.string().trim().max(500).optional(),
      dueAt: z.string().datetime().optional().nullable(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(res, 'Choose who this is assigned to.');
    const { users, siteSettings } = schemaFor(found.db);
    const assignee = await execGet(
      found.db.select({ id: users.id, displayName: users.displayName, email: users.email, status: users.status }).from(users).where(eq(users.id, parsed.data.assigneeId))
    );
    if (!assignee) return badRequest(res, 'That person does not exist.');
    // The picker only offers active people; a direct call must not assign
    // work to a suspended account that can never sign in to do it.
    if (assignee.status !== 'active') return badRequest(res, 'That person is not an active user, so this cannot be assigned to them.');
    const assignment = {
      assigneeId: assignee.id,
      assigneeName: assignee.displayName,
      ...(parsed.data.note ? { note: parsed.data.note } : {}),
      dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt).toISOString() : null,
      assignedBy: req.userSession!.user.id,
      assignedAt: new Date().toISOString(),
    };
    const previous = await getAssignment(found.db, found.row.id);
    await setAssignment(found.db, found.row.id, assignment);
    const siteName = (await execGet(
      found.db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'site_title'))
    ).catch(() => undefined))?.value;
    const notification = notifyAssignee({
      previous,
      next: assignment,
      actor: { id: req.userSession!.user.id, displayName: req.userSession!.user.displayName },
      assignee,
      post: { id: found.row.id, title: found.row.title, postTypeSlug: found.row.postTypeSlug },
      siteName,
    });
    res.status(200).json({ success: true, data: { assignment, notification }, meta: lifecycleMeta() });
  });
  // Who can be assigned: active people, name only (never email), for the
  // editor picker. Same edit-access rule as the assignment itself, so a
  // contributor without users:manage can still assign their own post.
  router.get('/:postType/:id/assignment/candidates', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const { users } = schemaFor(found.db);
    const items = await execAll(
      found.db.select({ id: users.id, displayName: users.displayName }).from(users)
        .where(eq(users.status, 'active')).orderBy(asc(users.displayName)).limit(100)
    );
    res.status(200).json({ success: true, data: { items }, meta: lifecycleMeta() });
  });
  router.get('/:postType/:id/assignment', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    res.status(200).json({ success: true, data: { assignment: await getAssignment(found.db, found.row.id) }, meta: lifecycleMeta() });
  });
  router.delete('/:postType/:id/assignment', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    await clearAssignment(found.db, found.row.id);
    res.status(200).json({ success: true, data: { assignment: null }, meta: lifecycleMeta() });
  });

  router.post('/:postType/:id/review-comments', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const parsed = z.object({
      body: z.string().trim().min(1).max(2000),
      parentId: z.string().trim().min(1).max(64).nullish(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(res, 'Write a comment (up to 2000 characters).');
    if (parsed.data.parentId) {
      const parent = (await listReviewComments(found.db, found.row.id)).find((c) => c.id === parsed.data.parentId);
      if (!parent || parent.parentId) return badRequest(res, 'Reply to a top-level review comment on this post.');
    }
    const user = req.userSession!.user;
    const comment = await addReviewComment(found.db, found.row.id, { id: user.id, displayName: user.displayName }, parsed.data.body, parsed.data.parentId ?? null);
    if (!comment) return badRequest(res, 'This post already has the maximum number of review comments.');
    // Tell the author and the assignee (never the writer) in the background;
    // the answer says whether mail was queued so the editor can word it.
    const notification = await notifyReviewComment(
      found.db,
      { id: found.row.id, title: found.row.title, authorId: found.row.authorId, postTypeSlug: found.row.postTypeSlug },
      { id: user.id, displayName: user.displayName, email: user.email },
      parsed.data.body
    ).catch(() => 'not-configured' as const);
    res.status(201).json({ success: true, data: { comment, notification }, meta: lifecycleMeta() });
  });
  router.get('/:postType/:id/review-comments', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    res.status(200).json({ success: true, data: { items: await listReviewComments(found.db, found.row.id) }, meta: lifecycleMeta() });
  });
  router.patch('/:postType/:id/review-comments/:commentId', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const parsed = z.object({
      body: z.string().trim().min(1).max(2000).optional(),
      resolved: z.boolean().optional(),
    }).refine((p) => p.body !== undefined || p.resolved !== undefined).safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(res, 'Edit the comment words and/or say whether it is resolved.');
    const comment = await patchReviewComment(found.db, found.row.id, String(req.params.commentId), parsed.data, req.userSession!.user.id);
    if (comment === 'forbidden') {
      res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: 'Only the author can edit a review comment.', httpStatus: 403 }, meta: lifecycleMeta() });
      return;
    }
    if (!comment) {
      res.status(404).json({ success: false, error: { code: 'COMMENT_NOT_FOUND', message: 'Review comment not found.', httpStatus: 404 }, meta: lifecycleMeta() });
      return;
    }
    res.status(200).json({ success: true, data: { comment }, meta: lifecycleMeta() });
  });

  router.delete('/:postType/:id/review-comments/:commentId', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const found = await loadEditable(req, res);
    if (!found) return;
    const user = req.userSession!.user;
    const commentId = String(req.params.commentId);
    const result = await deleteReviewComment(found.db, found.row.id, commentId, {
      id: user.id,
      canEditOthers: user.roleId === 'super-admin' || user.permissions.includes('posts:edit-others'),
    });
    if (result === 'not-found') {
      res.status(404).json({ success: false, error: { code: 'COMMENT_NOT_FOUND', message: 'Review comment not found.', httpStatus: 404 }, meta: lifecycleMeta() });
      return;
    }
    if (result === 'forbidden') {
      res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: 'Only the person who wrote this review comment, or someone who may edit other people\'s posts, can delete it.', httpStatus: 403 }, meta: lifecycleMeta() });
      return;
    }
    res.status(200).json({ success: true, data: { deletedId: commentId }, meta: lifecycleMeta() });
  });

  router.get('/:postType/:id/revisions', requirePermission('posts:update'), async (req: Request, res: Response) => {
    // Revision snapshots are private working copies: never indexed, never stored by a cache.
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'private, no-store');
    const postTypeSlug = String(req.params.postType);
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);

    const existing = await execGet(
      db
        .select({ id: posts.id, authorId: posts.authorId })
        .from(posts)
        .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
    );

    if (!existing) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (!canMutatePost(req, existing.authorId)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'You can only edit your own content.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
    const total = await countPostRevisions(db, id);
    const items = await listPostRevisions(db, id, { limit, offset: (page - 1) * limit });
    setPaginationLinks(req, res, { page, totalPages: Math.max(1, Math.ceil(total / limit)) });
    res.status(200).json({
      success: true,
      data: { items },
      meta: {
        timestamp: new Date().toISOString(),
        version: API_VERSION,
        pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  });

  /**
   * POST /api/v1/content/:postType/:id/revisions/prune { keep }
   * Deletes all but the newest `keep` revisions of one post.
   */
  router.post('/:postType/:id/revisions/prune', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const id = String(req.params.id);
    const parsed = z.object({ keep: z.number().int().min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'keep must be a whole number from 1 to 500.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const existing = await execGet(db.select({ id: posts.id, authorId: posts.authorId }).from(posts).where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug))));
    if (!existing) {
      res.status(404).json({ success: false, error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    if (!canMutatePost(req, existing.authorId)) {
      res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: 'You can only edit your own content.', httpStatus: 403 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const deleted = await pruneOldRevisions(db, id, parsed.data.keep);
    const kept = await countPostRevisions(db, id);
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'content.revisions_pruned', targetType: postTypeSlug, targetId: id, details: { keep: parsed.data.keep, deleted } });
    res.status(200).json({ success: true, data: { kept, deleted }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/content/:postType/:id/revisions/:a/compare/:b
   * Block-by-block comparison of two revisions. `b` may be `current` for the live post.
   */
  router.get('/:postType/:id/revisions/:a/compare/:b', requirePermission('posts:update'), async (req: Request, res: Response) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'private, no-store');
    const postTypeSlug = String(req.params.postType);
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    const existing = await execGet(
      db.select().from(posts).where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
    );
    if (!existing) {
      res.status(404).json({ success: false, error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 }, meta });
      return;
    }
    if (!canMutatePost(req, existing.authorId)) {
      res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: 'You can only edit your own content.', httpStatus: 403 }, meta });
      return;
    }
    type Side = { title: string; blocks: Array<Record<string, unknown>>; fields: Record<string, unknown> };
    const currentFields: Record<string, unknown> = {
      excerpt: existing.excerpt, slug: existing.slug, seoTitle: existing.seoTitle,
      seoDescription: existing.seoDescription, ogImage: existing.ogImage, isSticky: Boolean(existing.isSticky),
    };
    const load = async (ref: string): Promise<Side | null> => {
      if (ref === 'current') {
        return { title: existing.title, blocks: JSON.parse(existing.contentBlocks) as Array<Record<string, unknown>>, fields: currentFields };
      }
      const rev = await getPostRevision(db, id, ref);
      if (!rev) return null;
      const parsed = parseRevisionContent(rev.contentBlocks);
      const snap = parsed.snapshot;
      return {
        title: rev.title,
        blocks: parsed.blocks,
        fields: snap
          ? { excerpt: snap.excerpt, slug: snap.slug, seoTitle: snap.seoTitle, seoDescription: snap.seoDescription, ogImage: snap.ogImage, isSticky: snap.isSticky }
          : {},
      };
    };
    const [left, right] = [await load(String(req.params.a)), await load(String(req.params.b))];
    if (!left || !right) {
      res.status(404).json({ success: false, error: { code: 'REVISION_NOT_FOUND', message: 'Revision not found.', httpStatus: 404 }, meta });
      return;
    }
    const blocks = diffBlocks(left.blocks, right.blocks);
    // Field changes only where both sides know the field (old revisions do not).
    const fieldChanges = Object.keys(left.fields)
      .filter((field) => field in right.fields && JSON.stringify(left.fields[field] ?? null) !== JSON.stringify(right.fields[field] ?? null))
      .map((field) => ({ field, before: left.fields[field] ?? null, after: right.fields[field] ?? null }));
    res.status(200).json({
      success: true,
      data: {
        titleChanged: left.title !== right.title,
        before: { title: left.title },
        after: { title: right.title },
        blocks,
        fieldChanges,
        changedCount: blocks.filter((x) => x.status !== 'unchanged').length + fieldChanges.length,
      },
      meta,
    });
  });

  /**
   * DELETE /api/v1/content/:postType/:id/revisions/:revisionId
   * Removes one archived revision for good; the post itself is untouched.
   */
  router.delete(
    '/:postType/:id/revisions/:revisionId',
    requirePermission('posts:update'),
    async (req: Request, res: Response) => {
      const postTypeSlug = String(req.params.postType);
      const id = String(req.params.id);
      const revisionId = String(req.params.revisionId);
      const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
      const { db } = getDatabase(getDbPath());
      const { posts, postRevisions } = schemaFor(db);
      const existing = await execGet(
        db.select({ id: posts.id, authorId: posts.authorId, status: posts.status })
          .from(posts)
          .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
      );
      if (!existing) {
        res.status(404).json({ success: false, error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 }, meta });
        return;
      }
      if (!canMutatePost(req, existing.authorId) || !canSavePostStatus(req.userSession!.user, existing.status)) {
        res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: 'You can only delete revisions on your own content.', httpStatus: 403 }, meta });
        return;
      }
      const revision = await getPostRevision(db, id, revisionId);
      if (!revision) {
        res.status(404).json({ success: false, error: { code: 'REVISION_NOT_FOUND', message: 'Revision not found.', httpStatus: 404 }, meta });
        return;
      }
      await execRun(db.delete(postRevisions).where(and(eq(postRevisions.id, revisionId), eq(postRevisions.postId, id))));
      await recordAudit(db, { actorId: req.userSession!.user.id, action: 'content.revision_deleted', targetType: postTypeSlug, targetId: id, details: { revisionId } });
      res.status(200).json({ success: true, data: { deletedId: revisionId }, meta });
    }
  );

  /**
   * POST /api/v1/content/:postType/:id/revisions/:revisionId/restore
   * Restores a post's title and contentBlocks from an archived revision.
   */
  router.post(
    '/:postType/:id/revisions/:revisionId/restore',
    requirePermission('posts:update'),
    async (req: Request, res: Response) => {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'private, no-store');
      const postTypeSlug = String(req.params.postType);
      const id = String(req.params.id);
      const revisionId = String(req.params.revisionId);
      const { db } = getDatabase(getDbPath());
      const { posts } = schemaFor(db);

      const existing = await execGet(
        db
          .select()
          .from(posts)
          .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
      );

      if (!existing) {
        res.status(404).json({
          success: false,
          error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      if (!canMutatePost(req, existing.authorId)) {
        res.status(403).json({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: 'You can only restore revisions on your own content.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      if (!canSavePostStatus(req.userSession!.user, existing.status)) {
        res.status(403).json({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: 'Your role cannot change published content; ask an editor.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const beforeRestorePaths = existing.status === 'published' ? ((await postCachePathsFor(db, id)) ?? []) : [];
      const revision = await getPostRevision(db, id, revisionId);
      if (!revision) {
        res.status(404).json({
          success: false,
          error: { code: 'REVISION_NOT_FOUND', message: 'Revision not found.', httpStatus: 404 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const parsed = parseRevisionContent(revision.contentBlocks);
      const snap = parsed.snapshot;
      const restoredBlocksJson = JSON.stringify(parsed.blocks);
      // A snapshot slug another post has taken since stays as it is.
      let restoreSlug = existing.slug;
      if (snap && snap.slug !== existing.slug) {
        const taken = await execGet(
          db.select({ id: posts.id }).from(posts)
            .where(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.slug, snap.slug)))
        );
        if (!taken || taken.id === id) restoreSlug = snap.slug;
      }
      const { postTerms, postCustomFields, terms, mediaAssets } = schemaFor(db);
      // A snapshot may name a featured image or parent that is gone (or now
      // forms a cycle); those parts restore as empty, never as a 500/dangle.
      let restoreFeatured: string | null = snap?.featuredImageId ?? null;
      if (restoreFeatured) {
        const image = await execGet(db.select({ id: mediaAssets.id, deletedAt: mediaAssets.deletedAt }).from(mediaAssets).where(eq(mediaAssets.id, restoreFeatured)));
        if (!image || image.deletedAt) restoreFeatured = null;
      }
      let restoreParent: string | null = snap && snap.parentId !== id ? snap.parentId : null;
      if (restoreParent) {
        const bad = await checkPostReferences(db, postTypeSlug, { parentId: restoreParent }, id);
        if (bad) restoreParent = null;
      }
      const cpt = await getPostTypeBySlug(db, postTypeSlug);
      await execTransaction(db, async (tx) => {
        // A snapshot may point at a featured image since deleted/trashed (FK 500)
        // or a parent since deleted, moved to another type, or now forming a cycle.
        // Like terms/custom fields, a reference that no longer holds is dropped, not
        // an error. Checked inside the transaction, so a delete racing the restore
        // cannot turn the check stale before the write lands.
        let restoreFeatured: string | null = null;
        let restoreParent: string | null = null;
        if (snap?.featuredImageId) {
          const image = await execGet(
            tx.select({ id: mediaAssets.id }).from(mediaAssets)
              .where(and(eq(mediaAssets.id, snap.featuredImageId), isNull(mediaAssets.deletedAt)))
          );
          restoreFeatured = image ? snap.featuredImageId : null;
        }
        if (snap?.parentId && snap.parentId !== id) {
          const refusal = await checkPostReferences(tx as unknown as typeof db, postTypeSlug, { parentId: snap.parentId }, id);
          restoreParent = refusal ? null : snap.parentId;
        }
        await archivePostRevision(tx as unknown as typeof db, {
          postId: id,
          authorId: req.userSession!.user.id,
          title: existing.title,
          contentBlocksJson: existing.contentBlocks,
        });
        const values: Partial<typeof posts.$inferInsert> = {
          title: revision.title,
          contentBlocks: restoredBlocksJson,
          updatedAt: nowIso,
        };
        if (snap) {
          values.excerpt = snap.excerpt;
          values.slug = restoreSlug;
          values.featuredImageId = restoreFeatured;
          values.isSticky = snap.isSticky;
          values.seoTitle = snap.seoTitle;
          values.seoDescription = snap.seoDescription;
          values.ogImage = snap.ogImage;
          values.parentId = restoreParent;
          values.locale = snap.locale;
          // Never restore password visibility without a stored password.
          if (snap.visibility !== 'password' || existing.postPasswordHash) {
            values.visibility = snap.visibility as typeof existing.visibility;
          }
        }
        await execRun(tx.update(posts).set(values).where(eq(posts.id, id)));
        if (snap) {
          // Terms/custom fields that no longer exist are skipped, not errors.
          await execRun(tx.delete(postTerms).where(eq(postTerms.postId, id)));
          for (const termId of snap.termIds) {
            const term = await execGet(tx.select({ id: terms.id }).from(terms).where(eq(terms.id, termId)));
            if (term) await execRun(tx.insert(postTerms).values({ postId: id, termId }).onConflictDoNothing());
          }
          const knownFields = new Set((cpt?.fields ?? []).map((f) => f.id));
          await execRun(tx.delete(postCustomFields).where(eq(postCustomFields.postId, id)));
          for (const field of snap.customFields) {
            if (!knownFields.has(field.fieldDefinitionId)) continue;
            await execRun(tx.insert(postCustomFields).values({
              postId: id,
              fieldDefinitionId: field.fieldDefinitionId,
              fieldValue: field.fieldValue,
            }).onConflictDoNothing());
          }
        }
      });
      if (restoreSlug !== existing.slug) {
        await redirectOnSlugChange(db, {
          postTypeSlug,
          oldSlug: existing.slug,
          newSlug: restoreSlug,
          wasPublic: existing.status === 'published' && existing.visibility === 'public',
        }).catch(() => false);
      }

      // The public page and search must show the restored text, like a normal save (scan B14).
      const searchConnection = getDatabase(getDbPath());
      if (searchConnection.dialect === 'sqlite') syncPostToFts(searchConnection.sqlite!, {
        id,
        postTypeSlug,
        slug: restoreSlug,
        title: revision.title,
        excerpt: snap ? snap.excerpt : existing.excerpt,
        contentBlocks: restoredBlocksJson,
        status: existing.status,
        visibility: existing.visibility,
      });
      if (existing.status === 'published') await invalidatePostEdit(db, id, beforeRestorePaths);

      res.status(200).json({
        success: true,
        data: {
          restoredFrom: revisionId,
          title: revision.title,
          contentBlocks: parsed.blocks,
          snapshot: snap,
        },
        meta: { timestamp: nowIso, version: API_VERSION },
      });
    }
  );

  /**
   * POST /api/v1/content/:postType/bulk  { action, ids[] }
   * Each id is checked and applied on its own; one forbidden or invalid item never blocks the rest.
   */
  /**
   * POST /api/v1/content/:postType/reorder
   * Manual (drag) order: renumber the listed items 10, 20, 30, ... inside
   * one parent group. Every id must be in that group and movable by the
   * caller, or nothing changes. updatedAt is left alone on purpose, so a
   * reorder never makes an open editor look stale.
   */
  router.post('/:postType/reorder', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const parsed = z.object({
      ids: z.array(z.string().min(1).max(64)).min(1).max(500),
      parentId: z.string().min(1).max(64).nullable().optional(),
    }).safeParse(req.body);
    if (!parsed.success || new Set(parsed.data.ids).size !== parsed.data.ids.length) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send ids once each, between 1 and 500 of them.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const conn = getDatabase(getDbPath());
    const cpt = await getPostTypeBySlug(conn.db, postTypeSlug);
    if (!cpt) {
      res.status(404).json({ success: false, error: { code: 'POST_TYPE_NOT_FOUND', message: `Post type '${postTypeSlug}' does not exist.`, httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const user = req.userSession!.user;
    const result = await reorderInGroup(conn, {
      table: 'posts', scopeColumn: 'post_type_slug', scopeValue: postTypeSlug,
      parentId: parsed.data.parentId ?? null,
      mayMove: (row) => canMutatePostRule(user, String(row.author_id)),
    }, parsed.data.ids);
    if (!result.ok) {
      res.status(422).json({ success: false, error: { code: result.code, message: result.message, httpStatus: 422 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    publicRouteCache.invalidateAll();
    res.status(200).json({ success: true, data: { items: result.items }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.post('/:postType/bulk', requireAuth(), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const parsed = BulkSchema.safeParse(req.body);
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
    const user = req.userSession!.user;
    const needed = action === 'delete' || action === 'trash' ? 'posts:delete' : action === 'author' ? 'posts:edit-others' : action === 'duplicate' ? 'posts:create' : 'posts:update';
    if (!can(user, needed)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'Your role cannot do this.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const { posts, postTerms, terms, users, mediaAssets } = schemaFor(db);
    // The new author / terms must exist before anything changes.
    const bulkBad = async (): Promise<string | null> => {
      if (action === 'author') {
        if (!parsed.data.authorId) return 'authorId is required for the author action.';
        const found = await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, parsed.data.authorId)));
        return found ? null : 'That author does not exist.';
      }
      if (action === 'set-parent') {
        if (parsed.data.parentId === undefined) return 'parentId is required for the set-parent action (null clears it).';
        if (!parsed.data.parentId) return null;
        const found = await execGet(db.select({ id: posts.id }).from(posts).where(and(eq(posts.id, parsed.data.parentId), eq(posts.postTypeSlug, postTypeSlug))));
        return found ? null : 'That parent does not exist in this post type.';
      }
      if (action === 'set-featured-image') {
        if (parsed.data.featuredImageId === undefined) return 'featuredImageId is required for the set-featured-image action (null clears it).';
        if (!parsed.data.featuredImageId) return null;
        const found = await execGet(db.select({ id: mediaAssets.id, deletedAt: mediaAssets.deletedAt }).from(mediaAssets).where(eq(mediaAssets.id, parsed.data.featuredImageId)));
        if (!found) return 'That featured image does not exist.';
        return found.deletedAt ? 'That featured image is in the media trash.' : null;
      }
      if (action === 'schedule') {
        if (!parsed.data.publishedAt) return 'publishedAt is required for the schedule action.';
        const when = Date.parse(parsed.data.publishedAt);
        if (Number.isNaN(when)) return 'publishedAt must be a valid date and time.';
        return when > Date.now() ? null : 'publishedAt must be in the future to schedule.';
      }
      if (action === 'set-locale') {
        if (!parsed.data.locale) return 'locale is required for the set-locale action.';
        return LOCALE_CODE_RE.test(parsed.data.locale) ? null : 'Invalid locale code.';
      }
      if (action === 'embeds') {
        return 'embedsClickToLoad' in (req.body ?? {}) ? null : 'embedsClickToLoad is required for the embeds action (null follows the site setting).';
      }
      if (action === 'visibility') {
        return parsed.data.visibility && parsed.data.visibility !== 'password' ? null : 'visibility must be public or members for the visibility action.';
      }
      if (action === 'add-terms' || action === 'remove-terms' || action === 'set-terms') {
        if (action === 'set-terms' && !parsed.data.termIds) return 'termIds is required for term actions.';
        if (action !== 'set-terms' && !parsed.data.termIds?.length) return 'termIds is required for term actions.';
        const found = parsed.data.termIds!.length ? await execAll(db.select({ id: terms.id }).from(terms).where(inArray(terms.id, parsed.data.termIds!))) : [];
        return found.length === new Set(parsed.data.termIds).size ? null : 'One of those terms does not exist.';
      }
      return null;
    };
    const bulkProblem = await bulkBad();
    if (bulkProblem) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: bulkProblem, httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const target: Record<string, string> = { publish: 'published', unpublish: 'draft', pending: 'pending', private: 'private', trash: 'trash', restore: 'draft', archive: 'archived', unarchive: 'draft' };
    const results: Array<{ id: string; ok: boolean; error?: string; newId?: string }> = [];
    for (const id of ids) {
      try {
        const row = await execGet(
          db.select({ id: posts.id, authorId: posts.authorId, status: posts.status, publishedAt: posts.publishedAt, parentId: posts.parentId, featuredImageId: posts.featuredImageId, visibility: posts.visibility, title: posts.title, contentBlocks: posts.contentBlocks })
            .from(posts)
            .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
        );
        if (!row) { results.push({ id, ok: false, error: 'Not found.' }); continue; }
        if (!canMutatePost(req, row.authorId)) { results.push({ id, ok: false, error: 'You can only change your own content.' }); continue; }
        if (action === 'delete') {
          if (row.status !== 'trash') { results.push({ id, ok: false, error: 'Move to trash first.' }); continue; }
          if (!canSavePostStatus(user, row.status)) { results.push({ id, ok: false, error: 'Your role cannot delete this.' }); continue; }
          await pluginEngine.hooks.emit('before_delete_post', { postId: id, postTypeSlug });
          await execRun(db.update(posts).set({ parentId: row.parentId }).where(eq(posts.parentId, id)));
          await execRun(db.delete(posts).where(eq(posts.id, id)));
          await clearPostLifecycle(db, id).catch(() => undefined);
          await clearPostExpiry(db, id).catch(() => undefined);
          await clearScheduleFailure(db, id).catch(() => undefined);
          const conn = getDatabase(getDbPath());
          if (conn.dialect === 'sqlite') deletePostFromFts(conn.sqlite!, id);
          void pluginEngine.hooks.emit('deleted_post', { postId: id, postTypeSlug });
          results.push({ id, ok: true });
          continue;
        }
        if (action === 'set-parent' || action === 'set-featured-image') {
          if (row.status === 'trash') { results.push({ id, ok: false, error: 'Restore it from the trash first.' }); continue; }
          if (!canSavePostStatus(user, row.status)) { results.push({ id, ok: false, error: 'Your role cannot do this.' }); continue; }
          const nowIso = new Date().toISOString();
          let changed = false;
          if (action === 'set-parent') {
            const nextParent = parsed.data.parentId ?? null;
            if (nextParent === id) { results.push({ id, ok: false, error: 'A post cannot be its own parent.' }); continue; }
            // Walk the new parent's ancestors: meeting this post would make a cycle.
            let cursor: string | null = nextParent;
            let cycle = false;
            for (let depth = 0; cursor && depth < 50; depth++) {
              if (cursor === id) { cycle = true; break; }
              const up = await execGet(db.select({ parentId: posts.parentId }).from(posts).where(eq(posts.id, cursor)));
              cursor = up?.parentId ?? null;
            }
            if (cycle || cursor) { results.push({ id, ok: false, error: 'A post cannot be its own ancestor.' }); continue; }
            changed = (row.parentId ?? null) !== nextParent;
            if (changed) await execRun(db.update(posts).set({ parentId: nextParent, updatedAt: nowIso }).where(eq(posts.id, id)));
          } else {
            const nextImage = parsed.data.featuredImageId ?? null;
            changed = (row.featuredImageId ?? null) !== nextImage;
            if (changed) await execRun(db.update(posts).set({ featuredImageId: nextImage, updatedAt: nowIso }).where(eq(posts.id, id)));
          }
          if (changed) void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug, status: row.status, isNew: false, actorId: user.id, source: 'rest' });
          results.push({ id, ok: true });
          continue;
        }
        if (action === 'stick' || action === 'unstick') {
          if (row.status === 'trash') { results.push({ id, ok: false, error: 'Restore it from the trash first.' }); continue; }
          if (!canSavePostStatus(user, row.status)) { results.push({ id, ok: false, error: 'Your role cannot do this.' }); continue; }
          await execRun(db.update(posts).set({ isSticky: action === 'stick', updatedAt: new Date().toISOString() }).where(eq(posts.id, id)));
          results.push({ id, ok: true });
          continue;
        }
        if (action === 'duplicate') {
          if (row.status === 'trash') { results.push({ id, ok: false, error: 'Restore it from the trash first.' }); continue; }
          const { postCustomFields } = schemaFor(db);
          const src = await execGet(db.select().from(posts).where(eq(posts.id, id)));
          if (!src) { results.push({ id, ok: false, error: 'Not found.' }); continue; }
          const newId = randomUUID();
          const nowIso = new Date().toISOString();
          const copyTitle = `${src.title.slice(0, 243)} (Copy)`;
          const featured = src.featuredImageId ? await execGet(db.select({ id: mediaAssets.id, deletedAt: mediaAssets.deletedAt }).from(mediaAssets).where(eq(mediaAssets.id, src.featuredImageId))) : null;
          const slug = `${src.slug}-copy-${newId.slice(0, 6)}`;
          const top = await execGet(db.select({ top: sql<number>`max(${posts.menuOrder})` }).from(posts)
            .where(and(eq(posts.postTypeSlug, postTypeSlug), src.parentId ? eq(posts.parentId, src.parentId) : isNull(posts.parentId))));
          const termRows = await execAll(db.select().from(postTerms).where(eq(postTerms.postId, id)));
          const fieldRows = await execAll(db.select().from(postCustomFields).where(eq(postCustomFields.postId, id)));
          const { execTransaction } = await import('../db/async-adapter.js');
          await execTransaction(db, async (tx) => {
            await execRun(tx.insert(posts).values({
              ...src, id: newId, wpId: null, title: copyTitle, slug, status: 'draft', publishedAt: null,
              postPasswordHash: null, visibility: src.visibility === 'password' ? 'members' : src.visibility,
              isSticky: false, featuredImageId: featured && !featured.deletedAt ? src.featuredImageId : null,
              authorId: user.id, translationGroupId: null,
              menuOrder: appendMenuOrder(top?.top === null || top?.top === undefined ? null : Number(top.top)),
              createdAt: nowIso, updatedAt: nowIso,
            } as typeof src));
            for (const t of termRows) await execRun(tx.insert(postTerms).values({ postId: newId, termId: t.termId }));
            for (const f of fieldRows) await execRun(tx.insert(postCustomFields).values({ postId: newId, fieldDefinitionId: f.fieldDefinitionId, fieldValue: f.fieldValue }));
          });
          if (!(await getCommentsOpen(db, id))) await setCommentsOpen(db, newId, false);
          const conn = getDatabase(getDbPath());
          if (conn.dialect === 'sqlite') await ftsSyncById(conn, posts, newId);
          void pluginEngine.hooks.emit('save_post', { postId: newId, postTypeSlug, title: copyTitle, status: 'draft', isNew: true, actorId: user.id, source: 'rest' });
          results.push({ id, ok: true, newId });
          continue;
        }
        if (action === 'author' || action === 'add-terms' || action === 'remove-terms' || action === 'set-terms' || action === 'visibility') {
          if (row.status === 'trash') { results.push({ id, ok: false, error: 'Restore it from the trash first.' }); continue; }
          if (!canSavePostStatus(user, row.status)) { results.push({ id, ok: false, error: 'Your role cannot do this.' }); continue; }
          const nowIso = new Date().toISOString();
          let changed = false;
          if (action === 'visibility') {
            changed = row.visibility !== parsed.data.visibility!;
            // Leaving password visibility clears the stored password, like a single save.
            if (changed) await execRun(db.update(posts).set({ visibility: parsed.data.visibility!, postPasswordHash: null, updatedAt: nowIso }).where(eq(posts.id, id)));
          } else if (action === 'author') {
            changed = row.authorId !== parsed.data.authorId;
            if (changed) await execRun(db.update(posts).set({ authorId: parsed.data.authorId, updatedAt: nowIso }).where(eq(posts.id, id)));
          } else if (action === 'add-terms') {
            const have = new Set((await execAll(db.select({ termId: postTerms.termId }).from(postTerms).where(eq(postTerms.postId, id)))).map((t) => t.termId));
            for (const termId of new Set(parsed.data.termIds)) {
              if (!have.has(termId)) { await execRun(db.insert(postTerms).values({ postId: id, termId })); changed = true; }
            }
          } else if (action === 'set-terms') {
            const want = [...new Set(parsed.data.termIds!)];
            const have = (await execAll(db.select({ termId: postTerms.termId }).from(postTerms).where(eq(postTerms.postId, id)))).map((t) => t.termId);
            changed = have.length !== want.length || want.some((t) => !have.includes(t));
            if (changed) {
              await execRun(db.delete(postTerms).where(eq(postTerms.postId, id)));
              for (const termId of want) await execRun(db.insert(postTerms).values({ postId: id, termId }));
            }
          } else {
            const before = (await execAll(db.select({ termId: postTerms.termId }).from(postTerms).where(and(eq(postTerms.postId, id), inArray(postTerms.termId, parsed.data.termIds!))))).length;
            if (before > 0) {
              await execRun(db.delete(postTerms).where(and(eq(postTerms.postId, id), inArray(postTerms.termId, parsed.data.termIds!))));
              changed = true;
            }
          }
          if (changed && action !== 'author' && action !== 'visibility') await execRun(db.update(posts).set({ updatedAt: nowIso }).where(eq(posts.id, id)));
          if (changed) void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug, status: row.status, isNew: false, actorId: user.id, source: 'rest' });
          results.push({ id, ok: true });
          continue;
        }
        if (action === 'schedule' || action === 'set-locale' || action === 'embeds') {
          if (row.status === 'trash') { results.push({ id, ok: false, error: 'Restore from the trash first.' }); continue; }
          const nowIso = new Date().toISOString();
          if (action === 'schedule') {
            const denial = checkStatusChange(user, row.status, 'scheduled');
            if (denial) { results.push({ id, ok: false, error: denial.code === 'FORBIDDEN' ? 'Your role cannot do this.' : `Cannot move from ${row.status} to scheduled.` }); continue; }
            const when = new Date(parsed.data.publishedAt!).toISOString();
            await execRun(db.update(posts).set({ status: 'scheduled', publishedAt: when, updatedAt: nowIso }).where(eq(posts.id, id)));
            const conn = getDatabase(getDbPath());
            if (conn.dialect === 'sqlite') await ftsSyncById(conn, posts, id);
            void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug, status: 'scheduled', isNew: false, actorId: user.id, source: 'rest' });
          } else {
            if (!canSavePostStatus(user, row.status)) { results.push({ id, ok: false, error: 'Your role cannot do this.' }); continue; }
            const values = action === 'set-locale' ? { locale: parsed.data.locale!, updatedAt: nowIso } : { embedsClickToLoad: parsed.data.embedsClickToLoad ?? null, updatedAt: nowIso };
            await execRun(db.update(posts).set(values).where(eq(posts.id, id)));
            void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug, status: row.status, isNew: false, actorId: user.id, source: 'rest' });
          }
          results.push({ id, ok: true });
          continue;
        }
        const next = target[action]!;
        if (action === 'restore' && row.status !== 'trash') { results.push({ id, ok: false, error: 'Not in the trash.' }); continue; }
        if (action === 'archive' && row.status === 'trash') { results.push({ id, ok: false, error: 'Restore from trash before archiving.' }); continue; }
        if (action === 'unarchive' && row.status !== 'archived') { results.push({ id, ok: false, error: 'Not archived.' }); continue; }
        if (action === 'unpublish' && !['published', 'private', 'scheduled'].includes(row.status)) { results.push({ id, ok: false, error: 'Not published.' }); continue; }
        const denial = row.status === next ? null : checkStatusChange(user, row.status, next);
        if (denial) { results.push({ id, ok: false, error: denial.code === 'FORBIDDEN' ? 'Your role cannot do this.' : `Cannot move from ${row.status} to ${next}.` }); continue; }
        const nowIso = new Date().toISOString();
        const values: Record<string, unknown> = { status: next, updatedAt: nowIso };
        // Bulk publish means publish now, even for a future-dated post.
        if (next === 'published' && (!row.publishedAt || row.publishedAt > nowIso)) values.publishedAt = nowIso;
        if (row.status === 'published' && next !== 'published') {
          await archivePostRevision(db, { postId: id, authorId: user.id, title: row.title, contentBlocksJson: row.contentBlocks }).catch(() => undefined);
        }
        await execRun(db.update(posts).set(values).where(eq(posts.id, id)));
        if (next === 'trash' || next === 'draft') {
          await clearScheduledChange(db, id).catch(() => undefined);
          await clearPostExpiry(db, id).catch(() => undefined);
          await clearScheduleFailure(db, id).catch(() => undefined);
        }
        if (next !== 'scheduled') await clearScheduleFailure(db, id).catch(() => undefined);
        const conn = getDatabase(getDbPath());
        if (conn.dialect === 'sqlite') {
          if (next === 'trash') deletePostFromFts(conn.sqlite!, id);
          else await ftsSyncById(conn, posts, id);
        }
        void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug, status: next, isNew: false, actorId: user.id, source: 'rest' });
        if (row.status !== next) {
          void pluginEngine.hooks.emit('transition_post_status', { postId: id, postTypeSlug, oldStatus: row.status, newStatus: next, actorId: user.id, source: 'rest' });
        }
        results.push({ id, ok: true });
      } catch (err) {
        results.push({ id, ok: false, error: err instanceof Error ? err.message : 'Failed.' });
      }
    }
    publicRouteCache.invalidateAll();
    const okCount = results.filter((r) => r.ok).length;
    await recordAudit(db, { actorId: user.id, action: `content.bulk.${action}`, targetType: postTypeSlug, targetId: null, details: { requested: ids.length, ok: okCount, failed: ids.length - okCount, ids: ids.slice(0, 200), ...(parsed.data.authorId ? { authorId: parsed.data.authorId } : {}), ...(parsed.data.termIds ? { termIds: parsed.data.termIds } : {}), ...(parsed.data.publishedAt ? { publishedAt: parsed.data.publishedAt } : {}), ...(parsed.data.locale ? { locale: parsed.data.locale } : {}), ...(action === 'embeds' ? { embedsClickToLoad: parsed.data.embedsClickToLoad ?? null } : {}) } });
    res.status(200).json({
      success: true,
      data: { action, ok: okCount, failed: ids.length - okCount, results },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/content/:postType/:id/duplicate - a draft copy (new slug, same blocks, terms and fields).
   */
  router.post('/:postType/:id/duplicate', requirePermission('posts:create'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const { posts, postTerms, postCustomFields, mediaAssets } = schemaFor(db);
    const src = await execGet(db.select().from(posts).where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug))));
    if (!src) {
      res.status(404).json({
        success: false,
        error: { code: 'POST_NOT_FOUND', message: 'Post not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // A copy carries the whole text, so it follows the rule for reading and changing the post itself.
    if (!canMutatePost(req, src.authorId)) {
      res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You can only copy your own posts.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (src.status === 'trash') {
      res.status(409).json({
        success: false,
        error: { code: 'POST_IN_TRASH', message: 'Restore it from the trash before copying it.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const newId = randomUUID();
    const nowIso = new Date().toISOString();
    const copyTitle = `${src.title.slice(0, 243)} (Copy)`;
    const featured = src.featuredImageId ? await execGet(db.select({ id: mediaAssets.id, deletedAt: mediaAssets.deletedAt }).from(mediaAssets).where(eq(mediaAssets.id, src.featuredImageId))) : null;
    const slug = `${src.slug}-copy-${newId.slice(0, 6)}`;
    const top = await execGet(db.select({ top: sql<number>`max(${posts.menuOrder})` }).from(posts)
      .where(and(eq(posts.postTypeSlug, postTypeSlug), src.parentId ? eq(posts.parentId, src.parentId) : isNull(posts.parentId))));
    const termRows = await execAll(db.select().from(postTerms).where(eq(postTerms.postId, id)));
    const fieldRows = await execAll(db.select().from(postCustomFields).where(eq(postCustomFields.postId, id)));
    await execTransaction(db, async (tx) => {
      await execRun(
        tx.insert(posts).values({
          ...src,
          id: newId,
          wpId: null,
          title: copyTitle,
          slug,
          status: 'draft',
          publishedAt: null,
          // A copy never inherits the password (or its hash), the sticky flag, or a trashed image.
          // Password visibility without a password would be invalid, so it stays restricted as members-only.
          postPasswordHash: null,
          visibility: src.visibility === 'password' ? 'members' : src.visibility,
          isSticky: false,
          featuredImageId: featured && !featured.deletedAt ? src.featuredImageId : null,
          authorId: req.userSession!.user.id,
          translationGroupId: null,
          menuOrder: appendMenuOrder(top?.top === null || top?.top === undefined ? null : Number(top.top)),
          createdAt: nowIso,
          updatedAt: nowIso,
        } as typeof src)
      );
      for (const t of termRows) await execRun(tx.insert(postTerms).values({ postId: newId, termId: t.termId }));
      for (const f of fieldRows) await execRun(tx.insert(postCustomFields).values({ postId: newId, fieldDefinitionId: f.fieldDefinitionId, fieldValue: f.fieldValue }));
    });
    if (!(await getCommentsOpen(db, id))) await setCommentsOpen(db, newId, false);
    const conn = getDatabase(getDbPath());
    if (conn.dialect === 'sqlite') await ftsSyncById(conn, posts, newId);
    publicRouteCache.invalidateAll();
    void pluginEngine.hooks.emit('save_post', { postId: newId, postTypeSlug, title: copyTitle, status: 'draft', isNew: true, actorId: req.userSession!.user.id, source: 'rest' });
    void pluginEngine.hooks.emit('transition_post_status', { postId: newId, postTypeSlug, oldStatus: null, newStatus: 'draft', actorId: req.userSession!.user.id, source: 'rest' });
    res.status(201).json({
      success: true,
      data: { id: newId, slug, status: 'draft' },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /**
   * DELETE /api/v1/content/:postType/:id
   */
  router.delete('/:postType/:id', requirePermission('posts:delete'), async (req: Request, res: Response) => {
    const postTypeSlug = String(req.params.postType);
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);

    const existing = await execGet(
      db
        .select({ id: posts.id, authorId: posts.authorId, status: posts.status, parentId: posts.parentId, slug: posts.slug })
        .from(posts)
        .where(and(eq(posts.id, id), eq(posts.postTypeSlug, postTypeSlug)))
    );

    if (!existing) {
      res.status(404).json({
        success: false,
        error: {
          code: 'POST_NOT_FOUND',
          message: 'Post not found.',
          httpStatus: 404,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (!canMutatePost(req, existing.authorId)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'You can only delete your own content.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (!canSavePostStatus(req.userSession!.user, existing.status)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'Your role cannot delete published content; ask an editor.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const deletedCachePaths = existing.status === 'published' ? ((await postCachePathsFor(db, id)) ?? []) : [];
    // Awaited, like WordPress: listeners still see the post (e.g. to clean up their own records).
    await pluginEngine.hooks.emit('before_delete_post', { postId: id, postTypeSlug });
    // Children move up one level instead of pointing at a post that is gone.
    await execRun(db.update(posts).set({ parentId: existing.parentId }).where(eq(posts.parentId, id)));
    await execRun(db.delete(posts).where(eq(posts.id, id)));
    await clearPostLifecycle(db, id).catch(() => undefined);
    await clearPostExpiry(db, id).catch(() => undefined);
    await clearScheduleFailure(db, id).catch(() => undefined);
    const searchConnection = getDatabase(getDbPath());
    if (searchConnection.dialect === 'sqlite') deletePostFromFts(searchConnection.sqlite!, id);
    if (existing.status === 'published') {
      if (deletedCachePaths.length > 0) await invalidatePostPaths(db, deletedCachePaths, [postPublicPath(postTypeSlug, existing.slug)]);
      else publicRouteCache.invalidateAll();
    }
    void pluginEngine.hooks.emit('deleted_post', { postId: id, postTypeSlug });

    res.status(200).json({
      success: true,
      data: { deletedId: id },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/content/:postType/:id/translations
   */
  router.get('/:postType/:id/translations', optionalAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const all = await getPostTranslations(db, String(req.params.id ?? ''));
    const user = req.userSession?.user;
    // Unpublished or members-only translations only for editors and up.
    const privileged = !!user && can(user, 'posts:edit-others');
    const translations = privileged ? all : all.filter((t) => t.status === 'published' && t.visibility === 'public');
    res.status(200).json({
      success: true,
      data: { items: translations },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/content/:postType/:id/translations/link
   */
  router.post('/:postType/:id/translations/link', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const targetId =
      req.body && typeof req.body === 'object' && typeof (req.body as { targetPostId?: unknown }).targetPostId === 'string'
        ? (req.body as { targetPostId: string }).targetPostId
        : '';
    if (!targetId) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'targetPostId is required.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const { posts } = schemaFor(db);
      const owners = await execAll(
        db.select({ authorId: posts.authorId }).from(posts).where(or(eq(posts.id, String(req.params.id ?? '')), eq(posts.id, targetId)))
      );
      if (owners.some((o) => !canMutatePost(req, o.authorId))) {
        res.status(403).json({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: 'You can only link your own content.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const result = await linkPostTranslation(db, String(req.params.id ?? ''), targetId);
      await invalidatePostEdits(db, [String(req.params.id ?? ''), targetId]);
      res.status(200).json({
        success: true,
        data: result,
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      res.status(400).json({
        success: false,
        error: {
          code: 'TRANSLATION_LINK_ERROR',
          message: err instanceof Error ? err.message : 'Unable to link translation.',
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    }
  });

  return router;
}
