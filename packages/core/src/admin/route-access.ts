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
export function resolveAdminRoute(path: string, ctx: AccessContext): RouteAccess {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (clean === '/admin' || clean === '') return 'ok';
  const fixed = SYSTEM_NAV_ITEMS.find((i) => i.path === clean);
  if (fixed) return isNavItemVisible(fixed, ctx.user) ? 'ok' : 'forbidden';
  const content = clean.match(/^\/admin\/content\/([^/]+)(?:\/new|\/edit\/[^/]+)?$/);
  if (content) return ctx.postTypeSlugs.includes(content[1]!) ? 'ok' : 'not-found';
  const data = clean.match(/^\/admin\/data\/([^/]+)(?:\/new|\/edit\/[^/]+)?$/);
  if (data) return ctx.modelSlugs.includes(data[1]!) ? 'ok' : 'not-found';
  if (/^\/admin\/p\/[a-z0-9-]+\/[a-z0-9_-]+$/.test(clean)) return ctx.pluginPagePaths.includes(clean) ? 'ok' : 'not-found';
  if (/^\/admin\/taxonomies\/[a-z][a-z0-9_-]{1,31}$/.test(clean)) return ctx.pluginTaxonomyPaths.includes(clean) ? 'ok' : 'not-found';
  return 'not-found';
}

const RETURN_KEY = 'mayo.returnTo';

/** Only same-site admin addresses may be remembered (no open redirect). */
export function safeReturnPath(value: string | null | undefined): string | null {
  if (!value || !value.startsWith('/admin') || value.startsWith('//') || value.includes('\\')) return null;
  if (value === '/admin/login' || value.startsWith('/admin/login?') || value.startsWith('/admin/reset-password')) return null;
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
