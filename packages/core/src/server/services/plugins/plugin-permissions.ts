/**
 * @module services/plugins/plugin-permissions.ts
 * @description Plugin capability catalogue, manifest validator, and plain-English descriptions.
 */

import { isSecretSettingKey } from '../shared/secret-settings.js';

/** Every permission without a parameter. plugin-api.ts MayoPermission must list the same set (#136 drift test). */
export const PLUGIN_EXACT_PERMISSIONS: ReadonlyArray<string> = [

  'posts:read',
  'posts:read:all',
  'posts:write',
  'terms:read',
  'terms:write',
  'users:read',
  'options:own',
  'storage',
  'models:own',
  'users:roles:own',
  'rest:register',
  'admin:page',
  'site:render',
  'site:data',
  'shortcodes',
  'site:pages',
  'site:session',
  'schedules',
  'mail:send',
  'admin:notices',
  'cli:commands',
  'payments:checkout',
  'payments:refund',
  'payments:gateway',
  'files:private',
  'secrets:read',
  'content:types',
  'routes:action',
  'members:read',
  'members:grant',
];

/** Prefixes of patterned permissions (`hooks:save_post`, `services:shop/orders`, …). */
export const PLUGIN_PERMISSION_PATTERNS: ReadonlyArray<string> = ['hooks:', 'services:', 'options:read:', 'http:fetch:'];

const EXACT_PERMISSIONS = new Set(PLUGIN_EXACT_PERMISSIONS);

export function isValidPluginPermission(perm: string): boolean {
  if (EXACT_PERMISSIONS.has(perm)) return true;

  if (perm.startsWith('hooks:')) {
    const hookName = perm.slice('hooks:'.length);
    if (!hookName || hookName === '*') return false;
    // Core hooks (`save_post`), or another plugin's hook (`<plugin-slug>/<name>`, Hooks v2).
    return /^[a-z0-9_]+$/.test(hookName) || /^[a-z0-9-]+\/[a-z0-9_]+(?:[._-][a-z0-9_]+)*$/.test(hookName);
  }

  // A service of another plugin (`services:<plugin-slug>/<name>`).
  if (perm.startsWith('services:')) return /^[a-z0-9-]+\/[a-z][a-z0-9_-]{0,31}$/.test(perm.slice('services:'.length));

  if (perm.startsWith('options:read:')) {
    const optName = perm.slice('options:read:'.length);
    // Secrets (preview signing key, passwords, API keys) and other plugins' settings and data are never readable.
    return /^[a-z0-9_.-]+$/.test(optName) && !isSecretSettingKey(optName);
  }

  if (perm.startsWith('http:fetch:')) {
    const host = perm.slice('http:fetch:'.length);
    if (!host || host.includes('*')) return false;
    return /^[a-z0-9.-]+(?::\d+)?$/i.test(host);
  }

  return false;
}

export function validateManifestPermissions(permissions: string[]): {
  valid: boolean;
  invalid: string[];
} {
  const invalid = permissions.filter((p) => !isValidPluginPermission(p));
  return { valid: invalid.length === 0, invalid };
}

export function permissionSetsMatch(granted: string[], declared: string[]): boolean {
  const gSet = new Set(granted);
  const dSet = new Set(declared);
  if (gSet.size !== dSet.size) return false;
  for (const item of dSet) {
    if (!gSet.has(item)) return false;
  }
  return true;
}

export function describePermissionPlainEnglish(perm: string): string {
  if (perm.startsWith('hooks:')) {
    const hook = perm.slice(6);
    if (hook === 'privacy_erase' || hook === 'privacy_export_data') return 'Be told a person\'s email address when their data is exported or erased, so the plugin can hand over or delete what it holds (personal data)';
    if (hook === 'form_submitted') return 'Receive every form submission, including what visitors typed (personal data)';
    if (hook === 'wp_login_failed') return 'Be told about failed sign-ins (with the IP address)';
    if (hook === 'user_register') return 'Be told about every new user, including their email address (personal data)';
    if (hook === 'wp_login') return 'Be told about every successful sign-in, including who signed in and from which IP address (personal data)';
    if (hook === 'consent_changed') return 'Be told when a visitor accepts, declines or resets cookie consent (the choice only, no identity)';
    if (hook === 'page_view') return 'Be told which public page a visitor opened and which site linked to it (no IP address or cookie)';
    if (hook === 'sitemap_urls') return 'Add its own pages (for example products) to the sitemap search engines read';
    if (hook.includes('/')) return `Listen to the "${hook.split('/')[1]}" hook of the plugin "${hook.split('/')[0]}"`;
    return `Listen to or filter the "${hook}" lifecycle hook`;
  }
  if (perm.startsWith('services:')) {
    const [owner, service] = perm.slice(9).split('/');
    return `Use "${service}" of the plugin "${owner}", which can show or change that plugin's data`;
  }
  if (perm === 'posts:read') return 'Read published posts and pages';
  if (perm === 'posts:read:all') return 'Read all posts and pages including drafts and private content';
  if (perm === 'posts:write') return 'Create, update, and delete posts and pages';
  if (perm === 'terms:read') return 'Read categories and tags (reserved: gives no access yet)';
  if (perm === 'terms:write') return 'Create and modify categories and tags (reserved: gives no access yet)';
  if (perm === 'users:read') return 'Read basic user profiles (never emails or passwords) (reserved: gives no access yet)';
  if (perm === 'options:own') return 'Read and write settings scoped to this plugin';
  if (perm.startsWith('options:read:')) return `Read core site option "${perm.slice(13)}"`;
  if (perm === 'storage') return 'Store plugin key/value data (up to 1 MB)';
  if (perm === 'users:roles:own') return "Move users between Subscriber and this plugin's own roles (never any other role)";
  if (perm === 'models:own') return 'Create its own database tables (listed in plugin.json) and read and write their records';
  if (perm === 'rest:register') return 'Register custom REST API routes under its plugin prefix';
  if (perm.startsWith('http:fetch:')) return `Make outbound HTTPS requests to "${perm.slice(11)}"`;
  if (perm === 'admin:page') return 'Add a custom admin page';
  if (perm === 'members:read') return 'Check which membership levels a user has (for example to unlock a course)';
  if (perm === 'members:grant') return 'Give membership levels to users and take back the ones it gave (for example after a payment)';
  if (perm === 'routes:action') return 'Provide actions that admin-defined public routes (Admin → Routes) can run; HTML output is sanitised';
  if (perm === 'schedules') return 'Run its own tasks on a schedule (every 5 minutes or longer) while it is active';
  if (perm === 'mail:send') return 'Send emails (plain text or safe HTML) to any address through your site (max 50 per hour)';
  if (perm === 'content:types') return 'Add its own post types, custom fields and taxonomies (listed below)';
  if (perm === 'payments:checkout') return 'Take payments through your Stripe account (hosted Stripe checkout; the plugin never sees card details) and read its own orders';
  if (perm === 'secrets:read') return 'Read its own stored secrets (API keys and passwords you typed in its settings) inside its code';
  if (perm === 'files:private') return 'Keep private files outside the public uploads folder and give visitors short-lived download links to them';
  if (perm === 'payments:refund') return 'Refund its own orders and cancel its own subscriptions';
  if (perm === 'payments:gateway') return 'Be a payment gateway other plugins can take payments through (its own provider account and webhooks), and send buyers to its own payment page';
  if (perm === 'cli:commands') return 'Provide commands the site owner can run with "mayo plugin:run"';
  if (perm === 'admin:notices') return 'Show short text notices at the top of the admin';
  if (perm === 'site:session') return 'Recognise a returning visitor with a cookie, for example to keep a shopping cart';
  if (perm === 'site:pages') return 'Add its own public pages (like /cart) shown inside your theme; the HTML is always sanitised';
  if (perm === 'shortcodes') return 'Provide shortcodes like [name] that editors put in posts; the output is always sanitised';
  if (perm === 'site:data') return 'Share read-only data and HTML parts (like a product grid) that your theme can show; parts are always sanitised';
  if (perm === 'site:render') return 'Add content to public pages (meta tags, page start/end, after posts); always sanitised';
  return perm;
}
