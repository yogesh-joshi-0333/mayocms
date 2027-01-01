import { renderPluginForm } from './services/plugins/plugin-forms.js';
import { expandShortcodes } from './services/plugins/shortcodes.js';
import { resolveArchiveLayout, resolveDesignLayout, resolveDesignPart, withFormsRendered } from './services/content/design-layout.js';
import { renderDesignBlock, type DesignBlockAttrs } from './services/content/design-sanitizer.js';
import { join } from 'node:path';
import { getSiteDir } from './config/paths.js';
import { getDatabase } from './db/client.js';
import { buildHreflangLinks, currentPublicPath, getLocaleConfig, getPostTranslations, languageName, localizePath, splitLocale } from './services/content/i18n-service.js';
import {
  getAdjacentPosts as adjacentPosts,
  countApprovedCommentsForPost,
  getApprovedCommentsForPost,
  getDateArchives as dateArchives,
  getPublicAuthors,
  getRelatedPosts as relatedPosts,
  getPublicNavigation,
  getPublicSiteSettings,
  getPublishedPostBySlug,
  getPageLocale,
  getPublishedPosts,
  getPublishedPostsByTerm,
  getPublicTerms,
  searchPublishedPosts,
  type PublicAuthorDTO,
  type PublicDateArchive,
  type PublicTermDTO,
  type PublicCommentDTO,
  type PublicNavLink,
  type PublicPostDTO,
  type PublicSiteSettings,
} from './services/content/public-content-service.js';
import { canonicalUrl } from './services/content/canonical-url.js';
import { buildCollectionJsonLd, buildProductJsonLd, buildProfileJsonLd, cleanMetaDescription, pagedLinks, withXDefault, type Crumb, dateArchiveOf, searchPageLinks, articleMeta, cleanMetaText, ArchiveFeedPaths, archiveFeedPaths, emptyArchiveRobots, normalizeCanonicalOverride, normalizeSeoRobots, postSeoPath } from '../shared/seo.js';
import { isIndexingAllowed } from './services/content/search-visibility.js';
import { extractPlainText, blocksToHtml, headingAnchors, renderLayoutBlockHtml, type HeadingAnchor, type TipTapNode } from './services/content/tiptap-html.js';
import { getEnvConfig } from './config/env.js';
import { getFocalPointsForUrls } from './services/media/media-service.js';
import { getFormByIdOrSlug } from '../plugins/form-builder/form-service.js';

import { sanitizeHeadHtml, sanitizePluginHtml } from './services/content/html-sanitizer.js';
import { pluginEngine } from './services/plugins/plugin-engine.js';
import { renderSlot, type SlotPostInput } from './services/plugins/site-slots.js';
import { getShownFields as shownFields, type ShownField } from './services/content/shown-fields.js';
export { getPluginData, getPluginPart } from './services/plugins/theme-data.js';
export { hasPluginPage } from './services/plugins/plugin-pages.js';
import {
  canAccessModel,
  publishedOnlyFor,
  getModel,
  getRecord,
  listRecords,
  type ListRecordsQuery,
  type ModelRecord,
} from './services/schema/model-service.js';
import {
  isMemberViewer,
  lockForViewer,
  lockPostsForViewer,
  resolveRoute,
  viewerUser,
  type ThemeRoute,
  type ThemeViewer,
  viewerMayReadPost,
} from './services/themes/route-resolver.js';
import type { TemplateRouteKind } from './services/themes/template-hierarchy.js';

import { MissingSuggestion, missingPageSuggestions } from './services/content/missing-page-suggestions.js';
import { Widget, WidgetArea, getWidgetAreas, renderWidgetsHtml } from './services/content/widgets.js';
export type { ThemeRoute, TemplateRouteKind, ThemeViewer };
// Block rendering helpers, so themes can render stored blocks (images, forms, tables…) themselves.
export {
  escapeHtml,
  extractPlainText,
  footnoteSectionHtml,
  renderInlineHtml,
  renderListItemHtml,
  renderTableHtml,
  sanitizeHref,
  tableHeaderSummary,
  type TipTapNode,
} from './services/content/tiptap-html.js';
/** Turns paragraphs that are one plugin shortcode into `rawHtml` blocks: call it before rendering stored blocks yourself. */
export { expandShortcodes };
export { mediaSrcset } from '../shared/media-srcset.js';
export { ensureContrast, readableTextColor } from '../shared/contrast.js';
export { FONT_STACKS } from '../shared/fonts.js';
export { formatSiteDate } from '../shared/site-date.js';
export { threadComments } from '../shared/comments.js';
export { shareLinks, type ShareLink } from '../shared/seo.js';
/** Reading time in whole minutes (200 words a minute) for a post byline; 0 for empty text. */
export { readingTimeMinutes } from '../shared/seo.js';

export interface ThemeSite {
  title: string;
  tagline: string;
  brandName: string;
  color: string;
  logoUrl: string;
  locale: string;
  /** Settings → Reading time zone (IANA name, default `UTC`). */
  timezone: string;
  /** Settings → Reading date format (default `YYYY-MM-DD`); pass the site to `formatSiteDate(date, site)`. */
  dateFormat: string;
}

export type ThemeMenuItem = PublicNavLink;

export interface ThemePost {
  id: string;
  type: string;
  title: string;
  slug: string;
  url: string;
  excerpt: string | null;
  html: string;
  publishedAt: string | null;
  updatedAt: string;
  author: string;
  seoTitle: string | null;
  seoDescription: string | null;
  fields: Record<string, unknown>;
  visibility: 'public' | 'members' | 'password';
  /** Featured image (or OG image) URL; only single-post lookups know the featured image. */
  featuredImageUrl: string | null;
  /** Stored TipTap blocks ([] when locked), for themes that render blocks themselves. */
  blocks: TipTapNode[];
  /** True when the post is members-only and the viewer is not signed in: `html` is '' and `fields` is {}. */
  locked: boolean;
  /**
   * True when the visual editor's layout (Theme Builder template or this post's own design) is in `html`:
   * it already contains the title, meta and content the design shows, so skip the theme's own title/meta.
   */
  designLayout?: boolean;
  /** Whether visitors may comment (site setting and this post's own switch); only single-post lookups know it. */
  commentsOpen?: boolean;
}

export type ThemeComment = PublicCommentDTO;

/** The filled-in custom fields of a post (none while it is locked), each with its label and its value as safe HTML. */
export async function getShownFields(post: Pick<ThemePost, 'type' | 'fields' | 'locked'>): Promise<ShownField[]> {
  return post.locked ? [] : shownFields(post.type, post.fields);
}
export type { ShownField };

export interface GetPostsQuery {
  type?: string;
  limit?: number;
  offset?: number;
  term?: { taxonomy: 'category' | 'post_tag'; slug: string };
  /** Defaults to an anonymous viewer: members-only posts come back locked. */
  viewer?: ThemeViewer;
}

function clampLimit(limit?: number, fallback = 20): number {
  const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.min(Math.max(n, 1), 100);
}

function clampOffset(offset?: number): number {
  const n = typeof offset === 'number' && Number.isFinite(offset) ? Math.floor(offset) : 0;
  return Math.max(n, 0);
}

/** ThemePost objects created by toThemePost, whose html is already sanitised. */
const mayoBuiltPosts = new WeakSet<ThemePost>();

function blocksToThemeHtml(blocks: TipTapNode[], embedsClickToLoad = true): string {
  if (!Array.isArray(blocks)) return '';
  const parts: string[] = [];
  let run: TipTapNode[] = [];
  // Anchors for the whole document, so heading ids and a contents block agree across split runs.
  const anchors = headingAnchors(blocks);
  const flush = () => {
    if (run.length) parts.push(sanitizePluginHtml(blocksToHtml(run, { embedsClickToLoad, headingAnchors: anchors })));
    run = [];
  };
  for (const b of blocks) {
    if (b?.type === 'design') {
      flush();
      parts.push(renderDesignBlock(b.attrs as DesignBlockAttrs));
      continue;
    }
    // Images, galleries, buttons, columns...: built by the renderer from escaped text and checked URLs,
    // so they skip the strict text allowlist (which has no <img>) like designs skip it.
    const layout = b ? renderLayoutBlockHtml(b, { embedsClickToLoad, headingAnchors: anchors }) : null;
    if (layout !== null) {
      flush();
      parts.push(layout);
    } else run.push(b);
  }
  flush();
  return parts.join(' ');
}

async function toThemePost(source: PublicPostDTO, isMember: boolean, withLayout = false): Promise<ThemePost> {
  const dto = lockForViewer(source, isMember);
  const locked = dto.locked === true;
  const applied = locked ? '' : await pluginEngine.filters.apply('the_content', dto.contentBlocks, { post: dto });
  // Paragraphs that are only a registered [shortcode] become the plugin's sanitised HTML.
  const filtered = Array.isArray(applied) ? await expandShortcodes(applied, { ...dto, type: dto.postTypeSlug }) : applied;
  // Text blocks keep the strict content allowlist; visual designs have their own sanitizer
  // (design-sanitizer.ts) because they need layout tags, classes and scoped styles.
  const html =
    typeof filtered === 'string'
      ? sanitizePluginHtml(filtered)
      : blocksToThemeHtml((await withFormsRendered((Array.isArray(filtered) ? filtered : dto.contentBlocks) as Array<Record<string, unknown>>)) as TipTapNode[], dto.embedsClickToLoad !== false);

  // Single-post requests: the visual layout replaces the post's article area.
  let finalHtml = html;
  let designLayout = false;
  if (withLayout && !locked && typeof filtered !== 'string') {
    const layout = await resolveDesignLayout({ ...dto, contentBlocks: (Array.isArray(filtered) ? filtered : dto.contentBlocks) as Array<Record<string, unknown>> });
    if (layout) {
      finalHtml = `${layout.before}${layout.hasContentSlot ? blocksToThemeHtml((await withFormsRendered(layout.contentBlocks)) as TipTapNode[], dto.embedsClickToLoad !== false) : ''}${layout.after}`;
      designLayout = true;
    }
  }

  const post: ThemePost = {
    id: dto.id,
    type: dto.postTypeSlug,
    title: dto.title,
    slug: dto.slug,
    url: dto.postTypeSlug === 'page' ? `/${dto.slug}` : `/${dto.postTypeSlug}/${dto.slug}`,
    excerpt: dto.excerpt,
    html: finalHtml,
    ...(designLayout ? { designLayout: true } : {}),
    publishedAt: dto.publishedAt,
    updatedAt: dto.updatedAt,
    author: dto.authorName,
    seoTitle: dto.seoTitle,
    seoDescription: dto.seoDescription,
    fields: dto.customFields,
    visibility: dto.visibility ?? 'public',
    featuredImageUrl: dto.featuredImageUrl ?? dto.ogImage ?? null,
    // Each embed carries the site's (or this post's) "load only after a click", for renderBlockHtml().
    blocks: locked
      ? []
      : (dto.contentBlocks as TipTapNode[]).map((b) =>
          b?.type === 'embed' ? { ...b, attrs: { ...b.attrs, clickToLoad: dto.embedsClickToLoad !== false } } : b),
    locked,
    ...(dto.commentsOpen === undefined ? {} : { commentsOpen: dto.commentsOpen }),
  };
  mayoBuiltPosts.add(post);
  return post;
}

export async function getSite(): Promise<ThemeSite> {
  const settings = await getPublicSiteSettings();
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const localeConfig = await getLocaleConfig(db);

  return {
    title: settings.siteTitle,
    tagline: settings.siteTagline,
    brandName: settings.brandName,
    color: settings.primaryColor,
    logoUrl: settings.logoUrl,
    locale: localeConfig.defaultLocale,
    timezone: settings.timezone,
    dateFormat: settings.dateFormat,
  };
}

export async function getMenu(location: 'header' | 'footer' = 'header'): Promise<ThemeMenuItem[]> {
  return getPublicNavigation(location);
}

/** The widgets placed in one area (Admin → Widgets), in order. */
export async function getWidgets(area: WidgetArea = 'sidebar'): Promise<Widget[]> {
  const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  return (await getWidgetAreas(db))[area];
}

/**
 * One widget area as safe HTML for a theme sidebar/footer. Recent posts and
 * categories are filled from published content; text is escaped, there is no
 * raw-HTML widget. Returns '' when the area is empty.
 */
export async function renderWidgets(area: WidgetArea = 'sidebar'): Promise<string> {
  const widgets = await getWidgets(area);
  if (widgets.length === 0) return '';
  const needsPosts = widgets.some((w) => w.type === 'recent-posts');
  const needsCategories = widgets.some((w) => w.type === 'categories');
  const [posts, terms] = await Promise.all([
    needsPosts ? getPosts({ type: 'post', limit: 20 }) : Promise.resolve([]),
    needsCategories ? getTerms('category') : Promise.resolve([]),
  ]);
  return renderWidgetsHtml(widgets, {
    recentPosts: posts.filter((p) => !p.locked).map((p) => ({ title: p.title, url: p.url })),
    categories: terms.map((t) => ({ name: t.name, url: `/category/${t.slug}`, count: t.count })),
  });
}

export interface ThemeLanguage {
  /** Language code, for `lang` and `hreflang`. */
  locale: string;
  /** The language's name in that language. */
  name: string;
  /** This page in that language, or its home page when there is no translation. */
  href: string;
  /** Home page in that language. */
  home: string;
  current: boolean;
}

/** The site's languages for a language switcher, or [] when the site has one language. */
export async function getLanguages(): Promise<ThemeLanguage[]> {
  const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  const config = await getLocaleConfig(db);
  if (config.supportedLocales.length < 2) return [];
  const path = currentPublicPath();
  const { locale: current } = splitLocale(path, config);
  return Promise.all(
    config.supportedLocales.map(async (locale) => {
      const home = locale === config.defaultLocale ? '/' : `/${locale}`;
      const href = locale === current ? path : ((await localizePath(db, config, path, locale))?.path ?? home);
      return { locale, name: languageName(locale), href, home, current: locale === current };
    })
  );
}

export async function getPosts(q?: GetPostsQuery): Promise<ThemePost[]> {
  const limit = clampLimit(q?.limit, 20);
  const offset = clampOffset(q?.offset);
  const member = await isMemberViewer(q?.viewer);
  const convert = async (list: PublicPostDTO[]) =>
    Promise.all((await lockPostsForViewer(list, q?.viewer)).map((dto) => toThemePost(dto, member)));

  const locale = await getPageLocale();
  if (q?.term) {
    const res = await getPublishedPostsByTerm(q.term.taxonomy, q.term.slug, { limit, offset, type: q.type, locale });
    return convert(res.items);
  }

  const items = await getPublishedPosts(q?.type, offset + limit, 0, { locale });
  return convert(items.slice(offset, offset + limit));
}

export async function getPost(type: string, slug: string, viewer?: ThemeViewer): Promise<ThemePost | null> {
  const dto = await getPublishedPostBySlug(type, slug);
  if (!dto) return null;
  const [locked] = await lockPostsForViewer([dto], viewer);
  return toThemePost(locked, await isMemberViewer(viewer), true);
}

export async function search(query: string, limit?: number, viewer?: ThemeViewer): Promise<ThemePost[]> {
  const capped = clampLimit(limit, 20);
  const items = await searchPublishedPosts(query, { limit: capped, locale: await getPageLocale() });
  const member = await isMemberViewer(viewer);
  const locked = await lockPostsForViewer(items.slice(0, capped), viewer);
  return Promise.all(locked.map((dto) => toThemePost(dto, member)));
}

export type { ModelRecord };

export interface GetModelRecordsQuery extends ListRecordsQuery {
  /** Who is reading. Models without public read return nothing unless the viewer has `model:<slug>:read`. */
  viewer?: ThemeViewer;
}

/**
 * Records of a Model Builder model, read-only. Filters/sort/search/pagination as in the REST API.
 * Returns [] when the model does not exist or the viewer may not read it.
 */
export async function getModelRecords(model: string, opts: GetModelRecordsQuery = {}): Promise<ModelRecord[]> {
  const connection = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  const def = await getModel(connection, model);
  const user = await viewerUser(opts.viewer);
  if (!def || !canAccessModel(def, user, 'read')) return [];
  const { viewer: _viewer, ...query } = opts;
  return (await listRecords(connection, def.slug, { ...query, publishedOnly: publishedOnlyFor(def, user), actor: user ?? null })).items;
}

/** One record by id or by its slug field; null when missing or not readable by the viewer. */
export async function getModelRecord(model: string, idOrSlug: string, viewer?: ThemeViewer): Promise<ModelRecord | null> {
  const connection = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  const def = await getModel(connection, model);
  const user = await viewerUser(viewer);
  if (!def || !canAccessModel(def, user, 'read')) return null;
  return getRecord(connection, def.slug, idOrSlug, { withRelated: true, publishedOnly: publishedOnlyFor(def, user), actor: user ?? null });
}

export type ThemeTerm = PublicTermDTO;

/** Terms of a taxonomy that have published posts (or the terms of one post), with post counts. */
export async function getTerms(taxonomy: 'category' | 'post_tag', opts: { postId?: string } = {}): Promise<ThemeTerm[]> {
  return getPublicTerms(taxonomy, opts.postId);
}

export type ThemeAuthor = PublicAuthorDTO;
export type ThemeDateArchive = PublicDateArchive;

/** Authors with published blog posts (name, username, avatar, post count; never an email), for an author index. */
export async function getAuthors(): Promise<ThemeAuthor[]> {
  return getPublicAuthors();
}

/** Months holding published blog posts, newest first, each with its `/YYYY/MM` archive address and count. */
export async function getDateArchives(): Promise<ThemeDateArchive[]> {
  return dateArchives();
}

/**
 * The older (`prev`) and newer (`next`) public post of the same type, for previous/next
 * navigation under a post. Locked and future-dated posts are never pointed at.
 */
export async function getAdjacentPosts(postId: string, viewer?: ThemeViewer): Promise<{ prev: ThemePost | null; next: ThemePost | null }> {
  const { prev, next } = await adjacentPosts(postId);
  const member = await isMemberViewer(viewer);
  return {
    prev: prev ? await toThemePost(prev, member) : null,
    next: next ? await toThemePost(next, member) : null,
  };
}

/** Posts related to this one (shared categories/tags first, newest fills the gaps); public and live only. */
export async function getRelatedPosts(postId: string, limit = 3, viewer?: ThemeViewer): Promise<ThemePost[]> {
  const member = await isMemberViewer(viewer);
  return Promise.all((await relatedPosts(postId, limit)).map((dto) => toThemePost(dto, member)));
}

/** hreflang links for a post's published translations (empty when it has none). */
export async function getAlternates(postId: string, origin: string): Promise<Array<{ locale: string; href: string }>> {
  const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  const { defaultLocale } = await getLocaleConfig(db);
  const links = buildHreflangLinks(await getPostTranslations(db, postId), origin, defaultLocale);
  // x-default: the default-language translation, for visitors whose language has none.
  return links.length > 1 ? withXDefault(links, defaultLocale) : [];
}

export interface RouteSeo {
  /** Head title override (a term archive's SEO title, task 116); themes may still pass their own. */
  mayoTitle?: string;
  mayoBreadcrumbs?: Crumb[];
  mayoPrev?: string;
  mayoNext?: string;
  mayoCanonical?: string;
  mayoImage?: string;
  mayoProductJsonLd?: Record<string, unknown>;
  /** CollectionPage (archive/home) or ProfilePage (author) JSON-LD, printed by the head. */
  mayoPageJsonLd?: Record<string, unknown>;
  /** Description derived from the post body when neither SEO description nor excerpt was written. */
  mayoDescription?: string;
  /** Meta robots for an indexable public page (large image previews allowed). */
  mayoRobots?: string;
  /** `/?p=<id>` shortlink of a public post or page. */
  mayoShortlink?: string;
  /** This post's comments feed address (RSS), for `<link rel="alternate">`. */
  mayoCommentsFeed?: string;
  /** hreflang alternates of a home/archive address in every site language. */
  mayoAlternates?: Array<{ locale: string; href: string }>;
  /** Author archive only: the username, for `og:type=profile` + `profile:username`. */
  mayoProfileUsername?: string;
  mayoArticleSection?: string;
  mayoArticleTags?: string[];
  mayoImageAlt?: string;
  mayoImageWidth?: number;
  mayoImageHeight?: number;
  mayoFeed?: ArchiveFeedPaths;
}

/** Head data for a route, for `<MayoHead />`. */
export async function getRouteSeo(
  route: Pick<ThemeRoute, 'kind' | 'status' | 'locale' | 'post' | 'posts' | 'page' | 'hasNextPage' | 'query' | 'dateArchive' | 'author' | 'archive' | 'term' | 'slugOrType'> & { preview?: boolean; pluginPage?: boolean },
  url: URL
): Promise<RouteSeo> {
  const out: RouteSeo = {};
  const siteUrl = getEnvConfig().SITE_URL;
  // A draft/revision preview is a snapshot of a post, never a page of its own: its canonical
  // names the post's real address (not /__preview?token=…) and it stays out of indexes.
  if (route.preview) {
    out.mayoRobots = 'noindex, nofollow';
    if (route.post) out.mayoCanonical = canonicalUrl(siteUrl, postSeoPath(route.post.postTypeSlug, route.post.slug));
    return out;
  }
  if (route.status !== 200) {
    if (route.status === 404 || route.status === 410) out.mayoRobots = 'noindex, follow';
    return out;
  }
  const settings = await getPublicSiteSettings();
  const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  const localeConfig = await getLocaleConfig(db);
  const prefix = route.locale && route.locale !== localeConfig.defaultLocale ? `/${route.locale}` : '';
  const canonical = canonicalUrl(siteUrl, url.pathname, url.search);
  const isPublicPost = route.post && !route.post.locked && (route.post.visibility ?? 'public') === 'public';

  // A plugin page's checked SEO (S4): canonical, breadcrumbs and Product JSON-LD built here
  // from plain fields, with addresses made absolute from SITE_URL like every canonical.
  // The post's own canonical override + robots (task 116), re-checked here so a
  // value stored before validation existed can never reach the head unchecked.
  const ownCanonical = normalizeCanonicalOverride(route.post?.canonicalUrl);
  if (ownCanonical) out.mayoCanonical = ownCanonical.startsWith('/') ? canonicalUrl(siteUrl, ownCanonical) : ownCanonical;
  const ownRobots = normalizeSeoRobots(route.post?.seoRobots);
  if (ownRobots) out.mayoRobots = ownRobots;
  const pluginSeo = route.post?.seo;
  if (pluginSeo) {
    const canonicalPath = pluginSeo.canonicalPath ?? url.pathname;
    out.mayoCanonical = canonicalUrl(siteUrl, canonicalPath);
    if (pluginSeo.image) out.mayoImage = pluginSeo.image.startsWith('/') ? canonicalUrl(siteUrl, pluginSeo.image) : pluginSeo.image;
    if (pluginSeo.breadcrumbs.length >= 2) {
      out.mayoBreadcrumbs = pluginSeo.breadcrumbs.map((c) => ({ name: c.name, url: canonicalUrl(siteUrl, c.path) }));
    }
    if (pluginSeo.product) {
      const image = pluginSeo.product.image
        ? pluginSeo.product.image.startsWith('/')
          ? canonicalUrl(siteUrl, pluginSeo.product.image)
          : pluginSeo.product.image
        : null;
      const ld = buildProductJsonLd({ ...pluginSeo.product, image, url: out.mayoCanonical });
      if (ld) out.mayoProductJsonLd = ld;
    }
  }
  // Featured-image size/alt for og:image:width/height/alt (only when no plugin picture overrides it).
  const featured = route.post?.featuredImage;
  if (featured && !out.mayoImage) {
    if (featured.width) out.mayoImageWidth = featured.width;
    if (featured.height) out.mayoImageHeight = featured.height;
    if (featured.alt) out.mayoImageAlt = featured.alt;
  }
  // Article fields for the head (article:section / article:tag, og:image:alt):
  // a public post's own terms and featured-image alt text. Locked or
  // members/password posts give none of it, and a custom shared picture
  // (ogImage) has no alt text of its own, so the featured alt is not borrowed.
  if (route.post && !pluginSeo && (route.kind === 'single' || route.kind === 'page') && !route.post.locked && (route.post.visibility ?? 'public') === 'public') {
    const [categories, tags] = await Promise.all([getPublicTerms('category', route.post.id), getPublicTerms('post_tag', route.post.id)]);
    const meta = articleMeta(categories.map((c) => c.name), tags.map((t) => t.name));
    if (meta.section) out.mayoArticleSection = meta.section;
    if (meta.tags.length > 0) out.mayoArticleTags = meta.tags;
    const alt = route.post.ogImage ? null : cleanMetaText(route.post.featuredImage?.alt);
    if (alt) out.mayoImageAlt = alt;
  }
  if (route.post && !out.mayoBreadcrumbs && (route.kind === 'single' || route.kind === 'page')) {
    const [category] = await getPublicTerms('category', route.post.id);
    if (category) {
      out.mayoBreadcrumbs = [
        { name: settings.siteTitle || 'Home', url: canonicalUrl(siteUrl, `${prefix}/`) },
        { name: category.name, url: canonicalUrl(siteUrl, `${prefix}/category/${encodeURIComponent(category.slug)}`) },
        { name: route.post.title, url: canonicalUrl(siteUrl, url.pathname) },
      ];
    }
  }
  if (route.kind === 'index' || route.kind === 'archive' || route.kind === 'category' || route.kind === 'tag' || route.kind === 'author' || route.kind === 'date') {
    const links = pagedLinks(canonicalUrl(siteUrl, url.pathname, url.search), route.page, route.hasNextPage);
    if (links.prev) out.mayoPrev = links.prev;
    if (links.next) out.mayoNext = links.next;
    if (route.kind === 'author' && route.author) {
      out.mayoProfileUsername = route.author.username;
      out.mayoPageJsonLd = buildProfileJsonLd({
        name: route.author.name,
        username: route.author.username,
        url: canonical,
        siteTitle: settings.siteTitle,
        image: route.author.avatarUrl
          ? route.author.avatarUrl.startsWith('/')
            ? canonicalUrl(siteUrl, route.author.avatarUrl)
            : route.author.avatarUrl
          : null,
      });
    } else {
      const termCanonical = normalizeCanonicalOverride(route.term?.canonicalUrl);
      out.mayoPageJsonLd = buildCollectionJsonLd({
        name: route.kind === 'index' ? settings.siteTitle : (cleanMetaText(route.term?.seoTitle, 160) ?? route.archive?.pluralName ?? settings.siteTitle),
        description: route.kind === 'index' ? settings.siteTagline : (cleanMetaText(route.term?.seoDescription, 320) ?? route.archive?.description),
        url: termCanonical ? (termCanonical.startsWith('/') ? canonicalUrl(siteUrl, termCanonical) : termCanonical) : canonical,
        siteTitle: settings.siteTitle,
        items: (route.posts ?? [])
          .filter((post) => !post.locked)
          .map((post) => ({
            name: post.title,
            url: canonicalUrl(siteUrl, `${prefix}/${post.postTypeSlug}/${encodeURIComponent(post.slug)}`),
          })),
      });
    }
    // The same home/archive address exists in every site language (the term,
    // author or type slug does not change), so search engines can pair them.
    if (localeConfig.supportedLocales.length > 1) {
      const bare = prefix && url.pathname.startsWith(`${prefix}/`) ? url.pathname.slice(prefix.length) : url.pathname;
      const pageQuery = route.page && route.page > 1 ? `?page=${route.page}` : '';
      const alternates = localeConfig.supportedLocales.map((locale) => ({
        locale,
        href: canonicalUrl(siteUrl, `${locale === localeConfig.defaultLocale ? '' : `/${locale}`}${bare === '/' && locale !== localeConfig.defaultLocale ? '' : bare}${pageQuery}`),
      }));
      out.mayoAlternates = withXDefault(alternates, localeConfig.defaultLocale);
    }
  }

  // Indexable public pages may show large image previews and full snippets;
  // when indexing is switched off the X-Robots-Tag header already says noindex
  // and no meta here may contradict it.
  const indexableKinds = ['index', 'single', 'page'];
  if (indexableKinds.includes(route.kind) && (!route.post || isPublicPost) && (await isIndexingAllowed())) {
    out.mayoRobots = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
  }
  // Archive head (category/tag/author/type): Home › archive breadcrumb, a self-canonical that
  // keeps only ?page= (tracking parameters never become the canonical), the archive's own
  // feed where one exists, and noindex while the archive is empty.
  if (route.kind === 'archive' || route.kind === 'category' || route.kind === 'tag' || route.kind === 'author') {
    out.mayoCanonical = canonicalUrl(siteUrl, url.pathname, url.search);
    const feed = archiveFeedPaths(route.kind, route.term?.slug ?? route.slugOrType);
    if (feed) out.mayoFeed = feed;
    // A term's own SEO fields (task 116), re-checked like a post's: canonical
    // override, robots, head title and description. An empty archive's
    // noindex still wins below — there is nothing to list either way.
    const termCanonical = normalizeCanonicalOverride(route.term?.canonicalUrl);
    if (termCanonical) out.mayoCanonical = termCanonical.startsWith('/') ? canonicalUrl(siteUrl, termCanonical) : termCanonical;
    const termRobots = normalizeSeoRobots(route.term?.seoRobots);
    if (termRobots) out.mayoRobots = termRobots;
    const termTitle = cleanMetaText(route.term?.seoTitle, 160);
    if (termTitle) out.mayoTitle = termTitle;
    const termDescription = cleanMetaText(route.term?.seoDescription, 320);
    if (termDescription) out.mayoDescription = termDescription;
    const robots = emptyArchiveRobots(route.posts?.length);
    if (robots) out.mayoRobots = robots;
    if (!out.mayoBreadcrumbs) {
      const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
      const { defaultLocale } = await getLocaleConfig(db);
      const prefix = route.locale && route.locale !== defaultLocale ? `/${route.locale}` : '';
      const settings = await getPublicSiteSettings();
      const label = route.term?.name || (route.archive?.pluralName ?? '').replace(/^(Category|Tag|Author): /, '') || route.slugOrType || '';
      if (label) {
        out.mayoBreadcrumbs = [
          { name: settings.siteTitle || 'Home', url: canonicalUrl(siteUrl, `${prefix}/`) },
          { name: label, url: canonicalUrl(siteUrl, url.pathname) },
        ];
      }
    }
  }
  if (route.kind === 'date' && route.dateArchive && !out.mayoBreadcrumbs) {
    // Home › 2026 › December 2026 (› 31 December 2026): each crumb is its own archive address.
    const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
    const { defaultLocale } = await getLocaleConfig(db);
    const prefix = route.locale && route.locale !== defaultLocale ? `/${route.locale}` : '';
    const settings = await getPublicSiteSettings();
    const { year, month, day } = route.dateArchive;
    const crumbs: Crumb[] = [{ name: settings.siteTitle || 'Home', url: canonicalUrl(siteUrl, `${prefix}/`) }];
    const periods = [
      dateArchiveOf([String(year)]),
      month ? dateArchiveOf([String(year), String(month).padStart(2, '0')]) : null,
      month && day ? dateArchiveOf([String(year), String(month).padStart(2, '0'), String(day).padStart(2, '0')]) : null,
    ];
    for (const period of periods) {
      if (period) crumbs.push({ name: period.label, url: canonicalUrl(siteUrl, `${prefix}${period.path}`) });
    }
    if (crumbs.length >= 2) out.mayoBreadcrumbs = crumbs;
  }
  if (route.post && isPublicPost) {
    // A page from a plugin or from Admin → Routes is no stored post: no id address, no comments.
    if (!route.pluginPage) {
      out.mayoShortlink = `${siteUrl.replace(/\/+$/, '')}/?${route.post.postTypeSlug === 'page' ? 'page_id' : 'p'}=${encodeURIComponent(route.post.id)}`;
      out.mayoCommentsFeed = `${postSeoPath(route.post.postTypeSlug, route.post.slug)}/comments/feed.xml`;
    }
    if (!route.post.seoDescription && !route.post.excerpt) {
      const text = extractPlainText({ type: 'doc', content: Array.isArray(route.post.contentBlocks) ? route.post.contentBlocks : [] } as never).replace(/\s+/g, ' ').trim();
      if (text) out.mayoDescription = text.slice(0, 160);
    }
  }
  if (route.kind === 'search') {
    out.mayoRobots = 'noindex, follow';
    // The canonical search address keeps the query (and the page past 1); prev/next keep both too.
    const links = searchPageLinks(siteUrl, route.query ?? '', route.page ?? 1, route.hasNextPage ?? false);
    if (links.prev) out.mayoPrev = links.prev;
    if (links.next) out.mayoNext = links.next;
    const self = searchPageLinks(siteUrl, route.query ?? '', (route.page ?? 1) + 1, false).prev;
    if (self) out.mayoCanonical = self;
  }
  return out;
}

/** Similar public pages for a 404/410 template ("did you mean…?"); never draft/members/password/future. */
export async function getMissingPageSuggestions(path: string, locale?: string): Promise<MissingSuggestion[]> {
  return missingPageSuggestions(path, locale);
}

/**
 * Approved comments of a post. A members-only or password post gives its comments only to a viewer who may read the
 * post (pass `{ cookie: request.headers.get('cookie') }`); without a viewer the list is empty.
 */
export async function getComments(
  postId: string,
  viewer?: ThemeViewer,
  options: { limit?: number; offset?: number } = {}
): Promise<ThemeComment[]> {
  if (!(await viewerMayReadPost(postId, viewer))) return [];
  return getApprovedCommentsForPost(postId, options);
}

/** How many approved comments a post has, for a heading or structured data; 0 when the viewer may not read it. */
export async function getCommentCount(postId: string, viewer?: ThemeViewer): Promise<number> {
  if (!(await viewerMayReadPost(postId, viewer))) return 0;
  return countApprovedCommentsForPost(postId);
}

export { resolveRoute };

/**
 * The visual-editor layout for a single post or page (Theme Builder template for its type, or its own
 * design), as finished, sanitised HTML with the post's content filled in, or null when it has none.
 * Works with a ThemePost or the route's post (`Astro.props.post`). Locked (members-only) posts: null.
 */
export async function getDesignLayout(post: { id: string } & Partial<PublicPostDTO> & { type?: string; blocks?: TipTapNode[]; locked?: boolean }): Promise<string | null> {
  if (!post || post.locked) return null;
  const dto = {
    ...(post as PublicPostDTO),
    postTypeSlug: post.postTypeSlug ?? post.type ?? 'post',
    contentBlocks: (post.contentBlocks ?? post.blocks ?? []) as Array<Record<string, unknown>>,
    authorName: post.authorName ?? (post as { author?: string }).author ?? '',
  } as PublicPostDTO;
  const layout = await resolveDesignLayout(dto);
  if (!layout) return null;
  return `${layout.before}${layout.hasContentSlot ? blocksToThemeHtml((await withFormsRendered(layout.contentBlocks)) as TipTapNode[]) : ''}${layout.after}`;
}

/** The Theme Builder's site header, footer or widget area (finished, sanitised HTML), or null to use the theme's own (an empty area leaves no gap). */
export async function getDesignPart(part: 'header' | 'footer' | 'sidebar' | 'after-post'): Promise<string | null> {
  return resolveDesignPart(part);
}

/**
 * The Theme Builder's blog / category / tag archive layout (finished HTML with the posts grid filled),
 * or null to use the theme's own list. `items` are ThemePosts or the route's posts.
 */
export async function getArchiveLayout(
  items: Array<Partial<PublicPostDTO> & Partial<ThemePost>>,
  title: string
): Promise<string | null> {
  const dtos = items.map(
    (p) =>
      ({
        ...p,
        postTypeSlug: p.postTypeSlug ?? p.type ?? 'post',
        title: p.title ?? '',
        slug: p.slug ?? '',
        excerpt: p.excerpt ?? null,
        publishedAt: p.publishedAt ?? null,
        featuredImageUrl: p.featuredImageUrl ?? null,
      }) as PublicPostDTO
  );
  return resolveArchiveLayout(dtos, title);
}

export function renderContent(post: ThemePost): string {
  // Posts built by Mayo (toThemePost) already have cleaned HTML, including visual designs with their
  // own sanitizer; anything else (a theme's own object, a spread copy) gets the strict allowlist.
  if (mayoBuiltPosts.has(post)) return post.html ?? '';
  return sanitizePluginHtml(post.html ?? '');
}

/** The page's public address, from the site's configured URL (for `<link rel="canonical">` and `og:url`). */
export function getCanonicalUrl(pathname: string, search = ''): string {
  return canonicalUrl(getEnvConfig().SITE_URL, pathname, search);
}

export async function getDefaultSettings(): Promise<PublicSiteSettings> {
  return getPublicSiteSettings();
}

export async function applyThemeFilter(
  name: 'wp_head' | 'wp_footer' | 'the_title' | 'the_content',
  value: unknown,
  ctx?: Record<string, unknown>
): Promise<string> {
  const result = await pluginEngine.filters.apply(name, value, ctx);
  const text = typeof result === 'string' ? result : String(result ?? '');
  // Themes print wp_head / wp_footer unescaped, so plugin output is cleaned here (extension-api §1.6).
  if (name === 'wp_head') return sanitizeHeadHtml(text);
  if (name === 'wp_footer') return sanitizePluginHtml(text);
  return text;
}

export async function getFocalPoints(urls: string[]): Promise<Map<string, { x: number; y: number }>> {
  if (urls.length === 0) return new Map();
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  return getFocalPointsForUrls(db, urls);
}

export async function getFormForBlock(formSlug: string) {
  if (!formSlug) return null;
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  return getFormByIdOrSlug(db, formSlug);
}

export { sanitizePluginHtml as sanitizeHtml };
/** The HTML of a `pluginForm` block, for themes that render blocks themselves. */
export { renderPluginForm };
/**
 * The HTML of a stored block the theme has no markup of its own for: embed, contents list, details, before/after,
 * video, audio and visual design, and whatever later versions add. Null for a block Mayo does not know.
 * `headings`: the ids the theme gave its headings, for the contents list. An embed needs `/__mayo/parts.js` on the page.
 */
export function renderBlockHtml(block: TipTapNode, options: { headings?: Array<{ id: string; text: string; level: number }> } = {}): string | null {
  if (block.type === 'design') return renderDesignBlock(block.attrs as DesignBlockAttrs);
  return renderLayoutBlockHtml(block, {
    embedsClickToLoad: block.attrs?.clickToLoad !== false,
    headingAnchors: (options.headings ?? []) as HeadingAnchor[],
  });
}
/** Cleaned HTML + scoped CSS of a visual-editor `design` block, for themes that render blocks themselves. */
export { renderDesignBlock };
/** The HTML of an `embed` block (click-to-load placeholder or sandboxed iframe), for themes that render blocks themselves. */
export { renderEmbedHtml as renderEmbedBlock } from './services/content/embeds.js';

/**
 * Sanitised HTML that plugins with `site:render` add to a slot ('head', 'body:start', 'body:end',
 * 'post:after-content'). Returns '' for unknown slots, and for 'post:after-content' on a locked post.
 */
export async function getSlot(
  name: string,
  context?: { path?: string; post?: SlotPostInput | null }
): Promise<string> {
  return renderSlot(name, context);
}
