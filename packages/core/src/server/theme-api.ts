import { renderPluginForm } from './services/plugins/plugin-forms.js';
import { expandShortcodes } from './services/plugins/shortcodes.js';
import { resolveArchiveLayout, resolveDesignLayout, resolveDesignPart, withFormsRendered } from './services/content/design-layout.js';
import { renderDesignBlock, type DesignBlockAttrs } from './services/content/design-sanitizer.js';
import { join } from 'node:path';
import { getSiteDir } from './config/paths.js';
import { getDatabase } from './db/client.js';
import { buildHreflangLinks, currentPublicPath, getLocaleConfig, getPostTranslations, languageName, localizePath, splitLocale } from './services/content/i18n-service.js';
import {
  getApprovedCommentsForPost,
  getPublicNavigation,
  getPublicSiteSettings,
  getPublishedPostBySlug,
  getPublishedPosts,
  getPublishedPostsByTerm,
  getPublicTerms,
  searchPublishedPosts,
  type PublicTermDTO,
  type PublicCommentDTO,
  type PublicNavLink,
  type PublicPostDTO,
  type PublicSiteSettings,
} from './services/content/public-content-service.js';
import { canonicalUrl } from './services/content/canonical-url.js';
import { buildProductJsonLd, pagedLinks, withXDefault, type Crumb } from '../shared/seo.js';
import { getEnvConfig } from './config/env.js';
import { getFocalPointsForUrls } from './services/media/media-service.js';
import { getFormByIdOrSlug } from '../plugins/form-builder/form-service.js';
import { blocksToHtml, renderLayoutBlockHtml, type TipTapNode } from './services/content/tiptap-html.js';
import { sanitizeHeadHtml, sanitizePluginHtml } from './services/content/html-sanitizer.js';
import { pluginEngine } from './services/plugins/plugin-engine.js';
import { renderSlot, type SlotPostInput } from './services/plugins/site-slots.js';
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

export type { ThemeRoute, TemplateRouteKind, ThemeViewer };
// Block rendering helpers, so themes can render stored blocks (images, forms, tables…) themselves.
export {
  escapeHtml,
  extractPlainText,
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
}

export type ThemeComment = PublicCommentDTO;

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
  const flush = () => {
    if (run.length) parts.push(sanitizePluginHtml(blocksToHtml(run, { embedsClickToLoad })));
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
    const layout = b ? renderLayoutBlockHtml(b, { embedsClickToLoad }) : null;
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
      : blocksToThemeHtml((Array.isArray(filtered) ? filtered : dto.contentBlocks) as TipTapNode[], dto.embedsClickToLoad !== false);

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
    blocks: locked ? [] : (dto.contentBlocks as TipTapNode[]),
    locked,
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

  if (q?.term) {
    const res = await getPublishedPostsByTerm(q.term.taxonomy, q.term.slug, { limit, offset, type: q.type });
    return convert(res.items);
  }

  const items = await getPublishedPosts(q?.type, offset + limit);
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
  const items = await searchPublishedPosts(query);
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

/** hreflang links for a post's published translations (empty when it has none). */
export async function getAlternates(postId: string, origin: string): Promise<Array<{ locale: string; href: string }>> {
  const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  const { defaultLocale } = await getLocaleConfig(db);
  const links = buildHreflangLinks(await getPostTranslations(db, postId), origin, defaultLocale);
  // x-default: the default-language translation, for visitors whose language has none.
  return links.length > 1 ? withXDefault(links, defaultLocale) : [];
}

/**
 * Head data for a route, for `<MayoHead />` (set it on `Astro.locals` in the theme's router):
 * `mayoBreadcrumbs` (Home › first category › the post, for posts and pages in a category; printed as a
 * schema.org BreadcrumbList) and `mayoPrev` / `mayoNext` (`rel="prev"` / `rel="next"` on paged home and
 * archive lists). Addresses are built from SITE_URL like the canonical address.
 */
export async function getRouteSeo(
  route: Pick<ThemeRoute, 'kind' | 'status' | 'locale' | 'post' | 'page' | 'hasNextPage'> & { preview?: boolean },
  url: URL
): Promise<{ mayoBreadcrumbs?: Crumb[]; mayoPrev?: string; mayoNext?: string; mayoCanonical?: string; mayoImage?: string; mayoProductJsonLd?: Record<string, unknown> }> {
  const out: { mayoBreadcrumbs?: Crumb[]; mayoPrev?: string; mayoNext?: string; mayoCanonical?: string; mayoImage?: string; mayoProductJsonLd?: Record<string, unknown> } = {};
  if (route.status !== 200 || route.preview) return out;
  const siteUrl = getEnvConfig().SITE_URL;
  // A plugin page's checked SEO (S4): canonical, breadcrumbs and Product JSON-LD built here
  // from plain fields, with addresses made absolute from SITE_URL like every canonical.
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
  if (route.post && !out.mayoBreadcrumbs && (route.kind === 'single' || route.kind === 'page')) {
    const [category] = await getPublicTerms('category', route.post.id);
    if (category) {
      const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
      const { defaultLocale } = await getLocaleConfig(db);
      const prefix = route.locale && route.locale !== defaultLocale ? `/${route.locale}` : '';
      const settings = await getPublicSiteSettings();
      out.mayoBreadcrumbs = [
        { name: settings.siteTitle || 'Home', url: canonicalUrl(siteUrl, `${prefix}/`) },
        { name: category.name, url: canonicalUrl(siteUrl, `${prefix}/category/${encodeURIComponent(category.slug)}`) },
        { name: route.post.title, url: canonicalUrl(siteUrl, url.pathname) },
      ];
    }
  }
  if (route.kind === 'index' || route.kind === 'archive' || route.kind === 'category' || route.kind === 'tag' || route.kind === 'author') {
    const links = pagedLinks(canonicalUrl(siteUrl, url.pathname, url.search), route.page, route.hasNextPage);
    if (links.prev) out.mayoPrev = links.prev;
    if (links.next) out.mayoNext = links.next;
  }
  return out;
}

/**
 * Approved comments of a post. A members-only or password post gives its comments only to a viewer who may read the
 * post (pass `{ cookie: request.headers.get('cookie') }`); without a viewer the list is empty.
 */
export async function getComments(postId: string, viewer?: ThemeViewer): Promise<ThemeComment[]> {
  if (!(await viewerMayReadPost(postId, viewer))) return [];
  return getApprovedCommentsForPost(postId);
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
