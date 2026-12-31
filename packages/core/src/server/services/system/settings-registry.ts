/**
 * @module services/system/settings-registry.ts
 * @description The one typed catalogue of Mayo settings (task 157, SET-CAT-001): site settings
 * (`site_settings`, edited under Admin → Settings), server settings (environment-backed, edited by a
 * Super Admin, see server-settings.ts) and plugin settings (declared in a plugin manifest).
 * Every entry carries the same 13 attributes. `docs/configuration.md` and
 * `docs/settings.schema.json` are generated from this file (`npm run settings:catalogue` in
 * packages/core); a unit test fails when they drift or a setting is used but not registered here.
 */

import { EnvSchema } from '../../config/env.js';
import { SERVER_SETTING_GROUPS } from './server-settings.js';

export type SettingScope = 'site' | 'server' | 'plugin';
export type SettingType = 'text' | 'number' | 'boolean' | 'select' | 'secret' | 'color' | 'url' | 'email';

export interface SettingEntry {
  /** Storage key: `site_settings` key, environment variable name, or `plugin_<slug>_<key>`. */
  key: string;
  label: string;
  description: string;
  type: SettingType;
  /** Value used when nothing is saved; `null` for secrets (never a real default). */
  default: string | number | boolean | null;
  /** Admin group/tab id, e.g. `general`, `reading`, `email`, `storage`. */
  group: string;
  scope: SettingScope;
  /** Secret values are encrypted at rest and never returned by any API or export. */
  secret: boolean;
  /** True when a change only takes effect after Mayo restarts (config-file / environment only). */
  restartRequired: boolean;
  /** Mayo version that introduced the setting. */
  since: string;
  /** Version that deprecated it, or null. */
  deprecated: string | null;
  /** True when signed-out visitors may see the value (it is on the public site anyway). */
  public: boolean;
  /** Where the saved value lives. */
  store: 'site_settings' | 'server_settings' | 'environment' | 'mayo.config';
  /** Field name in `/api/v1/settings` (site scope only). */
  apiField?: string;
  options?: string[];
}

const site = (
  key: string,
  apiField: string,
  label: string,
  description: string,
  type: SettingType,
  def: string | number | boolean,
  group: string,
  isPublic = true
): SettingEntry => ({
  key, apiField, label, description, type, default: def, group,
  scope: 'site', secret: false, restartRequired: false, since: '0.1.0', deprecated: null,
  public: isPublic, store: 'site_settings',
});

/** Site settings, in admin order. Defaults match GET /api/v1/settings. */
export const SITE_SETTING_ENTRIES: SettingEntry[] = [
  site('site_title', 'siteTitle', 'Site Title', 'The name of the site, shown in the header, feeds and search results.', 'text', 'mayo', 'general'),
  site('site_tagline', 'siteTagline', 'Tagline', 'A short line under the site title.', 'text', '', 'general'),
  site('brand_name', 'brandName', 'White-Label Brand Name', 'The brand name shown in the admin instead of Mayo.', 'text', 'mayo', 'general'),
  site('primary_color', 'primaryColor', 'Site colour', 'Accent colour of the public website, as a hex colour.', 'color', '#2563eb', 'general'),
  site('admin_color', 'adminColor', 'Admin colour', 'Colour of the main buttons in the admin; two hex colours joined by a comma make a gradient.', 'color', '#111113', 'general'),
  site('logo_url', 'logoUrl', 'Site Logo', 'Address of the site logo picture, or empty for none.', 'url', '', 'general'),
  site('favicon_url', 'faviconUrl', 'Favicon', 'Address of the favicon, or empty for the default.', 'url', '', 'general'),
  site('footer_text', 'footerText', 'Footer Text', 'Plain text that replaces the default footer copyright line.', 'text', '', 'general'),
  site('help_url', 'helpUrl', 'Help links', 'Empty for the Mayo docs, "off" to hide help links, or an https address of your own docs.', 'url', '', 'general'),
  site('font_family', 'fontFamily', 'Public Theme Font', 'Font family key the public theme uses.', 'select', 'system', 'general'),
  site('registration_open', 'registrationOpen', 'Allow anyone to register', 'Lets visitors register as a Subscriber on the public /register page.', 'boolean', false, 'general'),
  site('posts_per_page', 'postsPerPage', 'Blog pages show at most', 'How many posts a blog listing page shows (1 to 100).', 'number', 10, 'reading'),
  site('require_alt_text', 'requireAltText', 'Require a description for every image before publishing', 'On: the editor blocks publishing until each image is described or marked decorative. Off: it warns only.', 'boolean', false, 'reading'),
  site('default_category_id', 'defaultCategoryId', 'Default post category', 'Category a new post gets when none is chosen. Empty means the seeded Uncategorized category. The default category cannot be deleted.', 'text', '', 'reading'),
  site('blog_public', 'blogPublic', 'Allow search engines to index this site', 'Off asks search engines not to index the site and hides it from sitemaps and feeds.', 'boolean', true, 'reading'),
  site('comments_enabled', 'commentsEnabled', 'Allow comments on new posts', 'Whether new posts accept comments by default.', 'boolean', true, 'discussion'),
  site('comment_moderation', 'commentModeration', 'Comment must be manually approved', 'Holds every comment until an editor approves it.', 'boolean', true, 'discussion', false),
  site('revisions_per_post', 'revisionsPerPost', 'Revisions kept per post', 'How many old versions of each post are kept (0 keeps none, at most 500).', 'number', 50, 'writing', false),
  site('ai_crawlers_allowed', 'aiCrawlersAllowed', 'Allow AI crawlers to read the public site', 'Off adds stay-out rules for AI crawlers (GPTBot, ClaudeBot and similar) to robots.txt; a request well-behaved crawlers obey, not a lock.', 'boolean', true, 'privacy', false),
  site('ai_crawlers_blocked', 'aiCrawlersBlocked', 'AI crawlers blocked one by one', 'Names of AI crawlers (for example GPTBot) that get stay-out rules in robots.txt even when AI crawlers are allowed in general.', 'text', '', 'privacy', false),
  site('comment_ip_retention_days', 'commentIpRetentionDays', 'Clear comment IP addresses after (days)', 'Comment IP addresses older than this many days are cleared by a daily sweep; the comment itself stays. 0 keeps them forever (at most 3650).', 'number', 0, 'privacy', false),
  site('comment_spam_retention_days', 'commentSpamRetentionDays', 'Delete spam and trash comments after (days)', 'Spam and trashed comments older than this many days are deleted by a daily sweep; 0 keeps them forever (at most 3650).', 'number', 0, 'privacy', false),
  site('form_submission_retention_days', 'formSubmissionRetentionDays', 'Delete form submissions after (days)', 'Form submissions older than this many days are deleted by a daily sweep; 0 keeps them forever (at most 3650).', 'number', 0, 'privacy', false),
  site('media_quota_mb', 'mediaQuotaMb', 'Media library size limit (MB)', 'Uploads that would take the media library over this size are refused. 0 (default) means no limit. Trashed files count until they are purged.', 'number', 0, 'writing', false),
  site('trash_retention_days', 'trashRetentionDays', 'Trash kept for (days)', 'How many days trashed content and media files are kept before the daily purge deletes them for good: 7, 30 (default), 90, or 0 to keep trash forever.', 'number', 30, 'writing', false),
  site('embeds_click_to_load', 'embedsClickToLoad', 'Load embeds only after a click', 'On (default): videos and maps in posts show a placeholder and load from the provider only when a visitor clicks, so no third-party request happens before that. A post or page can override this. Off loads embeds straight away.', 'boolean', true, 'privacy'),
  site('webhook_auto_disable_after', 'webhookAutoDisableAfter', 'Turn a webhook off after failed deliveries', 'After this many deliveries in a row have used up every retry, the webhook is turned off and admins get a notice: 5, 10 (default), 20, or 0 to never turn it off automatically.', 'number', 10, 'integrations', false),
  site('job_worker_concurrency', 'jobWorkerConcurrency', 'Background jobs at once', 'How many background jobs the worker runs at the same time: 1 (default), 2, 3, 4, 6 or 8. Higher helps a busy queue on a strong server; 1 is safest on a small one.', 'number', 1, 'writing', false),
  site('job_stale_minutes', 'jobStaleMinutes', 'Stuck job handed back after (minutes)', 'A job still marked running after this many minutes counts as cut off (the server stopped mid-run) and is handed back to the queue: 5, 15 (default), 30 or 60.', 'number', 15, 'writing', false),
  site('job_default_max_attempts', 'jobDefaultMaxAttempts', 'Background job tries', 'How many tries a new background job gets before it gives up, when the part of Mayo that queued it does not set its own number: 1, 3 (default), 5 or 10.', 'number', 3, 'writing', false),
  site('job_retry_backoff_cap_seconds', 'jobRetryBackoffCapSeconds', 'Longest wait between job tries (seconds)', 'The wait between background-job tries doubles each time up to this cap: 30, 60 (default), 300 or 900 seconds. A job type with its own retry policy in code keeps that policy.', 'number', 60, 'writing', false),
  site('job_dead_notice_hours', 'jobDeadNoticeHours', 'Mail admins when a job gives up', 'At most one mail per job type in this many hours when a background job runs out of tries: 1 (default), 6, 24, or 0 to never mail.', 'number', 1, 'writing', false),
  site('settings_history_keep', 'settingsHistoryKeep', 'Settings history kept (entries)', 'How many settings import, reset and revert entries are kept for undo: 5, 20 (default), 50 or 100. Lowering it drops the oldest entries at once.', 'number', 20, 'writing', false),
  site('ai_monthly_budget_tokens', 'aiMonthlyBudgetTokens', 'Monthly AI budget (tokens)', 'Cap on the built-in AI assistant tokens per calendar month. 0 (default) means no cap. When set, the assistant warns at 80% and stops at 100% until next month.', 'number', 0, 'ai', false),
  site('sitemap_excluded_post_types', 'sitemapExcludedPostTypes', 'Post types left out of the sitemap', 'Comma-separated post type slugs (for example product, event) whose published posts are not listed in sitemap.xml. Empty (default) lists every public post type.', 'text', '', 'reading', false),
  site('jobs_oldest_pending_alert_minutes', 'jobsOldestPendingAlertMinutes', 'Warn when a background job waits longer than (minutes)', 'The background-jobs card warns when the oldest waiting job has waited longer than this many minutes (default 60). 0 turns the warning off.', 'number', 60, 'general', false),
  site('public_cache_s_maxage', 'publicCacheSMaxAge', 'Public pages may be kept by a shared cache for (seconds)', 'How long a CDN or other shared cache may keep a public page before asking Mayo again: 600 (default, ten minutes), 0 to never share-cache, at most 86400 (one day). Signed-in and preview pages are never share-cached.', 'number', 600, 'reading', false),
  site('page_cache_max_entries', 'pageCacheMaxEntries', 'Pages kept in the page cache', 'How many public pages Mayo keeps ready in memory so visitors get them at once: 10 to 5000, or 0 to turn the page cache off. Applies at once, no restart.', 'number', 200, 'performance', false),
  site('page_cache_ttl_minutes', 'pageCacheTtlMinutes', 'Cached pages stay fresh for (minutes)', 'How long a cached page may be served before Mayo renders it again (1 to 1440 minutes). Changes to posts and settings clear the cache straight away either way.', 'number', 10, 'performance', false),
  site('backup_interval_hours', 'backupIntervalHours', 'Scheduled backup every (hours)', 'How often Mayo makes a backup by itself: every 6, 12, 24 (default), 72 or 168 hours, or 0 to turn scheduled backups off. Applies without a restart.', 'number', 24, 'backups', false),
  site('backup_retention_count', 'backupRetentionCount', 'Backups kept', 'When a new backup is made, older backups beyond this many are deleted (3 to 100, default 10). Backups an update rollback needs are always kept.', 'number', 10, 'backups', false),
  site('job_history_retention_days', 'jobHistoryRetentionDays', 'Finished jobs kept for (days)', 'How many days finished background jobs stay in Admin → Tools as history before the hourly clean-up deletes them: 7 (default), 30, 90, 180, or 0 to keep them forever. Failed and given-up jobs are never deleted by this.', 'number', 7, 'writing', false),
  site('backup_age_alert_days', 'backupAgeAlertDays', 'Warn when the newest backup is older than (days)', 'Site Health warns when no backup has been made for this many days: 1, 3, 7 (default), 14, 30, or 0 to never warn about backup age. Having no backup at all still warns.', 'number', 7, 'writing', false),
  site('timezone', 'timezone', 'Timezone', 'IANA time zone name (for example Europe/Berlin or Asia/Kolkata) used for scheduling and dates.', 'text', 'UTC', 'datetime'),
  site('hidden_admin_menus', 'hiddenAdminMenus', 'Hidden admin menus', 'Admin menu names to hide for clients, comma separated (for example media, plugins). Dashboard, Settings and My account always stay. Hiding a menu does not change permissions.', 'text', '', 'general'),
  site('layout_locked_roles', 'layoutLockedRoles', 'Layout-locked roles', 'Role names, comma separated, that may change words and pictures in a page but not its layout (blocks cannot be added, removed, reordered or restyled). The super-admin is never locked.', 'text', '', 'general', false),
  site('date_format', 'dateFormat', 'Date Format', 'How dates are written on the site: YYYY MM DD, MMMM, D, HH:mm, h:mm A; [text] is kept.', 'text', 'YYYY-MM-DD', 'datetime'),
  site('audit_retention_days', 'auditRetentionDays', 'Audit log kept for (days)', 'Audit entries older than this many days are deleted by a daily sweep: 30, 90, 180, 365 (default), 730, or 0 to keep them forever. AUDIT_RETENTION_DAYS in the environment wins over this setting.', 'number', 365, 'privacy', false),
];

const envDefault = (key: string): string => String((EnvSchema.shape as Record<string, { parse: (v: unknown) => unknown }>)[key]?.parse(undefined) ?? '');

/** Server settings, derived from the admin groups so label/help can never drift from the screen. */
export const SERVER_SETTING_ENTRIES: SettingEntry[] = SERVER_SETTING_GROUPS.flatMap((group) =>
  group.fields.map((field): SettingEntry => ({
    key: field.key,
    label: field.label,
    description: field.help,
    type: field.type === 'secret' ? 'secret' : field.type === 'number' ? 'number' : field.type === 'select' ? 'select' : 'text',
    default: field.type === 'secret' ? null : envDefault(field.key),
    group: group.id,
    scope: 'server',
    secret: field.type === 'secret',
    restartRequired: false, // saved server settings apply at once through getEnvConfig()
    since: '0.1.0',
    deprecated: null,
    public: false,
    store: 'server_settings',
    ...(field.options ? { options: field.options.map((o) => o.value) } : {}),
  }))
);

/**
 * Settings that only exist in `mayo.config.*` / the environment and need a restart to change.
 * The restart banner (task 158) watches these keys in the config file.
 */
export const CONFIG_SETTING_ENTRIES: SettingEntry[] = (
  [
    ['port', 'Port', 'Where Mayo listens.', 'number', 4444],
    ['host', 'Host', 'Network address Mayo listens on.', 'text', '0.0.0.0'],
    ['siteUrl', 'Site address (config file)', 'Public address of the site, when set in mayo.config instead of the admin.', 'url', 'http://localhost:4444'],
    ['database.client', 'Database client', 'sqlite, postgres or mysql.', 'select', 'sqlite'],
    ['database.url', 'Database address', 'Connection address for PostgreSQL or MySQL; may hold a password, so it is never exported.', 'secret', null],
    ['database.path', 'Database file', 'SQLite file, relative to the site folder.', 'text', './data/mayo.db'],
    ['uploadsDir', 'Uploads folder', 'Folder for media kept on this server, relative to the site folder.', 'text', './uploads'],
    ['logLevel', 'Log level', 'fatal, error, warn, info, debug, trace or silent.', 'select', 'info'],
    ['mail.host', 'SMTP server (config file)', 'Mail server name; the password stays in the environment or the admin.', 'text', ''],
    ['mail.port', 'SMTP port (config file)', '587 for most providers, or 465.', 'number', 587],
    ['mail.user', 'SMTP username (config file)', 'Mail account user name, often the full email address.', 'text', ''],
    ['mail.from', 'Send from (config file)', 'Sender address people see.', 'email', 'noreply@yourdomain.com'],
    ['storage.provider', 'Keep uploads (config file)', 'local, s3 or vercel-blob.', 'select', 'local'],
    ['storage.endpoint', 'Storage endpoint (config file)', 'Address of the S3-compatible storage service, without the bucket name.', 'url', ''],
    ['storage.region', 'Storage region (config file)', 'For example eu-central-1; some services use "auto".', 'text', 'us-east-1'],
    ['storage.bucket', 'Media bucket (config file)', 'Publicly readable bucket for uploaded files.', 'text', ''],
    ['storage.accessKeyId', 'Storage access key ID (config file)', 'Key id for the storage service; the secret key stays in the environment or the admin.', 'text', ''],
    ['storage.publicUrl', 'Public file address (config file)', 'CDN or other address files are served from, when set.', 'url', ''],
    ['storage.backupBucket', 'Backup bucket (config file)', 'Private bucket that also gets each scheduled backup.', 'text', ''],
    ['storage.backupPrefix', 'Backup folder (config file)', 'Folder inside the backup bucket.', 'text', 'mayo-backups/'],
  ] as const
).map(([key, label, description, type, def]): SettingEntry => ({
  key, label, description, type: type as SettingType, default: def, group: 'config',
  scope: 'server', secret: type === 'secret', restartRequired: true, since: '0.1.0',
  deprecated: null, public: false, store: 'mayo.config',
}));

/** The full built-in catalogue. Plugin settings are added per installed plugin, below. */
export function settingsCatalogue(): SettingEntry[] {
  return [...SITE_SETTING_ENTRIES, ...SERVER_SETTING_ENTRIES, ...CONFIG_SETTING_ENTRIES];
}

export interface PluginSettingFieldLike {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'password';
  options?: string[];
  default?: string | number | boolean;
}

/** Registry entries for one plugin's manifest `settings[]` (stored as `plugin_<slug>_<key>`). */
export function pluginSettingEntries(slug: string, fields: PluginSettingFieldLike[]): SettingEntry[] {
  return fields.map((field): SettingEntry => ({
    key: `plugin_${slug}_${field.key}`,
    label: field.label,
    description: `Setting "${field.label}" of the ${slug} plugin, declared in its manifest.`,
    type: field.type === 'password' ? 'secret' : field.type === 'textarea' ? 'text' : field.type,
    default: field.type === 'password' ? null : (field.default ?? null),
    group: `plugin:${slug}`,
    scope: 'plugin',
    secret: field.type === 'password',
    restartRequired: false,
    since: '0.1.0',
    deprecated: null,
    public: false,
    store: 'site_settings',
    ...(field.options ? { options: field.options } : {}),
  }));
}

const cell = (value: string | number | boolean | null): string =>
  value === null ? '—' : String(value).replace(/\|/g, '\\|') || '(empty)';

/** Generated `docs/configuration.md`. Deterministic: the drift test compares it byte for byte. */
export function renderSettingsCatalogueMarkdown(): string {
  const lines = [
    '# Settings catalogue',
    '',
    'Generated from `packages/core/src/server/services/system/settings-registry.ts` by',
    '`npm run settings:catalogue` (in `packages/core`). Do not edit by hand: a test fails when',
    'this page and the registry disagree. Secret settings are listed by name only; no value of a',
    'secret is ever shown here, in the admin, or in a settings export.',
    '',
    'Plugin settings are declared in each plugin manifest (`settings[]`) and stored as',
    '`plugin_<slug>_<key>`; password-type plugin settings are secrets.',
    '',
  ];
  for (const [scope, title] of [['site', 'Site settings'], ['server', 'Server settings (Super Admin)']] as const) {
    lines.push(`## ${title}`, '');
    lines.push('| Key | Label | Group | Type | Default | Secret | Restart needed | Since | Description |');
    lines.push('|---|---|---|---|---|---|---|---|---|');
    for (const e of settingsCatalogue().filter((x) => x.scope === scope)) {
      lines.push(`| \`${e.key}\` | ${cell(e.label)} | ${e.group} | ${e.type} | ${cell(e.default)} | ${e.secret ? 'yes' : 'no'} | ${e.restartRequired ? 'yes' : 'no'} | ${e.since} | ${cell(e.description)} |`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

/** JSON Schema for a settings export file (`docs/settings.schema.json`, generated). */
export function settingsJsonSchema(): Record<string, unknown> {
  const siteProps: Record<string, unknown> = {};
  for (const e of SITE_SETTING_ENTRIES) {
    siteProps[e.apiField!] = {
      description: e.description,
      type: e.type === 'number' ? 'number' : e.type === 'boolean' ? 'boolean' : 'string',
      default: e.default,
    };
  }
  const serverProps: Record<string, unknown> = {};
  for (const e of SERVER_SETTING_ENTRIES.filter((x) => !x.secret)) {
    serverProps[e.key] = { description: e.description, type: 'string', default: e.default };
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://mayo.devyogesh.com/schemas/settings.schema.json',
    title: 'Mayo settings export',
    description: 'Written by Admin → Settings → Export & history and by `mayo config:export`. Secrets are never included; importing leaves saved secrets untouched.',
    type: 'object',
    additionalProperties: false,
    required: ['version', 'site', 'server'],
    properties: {
      version: { const: 1 },
      exportedAt: { type: 'string', format: 'date-time' },
      site: { type: 'object', additionalProperties: false, properties: siteProps },
      server: { type: 'object', additionalProperties: false, properties: serverProps },
    },
  };
}
