/**
 * @module services/content/public-content-service.ts
 * @description In-process read-only service queried directly by Astro SSR pages.
 * Eliminates loopback HTTP calls for public page rendering.
 *
 * Related: TASK-501, TASK-503, TASK-504
 */

import { join } from 'node:path';
import { and, asc, count, desc, eq, inArray, ne, notInArray, or, sql, type SQL, isNull, lte } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { feedSummary, findInText, searchPublished } from './search-service.js';
import { currentPublicPath, getLocaleConfig, localizePath, splitLocale } from './i18n-service.js';
import { deserializeFieldValue } from '../schema/field-validator.js';
import { getSiteDir } from '../../config/paths.js';
import { mediaPublicUrl } from '../media/storage-provider.js';
import { isFontFamilyKey, type FontFamilyKey } from '../../../shared/fonts.js';
import type { DateArchive, PluginPageSeoData } from '../../../shared/seo.js';
import { readUiTokens, type UiTokens } from '../../../shared/ui-tokens.js';
import { getActivePreviewDraft } from '../themes/customizer-preview.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { stripAllTags } from './html-sanitizer.js';
import { parseEmbedsClickToLoad, resolveEmbedsClickToLoad } from './embeds.js';
import { sanitizeHref } from './tiptap-html.js';
import { DEFAULT_DATE_FORMAT, isValidTimeZone } from '../../../shared/site-date.js';
import { getCommentsOpen } from './content-lifecycle.js';
import { termTreeIds } from './term-service.js';

/**
 * A published post dated in the future is not public yet: listings, archives, search and
 * menus leave it out until its date arrives (its own address still answers, like a shared
 * preview link). Null dates (older rows) count as already published.
 */
function notFuture(posts: ReturnType<typeof schemaFor>['posts']): SQL {
  return or(isNull(posts.publishedAt), lte(posts.publishedAt, new Date().toISOString()))!;
}

export interface PublicSiteSettings {
  siteTitle: string;
  siteTagline: string;
  brandName: string;
  primaryColor: string;
  logoUrl: string;
  faviconUrl: string;
  footerText: string;
  fontFamily: FontFamilyKey;
  commentsEnabled: boolean;
  registrationOpen: boolean;
  /** Settings → Reading: IANA time zone for dates shown to visitors (default `UTC`). */
  timezone: string;
  /** Settings → Reading: date format tokens (default `YYYY-MM-DD`), see `formatSiteDate`. */
  dateFormat: string;
  /** Admin → Customise: corners and buttons (shared/ui-tokens.ts). */
  uiTokens: UiTokens;
}

export interface PublicNavLink {
  label: string;
  href: string;
  /** Submenu links (one level). */
  children?: PublicNavLink[];
}

interface StoredMenuItem {
  id?: string;
  label: string;
  type?: 'custom' | 'page' | 'post';
  url?: string;
  refId?: string;
  parentId?: string | null;
}

/** Turns stored menu items into nested links; page/post items link to published content only. */
async function buildMenuLinks(db: ReturnType<typeof getDatabase>['db'], items: StoredMenuItem[]): Promise<PublicNavLink[]> {
  const { posts, terms } = schemaFor(db);
  const refIds = items.filter((i) => i.type === 'page' || i.type === 'post').map((i) => i.refId ?? '');
  const refs = refIds.length
    ? await execAll(
        db
          .select({ id: posts.id, slug: posts.slug, postTypeSlug: posts.postTypeSlug })
          .from(posts)
          .where(and(inArray(posts.id, refIds), eq(posts.status, 'published'), notFuture(posts)))
      )
    : [];
  const hrefById = new Map(refs.map((r) => [r.id, r.postTypeSlug === 'page' ? `/${r.slug}` : `/${r.postTypeSlug}/${r.slug}`]));

  const linkFor = (i: StoredMenuItem): PublicNavLink | null => {
    const href = i.type === 'page' || i.type === 'post' ? hrefById.get(i.refId ?? '') : i.url;
    return href ? { label: i.label, href } : null;
  };
  const top: Array<{ id?: string; link: PublicNavLink }> = [];
  for (const i of items) {
    if (i.parentId) continue;
    const link = linkFor(i);
    if (link) top.push({ id: i.id, link });
  }
  for (const i of items) {
    if (!i.parentId) continue;
    const parent = top.find((t) => t.id === i.parentId);
    const link = linkFor(i);
    if (parent && link) (parent.link.children ??= []).push(link);
  }
  return top.map((t) => t.link);
}

export interface PublicPostDTO {
  id: string;
  postTypeSlug: string;
  title: string;
  slug: string;
  excerpt: string | null;
  contentBlocks: Array<Record<string, unknown>>;
  authorName: string;
  publishedAt: string | null;
  updatedAt: string;
  seoTitle: string | null;
  seoDescription: string | null;
  ogImage?: string | null;
  /** Canonical override (task 116); null = own address. */
  canonicalUrl?: string | null;
  /** Per-post robots (task 116); null = site default. */
  seoRobots?: string | null;
  /** Plugin pages only: checked canonical/product/breadcrumb SEO (shared/seo.ts), printed by the head. */
  seo?: PluginPageSeoData;
  visibility?: 'public' | 'members' | 'password';
  /** Resolved embed behaviour for this post/page (global setting + per-post override). Default true. */
  embedsClickToLoad?: boolean;
  /** Whether visitors may comment (site setting and the post's own switch); single-post lookups only. */
  commentsOpen?: boolean;
  /** Set by theme routing: true when a members-only body/fields were stripped for this viewer. */
  locked?: boolean;
  featuredImageUrl?: string | null;
  /** Alternative text and size of the featured image, for the `<img>` that shows it. */
  featuredImage?: { alt: string; width: number | null; height: number | null } | null;
  customFields: Record<string, unknown>;
}

/**
 * Short text for a list: the author's excerpt, or the start of the post. Never the body of a members-only or
 * password post, and not on the post itself (`loadPostDTO`), where the whole text follows.
 */
function listExcerpt(r: { excerpt: string | null; contentBlocks: string; visibility?: string | null }): string | null {
  if (toVisibility(r.visibility ?? null) !== 'public') return r.excerpt;
  return feedSummary(r.excerpt, r.contentBlocks, 160) || null;
}

function featuredImageOf(r: { featuredImageFileName: string | null; featuredImageAlt: string | null; featuredImageWidth: number | null; featuredImageHeight: number | null }): Pick<PublicPostDTO, 'featuredImageUrl' | 'featuredImage'> {
  if (!r.featuredImageFileName) return { featuredImageUrl: null, featuredImage: null };
  return {
    featuredImageUrl: mediaPublicUrl(r.featuredImageFileName),
    featuredImage: { alt: r.featuredImageAlt ?? '', width: r.featuredImageWidth, height: r.featuredImageHeight },
  };
}

/** The visibility a reader sees: anything unknown is public; `password` must survive so themes can lock the body. */
export function toVisibility(v: string | null | undefined): 'public' | 'members' | 'password' {
  return v === 'members' || v === 'password' ? v : 'public';
}

/** Global embed click-to-load setting (default on); a post/page override wins over it. */
async function globalEmbedsClickToLoad(db: ReturnType<typeof getDatabase>['db']): Promise<boolean> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(
    db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'embeds_click_to_load'))
  );
  return parseEmbedsClickToLoad(row?.value);
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

export async function getPublicSiteSettings(): Promise<PublicSiteSettings> {
  const { db } = getDatabase(getDbPath());
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(
    db
      .select()
      .from(siteSettings)
      .where(eq(siteSettings.isPublic, true))
  );

  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }

  // Customiser preview: only set inside an authorised `?mayo_preview` admin request (app.ts).
  const draft = getActivePreviewDraft();
  if (draft) {
    if (draft.siteTitle !== undefined) map.site_title = draft.siteTitle;
    if (draft.siteTagline !== undefined) map.site_tagline = draft.siteTagline;
    if (draft.primaryColor !== undefined) map.primary_color = draft.primaryColor;
    if (draft.logoUrl !== undefined) map.logo_url = draft.logoUrl;
    if (draft.uiCorners !== undefined) map.ui_corners = draft.uiCorners;
    if (draft.uiButtons !== undefined) map.ui_buttons = draft.uiButtons;
    if (draft.uiSpacing !== undefined) map.ui_spacing = draft.uiSpacing;
    if (draft.fontFamily !== undefined) map.font_family = draft.fontFamily;
  }

  return {
    siteTitle: map.site_title ?? 'mayo',
    siteTagline: map.site_tagline ?? '',
    brandName: map.brand_name ?? map.site_title ?? 'mayo',
    primaryColor: map.primary_color ?? '#2563eb',
    logoUrl: map.logo_url ?? '',
    faviconUrl: map.favicon_url ?? '',
    footerText: map.footer_text ?? '',
    fontFamily: isFontFamilyKey(map.font_family) ? map.font_family : 'system',
    commentsEnabled: (map.comments_enabled ?? 'true') === 'true',
    registrationOpen: (map.registration_open ?? 'false') === 'true',
    timezone: isValidTimeZone(map.timezone) ? map.timezone!.trim() : 'UTC',
    dateFormat: map.date_format?.trim() || DEFAULT_DATE_FORMAT,
    uiTokens: readUiTokens(map),
  };
}

/**
 * Menu links for a location, after the `wp_nav_menu_items` filter (plugins may add, remove or reorder
 * links). The result is checked: safe hrefs only, short labels, one submenu level, max 50 links.
 */
export async function getPublicNavigation(location: 'header' | 'footer' = 'header'): Promise<PublicNavLink[]> {
  const links = await inPageLanguage(await buildPublicNavigation(location));
  const filtered = await pluginEngine.filters.apply('wp_nav_menu_items', links, { location }).catch(() => links);
  if (filtered === links) return links;
  return cleanNavLinks(filtered, 0) ?? links;
}

/** On a page in another language, links lead to the translation (with its title) where there is one. */
async function inPageLanguage(links: PublicNavLink[]): Promise<PublicNavLink[]> {
  const { db } = getDatabase(getDbPath());
  const config = await getLocaleConfig(db);
  if (config.supportedLocales.length < 2) return links;
  const { locale } = splitLocale(currentPublicPath(), config);
  if (locale === config.defaultLocale) return links;
  const convert = async (link: PublicNavLink): Promise<PublicNavLink> => {
    const children = link.children ? await Promise.all(link.children.map(convert)) : undefined;
    const [, path, rest] = /^(\/(?!\/)[^?#]*)(.*)$/.exec(link.href) ?? [];
    const to = path ? await localizePath(db, config, path, locale) : null;
    return {
      label: to?.title && link.label === to.sourceTitle ? to.title : link.label,
      href: to ? to.path + rest : link.href,
      ...(children ? { children } : {}),
    };
  };
  return Promise.all(links.map(convert));
}

function cleanNavLinks(value: unknown, depth: number): PublicNavLink[] | null {
  if (!Array.isArray(value)) return null;
  const out: PublicNavLink[] = [];
  for (const item of value.slice(0, 50)) {
    const o = item as { label?: unknown; href?: unknown; children?: unknown };
    if (typeof o?.label !== 'string' || typeof o.href !== 'string') continue;
    const href = sanitizeHref(o.href);
    const label = stripAllTags(o.label).slice(0, 100);
    if (!label || !href) continue;
    const children = depth === 0 ? cleanNavLinks(o.children, 1) : null;
    out.push({ label, href, ...(children && children.length ? { children } : {}) });
  }
  return out;
}

async function buildPublicNavigation(location: 'header' | 'footer'): Promise<PublicNavLink[]> {
  const { db } = getDatabase(getDbPath());
  const { customPostTypes, menus } = schemaFor(db);

  const draft = getActivePreviewDraft();
  const previewHeader = location === 'header' && draft?.headerMenuId !== undefined;
  const menuRow = previewHeader
    ? draft?.headerMenuId
      ? await execGet(db.select().from(menus).where(eq(menus.id, draft.headerMenuId)))
      : undefined
    : await execGet(db.select().from(menus).where(eq(menus.location, location)));
  if (menuRow) {
    try {
      const parsed = JSON.parse(menuRow.itemsJson) as StoredMenuItem[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return await buildMenuLinks(db, parsed);
      }
    } catch {
      // Fallback below
    }
  }

  if (location === 'footer') return [];

  const types = await execAll(
    db
      .select()
      .from(customPostTypes)
      .where(eq(customPostTypes.hasArchive, true))
      .orderBy(asc(customPostTypes.menuPosition))
  );

  const links: PublicNavLink[] = [{ label: 'Home', href: '/' }];
  for (const t of types) {
    links.push({ label: t.pluralName, href: `/${t.slug}` });
  }
  return links;
}

export interface PublicCommentDTO {
  id: string;
  /** The approved comment this one replies to, or null at the top level. */
  parentId: string | null;
  authorName: string;
  content: string;
  createdAt: string;
}

/**
 * Approved comments of a post, oldest first. Without options every approved comment is
 * returned (the theme contract); `limit`/`offset` page them for a busy post, and the
 * paged form also reports the total so a theme can print "page 2 of 5".
 */
export async function getApprovedCommentsForPost(
  postId: string,
  options: { limit?: number; offset?: number } = {}
): Promise<PublicCommentDTO[]> {
  const { db } = getDatabase(getDbPath());
  const { comments } = schemaFor(db);
  const limit = options.limit === undefined ? undefined : Math.min(200, Math.max(1, Math.trunc(options.limit) || 1));
  const offset = Math.max(0, Math.trunc(options.offset ?? 0) || 0);
  const query = db
    .select({
      id: comments.id,
      parentId: comments.parentId,
      authorName: comments.authorName,
      content: comments.content,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .where(and(eq(comments.postId, postId), eq(comments.status, 'approved')))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  const rows = await execAll(limit === undefined ? query.offset(offset) : query.limit(limit).offset(offset));
  // comment_text filter (e.g. word filters, links to profiles): plain text in, plain text out.
  return Promise.all(
    rows.map(async (c) => {
      const out = await pluginEngine.filters.apply('comment_text', c.content, { commentId: c.id, postId }).catch(() => c.content);
      return { ...c, content: typeof out === 'string' ? stripAllTags(out).slice(0, 20_000) : c.content };
    })
  );
}

export async function countApprovedCommentsForPost(postId: string): Promise<number> {
  const { db } = getDatabase(getDbPath());
  const { comments } = schemaFor(db);
  const row = await execGet(
    db.select({ total: count() }).from(comments).where(and(eq(comments.postId, postId), eq(comments.status, 'approved')))
  );
  return Number(row?.total ?? 0);
}

/** One page of approved comments plus the total, for `GET /api/v1/comments/public` and themes. */
export async function getApprovedCommentsPage(
  postId: string,
  page: number,
  perPage: number
): Promise<{ items: PublicCommentDTO[]; total: number; page: number; perPage: number }> {
  const safePage = Math.min(10_000, Math.max(1, Math.trunc(page) || 1));
  const safePerPage = Math.min(100, Math.max(1, Math.trunc(perPage) || 20));
  const [items, total] = await Promise.all([
    getApprovedCommentsForPost(postId, { limit: safePerPage, offset: (safePage - 1) * safePerPage }),
    countApprovedCommentsForPost(postId),
  ]);
  return { items, total, page: safePage, perPage: safePerPage };
}

/** Stored blocks as an array; rows written as a whole document object give their content list. */
export function parseBlocks(raw: string): Array<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>;
    const content = (parsed as { content?: unknown } | null)?.content;
    return Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

export async function getPublishedPostsByTerm(
  taxonomySlug: string,
  termSlug: string,
  options: { limit?: number; offset?: number; type?: string; locale?: string } = {}
): Promise<{ term: { name: string; slug: string; description: string | null; seoTitle: string | null; seoDescription: string | null; canonicalUrl: string | null; seoRobots: string | null } | null; items: PublicPostDTO[] }> {
  const { db } = getDatabase(getDbPath());
  const { mediaAssets, posts, postTerms, terms, users } = schemaFor(db);
  const termRow = await execGet(
    db
      .select()
      .from(terms)
      .where(and(eq(terms.taxonomySlug, taxonomySlug), eq(terms.slug, termSlug)))
  );

  if (!termRow) return { term: null, items: [] };

  const rows = await execAll(
    db
      .select({
        id: posts.id,
        postTypeSlug: posts.postTypeSlug,
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        seoTitle: posts.seoTitle,
        seoDescription: posts.seoDescription,
        canonicalUrl: posts.canonicalUrl,
        seoRobots: posts.seoRobots,
        ogImage: posts.ogImage,
        visibility: posts.visibility,
        embedsClickToLoad: posts.embedsClickToLoad,
        authorName: users.displayName,
        featuredImageFileName: mediaAssets.fileName,
        featuredImageAlt: mediaAssets.altText,
        featuredImageWidth: mediaAssets.width,
        featuredImageHeight: mediaAssets.height,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
      .where(
        and(
          // A sub-select, not a join: a post in both the parent and the child is listed once.
          inArray(posts.id, db.select({ id: postTerms.postId }).from(postTerms).where(inArray(postTerms.termId, await termTreeIds(db, termRow.id)))),
          eq(posts.status, 'published'),
          notFuture(posts),
          options.type ? eq(posts.postTypeSlug, options.type) : undefined,
          await localeCondition(options.locale)
        )
      )
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      // Never the whole term: a large category would otherwise be read and printed in one request.
      .limit(options.limit ?? 50)
      .offset(options.offset ?? 0)
  );

  const fields = await customFieldsFor(rows);
  const embedsGlobal = await globalEmbedsClickToLoad(db);
  const items = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      postTypeSlug: r.postTypeSlug,
      title: r.title,
      slug: r.slug,
      excerpt: listExcerpt(r),
      contentBlocks: parseBlocks(r.contentBlocks),
      authorName: r.authorName,
      publishedAt: r.publishedAt,
      updatedAt: r.updatedAt,
      seoTitle: r.seoTitle,
      seoDescription: r.seoDescription,
      canonicalUrl: r.canonicalUrl ?? null,
      seoRobots: r.seoRobots ?? null,
      ...featuredImageOf(r),
      visibility: toVisibility(r.visibility),
    embedsClickToLoad: resolveEmbedsClickToLoad(embedsGlobal, r.embedsClickToLoad ?? null),
      customFields: fields.get(r.id) ?? {},
    }))
  );

  return {
    term: { name: termRow.name, slug: termRow.slug, description: termRow.description, seoTitle: termRow.seoTitle ?? null, seoDescription: termRow.seoDescription ?? null, canonicalUrl: termRow.canonicalUrl ?? null, seoRobots: termRow.seoRobots ?? null },
    items,
  };
}

/** Published blog posts by one author (by username), newest first; author is null when no such user. */
export async function getPublishedPostsByAuthor(
  username: string,
  options: { limit?: number; offset?: number; locale?: string } = {}
): Promise<{ author: { username: string; name: string; avatarUrl: string | null } | null; items: PublicPostDTO[] }> {
  const { db } = getDatabase(getDbPath());
  const { mediaAssets, posts, users } = schemaFor(db);
  const userRow = await execGet(
    db
      .select({ id: users.id, username: users.username, displayName: users.displayName, avatarUrl: users.avatarUrl, status: users.status })
      .from(users)
      .where(sql`lower(${users.username}) = ${username.toLowerCase()}`)
  );
  // A suspended or still-pending author's archive is not a public page (the
  // sitemap already leaves them out; the page itself must agree).
  if (!userRow || userRow.status !== 'active') return { author: null, items: [] };
  const rows = await execAll(
    db
      .select({
        id: posts.id,
        postTypeSlug: posts.postTypeSlug,
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        seoTitle: posts.seoTitle,
        seoDescription: posts.seoDescription,
        canonicalUrl: posts.canonicalUrl,
        seoRobots: posts.seoRobots,
        ogImage: posts.ogImage,
        visibility: posts.visibility,
        embedsClickToLoad: posts.embedsClickToLoad,
        authorName: users.displayName,
        featuredImageFileName: mediaAssets.fileName,
        featuredImageAlt: mediaAssets.altText,
        featuredImageWidth: mediaAssets.width,
        featuredImageHeight: mediaAssets.height,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
      .where(
        and(
          eq(posts.authorId, userRow.id),
          eq(posts.postTypeSlug, 'post'),
          eq(posts.status, 'published'),
          notFuture(posts),
          await localeCondition(options.locale)
        )
      )
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(options.limit ?? 50)
      .offset(options.offset ?? 0)
  );
  const fields = await customFieldsFor(rows);
  const embedsGlobal = await globalEmbedsClickToLoad(db);
  const items = rows.map((r) => ({
    id: r.id,
    postTypeSlug: r.postTypeSlug,
    title: r.title,
    slug: r.slug,
    excerpt: listExcerpt(r),
    contentBlocks: parseBlocks(r.contentBlocks),
    authorName: r.authorName,
    publishedAt: r.publishedAt,
    updatedAt: r.updatedAt,
    seoTitle: r.seoTitle,
    seoDescription: r.seoDescription,
    canonicalUrl: r.canonicalUrl ?? null,
    seoRobots: r.seoRobots ?? null,
    ...featuredImageOf(r),
    visibility: toVisibility(r.visibility),
      embedsClickToLoad: resolveEmbedsClickToLoad(embedsGlobal, r.embedsClickToLoad ?? null),
    customFields: fields.get(r.id) ?? {},
  }));
  return { author: { username: userRow.username, name: userRow.displayName || userRow.username, avatarUrl: userRow.avatarUrl ?? null }, items };
}

export interface PublicTermDTO {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  /** Published posts with this term. */
  count: number;
}

/** Terms of a taxonomy with at least one published post (optionally only the terms of one post), in manual order, then by name. */
export async function getPublicTerms(taxonomySlug: string, postId?: string): Promise<PublicTermDTO[]> {
  const { db } = getDatabase(getDbPath());
  const { posts, postTerms, terms } = schemaFor(db);
  const conditions = [eq(terms.taxonomySlug, taxonomySlug), eq(posts.status, 'published'), notFuture(posts)];
  if (postId) conditions.push(eq(posts.id, postId));
  const rows = await execAll(
    db
      .select({ id: terms.id, name: terms.name, slug: terms.slug, description: terms.description, count: count(posts.id) })
      .from(terms)
      .innerJoin(postTerms, eq(postTerms.termId, terms.id))
      .innerJoin(posts, eq(postTerms.postId, posts.id))
      .where(and(...conditions))
      .groupBy(terms.id, terms.name, terms.slug, terms.description, terms.menuOrder)
      .orderBy(asc(terms.menuOrder), asc(terms.name))
  );
  return rows.map((r) => ({ ...r, count: Number(r.count) }));
}

export async function searchPublishedPosts(query: string, options: { locale?: string; limit?: number; offset?: number } = {}): Promise<PublicPostDTO[]> {
  const q = query.trim();
  if (!q) return [];
  const connection = getDatabase(getDbPath());
  const { db } = connection;
  const { mediaAssets, posts, users } = schemaFor(db);
  const inLocale = await localeCondition(options.locale);

  const limit = Math.min(Math.max(Math.floor(options.limit ?? 30) || 30, 1), 100);
  const offset = Math.max(Math.floor(options.offset ?? 0) || 0, 0);
  const ftsHits = await searchPublished(connection, q, offset + limit);
  if (ftsHits.length > 0) {
    // A page past the last hit is empty; it must not start the other search below.
    const hitIds = ftsHits.slice(offset).map((h) => h.id);
    if (hitIds.length === 0) return [];
    const rows = await execAll(
      db
        .select({
          id: posts.id,
          postTypeSlug: posts.postTypeSlug,
          title: posts.title,
          slug: posts.slug,
          excerpt: posts.excerpt,
          contentBlocks: posts.contentBlocks,
          publishedAt: posts.publishedAt,
          updatedAt: posts.updatedAt,
          seoTitle: posts.seoTitle,
          seoDescription: posts.seoDescription,
          canonicalUrl: posts.canonicalUrl,
          seoRobots: posts.seoRobots,
          embedsClickToLoad: posts.embedsClickToLoad,
          authorName: users.displayName,
        featuredImageFileName: mediaAssets.fileName,
        featuredImageAlt: mediaAssets.altText,
        featuredImageWidth: mediaAssets.width,
        featuredImageHeight: mediaAssets.height,
        })
        .from(posts)
        .innerJoin(users, eq(posts.authorId, users.id))
        .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
        .where(and(eq(posts.status, 'published'), eq(posts.visibility, 'public'), notFuture(posts), inArray(posts.id, hitIds), inLocale))
    );

    const embedsGlobal = await globalEmbedsClickToLoad(db);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return hitIds
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({
        id: r.id,
        postTypeSlug: r.postTypeSlug,
        title: r.title,
        slug: r.slug,
        excerpt: listExcerpt(r),
        contentBlocks: parseBlocks(r.contentBlocks),
        authorName: r.authorName,
        publishedAt: r.publishedAt,
        updatedAt: r.updatedAt,
        seoTitle: r.seoTitle,
        seoDescription: r.seoDescription,
        canonicalUrl: r.canonicalUrl ?? null,
        seoRobots: r.seoRobots ?? null,
        ...featuredImageOf(r),
        embedsClickToLoad: resolveEmbedsClickToLoad(embedsGlobal, r.embedsClickToLoad ?? null),
        customFields: {},
      }));
  }

  const pattern = `%${q.replace(/[!%_]/g, '!$&')}%`;

  const matching = db
      .select({
        id: posts.id,
        postTypeSlug: posts.postTypeSlug,
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        seoTitle: posts.seoTitle,
        seoDescription: posts.seoDescription,
        canonicalUrl: posts.canonicalUrl,
        seoRobots: posts.seoRobots,
        ogImage: posts.ogImage,
        visibility: posts.visibility,
        embedsClickToLoad: posts.embedsClickToLoad,
        authorName: users.displayName,
        featuredImageFileName: mediaAssets.fileName,
        featuredImageAlt: mediaAssets.altText,
        featuredImageWidth: mediaAssets.width,
        featuredImageHeight: mediaAssets.height,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
      .where(
        and(
          eq(posts.status, 'published'),
          eq(posts.visibility, 'public'),
          notFuture(posts),
          sql`(${posts.title} LIKE ${pattern} ESCAPE '!' OR ${posts.excerpt} LIKE ${pattern} ESCAPE '!' OR ${posts.contentBlocks} LIKE ${pattern} ESCAPE '!')`,
          inLocale
        )
      )
      .orderBy(desc(posts.publishedAt), desc(posts.id));
  const rows = (await findInText((size, from) => execAll(matching.limit(size).offset(from)), q, offset + limit)).slice(offset);

  const fields = await customFieldsFor(rows);
  const embedsGlobal = await globalEmbedsClickToLoad(db);
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      postTypeSlug: r.postTypeSlug,
      title: r.title,
      slug: r.slug,
      excerpt: listExcerpt(r),
      contentBlocks: parseBlocks(r.contentBlocks),
      authorName: r.authorName,
      publishedAt: r.publishedAt,
      updatedAt: r.updatedAt,
      seoTitle: r.seoTitle,
      seoDescription: r.seoDescription,
      canonicalUrl: r.canonicalUrl ?? null,
      seoRobots: r.seoRobots ?? null,
      ...featuredImageOf(r),
      visibility: toVisibility(r.visibility),
      embedsClickToLoad: resolveEmbedsClickToLoad(embedsGlobal, r.embedsClickToLoad ?? null),
      customFields: fields.get(r.id) ?? {},
    }))
  );
}

/**
 * Custom field values for a list of posts: one query for the types, one for their definitions, one for
 * the values and one for every related post, however long the list is.
 */
async function customFieldsFor(rows: Array<{ id: string; postTypeSlug: string }>): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (rows.length === 0) return out;
  const { db } = getDatabase(getDbPath());
  const { customFieldDefinitions, customPostTypes, postCustomFields } = schemaFor(db);
  const slugs = [...new Set(rows.map((r) => r.postTypeSlug))];
  const types = await execAll(db.select({ id: customPostTypes.id }).from(customPostTypes).where(inArray(customPostTypes.slug, slugs)));
  if (types.length === 0) return out;
  const defs = await execAll(db.select().from(customFieldDefinitions).where(inArray(customFieldDefinitions.postTypeId, types.map((t) => t.id))));
  if (defs.length === 0) return out;

  const defMap = new Map(defs.map((d) => [d.id, d]));
  const values: Array<typeof postCustomFields.$inferSelect> = [];
  // In slices, so the list never passes a database's limit on query parameters.
  for (let at = 0; at < rows.length; at += 500) {
    values.push(...(await execAll(db.select().from(postCustomFields).where(inArray(postCustomFields.postId, rows.slice(at, at + 500).map((r) => r.id))))));
  }

  const relations: Array<{ postId: string; key: string; value: unknown }> = [];
  for (const v of values) {
    const def = defMap.get(v.fieldDefinitionId);
    if (!def) continue;
    const value = deserializeFieldValue(def.fieldType, v.fieldValue);
    const fields = out.get(v.postId) ?? {};
    out.set(v.postId, fields);
    if (def.fieldType === 'relation') relations.push({ postId: v.postId, key: def.fieldKey, value });
    fields[def.fieldKey] = value;
  }
  const linked = await relatedPosts(relations.flatMap((r) => relationIds(r.value)));
  for (const r of relations) {
    const found = relationIds(r.value).map((id) => linked.get(id)).filter((p): p is PublicRelatedPost => Boolean(p));
    out.get(r.postId)![r.key] = Array.isArray(r.value) ? found : (found[0] ?? null);
  }
  return out;
}

export interface PublicRelatedPost {
  id: string;
  title: string;
  slug: string;
  url: string;
}

const relationIds = (value: unknown): string[] => (Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : []).map(String);

/**
 * The published posts among `ids` (relation field values), by id. Only one level deep: linked posts' own
 * relations are not expanded, so cycles can't loop.
 */
async function relatedPosts(ids: string[]): Promise<Map<string, PublicRelatedPost>> {
  const wanted = [...new Set(ids)];
  const found = new Map<string, PublicRelatedPost>();
  if (wanted.length === 0) return found;
  const { db } = getDatabase(getDbPath());
  const { posts } = schemaFor(db);
  for (let at = 0; at < wanted.length; at += 500) {
    const rows = await execAll(
      db
        .select({ id: posts.id, title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug })
        .from(posts)
        .where(and(inArray(posts.id, wanted.slice(at, at + 500)), eq(posts.status, 'published')))
    );
    for (const r of rows) found.set(r.id, { id: r.id, title: r.title, slug: r.slug, url: r.postTypeSlug === 'page' ? `/${r.slug}` : `/${r.postTypeSlug}/${r.slug}` });
  }
  return found;
}

/**
 * Which posts a listing shows for one language (scan B19). No condition when no locale is given or the
 * site has one language. The default language also shows posts in a language the site no longer lists,
 * so nothing written before a language was turned off disappears.
 */
async function localeCondition(locale: string | undefined): Promise<SQL | undefined> {
  if (!locale) return undefined;
  const { db } = getDatabase(getDbPath());
  const { posts } = schemaFor(db);
  const { defaultLocale, supportedLocales } = await getLocaleConfig(db);
  if (supportedLocales.length < 2) return undefined;
  if (locale !== defaultLocale) return eq(posts.locale, locale);
  return notInArray(posts.locale, supportedLocales.filter((l) => l !== defaultLocale));
}

/** The language of the page being shown (`/fr/…` is French), for lists on it such as the latest posts. */
export async function getPageLocale(): Promise<string> {
  return splitLocale(currentPublicPath(), await getLocaleConfig(getDatabase(getDbPath()).db)).locale;
}

/** The site's default language (Settings → Languages), for pages without a language prefix. */
export async function getDefaultLocale(): Promise<string> {
  return (await getLocaleConfig(getDatabase(getDbPath()).db)).defaultLocale;
}

/**
 * The home page feed: published blog posts only (pages and custom post types have their own URLs and archives).
 * Used by the default theme, HTML themes and the `index` route given to Astro themes.
 */
export async function getHomeFeedPosts(limit?: number, offset: number = 0, locale?: string): Promise<PublicPostDTO[]> {
  return getPublishedPosts('post', limit ?? (await getPostsPerPage()), offset, { locale });
}

/** Fallback when the "Posts per page" setting is missing or invalid. */
export const HOME_FEED_PER_PAGE = 10;

/** Settings → Reading → "Posts per page" (1 to 100): home feed and archive pages. */
export async function getPostsPerPage(): Promise<number> {
  const { db } = getDatabase(getDbPath());
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(
    db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'posts_per_page')).limit(1)
  );
  const n = Math.floor(Number(rows[0]?.value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 100) : HOME_FEED_PER_PAGE;
}

/** One page of the home feed (`?page=N` shows older ones): one extra row tells whether an older page exists. */
export async function getHomeFeedPage(
  pageParam: string | null,
  locale?: string
): Promise<{ posts: PublicPostDTO[]; page: number; hasNextPage: boolean }> {
  const page = Math.min(Math.max(Math.floor(Number(pageParam) || 1), 1), 10_000);
  const perPage = await getPostsPerPage();
  const found = await getHomeFeedPosts(perPage + 1, (page - 1) * perPage, locale);
  return { posts: found.slice(0, perPage), page, hasNextPage: found.length > perPage };
}

export async function getPublishedPosts(
  postTypeSlug?: string,
  limit: number = 20,
  offset: number = 0,
  options: { locale?: string } = {}
): Promise<PublicPostDTO[]> {
  const { db } = getDatabase(getDbPath());
  const { mediaAssets, posts, users } = schemaFor(db);
  const condition = and(
    eq(posts.status, 'published'),
    notFuture(posts),
    postTypeSlug ? eq(posts.postTypeSlug, postTypeSlug) : undefined,
    await localeCondition(options.locale)
  );

  const rows = await execAll(
    db
      .select({
        id: posts.id,
        postTypeSlug: posts.postTypeSlug,
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        seoTitle: posts.seoTitle,
        seoDescription: posts.seoDescription,
        canonicalUrl: posts.canonicalUrl,
        seoRobots: posts.seoRobots,
        ogImage: posts.ogImage,
        visibility: posts.visibility,
        embedsClickToLoad: posts.embedsClickToLoad,
        authorName: users.displayName,
        featuredImageFileName: mediaAssets.fileName,
        featuredImageAlt: mediaAssets.altText,
        featuredImageWidth: mediaAssets.width,
        featuredImageHeight: mediaAssets.height,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
      .where(condition)
      .orderBy(desc(posts.isSticky), desc(posts.publishedAt), desc(posts.createdAt))
      .limit(limit)
      .offset(offset)
  );

  const fields = await customFieldsFor(rows);
  const embedsGlobal = await globalEmbedsClickToLoad(db);
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      postTypeSlug: r.postTypeSlug,
      title: r.title,
      slug: r.slug,
      excerpt: listExcerpt(r),
      contentBlocks: parseBlocks(r.contentBlocks),
      authorName: r.authorName,
      publishedAt: r.publishedAt,
      updatedAt: r.updatedAt,
      seoTitle: r.seoTitle,
      seoDescription: r.seoDescription,
      canonicalUrl: r.canonicalUrl ?? null,
      seoRobots: r.seoRobots ?? null,
      ...featuredImageOf(r),
      visibility: toVisibility(r.visibility),
      embedsClickToLoad: resolveEmbedsClickToLoad(embedsGlobal, r.embedsClickToLoad ?? null),
      customFields: fields.get(r.id) ?? {},
    }))
  );
}

async function loadPostDTO(where: SQL | undefined): Promise<PublicPostDTO | null> {
  const { db } = getDatabase(getDbPath());
  const { mediaAssets, posts, users } = schemaFor(db);
  const row = await execGet(
    db
      .select({
        id: posts.id,
        postTypeSlug: posts.postTypeSlug,
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        seoTitle: posts.seoTitle,
        seoDescription: posts.seoDescription,
        canonicalUrl: posts.canonicalUrl,
        seoRobots: posts.seoRobots,
        ogImage: posts.ogImage,
        visibility: posts.visibility,
        embedsClickToLoad: posts.embedsClickToLoad,
        featuredImageFileName: mediaAssets.fileName,
        featuredImageAlt: mediaAssets.altText,
        featuredImageWidth: mediaAssets.width,
        featuredImageHeight: mediaAssets.height,
        authorName: users.displayName,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
      .where(where)
  );

  if (!row) return null;
  const embedsGlobal = await globalEmbedsClickToLoad(db);

  return {
    id: row.id,
    postTypeSlug: row.postTypeSlug,
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt,
    contentBlocks: parseBlocks(row.contentBlocks),
    authorName: row.authorName,
    publishedAt: row.publishedAt,
    updatedAt: row.updatedAt,
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    canonicalUrl: row.canonicalUrl ?? null,
    seoRobots: row.seoRobots ?? null,
    ogImage: row.ogImage ?? null,
    visibility: toVisibility(row.visibility),
    embedsClickToLoad: resolveEmbedsClickToLoad(embedsGlobal, row.embedsClickToLoad ?? null),
    commentsOpen: (await getPublicSiteSettings()).commentsEnabled && (await getCommentsOpen(db, row.id)),
    ...featuredImageOf(row),
    customFields: (await customFieldsFor([row])).get(row.id) ?? {},
  };
}

export async function getPublishedPostBySlug(
  postTypeSlug: string,
  slug: string
): Promise<PublicPostDTO | null> {
  const { posts } = schemaFor();
  return loadPostDTO(and(eq(posts.postTypeSlug, postTypeSlug), eq(posts.slug, slug), eq(posts.status, 'published')));
}

/** Any non-trashed post by id, for signed draft previews (see preview-service.ts). */
export async function getPostForPreview(postId: string): Promise<PublicPostDTO | null> {
  const { posts } = schemaFor();
  return loadPostDTO(and(eq(posts.id, postId), ne(posts.status, 'trash')));
}

export async function getArchivePostType(slug: string): Promise<{ slug: string; pluralName: string; description: string | null } | null> {
  const { db } = getDatabase(getDbPath());
  const { customPostTypes } = schemaFor(db);
  const cpt = await execGet(
    db
      .select({
        slug: customPostTypes.slug,
        pluralName: customPostTypes.pluralName,
        description: customPostTypes.description,
        hasArchive: customPostTypes.hasArchive,
      })
      .from(customPostTypes)
      .where(eq(customPostTypes.slug, slug))
  );

  if (!cpt || !cpt.hasArchive) return null;
  return { slug: cpt.slug, pluralName: cpt.pluralName, description: cpt.description };
}

/** A post row as the archive/adjacent/related queries select it. */
interface PostRowLike {
  id: string;
  postTypeSlug: string;
  title: string;
  slug: string;
  excerpt: string | null;
  contentBlocks: string;
  publishedAt: string | null;
  updatedAt: string;
  seoTitle: string | null;
  seoDescription: string | null;
  ogImage?: string | null;
  visibility: string | null;
  embedsClickToLoad: boolean | null;
  authorName: string;
  featuredImageFileName: string | null;
  featuredImageAlt: string | null;
  featuredImageWidth: number | null;
  featuredImageHeight: number | null;
}

async function mapPostRows(db: ReturnType<typeof getDatabase>['db'], rows: PostRowLike[]): Promise<PublicPostDTO[]> {
  const fields = await customFieldsFor(rows);
  const embedsGlobal = await globalEmbedsClickToLoad(db);
  return rows.map((r) => ({
    id: r.id,
    postTypeSlug: r.postTypeSlug,
    title: r.title,
    slug: r.slug,
    excerpt: listExcerpt(r),
    contentBlocks: parseBlocks(r.contentBlocks),
    authorName: r.authorName,
    publishedAt: r.publishedAt,
    updatedAt: r.updatedAt,
    seoTitle: r.seoTitle,
    seoDescription: r.seoDescription,
    ogImage: r.ogImage ?? null,
    ...featuredImageOf(r),
    visibility: toVisibility(r.visibility),
    embedsClickToLoad: resolveEmbedsClickToLoad(embedsGlobal, r.embedsClickToLoad ?? null),
    customFields: fields.get(r.id) ?? {},
  }));
}

/** The columns every public post list selects (one shape for date/adjacent/related). */
function postListSelect(db: ReturnType<typeof getDatabase>['db']) {
  const { mediaAssets, posts, users } = schemaFor(db);
  return db
    .select({
      id: posts.id,
      postTypeSlug: posts.postTypeSlug,
      title: posts.title,
      slug: posts.slug,
      excerpt: posts.excerpt,
      contentBlocks: posts.contentBlocks,
      publishedAt: posts.publishedAt,
      updatedAt: posts.updatedAt,
      seoTitle: posts.seoTitle,
      seoDescription: posts.seoDescription,
      ogImage: posts.ogImage,
      visibility: posts.visibility,
      embedsClickToLoad: posts.embedsClickToLoad,
      authorName: users.displayName,
      featuredImageFileName: mediaAssets.fileName,
      featuredImageAlt: mediaAssets.altText,
      featuredImageWidth: mediaAssets.width,
      featuredImageHeight: mediaAssets.height,
    })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id));
}

/**
 * Blog posts published in one date-archive period (`/2026/12`), newest first. The period is
 * matched on the published date (the creation date when none is stored) as a half-open text
 * range, which reads the same on SQLite, MySQL and PostgreSQL. Locked posts list as teasers,
 * exactly like the term and author archives; the caller locks their bodies per viewer.
 */
export async function getPublishedPostsByDate(
  archive: DateArchive,
  options: { limit?: number; offset?: number; locale?: string } = {}
): Promise<PublicPostDTO[]> {
  const { db } = getDatabase(getDbPath());
  const { posts } = schemaFor(db);
  const when = sql`coalesce(${posts.publishedAt}, ${posts.createdAt})`;
  const rows = await execAll(
    postListSelect(db)
      .where(
        and(
          eq(posts.status, 'published'),
          eq(posts.postTypeSlug, 'post'),
          sql`${when} >= ${archive.from}`,
          sql`${when} < ${archive.to}`,
          await localeCondition(options.locale)
        )
      )
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(options.limit ?? 50)
      .offset(options.offset ?? 0)
  );
  return mapPostRows(db, rows);
}

export interface PublicDateArchive {
  year: number;
  month: number;
  /** `/2026/12` */
  path: string;
  /** Published blog posts in that month. */
  count: number;
}

/** Months that hold at least one published blog post, newest first — for an archive index/sidebar. */
export async function getDateArchives(options: { locale?: string } = {}): Promise<PublicDateArchive[]> {
  const { db } = getDatabase(getDbPath());
  const { posts } = schemaFor(db);
  const month = sql<string>`substr(coalesce(${posts.publishedAt}, ${posts.createdAt}), 1, 7)`;
  const rows = await execAll(
    db
      .select({ month, count: count(posts.id) })
      .from(posts)
      .where(and(eq(posts.status, 'published'), eq(posts.postTypeSlug, 'post'), await localeCondition(options.locale)))
      .groupBy(month)
      .orderBy(desc(month))
  );
  return rows.flatMap((r) => {
    const m = /^(\d{4})-(\d{2})$/.exec(r.month ?? '');
    return m ? [{ year: Number(m[1]), month: Number(m[2]), path: `/${m[1]}/${m[2]}`, count: Number(r.count) }] : [];
  });
}

export interface PublicAuthorDTO {
  username: string;
  name: string;
  avatarUrl: string | null;
  /** Published blog posts by this author. */
  count: number;
}

/**
 * Authors with at least one published blog post, by name — for an author index. Suspended and
 * pending accounts are left out, and no email address is ever included.
 */
export async function getPublicAuthors(): Promise<PublicAuthorDTO[]> {
  const { db } = getDatabase(getDbPath());
  const { posts, users } = schemaFor(db);
  const rows = await execAll(
    db
      .select({ username: users.username, name: users.displayName, avatarUrl: users.avatarUrl, count: count(posts.id) })
      .from(users)
      .innerJoin(posts, eq(posts.authorId, users.id))
      .where(and(eq(users.status, 'active'), eq(posts.status, 'published'), eq(posts.postTypeSlug, 'post')))
      .groupBy(users.id, users.username, users.displayName, users.avatarUrl)
      .orderBy(asc(users.displayName))
  );
  return rows.map((r) => ({ username: r.username, name: r.name || r.username, avatarUrl: r.avatarUrl, count: Number(r.count) }));
}

/** Public, already-live posts only: what adjacent/related may point at (never a locked or future post). */
function livePublic(posts: ReturnType<typeof schemaFor>['posts']): SQL {
  const now = new Date().toISOString();
  return and(
    eq(posts.status, 'published'),
    eq(posts.visibility, 'public'),
    or(sql`${posts.publishedAt} is null`, sql`${posts.publishedAt} <= ${now}`)
  )!;
}

/**
 * The older (`prev`) and newer (`next`) public post of the same type, for previous/next
 * navigation under a post. Null at either end, and for a post that is not itself public/live.
 */
export async function getAdjacentPosts(postId: string): Promise<{ prev: PublicPostDTO | null; next: PublicPostDTO | null }> {
  const { db } = getDatabase(getDbPath());
  const { posts } = schemaFor(db);
  const self = await execGet(
    db
      .select({ id: posts.id, postTypeSlug: posts.postTypeSlug, publishedAt: posts.publishedAt, createdAt: posts.createdAt })
      .from(posts)
      .where(and(eq(posts.id, postId), livePublic(posts)))
  );
  if (!self) return { prev: null, next: null };
  const when = self.publishedAt ?? self.createdAt;
  const at = sql`coalesce(${posts.publishedAt}, ${posts.createdAt})`;
  const sameType = and(livePublic(posts), eq(posts.postTypeSlug, self.postTypeSlug), ne(posts.id, self.id));
  const [older] = await execAll(
    postListSelect(db)
      .where(and(sameType, sql`(${at} < ${when} or (${at} = ${when} and ${posts.id} < ${self.id}))`))
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt), desc(posts.id))
      .limit(1)
  );
  const [newer] = await execAll(
    postListSelect(db)
      .where(and(sameType, sql`(${at} > ${when} or (${at} = ${when} and ${posts.id} > ${self.id}))`))
      .orderBy(asc(posts.publishedAt), asc(posts.createdAt), asc(posts.id))
      .limit(1)
  );
  const [prev, next] = await mapPostRows(db, [older, newer].filter((r): r is NonNullable<typeof r> => Boolean(r)));
  return { prev: older ? (prev ?? null) : null, next: newer ? ((older ? next : prev) ?? null) : null };
}

/**
 * Posts related to this one: same type, public and already live, sharing the most categories
 * and tags first (newest breaks ties); the newest of the type fill any empty places. The post
 * itself and locked/future posts never appear.
 */
export async function getRelatedPosts(postId: string, limit = 3): Promise<PublicPostDTO[]> {
  const wanted = Math.min(Math.max(Math.floor(limit) || 3, 1), 12);
  const { db } = getDatabase(getDbPath());
  const { posts, postTerms } = schemaFor(db);
  const self = await execGet(
    db.select({ id: posts.id, postTypeSlug: posts.postTypeSlug }).from(posts).where(and(eq(posts.id, postId), livePublic(posts)))
  );
  if (!self) return [];
  const termRows = await execAll(db.select({ termId: postTerms.termId }).from(postTerms).where(eq(postTerms.postId, self.id)));
  const termIds = termRows.map((t) => t.termId);
  const picked: string[] = [];
  if (termIds.length > 0) {
    const shared = await execAll(
      db
        .select({ id: posts.id, score: count(postTerms.termId), publishedAt: posts.publishedAt })
        .from(postTerms)
        .innerJoin(posts, eq(posts.id, postTerms.postId))
        .where(and(inArray(postTerms.termId, termIds), livePublic(posts), eq(posts.postTypeSlug, self.postTypeSlug), ne(posts.id, self.id)))
        .groupBy(posts.id, posts.publishedAt)
        .orderBy(desc(count(postTerms.termId)), desc(posts.publishedAt))
        .limit(wanted)
    );
    picked.push(...shared.map((r) => r.id));
  }
  if (picked.length < wanted) {
    const fill = await execAll(
      db
        .select({ id: posts.id })
        .from(posts)
        .where(and(livePublic(posts), eq(posts.postTypeSlug, self.postTypeSlug), ne(posts.id, self.id), picked.length ? notInArray(posts.id, picked) : undefined))
        .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
        .limit(wanted - picked.length)
    );
    picked.push(...fill.map((r) => r.id));
  }
  if (picked.length === 0) return [];
  const rows = await execAll(postListSelect(db).where(inArray(posts.id, picked)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return mapPostRows(db, picked.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r)));
}
