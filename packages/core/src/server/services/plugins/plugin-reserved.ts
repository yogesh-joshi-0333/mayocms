/**
 * @module services/plugins/plugin-reserved.ts
 * @description Plugin slugs that a third-party plugin may not use. A plugin's API is mounted at `/api/v1/<slug>`
 * after the core routes, so a plugin named after a core path would answer requests the core does not handle in
 * that path (for example `/api/v1/auth/<unknown>`). The list is checked against the route files by a test.
 */

export const RESERVED_PLUGIN_SLUGS: ReadonlySet<string> = new Set([
  'ai',
  'audit',
  'auth',
  'comments',
  'content',
  'customizer',
  'design',
  'downloads',
  'forms',
  'health',
  'jobs',
  'marketplace',
  'mcp',
  'media',
  'menus',
  'notifications',
  'models',
  'openapi',
  'payments',
  'plugins',
  'redirects',
  'routes',
  'schema',
  'search',
  'settings',
  'setup',
  'taxonomies',
  'themes',
  'tools',
  'users',
  'webhooks',
]);

/** A message naming the problem when `slug` is reserved for the core, else null. */
export function reservedPluginSlugMessage(slug: string): string | null {
  return RESERVED_PLUGIN_SLUGS.has(slug)
    ? `Plugin slug "${slug}" is reserved because the core API already uses /api/v1/${slug}. Choose another slug.`
    : null;
}
