import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';
import { CONSENT_SCRIPT_PATH } from '../../src/server/services/plugins/consent.js';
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
      // Date-archive params only match digits in app.ts, so probe them with a real period.
      const probe = route.path.replace(/\/\*.*$/, '/x').replace(/:page/g, '2').replace(/:year/g, '2026').replace(/:month/g, '12').replace(/:day/g, '31').replace(/:[A-Za-z_]+/g, 'x');
      expect(isReservedPath(probe), `${route.method} ${route.path}`).toBe(true);
    }
  });

  it('health, metrics, admin assets, well-known and favicons are reserved', () => {
    for (const path of ['/healthz', '/readyz', '/metrics', '/admin-assets/app.js', '/.well-known/security.txt', '/.well-known/api-catalog', '/favicon.svg', '/favicon.ico', '/sitemap-2.xml']) {
      expect(isReservedPath(path), path).toBe(true);
    }
    expect(isReservedPath('/health-tips')).toBe(false);
    expect(isReservedPath('/sitemap-guide')).toBe(false);
    // Only the exact paths core serves are reserved: a site may answer the
    // other well-known addresses (app links) and look-alike pages itself.
    for (const path of ['/.well-known/assetlinks.json', '/.well-known/apple-app-site-association', '/healthz/extra', '/metrics/extra', '/robots.txt/extra', '/login-help', '/search-tips']) {
      expect(isReservedPath(path), path).toBe(false);
    }
  });
});

describe('route table covers what app.ts mounts (task 147)', () => {
  it('every literal app.ts mount is in CORE_ROUTES with its method', () => {
    // The snapshot below only guards CORE_ROUTES against itself; this reads
    // app.ts so a new top-level mount cannot ship missing from the table
    // (routes:list / shadow detection) or with the wrong method.
    const app = readFileSync(join(__dirname, '../../src/server/app.ts'), 'utf8');
    const mounts: Array<{ method: string; path: string }> = [];
    for (const m of app.matchAll(/app\.(get|post|put|patch|delete|all|use)\(\s*(\[[^\]]*\]|'[^']*')/g)) {
      for (const p of m[2]!.matchAll(/'([^']+)'/g)) {
        if (p[1]!.startsWith('/')) mounts.push({ method: m[1]!.toUpperCase(), path: p[1]! });
      }
    }
    // Mounted through a constant, not a literal.
    mounts.push({ method: 'GET', path: CONSENT_SCRIPT_PATH });
    expect(mounts.length).toBeGreaterThan(50);

    const covers = (core: { method: string; path: string }, mount: { method: string; path: string }): boolean => {
      // app.use mounts answer every method under their prefix.
      if (core.method !== 'ALL' && mount.method !== 'USE' && core.method !== mount.method) return false;
      if (core.path.endsWith('/*')) {
        const prefix = core.path.slice(0, -2);
        return mount.path === prefix || mount.path.startsWith(`${prefix}/`);
      }
      if (core.path === mount.path) return true;
      if (!core.path.includes(':')) return false;
      // Date/page params only match digits in app.ts (/sitemap-news.xml is
      // its own route, not /sitemap-:page.xml).
      const pattern = core.path
        .replace(/:[A-Za-z_]+/g, (param) => ([':page', ':year', ':month', ':day'].includes(param) ? '\\d+' : '[^/]+'))
        .replace(/\./g, '\\.');
      return new RegExp(`^${pattern}$`).test(mount.path);
    };
    const uncovered = mounts.filter((mount) => !CORE_ROUTES.some((core) => covers(core, mount)));
    expect(uncovered).toEqual([]);
  });
});

describe('core route serving order (middleware-order snapshot, task 148)', () => {
  it('core mounts stay in the order app.ts serves them', () => {
    // A deliberate reorder must update this snapshot and app.ts together:
    // /api/* and /wp-json/* before the theme catch-alls, admin assets before /admin/*.
    expect(CORE_ROUTES.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /csp-report',
      'GET /.well-known/security.txt',
      'GET /.well-known/change-password',
      'GET /.well-known/gpc.json',
      'GET /.well-known/api-catalog',
      'GET /.well-known/passkey-endpoints',
      'GET /.well-known/host-meta',
      'GET /.well-known/host-meta.json',
      'ALL /.well-known/openid-configuration',
      'ALL /.well-known/oauth-authorization-server',
      'GET /.well-known/oauth-authorization-server/*',
      'ALL /.well-known/oauth-protected-resource',
      'GET /.well-known/oauth-protected-resource/*',
      'ALL /.well-known/caldav',
      'ALL /.well-known/carddav',
      'ALL /.well-known/jmap',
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
      'GET /opensearch.xml',
      'GET /manifest.webmanifest',
      'GET /humans.txt',
      'GET /sitemap.xsl',
      'GET /oembed',
      'GET /browserconfig.xml',
      'ALL /api/*',
      'ALL /wp-json/*',
      'GET /comments/feed.xml',
      'GET /comments/feed.atom',
      'GET /comments/feed.json',
      'GET /:type/:slug/comments/feed.xml',
      'GET /:slug/comments/feed.xml',
      'GET /.well-known/nodeinfo',
      'GET /nodeinfo/2.1',
      'GET /.well-known/webfinger',
      'GET /feed.xml',
      'GET /feed.atom',
      'GET /feed.json',
      'GET /feed',
      'GET /category/:slug/feed.xml',
      'GET /category/:slug/feed.atom',
      'GET /category/:slug/feed.json',
      'GET /tag/:slug/feed.xml',
      'GET /tag/:slug/feed.atom',
      'GET /tag/:slug/feed.json',
      'GET /author/:slug/feed.xml',
      'GET /author/:slug/feed.atom',
      'GET /author/:slug/feed.json',
      'GET /:year/feed.xml',
      'GET /:year/feed.atom',
      'GET /:year/feed.json',
      'GET /:year/:month/feed.xml',
      'GET /:year/:month/feed.atom',
      'GET /:year/:month/feed.json',
      'GET /:year/:month/:day/feed.xml',
      'GET /:year/:month/:day/feed.atom',
      'GET /:year/:month/:day/feed.json',
      'GET /search/feed.xml',
      'GET /search/feed.atom',
      'GET /search/feed.json',
      'GET /author/:username.vcf',
      'ALL /index.php',
      'ALL /wp-rss.php',
      'ALL /wp-rss2.php',
      'ALL /wp-feed.php',
      'ALL /wp-rdf.php',
      'ALL /wp-atom.php',
      'ALL /wp-links-opml.php',
      'ALL /wp-signup.php',
      'ALL /wp-activate.php',
      'ALL /wp-cron.php',
      'ALL /wp-trackback.php',
      'ALL /wp-mail.php',
      'ALL /wp-comments-post.php',
      'ALL /wp-content/uploads/*',
      'ALL /rsd.xml',
      'ALL /wlwmanifest.xml',
      'ALL /wp-includes/wlwmanifest.xml',
      'GET /llms.txt',
      'GET /llms-full.txt',
      'GET /sitemap-news.xml',
      'GET /robots.txt',
      'GET /.well-known/tdmrep.json',
      'GET /wp-sitemap.xml',
      'GET /sitemap_index.xml',
      'GET /sitemap-index.xml',
      'GET /sitemap.xml',
      'GET /sitemap-:page.xml',
      'GET /sitemap.xml.gz',
      'GET /sitemap-:page.xml.gz',
      'GET /opml.xml',
      'GET /speculation-rules.json',
      'GET /:slug.md',
      'GET /:type/:slug.md',
      'GET /ai.txt',
      'GET /mayo-consent.js',
      'GET /mayo-service-worker.js',
      'GET /mayo-sw-register.js',
      'GET /offline',
      'GET /apple-touch-icon.png',
      'GET /apple-touch-icon-precomposed.png',
      'ALL /wp-login.php',
      'ALL /wp-admin/*',
      'ALL /xmlrpc.php',
      'GET /sitemap.txt',
      'GET /sitemap-:page.txt',
      'ALL /admin/*',
      'ALL /_astro/*',
      'ALL /theme-assets/*',
      'GET /login',
      'GET /register',
      'GET /account',
      'GET /search',
      'GET /__preview',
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
