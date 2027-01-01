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
  'content-views',
  'customizer',
  'design',
  'downloads',
  'editor-patterns',
  'embed',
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
  'widgets',
]);

/** A message naming the problem when `slug` is reserved for the core, else null. */
export function reservedPluginSlugMessage(slug: string): string | null {
  // Fail closed on a damaged manifest value, and compare the slug the way a
  // router would read it: padding, capitals and full-width letters must not
  // disguise a core segment (" Auth ", "ａｕｔｈ") as a different plugin.
  if (typeof slug !== 'string') return 'Plugin slug is reserved because it is not a readable slug. Choose another slug.';
  const normalized = slug.normalize('NFKC').trim().toLowerCase();
  return RESERVED_PLUGIN_SLUGS.has(normalized)
    ? `Plugin slug "${normalized}" is reserved because the core API already uses /api/v1/${normalized}. Choose another slug.`
    : null;
}
