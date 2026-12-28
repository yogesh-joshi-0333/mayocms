/**
 * @module services/routes/route-table.ts
 * @description One route table across core mounts, developer routes (`routes.ts`), no-code
 * routes (Admin → Routes) and plugin public pages, in serving order, with conflicts:
 * a route is `shadowedBy` an earlier route of the same method and shape (or a core prefix
 * mount), and `overlaps` lists earlier routes that can match some of the same URLs.
 * Read by `GET /api/v1/routes/table`; a `mayo routes:list` CLI can read the same service.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { getDeveloperRoutePatterns, patternsOverlap, routeShapeKey } from './developer-patterns.js';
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
  { method: 'ALL', path: '/api/*' },
  { method: 'ALL', path: '/wp-json/*' },
  { method: 'GET', path: '/feed.xml' },
  { method: 'GET', path: '/feed.atom' },
  { method: 'GET', path: '/feed.json' },
  { method: 'GET', path: '/robots.txt' },
  { method: 'GET', path: '/sitemap.xml' },
  { method: 'GET', path: '/sitemap-:page.xml' },
  { method: 'ALL', path: '/admin/*' },
  { method: 'ALL', path: '/_astro/*' },
  { method: 'ALL', path: '/theme-assets/*' },
];

const label = (r: { method: string; path: string; source: RouteSource }) => `${r.method} ${r.path} (${r.source})`;

function covers(earlier: RouteTableEntry, later: RouteTableEntry): boolean {
  if (earlier.method !== 'ALL' && earlier.method !== later.method) return false;
  if (routeShapeKey(earlier.path) === routeShapeKey(later.path)) return true;
  // A core prefix mount (/api/*) answers everything under it.
  if (earlier.path.endsWith('/*')) {
    const prefix = earlier.path.slice(0, -2);
    return later.path === prefix || later.path.startsWith(`${prefix}/`);
  }
  return false;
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
  const items: RouteTableEntry[] = [
    ...CORE_ROUTES.map((r) => ({ source: 'core' as const, ...r })),
    ...getDeveloperRoutePatterns().map((r) => ({ source: 'developer' as const, method: r.method, path: r.path, ...(r.name ? { name: r.name } : {}) })),
  ];
  const noCode = options.noCodeRoutes ?? (options.conn ? await listNoCodeRoutes(options.conn) : []);
  for (const route of noCode) {
    for (const method of methodsOf(route)) items.push({ source: 'no-code', method, path: route.path });
  }
  for (const page of listPluginPages()) items.push({ source: 'plugin', method: 'GET', path: page.path, owner: page.plugin });

  items.forEach((entry, index) => {
    const earlier = items.slice(0, index);
    const shadow = earlier.find((e) => covers(e, entry));
    if (shadow) entry.shadowedBy = label(shadow);
    const overlaps = earlier
      .filter((e) => e !== shadow && (e.method === 'ALL' || e.method === entry.method) && patternsOverlap(e.path, entry.path))
      .map(label);
    if (overlaps.length > 0) entry.overlaps = overlaps;
  });
  return { items, conflicts: items.filter((r) => r.shadowedBy) };
}
