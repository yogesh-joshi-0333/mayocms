/**
 * @module services/plugins/plugin-pages.ts
 * @description Plugin public pages (Plugin Platform v2, P1-8), e.g. a shop's `/cart`.
 *
 * `ctx.site.page('/cart', handler)` (permission `site:pages`). When no real page, post or archive
 * has the address, Mayo asks the plugin and shows its result as a virtual *page* through the active
 * theme's normal page template (Default, Astro and HTML-template themes), so it gets the theme's
 * header, menus, footer and design parts. The HTML is sanitised; pages are never cached.
 *
 * Paths: `/segment(/segment|/:param)*`, lowercase. Mayo's own paths (/admin, /api, /search,
 * /category, /tag, /login, …) are refused, and each path belongs to one plugin.
 */

import { isReservedPath } from '../content/redirect-service.js';
import { getDeveloperRoutePatterns, routeShapeKey } from '../routes/developer-patterns.js';
import { sanitizePluginHtml, stripAllTags } from '../content/html-sanitizer.js';
import type { PublicPostDTO } from '../content/public-content-service.js';
import { pluginEngine } from './plugin-engine.js';
import { parsePluginForms } from './plugin-forms.js';
import { visitorIdFor } from './plugin-visitor.js';
import { PARTS_CSS, PARTS_JS, parsePluginView } from './plugin-views.js';

export const PAGE_PATH = /^\/[a-z0-9][a-z0-9-]{0,63}(?:\/(?:[a-z0-9][a-z0-9-]{0,63}|:[a-z][a-z0-9_]{0,31})){0,4}$/;
const THEME_PATHS = ['/search', '/category', '/tag', '/login', '/logout', '/register', '/feed', '/rss', '/__preview', '/post', '/page'];

interface Entry {
  plugin: string;
  path: string;
  regex: RegExp;
  keys: string[];
}

// One registry per process: the Astro SSR bundle has its own copy of this module.
const GLOBAL_KEY = '__mayo_plugin_pages__';
const g = globalThis as unknown as Record<string, Map<string, Entry> | undefined>;
const pages: Map<string, Entry> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map<string, Entry>());

/** Engine filter name; ':' keeps it apart from hook names a plugin could listen to. */
export const pageFilterName = (path: string) => `site_page:${path}`;

/** Claims a public path for a plugin. Returns an error message when invalid, reserved or taken. */
export function claimPluginPage(path: unknown, pluginSlug: string): string | null {
  if (typeof path !== 'string' || !PAGE_PATH.test(path)) {
    return `Invalid page path "${String(path)}": use lowercase segments like /cart or /courses/:slug.`;
  }
  const first = `/${path.split('/')[1]}`;
  if (isReservedPath(path) || THEME_PATHS.includes(first)) return `The path "${path}" is reserved by Mayo.`;
  const owner = pages.get(path);
  if (owner && owner.plugin !== pluginSlug) return `The path "${path}" is already used by the plugin "${owner.plugin}".`;
  const developer = getDeveloperRoutePatterns().find((r) => r.method === 'GET' && routeShapeKey(r.path) === routeShapeKey(path));
  if (developer) return `The path "${path}" is already answered by the developer route GET ${developer.path} in routes.ts.`;
  const keys: string[] = [];
  const pattern = path
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) {
        keys.push(seg.slice(1));
        return '([a-z0-9][a-z0-9_-]{0,127})';
      }
      return seg;
    })
    .join('/');
  pages.set(path, { plugin: pluginSlug, path, regex: new RegExp(`^${pattern}/?$`, 'i'), keys });
  return null;
}

export function releasePluginPages(pluginSlug: string): void {
  for (const [path, e] of pages) if (e.plugin === pluginSlug) pages.delete(path);
}

/** Fixed paths first (`/shop/cart` before `/shop/:slug`), then longer ones. */
function match(pathname: string): { entry: Entry; params: Record<string, string> } | null {
  const sorted = [...pages.values()].sort((a, b) => a.keys.length - b.keys.length || b.path.length - a.path.length);
  for (const entry of sorted) {
    const m = entry.regex.exec(pathname);
    if (!m) continue;
    const params: Record<string, string> = {};
    entry.keys.forEach((k, i) => (params[k] = (m[i + 1] ?? '').toLowerCase()));
    return { entry, params };
  }
  return null;
}

export interface PluginPageViewer {
  id: string;
  username: string;
  displayName: string;
  roleId: string;
  permissions: string[];
}

export type PluginPageResult =
  | { kind: 'page'; status: 200 | 404; post: PublicPostDTO }
  | { kind: 'redirect'; location: string };

/**
 * Runs the plugin page for this path, if any. Returns null when no plugin page matches (callers then
 * show their own 404). The plugin returns `{ title, html, status? }`, `{ title, view }` (plugin-views.ts)
 * or `{ redirect: '/path' }`. `drawer`: Mayo only wants the cart for the side drawer, the visitor is on another page.
 */
export async function resolvePluginPage(url: URL, user: PluginPageViewer | null, cookieHeader?: string, drawer = false): Promise<PluginPageResult | null> {
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const found = pages.size ? match(pathname) : null;
  if (!found) return null;
  const query: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (Object.keys(query).length < 30) query[k.slice(0, 64)] = v.slice(0, 500);
  let out: unknown;
  try {
    out = await pluginEngine.filters.apply(pageFilterName(found.entry.path), null, { path: pathname, params: found.params, query, user, visitor: visitorIdFor(found.entry.plugin, cookieHeader), ...(drawer ? { drawer: true } : {}) });
  } catch {
    out = null;
  }
  const o = (out && typeof out === 'object' ? out : {}) as { title?: unknown; html?: unknown; status?: unknown; redirect?: unknown; forms?: unknown; sections?: unknown; after?: unknown; view?: unknown };
  if (typeof o.redirect === 'string' && /^\/(?!\/)[^\s\\]*$/.test(o.redirect)) return { kind: 'redirect', location: o.redirect };
  const view = parsePluginView(o.view, (problem) => pluginEngine.warn({ plugin: found.entry.plugin, path: found.entry.path, problem }, 'The view of this plugin page is not valid: its html is shown instead'));
  const failed = !view && typeof o.html !== 'string';
  const status = o.status === 404 || failed ? 404 : 200;
  const title = stripAllTags(typeof o.title === 'string' ? o.title : failed ? 'Not available' : '').slice(0, 200) || 'Page';
  const html = failed ? '<p>This page is not available right now.</p>' : view ? '' : sanitizePluginHtml(o.html as string, { images: true });
  const post: PublicPostDTO = {
    id: `plugin-page:${found.entry.plugin}:${pathname}`,
    postTypeSlug: 'page',
    title,
    slug: pathname.slice(1).replace(/\//g, '-'),
    excerpt: null,
    // Forms are blocks of their own: rendered by Mayo from the description, never from plugin HTML.
    // A view replaces `html`, `sections` and `forms`: those are what a Mayo without views shows. It travels as a
    // `pluginForm` block, which every theme already prints.
    contentBlocks: [
      ...(view ? [{ type: 'pluginForm', attrs: { plugin: found.entry.plugin, view } }] : [{ type: 'rawHtml', attrs: { html } }]),
      ...(failed || view ? [] : sectionBlocks(o.sections)),
      ...(failed || view ? [] : parsePluginForms(o.forms).map((form) => ({ type: 'pluginForm', attrs: { plugin: found.entry.plugin, form } }))),
      ...(failed ? [] : sectionBlocks(o.after)),
    ],
    authorName: '',
    publishedAt: null,
    updatedAt: new Date().toISOString(),
    seoTitle: null,
    seoDescription: null,
    visibility: 'public',
    locked: false,
    customFields: {},
  };
  return { kind: 'page', status, post };
}

/** Pictures from the site's own uploads (never another address) and sanitised HTML, in the plugin's order. */
function sectionBlocks(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 60).flatMap((section) => {
    const { image, html } = (section ?? {}) as { image?: { src?: unknown; alt?: unknown }; html?: unknown };
    const src = typeof image?.src === 'string' && /^\/uploads\/[A-Za-z0-9_\-./]{1,300}$/.test(image.src) && !image.src.includes('..') ? image.src : null;
    return [
      ...(src ? [{ type: 'image', attrs: { src, alt: stripAllTags(typeof image?.alt === 'string' ? image.alt : '').slice(0, 200) } }] : []),
      ...(typeof html === 'string' ? [{ type: 'rawHtml', attrs: { html: sanitizePluginHtml(html, { images: true }) } }] : []),
    ];
  });
}

/** The plugin that answers this path, if any. */
export function pluginPageOwner(pathname: string): string | null {
  return pages.size ? (match(pathname.replace(/\/+$/, '') || '/')?.entry.plugin ?? null) : null;
}

/** True while an active plugin answers this path, e.g. `/cart`, so a theme can link to it. */
export const hasPluginPage = (path: string): boolean => pluginPageOwner(path) !== null;

/** Every public page an active plugin has claimed, for the unified route table. */
export function listPluginPages(): Array<{ plugin: string; path: string }> {
  return [...pages.values()].map((e) => ({ plugin: e.plugin, path: e.path })).sort((a, b) => a.path.localeCompare(b.path));
}

/** `<head>` tags while plugins have public pages: Mayo's page parts, and the drawer script when one has a cart. */
export function pagePartLinks(): string {
  if (pages.size === 0) return '';
  return `<link rel="stylesheet" href="${PARTS_CSS}">${pages.has('/cart') ? `\n<script src="${PARTS_JS}" defer></script>` : ''}`;
}

/** True for the virtual posts built above (callers mark the response as not cacheable). */
export function isPluginPagePost(post: { id?: unknown } | null | undefined): boolean {
  return typeof post?.id === 'string' && post.id.startsWith('plugin-page:');
}
