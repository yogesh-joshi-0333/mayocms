# Hook inventory

Which WordPress hooks Mayo has, under which name, and what is planned. Mayo keeps WordPress names when the meaning is the same, so plugin authors can guess them. Listen with `ctx.hooks.on(name, fn)` (actions) or `ctx.filters.on(name, fn)` (filters); each needs the permission `hooks:<name>`, shown to the admin on the approval screen. Payloads are listed in [extension-api.md §1.5](../extension-api.md).

**Status:** ✅ available · 🔜 planned · ↔ Mayo alternative · ✖ not applicable

## Lifecycle

| WordPress | Mayo | Status |
|---|---|---|
| `init` | `init` | ✅ |
| `plugins_loaded` | `plugins_loaded` | ✅ |
| `shutdown` | — | 🔜 |
| `register_activation_hook` / `register_deactivation_hook` | `activate()` / `deactivate()` exports (§1.15) | ↔ |
| `register_uninstall_hook` | Admin → Plugins → delete asks "delete data too" | ↔ |

## Posts

| WordPress | Mayo | Status |
|---|---|---|
| `save_post` | `save_post` | ✅ |
| `save_post_{post_type}` | `save_post_<type>` | ✅ |
| `wp_insert_post` | `save_post` with `isNew: true` | ↔ |
| `transition_post_status` | `transition_post_status` | ✅ |
| `before_delete_post` | `before_delete_post` (awaited) | ✅ |
| `deleted_post` | `deleted_post` | ✅ |
| `trashed_post` / `untrashed_post` | — (no trash yet) | 🔜 |
| `post_updated` | `save_post` with `isNew: false` | ↔ |
| `the_title`, `the_content`, `the_excerpt` (filters) | same | ✅ |
| `wp_insert_post_data`, `excerpt_length`, `post_link`, `post_class`, `default_content` (filters) | — | 🔜 |

## Queries

| WordPress | Mayo | Status |
|---|---|---|
| `pre_get_posts` | `pre_get_posts` (notification only) | ✅ |
| (none: page view counts) | `page_view` `{ path, referrerHost, country }` (country only from a host/CDN header; no IP, cookie or query) | ✅ |
| `posts_results`, `found_posts`, `the_posts` (filters) | — | 🔜 |
| Raw SQL (`$wpdb`) | Plugin models + `ctx.models` (§1.10) | ↔ |

## Terms

| WordPress | Mayo | Status |
|---|---|---|
| `created_term` | `created_term` | ✅ |
| `edited_term` | — (terms cannot be edited yet) | 🔜 |
| `delete_term` | `delete_term` | ✅ |
| `register_taxonomy` | `content.taxonomies` in plugin.json (§1.17) | ↔ |

## Comments

| WordPress | Mayo | Status |
|---|---|---|
| `comment_post` / `wp_insert_comment` | `comment_post` | ✅ |
| `transition_comment_status` | `transition_comment_status` | ✅ |
| `delete_comment` | `delete_comment` | ✅ |
| `edit_comment` | `edit_comment` (moderator edit of words/name, no email) | ✅ |
| `pre_comment_approved` (filter) | `pre_comment_approved` (status only: `pending` / `approved` / `spam`; no email or IP in the context) | ✅ |
| `comment_text` (filter) | `comment_text` | ✅ |
| `preprocess_comment` (filter) | — | 🔜 |

## Users and sign-in

| WordPress | Mayo | Status |
|---|---|---|
| `user_register` | `user_register` | ✅ |
| `profile_update` | `profile_update` | ✅ |
| `set_user_role` | `set_user_role` | ✅ |
| `delete_user` | `delete_user` | ✅ |
| — | `privacy_erase` (`{ email, userId }`, awaited; delete what your plugin holds about the erased person) + `privacy_export_data` (filter; add your plugin's data to a personal-data export) | ✅ |
| `wp_login` / `wp_logout` | same | ✅ |
| `wp_login_failed` | `wp_login_failed` (`{ reason, ip }`) | ✅ |
| `password_reset` | `password_reset` | ✅ |
| `authenticate`, `login_redirect`, `registration_errors` (filters) | — | 🔜 (allow/deny only) |
| `add_role`, `add_cap` | `roles` / `capabilities` in plugin.json (§1.11, §1.12) | ↔ |

## Media

| WordPress | Mayo | Status |
|---|---|---|
| `add_attachment` / `delete_attachment` | same | ✅ |
| `wp_handle_upload_prefilter`, `upload_mimes` (filters) | — | 🔜 (narrowing only) |

## Front end and themes

| WordPress | Mayo | Status |
|---|---|---|
| `wp_head`, `wp_footer`, `wp_body_open` | `ctx.site.render('head' \| 'body:start' \| 'body:end')` | ↔ |
| `the_content` after-post output | `ctx.site.render('post:after-content')` | ↔ |
| `add_shortcode` | `ctx.shortcodes.add` (§1.13) | ↔ |
| `register_block_type` | `blocks` in plugin.json (§1.13) | ↔ |
| `template_redirect`, `template_include`, rewrite rules | `ctx.site.page('/path')` (§1.14) | ↔ |
| `wp_enqueue_style` | `assets.styles` in plugin.json (§1.16) | ↔ |
| `wp_enqueue_script` | — (no plugin JavaScript on the site, by design) | ✖ |
| `switch_theme` | `switch_theme` | ✅ |
| `wp_nav_menu_items` (filter) | `wp_nav_menu_items` (menu links, checked; §1.6) | ✅ |
| — | `sitemap_urls` (filter; add plugin pages to `/sitemap.xml`, same-site paths only, checked and capped; §1.6) | ✅ |
| `body_class`, `document_title_parts`, `the_permalink` (filters) | — | 🔜 |

## Options, REST, mail, cron

| WordPress | Mayo | Status |
|---|---|---|
| `updated_option` | `updated_option` (`{ keys }`, never values) | ✅ |
| `get_option` / `update_option` | `ctx.options` (own) / `options:read:<key>` | ↔ |
| `rest_api_init` | `rest_api_init` | ✅ |
| `register_rest_route` + `permission_callback` | `ctx.createRouter()` + `{ auth }` (§1.4) | ↔ |
| `wp_mail` | `ctx.mail.send` (§1.15) | ↔ |
| `wp_mail_failed` | `wp_mail_failed` | ✅ |
| `wp_schedule_event` / `cron_schedules` | `ctx.schedules.every` (§1.15) | ↔ |
| background job failures | `job_failed` | ✅ |
| (none: cookie consent) | `consent_changed` (`{ choice }`: `accepted` / `declined` / `reset` / `custom` — a visitor answered the cookie-consent form; the choice only, never who they are) | ✅ |

## Admin

| WordPress | Mayo | Status |
|---|---|---|
| `admin_menu` / `add_menu_page` / `add_submenu_page` | `admin.menu` in plugin.json (§1.9) | ↔ |
| Settings API | `settings` in plugin.json, or a `form` page (§1.9) | ↔ |
| `admin_notices` | `ctx.admin.notice` (§1.15) | ↔ |
| `admin_init`, `admin_footer_text` | — | 🔜 |
| `admin_enqueue_scripts` | — (plugin code never runs in the admin) | ✖ |

## Forms and plugins

| WordPress | Mayo | Status |
|---|---|---|
| form plugin "submitted" hooks | `form_submitted` (includes visitors' data; the approval screen says so) | ✅ |
| `activated_plugin` / `deactivated_plugin` | same | ✅ |
| `upgrader_process_complete` | `activate()` export with `previousVersion` | ↔ |
| `do_action` / `apply_filters` for your own hooks | `ctx.hooks.emit` / `ctx.filters.apply` + `provides` (§1.4a) | ✅ |
