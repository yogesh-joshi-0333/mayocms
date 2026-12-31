# Settings catalogue

Generated from `packages/core/src/server/services/system/settings-registry.ts` by
`npm run settings:catalogue` (in `packages/core`). Do not edit by hand: a test fails when
this page and the registry disagree. Secret settings are listed by name only; no value of a
secret is ever shown here, in the admin, or in a settings export.

Plugin settings are declared in each plugin manifest (`settings[]`) and stored as
`plugin_<slug>_<key>`; password-type plugin settings are secrets.

## Site settings

| Key | Label | Group | Type | Default | Secret | Restart needed | Since | Description |
|---|---|---|---|---|---|---|---|---|
| `site_title` | Site Title | general | text | mayo | no | no | 0.1.0 | The name of the site, shown in the header, feeds and search results. |
| `site_tagline` | Tagline | general | text | (empty) | no | no | 0.1.0 | A short line under the site title. |
| `brand_name` | White-Label Brand Name | general | text | mayo | no | no | 0.1.0 | The brand name shown in the admin instead of Mayo. |
| `primary_color` | Site colour | general | color | #2563eb | no | no | 0.1.0 | Accent colour of the public website, as a hex colour. |
| `admin_color` | Admin colour | general | color | #111113 | no | no | 0.1.0 | Colour of the main buttons in the admin; two hex colours joined by a comma make a gradient. |
| `logo_url` | Site Logo | general | url | (empty) | no | no | 0.1.0 | Address of the site logo picture, or empty for none. |
| `favicon_url` | Favicon | general | url | (empty) | no | no | 0.1.0 | Address of the favicon, or empty for the default. |
| `footer_text` | Footer Text | general | text | (empty) | no | no | 0.1.0 | Plain text that replaces the default footer copyright line. |
| `help_url` | Help links | general | url | (empty) | no | no | 0.1.0 | Empty for the Mayo docs, "off" to hide help links, or an https address of your own docs. |
| `font_family` | Public Theme Font | general | select | system | no | no | 0.1.0 | Font family key the public theme uses. |
| `registration_open` | Allow anyone to register | general | boolean | false | no | no | 0.1.0 | Lets visitors register as a Subscriber on the public /register page. |
| `posts_per_page` | Blog pages show at most | reading | number | 10 | no | no | 0.1.0 | How many posts a blog listing page shows (1 to 100). |
| `require_alt_text` | Require a description for every image before publishing | reading | boolean | false | no | no | 0.1.0 | On: the editor blocks publishing until each image is described or marked decorative. Off: it warns only. |
| `default_category_id` | Default post category | reading | text | (empty) | no | no | 0.1.0 | Category a new post gets when none is chosen. Empty means the seeded Uncategorized category. The default category cannot be deleted. |
| `blog_public` | Allow search engines to index this site | reading | boolean | true | no | no | 0.1.0 | Off asks search engines not to index the site and hides it from sitemaps and feeds. |
| `comments_enabled` | Allow comments on new posts | discussion | boolean | true | no | no | 0.1.0 | Whether new posts accept comments by default. |
| `comment_moderation` | Comment must be manually approved | discussion | boolean | true | no | no | 0.1.0 | Holds every comment until an editor approves it. |
| `revisions_per_post` | Revisions kept per post | writing | number | 50 | no | no | 0.1.0 | How many old versions of each post are kept (0 keeps none, at most 500). |
| `ai_crawlers_allowed` | Allow AI crawlers to read the public site | privacy | boolean | true | no | no | 0.1.0 | Off adds stay-out rules for AI crawlers (GPTBot, ClaudeBot and similar) to robots.txt; a request well-behaved crawlers obey, not a lock. |
| `ai_crawlers_blocked` | AI crawlers blocked one by one | privacy | text | (empty) | no | no | 0.1.0 | Names of AI crawlers (for example GPTBot) that get stay-out rules in robots.txt even when AI crawlers are allowed in general. |
| `comment_ip_retention_days` | Clear comment IP addresses after (days) | privacy | number | 0 | no | no | 0.1.0 | Comment IP addresses older than this many days are cleared by a daily sweep; the comment itself stays. 0 keeps them forever (at most 3650). |
| `comment_spam_retention_days` | Delete spam and trash comments after (days) | privacy | number | 0 | no | no | 0.1.0 | Spam and trashed comments older than this many days are deleted by a daily sweep; 0 keeps them forever (at most 3650). |
| `form_submission_retention_days` | Delete form submissions after (days) | privacy | number | 0 | no | no | 0.1.0 | Form submissions older than this many days are deleted by a daily sweep; 0 keeps them forever (at most 3650). |
| `media_quota_mb` | Media library size limit (MB) | writing | number | 0 | no | no | 0.1.0 | Uploads that would take the media library over this size are refused. 0 (default) means no limit. Trashed files count until they are purged. |
| `trash_retention_days` | Trash kept for (days) | writing | number | 30 | no | no | 0.1.0 | How many days trashed content and media files are kept before the daily purge deletes them for good: 7, 30 (default), 90, or 0 to keep trash forever. |
| `embeds_click_to_load` | Load embeds only after a click | privacy | boolean | true | no | no | 0.1.0 | On (default): videos and maps in posts show a placeholder and load from the provider only when a visitor clicks, so no third-party request happens before that. A post or page can override this. Off loads embeds straight away. |
| `webhook_auto_disable_after` | Turn a webhook off after failed deliveries | integrations | number | 10 | no | no | 0.1.0 | After this many deliveries in a row have used up every retry, the webhook is turned off and admins get a notice: 5, 10 (default), 20, or 0 to never turn it off automatically. |
| `job_worker_concurrency` | Background jobs at once | writing | number | 1 | no | no | 0.1.0 | How many background jobs the worker runs at the same time: 1 (default), 2, 3, 4, 6 or 8. Higher helps a busy queue on a strong server; 1 is safest on a small one. |
| `job_stale_minutes` | Stuck job handed back after (minutes) | writing | number | 15 | no | no | 0.1.0 | A job still marked running after this many minutes counts as cut off (the server stopped mid-run) and is handed back to the queue: 5, 15 (default), 30 or 60. |
| `job_default_max_attempts` | Background job tries | writing | number | 3 | no | no | 0.1.0 | How many tries a new background job gets before it gives up, when the part of Mayo that queued it does not set its own number: 1, 3 (default), 5 or 10. |
| `job_retry_backoff_cap_seconds` | Longest wait between job tries (seconds) | writing | number | 60 | no | no | 0.1.0 | The wait between background-job tries doubles each time up to this cap: 30, 60 (default), 300 or 900 seconds. A job type with its own retry policy in code keeps that policy. |
| `job_dead_notice_hours` | Mail admins when a job gives up | writing | number | 1 | no | no | 0.1.0 | At most one mail per job type in this many hours when a background job runs out of tries: 1 (default), 6, 24, or 0 to never mail. |
| `settings_history_keep` | Settings history kept (entries) | writing | number | 20 | no | no | 0.1.0 | How many settings import, reset and revert entries are kept for undo: 5, 20 (default), 50 or 100. Lowering it drops the oldest entries at once. |
| `ai_monthly_budget_tokens` | Monthly AI budget (tokens) | ai | number | 0 | no | no | 0.1.0 | Cap on the built-in AI assistant tokens per calendar month. 0 (default) means no cap. When set, the assistant warns at 80% and stops at 100% until next month. |
| `sitemap_excluded_post_types` | Post types left out of the sitemap | reading | text | (empty) | no | no | 0.1.0 | Comma-separated post type slugs (for example product, event) whose published posts are not listed in sitemap.xml. Empty (default) lists every public post type. |
| `jobs_oldest_pending_alert_minutes` | Warn when a background job waits longer than (minutes) | general | number | 60 | no | no | 0.1.0 | The background-jobs card warns when the oldest waiting job has waited longer than this many minutes (default 60). 0 turns the warning off. |
| `public_cache_s_maxage` | Public pages may be kept by a shared cache for (seconds) | reading | number | 600 | no | no | 0.1.0 | How long a CDN or other shared cache may keep a public page before asking Mayo again: 600 (default, ten minutes), 0 to never share-cache, at most 86400 (one day). Signed-in and preview pages are never share-cached. |
| `page_cache_max_entries` | Pages kept in the page cache | performance | number | 200 | no | no | 0.1.0 | How many public pages Mayo keeps ready in memory so visitors get them at once: 10 to 5000, or 0 to turn the page cache off. Applies at once, no restart. |
| `page_cache_ttl_minutes` | Cached pages stay fresh for (minutes) | performance | number | 10 | no | no | 0.1.0 | How long a cached page may be served before Mayo renders it again (1 to 1440 minutes). Changes to posts and settings clear the cache straight away either way. |
| `backup_interval_hours` | Scheduled backup every (hours) | backups | number | 24 | no | no | 0.1.0 | How often Mayo makes a backup by itself: every 6, 12, 24 (default), 72 or 168 hours, or 0 to turn scheduled backups off. Applies without a restart. |
| `backup_retention_count` | Backups kept | backups | number | 10 | no | no | 0.1.0 | When a new backup is made, older backups beyond this many are deleted (3 to 100, default 10). Backups an update rollback needs are always kept. |
| `job_history_retention_days` | Finished jobs kept for (days) | writing | number | 7 | no | no | 0.1.0 | How many days finished background jobs stay in Admin → Tools as history before the hourly clean-up deletes them: 7 (default), 30, 90, 180, or 0 to keep them forever. Failed and given-up jobs are never deleted by this. |
| `backup_age_alert_days` | Warn when the newest backup is older than (days) | writing | number | 7 | no | no | 0.1.0 | Site Health warns when no backup has been made for this many days: 1, 3, 7 (default), 14, 30, or 0 to never warn about backup age. Having no backup at all still warns. |
| `timezone` | Timezone | datetime | text | UTC | no | no | 0.1.0 | IANA time zone name (for example Europe/Berlin or Asia/Kolkata) used for scheduling and dates. |
| `hidden_admin_menus` | Hidden admin menus | general | text | (empty) | no | no | 0.1.0 | Admin menu names to hide for clients, comma separated (for example media, plugins). Dashboard, Settings and My account always stay. Hiding a menu does not change permissions. |
| `layout_locked_roles` | Layout-locked roles | general | text | (empty) | no | no | 0.1.0 | Role names, comma separated, that may change words and pictures in a page but not its layout (blocks cannot be added, removed, reordered or restyled). The super-admin is never locked. |
| `date_format` | Date Format | datetime | text | YYYY-MM-DD | no | no | 0.1.0 | How dates are written on the site: YYYY MM DD, MMMM, D, HH:mm, h:mm A; [text] is kept. |
| `audit_retention_days` | Audit log kept for (days) | privacy | number | 365 | no | no | 0.1.0 | Audit entries older than this many days are deleted by a daily sweep: 30, 90, 180, 365 (default), 730, or 0 to keep them forever. AUDIT_RETENTION_DAYS in the environment wins over this setting. |

## Server settings (Super Admin)

| Key | Label | Group | Type | Default | Secret | Restart needed | Since | Description |
|---|---|---|---|---|---|---|---|---|
| `SITE_URL` | Site address | address | text | http://localhost:4444 | no | no | 0.1.0 | The address visitors type, without a page at the end. Changing it does not move your site: the domain must already point here. Passkeys only work on the address they were made for, so people need their password after a change. |
| `SMTP_HOST` | SMTP server | email | text | (empty) | no | no | 0.1.0 | Leave empty to turn email off. |
| `SMTP_PORT` | Port | email | number | 587 | no | no | 0.1.0 | 587 for most providers, or 465. Both are encrypted. |
| `SMTP_USER` | Username | email | text | (empty) | no | no | 0.1.0 | Often your full email address. |
| `SMTP_PASS` | Password | email | secret | — | yes | no | 0.1.0 | Some providers, such as Gmail, need an "app password" made for this, not your normal password. |
| `SMTP_FROM` | Send from | email | text | noreply@yourdomain.com | no | no | 0.1.0 | The sender people see. Your provider must allow this address. |
| `STORAGE_PROVIDER` | Keep uploads | storage | select | local | no | no | 0.1.0 | Files you already uploaded are NOT moved. Copy them to the new place first, or their pictures will be missing. |
| `S3_ENDPOINT` | Endpoint | storage | text | (empty) | no | no | 0.1.0 | The address of the storage service, without the bucket name. |
| `S3_REGION` | Region | storage | text | us-east-1 | no | no | 0.1.0 | For example eu-central-1. Some services use "auto". |
| `S3_BUCKET` | Media bucket | storage | text | (empty) | no | no | 0.1.0 | Visitors load pictures from this bucket, so its files must be publicly readable. |
| `S3_ACCESS_KEY_ID` | Access key ID | storage | text | (empty) | no | no | 0.1.0 | Use a key that can only reach these buckets. |
| `S3_SECRET_ACCESS_KEY` | Secret access key | storage | secret | — | yes | no | 0.1.0 | Shown once by the storage service when you create the key. |
| `S3_PUBLIC_URL` | Public file address (optional) | storage | text | (empty) | no | no | 0.1.0 | Only when files are served from another address, such as a CDN. |
| `BACKUP_S3_BUCKET` | Backup bucket (optional) | storage | text | (empty) | no | no | 0.1.0 | Each scheduled backup is also copied here. It must be a different, PRIVATE bucket: backups hold account data. |
| `BACKUP_S3_PREFIX` | Backup folder | storage | text | mayo-backups/ | no | no | 0.1.0 | Folder inside the backup bucket. |
| `MAX_UPLOAD_SIZE_MB` | Images and PDFs (MB) | uploads | number | 10 | no | no | 0.1.0 | From 1 to 100. Your hosting may have its own, lower limit. |
| `MAX_AUDIO_UPLOAD_SIZE_MB` | Audio, MP3 and M4A (MB) | uploads | number | 10 | no | no | 0.1.0 | From 1 to 100. |
| `MAX_VIDEO_UPLOAD_SIZE_MB` | Video, MP4 and WebM (MB) | uploads | number | 50 | no | no | 0.1.0 | From 1 to 200. |
| `S3_KEY_PREFIX` | Cloud storage folder (optional) | uploads | text | (empty) | no | no | 0.1.0 | Folder inside the media bucket every upload goes under, for sharing one bucket between sites. Only used with S3-compatible cloud storage. Files you already uploaded are NOT moved: changing this makes their pictures missing until you copy them into the new folder. |
| `BLOB_STORE_ID` | Vercel Blob store ID (optional) | uploads | text | (empty) | no | no | 0.1.0 | Only for sites on Vercel that keep uploads in Vercel Blob. Copy it from the connected Blob store; existing files are not moved. |
| `MEDIA_REQUIRE_AV` | Require an antivirus scan for uploads | uploads | select | false | no | no | 0.1.0 | On: every upload is refused when the server has no working antivirus scanner (clamscan or clamdscan). Turn it on only when a scanner is installed, or nobody can upload. Off: uploads are scanned when a scanner exists and skipped when none does. |
| `SESSION_TTL_DAYS` | Stay signed in (days) | security | number | 7 | no | no | 0.1.0 | From 1 to 365. Applies to new sign-ins. |
| `SESSION_IDLE_TIMEOUT_HOURS` | Sign out after no use (hours) | security | number | 0 | no | no | 0.1.0 | From 0 to 8760. 0 (default) turns it off: only the stay-signed-in time above ends a session. When set, a session with no use for this long is signed out. |
| `NEW_DEVICE_ALERT` | Email on sign-in from a new browser | security | select | false | no | no | 0.1.0 | Sends the person one email when they sign in with a browser they have not used before. Needs working email settings. |
| `PASSKEY_USER_VERIFICATION` | Passkey fingerprint, face or PIN check | security | select | required | no | no | 0.1.0 | What a passkey sign-in asks the device to check. "Always required" is the safest; choose "Preferred" only if some devices cannot do the check and their owners are locked out. |
| `LOGIN_RATE_LIMIT_MAX` | Failed logins allowed | security | number | 5 | no | no | 0.1.0 | Per account and address, every 15 minutes. 0 turns the limit off, which lets anyone guess passwords without end. |
| `PUBLIC_RATE_LIMIT_MAX` | Form and comment requests per minute | security | number | 20 | no | no | 0.1.0 | Per visitor, also for password resets. 0 turns the limit off. |
| `SEARCH_RATE_LIMIT_MAX` | Searches per minute | security | number | 60 | no | no | 0.1.0 | Per visitor. 0 turns the limit off. |
| `AI_RATE_LIMIT_MAX` | AI calls per minute | security | number | 30 | no | no | 0.1.0 | Per application password or user, for MCP and AI-flagged API calls. 0 turns the limit off. |
| `AI_RATE_LIMIT_DAILY_MAX` | AI calls per day | security | number | 1000 | no | no | 0.1.0 | The same AI calls per day. 0 turns the limit off. |
| `HSTS_MAX_AGE` | Always use HTTPS for (seconds) | security | number | 15552000 | no | no | 0.1.0 | How long browsers remember to use HTTPS for this site (Strict-Transport-Security, sent only on HTTPS visits). The default is 15552000 (180 days). 0 turns the header off, which lets a first visit use plain HTTP. |
| `HSTS_INCLUDE_SUBDOMAINS` | Always use HTTPS for sub-domains too | security | select | true | no | no | 0.1.0 | On (default) adds includeSubDomains to the header above. Turn it off only when a sub-domain still uses plain HTTP. |
| `TRUST_PROXY` | Proxies in front of Mayo | security | text | (empty) | no | no | 0.1.0 | Only when Mayo runs behind nginx, Caddy, a load balancer or a CDN: how many there are, or their IP addresses separated by commas. Leave empty if there is none. Without it, all visitors share one limit; a number that is too high lets visitors fake their address. |
| `CORS_ORIGIN` | Your own websites that may use the API | security | text | (empty) | no | no | 0.1.0 | Full addresses separated by commas, only for sites you control: they can act for people who are signed in here. Leave empty if you have no separate front end. |
| `CORS_PUBLIC_ORIGIN` | Other websites that may read the API | security | text | (empty) | no | no | 0.1.0 | Full addresses separated by commas. These sites can only read public answers in a browser: never sign-in details, and they cannot save anything. Leave empty if no other site needs this. |
| `LOG_LEVEL` | Log detail | operations | select | (empty) | no | no | 0.1.0 | Applies at once, without a restart. Turn it up while you look for a problem, then put it back: debug and trace fill the log quickly, and silent hides the errors you would need. |
| `THEME_BUILD_MEMORY_MB` | Memory for building a theme (MB) | operations | number | 512 | no | no | 0.1.0 | From 64 to 16384. Only used when a theme is installed from its source and built on this server, in its own process. Raise it when a theme build runs out of memory and the server has room; ready-built themes do not use it. |
| `MEDIA_BASE_URL` | Media address (optional) | operations | text | (empty) | no | no | 0.1.0 | Only when uploaded files are served from another address, such as a CDN in front of this site. It replaces the start of every media link, so the files must really be reachable there. Leave empty to serve media from this site (or from the cloud storage address above). |
| `PAYMENTS_CURRENCIES` | Checkout currencies | payments | text | usd,eur,gbp,inr,aud,cad,sgd,jpy | no | no | 0.1.0 | Three-letter currency codes separated by commas. A checkout in a currency that is not listed is refused. Your payment provider must also support each currency. |
| `MAYO_MAX_ACTIVE_PLUGINS` | Plugins that may run at once | plugins | number | 20 | no | no | 0.1.0 | From 1 to 1000. The default 20 suits a server with about 1 GB of memory; raise it only when the host has room. Lowering it does not stop plugins that already run. |
| `MAYO_PLUGIN_STORAGE_MAX_MB` | Storage per plugin (MB) | plugins | number | 10 | no | no | 0.1.0 | The settings/data space (ctx.storage) one plugin may fill. Lowering it does not delete what a plugin already stored; it only refuses new writes past the limit. |
| `MAYO_PLUGIN_FILES_MAX_MB` | Private files per plugin (MB) | plugins | number | 100 | no | no | 0.1.0 | The private-file space (ctx.files) one plugin may fill. Existing files are not deleted when this is lowered. |
| `DATABASE_LOG_SLOW_MS` | Log queries slower than (ms) | database | number | 0 | no | no | 0.1.0 | PostgreSQL/MySQL only; 0 turns it off. A line holds the time and the query shape, never values. 200 is a useful start; a very low number logs nearly every query and fills the log. |
| `port` | Port | config | number | 4444 | no | yes | 0.1.0 | Where Mayo listens. |
| `host` | Host | config | text | 0.0.0.0 | no | yes | 0.1.0 | Network address Mayo listens on. |
| `siteUrl` | Site address (config file) | config | url | http://localhost:4444 | no | yes | 0.1.0 | Public address of the site, when set in mayo.config instead of the admin. |
| `database.client` | Database client | config | select | sqlite | no | yes | 0.1.0 | sqlite, postgres or mysql. |
| `database.url` | Database address | config | secret | — | yes | yes | 0.1.0 | Connection address for PostgreSQL or MySQL; may hold a password, so it is never exported. |
| `database.path` | Database file | config | text | ./data/mayo.db | no | yes | 0.1.0 | SQLite file, relative to the site folder. |
| `uploadsDir` | Uploads folder | config | text | ./uploads | no | yes | 0.1.0 | Folder for media kept on this server, relative to the site folder. |
| `logLevel` | Log level | config | select | info | no | yes | 0.1.0 | fatal, error, warn, info, debug, trace or silent. |
| `mail.host` | SMTP server (config file) | config | text | (empty) | no | yes | 0.1.0 | Mail server name; the password stays in the environment or the admin. |
| `mail.port` | SMTP port (config file) | config | number | 587 | no | yes | 0.1.0 | 587 for most providers, or 465. |
| `mail.user` | SMTP username (config file) | config | text | (empty) | no | yes | 0.1.0 | Mail account user name, often the full email address. |
| `mail.from` | Send from (config file) | config | email | noreply@yourdomain.com | no | yes | 0.1.0 | Sender address people see. |
| `storage.provider` | Keep uploads (config file) | config | select | local | no | yes | 0.1.0 | local, s3 or vercel-blob. |
| `storage.endpoint` | Storage endpoint (config file) | config | url | (empty) | no | yes | 0.1.0 | Address of the S3-compatible storage service, without the bucket name. |
| `storage.region` | Storage region (config file) | config | text | us-east-1 | no | yes | 0.1.0 | For example eu-central-1; some services use "auto". |
| `storage.bucket` | Media bucket (config file) | config | text | (empty) | no | yes | 0.1.0 | Publicly readable bucket for uploaded files. |
| `storage.accessKeyId` | Storage access key ID (config file) | config | text | (empty) | no | yes | 0.1.0 | Key id for the storage service; the secret key stays in the environment or the admin. |
| `storage.publicUrl` | Public file address (config file) | config | url | (empty) | no | yes | 0.1.0 | CDN or other address files are served from, when set. |
| `storage.backupBucket` | Backup bucket (config file) | config | text | (empty) | no | yes | 0.1.0 | Private bucket that also gets each scheduled backup. |
| `storage.backupPrefix` | Backup folder (config file) | config | text | mayo-backups/ | no | yes | 0.1.0 | Folder inside the backup bucket. |

