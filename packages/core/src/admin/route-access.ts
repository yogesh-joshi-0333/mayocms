import { SYSTEM_NAV_ITEMS, isNavItemVisible } from './components/AdminLayout';

export type RouteAccess = 'ok' | 'not-found' | 'forbidden';

interface AccessContext {
  user: { role: string; permissions: string[] };
  postTypeSlugs: string[];
  modelSlugs: string[];
  pluginPagePaths: string[];
  pluginTaxonomyPaths: string[];
}

/**
 * Decides what /admin/* path to show: the page, "Page not found", or "Access denied".
 * The menu table (SYSTEM_NAV_ITEMS) is the single source for fixed pages and their permissions.
 */
/** The path screens match on: "/admin/settings/" and "/admin/settings" are the same screen. */
export function normalizeAdminPath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
}

export function resolveAdminRoute(path: string, ctx: AccessContext): RouteAccess {
  const clean = normalizeAdminPath(path);
  if (clean === '/admin' || clean === '') return 'ok';
  const fixed = SYSTEM_NAV_ITEMS.find((i) => i.path === clean);
  if (fixed) return isNavItemVisible(fixed, ctx.user) ? 'ok' : 'forbidden';
  // Content screens manage writing: a read-only member (subscriber) gets Access denied,
  // matching the sidebar, which only lists content types for writers.
  const canWrite = ctx.user.role === 'super-admin' || ctx.user.permissions.includes('posts:create') || ctx.user.permissions.includes('posts:update');
  const content = clean.match(/^\/admin\/content\/([^/]+)(?:\/new|\/edit\/[^/]+)?$/);
  if (content) {
    if (!canWrite) return 'forbidden';
    return ctx.postTypeSlugs.includes(content[1]!) ? 'ok' : 'not-found';
  }
  // The visual editor edits a post layout (writers) or a template (settings managers).
  if (/^\/admin\/visual\/[^/]+\/[^/]+$/.test(clean)) {
    return canWrite || ctx.user.permissions.includes('settings:manage') ? 'ok' : 'forbidden';
  }
  const data = clean.match(/^\/admin\/data\/([^/]+)(?:\/new|\/edit\/[^/]+)?$/);
  if (data) return ctx.modelSlugs.includes(data[1]!) ? 'ok' : 'not-found';
  if (/^\/admin\/p\/[a-z0-9-]+\/[a-z0-9_-]+$/.test(clean)) return ctx.pluginPagePaths.includes(clean) ? 'ok' : 'not-found';
  if (/^\/admin\/taxonomies\/[a-z][a-z0-9_-]{1,31}$/.test(clean)) return ctx.pluginTaxonomyPaths.includes(clean) ? 'ok' : 'not-found';
  return 'not-found';
}

/**
 * When part of the shell data (content types, models, plugin pages) did not arrive,
 * an address that depends on it gets a retry screen instead of a false "Page not found".
 * Each flag means: that load failed and nothing from it is on hand.
 */
export function shellLoadError(
  path: string,
  access: RouteAccess,
  missing: { contentTypes: boolean; models: boolean; pluginPages: boolean },
): string | null {
  const clean = normalizeAdminPath(path);
  if (missing.contentTypes && (clean === '/admin/schema' || (access === 'not-found' && clean.startsWith('/admin/content/')))) return 'content types';
  if (access !== 'not-found') return null;
  if (missing.models && clean.startsWith('/admin/data/')) return 'models';
  if (missing.pluginPages && (clean.startsWith('/admin/p/') || /^\/admin\/taxonomies\/(?!category$|post_tag$)/.test(clean))) return 'plugin pages';
  return null;
}

const RETURN_KEY = 'mayo.returnTo';

/** Only same-site admin addresses may be remembered (no open redirect, no escaping /admin). */
export function safeReturnPath(value: string | null | undefined): string | null {
  if (!value || /[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  const pathname = value.split(/[?#]/)[0]!;
  if (pathname !== '/admin' && !pathname.startsWith('/admin/')) return null;
  const segments = pathname.split('/').slice(2);
  // A trailing slash is fine; empty, "." or ".." segments (raw or encoded) are not.
  if (segments.some((s, i) => (s === '' && i !== segments.length - 1) || s === '.' || s === '..' || /%(?:2e|2f|5c)/i.test(s))) return null;
  if (segments[0] === 'login' || segments[0] === 'reset-password') return null;
  return value;
}

export function rememberReturnPath(pathWithQuery: string): void {
  const safe = safeReturnPath(pathWithQuery);
  if (!safe) return;
  try {
    sessionStorage.setItem(RETURN_KEY, safe);
  } catch {
    // Private mode: we just land on the dashboard.
  }
}

/** The address to open after sign-in; read once. */
export function takeReturnPath(): string | null {
  try {
    const v = safeReturnPath(sessionStorage.getItem(RETURN_KEY));
    sessionStorage.removeItem(RETURN_KEY);
    return v;
  } catch {
    return null;
  }
}
