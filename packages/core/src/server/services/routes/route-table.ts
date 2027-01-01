/**
 * @module services/routes/route-table.ts
 * @description One route table across core mounts, developer routes (`routes.ts`), no-code
 * routes (Admin → Routes) and plugin public pages, in serving order, with conflicts:
 * a route is `shadowedBy` an earlier route of the same method and shape (or a core prefix
 * mount), and `overlaps` lists earlier routes that can match some of the same URLs.
 * Read by `GET /api/v1/routes/table` and the `mayo routes:list` CLI (same service).
 */

import type { DatabaseConnection } from '../../db/client.js';
import { getDeveloperRoutePatterns, patternCovers, patternsOverlap, type WherePattern } from './developer-patterns.js';
import { listNoCodeRoutes, methodsOf, type NoCodeRoute } from './no-code-routes.js';
import { listPluginPages } from '../plugins/plugin-pages.js';

export type RouteSource = 'core' | 'developer' | 'no-code' | 'plugin';

export interface RouteTableEntry {
  source: RouteSource;
  method: string;
  path: string;
  name?: string;
  /** Plugin slug, for plugin pages. */
  owner?: string;
  /** Earlier route (same method + shape, or core prefix) that answers first: this one never runs. */
  shadowedBy?: string;
  /** Earlier routes that can match some of the same URLs. */
  overlaps?: string[];
}

/** Mayo's own mounts, in the order app.ts serves them. Every prefix here must stay reserved. */
export const CORE_ROUTES: Array<{ method: string; path: string }> = [
  { method: 'POST', path: '/csp-report' },
  { method: 'GET', path: '/.well-known/security.txt' },
  { method: 'GET', path: '/.well-known/change-password' },
  { method: 'GET', path: '/.well-known/gpc.json' },
  { method: 'GET', path: '/.well-known/api-catalog' },
  { method: 'GET', path: '/.well-known/passkey-endpoints' },
  { method: 'GET', path: '/.well-known/host-meta' },
  { method: 'GET', path: '/.well-known/host-meta.json' },
  { method: 'ALL', path: '/.well-known/openid-configuration' },
  { method: 'ALL', path: '/.well-known/oauth-authorization-server' },
  { method: 'GET', path: '/.well-known/oauth-authorization-server/*' },
  { method: 'ALL', path: '/.well-known/oauth-protected-resource' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource/*' },
  { method: 'ALL', path: '/.well-known/caldav' },
  { method: 'ALL', path: '/.well-known/carddav' },
  { method: 'ALL', path: '/.well-known/jmap' },
  { method: 'GET', path: '/favicon.svg' },
  { method: 'GET', path: '/favicon.ico' },
  { method: 'GET', path: '/healthz' },
  { method: 'GET', path: '/readyz' },
  { method: 'GET', path: '/metrics' },
  { method: 'ALL', path: '/uploads/*' },
  { method: 'GET', path: '/plugin-assets/*' },
  { method: 'ALL', path: '/__mayo/*' },
  { method: 'ALL', path: '/admin-assets/*' },
  { method: 'ALL', path: '/setup/*' },
  { method: 'GET', path: '/opensearch.xml' },
  { method: 'GET', path: '/manifest.webmanifest' },
  { method: 'GET', path: '/humans.txt' },
  { method: 'GET', path: '/sitemap.xsl' },
  { method: 'GET', path: '/oembed' },
  { method: 'GET', path: '/browserconfig.xml' },
  { method: 'ALL', path: '/api/*' },
  { method: 'ALL', path: '/wp-json/*' },
  { method: 'GET', path: '/comments/feed.xml' },
  { method: 'GET', path: '/comments/feed.atom' },
  { method: 'GET', path: '/comments/feed.json' },
  { method: 'GET', path: '/:type/:slug/comments/feed.xml' },
  { method: 'GET', path: '/:slug/comments/feed.xml' },
  { method: 'GET', path: '/.well-known/nodeinfo' },
  { method: 'GET', path: '/nodeinfo/2.1' },
  { method: 'GET', path: '/.well-known/webfinger' },
  { method: 'GET', path: '/feed.xml' },
  { method: 'GET', path: '/feed.atom' },
  { method: 'GET', path: '/feed.json' },
  { method: 'GET', path: '/feed' },
  { method: 'GET', path: '/category/:slug/feed.xml' },
  { method: 'GET', path: '/category/:slug/feed.atom' },
  { method: 'GET', path: '/category/:slug/feed.json' },
  { method: 'GET', path: '/tag/:slug/feed.xml' },
  { method: 'GET', path: '/tag/:slug/feed.atom' },
  { method: 'GET', path: '/tag/:slug/feed.json' },
  { method: 'GET', path: '/author/:slug/feed.xml' },
  { method: 'GET', path: '/author/:slug/feed.atom' },
  { method: 'GET', path: '/author/:slug/feed.json' },
  { method: 'GET', path: '/:year/feed.xml' },
  { method: 'GET', path: '/:year/feed.atom' },
  { method: 'GET', path: '/:year/feed.json' },
  { method: 'GET', path: '/:year/:month/feed.xml' },
  { method: 'GET', path: '/:year/:month/feed.atom' },
  { method: 'GET', path: '/:year/:month/feed.json' },
  { method: 'GET', path: '/:year/:month/:day/feed.xml' },
  { method: 'GET', path: '/:year/:month/:day/feed.atom' },
  { method: 'GET', path: '/:year/:month/:day/feed.json' },
  { method: 'GET', path: '/search/feed.xml' },
  { method: 'GET', path: '/search/feed.atom' },
  { method: 'GET', path: '/search/feed.json' },
  { method: 'GET', path: '/author/:username.vcf' },
  { method: 'ALL', path: '/index.php' },
  { method: 'ALL', path: '/wp-rss.php' },
  { method: 'ALL', path: '/wp-rss2.php' },
  { method: 'ALL', path: '/wp-feed.php' },
  { method: 'ALL', path: '/wp-rdf.php' },
  { method: 'ALL', path: '/wp-atom.php' },
  { method: 'ALL', path: '/wp-links-opml.php' },
  { method: 'ALL', path: '/wp-signup.php' },
  { method: 'ALL', path: '/wp-activate.php' },
  { method: 'ALL', path: '/wp-cron.php' },
  { method: 'ALL', path: '/wp-trackback.php' },
  { method: 'ALL', path: '/wp-mail.php' },
  { method: 'ALL', path: '/wp-comments-post.php' },
  { method: 'ALL', path: '/wp-content/uploads/*' },
  { method: 'ALL', path: '/rsd.xml' },
  { method: 'ALL', path: '/wlwmanifest.xml' },
  { method: 'ALL', path: '/wp-includes/wlwmanifest.xml' },
  { method: 'GET', path: '/llms.txt' },
  { method: 'GET', path: '/llms-full.txt' },
  { method: 'GET', path: '/sitemap-news.xml' },
  { method: 'GET', path: '/robots.txt' },
  { method: 'GET', path: '/.well-known/tdmrep.json' },
  { method: 'GET', path: '/wp-sitemap.xml' },
  { method: 'GET', path: '/sitemap_index.xml' },
  { method: 'GET', path: '/sitemap-index.xml' },
  { method: 'GET', path: '/sitemap.xml' },
  { method: 'GET', path: '/sitemap-:page.xml' },
  { method: 'GET', path: '/sitemap.xml.gz' },
  { method: 'GET', path: '/sitemap-:page.xml.gz' },
  { method: 'GET', path: '/opml.xml' },
  { method: 'GET', path: '/speculation-rules.json' },
  { method: 'GET', path: '/:slug.md' },
  { method: 'GET', path: '/:type/:slug.md' },
  { method: 'GET', path: '/ai.txt' },
  { method: 'GET', path: '/mayo-consent.js' },
  { method: 'GET', path: '/mayo-service-worker.js' },
  { method: 'GET', path: '/mayo-sw-register.js' },
  { method: 'GET', path: '/offline' },
  { method: 'GET', path: '/apple-touch-icon.png' },
  { method: 'GET', path: '/apple-touch-icon-precomposed.png' },
  { method: 'ALL', path: '/wp-login.php' },
  { method: 'ALL', path: '/wp-admin/*' },
  { method: 'ALL', path: '/xmlrpc.php' },
  { method: 'GET', path: '/sitemap.txt' },
  { method: 'GET', path: '/sitemap-:page.txt' },
  { method: 'ALL', path: '/admin/*' },
  { method: 'ALL', path: '/_astro/*' },
  { method: 'ALL', path: '/theme-assets/*' },
  // Core public pages, answered by the SSR catch-all after everything above.
  { method: 'GET', path: '/login' },
  { method: 'GET', path: '/register' },
  { method: 'GET', path: '/account' },
  { method: 'GET', path: '/search' },
  { method: 'GET', path: '/__preview' },
];

const label = (r: { method: string; path: string; source: RouteSource }) => `${r.method} ${r.path} (${r.source})`;

/** A table entry plus the developer `where` patterns that narrow it (not part of the API answer). */
type Entry = RouteTableEntry & { where?: Record<string, WherePattern> };

/** Express answers HEAD through the GET route, so a GET route shadows a later HEAD one. */
const methodCovers = (earlier: string, later: string) =>
  earlier === 'ALL' || earlier === later || (earlier === 'GET' && later === 'HEAD');
const methodsOverlap = (a: string, b: string) => methodCovers(a, b) || methodCovers(b, a);

function covers(earlier: Entry, later: Entry): boolean {
  if (!methodCovers(earlier.method, later.method)) return false;
  // Same shape is the narrow case; a broader earlier pattern (`/:slug`,
  // `/docs/*splat`, `/items/:id?`, a core `/:slug.md`) shadows just as surely.
  return patternCovers(earlier.path, later.path, earlier.where, later.where);
}

/** No-code serving order (mirrors `specificity` in no-code-routes.ts): literal segments before params, longer first. */
function noCodeOrder(a: string, b: string): number {
  const sa = a.split('/').slice(1);
  const sb = b.split('/').slice(1);
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const d = Number(sa[i]!.startsWith(':')) - Number(sb[i]!.startsWith(':'));
    if (d !== 0) return d;
  }
  return sb.length - sa.length;
}

/** Plugin-page serving order (mirrors `match` in plugin-pages.ts): fewer params first, then longer paths. */
function pluginOrder(a: string, b: string): number {
  const params = (p: string) => p.split('/').filter((s) => s.startsWith(':')).length;
  return params(a) - params(b) || b.length - a.length;
}

export interface RouteTable {
  items: RouteTableEntry[];
  conflicts: RouteTableEntry[];
}

/**
 * The unified table. Pass `conn` to read no-code routes from the database, or
 * `noCodeRoutes` directly (tests); with neither, no-code routes are left out.
 */
export async function listAllRoutes(options: { conn?: DatabaseConnection; noCodeRoutes?: NoCodeRoute[] } = {}): Promise<RouteTable> {
  const entries: Entry[] = [
    ...CORE_ROUTES.map((r) => ({ source: 'core' as const, ...r })),
    ...getDeveloperRoutePatterns().map((r) => ({
      source: 'developer' as const,
      method: r.method,
      path: r.path,
      ...(r.name ? { name: r.name } : {}),
      ...(r.where ? { where: r.where } : {}),
    })),
  ];
  const noCode = options.noCodeRoutes ?? (options.conn ? await listNoCodeRoutes(options.conn) : []);
  // Listed in serving order, not saved/claimed order: both routers reorder.
  for (const route of [...noCode].sort((x, y) => noCodeOrder(x.path, y.path))) {
    for (const method of methodsOf(route)) entries.push({ source: 'no-code', method, path: route.path });
  }
  for (const page of [...listPluginPages()].sort((x, y) => pluginOrder(x.path, y.path))) {
    entries.push({ source: 'plugin', method: 'GET', path: page.path, owner: page.plugin });
  }

  entries.forEach((entry, index) => {
    const earlier = entries.slice(0, index);
    const shadow = earlier.find((e) => covers(e, entry));
    if (shadow) entry.shadowedBy = label(shadow);
    const overlaps = earlier
      .filter((e) => e !== shadow && methodsOverlap(e.method, entry.method) && patternsOverlap(e.path, entry.path, e.where, entry.where))
      .map(label);
    if (overlaps.length > 0) entry.overlaps = overlaps;
  });
  const items: RouteTableEntry[] = entries.map(({ where: _where, ...entry }) => entry);
  return { items, conflicts: items.filter((r) => r.shadowedBy) };
}
