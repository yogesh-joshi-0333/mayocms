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
import { decodeEntities, renderDesignBlock } from './design-sanitizer.js';
import { MAX_SHORTCODES_PER_POST, renderShortcodeText } from '../plugins/shortcodes.js';
import { sanitizePluginHtml } from './html-sanitizer.js';
import { currentPublicPath } from './i18n-service.js';
import { FORM_FILE_EXTENSIONS, getFormByIdOrSlug, type FormDTO } from '../../../plugins/form-builder/form-service.js';
import { blocksToHtml, serverRenderedBlock, type TipTapNode } from './tiptap-html.js';
import { formatSiteDate } from '../../../shared/site-date.js';
import {
  getPublicNavigation,
  getPublicSiteSettings,
  getPublicTerms,
  getPageLocale,
  getPublishedPosts,
  type PublicPostDTO,
  type PublicNavLink,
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
  'form',
  'shortcode',
  'cart',
  'section',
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
  const rows = await database.select({ key: siteSettings.key }).from(siteSettings);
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
  /** Forms used by `form` widgets, by slug. */
  forms?: Map<string, FormDTO>;
  /** Output of `shortcode` widgets, keyed by their data-mayo-shortcode value as written in the HTML. */
  shortcodes?: Map<string, string>;
  /** Finished HTML of the saved sections a design uses (`section` widgets), by slug. */
  sections?: Map<string, string>;
  /** `timezone` / `dateFormat`: Settings → Reading, used by the date widgets (UTC, `YYYY-MM-DD` when missing). */
  site: { title: string; tagline: string; logoUrl: string; timezone?: string; dateFormat?: string };
  categories: Array<{ name: string; slug: string }>;
  tags: Array<{ name: string; slug: string }>;
  menu: PublicNavLink[];
  recent: Array<{ title: string; url: string }>;
}

export async function buildWidgetContext(post: PublicPostDTO): Promise<WidgetContext> {
  const locale = await getPageLocale();
  const here = currentPublicPath().split('/').filter(Boolean).at(-1);
  const [settings, menu, recent, categories, tags] = await Promise.all([
    getPublicSiteSettings(),
    getPublicNavigation('header').catch(() => []),
    getPublishedPosts('post', 6, 0, { locale }).catch(() => []),
    getPublicTerms('category', post.id).catch(() => []),
    getPublicTerms('post_tag', post.id).catch(() => []),
  ]);
  return {
    post,
    site: {
      title: settings.siteTitle,
      tagline: settings.siteTagline,
      logoUrl: settings.logoUrl,
      timezone: settings.timezone,
      dateFormat: settings.dateFormat,
    },
    categories: categories.map((t) => ({ name: t.name, slug: t.slug })),
    tags: tags.map((t) => ({ name: t.name, slug: t.slug })),
    menu,
    // A shared part ("Keep reading") has no post of its own: the address tells which one is open.
    recent: recent.filter((p) => p.id !== post.id && encodeURIComponent(p.slug) !== here).slice(0, 5).map((p) => ({ title: p.title, url: postUrl(p) })),
  };
}

const CONTENT_MARK = '<!--mayo:post-content-->';

/**
 * A Mayo form as plain HTML that works without JavaScript: a normal POST to the form's submit URL,
 * which answers browsers with a thank-you page (form-builder plugin). Honeypot field included.
 */
export function formHtml(form: FormDTO): string {
  const id = (k: string) => `mayo-form-${esc(form.slug)}-${esc(k)}`;
  const fieldHtml = (f: FormDTO['fields'][number]): string => {
    const req = f.required ? ' required' : '';
    const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '';
    const help = f.helpText ? `<small id="${id(f.key)}-help">${esc(f.helpText)}</small>` : '';
    const described = f.helpText ? ` aria-describedby="${id(f.key)}-help"` : '';
    const cond = f.showIf ? ` data-mayo-show-if="${esc(f.showIf.field)}" data-mayo-show-equals="${esc(f.showIf.equals)}"` : '';
    const label = `<label for="${id(f.key)}">${esc(f.label)}${f.required ? ' *' : ''}</label>`;
    if (f.type === 'textarea') return `<p${cond}>${label}${help}<textarea id="${id(f.key)}" name="${esc(f.key)}" rows="4"${req}${ph}${described}></textarea></p>`;
    if (f.type === 'select') {
      const opts = (f.options ?? []).map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
      return `<p${cond}>${label}${help}<select id="${id(f.key)}" name="${esc(f.key)}"${req}${described}><option value="">Choose…</option>${opts}</select></p>`;
    }
    if (f.type === 'radio') {
      const opts = (f.options ?? [])
        .map((o, i) => `<label><input type="radio" id="${id(f.key)}-${i}" name="${esc(f.key)}" value="${esc(o)}"${req}> ${esc(o)}</label>`)
        .join(' ');
      return `<fieldset${cond}><legend>${esc(f.label)}${f.required ? ' *' : ''}</legend>${help}${opts}</fieldset>`;
    }
    if (f.type === 'checkbox' || f.type === 'consent') {
      return `<p${cond}><label><input type="checkbox" id="${id(f.key)}" name="${esc(f.key)}" value="yes"${req}${described}> ${esc(f.label)}${f.required ? ' *' : ''}</label>${help}</p>`;
    }
    if (f.type === 'file') {
      // The accept list is a hint for the file picker; the server checks the
      // type and content again and stores the upload privately.
      const accept = FORM_FILE_EXTENSIONS.map((ext) => `.${ext}`).join(',');
      return `<p${cond}>${label}${help}<input id="${id(f.key)}" type="file" name="${esc(f.key)}" accept="${accept}"${req}${described}></p>`;
    }
    const inputType = f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text';
    const bounds = f.type === 'number' ? ` step="any"${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}` : '';
    return `<p${cond}>${label}${help}<input id="${id(f.key)}" type="${inputType}" name="${esc(f.key)}"${req}${ph}${bounds}${described}></p>`;
  };
  // Multi-step forms (task 130): one fieldset per step, in step order. Without
  // JavaScript every step is visible and the form still submits in one POST;
  // the server checks every rule either way.
  const steps = [...new Set(form.fields.map((f) => f.step ?? 1))].sort((a, b) => a - b);
  const fields =
    steps.length > 1
      ? steps
          .map((step) => `<fieldset class="mayo-form-step" data-mayo-step="${step}"><legend>Step ${step} of ${steps.length}</legend>${form.fields.filter((f) => (f.step ?? 1) === step).map(fieldHtml).join('')}</fieldset>`)
          .join('')
      : form.fields.map(fieldHtml).join('');
  const enctype = form.fields.some((f) => f.type === 'file') ? ' enctype="multipart/form-data"' : '';
  return `<form class="mayo-form" method="post"${enctype} action="/api/v1/forms/${esc(form.id)}/submit"><p class="mayo-form-hp" aria-hidden="true" style="position:absolute;left:-9999px"><label>Leave this empty<input type="text" name="_hp" tabindex="-1" autocomplete="off"></label></p>${fields}<p><button type="submit" class="m-btn">Send</button></p></form>`;
}

/**
 * The post's `form` blocks as finished form HTML, for themes that print content as HTML
 * (the Theme Builder layout would otherwise drop them). Other blocks pass through.
 */
export async function withFormsRendered(blocks: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
  if (!blocks.some((b) => b?.type === 'form')) return blocks;
  const database = db();
  const out: Array<Record<string, unknown>> = [];
  for (const b of blocks) {
    if (b?.type !== 'form') {
      out.push(b);
      continue;
    }
    const slug = String((b.attrs as { formSlug?: unknown } | undefined)?.formSlug ?? '');
    const form = slug ? await getFormByIdOrSlug(database, slug).catch(() => null) : null;
    if (form) out.push(serverRenderedBlock(formHtml(form)) as Record<string, unknown>);
  }
  return out;
}

/** Loads the forms a design's `form` widgets refer to. */
export async function loadDesignForms(html: string): Promise<Map<string, FormDTO>> {
  const out = new Map<string, FormDTO>();
  const slugs = new Set([...html.matchAll(/data-mayo-form="([a-z0-9_-]+)"/gi)].map((m) => m[1]!));
  if (slugs.size === 0) return out;
  const database = db();
  for (const slug of slugs) {
    const form = await getFormByIdOrSlug(database, slug).catch(() => null);
    if (form) out.set(slug, form);
  }
  return out;
}

const MAX_SECTIONS_PER_DESIGN = 10;
const SECTION_KEY = (slug: string) => `_section-${slug}`;

/** The saved-section slugs a design's `section` widgets name (valid slugs only, no duplicates, at most 10). */
export function sectionSlugs(html: string): string[] {
  const all = [...html.matchAll(/data-mayo-section="([a-z0-9_-]{1,50})"/g)].map((m) => m[1]!);
  return [...new Set(all)].slice(0, MAX_SECTIONS_PER_DESIGN);
}

/**
 * Renders the saved sections a design uses. A saved section is a Theme Builder template stored under
 * `_section-<slug>`; it may use every widget except `section` itself (no loops).
 */
export async function loadDesignSections(html: string, ctx: WidgetContext): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const slug of sectionSlugs(html)) {
    const tpl = await getDesignTemplate(SECTION_KEY(slug)).catch(() => null);
    if (!tpl || !tpl.html.trim()) continue;
    const rendered = renderDesignBlock({ id: `section-${slug}`, html: tpl.html, css: tpl.css });
    const inner = { ...ctx, sections: undefined, forms: await loadDesignForms(tpl.html), shortcodes: await loadDesignShortcodes(rendered, ctx.post) };
    out.set(slug, fillWidgets(rendered, inner).split(CONTENT_MARK).join(''));
  }
  return out;
}

/**
 * Runs the plugin shortcodes a design's `shortcode` widgets name (`data-mayo-shortcode="[x a=1]"`),
 * from the already-sanitised design HTML. Output is sanitised by renderShortcodeText.
 */
export async function loadDesignShortcodes(renderedHtml: string, post?: PublicPostDTO | null): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const raws = [...new Set([...renderedHtml.matchAll(/data-mayo-shortcode="([^"]{1,600})"/gi)].map((m) => m[1]!))].slice(0, MAX_SHORTCODES_PER_POST);
  for (const raw of raws) {
    const html = await renderShortcodeText(decodeEntities(raw), post ? { id: post.id, slug: post.slug, title: post.title, postTypeSlug: post.postTypeSlug } : null);
    if (html !== null) out.set(raw, html);
  }
  return out;
}

/** Inner HTML for one widget (escaped). post-content returns a marker that callers replace. */
export function widgetHtml(name: string, ctx: WidgetContext): string {
  const p = ctx.post;
  switch (name as WidgetName) {
    case 'post-title':
      return esc(p.title);
    case 'post-excerpt':
      return esc(p.excerpt ?? '');
    case 'post-date':
      return esc(formatSiteDate(p.publishedAt, ctx.site));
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
      return ctx.menu
        .map((m) => {
          const link = (l: { href: string; label: string }) => `<a href="${safeHref(l.href)}">${esc(l.label)}</a>`;
          if (!m.children?.length) return link(m);
          // Opens in place, by click, tap or keyboard, so it never leaves the screen wherever the menu stands.
          return `<details class="mayo-submenu"><summary>${esc(m.label)}</summary>${m.href && m.href !== '#' ? link(m) : ''}${m.children.map(link).join('')}</details>`;
        })
        .join(' ');
    case 'recent-posts':
      return `<ul>${ctx.recent.map((r) => `<li><a href="${safeHref(r.url)}">${esc(r.title)}</a></li>`).join('')}</ul>`;
    case 'cart':
      return '<a href="/cart">Cart</a>';
    case 'post-content':
      return CONTENT_MARK;
    case 'archive-title':
      return esc(ctx.archiveTitle ?? 'Blog');
    case 'posts-grid':
      return (ctx.items ?? [])
        .map((item) => {
          const url = safeHref(postUrl(item));
          const img = item.featuredImageUrl || item.ogImage;
          const date = formatSiteDate(item.publishedAt, ctx.site);
          return `<article class="mayo-card">${img ? `<a href="${url}"><img src="${safeHref(img)}" alt="${esc(item.title)}" loading="lazy" /></a>` : ''}<h3><a href="${url}">${esc(item.title)}</a></h3>${item.excerpt ? `<p>${esc(item.excerpt)}</p>` : ''}${date ? `<p class="mayo-card-date">${esc(date)}</p>` : ''}</article>`;
        })
        .join('');
    default:
      return '';
  }
}

/**
 * Look of the markup widgets print. The editor's export only holds styles for elements placed in the design,
 * so these come from here. `:where` has no weight: any style in the design or the theme wins.
 */
const WIDGET_CSS =
  '<style>:where(.mayo-card){border:1px solid #e4e4e7;border-radius:14px;overflow:hidden;background:#fff;color:#111113;padding-bottom:16px}' +
  ':where(.mayo-card-date){color:#71717a;font-size:13px}' +
  ':where(.mayo-submenu){display:inline-block;vertical-align:top;margin-right:16px}:where(.mayo-submenu summary){cursor:pointer}' +
  ':where(.mayo-submenu a){display:block;padding:6px 0}' +
  // Phone menu: a header shows a "Menu" button on small screens instead of links wrapping over several lines.
  // Plain class weight (not :where) so a theme rule such as `details{display:block}` cannot show both copies.
  '.mayo-menu-phone{display:none}:where(.mayo-menu-phone summary){cursor:pointer;font-weight:600;padding:8px 0}' +
  ':where(.mayo-menu-phone a){display:block;padding:10px 0}' +
  '@media (max-width:640px){:is(header,.m-header) .mayo-menu-wide{display:none}:is(header,.m-header) .mayo-menu-phone{display:block;width:100%}}</style>';

/** Fills the (already sanitised) design HTML's widget elements with real values. */
export function fillWidgets(html: string, ctx: WidgetContext): string {
  let out = html.replace(
    /<([a-z][a-z0-9]*)\b([^>]*?\sdata-mayo-widget="([a-z-]+)"[^>]*)>\s*<\/\1>/gi,
    (_m, tag: string, attrs: string, name: string) => {
      if (name === 'form') {
        const slug = /\sdata-mayo-form="([a-z0-9_-]+)"/i.exec(attrs)?.[1] ?? '';
        const form = slug ? ctx.forms?.get(slug) : undefined;
        return `<${tag}${attrs}>${form ? formHtml(form) : ''}</${tag}>`;
      }
      if (name === 'section') {
        const slug = /\sdata-mayo-section="([a-z0-9_-]+)"/i.exec(attrs)?.[1] ?? '';
        const html = slug ? ctx.sections?.get(slug) : undefined;
        // A section that does not exist leaves the element as it is (empty): no error, no gap text.
        return html === undefined ? _m : `<${tag}${attrs}>${html}</${tag}>`;
      }
      if (name === 'shortcode') {
        const raw = /\sdata-mayo-shortcode="([^"]*)"/i.exec(attrs)?.[1] ?? '';
        return `<${tag}${attrs}>${ctx.shortcodes?.get(raw) ?? ''}</${tag}>`;
      }
      if (name === 'site-menu') {
        const links = widgetHtml(name, ctx);
        // Same links twice: one row for wide screens, one behind a button for phones. CSS shows only one.
        const inner = links ? `<span class="mayo-menu-wide">${links}</span><details class="mayo-menu-phone"><summary>Menu</summary>${links}</details>` : '';
        return `<${tag}${attrs}>${inner}</${tag}>`;
      }
      return `<${tag}${attrs}>${widgetHtml(name, ctx)}</${tag}>`;
    }
  );
  // Featured image: an <img data-mayo-widget="post-featured-image"> gets the real source (or is removed).
  out = out.replace(/<img\b([^>]*\sdata-mayo-widget="post-featured-image"[^>]*?)\s*\/?>/gi, (_m, attrs: string) => {
    const src = ctx.post.featuredImageUrl || ctx.post.ogImage;
    if (!src) return '';
    const rest = attrs.replace(/\s(src|alt)="[^"]*"/gi, '');
    return `<img${rest} src="${safeHref(src)}" alt="${esc(ctx.post.title)}" />`;
  });
  return /class="mayo-(card|submenu|menu-wide)"/.test(out) ? WIDGET_CSS + out : out;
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

/** The `view.type` of a plugin page (a plain name only), or null. */
function pluginViewTypeOf(blocks: unknown): string | null {
  if (!Array.isArray(blocks)) return null;
  for (const block of blocks as Array<{ type?: unknown; attrs?: { view?: { type?: unknown } } }>) {
    const type = block?.type === 'pluginForm' ? block.attrs?.view?.type : undefined;
    if (typeof type === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(type)) return type;
  }
  return null;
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
    // A plugin page (cart, product, course, ...) first looks for its own template `_view-<type>`, then the type's.
    const viewType = pluginViewTypeOf(post.contentBlocks);
    let key = post.postTypeSlug;
    let tpl = viewType ? await getDesignTemplate(`_view-${viewType}`).catch(() => null) : null;
    if (viewType && tpl?.enabled && tpl.html.trim()) key = `_view-${viewType}`;
    else tpl = await getDesignTemplate(post.postTypeSlug).catch(() => null);
    if (!tpl?.enabled || !tpl.html.trim()) return null;
    attrs = { id: `tpl-${key}`, html: tpl.html, css: tpl.css };
    source = 'template';
  }
  const rendered = renderDesignBlock({ id: attrs.id, html: attrs.html, css: attrs.css });
  const ctx = {
    ...(await buildWidgetContext(post)),
    forms: await loadDesignForms(String(attrs.html ?? '')),
    shortcodes: await loadDesignShortcodes(rendered, post),
  };
  const filled = fillWidgets(rendered, { ...ctx, sections: await loadDesignSections(String(attrs.html ?? ''), ctx) });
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
export const DESIGN_PARTS = {
  header: '_header',
  footer: '_footer',
  archive: '_archive',
  /** Widget areas: a column beside the page and a band below a post. */
  sidebar: '_sidebar',
  'after-post': '_after-post',
} as const;
export type DesignPartName = 'header' | 'footer' | 'sidebar' | 'after-post';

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
  const rendered = renderDesignBlock({ id: key.replace(/^_/, 'part-'), html: tpl.html, css: tpl.css });
  const withForms = { ...ctx, forms: await loadDesignForms(tpl.html), shortcodes: await loadDesignShortcodes(rendered) };
  withForms.sections = await loadDesignSections(tpl.html, ctx);
  return fillWidgets(rendered, withForms).split(CONTENT_MARK).join('');
}

/**
 * The designed site header, footer or widget area (finished HTML), or null when the theme's own is
 * used. An area that is off or empty gives null, so the theme leaves no gap for it.
 */
export async function resolveDesignPart(part: DesignPartName): Promise<string | null> {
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
