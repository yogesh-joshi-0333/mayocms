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
import { getPostTypeBySlug, listPostTypes } from '../services/schema/schema-service.js';
import { and, asc, desc, eq, inArray, like, or, sql } from 'drizzle-orm';
import { getEnvConfig } from '../config/env.js';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../db/async-adapter.js';
import { mediaAssets, posts, postTerms, siteSettings, terms, users } from '../db/schema.js';
import { optionalAuth, requireAuth, requirePermission } from '../middleware/auth.js';
import {
  createApplicationPassword,
  listApplicationPasswords,
  revokeApplicationPassword,
} from '../services/auth/app-passwords.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getPublicSiteSettings } from '../services/content/public-content-service.js';
import { formatSiteDate, siteTimeToIso } from '../../shared/site-date.js';
import { sanitizePluginHtml, stripAllTags } from '../services/content/html-sanitizer.js';
import { deletePostFromFts, syncPostToFts } from '../services/content/search-service.js';
import { blocksToHtml, escapeHtml, renderInlineHtml, type TipTapNode } from '../services/content/tiptap-html.js';
import { validateContentBlocks } from '../services/content/block-validator.js';
import { mediaPublicUrl } from '../services/media/storage-provider.js';
import { archivePostRevision } from '../services/content/revision-service.js';
import { canSavePostStatus, checkStatusChange } from '../services/content/content-rules.js';
import { fromEditableHtml, toEditableHtml } from '../services/content/wp-content.js';
import { MediaError, processAndStoreMedia } from '../services/media/media-service.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getSiteDir, getUploadsDir } from '../config/paths.js';
import { confirmCurrentPassword, signedInOnly } from '../middleware/credential-guards.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { AuthError } from '../services/auth/auth-service.js';
import { notifyCredentialChange } from '../services/auth/credential-notice.js';
import { canAccessModel, getModel, getRecord, listRecords, publishedOnlyFor, WP_RESERVED_SLUGS, type ModelDefinition, type ModelRecord } from '../services/schema/model-service.js';
import { SchemaError } from '../services/schema/schema-service.js';
import { can } from '../services/auth/policy.js';
import { slugifyText } from '../services/slugify.js';
import { ensureTermsPermission } from '../services/content/term-service.js';
import { checkPostReferences } from './content-dynamic.js';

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
    categories,
    tags,
  };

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
        '/wp/v2/tags': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/media': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/users': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/users/me': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/users/me/application-passwords': {
          namespace: 'wp/v2',
          methods: ['GET', 'POST', 'DELETE'],
        },
        '/wp/v2/settings': { namespace: 'wp/v2', methods: ['GET', 'POST'] },
        '/wp/v2/types': { namespace: 'wp/v2', methods: ['GET'] },
        '/wp/v2/statuses': { namespace: 'wp/v2', methods: ['GET'] },
      },
    });
  });

  const v2 = Router();

  v2.get('/types', async (_req: Request, res: Response) => {
    const custom = (await listPostTypes(getDatabase(getDbPath()).db).catch(() => []))
      .filter((t) => t.slug !== 'post' && t.slug !== 'page')
      .map((t) => [t.slug, { name: t.pluralName, slug: t.slug, rest_base: t.slug, hierarchical: false }] as const);
    res.status(200).json({
      post: { name: 'Posts', slug: 'post', rest_base: 'posts', hierarchical: false },
      page: { name: 'Pages', slug: 'page', rest_base: 'pages', hierarchical: true },
      ...Object.fromEntries(custom),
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

  // Users, paged like terms/posts (?per_page= default and at most 100, ?page=), with X-WP-Total headers.
  v2.get('/users', optionalAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const caller = req.userSession?.user;
    const canManageUsers =
      Boolean(caller) &&
      (caller!.roleId === 'super-admin' || caller!.permissions.includes('users:manage'));
    const perPage = Math.min(Math.max(Math.trunc(Number(req.query.per_page ?? 100)) || 100, 1), 100);
    const page = Math.max(Math.trunc(Number(req.query.page ?? 1)) || 1, 1);
    const setTotalHeaders = (total: number) => {
      res.setHeader('X-WP-Total', String(total));
      res.setHeader('X-WP-TotalPages', String(Math.max(Math.ceil(total / perPage), 1)));
    };

    if (canManageUsers) {
      const countRow = await execGet(db.select({ c: sql<number>`count(*)` }).from(users));
      const rows = await execAll(
        db
          .select({
            wpId: users.wpId,
            username: users.username,
            displayName: users.displayName,
            roleId: users.roleId,
          })
          .from(users)
          .orderBy(asc(users.wpId), asc(users.id))
          .limit(perPage)
          .offset((page - 1) * perPage)
      );
      setTotalHeaders(Number(countRow?.c ?? 0));
      res.status(200).json(
        rows.map((u) => ({
          id: u.wpId ?? 0,
          name: u.displayName,
          slug: u.username,
          roles: [u.roleId],
        }))
      );
      return;
    }

    // Published authors only, counted and paged in SQL (the join can repeat an author, hence DISTINCT).
    const publishedAuthors = () =>
      db
        .selectDistinct({ id: users.id, wpId: users.wpId, displayName: users.displayName })
        .from(users)
        .innerJoin(posts, eq(posts.authorId, users.id))
        .where(eq(posts.status, 'published'));
    const countRow = await execGet(
      db
        .select({ c: sql<number>`count(distinct ${users.id})` })
        .from(users)
        .innerJoin(posts, eq(posts.authorId, users.id))
        .where(eq(posts.status, 'published'))
    );
    const rows = await execAll(
      publishedAuthors()
        .orderBy(asc(users.wpId), asc(users.id))
        .limit(perPage)
        .offset((page - 1) * perPage)
    );
    setTotalHeaders(Number(countRow?.c ?? 0));
    // The public slug comes from the display name, never from the login name (which would hand out half of
    // each author's credentials). A name repeated on the page gets the author's id added, so slugs stay unique.
    const base = rows.map((u) => publicAuthorSlug(u.displayName));
    res.status(200).json(
      rows.map((u, i) => ({
        id: u.wpId ?? 0,
        name: u.displayName,
        slug: base.indexOf(base[i]!) === i && base.lastIndexOf(base[i]!) === i ? base[i] : `${base[i]}-${u.wpId ?? i}`,
      }))
    );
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
  v2.get('/users/me/application-passwords', requireAuth(), async (req: Request, res: Response) => {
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
    const created = await createApplicationPassword(db, req.userSession!.user.id, name);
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
    await revokeApplicationPassword(db, req.userSession!.user.id, String(req.params.uuid));
    res.status(200).json({ deleted: true });
  });

  // Settings
  v2.get('/settings', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(siteSettings));
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    res.status(200).json({
      title: map.site_title ?? 'Mayo',
      description: map.site_tagline ?? '',
      url: wpSiteUrl(),
      posts_per_page: Number(map.posts_per_page ?? 10),
    });
  });

  v2.post('/settings', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const nowIso = new Date().toISOString();
    const body = req.body as Record<string, unknown>;
    const updates: Array<[string, string, boolean]> = [];
    if (typeof body.title === 'string') updates.push(['site_title', body.title, true]);
    if (typeof body.description === 'string') updates.push(['site_tagline', body.description, true]);
    if (body.posts_per_page !== undefined) {
      updates.push(['posts_per_page', String(Number(body.posts_per_page) || 10), true]);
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
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    res.status(200).json({
      title: map.site_title ?? 'Mayo',
      description: map.site_tagline ?? '',
      url: wpSiteUrl(),
      posts_per_page: Number(map.posts_per_page ?? 10),
    });
  });

  // Taxonomies
  const mountTaxonomy = (restBase: 'categories' | 'tags', taxonomySlug: 'category' | 'post_tag') => {
    v2.get(`/${restBase}`, async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const perPage = Math.min(Math.max(Number(req.query.per_page ?? 10) || 10, 1), 100);
      const page = Math.max(Number(req.query.page ?? 1) || 1, 1);

      const countRow = await execGet(
        db
          .select({ c: sql<number>`count(*)` })
          .from(terms)
          .where(eq(terms.taxonomySlug, taxonomySlug))
      );
      const total = Number(countRow?.c ?? 0);
      const totalPages = Math.max(Math.ceil(total / perPage), 1);

      const rows = await execAll(
        db
          .select()
          .from(terms)
          .where(eq(terms.taxonomySlug, taxonomySlug))
          .limit(perPage)
          .offset((page - 1) * perPage)
      );

      const links: string[] = [];
      const baseLink = `/wp-json/wp/v2/${restBase}`;
      if (page > 1) {
        links.push(`<${baseLink}?page=${page - 1}&per_page=${perPage}>; rel="prev"`);
      }
      if (page < totalPages) {
        links.push(`<${baseLink}?page=${page + 1}&per_page=${perPage}>; rel="next"`);
      }
      if (links.length > 0) {
        res.setHeader('Link', links.join(', '));
      }

      const parentIds = [...new Set(rows.map((t) => t.parentId).filter((p): p is string => Boolean(p)))];
      const parentRows =
        parentIds.length > 0
          ? await execAll(
              db
                .select({ id: terms.id, wpId: terms.wpId })
                .from(terms)
                .where(inArray(terms.id, parentIds))
            )
          : [];
      const parentWpMap = new Map(parentRows.map((p) => [p.id, p.wpId ?? 0]));

      res.setHeader('X-WP-Total', String(total));
      res.setHeader('X-WP-TotalPages', String(totalPages));
      res.status(200).json(
        rows.map((t) => ({
          id: t.wpId ?? 0,
          name: t.name,
          slug: t.slug,
          description: t.description ?? '',
          taxonomy: taxonomySlug,
          parent: t.parentId ? (parentWpMap.get(t.parentId) ?? 0) : 0,
        }))
      );
    });

    // Sites installed before terms:manage existed get the permission on the first term change.
    const mayCreateTerm = [
      (_req: Request, _res: Response, next: NextFunction) => {
        ensureTermsPermission(getDatabase(getDbPath())).then(() => next(), next);
      },
      requirePermission('terms:manage'),
    ];
    v2.post(`/${restBase}`, ...mayCreateTerm, async (req: Request, res: Response) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name) {
        wpError(res, 400, 'rest_missing_callback_param', 'Missing parameter(s): name');
        return;
      }
      const slug =
        typeof req.body?.slug === 'string' && req.body.slug.trim()
          ? req.body.slug.trim()
          : slugifyText(name, 200) || `term-${Date.now()}`;
      const { db } = getDatabase(getDbPath());
      let resolvedParentId: string | null = null;
      if (typeof req.body?.parent === 'number' && req.body.parent > 0) {
        resolvedParentId =
          (await execGet(db.select({ id: terms.id }).from(terms).where(eq(terms.wpId, req.body.parent))))?.id ?? null;
      } else if (typeof req.body?.parent === 'string' && req.body.parent.trim()) {
        const rawParent = req.body.parent.trim();
        resolvedParentId = /^\d+$/.test(rawParent)
          ? ((await execGet(db.select({ id: terms.id }).from(terms).where(eq(terms.wpId, Number(rawParent)))))?.id ?? null)
          : rawParent;
      }

      const id = randomUUID();
      await execRun(
        db.insert(terms).values({
          id,
          taxonomySlug,
          name,
          slug,
          description: typeof req.body?.description === 'string' ? req.body.description : null,
          parentId: resolvedParentId,
        })
      );
      const created = (await execGet(db.select().from(terms).where(eq(terms.id, id))))!;
      res.status(201).json({ id: created.wpId ?? 0, name, slug, taxonomy: taxonomySlug });
    });
  };
  mountTaxonomy('categories', 'category');
  mountTaxonomy('tags', 'post_tag');

  // Media (GET + raw-body upload with Content-Disposition)
  // A visitor, or a signed-in user who cannot upload, gets only the files that a public, published post shows
  // (its featured image, or a file named in its text); the media library is for those who manage it.
  v2.get('/media', optionalAuth(), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const user = req.userSession?.user;
    const manages = !!user && (user.permissions.includes('media:upload') || user.roleId === 'super-admin');
    let rows: Array<typeof mediaAssets.$inferSelect>;
    if (manages) {
      rows = await execAll(db.select().from(mediaAssets).where(sql`${mediaAssets.deletedAt} IS NULL`).orderBy(desc(mediaAssets.createdAt)).limit(50));
    } else {
      rows = [];
      for (let offset = 0; rows.length < 50 && offset < 500; offset += 100) {
        const batch = await execAll(db.select().from(mediaAssets).where(sql`${mediaAssets.deletedAt} IS NULL`).orderBy(desc(mediaAssets.createdAt)).limit(100).offset(offset));
        if (batch.length === 0) break;
        for (const m of batch) {
          if (rows.length >= 50) break;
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
          if (shown) rows.push(m);
        }
      }
    }
    const timezone = await siteTimeZone();
    res.setHeader('X-WP-Total', String(rows.length));
    res.setHeader('X-WP-TotalPages', '1');
    res.status(200).json(
      rows.map((m) => ({
        id: m.wpId ?? 0,
        ...wpDates('date', m.createdAt, timezone),
        slug: m.fileName,
        title: { rendered: m.originalName },
        mime_type: m.mimeType,
        alt_text: m.altText ?? '',
        source_url: mediaPublicUrl(m.fileName),
      }))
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

  // Posts & Pages
  const mountPostTypeEndpoints = (restBase: string, postTypeSlug: string, r: Router = v2) => {
    r.get(`/${restBase}`, optionalAuth(), async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const perPage = Math.min(Math.max(Number(req.query.per_page ?? 10), 1), 100);
      const page = Math.max(Number(req.query.page ?? 1), 1);
      const requestedStatus = req.query.status ? toInternalStatus(req.query.status) : 'published';
      const context = req.query.context === 'edit' ? 'edit' : 'view';
      const embed = req.query._embed !== undefined;

      // Authors/contributors may list non-public posts, and the raw text of any post, but only their own: edit
      // context has no members-only lock (the single-post route has the same rule).
      let ownerOnly: string | null = null;
      if (requestedStatus !== 'published' || context === 'edit') {
        const user = req.userSession?.user;
        const canManageAll = !!user && can(user, 'posts:edit-others');
        if (!user || (!canManageAll && !user.permissions.includes('posts:create'))) {
          wpError(res, 401, 'rest_forbidden', 'Authentication required for non-public queries.');
          return;
        }
        if (!canManageAll) ownerOnly = user.id;
      }

      const condition = and(
        eq(posts.postTypeSlug, postTypeSlug),
        eq(posts.status, requestedStatus),
        ownerOnly ? eq(posts.authorId, ownerOnly) : undefined
      );
      const countRow = await execGet(db.select({ c: sql<number>`count(*)` }).from(posts).where(condition));
      const total = Number(countRow?.c ?? 0);
      const totalPages = Math.max(Math.ceil(total / perPage), 1);

      const rows = await execAll(
        db
          .select()
          .from(posts)
          .where(condition)
          .orderBy(desc(posts.isSticky), desc(posts.publishedAt), desc(posts.createdAt))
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

    /**
     * `parent`: 0/absent clears it, undefined means the id is unknown or not a
     * sound parent for this post type (cross-type, self or cycle — the same
     * check the content API runs), so the caller refuses it with 400 instead
     * of storing a link the hierarchy rules forbid.
     */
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
          authorId: user.id,
          status,
          publishedAt: (await wpDate(body)) ?? (status === 'published' ? nowIso : null),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      );
      await setTerms(tx, id, 'category', body.categories);
      await setTerms(tx, id, 'post_tag', body.tags);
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
  };

  mountPostTypeEndpoints('posts', 'post');
  mountPostTypeEndpoints('pages', 'page');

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

  router.use('/wp/v2', v2);
  return router;
}
