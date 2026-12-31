/**
 * @module routes/wp-v2.ts
 * @description WordPress-compatible REST API v2 compatibility layer (/wp-json/wp/v2/*).
 * Reuses existing mayo services (app-passwords, media-service, search-service,
 * pluginEngine) and formats responses/errors per WordPress REST API v2.
 */

import { expandShortcodes } from '../services/plugins/shortcodes.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { getPostTypeBySlug, listPostTypes, SchemaError } from '../services/schema/schema-service.js';
import { and, asc, count, desc, eq, inArray, like, or, sql, ne, gt, isNotNull, isNull, lt, notInArray, type SQL } from 'drizzle-orm';
import { getEnvConfig } from '../config/env.js';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../db/async-adapter.js';
import { comments, mediaAssets, posts, postTerms, siteSettings, taxonomies, terms, users, menus } from '../db/schema.js';
import { optionalAuth, requireAuth, requirePermission } from '../middleware/auth.js';
import {
  createApplicationPassword,
  listApplicationPasswords,
  revokeApplicationPassword,
} from '../services/auth/app-passwords.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getPublicSiteSettings } from '../services/content/public-content-service.js';
import { formatSiteDate, siteTimeToIso, isValidTimeZone } from '../../shared/site-date.js';
import { sanitizePluginHtml, stripAllTags } from '../services/content/html-sanitizer.js';
import { deletePostFromFts, syncPostToFts } from '../services/content/search-service.js';
import { blocksToHtml, escapeHtml, renderInlineHtml, sanitizeHref, type TipTapNode } from '../services/content/tiptap-html.js';
import { validateContentBlocks } from '../services/content/block-validator.js';
import { mediaPublicUrl } from '../services/media/storage-provider.js';
import { archivePostRevision, deletePostRevision, getPostRevision, listPostRevisions, parseRevisionContent } from '../services/content/revision-service.js';
import { getAutosave, saveAutosave } from '../services/content/content-lifecycle.js';
import { fireHook } from '../services/plugins/core-hooks.js';

import { canSavePostStatus, checkStatusChange } from '../services/content/content-rules.js';
import { fromEditableHtml, toEditableHtml } from '../services/content/wp-content.js';
import { MediaError, deleteMediaAsset, processAndStoreMedia, trashMediaAsset, updateMediaMetadata } from '../services/media/media-service.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getSiteDir, getUploadsDir } from '../config/paths.js';
import { confirmCurrentPassword, signedInOnly } from '../middleware/credential-guards.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { AuthError } from '../services/auth/auth-service.js';
import { notifyCredentialChange } from '../services/auth/credential-notice.js';
import { canAccessModel, getModel, getRecord, listRecords, publishedOnlyFor, WP_RESERVED_SLUGS, type ModelDefinition, type ModelRecord } from '../services/schema/model-service.js';

import { can } from '../services/auth/policy.js';
import { slugifyText } from '../services/slugify.js';
import { ensureTermsPermission, ensureTermWpId, wouldCreateTermCycle } from '../services/content/term-service.js';
import { checkPostReferences } from './content-dynamic.js';
import { unsupportedWpRoute, wpDiscoveryRoutes } from './wp-compat.js';

import { createComment, deleteComment, updateComment } from '../services/content/comment-service.js';

/** A URL-safe name for an author made from the display name only. */
export function publicAuthorSlug(displayName: string): string {
  const slug = displayName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'author';
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

type InternalStatus =
  | 'draft'
  | 'pending'
  | 'published'
  | 'private'
  | 'scheduled'
  | 'archived'
  | 'trash';

function wpError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({
    code,
    message,
    data: { status },
  });
}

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

/** A WordPress text field: `"text"` or `{ raw: "text" }`; undefined when the client did not send it. */
function wpText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'object') {
    const raw = (value as { raw?: unknown }).raw;
    return raw === undefined || raw === null ? undefined : String(raw);
  }
  return String(value);
}

const slugify = (text: string) => slugifyText(text, 200);

/** WordPress dates have no zone: `date` is in the site's time zone and `date_gmt` in UTC. */
function wpDates(name: 'date' | 'modified', iso: string, timezone: string): Record<string, string> {
  const dateFormat = 'YYYY-MM-DD[T]HH:mm:ss';
  return { [name]: formatSiteDate(iso, { timezone, dateFormat }), [`${name}_gmt`]: formatSiteDate(iso, { timezone: 'UTC', dateFormat }) };
}

const siteTimeZone = async (): Promise<string> => (await getPublicSiteSettings()).timezone;

/** The date a client sends (`date_gmt` first), as UTC ISO. One with a zone of its own is taken as it is. */
async function wpDate(body: Record<string, unknown>): Promise<string | null> {
  for (const [value, timezone] of [[body.date_gmt, 'UTC'], [body.date, await siteTimeZone()]] as const) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const text = value.trim();
    if (!/T.*(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return siteTimeToIso(text.length === 10 ? `${text}T00:00:00` : text, timezone);
    const time = Date.parse(text);
    return Number.isNaN(time) ? null : new Date(time).toISOString();
  }
  return null;
}

function applyFieldsFilter(obj: Record<string, unknown>, fieldsParam: unknown): Record<string, unknown> {
  if (typeof fieldsParam !== 'string' || !fieldsParam.trim()) return obj;
  const requested = new Set(
    fieldsParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (requested.has(key)) {
      out[key] = obj[key];
    }
  }
  return out;
}

/** A query value as text; undefined when absent or not a plain string. */
function queryText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * A WordPress id list (`?include=1,2` or `?include[]=1`): undefined when the
 * client did not send it, null when it sent something that is not whole ids.
 * A silently ignored filter returns the wrong list, so callers answer 400.
 */
function idListParam(value: unknown): number[] | undefined | null {
  if (value === undefined) return undefined;
  const parts = (Array.isArray(value) ? value : [value]).flatMap((v) => String(v).split(',')).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return undefined;
  if (parts.some((p) => !/^\d+$/.test(p))) return null;
  return [...new Set(parts.map(Number))].slice(0, 500);
}

/** A WordPress boolean (`true`/`false`/`1`/`0`): undefined absent, null invalid. */
function boolParam(value: unknown): boolean | undefined | null {
  const text = queryText(value)?.toLowerCase();
  if (text === undefined) return undefined;
  if (['true', '1'].includes(text)) return true;
  if (['false', '0'].includes(text)) return false;
  return null;
}

/** A comma list of slugs (`?slug=a,b`). */
function slugListParam(value: unknown): string[] | undefined {
  const text = queryText(value);
  if (!text) return undefined;
  const parts = text.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100);
  return parts.length ? parts : undefined;
}

/**
 * A `LIKE` pattern for a search word. Wildcards the client typed are dropped,
 * so `%` cannot widen the search; matching itself is case-insensitive on
 * SQLite and follows the column collation on the other engines.
 */
function searchPattern(value: unknown): string | undefined {
  const text = queryText(value)?.replace(/[%_\\]/g, ' ').trim();
  return text ? `%${text}%` : undefined;
}

/** A WordPress date bound as UTC ISO: a zoned value as-is, a bare one in the site zone. Null when invalid. */
async function dateParam(value: unknown): Promise<string | undefined | null> {
  const text = queryText(value);
  if (!text) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?(Z|[+-]\d{2}:?\d{2})?$/i.test(text)) return null;
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const time = Date.parse(text);
    return Number.isNaN(time) ? null : new Date(time).toISOString();
  }
  const local = text.replace(' ', 'T');
  return siteTimeToIso(local.length === 10 ? `${local}T00:00:00` : local.length === 16 ? `${local}:00` : local, await siteTimeZone());
}

/** `?per_page=` (1–100) and `?page=`, clamped like the existing lists. */
function pagingParams(req: Request, fallback = 10): { perPage: number; page: number } {
  return {
    perPage: Math.min(Math.max(Math.trunc(Number(req.query.per_page ?? fallback)) || fallback, 1), 100),
    page: Math.max(Math.trunc(Number(req.query.page ?? 1)) || 1, 1),
  };
}

function invalidParam(res: Response, name: string): void {
  wpError(res, 400, 'rest_invalid_param', `Invalid parameter(s): ${name}`);
}

/** The public site address for WP API links: SITE_URL (like canonical links, sitemap and feed), no trailing slash. */
function wpSiteUrl(): string {
  return getEnvConfig().SITE_URL.replace(/\/+$/, '');
}

async function formatWpPost(
  row: typeof posts.$inferSelect,
  options: {
    siteUrl: string;
    context?: string;
    embed?: boolean;
    authorRow?: { id: string; wpId: number | null; displayName: string; username: string };
    authorWpId?: number;
    featuredMediaWpId?: number;
    parentWpId?: number;
    termRows?: Array<{ id: string; wpId: number | null; taxonomySlug: string; name: string; slug: string }>;
  }
): Promise<Record<string, unknown>> {
  const iso = row.publishedAt ?? row.createdAt;
  const timezone = await siteTimeZone();
  const linkBase = options.siteUrl.replace(/\/+$/, '');
  const link =
    row.postTypeSlug === 'page'
      ? `${linkBase}/${row.slug}`
      : `${linkBase}/${row.postTypeSlug}/${row.slug}`;

  const categories = (options.termRows ?? [])
    .filter((t) => t.taxonomySlug === 'category')
    .map((t) => t.wpId ?? 0);
  const tags = (options.termRows ?? [])
    .filter((t) => t.taxonomySlug === 'post_tag')
    .map((t) => t.wpId ?? 0);

  // Members-only and password posts give no body here; the edit context needs a sign-in and is limited to the owner's own posts.
  const isMembersLocked = (row.visibility === 'members' || row.visibility === 'password') && options.context !== 'edit';
  let renderedTitle = row.title;
  // Published posts: [shortcodes] become plugin HTML (sanitised), like the public site.
  let renderedContent = isMembersLocked
    ? ''
    : row.status === 'published'
      ? blocksToHtml(await expandShortcodes(parseBlocks(row.contentBlocks), { id: row.id, slug: row.slug, title: row.title, postTypeSlug: row.postTypeSlug }))
      : blocksToHtml(row.contentBlocks);
  let renderedExcerpt = row.excerpt ? `<p>${escapeHtml(row.excerpt)}</p>` : '';

  if (row.status === 'published') {
    renderedTitle = stripAllTags(
      await pluginEngine.filters.apply('the_title', renderedTitle, { post: row })
    );
    if (!isMembersLocked) {
      const filteredContent = await pluginEngine.filters.apply('the_content', renderedContent, {
        post: row,
      });
      // Our own renderer's output is already safe (and has images the strict allowlist would drop):
      // only HTML a plugin changed goes through the allowlist.
      if (typeof filteredContent === 'string' && filteredContent !== renderedContent) {
        renderedContent = sanitizePluginHtml(filteredContent);
      }
    }
    if (row.excerpt) {
      const filteredExcerpt = stripAllTags(
        await pluginEngine.filters.apply('the_excerpt', row.excerpt, { post: row })
      );
      renderedExcerpt = `<p>${filteredExcerpt}</p>`;
    }
  }

  const base: Record<string, unknown> = {
    id: row.wpId ?? 0,
    ...wpDates('date', iso, timezone),
    ...wpDates('modified', row.updatedAt, timezone),
    slug: row.slug,
    status: toWpStatus(row.status),
    type: row.postTypeSlug,
    link,
    title:
      options.context === 'edit'
        ? { rendered: renderedTitle, raw: row.title }
        : { rendered: renderedTitle },
    content:
      options.context === 'edit'
        ? { rendered: renderedContent, raw: toEditableHtml(parseBlocks(row.contentBlocks) as TipTapNode[]), protected: false }
        : { rendered: renderedContent, protected: isMembersLocked },
    excerpt:
      options.context === 'edit'
        ? { rendered: renderedExcerpt, raw: row.excerpt ?? '', protected: false }
        : { rendered: renderedExcerpt, protected: false },
    author: options.authorWpId ?? options.authorRow?.wpId ?? 0,
    featured_media: options.featuredMediaWpId ?? 0,
    parent: options.parentWpId ?? 0,
    sticky: Boolean(row.isSticky),
    menu_order: row.menuOrder ?? 0,
    categories,
    tags,
  };
  // Custom taxonomies answer under their slug, like WordPress (`genre: [1, 2]`).
  for (const t of options.termRows ?? []) {
    if (t.taxonomySlug === 'category' || t.taxonomySlug === 'post_tag') continue;
    const list = (base[t.taxonomySlug] as number[] | undefined) ?? [];
    list.push(t.wpId ?? 0);
    base[t.taxonomySlug] = list;
  }

  if (options.embed && options.authorRow) {
    base._embedded = {
      author: [
        {
          id: options.authorRow.wpId ?? 0,
          name: options.authorRow.displayName,
          // Not the sign-in name: that is half of a login.
          slug: slugifyText(options.authorRow.displayName) || `author-${options.authorRow.wpId ?? 0}`,
        },
      ],
      'wp:term': [
        (options.termRows ?? []).map((t) => ({
          id: t.wpId ?? 0,
          name: t.name,
          slug: t.slug,
          taxonomy: t.taxonomySlug,
        })),
      ],
    };
  }

  return base;
}

/** Stored content blocks (JSON text) as an array; [] when unreadable. */
function parseBlocks(raw: unknown): Array<Record<string, unknown>> {
  try {
    const v = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
    return Array.isArray(v) ? (v as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

export function wpJsonRouter(): Router {
  const router = Router();

  // Discovery index: GET /wp-json
  router.get('/', async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(siteSettings).where(eq(siteSettings.isPublic, true)));
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));

    res.status(200).json({
      name: map.site_title ?? 'Mayo',
      description: map.site_tagline ?? '',
      url: wpSiteUrl(),
      namespaces: ['wp/v2'],
      authentication: { 'application-passwords': { endpoints: { authorization: '/admin/users' } } },
      routes: {
        '/wp/v2/posts': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/pages': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/categories': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/categories/(?P<id>[\\d]+)': { namespace: 'wp/v2', methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
        '/wp/v2/tags': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/tags/(?P<id>[\\d]+)': { namespace: 'wp/v2', methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
        '/wp/v2/media': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/media/(?P<id>[\\d]+)': { namespace: 'wp/v2', methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
        '/wp/v2/users': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/users/me': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/users/me/application-passwords': {
          namespace: 'wp/v2',
          methods: ['GET', 'POST', 'DELETE'],
        },
        '/wp/v2/settings': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/types': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/statuses': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/taxonomies': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/search': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/comments': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/menus': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/menu-locations': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/menu-items': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/posts/(?P<id>[\\d]+)/revisions': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/posts/(?P<id>[\\d]+)/autosaves': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/comments/(?P<id>[\\w-]+)': { namespace: 'wp/v2', methods: ['POST', 'PUT', 'PATCH', 'DELETE'] },
        '/wp/v2/menus/(?P<id>[\\w-]+)': { namespace: 'wp/v2', methods: ['POST', 'PUT', 'PATCH', 'DELETE'] },
        '/wp/v2/menu-items/(?P<id>[\\w-]+)': { namespace: 'wp/v2', methods: ['POST', 'PUT', 'PATCH', 'DELETE'] },
      },
    });
  });

  const v2 = Router();

  const wpTypes = async (): Promise<Record<string, Record<string, unknown>>> => {
    const custom = (await listPostTypes(getDatabase(getDbPath()).db).catch(() => []))
      .filter((t) => t.slug !== 'post' && t.slug !== 'page')
      .map((t) => [t.slug, {
        name: t.pluralName, slug: t.slug, rest_base: t.slug, hierarchical: false,
        description: t.description ?? '', taxonomies: ['category', 'post_tag'],
      }] as const);
    return {
      post: { name: 'Posts', slug: 'post', rest_base: 'posts', hierarchical: false, description: '', taxonomies: ['category', 'post_tag'] },
      page: { name: 'Pages', slug: 'page', rest_base: 'pages', hierarchical: true, description: '', taxonomies: [] },
      attachment: { name: 'Media', slug: 'attachment', rest_base: 'media', hierarchical: false, description: '', taxonomies: [] },
      ...Object.fromEntries(custom),
    };
  };

  v2.get('/types', async (req: Request, res: Response) => {
    const types = await wpTypes();
    const fields = req.query._fields;
    res.status(200).json(
      fields ? Object.fromEntries(Object.entries(types).map(([k, v]) => [k, applyFieldsFilter(v, fields)])) : types
    );
  });

  v2.get('/types/:slug', async (req: Request, res: Response) => {
    const type = (await wpTypes())[String(req.params.slug)];
    if (!type) {
      wpError(res, 404, 'rest_type_invalid', 'Invalid type.');
      return;
    }
    res.status(200).json(applyFieldsFilter(type, req.query._fields));
  });

  const WP_STATUSES: Record<string, Record<string, unknown>> = {
    publish: { name: 'Published', slug: 'publish', public: true, protected: false, private: false, queryable: true, show_in_list: true },
    future: { name: 'Scheduled', slug: 'future', public: false, protected: true, private: false, queryable: false, show_in_list: true },
    draft: { name: 'Draft', slug: 'draft', public: false, protected: true, private: false, queryable: false, show_in_list: true },
    pending: { name: 'Pending Review', slug: 'pending', public: false, protected: true, private: false, queryable: false, show_in_list: true },
    private: { name: 'Private', slug: 'private', public: false, protected: false, private: true, queryable: false, show_in_list: true },
    archived: { name: 'Archived', slug: 'archived', public: false, protected: true, private: false, queryable: false, show_in_list: true },
    trash: { name: 'Trash', slug: 'trash', public: false, protected: true, private: false, queryable: false, show_in_list: false },
  };

  v2.get('/statuses', (req: Request, res: Response) => {
    const fields = req.query._fields;
    res.status(200).json(
      fields ? Object.fromEntries(Object.entries(WP_STATUSES).map(([k, v]) => [k, applyFieldsFilter(v, fields)])) : WP_STATUSES
    );
  });

  v2.get('/statuses/:slug', (req: Request, res: Response) => {
    const status = WP_STATUSES[String(req.params.slug)];
    if (!status) {
      wpError(res, 404, 'rest_status_invalid', 'Invalid status.');
      return;
    }
    res.status(200).json(applyFieldsFilter(status, req.query._fields));
  });

  // Taxonomies: the stored rows, with the two built-ins always present even on
  // a site installed before they were seeded. Only category/post_tag have WP
  // term routes; a custom taxonomy answers here with its own slug as rest_base
  // and `types` naming the post types it is attached to in Mayo (all of them,
  // which is how the core term picker treats custom taxonomies).
  const wpTaxonomies = async (): Promise<Record<string, Record<string, unknown>>> => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(taxonomies)).catch(() => []);
    const out: Record<string, Record<string, unknown>> = {
      category: { name: 'Categories', slug: 'category', description: '', types: ['post'], hierarchical: true, rest_base: 'categories', visibility: { public: true, publicly_queryable: true, show_ui: true, show_in_nav_menus: true, show_in_rest: true } },
      post_tag: { name: 'Tags', slug: 'post_tag', description: '', types: ['post'], hierarchical: false, rest_base: 'tags', visibility: { public: true, publicly_queryable: true, show_ui: true, show_in_nav_menus: true, show_in_rest: true } },
    };
    for (const row of rows) {
      const known = out[row.slug];
      out[row.slug] = {
        name: row.name,
        slug: row.slug,
        description: known?.description ?? '',
        types: known?.types ?? ['post', 'page'],
        hierarchical: Boolean(row.hierarchical),
        rest_base: known?.rest_base ?? row.slug,
        visibility: { public: true, publicly_queryable: true, show_ui: true, show_in_nav_menus: true, show_in_rest: true },
      };
    }
    return out;
  };

  v2.get('/taxonomies', async (req: Request, res: Response) => {
    const all = await wpTaxonomies();
    const type = queryText(req.query.type);
    const picked = type
      ? Object.fromEntries(Object.entries(all).filter(([, v]) => (v.types as string[]).includes(type)))
      : all;
    const fields = req.query._fields;
    res.status(200).json(
      fields ? Object.fromEntries(Object.entries(picked).map(([k, v]) => [k, applyFieldsFilter(v, fields)])) : picked
    );
  });

  v2.get('/taxonomies/:slug', async (req: Request, res: Response) => {
    const taxonomy = (await wpTaxonomies())[String(req.params.slug)];
    if (!taxonomy) {
      wpError(res, 404, 'rest_taxonomy_invalid', 'Invalid taxonomy.');
      return;
    }
    res.status(200).json(applyFieldsFilter(taxonomy, req.query._fields));
  });

  // Users, paged like terms/posts (?per_page= default and at most 100, ?page=), with X-WP-Total headers.
  // Filters: ?search= (display name; the login name too for user managers),
  // ?include=/?exclude= by WP id, ?roles= (user managers only, like WP),
  // ?orderby=id|name with ?order=asc|desc, ?_fields=.
  v2.get('/users', optionalAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const caller = req.userSession?.user;
    const canManageUsers =
      Boolean(caller) &&
      (caller!.roleId === 'super-admin' || caller!.permissions.includes('users:manage'));
    const { perPage, page } = pagingParams(req, 100);
    const include = idListParam(req.query.include);
    const exclude = idListParam(req.query.exclude);
    if (include === null || exclude === null) return invalidParam(res, 'include/exclude');
    const orderby = queryText(req.query.orderby) ?? 'id';
    const order = queryText(req.query.order)?.toLowerCase() ?? 'asc';
    if (!['id', 'name'].includes(orderby) || !['asc', 'desc'].includes(order)) return invalidParam(res, 'orderby/order');
    const roles = slugListParam(req.query.roles);
    if (roles && !canManageUsers) {
      wpError(res, 403, 'rest_forbidden', 'Sorry, you are not allowed to filter users by role.');
      return;
    }
    const pattern = searchPattern(req.query.search);
    const slugParam = queryText(req.query.slug);
    const setTotalHeaders = (total: number) => {
      res.setHeader('X-WP-Total', String(total));
      res.setHeader('X-WP-TotalPages', String(Math.max(Math.ceil(total / perPage), 1)));
    };
    const dir = order === 'desc' ? desc : asc;
    const sort = orderby === 'name' ? [dir(users.displayName), asc(users.id)] : [dir(users.wpId), asc(users.id)];

    if (canManageUsers) {
      const where = and(
        pattern ? or(like(users.displayName, pattern), like(users.username, pattern)) : undefined,
        include ? inArray(users.wpId, include) : undefined,
        exclude ? notInArray(users.wpId, exclude) : undefined,
        roles ? inArray(users.roleId, roles) : undefined,
        slugParam ? eq(users.username, slugParam) : undefined
      );
      const countRow = await execGet(db.select({ c: sql<number>`count(*)` }).from(users).where(where));
      const rows = await execAll(
        db
          .select({
            wpId: users.wpId,
            username: users.username,
            displayName: users.displayName,
            roleId: users.roleId,
          })
          .from(users)
          .where(where)
          .orderBy(...sort)
          .limit(perPage)
          .offset((page - 1) * perPage)
      );
      setTotalHeaders(Number(countRow?.c ?? 0));
      res.status(200).json(
        rows.map((u) => applyFieldsFilter({
          id: u.wpId ?? 0,
          name: u.displayName,
          slug: u.username,
          roles: [u.roleId],
        }, req.query._fields))
      );
      return;
    }

    // Published authors only, counted and paged in SQL (the join can repeat an author, hence DISTINCT).
    // A visitor's ?slug= is the public display-name slug, which is derived in
    // code, so resolve it against published authors first (never the login name).
    let slugAuthorIds: string[] | undefined;
    if (slugParam) {
      const candidates = await execAll(
        db.selectDistinct({ id: users.id, wpId: users.wpId, displayName: users.displayName }).from(users)
          .innerJoin(posts, eq(posts.authorId, users.id)).where(eq(posts.status, 'published')).limit(500)
      );
      slugAuthorIds = candidates
        .filter((u) => publicAuthorSlug(u.displayName) === slugParam || `${publicAuthorSlug(u.displayName)}-${u.wpId ?? ''}` === slugParam)
        .map((u) => u.id);
    }
    const where = and(
      eq(posts.status, 'published'),
      pattern ? like(users.displayName, pattern) : undefined,
      include ? inArray(users.wpId, include) : undefined,
      exclude ? notInArray(users.wpId, exclude) : undefined,
      slugAuthorIds ? (slugAuthorIds.length ? inArray(users.id, slugAuthorIds) : sql`1 = 0`) : undefined
    );
    const countRow = await execGet(
      db
        .select({ c: sql<number>`count(distinct ${users.id})` })
        .from(users)
        .innerJoin(posts, eq(posts.authorId, users.id))
        .where(where)
    );
    const rows = await execAll(
      db
        .selectDistinct({ id: users.id, wpId: users.wpId, displayName: users.displayName })
        .from(users)
        .innerJoin(posts, eq(posts.authorId, users.id))
        .where(where)
        .orderBy(...sort)
        .limit(perPage)
        .offset((page - 1) * perPage)
    );
    setTotalHeaders(Number(countRow?.c ?? 0));
    // The public slug comes from the display name, never from the login name (which would hand out half of
    // each author's credentials). A name repeated on the page gets the author's id added, so slugs stay unique.
    const base = rows.map((u) => publicAuthorSlug(u.displayName));
    res.status(200).json(
      rows.map((u, i) => applyFieldsFilter({
        id: u.wpId ?? 0,
        name: u.displayName,
        slug: base.indexOf(base[i]!) === i && base.lastIndexOf(base[i]!) === i ? base[i] : `${base[i]}-${u.wpId ?? i}`,
      }, req.query._fields))
    );
  });

  // One user. A visitor gets a published author only, with the public slug and
  // no email or role; a user manager (or the user themselves) gets the fuller
  // answer, still without the email address (that stays on /users/me).
  v2.get('/users/:id', optionalAuth(), async (req: Request, res: Response, next: NextFunction) => {
    const raw = String(req.params.id);
    if (raw === 'me') return next(); // /users/me below owns that name
    if (!/^\d+$/.test(raw)) {
      wpError(res, 404, 'rest_user_invalid_id', 'Invalid user ID.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const row = await execGet(
      db.select({ id: users.id, wpId: users.wpId, username: users.username, displayName: users.displayName, roleId: users.roleId, status: users.status })
        .from(users).where(eq(users.wpId, Number(raw)))
    );
    const caller = req.userSession?.user;
    const privileged = Boolean(caller) && (caller!.id === row?.id || caller!.roleId === 'super-admin' || caller!.permissions.includes('users:manage'));
    if (!row || (!privileged && row.status !== 'active')) {
      wpError(res, 404, 'rest_user_invalid_id', 'Invalid user ID.');
      return;
    }
    if (!privileged) {
      const published = await execGet(
        db.select({ id: posts.id }).from(posts)
          .where(and(eq(posts.authorId, row.id), eq(posts.status, 'published'))).limit(1)
      );
      if (!published) {
        wpError(res, 404, 'rest_user_invalid_id', 'Invalid user ID.');
        return;
      }
      res.status(200).json(applyFieldsFilter(
        { id: row.wpId ?? 0, name: row.displayName, slug: publicAuthorSlug(row.displayName) },
        req.query._fields
      ));
      return;
    }
    res.status(200).json(applyFieldsFilter(
      { id: row.wpId ?? 0, name: row.displayName, slug: row.username, roles: [row.roleId] },
      req.query._fields
    ));
  });

  v2.get('/users/me', requireAuth(), async (req: Request, res: Response) => {
    const u = req.userSession!.user;
    const { db } = getDatabase(getDbPath());
    const userRow = await execGet(db.select({ wpId: users.wpId }).from(users).where(eq(users.id, u.id)));
    res.status(200).json({
      id: userRow?.wpId ?? 0,
      username: u.username,
      name: u.displayName,
      slug: u.username,
      email: u.email,
      roles: [u.roleId],
    });
  });

  // Application Passwords under /wp/v2/users/me/application-passwords
  v2.get('/users/me/application-passwords', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = (await listApplicationPasswords(db, req.userSession!.user.id)).slice(0, 500); // newest 500
    res.status(200).json(
      items.map((ap) => ({
        uuid: ap.id,
        name: ap.name,
        created: ap.createdAt,
        last_used: ap.lastUsedAt,
      }))
    );
  });

  // Same rules as /api/v1/auth/app-passwords: a signed-in browser, the current password, and a notice to the owner.
  const credentialLimiter = createRateLimiter({ name: 'wp-app-passwords', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 });
  v2.post('/users/me/application-passwords', requireAuth(), signedInOnly, credentialLimiter, async (req: Request, res: Response) => {
    try {
      await confirmCurrentPassword(req);
    } catch (err) {
      if (!(err instanceof AuthError)) throw err;
      wpError(res, err.httpStatus, 'rest_cannot_create_application_passwords', err.message);
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) {
      wpError(res, 400, 'rest_missing_callback_param', 'Missing parameter(s): name');
      return;
    }
    const { db } = getDatabase(getDbPath());
    let created;
    try {
      created = await createApplicationPassword(db, req.userSession!.user.id, name);
    } catch (err) {
      if (!(err instanceof AuthError)) throw err;
      wpError(res, err.httpStatus, 'rest_cannot_create_application_passwords', err.message);
      return;
    }
    notifyCredentialChange(req.userSession!.user, 'app-password', name);
    res.status(201).json({
      uuid: created.id,
      name: created.name,
      password: created.token,
      created: created.createdAt,
    });
  });

  v2.delete('/users/me/application-passwords/:uuid', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    if (!(await revokeApplicationPassword(db, req.userSession!.user.id, String(req.params.uuid)))) {
      wpError(res, 404, 'rest_application_password_not_found', 'Application password not found.');
      return;
    }
    res.status(200).json({ deleted: true });
  });

  // Settings: the WordPress names for settings Mayo really stores.
  // Unknown keys are ignored (WordPress does the same); known keys with a
  // bad value answer 400 instead of being silently stored or dropped.
  const wpSettings = (map: Record<string, string>) => ({
    title: map.site_title ?? 'Mayo',
    description: map.site_tagline ?? '',
    url: wpSiteUrl(),
    posts_per_page: Number(map.posts_per_page ?? 10),
    timezone_string: isValidTimeZone(map.timezone) ? map.timezone!.trim() : 'UTC',
    date_format: map.date_format?.trim() || 'YYYY-MM-DD',
    default_comment_status: map.comments_enabled === 'false' ? 'closed' : 'open',
    comment_moderation: map.comment_moderation === 'false' ? 0 : 1,
  });
  v2.get('/settings', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(siteSettings));
    res.status(200).json(wpSettings(Object.fromEntries(rows.map((r) => [r.key, r.value]))));
  });

  v2.post('/settings', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const nowIso = new Date().toISOString();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Array<[string, string, boolean]> = [];
    const bad = (message: string) => wpError(res, 400, 'rest_invalid_param', message);
    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || body.title.length > 200) return bad('title must be text of at most 200 characters.');
      updates.push(['site_title', body.title, true]);
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string' || body.description.length > 500) return bad('description must be text of at most 500 characters.');
      updates.push(['site_tagline', body.description, true]);
    }
    if (body.posts_per_page !== undefined) {
      const n = Number(body.posts_per_page);
      if (!Number.isInteger(n) || n < 1 || n > 100) return bad('posts_per_page must be a whole number from 1 to 100.');
      updates.push(['posts_per_page', String(n), true]);
    }
    if (body.timezone_string !== undefined) {
      if (!isValidTimeZone(body.timezone_string)) return bad('timezone_string must be an IANA time zone name.');
      updates.push(['timezone', String(body.timezone_string).trim(), true]);
    }
    if (body.date_format !== undefined) {
      if (typeof body.date_format !== 'string' || !body.date_format.trim() || body.date_format.length > 60) return bad('date_format must be short text.');
      updates.push(['date_format', body.date_format.trim(), true]);
    }
    if (body.default_comment_status !== undefined) {
      if (body.default_comment_status !== 'open' && body.default_comment_status !== 'closed') return bad('default_comment_status must be open or closed.');
      updates.push(['comments_enabled', body.default_comment_status === 'open' ? 'true' : 'false', true]);
    }
    if (body.comment_moderation !== undefined) {
      if (![0, 1, true, false].includes(body.comment_moderation as never)) return bad('comment_moderation must be 0 or 1.');
      updates.push(['comment_moderation', body.comment_moderation === 1 || body.comment_moderation === true ? 'true' : 'false', false]);
    }
    for (const [key, value, isPublic] of updates) {
      await execRun(
        db
          .insert(siteSettings)
          .values({ key, value, isPublic, updatedAt: nowIso })
          .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } })
      );
    }
    publicRouteCache.invalidateAll();
    const rows = await execAll(db.select().from(siteSettings));
    res.status(200).json(wpSettings(Object.fromEntries(rows.map((r) => [r.key, r.value]))));
  });

  // Comments: writing and moderation. Creation goes through the same
  // comment service as /api/v1/comments (switched-off check, readable-post
  // rule, approved-parent rule, moderation, spam filter, hooks, author
  // email, shared rate-limit bucket), so this surface cannot be used to
  // bypass any of them. Comment ids are Mayo UUIDs; `post` is the WP
  // integer id. The commenter's email is only answered to a moderator.
  const wpCommentStatus = (status: string): string => (status === 'pending' ? 'hold' : status);
  const formatWpComment = async (
    comment: { id: string; postId: string; authorName: string; authorEmail: string; userId: string | null; content: string; status: string; parentId: string | null; createdAt: string },
    moderator: boolean
  ): Promise<Record<string, unknown>> => {
    const { db } = getDatabase(getDbPath());
    const post = await execGet(db.select({ wpId: posts.wpId }).from(posts).where(eq(posts.id, comment.postId)));
    const author = comment.userId
      ? await execGet(db.select({ wpId: users.wpId }).from(users).where(eq(users.id, comment.userId)))
      : undefined;
    return {
      id: comment.id,
      post: post?.wpId ?? 0,
      parent: comment.parentId ?? 0,
      author: author?.wpId ?? 0,
      author_name: comment.authorName,
      ...(moderator ? { author_email: comment.authorEmail } : {}),
      ...wpDates('date', comment.createdAt, await siteTimeZone()),
      content: moderator
        ? { rendered: `<p>${escapeHtml(comment.content)}</p>`, raw: comment.content }
        : { rendered: `<p>${escapeHtml(comment.content)}</p>` },
      status: wpCommentStatus(comment.status),
      type: 'comment',
    };
  };
  const isModerator = (req: Request): boolean =>
    req.userSession?.user.roleId === 'super-admin' ||
    !!req.userSession?.user.permissions.includes('comments:moderate');

  v2.post(
    '/comments',
    optionalAuth(),
    createRateLimiter({ name: 'comments', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }),
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      // Honeypot anti-spam trap, same field as the core API: answer like a
      // held comment, store nothing.
      if (typeof body._hp === 'string' && body._hp.trim().length > 0) {
        res.status(201).json({ id: randomUUID(), status: 'hold', type: 'comment' });
        return;
      }
      const caller = req.userSession?.user;
      const authorName = (wpText(body.author_name) ?? caller?.displayName ?? '').trim();
      const authorEmail = (wpText(body.author_email) ?? caller?.email ?? '').trim();
      const content = (wpText(body.content) ?? '').trim();
      if (!authorName || authorName.length > 80 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authorEmail) || authorEmail.length > 120 || content.length < 2 || content.length > 2000) {
        wpError(res, 400, 'rest_invalid_param', 'A name (up to 80 characters), a valid email address and a comment of 2 to 2000 characters are required.');
        return;
      }
      const { db } = getDatabase(getDbPath());
      // `post` is the WP integer id; a Mayo UUID is accepted too.
      const postRef = body.post;
      const post = typeof postRef === 'number' || (typeof postRef === 'string' && /^\d+$/.test(postRef.trim()))
        ? await execGet(db.select({ id: posts.id }).from(posts).where(eq(posts.wpId, Number(postRef))))
        : typeof postRef === 'string' && postRef.trim()
          ? await execGet(db.select({ id: posts.id }).from(posts).where(eq(posts.id, postRef.trim())))
          : undefined;
      if (!post) {
        wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
        return;
      }
      const parent = typeof body.parent === 'string' && body.parent.trim() && body.parent.trim() !== '0' ? body.parent.trim() : null;
      const result = await createComment(db, {
        postId: post.id,
        authorName,
        authorEmail,
        content,
        parentId: parent,
        user: caller ?? null,
        cookies: req.cookies as Record<string, string | undefined>,
        ipAddress: req.ip ?? req.socket.remoteAddress ?? null,
      });
      if (!result.ok) {
        if (result.reason === 'disabled') wpError(res, 403, 'rest_comment_closed', 'Comments are currently closed.');
        else if (result.reason === 'parent-invalid') wpError(res, 400, 'rest_invalid_param', 'You can only reply to an approved comment on this post.');
        else wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
        return;
      }
      // A spam verdict reads like a held comment, as on the core API.
      const shown = result.comment.status === 'spam' ? { ...result.comment, status: 'pending' } : result.comment;
      res.status(201).json(await formatWpComment(shown, isModerator(req)));
    }
  );

  const handleWpCommentUpdate = async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: { status?: 'pending' | 'approved' | 'spam' | 'trash'; content?: string; authorName?: string } = {};
    if (body.status !== undefined) {
      const map: Record<string, 'pending' | 'approved' | 'spam' | 'trash'> = {
        approved: 'approved', approve: 'approved', hold: 'pending', pending: 'pending', spam: 'spam', trash: 'trash',
      };
      const status = map[String(body.status)];
      if (!status) {
        wpError(res, 400, 'rest_invalid_param', 'Status must be approved, hold, spam or trash.');
        return;
      }
      patch.status = status;
    }
    if (body.content !== undefined) {
      const content = (wpText(body.content) ?? '').trim();
      if (content.length < 2 || content.length > 2000) {
        wpError(res, 400, 'rest_invalid_param', 'A comment of 2 to 2000 characters is required.');
        return;
      }
      patch.content = content;
    }
    if (body.author_name !== undefined) {
      const authorName = (wpText(body.author_name) ?? '').trim();
      if (!authorName || authorName.length > 80) {
        wpError(res, 400, 'rest_invalid_param', 'A name of up to 80 characters is required.');
        return;
      }
      patch.authorName = authorName;
    }
    const { db } = getDatabase(getDbPath());
    const updated = await updateComment(db, String(req.params.id), patch);
    if (!updated) {
      wpError(res, 404, 'rest_comment_invalid_id', 'Invalid comment ID.');
      return;
    }
    res.status(200).json(await formatWpComment(updated, true));
  };
  v2.post('/comments/:id', requirePermission('comments:moderate'), handleWpCommentUpdate);
  v2.put('/comments/:id', requirePermission('comments:moderate'), handleWpCommentUpdate);
  v2.patch('/comments/:id', requirePermission('comments:moderate'), handleWpCommentUpdate);

  v2.delete('/comments/:id', requirePermission('comments:moderate'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const id = String(req.params.id);
    if (String(req.query.force ?? '') !== 'true') {
      const trashed = await updateComment(db, id, { status: 'trash' });
      if (!trashed) {
        wpError(res, 404, 'rest_comment_invalid_id', 'Invalid comment ID.');
        return;
      }
      res.status(200).json(await formatWpComment(trashed, true));
      return;
    }
    const gone = await deleteComment(db, id);
    if (!gone) {
      wpError(res, 404, 'rest_comment_invalid_id', 'Invalid comment ID.');
      return;
    }
    res.status(200).json({ deleted: true, previous: await formatWpComment(gone, true) });
  });

  // Menus and menu items: writing. A Mayo menu holds its items as one
  // stored list (one submenu level, like the core menu API); a WP menu item
  // is one entry in that list, so item ids are the stored entry ids and
  // `menu_order` is the entry's place in the list. Menu ids are Mayo UUIDs.
  // Mayo has two menu locations (header, footer), so a menu sits in at
  // most one of them; assigning a location takes it from the menu that had
  // it, exactly as the core API does.
  interface StoredMenuItem { id: string; label: string; type: 'custom' | 'page' | 'post'; url: string; refId?: string; parentId?: string | null }
  const parseMenuItems = (itemsJson: string): StoredMenuItem[] => {
    try {
      const value = JSON.parse(itemsJson) as unknown;
      return Array.isArray(value) ? (value as StoredMenuItem[]) : [];
    } catch {
      return [];
    }
  };
  const formatWpMenu = (menu: { id: string; name: string; slug: string; location: string }) => ({
    id: menu.id,
    name: menu.name,
    slug: menu.slug,
    description: '',
    locations: menu.location === 'none' ? [] : [menu.location],
    auto_add: false,
  });
  const menuItemUrl = async (item: StoredMenuItem): Promise<string> => {
    if (item.type === 'custom') return item.url;
    if (!item.refId) return '';
    const { db } = getDatabase(getDbPath());
    const target = await execGet(
      db.select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug, status: posts.status }).from(posts).where(eq(posts.id, item.refId))
    );
    if (!target || target.status !== 'published') return '';
    return target.postTypeSlug === 'page' ? `/${target.slug}` : `/${target.postTypeSlug}/${target.slug}`;
  };
  const formatWpMenuItem = async (menuId: string, item: StoredMenuItem, order: number) => ({
    id: item.id,
    title: { rendered: item.label, raw: item.label },
    url: await menuItemUrl(item),
    menus: menuId,
    parent: item.parentId ?? 0,
    menu_order: order,
    type: item.type === 'custom' ? 'custom' : 'post_type',
    object: item.type === 'custom' ? 'custom' : item.type,
    object_id: item.refId ?? 0,
    status: 'publish',
  });
  const saveMenuItems = async (menuId: string, items: StoredMenuItem[]): Promise<void> => {
    const { db } = getDatabase(getDbPath());
    await execRun(db.update(menus).set({ itemsJson: JSON.stringify(items), updatedAt: new Date().toISOString() }).where(eq(menus.id, menuId)));
    publicRouteCache.invalidateAll();
  };
  const findMenu = async (ref: unknown) => {
    if (typeof ref !== 'string' || !ref.trim()) return undefined;
    const { db } = getDatabase(getDbPath());
    return (
      (await execGet(db.select().from(menus).where(eq(menus.id, ref.trim())))) ??
      (await execGet(db.select().from(menus).where(eq(menus.slug, ref.trim()))))
    );
  };
  /** The locations a client asked for: null = not sent, 'invalid' = refuse. */
  const menuLocations = (value: unknown): string[] | null | 'invalid' => {
    if (value === undefined) return null;
    if (!Array.isArray(value)) return 'invalid';
    const locations = [...new Set(value.map((v) => String(v)))];
    if (locations.some((l) => l !== 'header' && l !== 'footer') || locations.length > 1) return 'invalid';
    return locations;
  };
  const assignMenuLocation = async (menuId: string, location: 'header' | 'footer' | 'none'): Promise<void> => {
    const { db } = getDatabase(getDbPath());
    await execTransaction(db, async (tx) => {
      if (location !== 'none') {
        await execRun(tx.update(menus).set({ location: 'none' }).where(eq(menus.location, location)));
      }
      await execRun(tx.update(menus).set({ location, updatedAt: new Date().toISOString() }).where(eq(menus.id, menuId)));
    });
    publicRouteCache.invalidateAll();
  };

  v2.post('/menus', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = (wpText(body.name) ?? '').trim();
    if (!name || name.length > 80) {
      wpError(res, 400, 'rest_invalid_param', 'A menu name of up to 80 characters is required.');
      return;
    }
    if (body.auto_add === true) {
      wpError(res, 400, 'rest_invalid_param', 'Adding new pages to a menu automatically is not supported.');
      return;
    }
    const locations = menuLocations(body.locations);
    if (locations === 'invalid') {
      wpError(res, 400, 'rest_invalid_param', 'A menu can sit in one location: header or footer.');
      return;
    }
    const slug = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim() : slugify(name) || `menu-${Date.now().toString(36)}`;
    if (slug.length > 200 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      wpError(res, 400, 'rest_invalid_param', 'A menu slug is lowercase letters, numbers and single dashes.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    if (await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.slug, slug)))) {
      wpError(res, 400, 'menu_exists', 'A menu with that slug already exists.');
      return;
    }
    const id = randomUUID();
    await execRun(db.insert(menus).values({ id, name, slug, location: 'none', itemsJson: '[]', updatedAt: new Date().toISOString() }));
    if (locations && locations.length === 1) await assignMenuLocation(id, locations[0] as 'header' | 'footer');
    const created = (await findMenu(id))!;
    res.status(201).json(formatWpMenu(created));
  });

  const handleWpMenuUpdate = async (req: Request, res: Response) => {
    const menu = await findMenu(String(req.params.id));
    if (!menu) {
      wpError(res, 404, 'rest_menu_invalid_id', 'Invalid menu ID.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.auto_add === true) {
      wpError(res, 400, 'rest_invalid_param', 'Adding new pages to a menu automatically is not supported.');
      return;
    }
    const locations = menuLocations(body.locations);
    if (locations === 'invalid') {
      wpError(res, 400, 'rest_invalid_param', 'A menu can sit in one location: header or footer.');
      return;
    }
    const set: Record<string, string> = { updatedAt: new Date().toISOString() };
    if (body.name !== undefined) {
      const name = (wpText(body.name) ?? '').trim();
      if (!name || name.length > 80) {
        wpError(res, 400, 'rest_invalid_param', 'A menu name of up to 80 characters is required.');
        return;
      }
      set.name = name;
    }
    const { db } = getDatabase(getDbPath());
    if (body.slug !== undefined) {
      const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
      if (!slug || slug.length > 200 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        wpError(res, 400, 'rest_invalid_param', 'A menu slug is lowercase letters, numbers and single dashes.');
        return;
      }
      const clash = await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.slug, slug)));
      if (clash && clash.id !== menu.id) {
        wpError(res, 400, 'menu_exists', 'A menu with that slug already exists.');
        return;
      }
      set.slug = slug;
    }
    await execRun(db.update(menus).set(set).where(eq(menus.id, menu.id)));
    if (locations !== null) await assignMenuLocation(menu.id, (locations[0] ?? 'none') as 'header' | 'footer' | 'none');
    publicRouteCache.invalidateAll();
    res.status(200).json(formatWpMenu((await findMenu(menu.id))!));
  };
  v2.post('/menus/:id', requirePermission('settings:manage'), handleWpMenuUpdate);
  v2.put('/menus/:id', requirePermission('settings:manage'), handleWpMenuUpdate);
  v2.patch('/menus/:id', requirePermission('settings:manage'), handleWpMenuUpdate);

  v2.delete('/menus/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const menu = await findMenu(String(req.params.id));
    if (!menu) {
      wpError(res, 404, 'rest_menu_invalid_id', 'Invalid menu ID.');
      return;
    }
    if (String(req.query.force ?? '') !== 'true') {
      wpError(res, 400, 'rest_trash_not_supported', 'Menus do not support trashing. Set force=true to delete.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    await execRun(db.delete(menus).where(eq(menus.id, menu.id)));
    publicRouteCache.invalidateAll();
    res.status(200).json({ deleted: true, previous: formatWpMenu(menu) });
  });

  /** Reads and validates the item fields a client sent; an error string, or the fields. */
  const readMenuItemFields = async (
    body: Record<string, unknown>,
    existing: StoredMenuItem | null
  ): Promise<{ error: string } | { item: StoredMenuItem }> => {
    const item: StoredMenuItem = existing
      ? { ...existing }
      : { id: randomUUID(), label: '', type: 'custom', url: '', parentId: null };
    const object = typeof body.object === 'string' ? body.object : undefined;
    if (object === 'page' || object === 'post' || body.object_id !== undefined) {
      const type = object === 'page' ? 'page' : 'post';
      const ref = body.object_id;
      const { db } = getDatabase(getDbPath());
      const target = typeof ref === 'number' || (typeof ref === 'string' && /^\d+$/.test(ref.trim()))
        ? await execGet(db.select({ id: posts.id, title: posts.title }).from(posts).where(eq(posts.wpId, Number(ref))))
        : typeof ref === 'string' && ref.trim()
          ? await execGet(db.select({ id: posts.id, title: posts.title }).from(posts).where(eq(posts.id, ref.trim())))
          : undefined;
      if (!target) return { error: 'That page or post does not exist.' };
      item.type = type;
      item.refId = target.id;
      item.url = '';
      if (!item.label) item.label = target.title.slice(0, 80);
    } else if (body.url !== undefined || !existing) {
      const url = typeof body.url === 'string' ? body.url.trim() : item.url;
      if (!url || url.length > 300 || (sanitizeHref(url) === '#' && url !== '#')) {
        return { error: 'Menu links must be http(s), mailto:, tel:, # or a site path.' };
      }
      item.type = 'custom';
      item.url = url;
      delete item.refId;
    }
    if (body.title !== undefined) {
      const label = (wpText(body.title) ?? '').trim();
      if (!label || label.length > 80) return { error: 'A menu item title of up to 80 characters is required.' };
      item.label = label;
    }
    if (!item.label) return { error: 'A menu item title is required.' };
    if (body.parent !== undefined) {
      const parent = body.parent === 0 || body.parent === '0' || body.parent === null || body.parent === ''
        ? null
        : String(body.parent);
      item.parentId = parent;
    }
    return { item };
  };
  /** Parent must exist in the same menu and be top-level; the list keeps at most 200 items. */
  const menuItemProblem = (items: StoredMenuItem[], item: StoredMenuItem): string | null => {
    if (items.length > 200) return 'A menu can hold at most 200 items.';
    if (item.parentId) {
      if (item.parentId === item.id) return 'A menu item cannot sit under itself.';
      const parent = items.find((i) => i.id === item.parentId);
      if (!parent) return 'That parent menu item does not exist in this menu.';
      if (parent.parentId) return 'Submenus are one level deep: the parent must be a top-level item.';
    }
    return null;
  };
  const menuOrderOf = (body: Record<string, unknown>, fallback: number): number | null => {
    if (body.menu_order === undefined) return fallback;
    const order = Number(body.menu_order);
    return Number.isInteger(order) && order >= 0 && order <= 10000 ? order : null;
  };

  v2.post('/menu-items', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const menu = await findMenu(body.menus);
    if (!menu) {
      wpError(res, 404, 'rest_menu_invalid_id', 'Invalid menu ID.');
      return;
    }
    const read = await readMenuItemFields(body, null);
    if ('error' in read) {
      wpError(res, 400, 'rest_invalid_param', read.error);
      return;
    }
    const items = parseMenuItems(menu.itemsJson);
    const order = menuOrderOf(body, items.length);
    if (order === null) {
      wpError(res, 400, 'rest_invalid_param', 'menu_order must be a whole number of 0 or more.');
      return;
    }
    items.splice(Math.min(order, items.length), 0, read.item);
    const problem = menuItemProblem(items, read.item);
    if (problem) {
      wpError(res, 400, 'rest_invalid_param', problem);
      return;
    }
    await saveMenuItems(menu.id, items);
    res.status(201).json(await formatWpMenuItem(menu.id, read.item, items.indexOf(read.item)));
  });

  const findMenuItem = async (itemId: string) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(menus));
    for (const menu of rows) {
      const items = parseMenuItems(menu.itemsJson);
      const index = items.findIndex((i) => i.id === itemId);
      if (index >= 0) return { menu, items, index, item: items[index]! };
    }
    return null;
  };

  const handleWpMenuItemUpdate = async (req: Request, res: Response) => {
    const found = await findMenuItem(String(req.params.id));
    if (!found) {
      wpError(res, 404, 'rest_menu_item_invalid_id', 'Invalid menu item ID.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const read = await readMenuItemFields(body, found.item);
    if ('error' in read) {
      wpError(res, 400, 'rest_invalid_param', read.error);
      return;
    }
    // Moving to another menu: the parent must live in the target menu.
    let target = found.menu;
    let items = found.items;
    if (body.menus !== undefined) {
      const moved = await findMenu(body.menus);
      if (!moved) {
        wpError(res, 404, 'rest_menu_invalid_id', 'Invalid menu ID.');
        return;
      }
      if (moved.id !== found.menu.id) {
        items = parseMenuItems(moved.itemsJson);
        target = moved;
        if (body.parent === undefined) read.item.parentId = null;
      }
    }
    const without = items.filter((i) => i.id !== read.item.id);
    const order = menuOrderOf(body, target.id === found.menu.id ? found.index : without.length);
    if (order === null) {
      wpError(res, 400, 'rest_invalid_param', 'menu_order must be a whole number of 0 or more.');
      return;
    }
    without.splice(Math.min(order, without.length), 0, read.item);
    const problem = menuItemProblem(without, read.item);
    if (problem) {
      wpError(res, 400, 'rest_invalid_param', problem);
      return;
    }
    if (target.id !== found.menu.id) {
      await saveMenuItems(found.menu.id, found.items.filter((i) => i.id !== read.item.id));
    }
    await saveMenuItems(target.id, without);
    res.status(200).json(await formatWpMenuItem(target.id, read.item, without.indexOf(read.item)));
  };
  v2.post('/menu-items/:id', requirePermission('settings:manage'), handleWpMenuItemUpdate);
  v2.put('/menu-items/:id', requirePermission('settings:manage'), handleWpMenuItemUpdate);
  v2.patch('/menu-items/:id', requirePermission('settings:manage'), handleWpMenuItemUpdate);

  v2.delete('/menu-items/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const found = await findMenuItem(String(req.params.id));
    if (!found) {
      wpError(res, 404, 'rest_menu_item_invalid_id', 'Invalid menu item ID.');
      return;
    }
    if (String(req.query.force ?? '') !== 'true') {
      wpError(res, 400, 'rest_trash_not_supported', 'Menu items do not support trashing. Set force=true to delete.');
      return;
    }
    const previous = await formatWpMenuItem(found.menu.id, found.item, found.index);
    // Children move up to the top level rather than vanishing with it.
    const items = found.items
      .filter((i) => i.id !== found.item.id)
      .map((i) => (i.parentId === found.item.id ? { ...i, parentId: found.item.parentId ?? null } : i));
    await saveMenuItems(found.menu.id, items);
    res.status(200).json({ deleted: true, previous });
  });

  // Taxonomies
  const mountTaxonomy = (restBase: string, taxonomySlug: string, hierarchical: boolean, r: Router = v2) => {
    const formatTerm = async (db: ReturnType<typeof getDatabase>['db'], t: typeof terms.$inferSelect) => {

      const countRow = await execGet(
        db.select({ c: sql<number>`count(*)` }).from(postTerms)
          .innerJoin(posts, eq(postTerms.postId, posts.id))
          .where(and(eq(postTerms.termId, t.id), eq(posts.status, 'published')))
      );
      const parentWp = t.parentId
        ? ((await execGet(db.select({ wpId: terms.wpId }).from(terms).where(eq(terms.id, t.parentId))))?.wpId ?? 0)
        : 0;
      return {
        id: t.wpId ?? 0,
        count: Number(countRow?.c ?? 0),
        description: t.description ?? '',
        link: `${wpSiteUrl()}/${taxonomySlug}/${t.slug}`,
        name: t.name,
        slug: t.slug,
        taxonomy: taxonomySlug,
        parent: parentWp,
        meta: [],
      };
    };
    type TermRow = typeof terms.$inferSelect;
    const mayManageTerm = [requirePermission('taxonomies:manage')];
    const findTerm = async (db: ReturnType<typeof getDatabase>['db'], raw: string): Promise<TermRow | undefined> => {
      const text = String(raw ?? '').trim();
      if (!text) return undefined;
      const where = /^\d+$/.test(text) ? eq(terms.wpId, Number(text)) : eq(terms.id, text);
      return execGet(db.select().from(terms).where(and(where, eq(terms.taxonomySlug, taxonomySlug))));
    };
    /** Parent id from a WordPress parent value; 'bad' when it names no term of this taxonomy. */
    const resolveParent = async (db: ReturnType<typeof getDatabase>['db'], value: unknown): Promise<string | null | 'bad'> => {
      if (value === undefined || value === null || value === 0 || value === '0' || value === '') return null;
      if (!hierarchical) return 'bad';
      const parent = await findTerm(db, String(value));
      return parent ? parent.id : 'bad';
    };
    const validSlug = (slug: string) => /^[a-z0-9][a-z0-9_-]*$/.test(slug) && slug.length <= 200;

    r.get(`/${restBase}`, async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const perPage = Math.min(Math.max(Math.trunc(Number(req.query.per_page ?? 10)) || 10, 1), 100);
      const page = Math.max(Math.trunc(Number(req.query.page ?? 1)) || 1, 1);
      const search = typeof req.query.search === 'string' ? req.query.search.trim().replace(/[%_\\]/g, '') : '';
      const termOrderby = queryText(req.query.orderby) ?? 'name';
      const termOrder = queryText(req.query.order)?.toLowerCase() ?? 'asc';
      if (!['name', 'slug', 'id', 'count'].includes(termOrderby) || !['asc', 'desc'].includes(termOrder)) return invalidParam(res, 'orderby/order');
      const hideEmptyRaw = queryText(req.query.hide_empty);
      if (hideEmptyRaw !== undefined && !['true', 'false', '1', '0'].includes(hideEmptyRaw.toLowerCase())) return invalidParam(res, 'hide_empty');
      const idList = (raw: unknown): number[] | null => {
        const text = queryText(raw);
        if (text === undefined || text === '') return null;
        const ids = text.split(',').map((x) => Number(x.trim()));
        return ids.every((n) => Number.isInteger(n) && n > 0) ? ids : [];
      };
      const includeIds = idList(req.query.include);
      const excludeIds = idList(req.query.exclude);
      if (includeIds !== null && includeIds.length === 0) return invalidParam(res, 'include');
      if (excludeIds !== null && excludeIds.length === 0) return invalidParam(res, 'exclude');
      const slugFilter = queryText(req.query.slug);
      const parentRaw = queryText(req.query.parent);
      if (parentRaw !== undefined && !/^\d+$/.test(parentRaw)) return invalidParam(res, 'parent');
      const condition = search
        ? and(eq(terms.taxonomySlug, taxonomySlug), or(like(terms.name, `%${search}%`), like(terms.slug, `%${search}%`)))
        : eq(terms.taxonomySlug, taxonomySlug);
      const allRows = await execAll(
        db.select().from(terms).where(condition).orderBy((termOrder === 'desc' ? desc : asc)(termOrderby === 'slug' ? terms.slug : termOrderby === 'id' ? terms.wpId : terms.name), asc(terms.id)).limit(500)
      );
      let formatted = await Promise.all(allRows.map(async (t) => ({ row: t, out: await formatTerm(db, t) })));
      if (hideEmptyRaw !== undefined && ['true', '1'].includes(hideEmptyRaw.toLowerCase())) formatted = formatted.filter((f) => f.out.count > 0);
      if (includeIds) formatted = formatted.filter((f) => includeIds.includes(f.out.id));
      if (excludeIds) formatted = formatted.filter((f) => !excludeIds.includes(f.out.id));
      if (slugFilter) formatted = formatted.filter((f) => f.out.slug === slugFilter);
      if (parentRaw !== undefined) formatted = formatted.filter((f) => f.out.parent === Number(parentRaw));
      if (termOrderby === 'count') formatted.sort((a, b) => termOrder === 'desc' ? b.out.count - a.out.count : a.out.count - b.out.count);
      const total = formatted.length;
      const totalPages = Math.max(Math.ceil(total / perPage), 1);
      const rows = formatted.slice((page - 1) * perPage, page * perPage);
      const links: string[] = [];
      const baseLink = `/wp-json/wp/v2/${restBase}`;
      if (page > 1) links.push(`<${baseLink}?page=${page - 1}&per_page=${perPage}>; rel="prev"`);
      if (page < totalPages) links.push(`<${baseLink}?page=${page + 1}&per_page=${perPage}>; rel="next"`);
      if (links.length > 0) res.setHeader('Link', links.join(', '));
      res.setHeader('X-WP-Total', String(total));
      res.setHeader('X-WP-TotalPages', String(totalPages));
      res.status(200).json(rows.map((f) => applyFieldsFilter(f.out, req.query._fields)));
    });

    r.get(`/${restBase}/:id`, async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const term = await findTerm(db, String(req.params.id));
      if (!term) { wpError(res, 404, 'rest_term_invalid', 'Term does not exist.'); return; }
      res.status(200).json(await formatTerm(db, term));
    });

    r.post(`/${restBase}`, ...mayManageTerm, async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) { wpError(res, 400, 'rest_missing_callback_param', 'Missing parameter(s): name'); return; }
      if (name.length > 100) { wpError(res, 400, 'rest_invalid_param', 'name must be at most 100 characters.'); return; }
      const slug = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim().toLowerCase() : slugifyText(name, 200);
      if (!slug || !validSlug(slug)) { wpError(res, 400, 'rest_invalid_param', 'slug must use lowercase letters, numbers, dashes or underscores.'); return; }
      const description = typeof body.description === 'string' ? body.description : null;
      if (description !== null && description.length > 1000) { wpError(res, 400, 'rest_invalid_param', 'description must be at most 1000 characters.'); return; }
      const { db } = getDatabase(getDbPath());
      const parentId = await resolveParent(db, body.parent);
      if (parentId === 'bad') { wpError(res, 400, 'rest_invalid_param', 'parent must be a term of this taxonomy.'); return; }
      const clash = await execGet(db.select({ id: terms.id }).from(terms).where(and(eq(terms.taxonomySlug, taxonomySlug), eq(terms.slug, slug))));
      if (clash) { wpError(res, 400, 'term_exists', 'A term with the slug provided already exists in this taxonomy.'); return; }
      const id = randomUUID();
      await execRun(db.insert(terms).values({ id, taxonomySlug, name, slug, description, parentId }));
      const created = (await execGet(db.select().from(terms).where(eq(terms.id, id))))!;
      publicRouteCache.invalidateAll();
      fireHook('created_term', { termId: id, taxonomy: taxonomySlug, slug, name, parentId });
      res.status(201).json(await formatTerm(db, created));
    });

    const updateTerm = async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const term = await findTerm(db, String(req.params.id));
      if (!term) { wpError(res, 404, 'rest_term_invalid', 'Term does not exist.'); return; }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const set: Partial<TermRow> = {};
      if (body.name !== undefined) {
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 100) { wpError(res, 400, 'rest_invalid_param', 'name must be 1 to 100 characters.'); return; }
        set.name = name;
      }
      if (body.slug !== undefined) {
        const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
        if (!validSlug(slug)) { wpError(res, 400, 'rest_invalid_param', 'slug must use lowercase letters, numbers, dashes or underscores.'); return; }
        if (slug !== term.slug) {
          const clash = await execGet(db.select({ id: terms.id }).from(terms).where(and(eq(terms.taxonomySlug, taxonomySlug), eq(terms.slug, slug))));
          if (clash) { wpError(res, 400, 'term_exists', 'A term with the slug provided already exists in this taxonomy.'); return; }
        }
        set.slug = slug;
      }
      if (body.description !== undefined) {
        if (typeof body.description !== 'string' || body.description.length > 1000) { wpError(res, 400, 'rest_invalid_param', 'description must be at most 1000 characters.'); return; }
        set.description = body.description;
      }
      if (body.parent !== undefined) {
        const parentId = await resolveParent(db, body.parent);
        if (parentId === 'bad') { wpError(res, 400, 'rest_invalid_param', 'parent must be a term of this taxonomy.'); return; }
        if (parentId && (await wouldCreateTermCycle(getDatabase(getDbPath()), term.id, parentId))) {
          wpError(res, 400, 'rest_invalid_param', 'parent would make the term its own ancestor.');
          return;
        }
        set.parentId = parentId;
      }
      if (Object.keys(set).length > 0) await execRun(db.update(terms).set(set).where(eq(terms.id, term.id)));
      const updated = (await execGet(db.select().from(terms).where(eq(terms.id, term.id))))!;
      publicRouteCache.invalidateAll();
      res.status(200).json(await formatTerm(db, updated));
    };
    r.post(`/${restBase}/:id`, ...mayManageTerm, updateTerm);
    r.put(`/${restBase}/:id`, ...mayManageTerm, updateTerm);
    r.patch(`/${restBase}/:id`, ...mayManageTerm, updateTerm);

    r.delete(`/${restBase}/:id`, ...mayManageTerm, async (req: Request, res: Response) => {
      const force = ['true', '1'].includes(String(req.query.force ?? (req.body as { force?: unknown } | undefined)?.force ?? '').toLowerCase());
      if (!force) { wpError(res, 400, 'rest_trash_not_supported', 'Terms do not support trashing.'); return; }
      const { db } = getDatabase(getDbPath());
      const term = await findTerm(db, String(req.params.id));
      if (!term) { wpError(res, 404, 'rest_term_invalid', 'Term does not exist.'); return; }
      const previous = await formatTerm(db, term);
      await execTransaction(db, async (tx) => {
        // Children move up to the deleted term's parent; post links go with it.
        await execRun(tx.update(terms).set({ parentId: term.parentId }).where(eq(terms.parentId, term.id)));
        await execRun(tx.delete(postTerms).where(eq(postTerms.termId, term.id)));
        await execRun(tx.delete(terms).where(eq(terms.id, term.id)));
      });
      publicRouteCache.invalidateAll();
      fireHook('delete_term', { termId: term.id, taxonomy: taxonomySlug, slug: term.slug, name: term.name, parentId: term.parentId });
      res.status(200).json({ deleted: true, previous });
    });
  };
  mountTaxonomy('categories', 'category', true);
  mountTaxonomy('tags', 'post_tag', false);

  // Menus (read-only WordPress shape; writing stays on /api/v1/menus).
  // Mayo menu ids are UUIDs, so `id` is that UUID, not a WordPress integer.
  type MenuItem = { id: string; label: string; type?: string; url?: string; refId?: string; parentId?: string | null };
  const parseMenuItemsList = (raw: string): MenuItem[] => {
    try { const v = JSON.parse(raw) as unknown; return Array.isArray(v) ? (v as MenuItem[]) : []; } catch { return []; }
  };
  const formatMenu = (m: typeof menus.$inferSelect) => ({
    id: m.id,
    name: m.name,
    slug: m.slug,
    description: '',
    locations: m.location === 'none' ? [] : [m.location],
    auto_add: false,
  });
  v2.get('/menus', requirePermission('posts:read'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(menus).orderBy(asc(menus.name)));
    res.setHeader('X-WP-Total', String(rows.length));
    res.setHeader('X-WP-TotalPages', '1');
    res.status(200).json(rows.map((m) => applyFieldsFilter(formatMenu(m), req.query._fields)));
  });
  v2.get('/menus/:id', requirePermission('posts:read'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const raw = String(req.params.id);
    const row = await execGet(db.select().from(menus).where(or(eq(menus.id, raw), eq(menus.slug, raw))));
    if (!row) { wpError(res, 404, 'rest_menu_invalid', 'Menu does not exist.'); return; }
    res.status(200).json(formatMenu(row));
  });
  v2.get('/menu-locations', async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(menus));
    const at = (loc: string) => rows.find((m) => m.location === loc)?.id ?? 0;
    res.status(200).json({
      header: { name: 'Header', description: 'Header menu', menu: at('header') },
      footer: { name: 'Footer', description: 'Footer menu', menu: at('footer') },
    });
  });
  v2.get('/menu-items', requirePermission('posts:read'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const wanted = typeof req.query.menus === 'string' ? req.query.menus.split(',').map((x) => x.trim()).filter(Boolean) : [];
    const rows = await execAll(db.select().from(menus).orderBy(asc(menus.name)));
    const chosen = wanted.length ? rows.filter((m) => wanted.includes(m.id) || wanted.includes(m.slug)) : rows;
    const out: Array<Record<string, unknown>> = [];
    for (const menu of chosen) {
      const items = parseMenuItemsList(menu.itemsJson);
      for (const [index, item] of items.entries()) {
        let url = item.url ?? '';
        let objectId = 0;
        if ((item.type === 'page' || item.type === 'post') && item.refId) {
          const target = await execGet(db.select({ wpId: posts.wpId, slug: posts.slug, postTypeSlug: posts.postTypeSlug, status: posts.status }).from(posts).where(eq(posts.id, item.refId)));
          if (target && target.status === 'published') {
            objectId = target.wpId ?? 0;
            url = target.postTypeSlug === 'page' ? `/${target.slug}` : `/${target.postTypeSlug}/${target.slug}`;
          } else {
            url = '';
          }
        }
        out.push({
          id: `${menu.id}:${item.id}`,
          title: { rendered: escapeHtml(item.label) },
          url,
          status: 'publish',
          attr_title: '',
          description: '',
          type: item.type === 'custom' || !item.type ? 'custom' : 'post_type',
          type_label: item.type === 'page' ? 'Page' : item.type === 'post' ? 'Post' : 'Custom Link',
          object: item.type === 'page' || item.type === 'post' ? item.type : 'custom',
          object_id: objectId,
          parent: item.parentId ? `${menu.id}:${item.parentId}` : 0,
          menu_order: index + 1,
          target: '',
          classes: [],
          xfn: [],
          menus: menu.id,
        });
      }
    }
    const perPage = Math.min(Math.max(Math.trunc(Number(req.query.per_page ?? 100)) || 100, 1), 100);
    const page = Math.max(Math.trunc(Number(req.query.page ?? 1)) || 1, 1);
    res.setHeader('X-WP-Total', String(out.length));
    res.setHeader('X-WP-TotalPages', String(Math.max(Math.ceil(out.length / perPage), 1)));
    res.status(200).json(out.slice((page - 1) * perPage, page * perPage));
  });

  // Media (GET + raw-body upload with Content-Disposition)
  // A visitor, or a signed-in user who cannot upload, gets only the files that a public, published post shows
  // (its featured image, or a file named in its text); the media library is for those who manage it.
  const formatWpMedia = async (
    m: typeof mediaAssets.$inferSelect,
    timezone: string,
    authorWpId = 0
  ): Promise<Record<string, unknown>> => ({
    id: m.wpId ?? 0,
    ...wpDates('date', m.createdAt, timezone),
    slug: m.fileName,
    status: 'inherit',
    type: 'attachment',
    title: { rendered: m.originalName },
    author: authorWpId,
    caption: { rendered: '' },
    description: { rendered: '' },
    alt_text: m.altText ?? '',
    media_type: m.mimeType.startsWith('image/') ? 'image'
      : m.mimeType.startsWith('video/') ? 'video'
      : m.mimeType.startsWith('audio/') ? 'audio' : 'file',
    mime_type: m.mimeType,
    media_details: { width: m.width ?? undefined, height: m.height ?? undefined, file: m.fileName },
    source_url: mediaPublicUrl(m.fileName),
  });

  // Media list filters: ?search= (file name, original name, alt text),
  // ?media_type=image|video|audio|file, ?mime_type= (exact, or a family like
  // `image`), ?include=/?exclude=, ?author=<wp id>, ?after=/?before=,
  // ?orderby=date|title|slug|id with ?order=, ?per_page=/?page=, ?_fields=.
  // The visibility rule below is unchanged: managers see the library, a
  // visitor only files a public published post shows.
  v2.get('/media', optionalAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const user = req.userSession?.user;
    const manages = !!user && (user.permissions.includes('media:upload') || user.roleId === 'super-admin');
    const { perPage, page } = pagingParams(req);
    const include = idListParam(req.query.include);
    const exclude = idListParam(req.query.exclude);
    if (include === null || exclude === null) return invalidParam(res, 'include/exclude');
    const orderby = queryText(req.query.orderby) ?? 'date';
    const order = queryText(req.query.order)?.toLowerCase() ?? 'desc';
    if (!['date', 'title', 'slug', 'id'].includes(orderby) || !['asc', 'desc'].includes(order)) {
      return invalidParam(res, 'orderby/order');
    }
    const mediaType = queryText(req.query.media_type);
    if (mediaType !== undefined && !['image', 'video', 'audio', 'file'].includes(mediaType)) {
      return invalidParam(res, 'media_type');
    }
    const mimeType = queryText(req.query.mime_type)?.toLowerCase();
    if (mimeType !== undefined && !/^[a-z0-9.+-]+(\/[a-z0-9.+-]+)?$/.test(mimeType)) return invalidParam(res, 'mime_type');
    const authorParam = queryText(req.query.author);
    if (authorParam !== undefined && !/^\d+$/.test(authorParam)) return invalidParam(res, 'author');
    const after = await dateParam(req.query.after);
    const before = await dateParam(req.query.before);
    if (after === null || before === null) return invalidParam(res, 'after/before');
    const pattern = searchPattern(req.query.search);

    const conditions: SQL[] = [isNull(mediaAssets.deletedAt)];
    if (pattern) {
      conditions.push(or(
        like(mediaAssets.originalName, pattern),
        like(mediaAssets.fileName, pattern),
        like(mediaAssets.altText, pattern)
      )!);
    }
    if (mediaType === 'file') {
      conditions.push(sql`${mediaAssets.mimeType} not like 'image/%' and ${mediaAssets.mimeType} not like 'video/%' and ${mediaAssets.mimeType} not like 'audio/%'`);
    } else if (mediaType) {
      conditions.push(like(mediaAssets.mimeType, `${mediaType}/%`));
    }
    if (mimeType) {
      conditions.push(mimeType.includes('/') ? eq(mediaAssets.mimeType, mimeType) : like(mediaAssets.mimeType, `${mimeType}/%`));
    }
    if (include) conditions.push(inArray(mediaAssets.wpId, include));
    if (exclude) conditions.push(notInArray(mediaAssets.wpId, exclude));
    if (authorParam !== undefined) {
      const author = await execGet(db.select({ id: users.id }).from(users).where(eq(users.wpId, Number(authorParam))));
      conditions.push(author ? eq(mediaAssets.uploadedBy, author.id) : sql`1 = 0`);
    }
    const authorExclude = idListParam(req.query.author_exclude);
    if (authorExclude === null) return invalidParam(res, 'author_exclude');
    if (authorExclude) {
      const excluded = await execAll(db.select({ id: users.id }).from(users).where(inArray(users.wpId, authorExclude)));
      if (excluded.length) conditions.push(notInArray(mediaAssets.uploadedBy, excluded.map((u) => u.id)));
    }
    if (after) conditions.push(gt(mediaAssets.createdAt, after));
    if (before) conditions.push(lt(mediaAssets.createdAt, before));
    const where = and(...conditions);
    const dir = order === 'asc' ? asc : desc;
    const sortColumn = orderby === 'title' ? mediaAssets.originalName
      : orderby === 'slug' ? mediaAssets.fileName
      : orderby === 'id' ? mediaAssets.wpId
      : mediaAssets.createdAt;
    const sort = [dir(sortColumn), asc(mediaAssets.id)];

    let rows: Array<typeof mediaAssets.$inferSelect>;
    let total: number;
    if (manages) {
      total = Number((await execGet(db.select({ c: sql<number>`count(*)` }).from(mediaAssets).where(where)))?.c ?? 0);
      rows = await execAll(
        db.select().from(mediaAssets).where(where)
          .orderBy(dir(sortColumn), asc(mediaAssets.id))
          .limit(perPage).offset((page - 1) * perPage)
      );
    } else {
      // Public callers only see files a published post shows; scan the
      // filtered list (capped, so totals on huge libraries are a floor).
      const shown: Array<typeof mediaAssets.$inferSelect> = [];
      for (let offset = 0; offset < 2000; offset += 100) {
        const batch = await execAll(
          db.select().from(mediaAssets).where(where)
            .orderBy(dir(sortColumn), asc(mediaAssets.id))
            .limit(100).offset(offset)
        );
        if (batch.length === 0) break;
        for (const m of batch) {
          const visible = await execGet(
            db
              .select({ id: posts.id })
              .from(posts)
              .where(
                and(
                  eq(posts.status, 'published'),
                  eq(posts.visibility, 'public'),
                  or(eq(posts.featuredImageId, m.id), like(posts.contentBlocks, `%${m.fileName}%`))
                )
              )
              .limit(1)
          );
          if (visible) shown.push(m);
        }
        if (batch.length < 100) break;
      }
      total = shown.length;
      rows = shown.slice((page - 1) * perPage, page * perPage);
    }

    const authorIds = [...new Set(rows.map((m) => m.uploadedBy))];
    const authorRows = authorIds.length
      ? await execAll(db.select({ id: users.id, wpId: users.wpId }).from(users).where(inArray(users.id, authorIds)))
      : [];
    const authorWpMap = new Map(authorRows.map((a) => [a.id, a.wpId ?? 0]));
    const timezone = await siteTimeZone();
    res.setHeader('X-WP-Total', String(total));
    res.setHeader('X-WP-TotalPages', String(Math.max(Math.ceil(total / perPage), 1)));
    res.status(200).json(
      await Promise.all(rows.map(async (m) =>
        applyFieldsFilter(await formatWpMedia(m, timezone, authorWpMap.get(m.uploadedBy) ?? 0), req.query._fields)
      ))
    );
  });

  v2.post(
    '/media',
    requirePermission('media:upload'),
    express.raw({ type: '*/*', limit: '25mb' }),
    async (req: Request, res: Response) => {
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buf.length === 0) {
        wpError(res, 400, 'rest_upload_no_data', 'No media binary data provided.');
        return;
      }
      const disp = req.get('content-disposition') ?? '';
      const fnMatch = disp.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
      const originalName = fnMatch?.[1]?.trim() || 'upload.bin';

      try {
        const { db } = getDatabase(getDbPath());
        const asset = await processAndStoreMedia(db, {
          buffer: buf,
          originalName,
          declaredMime: req.get('content-type'),
          uploadedBy: req.userSession!.user.id,
          uploadsDir: getUploadsDir(),
        });
        const mediaRow = await execGet(
          db
            .select({ wpId: mediaAssets.wpId })
            .from(mediaAssets)
            .where(eq(mediaAssets.id, asset.id))
        );
        res.status(201).json({
          id: mediaRow?.wpId ?? 0,
          ...wpDates('date', asset.createdAt, await siteTimeZone()),
          slug: asset.fileName,
          title: { rendered: asset.originalName },
          mime_type: asset.mimeType,
          alt_text: asset.altText ?? '',
          source_url: asset.url,
        });
      } catch (err) {
        if (err instanceof MediaError) {
          wpError(res, err.httpStatus, 'rest_upload_error', err.message);
          return;
        }
        wpError(res, 500, 'rest_upload_error', 'Failed to store media upload.');
      }
    }
  );

  // One media file: read (same visibility rule as the list), update its words, trash or purge.
  const findMedia = async (db: ReturnType<typeof getDatabase>['db'], raw: string) =>
    execGet(
      db
        .select()
        .from(mediaAssets)
        .where(/^\d+$/.test(raw) ? eq(mediaAssets.wpId, Number(raw)) : eq(mediaAssets.id, raw))
    );
  const formatMedia = async (m: typeof mediaAssets.$inferSelect) => {
    let words: { title?: string | null; caption?: string | null; description?: string | null } = {};
    try {
      words = JSON.parse(m.variantsJson ?? '{}') as typeof words;
    } catch { /* unreadable variants: words stay empty */ }
    return {
      id: m.wpId ?? 0,
      ...wpDates('date', m.createdAt, await siteTimeZone()),
      slug: m.fileName,
      status: m.deletedAt ? 'trash' : 'inherit',
      type: 'attachment',
      title: { rendered: words.title ?? m.originalName },
      caption: { rendered: words.caption ?? '' },
      description: { rendered: words.description ?? '' },
      mime_type: m.mimeType,
      media_type: m.mimeType.startsWith('image/') ? 'image' : m.mimeType.startsWith('audio/') ? 'audio' : m.mimeType.startsWith('video/') ? 'video' : 'file',
      alt_text: m.altText ?? '',
      source_url: mediaPublicUrl(m.fileName),
    };
  };
  v2.get('/media/:id', optionalAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const m = await findMedia(db, String(req.params.id));
    const user = req.userSession?.user;
    const manages = !!user && (user.permissions.includes('media:upload') || user.roleId === 'super-admin');
    if (!m || m.deletedAt) {
      wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
      return;
    }
    if (!manages) {
      const shown = await execGet(
        db
          .select({ id: posts.id })
          .from(posts)
          .where(
            and(
              eq(posts.status, 'published'),
              eq(posts.visibility, 'public'),
              or(eq(posts.featuredImageId, m.id), like(posts.contentBlocks, `%${m.fileName}%`))
            )
          )
          .limit(1)
      );
      if (!shown) {
        wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
        return;
      }
    }
    res.status(200).json(await formatMedia(m));
  });

  const updateMedia = async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const m = await findMedia(db, String(req.params.id));
    if (!m) {
      wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: { altText?: string; title?: string; caption?: string; description?: string } = {};
    const fields = [
      ['alt_text', 'altText', 1000],
      ['title', 'title', 500],
      ['caption', 'caption', 2000],
      ['description', 'description', 5000],
    ] as const;
    for (const [wpName, key, max] of fields) {
      if (body[wpName] === undefined) continue;
      const value = wpText(body[wpName]);
      if (value === undefined || value.length > max) {
        wpError(res, 400, 'rest_invalid_param', `Invalid parameter(s): ${wpName}.`);
        return;
      }
      patch[key] = value;
    }
    if (Object.keys(patch).length === 0) {
      wpError(res, 400, 'rest_missing_callback_param', 'Missing parameter(s): alt_text, title, caption or description.');
      return;
    }
    const user = req.userSession!.user;
    const ownerId = user.roleId === 'super-admin' || user.permissions.includes('media:delete') ? undefined : user.id;
    try {
      await updateMediaMetadata(db, m.id, patch, ownerId);
    } catch (err) {
      if (err instanceof MediaError) {
        wpError(res, err.httpStatus, 'rest_cannot_update', err.message);
        return;
      }
      throw err;
    }
    const updated = (await findMedia(db, String(req.params.id)))!;
    res.status(200).json(await formatMedia(updated));
  };
  v2.post('/media/:id', requirePermission('media:upload'), updateMedia);
  v2.patch('/media/:id', requirePermission('media:upload'), updateMedia);
  v2.put('/media/:id', requirePermission('media:upload'), updateMedia);

  // WordPress deletes attachments forever with force=true and trashes without it.
  // Mayo keeps its safer rule: force only purges a file already in the trash.
  v2.delete('/media/:id', requirePermission('media:delete'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const m = await findMedia(db, String(req.params.id));
    if (!m) {
      wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
      return;
    }
    const force = req.query.force === 'true' || req.query.force === '1' || req.body?.force === true;
    const previous = await formatMedia(m);
    try {
      if (force) {
        await deleteMediaAsset(db, m.id, getUploadsDir(), undefined, { requireTrashed: true });
        fireHook('delete_attachment', { mediaId: m.id });
      } else {
        await trashMediaAsset(db, m.id);
      }
    } catch (err) {
      if (err instanceof MediaError) {
        wpError(res, err.httpStatus, 'rest_cannot_delete', err.message);
        return;
      }
      throw err;
    }
    publicRouteCache.invalidateAll();
    res.status(200).json({ deleted: true, previous });
  });

  // Search across published content, the WordPress way: ?search=, ?type=post
  // (the only type Mayo answers), ?subtype=post|page|<custom type>|any,
  // ?per_page=/?page=. Only published posts are ever returned, and a
  // members-only or password post matches on its title alone.
  v2.get('/search', optionalAuth(), async (req: Request, res: Response) => {
    const type = queryText(req.query.type) ?? 'post';
    if (type !== 'post') return invalidParam(res, 'type');
    const subtype = queryText(req.query.subtype) ?? 'any';
    const { perPage, page } = pagingParams(req);
    const pattern = searchPattern(req.query.search);
    const { db } = getDatabase(getDbPath());
    const conditions: SQL[] = [eq(posts.status, 'published')];
    if (subtype !== 'any') conditions.push(eq(posts.postTypeSlug, subtype));
    if (pattern) {
      conditions.push(or(
        like(posts.title, pattern),
        and(eq(posts.visibility, 'public'), or(like(posts.excerpt, pattern), like(posts.contentBlocks, pattern)))
      )!);
    }
    const where = and(...conditions);
    const countRow = await execGet(db.select({ c: sql<number>`count(*)` }).from(posts).where(where));
    const total = Number(countRow?.c ?? 0);
    const rows = await execAll(
      db.select({ wpId: posts.wpId, title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug })
        .from(posts).where(where)
        .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
        .limit(perPage).offset((page - 1) * perPage)
    );
    const siteUrl = wpSiteUrl();
    res.setHeader('X-WP-Total', String(total));
    res.setHeader('X-WP-TotalPages', String(Math.max(Math.ceil(total / perPage), 1)));
    res.status(200).json(rows.map((r) => applyFieldsFilter({
      id: r.wpId ?? 0,
      title: r.title,
      url: r.postTypeSlug === 'page' ? `${siteUrl}/${r.slug}` : `${siteUrl}/${r.postTypeSlug}/${r.slug}`,
      type: 'post',
      subtype: r.postTypeSlug,
    }, req.query._fields)));
  });

  // Comments, read-only in the WP shape (writing stays on /api/v1/comments,
  // with its honeypot, rate limit and moderation rules). A visitor sees
  // approved comments on published posts only and never an email address;
  // a moderator (comments:moderate) may ask for hold/spam/trash/all and
  // sees author_email. Mayo comment ids are UUIDs, so `id` is that string.
  const WP_COMMENT_STATUSES: Record<string, string> = {
    approve: 'approved', approved: 'approved', hold: 'pending', pending: 'pending', spam: 'spam', trash: 'trash',
  };
  const toWpCommentStatus = (status: string): string =>
    status === 'approved' ? 'approved' : status === 'pending' ? 'hold' : status;
  const formatWpCommentRow = (
    c: typeof comments.$inferSelect,
    postWpId: number,
    timezone: string,
    moderator: boolean,
    authorWpId = 0
  ): Record<string, unknown> => ({
    id: c.id,
    post: postWpId,
    parent: c.parentId ?? 0,
    author: authorWpId,
    author_name: c.authorName,
    ...(moderator ? { author_email: c.authorEmail } : {}),
    ...wpDates('date', c.createdAt, timezone),
    content: { rendered: `<p>${escapeHtml(c.content)}</p>` },
    status: toWpCommentStatus(c.status),
    type: 'comment',
  });
  const mayModerate = (req: Request): boolean => {
    const user = req.userSession?.user;
    return Boolean(user) && (user!.roleId === 'super-admin' || user!.permissions.includes('comments:moderate'));
  };

  v2.get('/comments', optionalAuth(), async (req: Request, res: Response) => {
    const moderator = mayModerate(req);
    const statusParam = queryText(req.query.status) ?? 'approve';
    if (statusParam !== 'all' && !(statusParam in WP_COMMENT_STATUSES)) return invalidParam(res, 'status');
    const orderby = queryText(req.query.orderby) ?? 'date';
    const order = queryText(req.query.order)?.toLowerCase() ?? 'desc';
    if (!['date', 'id'].includes(orderby) || !['asc', 'desc'].includes(order)) return invalidParam(res, 'orderby/order');
    const { perPage, page } = pagingParams(req);
    const { db } = getDatabase(getDbPath());
    const conditions: SQL[] = [];
    if (!moderator && statusParam !== 'approve' && statusParam !== 'approved') {
      conditions.push(sql`1 = 0`); // held/spam/trash are moderator-only; answer empty, never the approved list
    } else if (statusParam !== 'all') {
      const wanted = WP_COMMENT_STATUSES[statusParam]!;
      conditions.push(eq(comments.status, wanted as 'approved' | 'pending' | 'spam' | 'trash'));
    }
    if (!moderator) conditions.push(eq(posts.status, 'published'));
    const postParam = queryText(req.query.post);
    if (postParam !== undefined) {
      if (!/^\d+$/.test(postParam)) return invalidParam(res, 'post');
      conditions.push(eq(posts.wpId, Number(postParam)));
    }
    const parentParam = queryText(req.query.parent);
    if (parentParam !== undefined) {
      conditions.push(parentParam === '0' ? isNull(comments.parentId) : eq(comments.parentId, parentParam));
    }
    const pattern = searchPattern(req.query.search);
    if (pattern) {
      conditions.push(moderator
        ? or(like(comments.content, pattern), like(comments.authorName, pattern), like(comments.authorEmail, pattern))!
        : or(like(comments.content, pattern), like(comments.authorName, pattern))!);
    }
    const uuidInclude = slugListParam(req.query.include);
    if (uuidInclude) conditions.push(inArray(comments.id, uuidInclude));
    const after = await dateParam(req.query.after);
    const before = await dateParam(req.query.before);
    if (after === null || before === null) return invalidParam(res, 'after/before');
    if (after) conditions.push(gt(comments.createdAt, after));
    if (before) conditions.push(lt(comments.createdAt, before));
    const authorParam = queryText(req.query.author);
    if (authorParam !== undefined) {
      if (!/^\d+$/.test(authorParam)) return invalidParam(res, 'author');
      const author = await execGet(db.select({ id: users.id }).from(users).where(eq(users.wpId, Number(authorParam))));
      conditions.push(author ? eq(comments.userId, author.id) : sql`1 = 0`);
    }
    const where = conditions.length ? and(...conditions) : undefined;
    const dir = order === 'asc' ? asc : desc;
    const sort = orderby === 'id' ? [dir(comments.id)] : [dir(comments.createdAt), desc(comments.id)];
    const countRow = await execGet(
      db.select({ c: sql<number>`count(*)` }).from(comments)
        .innerJoin(posts, eq(comments.postId, posts.id)).where(where)
    );
    const total = Number(countRow?.c ?? 0);
    const rows = await execAll(
      db.select({ comment: comments, postWpId: posts.wpId, authorWpId: users.wpId }).from(comments)
        .innerJoin(posts, eq(comments.postId, posts.id))
        .leftJoin(users, eq(comments.userId, users.id)).where(where)
        .orderBy(...sort).limit(perPage).offset((page - 1) * perPage)
    );
    const timezone = await siteTimeZone();
    res.setHeader('X-WP-Total', String(total));
    res.setHeader('X-WP-TotalPages', String(Math.max(Math.ceil(total / perPage), 1)));
    res.status(200).json(rows.map((r) =>
      applyFieldsFilter(formatWpCommentRow(r.comment, r.postWpId ?? 0, timezone, moderator, r.authorWpId ?? 0), req.query._fields)
    ));
  });

  v2.get('/comments/:id', optionalAuth(), async (req: Request, res: Response) => {
    const moderator = mayModerate(req);
    const { db } = getDatabase(getDbPath());
    const row = await execGet(
      db.select({ comment: comments, postWpId: posts.wpId, postStatus: posts.status, authorWpId: users.wpId }).from(comments)
        .innerJoin(posts, eq(comments.postId, posts.id))
        .leftJoin(users, eq(comments.userId, users.id))
        .where(eq(comments.id, String(req.params.id)))
    );
    if (!row || (!moderator && (row.comment.status !== 'approved' || row.postStatus !== 'published'))) {
      wpError(res, 404, 'rest_comment_invalid_id', 'Invalid comment ID.');
      return;
    }
    res.status(200).json(applyFieldsFilter(
      formatWpCommentRow(row.comment, row.postWpId ?? 0, await siteTimeZone(), moderator, row.authorWpId ?? 0),
      req.query._fields
    ));
  });

  // Posts & Pages
  const mountPostTypeEndpoints = (restBase: string, postTypeSlug: string, r: Router = v2) => {
    // Post list filters (WordPress names): ?search=, ?slug=a,b, ?author= /
    // ?author_exclude=, ?categories= / ?categories_exclude=, ?tags= /
    // ?tags_exclude=, ?sticky=, ?parent= / ?parent_exclude= (0 = top level),
    // ?include= / ?exclude=, ?after= / ?before= (published date),
    // ?modified_after= / ?modified_before=, ?status=a,b, ?context=embed.
    // An invalid value answers 400 instead of being silently ignored, which
    // used to return the unfiltered list. Ordering stays sticky/newest here.
    r.get(`/${restBase}`, optionalAuth(), async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const { perPage, page } = pagingParams(req);
      const statusParam = queryText(req.query.status);
      const knownStatuses = ['publish', 'future', 'draft', 'pending', 'private', 'archived', 'trash', 'published', 'scheduled'];
      const statusNames = statusParam ? statusParam.split(',').map((v) => v.trim()).filter(Boolean) : ['publish'];
      if (statusNames.length === 0 || statusNames.some((v) => !knownStatuses.includes(v))) {
        return invalidParam(res, 'status');
      }
      const requestedStatuses = [...new Set(statusNames.map((v) => toInternalStatus(v)))];
      const contextParam = queryText(req.query.context) ?? 'view';
      if (!['view', 'edit', 'embed'].includes(contextParam)) return invalidParam(res, 'context');
      const context = contextParam === 'edit' ? 'edit' : 'view';
      const embed = req.query._embed !== undefined || contextParam === 'embed';

      const include = idListParam(req.query.include);
      const exclude = idListParam(req.query.exclude);
      const authorIdsParam = idListParam(req.query.author);
      const authorExclude = idListParam(req.query.author_exclude);
      const parentParam = idListParam(req.query.parent);
      const parentExclude = idListParam(req.query.parent_exclude);
      const sticky = boolParam(req.query.sticky);
      if ([include, exclude, authorIdsParam, authorExclude, parentParam, parentExclude, sticky].some((v) => v === null)) {
        return invalidParam(res, 'include/exclude/author/parent/sticky');
      }
      const after = await dateParam(req.query.after);
      const before = await dateParam(req.query.before);
      const modifiedAfter = await dateParam(req.query.modified_after);
      const modifiedBefore = await dateParam(req.query.modified_before);
      if ([after, before, modifiedAfter, modifiedBefore].some((v) => v === null)) {
        return invalidParam(res, 'after/before/modified_after/modified_before');
      }

      // Authors/contributors may list non-public posts, and the raw text of any post, but only their own: edit
      // context has no members-only lock (the single-post route has the same rule).
      let ownerOnly: string | null = null;
      if (requestedStatuses.some((v) => v !== 'published') || context === 'edit') {
        const user = req.userSession?.user;
        const canManageAll = !!user && can(user, 'posts:edit-others');
        if (!user || (!canManageAll && !user.permissions.includes('posts:create'))) {
          wpError(res, 401, 'rest_forbidden', 'Authentication required for non-public queries.');
          return;
        }
        if (!canManageAll) ownerOnly = user.id;
      }

      const conditions: SQL[] = [
        eq(posts.postTypeSlug, postTypeSlug),
        inArray(posts.status, requestedStatuses),
      ];
      if (ownerOnly) conditions.push(eq(posts.authorId, ownerOnly));
      const pattern = searchPattern(req.query.search);
      if (pattern) {
        // The body of a members-only or password post is never searched: a
        // match would leak that the words are in there.
        conditions.push(or(
          like(posts.title, pattern),
          like(posts.excerpt, pattern),
          and(eq(posts.visibility, 'public'), like(posts.contentBlocks, pattern))
        )!);
      }
      const slugs = slugListParam(req.query.slug);
      if (slugs) conditions.push(inArray(posts.slug, slugs));
      if (sticky !== undefined && sticky !== null) conditions.push(eq(posts.isSticky, sticky));
      if (include) conditions.push(inArray(posts.wpId, include));
      if (exclude) conditions.push(notInArray(posts.wpId, exclude));
      const resolveUsers = async (wpIds: number[]): Promise<string[]> => {
        if (wpIds.length === 0) return [];
        const rows = await execAll(db.select({ id: users.id }).from(users).where(inArray(users.wpId, wpIds)));
        return rows.map((r) => r.id);
      };
      if (authorIdsParam) {
        const ids = await resolveUsers(authorIdsParam);
        conditions.push(ids.length ? inArray(posts.authorId, ids) : sql`1 = 0`);
      }
      if (authorExclude) {
        const ids = await resolveUsers(authorExclude);
        if (ids.length) conditions.push(notInArray(posts.authorId, ids));
      }
      const resolveParents = async (wpIds: number[]): Promise<Array<string | null>> => {
        const out: Array<string | null> = [];
        const numeric = wpIds.filter((v) => v !== 0);
        if (wpIds.includes(0)) out.push(null);
        if (numeric.length) {
          const rows = await execAll(db.select({ id: posts.id }).from(posts).where(inArray(posts.wpId, numeric)));
          out.push(...rows.map((r) => r.id));
        }
        return out;
      };
      if (parentParam) {
        const ids = await resolveParents(parentParam);
        const parts = ids.map((id) => (id === null ? isNull(posts.parentId) : eq(posts.parentId, id)));
        conditions.push(parts.length ? or(...parts)! : sql`1 = 0`);
      }
      if (parentExclude) {
        const ids = await resolveParents(parentExclude);
        for (const id of ids) {
          conditions.push(id === null ? isNotNull(posts.parentId) : or(isNull(posts.parentId), ne(posts.parentId, id))!);
        }
      }
      // Category/tag filters by WP term id, through the join table.
      for (const [param, taxonomy, negate] of [
        ['categories', 'category', false],
        ['categories_exclude', 'category', true],
        ['tags', 'post_tag', false],
        ['tags_exclude', 'post_tag', true],
      ] as const) {
        const wanted = idListParam(req.query[param]);
        if (wanted === null) return invalidParam(res, param);
        if (!wanted) continue;
        const termRows = await execAll(
          db.select({ id: terms.id }).from(terms)
            .where(and(eq(terms.taxonomySlug, taxonomy), inArray(terms.wpId, wanted)))
        );
        if (termRows.length === 0) {
          if (!negate) conditions.push(sql`1 = 0`);
          continue;
        }
        const linked = await execAll(
          db.selectDistinct({ postId: postTerms.postId }).from(postTerms)
            .where(inArray(postTerms.termId, termRows.map((t) => t.id)))
        );
        const linkedIds = linked.map((l) => l.postId);
        if (negate) {
          if (linkedIds.length) conditions.push(notInArray(posts.id, linkedIds));
        } else {
          conditions.push(linkedIds.length ? inArray(posts.id, linkedIds) : sql`1 = 0`);
        }
      }
      const publishedAt = sql`coalesce(${posts.publishedAt}, ${posts.createdAt})`;
      if (after) conditions.push(sql`${publishedAt} > ${after}`);
      if (before) conditions.push(sql`${publishedAt} < ${before}`);
      if (modifiedAfter) conditions.push(gt(posts.updatedAt, modifiedAfter));
      if (modifiedBefore) conditions.push(lt(posts.updatedAt, modifiedBefore));
      const condition = and(...conditions);
      const orderbyRaw = queryText(req.query.orderby);
      const orderRaw = queryText(req.query.order)?.toLowerCase();
      const sortable: Record<string, typeof posts.title | typeof posts.createdAt | typeof posts.updatedAt | typeof posts.publishedAt | typeof posts.menuOrder | typeof posts.slug> = {
        title: posts.title, date: posts.publishedAt, modified: posts.updatedAt, menu_order: posts.menuOrder, slug: posts.slug, id: posts.createdAt,
      };
      if ((orderbyRaw !== undefined && !['title', 'date', 'modified', 'slug', 'id'].includes(orderbyRaw)) || (orderRaw !== undefined && !['asc', 'desc'].includes(orderRaw))) {
        return invalidParam(res, 'orderby/order');
      }
      const orderby = orderbyRaw && sortable[orderbyRaw] ? orderbyRaw : undefined;
      const order = orderRaw === 'asc' ? 'asc' : 'desc';
      const countRow = await execGet(db.select({ c: sql<number>`count(*)` }).from(posts).where(condition));
      const total = Number(countRow?.c ?? 0);
      const totalPages = Math.max(Math.ceil(total / perPage), 1);

      const rows = await execAll(
        db
          .select()
          .from(posts)
          .where(condition)
          .orderBy(
            ...(orderby
              ? [(order === 'asc' ? asc : desc)(sortable[orderby]!), asc(posts.title), asc(posts.id)]
              : [desc(posts.isSticky), desc(posts.publishedAt), desc(posts.createdAt)])
          )
          .limit(perPage)
          .offset((page - 1) * perPage)
      );

      const siteUrl = wpSiteUrl();

      const postIds = rows.map((r) => r.id);
      const termRowsAll =
        postIds.length > 0
          ? await execAll(
              db
                .select({
                  postId: postTerms.postId,
                  id: terms.id,
                  wpId: terms.wpId,
                  taxonomySlug: terms.taxonomySlug,
                  name: terms.name,
                  slug: terms.slug,
                })
                .from(postTerms)
                .innerJoin(terms, eq(postTerms.termId, terms.id))
                .where(inArray(postTerms.postId, postIds))
            )
          : [];

      const authorIds = [...new Set(rows.map((r) => r.authorId))];
      const authorRows =
        authorIds.length > 0
          ? await execAll(
              db
                .select({
                  id: users.id,
                  wpId: users.wpId,
                  displayName: users.displayName,
                  username: users.username,
                })
                .from(users)
                .where(inArray(users.id, authorIds))
            )
          : [];
      const authorMap = new Map(authorRows.map((a) => [a.id, a]));

      const mediaIds = [...new Set(rows.map((r) => r.featuredImageId).filter((m): m is string => Boolean(m)))];
      const mediaRows =
        mediaIds.length > 0
          ? await execAll(
              db
                .select({ id: mediaAssets.id, wpId: mediaAssets.wpId })
                .from(mediaAssets)
                .where(inArray(mediaAssets.id, mediaIds))
            )
          : [];
      const mediaWpMap = new Map(mediaRows.map((m) => [m.id, m.wpId ?? 0]));

      const parentPostIds = [...new Set(rows.map((r) => r.parentId).filter((p): p is string => Boolean(p)))];
      const parentPostRows =
        parentPostIds.length > 0
          ? await execAll(
              db
                .select({ id: posts.id, wpId: posts.wpId })
                .from(posts)
                .where(inArray(posts.id, parentPostIds))
            )
          : [];
      const parentWpMap = new Map(parentPostRows.map((p) => [p.id, p.wpId ?? 0]));

      const formatted = await Promise.all(
        rows.map(async (r) => {
          const item = await formatWpPost(r, {
            siteUrl,
            context,
            embed,
            authorRow: authorMap.get(r.authorId),
            featuredMediaWpId: r.featuredImageId ? (mediaWpMap.get(r.featuredImageId) ?? 0) : 0,
            parentWpId: r.parentId ? (parentWpMap.get(r.parentId) ?? 0) : 0,
            termRows: termRowsAll.filter((t) => t.postId === r.id),
          });
          return applyFieldsFilter(item, req.query._fields);
        })
      );

      res.setHeader('X-WP-Total', String(total));
      res.setHeader('X-WP-TotalPages', String(totalPages));
      res.status(200).json(formatted);
    });

    const findPostByParam = async (db: ReturnType<typeof getDatabase>['db'], rawId: string, allowSlug: boolean) => {
      const idCondition = /^\d+$/.test(rawId)
        ? or(eq(posts.wpId, Number(rawId)), eq(posts.id, rawId), ...(allowSlug ? [eq(posts.slug, rawId)] : []))
        : or(eq(posts.id, rawId), ...(allowSlug ? [eq(posts.slug, rawId)] : []));
      return execGet(
        db
          .select()
          .from(posts)
          .where(and(eq(posts.postTypeSlug, postTypeSlug), idCondition))
      );
    };

    r.get(`/${restBase}/:id`, optionalAuth(), async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const idOrSlug = String(req.params.id);
      const context = req.query.context === 'edit' ? 'edit' : 'view';
      const embed = req.query._embed !== undefined;

      const row = await findPostByParam(db, idOrSlug, true);

      if (!row) {
        wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
        return;
      }
      if (row.status !== 'published' || context === 'edit') {
        const user = req.userSession?.user;
        if (
          !user ||
          (!can(user, 'posts:edit-others') && row.authorId !== user.id)
        ) {
          wpError(res, 403, 'rest_forbidden', 'Sorry, you are not allowed to view this post.');
          return;
        }
      }

      const siteUrl = wpSiteUrl();
      const authorRow = await execGet(
        db
          .select({
            id: users.id,
            wpId: users.wpId,
            displayName: users.displayName,
            username: users.username,
          })
          .from(users)
          .where(eq(users.id, row.authorId))
      );
      const termRows = await execAll(
        db
          .select({
            id: terms.id,
            wpId: terms.wpId,
            taxonomySlug: terms.taxonomySlug,
            name: terms.name,
            slug: terms.slug,
          })
          .from(postTerms)
          .innerJoin(terms, eq(postTerms.termId, terms.id))
          .where(eq(postTerms.postId, row.id))
      );
      const featuredMediaWpId = row.featuredImageId
        ? ((await execGet(
            db
              .select({ wpId: mediaAssets.wpId })
              .from(mediaAssets)
              .where(eq(mediaAssets.id, row.featuredImageId))
          ))?.wpId ?? 0)
        : 0;
      const parentWpId = row.parentId
        ? ((await execGet(db.select({ wpId: posts.wpId }).from(posts).where(eq(posts.id, row.parentId))))?.wpId ?? 0)
        : 0;

      const item = await formatWpPost(row, {
        siteUrl,
        context,
        embed,
        authorRow,
        featuredMediaWpId,
        parentWpId,
        termRows,
      });
      res.status(200).json(applyFieldsFilter(item, req.query._fields));
    });

    type Db = ReturnType<typeof getDatabase>['db'];

    /** A slug no other post of this type uses: `name`, then `name-2`, `name-3`, … */
    const freeSlug = async (db: Db, wanted: string, exceptId?: string): Promise<string> => {
      const base = wanted || `item-${Date.now()}`;
      for (let n = 1; ; n++) {
        const slug = n === 1 ? base : `${base}-${n}`;
        const taken = await execGet(db.select({ id: posts.id }).from(posts).where(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.slug, slug))));
        if (!taken || taken.id === exceptId) return slug;
      }
    };

    /** WordPress sends numeric ids; Mayo ids are accepted too. */
    const termId = async (db: Db, value: unknown, taxonomy: string): Promise<string | null> => {
      const text = String(value ?? '').trim();
      if (!text) return null;
      const where = /^\d+$/.test(text) ? eq(terms.wpId, Number(text)) : eq(terms.id, text);
      return (await execGet(db.select({ id: terms.id }).from(terms).where(and(where, eq(terms.taxonomySlug, taxonomy)))))?.id ?? null;
    };

    /** Replaces the post's terms of one taxonomy with what the client sent. */
    const setTerms = async (db: Db, postId: string, taxonomy: string, values: unknown) => {
      if (!Array.isArray(values)) return;
      const current = await execAll(
        db.select({ id: terms.id }).from(postTerms).innerJoin(terms, eq(postTerms.termId, terms.id)).where(and(eq(postTerms.postId, postId), eq(terms.taxonomySlug, taxonomy)))
      );
      if (current.length) {
        await execRun(db.delete(postTerms).where(and(eq(postTerms.postId, postId), inArray(postTerms.termId, current.map((t) => t.id)))));
      }
      for (const value of values) {
        const id = await termId(db, value, taxonomy);
        if (id) await execRun(db.insert(postTerms).values({ postId, termId: id }).onConflictDoNothing());
      }
    };

    /** Custom-taxonomy term lists a client sent under the taxonomy slug (`genre: [1, 2]`). */
    const setCustomTerms = async (db: Db, postId: string, body: Record<string, unknown>) => {
      const rows = await execAll(db.select({ slug: taxonomies.slug }).from(taxonomies));
      for (const row of rows) {
        if (row.slug === 'category' || row.slug === 'post_tag') continue;
        if (Array.isArray(body[row.slug])) await setTerms(db, postId, row.slug, body[row.slug]);
      }
    };

    const parentIdOf = async (db: Db, value: unknown, selfId?: string): Promise<string | null | undefined> => {
      const text = String(value ?? '').trim();
      if (!text || text === '0') return null;
      const where = /^\d+$/.test(text) ? eq(posts.wpId, Number(text)) : eq(posts.id, text);
      const parentId = (await execGet(db.select({ id: posts.id }).from(posts).where(where)))?.id;
      if (!parentId) return undefined;
      const refusal = await checkPostReferences(db, postTypeSlug, { parentId }, selfId);
      return refusal ? undefined : parentId;
    };

    /** `featured_media`: null clears it, undefined means the id is unknown. */
    const featuredIdOf = async (db: Db, value: unknown): Promise<string | null | undefined> => {
      if (!value || String(value) === '0') return null;
      const where = /^\d+$/.test(String(value)) ? eq(mediaAssets.wpId, Number(value)) : eq(mediaAssets.id, String(value));
      return (await execGet(db.select({ id: mediaAssets.id }).from(mediaAssets).where(where)))?.id ?? undefined;
    };

    /** The blocks for the content a client sent, or null when the result is not allowed. */
    const blocksFrom = (res: Response, html: string, previous: string): string | null => {
      const stored = parseBlocks(previous) as TipTapNode[];
      const blocks = fromEditableHtml(html, stored);
      if (blocks === stored) return previous;
      const checked = validateContentBlocks(blocks);
      if (!checked.valid) {
        wpError(res, checked.tooLarge ? 413 : 400, checked.tooLarge ? 'rest_payload_too_large' : 'rest_invalid_param', checked.message);
        return null;
      }
      return JSON.stringify(blocks);
    };

    /** The saved post as the editing client should see it. */
    const editItem = async (db: Db, row: typeof posts.$inferSelect) => {
      const siteUrl = wpSiteUrl();
      const authorWpId = (await execGet(db.select({ wpId: users.wpId }).from(users).where(eq(users.id, row.authorId))))?.wpId ?? 0;
      const termRows = await execAll(
        db
          .select({ id: terms.id, wpId: terms.wpId, taxonomySlug: terms.taxonomySlug, name: terms.name, slug: terms.slug })
          .from(postTerms)
          .innerJoin(terms, eq(postTerms.termId, terms.id))
          .where(eq(postTerms.postId, row.id))
      );
      const featuredMediaWpId = row.featuredImageId
        ? ((await execGet(db.select({ wpId: mediaAssets.wpId }).from(mediaAssets).where(eq(mediaAssets.id, row.featuredImageId))))?.wpId ?? 0)
        : 0;
      const parentWpId = row.parentId ? ((await execGet(db.select({ wpId: posts.wpId }).from(posts).where(eq(posts.id, row.parentId))))?.wpId ?? 0) : 0;
      return formatWpPost(row, { siteUrl, context: 'edit', authorWpId, featuredMediaWpId, parentWpId, termRows });
    };

    r.post(`/${restBase}`, requirePermission('posts:create'), async (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      const title = (wpText(body.title) ?? '').trim();
      if (!title) {
        wpError(res, 400, 'rest_invalid_param', 'Title is required.');
        return;
      }

      const status = toInternalStatus(body.status ?? 'draft');
      const user = req.userSession!.user;
      const canPublish = user.roleId === 'super-admin' || user.permissions.includes('posts:publish');
      if (!canPublish && ['published', 'scheduled', 'private'].includes(status)) {
        wpError(res, 403, 'rest_cannot_publish', 'Contributors cannot publish directly.');
        return;
      }

      if (status === 'scheduled' && !(await wpDate(body))) {
        wpError(res, 400, 'rest_invalid_param', 'A scheduled post needs a date.');
        return;
      }

      const { db, sqlite } = getDatabase(getDbPath());
      const contentBlocks = blocksFrom(res, wpText(body.content) ?? '', '[]');
      if (contentBlocks === null) return;
      const featuredImageId = await featuredIdOf(db, body.featured_media);
      if (featuredImageId === undefined) {
        wpError(res, 400, 'rest_invalid_param', 'Unknown featured_media.');
        return;
      }
      const parentId = await parentIdOf(db, body.parent);
      if (parentId === undefined) {
        wpError(res, 400, 'rest_invalid_param', 'Invalid parent.');
        return;
      }
      const id = randomUUID();
      const nowIso = new Date().toISOString();

      await execTransaction(db, async (tx) => {
      await execRun(
        tx.insert(posts).values({
          id,
          postTypeSlug,
          title,
          slug: await freeSlug(tx, slugify(wpText(body.slug) ?? '') || slugify(title)),
          excerpt: wpText(body.excerpt) ?? null,
          contentBlocks,
          featuredImageId,
          parentId,
          isSticky: Boolean(body.sticky),
          menuOrder: Number.isInteger(body.menu_order) ? Math.max(-1000000, Math.min(1000000, body.menu_order as number)) : 0,
          authorId: user.id,
          status,
          publishedAt: (await wpDate(body)) ?? (status === 'published' ? nowIso : null),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );
      await setTerms(tx, id, 'category', body.categories);
      await setTerms(tx, id, 'post_tag', body.tags);
      await setCustomTerms(tx, id, body);
      });

      const created = (await execGet(db.select().from(posts).where(eq(posts.id, id))))!;
      if (sqlite) syncPostToFts(sqlite, created);
      publicRouteCache.invalidateAll();
      void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug, title, status, isNew: true, actorId: user.id, source: 'wp-rest' });
      void pluginEngine.hooks.emit('transition_post_status', { postId: id, postTypeSlug, oldStatus: null, newStatus: status, actorId: user.id, source: 'wp-rest' });
      res.status(201).json(await editItem(db, created));
    });

    const handleWpUpdate = async (req: Request, res: Response) => {
      const { db, sqlite } = getDatabase(getDbPath());
      const rawId = String(req.params.id);
      const existing = await findPostByParam(db, rawId, false);
      if (!existing) {
        wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
        return;
      }
      const id = existing.id;
      const user = req.userSession!.user;
      if (!can(user, 'posts:edit-others') && existing.authorId !== user.id) {
        wpError(res, 403, 'rest_cannot_edit', 'You can only edit your own posts.');
        return;
      }

      const body = req.body as Record<string, unknown>;
      const nextStatus = body.status !== undefined ? toInternalStatus(body.status) : existing.status;
      const denial = checkStatusChange(user, existing.status, nextStatus);
      if (denial?.code === 'INVALID_TRANSITION') {
        wpError(res, 422, 'rest_invalid_transition', `Cannot move a post from '${existing.status}' to '${nextStatus}'.`);
        return;
      }
      if (denial) {
        wpError(res, 403, 'rest_cannot_publish', 'Contributors cannot publish or change published content.');
        return;
      }

      if (nextStatus === 'scheduled' && !((await wpDate(body)) ?? existing.publishedAt)) {
        wpError(res, 400, 'rest_invalid_param', 'A scheduled post needs a date.');
        return;
      }

      const html = wpText(body.content);
      const nextBlocks = html === undefined ? existing.contentBlocks : blocksFrom(res, html, existing.contentBlocks);
      if (nextBlocks === null) return;
      const featuredImageId = body.featured_media === undefined ? existing.featuredImageId : await featuredIdOf(db, body.featured_media);
      if (featuredImageId === undefined) {
        wpError(res, 400, 'rest_invalid_param', 'Unknown featured_media.');
        return;
      }
      const parentId = body.parent === undefined ? existing.parentId : await parentIdOf(db, body.parent, id);
      if (parentId === undefined) {
        wpError(res, 400, 'rest_invalid_param', 'Invalid parent.');
        return;
      }
      const nextTitle = (wpText(body.title) ?? '').trim() || existing.title;
      const wantedSlug = slugify(wpText(body.slug) ?? '');
      const nowIso = new Date().toISOString();

      // Keep what is being replaced, so an editing client can never lose work for good.
      if (nextTitle !== existing.title || nextBlocks !== existing.contentBlocks) {
        await archivePostRevision(db, { postId: id, authorId: user.id, title: existing.title, contentBlocksJson: existing.contentBlocks });
      }

      await execTransaction(db, async (tx) => {
      await execRun(
        tx
          .update(posts)
          .set({
            title: nextTitle,
            contentBlocks: nextBlocks,
            slug: wantedSlug && wantedSlug !== existing.slug ? await freeSlug(tx, wantedSlug, id) : existing.slug,
            excerpt: wpText(body.excerpt) ?? existing.excerpt,
            featuredImageId,
            parentId,
            status: nextStatus,
            isSticky: body.sticky !== undefined ? Boolean(body.sticky) : existing.isSticky,
            menuOrder: Number.isInteger(body.menu_order) ? Math.max(-1000000, Math.min(1000000, body.menu_order as number)) : existing.menuOrder,
            publishedAt: (await wpDate(body)) ?? (nextStatus === 'published' && !existing.publishedAt ? nowIso : existing.publishedAt),
            updatedAt: nowIso,
          })
          .where(eq(posts.id, id))
      );
      await setTerms(tx, id, 'category', body.categories);
      await setTerms(tx, id, 'post_tag', body.tags);
      });

      const updated = (await execGet(db.select().from(posts).where(eq(posts.id, id))))!;
      if (sqlite) syncPostToFts(sqlite, updated);
      publicRouteCache.invalidateAll();
      const type = updated.postTypeSlug;
      void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug: type, title: updated.title, status: updated.status, isNew: false, actorId: user.id, source: 'wp-rest' });
      if (updated.status !== existing.status) {
        void pluginEngine.hooks.emit('transition_post_status', { postId: id, postTypeSlug: type, oldStatus: existing.status, newStatus: updated.status, actorId: user.id, source: 'wp-rest' });
      }
      res.status(200).json(await editItem(db, updated));
    };

    // WordPress clients update with POST; PUT and PATCH work too.
    r.post(`/${restBase}/:id`, requirePermission('posts:update'), handleWpUpdate);
    r.put(`/${restBase}/:id`, requirePermission('posts:update'), handleWpUpdate);
    r.patch(`/${restBase}/:id`, requirePermission('posts:update'), handleWpUpdate);

    r.delete(`/${restBase}/:id`, requirePermission('posts:delete'), async (req: Request, res: Response) => {
      const { db, sqlite } = getDatabase(getDbPath());
      const rawId = String(req.params.id);
      const existing = await findPostByParam(db, rawId, false);
      if (!existing) {
        wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
        return;
      }
      const id = existing.id;
      const user = req.userSession!.user;
      if (!can(user, 'posts:edit-others') && existing.authorId !== user.id) {
        wpError(res, 403, 'rest_cannot_delete', 'You can only delete your own posts.');
        return;
      }
      if (!canSavePostStatus(user, existing.status)) {
        wpError(res, 403, 'rest_cannot_delete', 'Contributors cannot delete published content.');
        return;
      }
      // Like WordPress: without force=true the post goes to the trash and can be restored.
      const force = ['true', '1'].includes(String(req.query.force ?? (req.body as { force?: unknown } | undefined)?.force ?? '').toLowerCase());
      if (!force) {
        if (existing.status === 'trash') {
          wpError(res, 410, 'rest_already_trashed', 'The post has already been moved to the trash.');
          return;
        }
        await execRun(db.update(posts).set({ status: 'trash', updatedAt: new Date().toISOString() }).where(eq(posts.id, id)));
        const trashed = (await execGet(db.select().from(posts).where(eq(posts.id, id))))!;
        if (sqlite) syncPostToFts(sqlite, trashed);
        publicRouteCache.invalidateAll();
        void pluginEngine.hooks.emit('transition_post_status', { postId: id, postTypeSlug: trashed.postTypeSlug, oldStatus: existing.status, newStatus: 'trash', actorId: user.id, source: 'wp-rest' });
        res.status(200).json(await editItem(db, trashed));
        return;
      }
      // Awaited, like the /api/v1 delete: listeners still see the post.
      await pluginEngine.hooks.emit('before_delete_post', { postId: id, postTypeSlug: existing.postTypeSlug });
      await execRun(db.delete(posts).where(eq(posts.id, id)));
      if (sqlite) deletePostFromFts(sqlite, id);
      publicRouteCache.invalidateAll();
      void pluginEngine.hooks.emit('deleted_post', { postId: id, postTypeSlug: existing.postTypeSlug });
      const siteUrl = wpSiteUrl();
      res.status(200).json({ deleted: true, previous: await formatWpPost(existing, { siteUrl }) });
    });
    // Revisions and autosaves (WordPress shape over the core stores).
    // Editing access only: the caller must be able to edit this post.
    const editablePost = async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const row = await findPostByParam(db, String(req.params.id), false);
      if (!row) { wpError(res, 404, 'rest_post_invalid_id', 'Invalid post ID.'); return null; }
      const user = req.userSession!.user;
      if (!can(user, 'posts:edit-others') && row.authorId !== user.id) {
        wpError(res, 403, 'rest_forbidden', 'Sorry, you are not allowed to edit this post.');
        return null;
      }
      return { db, row, user };
    };
    const formatRevision = async (parentWpId: number, rev: { id: string; title: string; contentBlocks: Array<Record<string, unknown>>; createdAt: string; authorWpId: number }) => {
      const timezone = await siteTimeZone();
      return {
        id: rev.id,
        ...wpDates('date', rev.createdAt, timezone),
        ...wpDates('modified', rev.createdAt, timezone),
        parent: parentWpId,
        slug: `${parentWpId}-revision-${rev.id}`,
        title: { rendered: escapeHtml(rev.title) },
        content: { rendered: blocksToHtml(rev.contentBlocks), protected: false },
        excerpt: { rendered: '', protected: false },
        author: rev.authorWpId,
      };
    };
    r.get(`/${restBase}/:id/revisions`, requirePermission('posts:update'), async (req: Request, res: Response) => {
      const found = await editablePost(req, res);
      if (!found) return;
      const perPage = Math.min(Math.max(Math.trunc(Number(req.query.per_page ?? 100)) || 100, 1), 100);
      const page = Math.max(Math.trunc(Number(req.query.page ?? 1)) || 1, 1);
      const all = await listPostRevisions(found.db, found.row.id);
      const slice = all.slice((page - 1) * perPage, page * perPage);
      const authorIds = [...new Set(slice.map((rev) => rev.author.id))];
      const authorRows = authorIds.length
        ? await execAll(found.db.select({ id: users.id, wpId: users.wpId }).from(users).where(inArray(users.id, authorIds)))
        : [];
      const wpByAuthor = new Map(authorRows.map((a) => [a.id, a.wpId ?? 0]));
      res.setHeader('X-WP-Total', String(all.length));
      res.setHeader('X-WP-TotalPages', String(Math.max(Math.ceil(all.length / perPage), 1)));
      res.status(200).json(await Promise.all(slice.map((rev) => formatRevision(found.row.wpId ?? 0, {
        id: rev.id, title: rev.title, contentBlocks: rev.contentBlocks, createdAt: rev.createdAt,
        authorWpId: wpByAuthor.get(rev.author.id) ?? 0,
      }))));
    });
    r.get(`/${restBase}/:id/revisions/:revisionId`, requirePermission('posts:update'), async (req: Request, res: Response) => {
      const found = await editablePost(req, res);
      if (!found) return;
      const rev = await getPostRevision(found.db, found.row.id, String(req.params.revisionId));
      if (!rev) { wpError(res, 404, 'rest_post_invalid_id', 'Invalid revision ID.'); return; }
      const authorWpId = (await execGet(found.db.select({ wpId: users.wpId }).from(users).where(eq(users.id, rev.authorId))))?.wpId ?? 0;
      res.status(200).json(await formatRevision(found.row.wpId ?? 0, {
        id: rev.id, title: rev.title, contentBlocks: parseRevisionContent(rev.contentBlocks).blocks,
        createdAt: rev.createdAt, authorWpId,
      }));
    });
    r.delete(`/${restBase}/:id/revisions/:revisionId`, requirePermission('posts:update'), async (req: Request, res: Response) => {
      const force = ['true', '1'].includes(String(req.query.force ?? '').toLowerCase());
      if (!force) { wpError(res, 400, 'rest_trash_not_supported', 'Revisions do not support trashing.'); return; }
      const found = await editablePost(req, res);
      if (!found) return;
      const rev = await getPostRevision(found.db, found.row.id, String(req.params.revisionId));
      if (!rev) { wpError(res, 404, 'rest_post_invalid_id', 'Invalid revision ID.'); return; }
      const authorWpId = (await execGet(found.db.select({ wpId: users.wpId }).from(users).where(eq(users.id, rev.authorId))))?.wpId ?? 0;
      const previous = await formatRevision(found.row.wpId ?? 0, {
        id: rev.id, title: rev.title, contentBlocks: parseRevisionContent(rev.contentBlocks).blocks,
        createdAt: rev.createdAt, authorWpId,
      });
      await deletePostRevision(found.db, found.row.id, rev.id);
      res.status(200).json({ deleted: true, previous });
    });
    const formatAutosave = async (parentWpId: number, authorWpId: number, autosave: { title?: string; contentBlocks?: Array<Record<string, unknown>>; excerpt?: string | null; savedAt: string }) => {
      const timezone = await siteTimeZone();
      return {
        id: parentWpId,
        ...wpDates('date', autosave.savedAt, timezone),
        ...wpDates('modified', autosave.savedAt, timezone),
        parent: parentWpId,
        slug: `${parentWpId}-autosave`,
        title: { rendered: escapeHtml(autosave.title ?? '') },
        content: { rendered: blocksToHtml(autosave.contentBlocks ?? []), protected: false },
        excerpt: { rendered: autosave.excerpt ? `<p>${escapeHtml(autosave.excerpt)}</p>` : '', protected: false },
        author: authorWpId,
      };
    };
    r.get(`/${restBase}/:id/autosaves`, requirePermission('posts:update'), async (req: Request, res: Response) => {
      const found = await editablePost(req, res);
      if (!found) return;
      const autosave = await getAutosave(found.db, found.row.id, found.user.id);
      const authorWpId = (await execGet(found.db.select({ wpId: users.wpId }).from(users).where(eq(users.id, found.user.id))))?.wpId ?? 0;
      res.status(200).json(autosave ? [await formatAutosave(found.row.wpId ?? 0, authorWpId, autosave)] : []);
    });
    r.post(`/${restBase}/:id/autosaves`, requirePermission('posts:update'), async (req: Request, res: Response) => {
      const found = await editablePost(req, res);
      if (!found) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const html = wpText(body.content);
      const blocksJson = html === undefined ? JSON.stringify(parseBlocks(found.row.contentBlocks)) : blocksFrom(res, html, found.row.contentBlocks);
      if (blocksJson === null) return;
      const autosave = await saveAutosave(found.db, found.row.id, found.user.id, {
        title: (wpText(body.title) ?? '').trim() || found.row.title,
        excerpt: wpText(body.excerpt) ?? found.row.excerpt,
        contentBlocks: parseBlocks(blocksJson),
        baseUpdatedAt: found.row.updatedAt,
      });
      const authorWpId = (await execGet(found.db.select({ wpId: users.wpId }).from(users).where(eq(users.id, found.user.id))))?.wpId ?? 0;
      res.status(201).json(await formatAutosave(found.row.wpId ?? 0, authorWpId, autosave));
    });

  };

  mountPostTypeEndpoints('posts', 'post');
  mountPostTypeEndpoints('pages', 'page');

  // Custom taxonomies: /wp/v2/<taxonomy-slug> term routes, built on first
  // use. Checked before custom post types so a taxonomy slug is never
  // shadowed; unknown names fall through to post types, then models.
  const customTaxonomyRouters = new Map<string, Router>();
  v2.use((req: Request, res: Response, next: NextFunction) => {
    const seg = req.path.split('/')[1] ?? '';
    if (!/^[a-z][a-z0-9_-]{1,63}$/.test(seg) || seg === 'category' || seg === 'post_tag') return next();
    void (async () => {
      const { db } = getDatabase(getDbPath());
      const tax = await execGet(db.select().from(taxonomies).where(eq(taxonomies.slug, seg))).catch(() => undefined);
      if (!tax) return next();
      let router = customTaxonomyRouters.get(seg);
      if (!router) {
        router = Router();
        mountTaxonomy(seg, seg, Boolean(tax.hierarchical), router);
        customTaxonomyRouters.set(seg, router);
      }
      router(req, res, next);
    })().catch(next);
  });

  // Custom post types (admin- or plugin-created, also ones added while running): /wp/v2/<slug>,
  // same endpoints and permissions as posts. Built per type on first use.
  const customTypeRouters = new Map<string, Router>();
  v2.use((req: Request, res: Response, next: NextFunction) => {
    const seg = req.path.split('/')[1] ?? '';
    if (!/^[a-z][a-z0-9_-]{1,31}$/.test(seg) || seg === 'post' || seg === 'page') return next();
    void (async () => {
      const type = await getPostTypeBySlug(getDatabase(getDbPath()).db, seg).catch(() => null);
      if (!type) return next();
      let router = customTypeRouters.get(seg);
      if (!router) {
        router = Router();
        mountPostTypeEndpoints(seg, seg, router);
        customTypeRouters.set(seg, router);
      }
      router(req, res, next);
    })().catch(next);
  });

  // Model Builder records, WordPress-shaped (read only). Registered last and never for a core WP name,
  // so they cannot shadow core routes; slugs that are WP names are refused when a model is created.
  const toWpRecord = (model: ModelDefinition, r: ModelRecord, timezone: string) => {
    const slugField = model.fields.find((f) => f.type === 'slug');
    const titleField = model.fields.find((f) => f.name === 'title') ?? model.fields.find((f) => f.name === 'name');
    const { id, created_at, updated_at, ...fields } = r;
    return {
      id,
      ...wpDates('date', String(created_at), timezone),
      ...wpDates('modified', String(updated_at), timezone),
      ...(slugField ? { slug: r[slugField.name] ?? '' } : {}),
      ...(titleField ? { title: { rendered: escapeHtml(String(r[titleField.name] ?? '')) } } : {}),
      type: model.slug,
      fields,
    };
  };
  const modelLimiter = createRateLimiter({ name: 'wp-models', max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 });
  /** Loads a model the caller may read; otherwise answers (401/403) or passes on (unknown name). */
  const readableModel = async (req: Request, res: Response): Promise<ModelDefinition | null | 'next'> => {
    const slug = String(req.params.model);
    const model = WP_RESERVED_SLUGS.has(slug) ? null : await getModel(getDatabase(), slug);
    if (!model) return 'next';
    if (!canAccessModel(model, req.userSession?.user, 'read')) {
      if (req.userSession) wpError(res, 403, 'rest_forbidden', 'Sorry, you are not allowed to read these records.');
      else wpError(res, 401, 'rest_forbidden', 'Sorry, you are not allowed to read these records.');
      return null;
    }
    return model;
  };
  const modelRoute =
    (fn: (req: Request, res: Response, model: ModelDefinition) => Promise<void>) =>
    (req: Request, res: Response, next: (err?: unknown) => void): void => {
      void (async () => {
        const model = await readableModel(req, res);
        if (model === 'next') return next();
        if (model) await fn(req, res, model);
      })().catch((err: unknown) => {
        if (err instanceof SchemaError && err.httpStatus === 400) wpError(res, 400, 'rest_invalid_param', err.message);
        else next(err);
      });
    };
  const anonLimit = (req: Request, res: Response, next: () => void) => (req.userSession ? next() : modelLimiter(req, res, next));

  v2.get(
    '/:model',
    optionalAuth(),
    anonLimit,
    modelRoute(async (req, res, model) => {
      const perPage = Math.min(Math.max(Number(req.query.per_page ?? 10) || 10, 1), 100);
      const page = Math.max(Number(req.query.page ?? 1) || 1, 1);
      const result = await listRecords(getDatabase(), model.slug, {
        page,
        limit: perPage,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        sort: req.query.order === 'asc' ? 'created_at' : '-created_at',
        publishedOnly: publishedOnlyFor(model, req.userSession?.user),
        actor: req.userSession?.user ?? null,
      });
      res.setHeader('X-WP-Total', String(result.total));
      res.setHeader('X-WP-TotalPages', String(Math.ceil(result.total / perPage)));
      if (!model.publicRead) res.setHeader('Cache-Control', 'private, no-store');
      const timezone = await siteTimeZone();
      res.status(200).json(result.items.map((r) => toWpRecord(model, r, timezone)));
    })
  );

  v2.get(
    '/:model/:id',
    optionalAuth(),
    anonLimit,
    modelRoute(async (req, res, model) => {
      const record = await getRecord(getDatabase(), model.slug, String(req.params.id), { publishedOnly: publishedOnlyFor(model, req.userSession?.user), actor: req.userSession?.user ?? null });
      if (!record) {
        wpError(res, 404, 'rest_post_invalid_id', 'Invalid record ID.');
        return;
      }
      if (!model.publicRead) res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(toWpRecord(model, record, await siteTimeZone()));
    })
  );

  // Known WordPress routes Mayo does not implement answer a 501 envelope (task 144), after the
  // dynamic custom-type and model routes so those keep their slugs. Unknown addresses fall
  // through to the WordPress 404 `rest_no_route` envelope in app.ts.
  v2.use((req: Request, res: Response, next: NextFunction) => {
    const unsupported = unsupportedWpRoute(req.method, `/wp-json/wp/v2${req.path}`);
    if (!unsupported) return next();
    res.status(501).json({
      code: 'mayo_not_implemented',
      message: `Mayo does not implement ${unsupported.method} ${unsupported.path} yet. See the WordPress compatibility matrix.`,
      data: { status: 501 },
    });
  });

  router.use('/wp/v2', v2);

  // Known address, wrong method: 405 with Allow (WordPress answers rest_no_route with status
  // 405), instead of the same 404 an unknown address gets. Unknown addresses stay 404.
  router.use(async (req: Request, res: Response) => {
    const path = req.path.replace(/\/+$/, '') || '/';
    const allowed = await wpAllowedMethods(path).catch(() => null);
    if (!allowed || allowed.includes(req.method)) {
      wpError(res, 404, 'rest_no_route', 'No route was found matching the URL and request method.');
      return;
    }
    res.setHeader('Allow', allowed.join(', '));
    wpError(res, 405, 'rest_no_route', 'No route was found matching the URL and request method.');
  });
  return router;
}

/** Methods a known /wp-json address answers, or null when the address itself is unknown. */
async function wpAllowedMethods(path: string): Promise<string[] | null> {
  if (path === '/') return ['GET'];
  const seg = path.split('/').filter(Boolean);
  if (seg[0] !== 'wp' || seg[1] !== 'v2' || seg.length < 3) return null;
  const [, , base, item, extra] = seg as [string, string, string, string?, string?];
  if (base === 'users' && item === 'me' && extra === 'application-passwords') return ['GET', 'POST'];
  if (base === 'users' && item === 'me' && seg.length === 5) return null; // only application-passwords/:uuid (DELETE) exists below
  if (seg.length === 6 && base === 'users' && item === 'me' && extra === 'application-passwords') return ['DELETE'];
  if (item !== undefined && seg.length > 4) return null;
  const collection: Record<string, string[]> = {
    types: ['GET'],
    statuses: ['GET'],
    users: ['GET'],
    settings: ['GET', 'POST'],
    categories: ['GET', 'POST'],
    tags: ['GET', 'POST'],
    media: ['GET', 'POST'],
    posts: ['GET', 'POST'],
    pages: ['GET', 'POST'],
  };
  if (base === 'users' && item === 'me') return ['GET'];
  if (item === undefined) {
    if (collection[base]) return collection[base];
  } else if (base === 'posts' || base === 'pages') {
    return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  } else if (collection[base]) {
    return null; // e.g. /categories/5: no single-term route exists, so the address is unknown
  }
  // Dynamic names: a custom post type answers like posts/pages; a Model Builder model is read-only.
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(base)) return null;
  const { db } = getDatabase(getDbPath());
  if (await getPostTypeBySlug(db, base).catch(() => null)) {
    return item === undefined ? ['GET', 'POST'] : ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  }
  if (!WP_RESERVED_SLUGS.has(base) && (await getModel(getDatabase(), base).catch(() => null))) return ['GET'];
  return null;
}
