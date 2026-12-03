/**
 * @module services/content/design-layout.ts
 * @description Visual-editor layouts for single posts and pages (like Elementor's Theme Builder).
 *
 * Which design a post uses, in order:
 *  1. its own design: a `design` block with `attrs.layout === 'full'` in its content ("only this post");
 *  2. the template for its post type (`design_template:<postType>` in site_settings), when enabled
 *     ("all posts", "all pages", …);
 *  3. none: the theme renders the post as usual.
 *
 * Dynamic widgets are saved as empty elements `<tag data-mayo-widget="post-title"></tag>` and filled
 * here on every request with real, escaped data (title, content, featured image, author, date, terms,
 * site title/logo, menu, recent posts). The design itself is cleaned and scoped by design-sanitizer.ts.
 */

import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { getSiteDir } from '../../config/paths.js';
import { getDatabase, type MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { siteSettings } from '../../db/schema.js';
import { renderDesignBlock } from './design-sanitizer.js';
import { sanitizePluginHtml } from './html-sanitizer.js';
import { blocksToHtml, type TipTapNode } from './tiptap-html.js';
import {
  getPublicNavigation,
  getPublicSiteSettings,
  getPublicTerms,
  getPublishedPosts,
  type PublicPostDTO,
} from './public-content-service.js';

export interface DesignTemplate {
  enabled: boolean;
  html: string;
  css: string;
  project: Record<string, unknown> | null;
  updatedAt?: string;
}

export const WIDGETS = [
  'post-title',
  'post-content',
  'post-excerpt',
  'post-featured-image',
  'post-date',
  'post-author',
  'post-categories',
  'post-tags',
  'site-title',
  'site-tagline',
  'site-logo',
  'site-menu',
  'recent-posts',
  'archive-title',
  'posts-grid',
] as const;
export type WidgetName = (typeof WIDGETS)[number];

const KEY = (postType: string) => `design_template:${postType}`;
const POST_TYPE = /^[a-z0-9_-]{1,64}$/;

function db(): MayoDB {
  return getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db')).db;
}

export async function getDesignTemplate(postType: string, database: MayoDB = db()): Promise<DesignTemplate | null> {
  if (!POST_TYPE.test(postType)) return null;
  const row = await execGet(database.select().from(siteSettings).where(eq(siteSettings.key, KEY(postType))));
  if (!row) return null;
  try {
    const t = JSON.parse(row.value) as Partial<DesignTemplate>;
    return {
      enabled: t.enabled === true,
      html: typeof t.html === 'string' ? t.html : '',
      css: typeof t.css === 'string' ? t.css : '',
      project: t.project && typeof t.project === 'object' ? (t.project as Record<string, unknown>) : null,
      updatedAt: row.updatedAt,
    };
  } catch {
    return null;
  }
}

export async function saveDesignTemplate(postType: string, template: DesignTemplate, database: MayoDB = db()): Promise<void> {
  if (!POST_TYPE.test(postType)) throw new Error('Invalid post type.');
  const value = JSON.stringify({ enabled: template.enabled, html: template.html, css: template.css, project: template.project });
  const updatedAt = new Date().toISOString();
  await execRun(
    database
      .insert(siteSettings)
      .values({ key: KEY(postType), value, isPublic: false, updatedAt })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt } })
  );
}

/** Every saved template (post type → template), for the Theme Builder screen. */
export async function listDesignTemplates(database: MayoDB = db()): Promise<Record<string, DesignTemplate>> {
  const rows = await database.select().from(siteSettings);
  const out: Record<string, DesignTemplate> = {};
  for (const row of rows as Array<{ key: string }>) {
    if (!row.key.startsWith('design_template:')) continue;
    const type = row.key.slice('design_template:'.length);
    const t = await getDesignTemplate(type, database);
    if (t) out[type] = t;
  }
  return out;
}

type Block = Record<string, unknown> & { type?: unknown; attrs?: Record<string, unknown> };

/** The post's own full-layout design block, if it has one. */
export function ownDesignBlock(blocks: unknown): Block | null {
  if (!Array.isArray(blocks)) return null;
  return (blocks as Block[]).find((b) => b?.type === 'design' && b.attrs?.layout === 'full') ?? null;
}

/** The post's blocks without its own full-layout design (what the post-content widget shows). */
export function contentWithoutLayout(blocks: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(blocks)) return [];
  return (blocks as Block[]).filter((b) => !(b?.type === 'design' && b.attrs?.layout === 'full'));
}

// ---------------------------------------------------------------------------------------------
// Widget values

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function safeHref(v: string): string {
  const t = v.trim();
  if (/^https?:\/\//i.test(t) || (t.startsWith('/') && !t.startsWith('//'))) return esc(t);
  return '#';
}

function postUrl(p: { postTypeSlug: string; slug: string }): string {
  return p.postTypeSlug === 'page' ? `/${p.slug}` : `/${p.postTypeSlug}/${p.slug}`;
}

export interface WidgetContext {
  post: PublicPostDTO;
  /** Archive pages: the listed posts and the archive's title. */
  items?: PublicPostDTO[];
  archiveTitle?: string;
  site: { title: string; tagline: string; logoUrl: string };
  categories: Array<{ name: string; slug: string }>;
  tags: Array<{ name: string; slug: string }>;
  menu: Array<{ label: string; href: string }>;
  recent: Array<{ title: string; url: string }>;
}

export async function buildWidgetContext(post: PublicPostDTO): Promise<WidgetContext> {
  const [settings, menu, recent, categories, tags] = await Promise.all([
    getPublicSiteSettings(),
    getPublicNavigation('header').catch(() => []),
    getPublishedPosts('post', 6).catch(() => []),
    getPublicTerms('category', post.id).catch(() => []),
    getPublicTerms('post_tag', post.id).catch(() => []),
  ]);
  return {
    post,
    site: { title: settings.siteTitle, tagline: settings.siteTagline, logoUrl: settings.logoUrl },
    categories: categories.map((t) => ({ name: t.name, slug: t.slug })),
    tags: tags.map((t) => ({ name: t.name, slug: t.slug })),
    menu: menu.map((m) => ({ label: m.label, href: m.href })),
    recent: recent.filter((p) => p.id !== post.id).slice(0, 5).map((p) => ({ title: p.title, url: postUrl(p) })),
  };
}

const CONTENT_MARK = '<!--mayo:post-content-->';

/** Inner HTML for one widget (escaped). post-content returns a marker that callers replace. */
export function widgetHtml(name: string, ctx: WidgetContext): string {
  const p = ctx.post;
  switch (name as WidgetName) {
    case 'post-title':
      return esc(p.title);
    case 'post-excerpt':
      return esc(p.excerpt ?? '');
    case 'post-date':
      return p.publishedAt ? esc(new Date(p.publishedAt).toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' })) : '';
    case 'post-author':
      return esc(p.authorName ?? '');
    case 'post-categories':
      return ctx.categories.map((c) => `<a href="/category/${esc(c.slug)}">${esc(c.name)}</a>`).join(', ');
    case 'post-tags':
      return ctx.tags.map((t) => `<a href="/tag/${esc(t.slug)}">${esc(t.name)}</a>`).join(', ');
    case 'site-title':
      return esc(ctx.site.title);
    case 'site-tagline':
      return esc(ctx.site.tagline);
    case 'site-logo':
      return ctx.site.logoUrl ? `<img src="${safeHref(ctx.site.logoUrl)}" alt="${esc(ctx.site.title)}">` : esc(ctx.site.title);
    case 'site-menu':
      return ctx.menu.map((m) => `<a href="${safeHref(m.href)}">${esc(m.label)}</a>`).join(' ');
    case 'recent-posts':
      return `<ul>${ctx.recent.map((r) => `<li><a href="${safeHref(r.url)}">${esc(r.title)}</a></li>`).join('')}</ul>`;
    case 'post-content':
      return CONTENT_MARK;
    case 'archive-title':
      return esc(ctx.archiveTitle ?? 'Blog');
    case 'posts-grid':
      return (ctx.items ?? [])
        .map((item) => {
          const url = safeHref(postUrl(item));
          const img = item.featuredImageUrl || item.ogImage;
          const date = item.publishedAt ? new Date(item.publishedAt).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
          return `<article class="mayo-card">${img ? `<a href="${url}"><img src="${safeHref(img)}" alt="${esc(item.title)}" loading="lazy" /></a>` : ''}<h3><a href="${url}">${esc(item.title)}</a></h3>${item.excerpt ? `<p>${esc(item.excerpt)}</p>` : ''}${date ? `<p class="mayo-card-date">${esc(date)}</p>` : ''}</article>`;
        })
        .join('');
    default:
      return '';
  }
}

/** Fills the (already sanitised) design HTML's widget elements with real values. */
export function fillWidgets(html: string, ctx: WidgetContext): string {
  let out = html.replace(
    /<([a-z][a-z0-9]*)\b([^>]*?\sdata-mayo-widget="([a-z-]+)"[^>]*)>\s*<\/\1>/gi,
    (_m, tag: string, attrs: string, name: string) => `<${tag}${attrs}>${widgetHtml(name, ctx)}</${tag}>`
  );
  // Featured image: an <img data-mayo-widget="post-featured-image"> gets the real source (or is removed).
  out = out.replace(/<img\b([^>]*\sdata-mayo-widget="post-featured-image"[^>]*?)\s*\/?>/gi, (_m, attrs: string) => {
    const src = ctx.post.featuredImageUrl || ctx.post.ogImage;
    if (!src) return '';
    const rest = attrs.replace(/\s(src|alt)="[^"]*"/gi, '');
    return `<img${rest} src="${safeHref(src)}" alt="${esc(ctx.post.title)}" />`;
  });
  return out;
}

export interface ResolvedLayout {
  /** Where the design came from. */
  source: 'post' | 'template';
  /** Design HTML before and after the post-content widget (no widget: everything is in `before`). */
  before: string;
  after: string;
  hasContentSlot: boolean;
  /** The post's blocks to show in the post-content widget. */
  contentBlocks: Array<Record<string, unknown>>;
}

/**
 * The visual layout for a post, or null when it has none (or is locked for this viewer: members-only
 * posts keep the theme's sign-in view). Callers render `contentBlocks` between `before` and `after`.
 */
export async function resolveDesignLayout(post: PublicPostDTO): Promise<ResolvedLayout | null> {
  if (!post || post.locked) return null;
  const own = ownDesignBlock(post.contentBlocks);
  let attrs: Record<string, unknown> | null = own?.attrs ?? null;
  let source: ResolvedLayout['source'] = 'post';
  if (!attrs) {
    const tpl = await getDesignTemplate(post.postTypeSlug).catch(() => null);
    if (!tpl?.enabled || !tpl.html.trim()) return null;
    attrs = { id: `tpl-${post.postTypeSlug}`, html: tpl.html, css: tpl.css };
    source = 'template';
  }
  const ctx = await buildWidgetContext(post);
  const filled = fillWidgets(renderDesignBlock({ id: attrs.id, html: attrs.html, css: attrs.css }), ctx);
  const at = filled.indexOf(CONTENT_MARK);
  return {
    source,
    before: at >= 0 ? filled.slice(0, at) : filled,
    after: at >= 0 ? filled.slice(at + CONTENT_MARK.length) : '',
    hasContentSlot: at >= 0,
    contentBlocks: contentWithoutLayout(post.contentBlocks),
  };
}

/** Preview values for the editor canvas, from the same source as the public page. */
export async function widgetPreview(post: PublicPostDTO): Promise<Record<WidgetName, string>> {
  const ctx = await buildWidgetContext(post);
  const out = {} as Record<WidgetName, string>;
  for (const w of WIDGETS) out[w] = widgetHtml(w, ctx);
  out['archive-title'] = 'Blog';
  out['posts-grid'] = widgetHtml('posts-grid', { ...ctx, items: await getPublishedPosts('post', 6).catch(() => []) });
  // The editor shows the post's real content (text blocks, as the strict allowlist renders them).
  const text = contentWithoutLayout(post.contentBlocks).filter((b) => b.type !== 'design');
  out['post-content'] = text.length
    ? sanitizePluginHtml(blocksToHtml(text as TipTapNode[]))
    : '<p><em>The post content appears here.</em></p>';
  // The featured image widget is an <img>: preview its URL (empty = no image).
  out['post-featured-image'] = post.featuredImageUrl || post.ogImage || '';
  return out;
}

/** Site-wide design parts made in the Theme Builder (stored like templates, under these keys). */
export const DESIGN_PARTS = { header: '_header', footer: '_footer', archive: '_archive' } as const;

const SAMPLE_POST: PublicPostDTO = {
  id: 'site',
  postTypeSlug: 'page',
  title: '',
  slug: '',
  excerpt: null,
  contentBlocks: [],
  authorName: '',
  publishedAt: null,
  updatedAt: new Date(0).toISOString(),
  seoTitle: null,
  seoDescription: null,
  customFields: {},
};

async function renderPart(key: string, ctx: WidgetContext): Promise<string | null> {
  const tpl = await getDesignTemplate(key).catch(() => null);
  if (!tpl?.enabled || !tpl.html.trim()) return null;
  return fillWidgets(renderDesignBlock({ id: key.replace(/^_/, 'part-'), html: tpl.html, css: tpl.css }), ctx).split(CONTENT_MARK).join('');
}

/** The designed site header or footer (finished HTML), or null when the theme's own is used. */
export async function resolveDesignPart(part: 'header' | 'footer'): Promise<string | null> {
  const tpl = await getDesignTemplate(DESIGN_PARTS[part]).catch(() => null);
  if (!tpl?.enabled || !tpl.html.trim()) return null;
  return renderPart(DESIGN_PARTS[part], await buildWidgetContext(SAMPLE_POST));
}

/** The designed blog / category / tag archive (finished HTML), or null when the theme's own is used. */
export async function resolveArchiveLayout(items: PublicPostDTO[], archiveTitle: string): Promise<string | null> {
  const tpl = await getDesignTemplate(DESIGN_PARTS.archive).catch(() => null);
  if (!tpl?.enabled || !tpl.html.trim()) return null;
  const ctx = { ...(await buildWidgetContext(SAMPLE_POST)), items, archiveTitle };
  return renderPart(DESIGN_PARTS.archive, ctx);
}
