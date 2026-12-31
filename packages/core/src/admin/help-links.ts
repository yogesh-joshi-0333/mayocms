/**
 * Admin route → docs page (P5). One map; tests/unit/help-links.test.ts checks that every admin screen has an entry
 * and that every page exists in docs/site/src/content/docs/.
 */
export const DEFAULT_DOCS_BASE = 'https://mayo.devyogesh.com/docs/';

/** Values are docs paths under /docs/, without leading or trailing slash. */
export const HELP_PAGES: Record<string, string> = {
  '/admin': 'basics/admin',
  '/admin/settings': 'basics/admin',
  '/admin/users': 'basics/users-and-roles',
  '/admin/audit': 'basics/security',
  '/admin/account': 'basics/security',
  '/admin/media': 'basics/admin',
  '/admin/forms': 'basics/admin',
  '/admin/plugins': 'plugins',
  '/admin/themes': 'themes',
  '/admin/taxonomies/category': 'basics/admin',
  '/admin/taxonomies/post_tag': 'basics/admin',
  '/admin/payments': 'guides/payments',
  '/admin/comments': 'basics/admin',
  '/admin/theme-builder': 'themes/visual-editor',
  '/admin/customise': 'themes/visual-editor',
  '/admin/menus': 'basics/admin',
  '/admin/webhooks': 'reference/rest-api',
  '/admin/redirects': 'basics/admin',
  '/admin/routes': 'develop/no-code-routes',
  '/admin/marketplace': 'reference/marketplace',
  '/admin/ai/proposals': 'ai',
  '/admin/ai/assistant': 'ai',
  '/admin/ai/settings': 'ai',
  '/admin/tools': 'guides/backups',
  '/admin/updates': 'deploy',
  '/admin/schema': 'develop/models',
  '/admin/models': 'develop/models',
  '/admin/widgets': 'basics/admin',
};

/**
 * The help address for an admin path, or null when the link must be hidden.
 * `helpUrl` setting: '' = the Mayo docs, 'off' = hidden (white-label), an https address = the agency's own docs base.
 */
export function helpUrlFor(path: string, helpUrl: string | undefined): string | null {
  const setting = (helpUrl ?? '').trim();
  if (setting.toLowerCase() === 'off') return null;
  const key = path.startsWith('/admin/content/') ? '/admin' : path.startsWith('/admin/data/') ? '/admin/models' : path;
  const page = HELP_PAGES[key];
  if (!page) return null;
  const base = /^https:\/\//i.test(setting) ? (setting.endsWith('/') ? setting : `${setting}/`) : DEFAULT_DOCS_BASE;
  return `${base}${page}/`;
}
