import { describe, it, expect, afterEach } from 'vitest';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';
import { CORE_ROUTES, listAllRoutes } from '../../src/server/services/routes/route-table.js';
import { claimPluginPage, listPluginPages, releasePluginPages } from '../../src/server/services/plugins/plugin-pages.js';
import { setDeveloperRoutePatterns } from '../../src/server/services/routes/developer-patterns.js';

// Task 147: one route table across core, developer, no-code and plugin pages,
// with conflicts, plus a reserved-path contract for every core mount.

afterEach(() => {
  releasePluginPages('table-test');
  setDeveloperRoutePatterns([]);
});

describe('reserved paths cover the core mounts', () => {
  it('every core route prefix is reserved', () => {
    for (const route of CORE_ROUTES) {
      const probe = route.path.replace(/\/\*.*$/, '/x').replace(/:[A-Za-z_]+/g, 'x');
      expect(isReservedPath(probe), `${route.method} ${route.path}`).toBe(true);
    }
  });

  it('health, metrics, admin assets, well-known and favicons are reserved', () => {
    for (const path of ['/healthz', '/readyz', '/metrics', '/admin-assets/app.js', '/.well-known/security.txt', '/favicon.svg', '/favicon.ico', '/sitemap-2.xml']) {
      expect(isReservedPath(path), path).toBe(true);
    }
    expect(isReservedPath('/health-tips')).toBe(false);
    expect(isReservedPath('/sitemap-guide')).toBe(false);
    // Only the exact paths core serves are reserved: a site may answer the
    // other well-known addresses (app links, change-password) itself.
    for (const path of ['/.well-known/assetlinks.json', '/.well-known/apple-app-site-association', '/.well-known/change-password', '/healthz/extra', '/metrics/extra', '/robots.txt/extra']) {
      expect(isReservedPath(path), path).toBe(false);
    }
  });
});

describe('core route serving order (middleware-order snapshot, task 148)', () => {
  it('core mounts stay in the order app.ts serves them', () => {
    // A deliberate reorder must update this snapshot and app.ts together:
    // /api/* and /wp-json/* before the theme catch-alls, admin assets before /admin/*.
    expect(CORE_ROUTES.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /csp-report',
      'GET /.well-known/security.txt',
      'GET /favicon.svg',
      'GET /favicon.ico',
      'GET /healthz',
      'GET /readyz',
      'GET /metrics',
      'ALL /uploads/*',
      'GET /plugin-assets/*',
      'ALL /__mayo/*',
      'ALL /admin-assets/*',
      'ALL /setup/*',
      'ALL /api/*',
      'ALL /wp-json/*',
      'GET /feed.xml',
      'GET /feed.atom',
      'GET /feed.json',
      'GET /robots.txt',
      'GET /sitemap.xml',
      'GET /sitemap-:page.xml',
      'ALL /admin/*',
      'ALL /_astro/*',
      'ALL /theme-assets/*',
    ]);
  });
});

describe('listAllRoutes', () => {
  it('lists core, developer, no-code and plugin routes with shadowedBy', async () => {
    setDeveloperRoutePatterns([{ method: 'GET', path: '/products/:slug', name: 'products.show' }]);
    expect(claimPluginPage('/cart', 'table-test')).toBeNull();
    const table = await listAllRoutes({
      noCodeRoutes: [
        { method: 'GET', path: '/products/:id', action: 'show' },
        { method: 'GET', path: '/cart', action: 'page' },
        { method: 'GET', path: '/about-team', action: 'page' },
      ] as never,
    });
    const byPath = (path: string, source: string) => table.items.find((r) => r.path === path && r.source === source);
    expect(byPath('/api/*', 'core')).toBeTruthy();
    expect(byPath('/products/:slug', 'developer')).toMatchObject({ name: 'products.show' });
    // Same shape as the developer route, which is served first: shadowed.
    expect(byPath('/products/:id', 'no-code')?.shadowedBy).toContain('/products/:slug');
    // The no-code route is served before plugin pages, so the plugin page is shadowed.
    expect(byPath('/cart', 'plugin')?.shadowedBy).toContain('/cart');
    expect(byPath('/about-team', 'no-code')?.shadowedBy).toBeUndefined();
    expect(table.conflicts.length).toBeGreaterThanOrEqual(2);
    expect(listPluginPages()).toContainEqual(expect.objectContaining({ plugin: 'table-test', path: '/cart' }));
  });

  it('a plugin page cannot claim a path a developer route already answers', () => {
    setDeveloperRoutePatterns([{ method: 'GET', path: '/courses/:slug' }]);
    expect(claimPluginPage('/courses/:id', 'table-test')).toMatch(/already|developer/i);
    expect(claimPluginPage('/courses', 'table-test')).toBeNull();
  });
});
