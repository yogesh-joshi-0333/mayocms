# Migration cheat sheet: hooks, filters and permissions

For developers who know WordPress plugins. Mayo plugins are JavaScript (`index.cjs`) plus a `plugin.json` manifest. They run in a separate, locked-down process: no file writes, no network except approved hosts, and only the permissions the admin approved. Most WordPress APIs become either a `ctx.*` call or a declaration in `plugin.json` that Mayo renders itself.

Full reference: [extension-api.md](../extension-api.md). Manifest schema (for editor autocomplete): [plugin.schema.json](plugin.schema.json). Hooks by name: [hook-inventory.md](hook-inventory.md).

```js
// index.cjs
module.exports = {
  register(ctx) { /* add hooks, routes, shortcodes, pages, schedules … */ },
  async activate(ctx, { version, previousVersion }) { /* first install or update */ },
  async deactivate(ctx) { /* before it stops */ },
};
```

| WordPress | Mayo | Permission |
|---|---|---|
| Plugin header comment | `plugin.json` (`slug`, `name`, `version`, `description`, `permissions`) | — |
| `register_activation_hook` / `register_deactivation_hook` | `activate()` / `deactivate()` exports | — |
| `add_action('save_post', fn, 20)` | `ctx.hooks.on('save_post', fn, { priority: 20 })` | `hooks:save_post` |
| `add_filter('the_content', fn)` | `ctx.filters.on('the_content', fn)` | `hooks:the_content` |
| `remove_action` / `remove_filter` | `ctx.hooks.off` / `ctx.filters.off` (your own handlers) | — |
| `do_action('myplugin_paid', $order)` | `ctx.hooks.emit('myplugin/paid', order)` + `provides.actions` | — |
| `apply_filters('myplugin_price', $p)` | `ctx.filters.apply('myplugin/price', p)` + `provides.filters` | — |
| `register_rest_route('my/v1', '/x', [... 'permission_callback' => ...])` | `router.get('/x', fn, { auth: 'settings:manage' })`, served at `/api/v1/<slug>/x` | `rest:register` |
| `current_user_can('edit_posts')` | `ctx.auth.can(req.user, 'posts:update')` or route `auth` | — |
| `wp_get_current_user()` in a route | `req.user` (`id, username, displayName, roleId, permissions`) | — |
| `add_menu_page` / `add_submenu_page` | `admin.menu` + `admin.pages` (tables, forms, stats, markdown, notices) | — |
| Settings API / options page | `settings` in plugin.json (form in Admin → Plugins) | — |
| `get_option` / `update_option` (own) | `ctx.options.get/set` | `options:own` |
| `get_option('blogname')` | `ctx.options.readCore('site_title')` | `options:read:site_title` |
| Transients / small storage | `ctx.storage.get/set` | `storage` |
| `$wpdb` + `dbDelta` custom tables | `models` in plugin.json + `ctx.models.list/get/create/update/delete` | `models:own` |
| `register_post_type` / `register_taxonomy` / meta fields | `content.postTypes` / `content.taxonomies` / `fields` | `content:types` |
| `add_role` / `add_cap` | `roles` / `capabilities` in plugin.json | — |
| `$user->set_role('student')` | `ctx.users.setRole(userId, 'student')` (subscriber ↔ own roles only) | `users:roles:own` |
| `add_shortcode('price', fn)` | `ctx.shortcodes.add('price', fn)` | `shortcodes` |
| `register_block_type` | `blocks` in plugin.json (a settings form that inserts your shortcode) | `shortcodes` |
| Rewrite rule + template (`/cart`) | `ctx.site.page('/cart', fn)` (inside the active theme) | `site:pages` |
| `wp_head` / `wp_footer` output | `ctx.site.render('head' \| 'body:end', fn)` (sanitised) | `site:render` |
| `wp_enqueue_style` | `assets.styles` in plugin.json, files in `assets/` | — |
| `wp_enqueue_script` | Not available: no plugin JavaScript on the site. Use forms and your REST routes. | — |
| `wp_remote_get` | `ctx.http.fetch(url)` (HTTPS, approved host only) | `http:fetch:<host>` |
| `wp_mail` | `ctx.mail.send({ to, subject, text })` (plain text, 50/hour) | `mail:send` |
| `wp_schedule_event` | `ctx.schedules.every('name', '1h', fn)` | `schedules` |
| `admin_notices` | `ctx.admin.notice('id', { text, tone })` | `admin:notices` |
| WP-CLI `WP_CLI::add_command` | `ctx.cli.command('name', fn)` → `mayo plugin:run <slug> name` | `cli:commands` |
| `__('Text', 'domain')` | `ctx.i18n.t('key', vars)` with `languages/<locale>.json` | — |
| `plugins_url('img.png', __FILE__)` | `/plugin-assets/<slug>/img.png` | — |
| `get_posts([...])` | `ctx.posts.list({ type, limit })` / `ctx.posts.get(idOrSlug)` | `posts:read` |
| `wp_insert_post` | `ctx.posts.create(data)` | `posts:write` |

## What is different on purpose

- **No PHP-style access to everything.** Each capability is a permission the admin approves on a screen that lists, in plain words, every permission, admin menu, table, role, post type, block and stylesheet the plugin adds. A new version is always approved again.
- **No HTML or JavaScript from plugins in the admin.** Admin screens are described in `plugin.json` and drawn by Mayo.
- **All HTML you output on the public site is sanitised** (no scripts, event handlers or `javascript:` links).
- **Data you create is yours only:** your models, roles, capabilities and post types cannot take over anything that already exists, and uninstalling asks the admin whether to delete your data.
- **Time limits:** each hook, filter, route or schedule call has 1 second; the plugin process is restarted if it hangs or crashes.

## Porting a WordPress plugin

Do not copy WordPress plugin code (most of it is GPL). Read what the plugin does, then rebuild the features with the table above under your own names: declarations for menus, tables, types and roles; `ctx` calls for the logic. Start from `mayo make:plugin <slug>` (or "Download starter plugin" in Admin → Plugins).
