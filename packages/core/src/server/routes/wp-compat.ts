/**
 * @module routes/wp-compat.ts
 * @description The WordPress-compatibility matrix (task 144, API-WP-001): every `/wp-json/wp/v2`
 * route Mayo supports, and the known WordPress routes it does not.
 *
 * This list is the single source for three things, so they cannot drift apart:
 * - the discovery index (`GET /wp-json`) is generated from `WP_SUPPORTED_ROUTES`;
 * - a known but unsupported WordPress route answers a 501 envelope (`mayo_not_implemented`)
 *   instead of looking like a typo, while an unknown address keeps the WordPress 404
 *   `rest_no_route` envelope;
 * - `docs/reference/wp-compat-matrix.md` lists the same rows, checked by
 *   `tests/integration/wp-compat-matrix.test.ts`, which also calls every route.
 *
 * Dynamic routes are not rows here: a custom post type gets the posts endpoints under its own slug,
 * and a public model is readable at `GET /wp-json/wp/v2/<model>` and `.../<model>/<id>`.
 */

export interface WpRoute {
  method: string;
  /** Concrete path shape; `:id` and `:uuid` are placeholders. */
  path: string;
  /** Who may call it, in plain words for the matrix document. */
  auth: string;
}

const postTypeRoutes = (base: string): WpRoute[] => [
  { method: 'GET', path: `/wp-json/wp/v2/${base}`, auth: 'anyone (published); signed-in roles see more' },
  { method: 'POST', path: `/wp-json/wp/v2/${base}`, auth: 'posts:create' },
  { method: 'GET', path: `/wp-json/wp/v2/${base}/:id`, auth: 'anyone (published); signed-in roles see more' },
  { method: 'POST', path: `/wp-json/wp/v2/${base}/:id`, auth: 'posts:update' },
  { method: 'PUT', path: `/wp-json/wp/v2/${base}/:id`, auth: 'posts:update' },
  { method: 'PATCH', path: `/wp-json/wp/v2/${base}/:id`, auth: 'posts:update' },
  { method: 'DELETE', path: `/wp-json/wp/v2/${base}/:id`, auth: 'posts:delete' },
  { method: 'GET', path: `/wp-json/wp/v2/${base}/:id/revisions`, auth: 'posts:update' },
  { method: 'GET', path: `/wp-json/wp/v2/${base}/:id/autosaves`, auth: 'posts:update' },
  { method: 'POST', path: `/wp-json/wp/v2/${base}/:id/autosaves`, auth: 'posts:update' },
];

const termRoutes = (base: string): WpRoute[] => [
  { method: 'GET', path: `/wp-json/wp/v2/${base}`, auth: 'anyone' },
  { method: 'POST', path: `/wp-json/wp/v2/${base}`, auth: 'terms permission' },
  { method: 'GET', path: `/wp-json/wp/v2/${base}/:id`, auth: 'anyone' },
  { method: 'POST', path: `/wp-json/wp/v2/${base}/:id`, auth: 'terms permission' },
  { method: 'PUT', path: `/wp-json/wp/v2/${base}/:id`, auth: 'terms permission' },
  { method: 'PATCH', path: `/wp-json/wp/v2/${base}/:id`, auth: 'terms permission' },
  { method: 'DELETE', path: `/wp-json/wp/v2/${base}/:id`, auth: 'terms permission' },
];

export const WP_SUPPORTED_ROUTES: WpRoute[] = [
  { method: 'GET', path: '/wp-json', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/types', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/types/:slug', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/statuses', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/statuses/:slug', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/taxonomies', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/taxonomies/:slug', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/users', auth: 'anyone (public fields); users:manage sees more' },
  { method: 'GET', path: '/wp-json/wp/v2/users/:id', auth: 'anyone (public fields); users:manage sees more' },
  { method: 'GET', path: '/wp-json/wp/v2/users/me', auth: 'signed in' },
  { method: 'GET', path: '/wp-json/wp/v2/users/me/application-passwords', auth: 'signed in (session)' },
  { method: 'POST', path: '/wp-json/wp/v2/users/me/application-passwords', auth: 'signed in (session)' },
  { method: 'DELETE', path: '/wp-json/wp/v2/users/me/application-passwords/:uuid', auth: 'signed in (session)' },
  { method: 'GET', path: '/wp-json/wp/v2/settings', auth: 'settings:manage' },
  { method: 'POST', path: '/wp-json/wp/v2/settings', auth: 'settings:manage' },
  { method: 'GET', path: '/wp-json/wp/v2/search', auth: 'anyone (published, public)' },
  { method: 'GET', path: '/wp-json/wp/v2/comments', auth: 'anyone (approved); comments:moderate sees more' },
  { method: 'POST', path: '/wp-json/wp/v2/comments', auth: 'anyone (moderation rules apply)' },
  { method: 'GET', path: '/wp-json/wp/v2/comments/:id', auth: 'anyone (approved); comments:moderate sees more' },
  { method: 'POST', path: '/wp-json/wp/v2/comments/:id', auth: 'comments:moderate' },
  { method: 'PUT', path: '/wp-json/wp/v2/comments/:id', auth: 'comments:moderate' },
  { method: 'PATCH', path: '/wp-json/wp/v2/comments/:id', auth: 'comments:moderate' },
  { method: 'DELETE', path: '/wp-json/wp/v2/comments/:id', auth: 'comments:moderate' },
  { method: 'GET', path: '/wp-json/wp/v2/menus', auth: 'posts:read' },
  { method: 'POST', path: '/wp-json/wp/v2/menus', auth: 'settings:manage' },
  { method: 'GET', path: '/wp-json/wp/v2/menus/:id', auth: 'posts:read' },
  { method: 'POST', path: '/wp-json/wp/v2/menus/:id', auth: 'settings:manage' },
  { method: 'PUT', path: '/wp-json/wp/v2/menus/:id', auth: 'settings:manage' },
  { method: 'PATCH', path: '/wp-json/wp/v2/menus/:id', auth: 'settings:manage' },
  { method: 'DELETE', path: '/wp-json/wp/v2/menus/:id', auth: 'settings:manage' },
  { method: 'GET', path: '/wp-json/wp/v2/menu-locations', auth: 'anyone' },
  { method: 'GET', path: '/wp-json/wp/v2/menu-items', auth: 'posts:read' },
  { method: 'POST', path: '/wp-json/wp/v2/menu-items', auth: 'settings:manage' },
  { method: 'POST', path: '/wp-json/wp/v2/menu-items/:id', auth: 'settings:manage' },
  { method: 'PUT', path: '/wp-json/wp/v2/menu-items/:id', auth: 'settings:manage' },
  { method: 'PATCH', path: '/wp-json/wp/v2/menu-items/:id', auth: 'settings:manage' },
  { method: 'DELETE', path: '/wp-json/wp/v2/menu-items/:id', auth: 'settings:manage' },
  ...termRoutes('categories'),
  ...termRoutes('tags'),
  { method: 'GET', path: '/wp-json/wp/v2/media', auth: 'anyone (public media); media roles see more' },
  { method: 'POST', path: '/wp-json/wp/v2/media', auth: 'media:upload' },
  { method: 'GET', path: '/wp-json/wp/v2/media/:id', auth: 'anyone (public media); media roles see more' },
  { method: 'POST', path: '/wp-json/wp/v2/media/:id', auth: 'media:upload' },
  { method: 'PUT', path: '/wp-json/wp/v2/media/:id', auth: 'media:upload' },
  { method: 'PATCH', path: '/wp-json/wp/v2/media/:id', auth: 'media:upload' },
  { method: 'DELETE', path: '/wp-json/wp/v2/media/:id', auth: 'media:delete' },
  ...postTypeRoutes('posts'),
  ...postTypeRoutes('pages'),
];

/** Known WordPress REST routes Mayo does not implement. Each answers the 501 envelope. */
export const WP_UNSUPPORTED_ROUTES: WpRoute[] = [
  { method: 'POST', path: '/wp-json/wp/v2/users', auth: 'not implemented' },
  { method: 'POST', path: '/wp-json/wp/v2/users/:id', auth: 'not implemented' },
  { method: 'DELETE', path: '/wp-json/wp/v2/users/:id', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/menu-items/:id', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/blocks', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/block-types', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/themes', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/plugins', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/widgets', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/sidebars', auth: 'not implemented' },
  { method: 'GET', path: '/wp-json/wp/v2/templates', auth: 'not implemented' },
];

const patternOf = (path: string): RegExp =>
  new RegExp(`^${path.replace(/:[a-z]+/g, '[^/]+').replace(/\//g, '\\/')}/?$`);

/**
 * The unsupported row a request matches, or null. Also covers a method Mayo does not offer on a
 * supported path (for example `DELETE /wp-json/wp/v2/posts`), which is a known WordPress shape.
 * HEAD and OPTIONS are never 501: Express and the CORS preflight answer them.
 */
export function unsupportedWpRoute(method: string, path: string): WpRoute | null {
  const verb = method.toUpperCase();
  if (verb === 'HEAD' || verb === 'OPTIONS') return null;
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  for (const route of WP_UNSUPPORTED_ROUTES) {
    if (route.method === verb && patternOf(route.path).test(clean)) return route;
  }
  // A known WordPress path with a method Mayo does not offer on it (for
  // example `DELETE /wp-json/wp/v2/posts`) is the same not-implemented shape,
  // not a typo. This only runs in the fallback handler, after every real
  // route (including dynamic post types and models) has had its chance.
  const samePath = WP_SUPPORTED_ROUTES.filter((route) => patternOf(route.path).test(clean)).sort(
    (a, b) => Number(b.path === clean) - Number(a.path === clean)
  );
  if (samePath.length > 0 && !samePath.some((route) => route.method === verb)) {
    return { method: verb, path: samePath[0]!.path, auth: 'not implemented' };
  }
  return null;
}

/** Discovery-index routes, generated from the supported matrix (WordPress key shape). */
export function wpDiscoveryRoutes(): Record<string, { namespace: string; methods: string[] }> {
  const routes: Record<string, { namespace: string; methods: string[] }> = {};
  for (const route of WP_SUPPORTED_ROUTES) {
    if (route.path === '/wp-json') continue;
    const wordId = /\/(comments|menus|menu-items)\/:id$/.test(route.path);
    const key = route.path
      .replace('/wp-json', '')
      .replace(':id', wordId ? '(?P<id>[\\w-]+)' : '(?P<id>[\\d]+)')
      .replace(':uuid', '(?P<uuid>[\\w-]+)')
      .replace(':slug', '(?P<slug>[\\w-]+)');
    routes[key] ??= { namespace: 'wp/v2', methods: [] };
    if (!routes[key].methods.includes(route.method)) routes[key].methods.push(route.method);
  }
  return routes;
}
