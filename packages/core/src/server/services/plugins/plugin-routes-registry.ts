/**
 * @module services/plugins/plugin-routes-registry.ts
 * @description Which plugins have REST routes mounted at /api/v1/<slug>. Kept on globalThis, because the
 * Astro SSR bundle (which renders `pluginForm` blocks) can load its own copy of this module.
 */

/** First path segments of the core routers in routes/api.ts: they answer before any plugin route. */
export const CORE_API_PREFIXES: ReadonlySet<string> = new Set([
  'setup', 'auth', 'settings', 'users', 'schema', 'routes', 'plugins', 'themes', 'content', 'models', 'taxonomies',
  'comments', 'menus', 'customizer', 'redirects', 'tools', 'webhooks', 'payments', 'search', 'mcp', 'ai', 'media',
  'design', 'marketplace', 'forms', 'downloads', 'audit', 'notifications', 'widgets', 'embed', 'editor-patterns', 'content-views',
  // Also served by the core, outside routes/api.ts: GET /health, POST /jobs/run, GET /openapi.json.
  'health', 'jobs', 'openapi',
]);

const GLOBAL_KEY = '__mayo_plugin_routes__';
const g = globalThis as unknown as Record<string, Set<string> | undefined>;
const mounted: Set<string> = g[GLOBAL_KEY] instanceof Set ? g[GLOBAL_KEY] : (g[GLOBAL_KEY] = new Set<string>());

const PLUGIN_SLUG = /^[a-z0-9-]{1,128}$/;

export function notePluginRoutes(slug: string): void {
  if (typeof slug === 'string' && PLUGIN_SLUG.test(slug)) mounted.add(slug);
}

export function forgetPluginRoutes(slug: string): void {
  mounted.delete(slug);
}

/** True when /api/v1/<slug>/... reaches this plugin's own routes. */
export function isPluginRouteTarget(slug: string): boolean {
  return typeof slug === 'string' && PLUGIN_SLUG.test(slug) && mounted.has(slug) && !CORE_API_PREFIXES.has(slug);
}
