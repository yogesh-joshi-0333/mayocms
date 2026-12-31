# Mayo Extension API (v0.1)

**Status:** pre-release. This is the contract for plugin and theme authors. Until v1.0, breaking changes are allowed but must be listed in `CHANGELOG.md` under **Extension API**. From v1.0 this API follows semver.

Site-folder developer code (`mayo.config.ts`, `routes.ts`, controllers, middleware, views, `make:*` and `db:*` commands) is documented in [developer-guide.md](developer-guide.md).

Everything here is taken from the code: `services/plugins/*`, `services/shared/plugin-runner.cjs`, `services/themes/theme-service.ts`. If code and doc disagree, the code wins and this file must be fixed in the same PR.

---

**Read first:** [the theme and plugin standard](site/src/content/docs/develop/theme-plugin-standard.mdx), the rules that make any theme work with any plugin.

**Also:** [Migration cheat sheet](plugins/migration-cheat-sheet.md) · [hook inventory](plugins/hook-inventory.md) · [plugin.json JSON Schema](plugins/plugin.schema.json) (add `"$schema": "https://mayo.devyogesh.com/schemas/plugin.schema.json"` or point your editor at the file for autocomplete; `"manifestVersion": 2` is optional).

## 1. Plugins

### 1.1 Package layout

A plugin is a ZIP with `plugin.json` at the root (or inside one top-level folder) and an entry file.

```
my-plugin/
  plugin.json
  index.cjs        # third-party plugins: .cjs or .js (CommonJS)
```

### 1.2 `plugin.json`

| Field | Type | Required | Notes |
|---|---|---|---|
| `slug` | string `^[a-z0-9-]+$` | ✅ | Unique id; also the API mount prefix (`/api/v1/<slug>`). A core API path (`auth`, `users`, `settings`, `plugins`, `media`, …) cannot be used: install and activation answer `RESERVED_PLUGIN_SLUG` |
| `name` | string | ✅ | Display name |
| `version` | string | ✅ | Semver recommended (used by marketplace update checks) |
| `description` | string | | |
| `author` | string | | |
| `license` | string | | SPDX-style licence name (e.g. `MIT`); checked by `mayo plugin:certify` |
| `homepage`, `repository` | string (http(s) URL) | | Plugin home page / source repository; checked by `mayo plugin:certify` |
| `entry` | string | | Default `index.ts` (built-in) — third-party must be `.cjs`/`.js` |
| `permissions` | string[] | | See 1.3. Undeclared capabilities are denied at runtime |
| `settings` | `PluginSettingField[]` | | Declarative settings form rendered in Admin → Plugins → Settings (requires `admin:page`). Fields: `{ key, label, type: "text" \| "textarea" \| "number" \| "boolean" \| "select" \| "password", options?, default?, min?, max?, maxLength? }`. `min`/`max` (number fields) and `maxLength` 1–20000 (text/textarea/password) are enforced when the settings are saved and shown as input limits in the admin; a default outside them is refused at install. A `password` is write-only: the admin sees only that it is saved, `ctx.options.get` cannot read it, and the plugin uses it as `{{secret:<key>}}` in the headers or body of `ctx.http.fetch`. Saved in the plugin options store and read via `ctx.options.get(key)` (a key never saved reads as `null`, so fall back to the default yourself). Saving clears the public page cache. |
| `defaultActive`, `apiPrefix`, `adminPath`, `adminLabel` | | | Built-in plugins only |
| `secrets` | `{ name, label, description?, hosts? }[]` | | Secrets the plugin keeps (max 20, unique lowercase names). Listed on the consent screen; stored sealed; read with `ctx.secrets.get` (needs `secrets:read`). `hosts` (max 10 exact host names, optionally with a port, no wildcard) ties the `{{secret:name}}` placeholder in `ctx.http.fetch` to those hosts only; without it the placeholder works for every host the plugin may call |
| `api` | `{ routes: [...] }` | | REST routes it mounts under `/api/v1/<slug>` (max 100, needs `rest:register`): `{ method, path, summary, description?, access?: "public" \| "signed-in", permission?, status?: 200 \| 201 \| 204, query?, request?, response? }`. While the plugin is active they are published in `GET /api/v1/openapi.json` (tag `plugin:<slug>`, never replacing a core operation) and on their own at `GET /api/v1/plugins/<slug>/openapi.json`; both answer `ETag`/`304`. Listed on the consent screen. `request`/`response` are a restricted JSON Schema subset (type, properties, required, items, enum, format, additionalProperties; no `$ref`, depth 8, 200 nodes). The declaration grants nothing: mounting still needs the approved `rest:register`, and `mayo plugin:check` errors when routes are declared without it and warns when `rest:register` routes are undeclared |
| `uninstall` | | `ask` | What deleting the plugin does with its data: `ask` (the admin chooses), `keep` (data stays) or `drop` (data is removed) |
| `jobs` | `{ name, description? }[]` | | One-off background jobs `ctx.schedules.at` may queue (max 50, unique names). Listed on the consent screen; when any are declared, queueing an undeclared name is refused. Still needs the `schedules` permission |
| `dashboardWidgets` | `{ id, title, description?, permission? }[]` | | Dashboard cards Mayo renders from this description (max 10, unique ids; no plugin code in the admin). `permission` limits who sees the card; without it any signed-in admin user does. Listed on the consent screen; read back at `GET /api/v1/plugins/dashboard-widgets` |

### 1.3 Permissions (admin must consent; re-upload ⇒ re-consent)

| Permission | Grants |
|---|---|
| `hooks:<name>` | Register an action or filter on hook `<name>` (no wildcards) |
| `services:<plugin>/<name>` | Use a service of another plugin (§1.4b) |
| `posts:read` | `ctx.posts.list/get` for published content |
| `posts:read:all` | Same, including drafts/private |
| `posts:write` | `ctx.posts.create` |
| `terms:read`, `terms:write` | Reserved: accepted, but no `ctx` member uses them yet |
| `users:read` | Reserved: accepted, but no `ctx` member uses it yet |
| `options:own` | `ctx.options.get/set` in the plugin's own namespace |
| `options:read:<key>` | `ctx.options.readCore(key)` for one core setting; never a secret (`preview_secret`, keys with `secret`/`token`/`password`/`api_key`/`private_key`) or another plugin's settings and data (`plugin_*`, `storage_*`): such a permission is invalid |
| `storage` | `ctx.storage.get/set/delete` key-value store |
| `users:roles:own` | `ctx.users.setRole`: move users between Subscriber and its own roles (§1.12) |
| `models:own` | its own database tables from `plugin.json` `models` (§1.10) and `ctx.models` |
| `rest:register` | `ctx.createRouter()` + `ctx.mountApiRouter()` |
| `http:fetch:<host>` | `ctx.http.fetch(url)` to exactly that host (HTTPS only; private/loopback IPs blocked; no cross-host redirects) |
| `admin:page` | Add an admin page |
| `site:render` | `ctx.site.render(slot, fn)`: add sanitised HTML to public pages (see 1.7) |
| `site:data` | `ctx.site.data(name, fn)`, `ctx.site.part(name, fn)`: read-only data and sanitised HTML parts for themes (see 1.20) |
| `routes:action` | `ctx.routes.action(name, fn)`: actions Admin → Routes can run (see 1.8) |
| `members:read` | `ctx.members.has/list/restriction`: membership levels of a user, levels a post needs (§1.21) |
| `members:grant` | `ctx.members.grant/revoke/restrict`: give levels, take back its own, restrict posts to levels (§1.21) |
| `shortcodes` | `ctx.shortcodes.add(name, fn)`: `[name]` shortcodes editors put in posts; output sanitised (§1.13) |
| `site:pages` | `ctx.site.page(path, fn)`: its own public pages shown inside the theme; HTML sanitised (§1.14) |
| `site:session` | a stable per-browser id (`visitor`) in page and route handlers, for carts and similar (§1.14) |
| `schedules` | `ctx.schedules.every(name, every, fn)`: its own tasks, every 5 minutes or longer (§1.15) |
| `mail:send` | `ctx.mail.send(...)`: plain-text or sanitised HTML email, max 50 per hour (§1.15) |
| `admin:notices` | `ctx.admin.notice/clearNotice`: short text notices at the top of the admin (§1.15) |
| `cli:commands` | `ctx.cli.command(name, fn)`: commands the owner runs with `mayo plugin:run` (§1.15) |
| `payments:checkout` | `ctx.payments.checkout(...)` and reading its own orders (§1.18) |
| `payments:refund` | refund its own orders and cancel its own subscriptions (§1.18) |
| `payments:gateway` | `ctx.payments.gateway(info, handlers)`: be a gateway other plugins pay through (§1.18) |
| `files:private` | `ctx.files.*`: private files and short-lived signed download links (§1.19) |
| `secrets:read` | `ctx.secrets.get(name)`: the plugin's own sealed secret (never another plugin's), or null |
| `content:types` | its own post types, custom fields and taxonomies from `plugin.json` `content` (§1.17) |

**Approval screen (consent v2):** before activation the admin sees every requested permission in plain words **and** everything else the plugin declares: admin menus and who sees them, database tables and their fields, capabilities and which roles get them, user roles and their permissions, hooks it provides, and REST routes it declares (`api.routes`, with who may call each). `GET /api/v1/plugins` returns these as `declarations`. Re-uploading a plugin always deactivates it, so a new version with new declarations needs a new approval.

**Switching plugins by API (`plugins:manage`):** `POST /api/v1/plugins/:slug/activate` and `.../deactivate` ask for a desired state and are safe to retry: asking for the state the plugin is already in (and running, when on) answers `{ slug, isActive, changed: false }` with no fresh consent and no second audit entry; a plugin marked active but not running still activates for real. Switching on still needs `grantedPermissions` matching the manifest exactly (unique strings; unknown body fields, duplicates and non-strings are 400), plus `confirmDataChanges: true` when its tables change in ways that can delete records, and `confirmMigrations: true` when a pending migration step is destructive (see Data migrations below). `POST .../toggle` flips the state under the same body rules and answers `changed: true`. `POST .../rollback`, webhook test/redeliver and job retry/cancel/purge take no body (a body is 400, nothing runs); a queued webhook test and job retry/cancel/delete/purge are written to the audit log (`webhook.test_queued`, `job.*`).

### 1.4 Runtime and `ctx`

**Types:** `mayocms/plugin` exports `MayoPlugin`, `MayoPluginContext`, `MayoActionPayloads`, `MayoFilterName`, `MayoPermission` and `MayoPluginManifest`. Add `// @ts-check` and `/** @type {import('mayocms/plugin').MayoPlugin} */` above `module.exports` (the `scaffold:plugin` starter already does) to get autocomplete and errors for wrong hook names, payload fields and filter return types. CI type-checks the starter against these types.


Third-party plugins run in a **separate Node process** started with `--permission` (read-only access to the plugin and runner folders; no file writes, no child processes, no workers, no native addons, **no network**). Calls to `ctx` are sent to the host, which checks the granted permissions.

```js
// index.cjs
module.exports = {
  register(ctx) {
    ctx.hooks.on('save_post', async (payload) => { /* action */ });
    const router = ctx.createRouter();
    router.get('/hello', (req, res) => res.json({ hello: 'world' }));
    ctx.mountApiRouter('/', router); // served at /api/v1/<slug>/hello
  },
};
```

| `ctx` member | Returns | Permission |
|---|---|---|
| `hooks.on(name, fn)` | — | `hooks:<name>` |
| `filters.on(name, fn)`, `filters.off(name, fn)` | — | `hooks:<name>` |
| `hooks.off(name, fn)`, `hooks.emit(name, payload)`, `filters.apply(name, value, context)` | — / Promise | your own hooks and filters (§1.5) |
| `createRouter()` → `get/post/put/patch/delete(path, handler, { auth })` | router | `rest:register` |
| `mountApiRouter(prefix, router)` | — (prefix is forced to `/<slug>`) | `rest:register` |
| `posts.list(opts)`, `posts.get(idOrSlug)` | Promise | `posts:read` / `posts:read:all` |
| `posts.create(data)` | Promise | `posts:write` |
| `options.get(key)`, `options.set(key, value)` | Promise | `options:own` |
| `options.readCore(key)` | Promise | `options:read:<key>` |
| `storage.get(key)`, `storage.set(key, value)`, `storage.delete(key)` | Promise (`delete` resolves true when a value was removed) | `storage` |
| `secrets.get(name)` | Promise<string \| null> | `secrets:read` |
| `models.list(model, { page, limit, search, sort, where })`, `models.get(model, id)`, `models.create(model, data)`, `models.update(model, id, data)`, `models.delete(model, id)`, `models.adjust(model, id, field, delta, { min })` (changes a number field in one step, never below `min`, default 0; resolves `{ applied, record }`, or null when the record is missing) | Promise | `models:own` |
| `http.fetch(url)` | Promise `{ status, body }` | `http:fetch:<host>` |
| `services.provide(name, fn)` | — | none: declare it in `provides.services` (§1.4b) |
| `services.call('<plugin>/<name>', query)` | Promise (JSON or `null`) | `services:<plugin>/<name>` (§1.4b) |
| `site.render(slot, fn)` | — | `site:render` |
| `site.data(name, fn)`, `site.part(name, fn)` | — | `site:data` (§1.20) |
| `shortcodes.add(name, fn)` | — | `shortcodes` (§1.13) |
| `site.page(path, fn)` | — | `site:pages` (§1.14) |
| `schedules.every(name, every, fn)` | — | `schedules` (§1.15) |
| `schedules.on(name, fn)`, `schedules.at(name, when, data)`, `schedules.cancel(id)` | — / Promise `{ id, runAt }` | `schedules`: one-off jobs, retried 5, 10, 20, 40 minutes (5 tries); `when` is at most a year ahead, `data` JSON up to 8 KB; a job that fails every try is kept in the dead-letter history (newest 100 per plugin) and shown in Admin → Plugins → Diagnostics (`deadJobs` in `GET /api/v1/plugins/:slug/diagnostics`) |
| `payments.checkout(input)`, `payments.getOrder(id)` | Promise | `payments:checkout` (§1.18) |
| `payments.listGateways()`, `payments.listProviders()` | Promise | `payments:checkout` |
| `payments.listCurrencies()` | Promise<string[]>: currency codes checkouts may use on this site, lower case | `payments:checkout` |
| `payments.numberFor(name, key)` | Promise<number> | `payments:checkout` |
| `payments.refund(id, amount?)`, `payments.cancelSubscription(id)` | Promise | `payments:refund` (§1.18) |
| `payments.gateway(info, handlers)` | — | `payments:gateway` (§1.18) |
| `mail.send({ to, subject, text?, html? })` | Promise | `mail:send` (§1.15) |
| `files.put(name, base64)`, `files.delete(name)`, `files.list()`, `files.signedUrl(name, { ttlSeconds, filename, maxUses })` | Promise | `files:private` (§1.19) |
| `admin.notice(id, { text, tone, capability })`, `admin.clearNotice(id)` | Promise | `admin:notices` (§1.15) |
| `cli.command(name, fn)` | — | `cli:commands` (§1.15) |
| `i18n.t(key, vars)`, `i18n.locale` | string | — (§1.15) |
| `users.setRole(userId, role)` | Promise | `users:roles:own` (§1.12) |
| `auth.can(user, capability)` | boolean | — |
| `routes.action(name, fn)` | — | `routes:action` |
| `members.has(userId, level)`, `members.list(userId)`, `members.restriction(postId)` | Promise | `members:read` (§1.21) |
| `members.grant(userId, level, options)`, `members.revoke(userId, level)`, `members.restrict(postId, levels)` | Promise | `members:grant` (§1.21) |

`posts.create({ title })` saves a draft post owned by the signed-in visitor whose request you are handling, else the first administrator. A post created from inside your `save_post` or `transition_post_status` handler does not fire those hooks again.

`options.set` stores text (pass strings — numbers/booleans are written as their text form, objects are refused; max 256 KB per value; keys are 1-128 printable characters without spaces, and may not start with `secret_`). `storage.set` stores plain JSON (a function, `NaN`/`Infinity` or a circular value is refused, not stored as `null`; max 1 MB per value, 10 MB and 1000 keys per plugin in total; `MAYO_PLUGIN_STORAGE_MAX_MB` raises the total), and `storage.get` returns that JSON as text: read it with `JSON.parse(await ctx.storage.get(key) ?? 'null')`. Private files (`ctx.files.put`) are capped at 10 MB per file, 1000 files and 100 MB per plugin in total (`MAYO_PLUGIN_FILES_MAX_MB`). Replacing a value or file with a smaller one is always allowed, even past a total, and `storage.delete(key)` removes a key so a plugin at the key cap can free room.

**Route protection.** The third argument sets who may call a route, and Mayo checks this before any plugin code runs. `GET` routes are public when it is left out. **`post`, `put`, `patch` and `delete` routes must name it**: a plugin with a write route and no `auth` option stops at activation, so a forgotten option can never open a route to everyone.

- `{ auth: 'public' }` (default for `GET`): anyone.
- `{ auth: 'user' }`: any signed-in user; visitors get 401.
- `{ auth: '<permission>' }`, such as `'settings:manage'` or `'posts:create'`: users with that permission (super-admins always pass); others get 403. Wildcards and malformed values stop activation.

Handlers get `req.user`: `{ id, username, displayName, roleId, permissions }` for a signed-in user (session or application password), or `null`. Session ids, cookies, tokens and password hashes are never passed. Use `auth` on every admin or personal-data route; never trust a user id sent in the body.

Limits: 5 s to start, 1 s per hook/filter/route call (the process is killed on timeout), 64 MB heap, crash backoff and auto-restart.

**Live reload (development):** with `NODE_ENV=development` (the default), saving a file in an active plugin's folder restarts that plugin with the new code. If you change `permissions` in `plugin.json`, the plugin is deactivated instead and must be approved again in Admin → Plugins — new permissions are never granted automatically.

### 1.4a Hooks v2: priorities and plugin-defined hooks

```js
ctx.hooks.on('save_post', handler, { priority: 20 });   // lower runs first, default 10 (-1000..1000)
ctx.hooks.off('save_post', handler);                      // remove your own handler
await ctx.hooks.emit('mayo-shop/order_paid', { orderId }); // fire YOUR hook (do_action)
const price = await ctx.filters.apply('mayo-shop/price', 100, { productId }); // run YOUR filter (apply_filters)
ctx.hooks.on('mayo-shop/order_paid', fn);                 // listen to ANOTHER plugin's hook
```

- **Declare what you fire** in `plugin.json`: `"provides": { "actions": ["order_paid"], "filters": [{ "name": "price", "description": "Final product price" }] }`. Names: lowercase letters, digits, `_`, `.`, `-` (max 64). The full name is `<your-slug>/<name>`.
- A plugin can only `emit`/`apply` hooks it declares, in its own namespace (otherwise an error). Listening to another plugin's hook needs the permission `hooks:<plugin-slug>/<name>` (approved by the admin like any permission).
- Order: priority, then registration order. Each listener keeps the 1 s limit. Payloads are JSON (max 64 KB). At most 32 hook calls per plugin can be in flight (stops loops between plugins).
- Registering the same hook several times runs each handler once (Mayo bridges one call per hook and priority).

### 1.4b Services: use another plugin's data

A plugin never reads another plugin's tables. The owner offers a **service**; other plugins call it when the admin approved it.

```json
"provides": { "services": [{ "name": "orders", "description": "Orders with customer email and items" }] }
```

```js
// Owner (my-shop): decides what to show, and checks the query like any input.
ctx.services.provide('orders', async ({ query, plugin }) => ({ items: await findOrders(query) }));

// Another plugin: permission "services:my-shop/orders" and "requires": [{ "slug": "my-shop" }]
const answer = await ctx.services.call('my-shop/orders', { page: 1 });
if (!answer) return; // my-shop is off, or it failed
```

- Names: lowercase letters, digits, `-`, `_`, starting with a letter (max 32). A service that is not declared in `plugin.json` stops activation. The admin sees the description when switching on the owner, and the permission when switching on the caller.
- The call name is exactly `<plugin>/<name>` (extra segments are refused). The query is a JSON object (max 64 KB), the answer plain JSON (max 256 KB; `NaN`/`Infinity` and functions are refused). The handler has the usual 1 s; the caller's clock stops while it waits. At most 32 calls per plugin in flight.
- `null` also means "the owner failed". When a service changes something, answer with an object such as `{ ok: true }`, and treat `null` as not done.
- **Hooks or services?** A hook tells others that something happened. A service answers a question.

### 1.5 Hooks (actions)

| Hook | Payload |
|---|---|
| `init` | `{ version }` |
| `rest_api_init` | `{ namespaces: ['mayo/v1', 'wp/v2'] }` |
| `save_post` | `{ postId, postTypeSlug, title?, status, isNew, actorId?, source? }` (`actorId`: who did it, or `null`; `source`: `rest`, `wp-rest`, `mcp`, `plugin`, …) |
| `transition_post_status` | `{ postId, postTypeSlug, oldStatus, newStatus, actorId?, source? }` |
| `record_created`, `record_updated`, `record_deleted` | `{ model, id, ownerId }` (ids only, every model) |
| `deleted_post` | `{ postId, postTypeSlug }` |
| `user_register` | `{ userId, username, email, roleId }` |
| `wp_login` | `{ userId, username, ipAddress }` |
| `wp_logout` | `{ userId }` |
| `add_attachment` | `{ mediaId, fileName, mimeType, uploadedBy }` |
| `switch_theme` | `{ slug, name }` |
| `pre_get_posts` | `{ path, isSearch }` |
| `page_view` | `{ path, referrerHost }`: a person opened a public HTML page (200, cache hits too), sent after the response; bots, prefetches, previews, `/admin` and `/api` are skipped; never the IP, cookie, user agent or query string |
| `plugins_loaded` | `{}` (after active plugins start at boot) |
| `save_post_<type>` | same as `save_post`, for one post type (e.g. `save_post_course`) |
| `before_delete_post` | `{ postId, postTypeSlug }` (awaited: the post still exists) |
| `created_term` / `delete_term` | `{ termId, taxonomy, slug, name?, parentId? }` |
| `comment_post` | `{ commentId, postId, status, authorName, userId, parentId, content }` (never the commenter's email) |
| `transition_comment_status` | `{ commentId, postId, oldStatus, newStatus }` |
| `delete_comment` | `{ commentId, postId }` |
| `edit_comment` | `{ commentId, postId, status, authorName, content }` (a moderator edited the words/name; never the commenter's email) |
| `profile_update` | `{ userId, username, displayName, roleId, status }` |
| `set_user_role` | `{ userId, oldRole, newRole }` |
| `delete_user` | `{ userId, roleId }` |
| `password_reset` | `{ userId }` |
| `wp_login_failed` | `{ reason, ip }` (never the password) |
| `delete_attachment` | `{ mediaId }` | Fires when a media file is deleted for good (purged from the trash), not when it is moved to the trash |
| `form_submitted` | `{ form, submissionId, fields }`: **visitors' entered data** (the stored field values only — stray keys, the honeypot and spam submissions are not sent); the approval screen says so |
| `updated_option` | `{ keys }` (setting keys only, never values) |
| `job_failed` | `{ jobId, type, attempts, dead, error, code? }` (`code: 'JOB_TIMEOUT'` when the per-type run limit passed) |
| `wp_mail_failed` | `{ subject, error }` |
| `activated_plugin` / `deactivated_plugin` | `{ slug, isBuiltin }` |
| `privacy_erase` | `{ email, userId }`: an admin erased this person (awaited); delete what your plugin holds about them. The approval screen says the email is shared |
| `consent_changed` | `{ choice }` (`accepted` / `declined` / `reset`): a visitor answered the cookie-consent form; the choice only, never who they are |

Core actions fire after the change succeeded and never delay or break the request (except `before_delete_post`, which runs before the delete). Payloads carry ids and names, never passwords, tokens or secret settings.

### 1.6 Filters

| Filter | Value | Notes |
|---|---|---|
| `the_title` | string | Tags are stripped from the result |
| `the_content` | editor blocks (array) on the public site and `/api/v1/content`; HTML string in `/wp-json` | A returned string is sanitised (allowlist) |
| `the_excerpt` | string | |
| `privacy_export_data` | object | Add what your plugin holds about the person being exported; context is `{ email, userId }`. Return the object with your key added |
| `wp_head`, `wp_footer` | HTML string | Result is sanitised: `wp_head` keeps only `<meta name/property content>` tags; `wp_footer` uses the content allowlist (no scripts, no event handlers) |

<!-- example:the_content -->
```js
ctx.filters.on('the_content', (value) => {
  if (typeof value === 'string') return value + '<p>Thanks for reading!</p>';
  return [...value, { type: 'paragraph', content: [{ type: 'text', text: 'Thanks for reading!' }] }];
});
```

Return the same kind of value you received. A string returned for blocks replaces the whole post body, without its images and layout. HTML template themes do not run `the_title`, `the_content` or `the_excerpt`. To add HTML after a post, use the `post:after-content` slot with `ctx.site.render` (permission `site:render`).


**Sitemap:** `sitemap_urls` (needs `hooks:sitemap_urls`; value: the addresses plugins have added so far, starting empty) adds a plugin's own pages — a shop's products, a course list — to `/sitemap.xml`. Return `[{ path: '/shop/mug', lastmod?, image? }]` (append to the value you received). Paths must be on this site (Mayo's own `/admin`, `/api`, … are refused), `image` is `/uploads/…` or an https address; entries are checked, de-duplicated and capped at 10,000, and they count towards the sitemap files like posts do. Every sitemap file also answers gzipped at the same address plus `.gz` (`/sitemap.xml.gz`, `/sitemap-2.xml.gz`). Feeds page with `?page=N` (20 posts a page, previous/next links in RSS/Atom, `next_url` in JSON Feed; a junk page answers 400). `/.well-known/tdmrep.json` carries the site's text-and-data-mining reservation, following the indexing and AI-crawler settings like robots.txt does.

**Discovery documents:** every site answers `/opensearch.xml`, `/manifest.webmanifest`, `/humans.txt`, `/sitemap.xsl` (the human-readable sitemap stylesheet) and oEmbed at `/oembed?url=<address>&format=json|xml` (also `/wp-json/oembed/1.0/embed`). oEmbed describes public published posts and pages only (`type: "link"`, title, author name/address, provider, featured-image thumbnail); draft, members-only, password and future-dated content answers 404, as does an address on another host. These addresses are reserved: redirects, pages and plugin routes cannot shadow them. The `page_view` hook does not fire for a visitor sending `DNT: 1` or `Sec-GPC: 1`.

**Feed directory, Markdown versions and prefetch:** `/opml.xml` lists the site, category, tag and author feeds that hold a public live post (OPML 2.0, for feed-reader import). Every public post or page also answers as Markdown at `/post/<slug>.md`, `/<page>.md` or `/<type>/<slug>.md` (front matter with title/canonical/dates/author, `X-Robots-Tag: noindex`, canonical `Link` header; locked, draft and future-dated content 404s). Public HTML sends `Speculation-Rules: "/speculation-rules.json"` so browsers may prefetch likely next pages at moderate eagerness (never admin/API/search/sign-in, query-string, download or `rel="nofollow"` links; prefetch only, never prerender). These addresses are core-owned: plugin pages, developer routes and redirects cannot claim `/opml.xml`, `/speculation-rules.json` or a `*.md` address.

**API discovery:** `GET /.well-known/api-catalog` (RFC 9727) names the REST API and where its OpenAPI description, human documentation and status live; the description and docs answers link back to it (`rel="api-catalog"`). The address is core-owned, like `/robots.txt`.

**Discovery documents (core-owned addresses):** `/.well-known/passkey-endpoints` (where a signed-in user adds or manages a passkey), `/.well-known/nodeinfo` + `/nodeinfo/2.1` (software, version, open-registration flag and usage counts; `protocols` stays empty — Mayo is not a federation server) and `/.well-known/webfinger?resource=acct:<user>@<site>` (a public author's profile, feed and avatar addresses, only for an active author with a public post, never an email). Pages, redirects and plugin routes cannot claim these addresses.
**Sitemap:** `sitemap_urls` (needs `hooks:sitemap_urls`; value: the addresses plugins have added so far, starting empty) adds a plugin's own pages — a shop's products, a course list — to `/sitemap.xml`. Return `[{ path: '/shop/mug', lastmod?, image? }]` (append to the value you received). Paths must be on this site (Mayo's own `/admin`, `/api`, … are refused), `image` is `/uploads/…` or an https address; entries are checked, de-duplicated and capped at 10,000, and they count towards the sitemap files like posts do. A post's featured image is listed with its alt text as `<image:caption>`. Core also answers `/.well-known/host-meta` (XRD) and `/.well-known/host-meta.json` (JRD) with the `lrdd` template of this site's WebFinger endpoint; both addresses are core-owned, like `/.well-known/security.txt`.
**Feeds and public documents:** every public list has RSS, Atom and JSON feeds — the site (`/feed.xml`), a category, tag or author (`/category/<slug>/feed.xml`, …), a date period (`/2026/12/feed.xml`) and a search (`/search/feed.xml?q=…`, public posts only, rate-limited like the search page). Archive pages advertise their own feed in the head through `<MayoHead />` and the default theme. An active author with a published public post also has a contact card at `/author/<username>.vcf` (vCard: name, archive and feed addresses, public picture, never an email). Legacy WordPress addresses redirect to Mayo's own (`/wp-rss.php` → `/feed.xml`, `/wp-signup.php` → `/register`, `/wp-content/uploads/…` → `/uploads/…`, `/index.php` → `/` keeping its query); `/wp-cron.php`, `/wp-trackback.php` and `/wp-mail.php` answer 410 and `/wp-comments-post.php` 405. These addresses, the date/search feeds and the author cards are core-owned: a page, redirect or plugin route cannot claim them. Feed, sitemap and robots documents send `X-Robots-Tag: noindex, follow`.
**Sitemap:** `sitemap_urls` (needs `hooks:sitemap_urls`; value: the addresses plugins have added so far, starting empty) adds a plugin's own pages — a shop's products, a course list — to `/sitemap.xml`. Return `[{ path: '/shop/mug', lastmod?, image? }]` (append to the value you received). Paths must be on this site (Mayo's own `/admin`, `/api`, … are refused), `image` is `/uploads/…` or an https address; entries are checked, de-duplicated and capped at 10,000, and they count towards the sitemap files like posts do.
**Sitemap:** `sitemap_urls` (needs `hooks:sitemap_urls`; value: the addresses plugins have added so far, starting empty) adds a plugin's own pages — a shop's products, a course list — to `/sitemap.xml`. Return `[{ path: '/shop/mug', lastmod?, image? }]` (append to the value you received). Paths must be on this site (Mayo's own `/admin`, `/api`, … are refused), `image` is `/uploads/…` or an https address; entries are checked, de-duplicated and capped at 10,000, and they count towards the sitemap files like posts do. The same addresses answer as plain text at `/sitemap.txt` (`/sitemap-2.txt`, … past one file), one address per line. Legacy desktop-editor discovery (`/rsd.xml`, `/wlwmanifest.xml`) answers 410: there is no editor endpoint to describe. JSON feeds carry a feed-level `authors` list (the distinct authors of the listed posts, archive addresses only) and an author Atom feed names its author; `<MayoHead />` and the default theme print `<meta name="author">` and `<link rel="sitemap">`.

**More filters (wave 1):** `wp_nav_menu_items` (value: the menu links `[{ label, href, children? }]`, context `{ location }`; the result is checked: safe hrefs, labels max 100, one submenu level, max 50 links; every theme type) and `comment_text` (value: an approved comment's text, context `{ commentId, postId }`; plain text out, tags are removed).

**`pre_comment_approved`** (for spam filters): runs when a comment is submitted, before it is saved. Value: the status Mayo chose (`pending` when moderation is on, `approved` for editors and up or when it is off). Context: `{ postId, authorName, content, parentId, userId }`, never the commenter's email or IP address. Return `pending`, `approved` or `spam`; anything else (or an error) keeps Mayo's choice. A `spam` comment sends no mail to the post's author, and the sender sees the usual "awaiting moderation" answer. `comment_post` then fires with the final status.

```js
ctx.filters.on('pre_comment_approved', (status, c) => (/casino|crypto bonus/i.test(c.content) ? 'spam' : status));
```

**Email layout:** `email_html` (needs `hooks:email_html`; value: the HTML part of an outgoing email, context `{ subject }`, never the recipient). Use it for a site-wide email look (header, footer, unsubscribe link) on every HTML email, core and plugin. The result is sanitised with the email allowlist (see **Email** in §1.15); a non-string or empty result keeps the original HTML. The plain-text twin is not changed, and plain-text-only emails never run this filter.

### 1.7 Public-site slots (`site:render`)

A plugin with the approved `site:render` permission can add output to public pages:

```js
ctx.site.render('post:after-content', (context) => `<p>Thanks for reading ${context.post.title}</p>`);
ctx.site.render('head', () => '<meta name="example-verification" content="abc123">');
```

| Slot | Where | Allowed output |
|---|---|---|
| `head` | end of `<head>` | only `<meta name="…" content="…">` / `<meta property="…" content="…">` (no `http-equiv`, scripts, styles or links) |
| `body:start` | first thing in `<body>` | the `the_content` allowlist: `p`, `a[href]`, `strong`, `em`, `code`, `ul`, `ol`, `li`, `br`, `span[class]`, `h1`–`h6`, `blockquote`, `pre`, `s` |
| `body:end` | last thing in `<body>` | same allowlist |
| `post:after-content` | after the body of a single post or page | same allowlist |

- **Handler:** `(context: { slot, path, url, consent, post? }) => string | Promise<string>`. `consent` is the visitor's cookie choice: `'accepted'`, `'declined'` or `null` (not chosen yet; see **Cookie consent** below), and `consentCategories` lists the optional categories they allowed (`functional`, `analytics`, `marketing`), or `null` before they choose. `post` is `{ id, type, slug, title }` on single posts/pages; plugins never receive the body. For a members-only post the visitor cannot read, `post:after-content` is not called.
- **Sanitising:** each plugin's output is sanitised on its own on the server, then joined in activation order. Scripts, event handlers, `style`, `iframe`, `img`, `form` etc. are removed (CSP stays `script-src 'self'`).
- **Failures:** the same rules as other hooks: 1 s per call (the process is killed and the failure counted), a thrown error is logged and skipped, crash backoff, and after 3 crashes in 60 s a rest (15 s, doubling to 5 min) before it starts again; the plugin is never switched off for good, and its routes answer 503 meanwhile. The page always renders.
- **Where it renders:** the default theme, HTML-template themes (injected before `</head>`, after `<body…>`, before `</body>`, and after the post article) and Astro themes through `getSlot()` (2.4); `<MayoHead />` renders `head` and `<MayoFooter />` renders `body:end` for you.
- Activating or deactivating a plugin clears the page cache.

**Cookie consent.** Plugins cannot run scripts or render forms, so Mayo keeps the choice itself:

```js
ctx.site.render('body:end', () => ({
  consentBanner: { text: 'We use cookies for visitor statistics.', acceptLabel: 'Accept', declineLabel: 'Decline', policyUrl: '/privacy', settingsLabel: 'Cookie settings' },
}));
ctx.site.render('head', (c) => (c.consent === 'accepted' ? '<meta name="stats" content="on">' : ''));
```

- A `body:start` or `body:end` handler may answer `{ consentBanner: {...} }` (optionally with `html` next to it). Mayo builds the banner: `<section class="mayo-consent">` with a plain form (no JavaScript) that posts to `POST /api/v1/consent`. Every text is escaped and shortened; `policyUrl` goes through the normal link check. The banner shows only while the visitor has not chosen; afterwards, when `settingsLabel` is set, a small `<form class="mayo-consent-settings">` button lets them reset their choice. Themes style both classes. In other slots a banner answer renders nothing.
- `POST /api/v1/consent` (form fields `choice` = `accepted` | `declined` | `reset`, `back` = the page path) stores the choice in the `mayo_consent` cookie (http-only, `SameSite=Lax`, `Secure` on https, about six months) and answers `303` back to `back`. Only a local path is accepted for `back` (anything else goes to `/`), and a form sent from another site (Origin or Referer not this site) is refused with `403`.
- Every slot handler sees the choice as `context.consent` and the allowed categories as `context.consentCategories`. Load anything that needs consent only when it is `'accepted'`, or check the one category you need.
- Categories: add `categories: true` (or a list such as `['analytics']`) to the banner and Mayo adds one tick-box per category plus a "Save choices" button (`choice=custom`, ticked boxes sent as `category`). Necessary cookies are always on. Accept-all allows every category and decline allows none; a partial choice stores the ticked categories in `mayo_consent_categories` and keeps `mayo_consent` at `declined`, so code that only knows accepted/declined loads nothing optional on a partial yes.
- Browser code: load `/mayo-consent.js` and read `window.mayoConsent` (`{ choice, categories, has(category) }`, `necessary` always included once chosen; a `mayo-consent` event fires on `window` when it loads). The cookies stay http-only; the script is served per visitor with `Cache-Control: private, no-store`.
- Every slot handler sees the choice as `context.consent`. Load anything that needs consent only when it is `'accepted'`.
- Category-registered scripts: a `head` or `body:end` handler may answer `{ scripts: [{ src, category }] }` (optionally with `html`/`consentBanner` next to it), where `category` is `necessary`, `functional`, `analytics` or `marketing`. Mayo emits `<script defer>` only when the visitor's choice allows that category (`necessary` always; `accepted` allows all; declined or no choice allows only `necessary`), so a gated script is absent from the HTML before consent. `src` must be a same-site `.js` path (serve the file from `/plugin-assets/<slug>/…`); anything else is dropped. At most 10 scripts per handler answer.
- A browser sending `Sec-GPC: 1` (Global Privacy Control) with no stored choice counts as `'declined'`; an explicit cookie choice always wins. `GET /.well-known/gpc.json` declares that Mayo honours the signal.
- The page cache keeps one copy per choice. A CDN in front of Mayo must also bypass or vary its cache on the `mayo_consent` cookie, or visitors may see the other copy.

### 1.8 Route actions (`routes:action`)

A plugin with the approved `routes:action` permission can provide named actions that an admin attaches to a no-code route (Admin → Routes, action "Plugin action", value `<plugin-slug>/<name>`; developer-guide §5):

```js
ctx.routes.action('hello', async (request) => {
  // request: { method, path, params, query, body, viewer: { isMember, roleId } }
  return { html: '<h1>Hello</h1>' };       // or { status: 201, json: {...} } or { redirect: '/thanks' }
});
```

- **Name:** lowercase letters, digits, `-`, `_` (max 40). Anything else, or a missing permission, stops activation.
- **Request:** only method, path, route params, string query parameters, the parsed body (POST routes) and `viewer` (`isMember`, `roleId`). Never cookies, headers or tokens.
- **Result:** `{ status?, json }` (status 200–599); `{ status?, html }`: sanitised with the `the_content` allowlist and wrapped in a minimal page; `{ redirect }`: a site path or http(s) URL (same checks as Redirects). Anything else is a 500 page.
- **Failures:** 1 s per call (the process is killed and restarted with backoff); a thrown error or timeout counts as a plugin failure and the visitor gets a generic 500 page; 3 crashes in 60 s deactivate the plugin. While the plugin is inactive the route answers 503.
- **Only listed when running:** Admin → Routes offers an action only while its plugin is active with the approved permission, and saving a route checks it.
- **Custom code:** each route in Admin → Routes has a button that downloads a ready plugin skeleton (`GET /api/v1/routes/:id/plugin.zip`: `plugin.json` with only `routes:action`, `index.cjs` with one handler). Upload it in Admin → Plugins, approve, then pick `<slug>/handle` for the route. Mayo never runs code typed into the admin.

### 1.9 Admin menus and pages (`admin` in `plugin.json`)

Plugins add sidebar sections and admin screens by **describing** them; Mayo renders them with its own components. No plugin code or HTML runs in the admin. No extra permission is needed beyond `rest:register` for the routes the page calls.

```json
"admin": {
  "menu": [
    { "id": "support", "label": "Support", "icon": "users", "position": 20, "capability": "settings:manage",
      "children": [
        { "id": "tickets", "label": "Tickets", "page": "tickets" },
        { "id": "help", "label": "Help", "page": "help", "capability": "user" }
      ] }
  ],
  "pages": {
    "tickets": { "title": "Tickets", "components": [
      { "type": "stats", "source": "rest:/stats" },
      { "type": "form", "title": "New ticket", "fields": [ { "key": "subject", "label": "Subject", "type": "text", "required": true } ],
        "submit": { "label": "Create", "method": "post", "path": "rest:/tickets" } },
      { "type": "table", "source": "rest:/tickets", "columns": ["id", "subject", { "key": "status", "label": "State" }],
        "rowActions": [ { "label": "Delete", "method": "delete", "path": "rest:/tickets/:id", "confirm": "Delete it?", "tone": "danger" } ] }
    ] },
    "help": { "title": "Help", "capability": "user", "components": [ { "type": "markdown", "text": "# Help\n\nUse **Tickets** to…" } ] }
  }
}
```

- **Menu:** up to 5 top-level items per plugin, each a sidebar section with its children (or one `page`). A child opens a `page`, or with `"model": "ticket"` the full list/search/create/edit screen of one of the plugin's own models (§1.10; access checked by `model:<slug>:*` permissions). That model is then not listed again under Data. `icon` uses the post type icon names (`users`, `shopping-bag`, `calendar`, …). Lower `position` comes first.
- **Who sees it:** `capability` is `"user"` or one permission; default `"settings:manage"`. A child inherits its parent's; a page's own `capability` must also pass. Hidden pages are not sent to the browser at all (`GET /api/v1/plugins/admin-pages`).
- **Reading the surfaces:** `GET /api/v1/plugins/admin-pages`, `/blocks` and `/notices` are for signed-in users and answer per user (menus and notices are permission-filtered), so they send `Cache-Control: private, no-cache` and an `ETag`; send it back as `If-None-Match` to get 304 when nothing changed. Each accepts `?plugin=<slug>` to answer for one plugin only (an unknown slug is an empty answer, not a 404; a malformed slug, a repeated parameter or any other query key is 400 with `error.details`).
- **Data:** `source` and `path` must be `rest:/…` on the plugin's own API (`/api/v1/<slug>/…`); other hosts, other APIs, query strings and `..` are rejected at upload. **Protect those routes with `auth`** (§1.4): hiding a menu item is not access control.
- **Components:** `markdown` (headings, lists, **bold**, `code`, http(s) links; no HTML), `notice` (`info|success|warning|error`), `stats` (GET returns `[{ label, value }]` or `{ items }`), `table` (GET returns an array or `{ items, total }` — when `total` is present, pagination controls are shown; optional `search: true` adds a debounced search box and `pageSize` sets the page limit, default `20`, max `100`, sent as `?page=<n>&limit=<pageSize>&search=<text>`; `columns` may use dot paths; `rowActions` call `path` with `:id` replaced by the row's `rowKey`, default `id`; POST/PUT/PATCH send `{ id }`), `form` (fields `text|textarea|number|boolean|select|email|url|date`; optional `source` GET supplies starting values; submits JSON to `submit.path`; when the answer has a `message` text of up to 300 characters it is shown instead of "Saved."), `download` (`label`, `path`, optional `help`: a link that downloads what the GET route answers with `res.file`), `chart` (`kind`: `bar|line`; GET returns an array or `{ items }`; `labelKey` default `"label"`, `valueKey` default `"value"`; up to 200 points, rendered as an accessible SVG with text summary), `detail` (GET returns one object; optional `fields: [{ key, label }]` — otherwise shows all top-level scalar keys not starting with `_`; optional `actions` same shape as `rowActions`), `tabs` (up to 6 tabs, each with `id`, `label`, and up to 10 non-tab `components`; accessible keyboard navigation). After a form or action succeeds, the page's data reloads. Error bodies `{ "error": "message" }` are shown to the user.

```json
{ "type": "table", "title": "Orders", "source": "rest:/orders", "search": true, "pageSize": 20, "columns": ["id", "customer", "total"] }
{ "type": "chart", "title": "Daily orders", "source": "rest:/orders/daily", "kind": "bar", "labelKey": "day", "valueKey": "count" }
{ "type": "detail", "title": "Store profile", "source": "rest:/profile", "fields": [{ "key": "name", "label": "Name" }],
  "actions": [{ "label": "Sync", "method": "post", "path": "rest:/profile/sync", "confirm": "Sync now?" }] }
{ "type": "tabs", "tabs": [
  { "id": "summary", "label": "Summary", "components": [{ "type": "stats", "source": "rest:/stats" }] },
  { "id": "chart", "label": "Trend", "components": [{ "type": "chart", "source": "rest:/orders/daily", "kind": "line" }] }
] }
```

Example paged + searchable plugin route:

```js
r.get('/orders', async (req, res) => {
  const page = Math.max(1, Number(req.query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 20)));
  const search = String(req.query.search ?? '');
  const result = await ctx.models.list('order', { page, limit, search });
  res.json({ items: result.items, total: result.total });
}, { auth: 'settings:manage' });
```
- Pages open at `/admin/p/<slug>/<page>`.

### 1.10 Plugin models (`models` in `plugin.json`, permission `models:own`)

A plugin declares its own tables in the Model Builder format (same field types, validation and relations as Admin → Models). The `slug` is a short name; the real model is `<plugin>_<name>` with dashes turned into underscores (`help-desk` + `ticket` → table `m_help_desk_ticket`), at most 24 characters.

```json
"permissions": ["rest:register", "models:own"],
"models": [
  { "slug": "customer", "label": "Customers", "fields": [ { "name": "name", "label": "Name", "type": "text", "required": true } ] },
  { "slug": "ticket", "label": "Tickets", "fields": [
    { "name": "subject", "label": "Subject", "type": "text", "required": true },
    { "name": "priority", "label": "Priority", "type": "select", "options": ["low", "high"] },
    { "name": "customer", "label": "Customer", "type": "belongsTo", "target": "customer" } ] }
]
```

- **Checked at upload:** valid Model Builder definitions, `models:own` requested, relations only to the plugin's own models (by short name), at most 20 models.
- **Created at activation** (when the admin approves), through Model Builder: same DDL, audit log and `model:<slug>:*` permissions. They are **plugin-owned**: Admin → Models and the `models/` folder cannot change them.
- **Upgrades:** a new version that adds models or fields applies on activation. Removing or renaming a field or model can delete records, so activation answers `409 DATA_CHANGE_CONFIRMATION` with the impact; the admin confirms (`confirmDataChanges: true`, Admin → Plugins asks) and a full backup is taken first.
- **Deactivating keeps** the tables and records. **Uninstalling** (Admin → Plugins → delete) asks: keep the data (default; reinstalling the plugin finds the records again) or delete it too (`DELETE /api/v1/plugins/<slug>?deleteData=true`, a full backup is taken first).
- **In code:** `await ctx.models.create('ticket', { subject: 'Hi' })`, `ctx.models.list('ticket', { where: { priority: 'high' }, sort: '-created_at', limit: 20 })` → `{ items, total, page, limit }`. Only the plugin's own models; validation errors name the fields. Protect routes that expose records with `auth` (§1.4).

### 1.11 Capabilities (`capabilities` in `plugin.json`)

A plugin adds its own permissions, like capabilities in other CMSs. No extra permission is needed.

```json
"capabilities": [
  { "name": "manage", "description": "Manage help desk tickets", "roles": ["admin", "editor"] }
]
```

- The permission id is `<plugin-slug>:<name>` (`help-desk:manage`). Use it in route `auth` (§1.4) and in admin menu/page `capability` (§1.9); handlers see it in `req.user.permissions`.
- Created when the plugin is activated. `roles` (existing roles only) get it **only when it is first created**; after that Admin → Users & Roles decides, also across updates. Super-admins always pass.
- A capability the plugin no longer declares is removed on the next activation; uninstalling removes them all.
- A plugin can never take over a permission it did not create (`409 CAPABILITY_CONFLICT`), e.g. a plugin called `posts` declaring `create`.

### 1.12 Roles (`roles` in `plugin.json`)

```json
"capabilities": [ { "name": "learn", "description": "Take courses" } ],
"roles": [ { "name": "student", "label": "Student", "capabilities": ["lms:learn", "posts:read"] } ]
```

- Role id `<plugin-slug>-<name>` (`lms-student`), created at activation and shown in Admin → Users & Roles.
- A plugin role may hold **only the plugin's own capabilities and what Subscriber has**, so it is never more powerful than "Subscriber + this plugin". Anything else stops activation (`ROLE_CAPABILITY_NOT_ALLOWED`); wider permissions added later in the roles editor are removed on the next activation.
- `await ctx.users.setRole(userId, 'student')` (permission `users:roles:own`) moves a user between `subscriber` and the plugin's own roles only; it never touches users with any other role.
- `ctx.auth.can(req.user, 'lms:learn')` checks a permission (super-admins always pass).
- Roles the plugin no longer declares are removed on the next activation; uninstalling removes them all. Their users become Subscribers.

### 1.13 Shortcodes (`shortcodes`)

```js
ctx.shortcodes.add('pricing', ({ attrs, post }) => `<p>Plan ${attrs.plan}</p>`);
```

- Editors write `[pricing plan="pro"]` **as its own paragraph** in a post or page, or add the **Shortcode** element in the visual editor and type it in its settings. Mayo replaces it with your HTML on the public site (every theme type), in the REST API (as a `rawHtml` block) and in the WordPress API.
- Attributes: `a="1"`, `a='1'`, `a=1`, or bare `a` (= `"true"`); all values are strings (max 20 attributes, 500 characters each). The handler also gets basic fields of the post (`id, slug, title, type`), never its body, or `null`.
- Output is **always sanitised** with the plugin allowlist (no scripts, styles, event handlers or `javascript:` URLs). **Images:** shortcodes, theme parts (§1.20) and public pages (§1.14) may also use `<figure class>`, `<figcaption>` and `<img>` whose `src` is one of the site's own uploads (`/uploads/…`; no other host, query or `..`). Only `src`, `alt`, `width` and `height` are kept, and Mayo adds `loading="lazy"`; an image from anywhere else is removed. At most 20 shortcodes per post; each call has the usual 1 s limit, and a failing plugin renders nothing.
- Names are `[a-z][a-z0-9_-]{0,31}` and unique across plugins: activating a second plugin with the same name fails. Unknown shortcodes and shortcodes inside other text stay as plain text.

**Post editor blocks (`blocks` in `plugin.json`).** A block is a settings form for one of your shortcodes. Editors click **Plugin block** in the post editor, pick it, fill the form in Mayo's own dialog, and Mayo inserts the shortcode as its own paragraph; it renders exactly like the shortcode.

```json
"blocks": [ { "name": "pricing-box", "label": "Pricing box", "description": "A price card for one plan.", "shortcode": "pricing",
  "fields": [ { "key": "plan", "label": "Plan", "type": "select", "options": ["Starter", "Pro"], "required": true },
              { "key": "price", "label": "Price", "default": "$29" },
              { "key": "featured", "label": "Highlight it", "type": "boolean" } ] } ]
```

Field types: `text` (default), `number`, `select`, `boolean` (Yes adds a bare `featured`, read as `"true"`). Up to 20 blocks and 20 fields each; field keys and select options must be unique, only select fields have options, and a select/number/boolean default must fit its type. A block is offered only while its plugin is active and has registered that shortcode (`GET /api/v1/plugins/blocks`). Blocks are listed on the approval screen.
Field types: `text` (default), `number`, `select`, `boolean` (Yes adds a bare `featured`, read as `"true"`). Up to 20 blocks and 20 fields each; the editor inserts at most 20 attributes, skips a damaged/duplicate field key, a `select` value outside its options and a non-numeric `number` value, and inserts nothing for a shortcode name outside `[a-z][a-z0-9_-]{0,31}`. A block is offered only while its plugin is active and has registered that shortcode (`GET /api/v1/plugins/blocks`). Blocks are listed on the approval screen.

### 1.14 Public pages (`site:pages`)

```js
ctx.site.page('/cart', ({ user, query }) => ({ title: 'Your cart', html: '<p>…</p>' }));
ctx.site.page('/shop/:item', ({ params }) => ({ title: params.item, html: '…' }));
ctx.site.page('/checkout', () => ({ redirect: '/cart' }));
```

- Shown as a **page inside the active theme** (Default theme, Astro themes and premium themes via `resolveRoute`, HTML-template themes via `post.html`), with its header, menus, footer and Theme Builder layout. Return `{ title, html, status? }` (`status: 404` shows it as not found) or `{ redirect: '/same-site/path' }`.
- The handler gets `{ path, params, query, user, visitor }` (`user` like `req.user`, or null).
- **`visitor`** (permission `site:session`): a stable id for this browser, different for every plugin, for things like a cart. It is null without the permission; it is not proof of who someone is. Mayo sets one `mayo_visitor` cookie (HttpOnly, 30 days) only on the pages and routes of such plugins. Route handlers get it as `req.visitor`. If the browser sends two cookies with that name (for example one set for another path), the value is ambiguous and `visitor` is null rather than trusting the first.
- **`sections`**: `[{ image: { src: '/uploads/…', alt }, html }]` shown after `html`. Images must be the site's own uploads (in `html` too: local `<img>` like shortcodes, §1.13). HTML is sanitised with the plugin allowlist; responses are `Cache-Control: private, no-store`.
- **`after`**: the same format as `sections`, shown below the forms: reviews and related items, so the main button stays near the top.
- **`view`**: a finished page from plain data (below). It replaces `html`, `sections` and `forms`; keep those too if your plugin must also run on a Mayo without views.
- **`seo`**: plain search-engine fields Mayo checks and prints in the head itself (Default and HTML-template themes, and Astro themes through `<MayoHead />`): `{ title, description, image, canonical, product, breadcrumbs }`. `image` is `/uploads/…` or an https address, used for shared links only (it is not the cover picture of the page); `canonical` is a same-site path (off-site canonicals are dropped); `breadcrumbs` is `[{ name, path }]`. `product: { name?, description?, image?, sku?, brand?, price, currency, availability: 'in_stock' | 'out_of_stock' | 'preorder', ratingValue?, reviewCount? }` becomes schema.org Product + Offer JSON-LD built by Mayo — give the price and stock a visitor sees, as a plain number or decimal string and an ISO 4217 currency; a bad price or currency prints no structured data at all. Raw JSON-LD text is never accepted. SEO is ignored on a `status: 404` page. To list such pages in the sitemap, use the `sitemap_urls` filter.
- **Real content wins:** a published page, post or archive at the same address is shown instead. Paths are lowercase segments with up to 4 `:param`s; Mayo's own paths (`/admin`, `/api`, `/wp-json`, `/uploads`, `/search`, `/category`, `/tag`, `/login`, `/feed`, …) are refused, each path belongs to one plugin, and a path a developer route (`routes.ts`) or a no-code route (Admin → Routes) already answers with GET is refused at activation (same shape counts: `/courses/:id` clashes with `/courses/:slug`).
- Astro themes need `route.redirect` / `route.pluginPage` handled in their router: the generated router and the premium themes' shared router do this; rebuild older theme builds.

Archive, category and tag routes show 50 posts per page (`?page=N`); the route has `page` and `hasNextPage` for your "Newer" and "Older" links.

**Finished pages (`view`).** Return data and Mayo prints the page with its own parts, in the colours, fonts and corners of the active theme, for wide and small screens:

```js
ctx.site.page('/shop', () => ({ title: 'Shop', view: {
  type: 'product-list',
  count: '2 products',
  items: [{ title: 'Mug', url: '/shop/mug', price: '$20', image: { src: '/uploads/mug.png', alt: 'White mug' },
            add: { action: '/add', values: { handle: 'mug' } } }],
} }));
```

| `type` | What it shows | Main fields |
|---|---|---|
| `product-list` | cards, filters, sorting, pages | `items`, `count`, `intro`, `filters: [{ title, links }]`, `form` (a GET form; a field named `sort` stands above the list), `pages`, `empty` |
| `product` | pictures, price, options, buy button | `title`, `crumbs`, `price`, `was`, `badge`, `images`, `lead`, `buy: { action, values, options, quantity }`, `link`, `stock`, `facts`, `about`, `parts`, `related` |
| `cart` | lines with quantities, sums, next step | `count`, `lines` (with `update`), `sums`, `forms`, `checkout`, `back`, `notes`, `also`, `empty` |
| `checkout` | one form in groups beside the order | `steps`, `form: { action, submit, groups }`, `lines`, `sums`, `notes`, `back` |
| `order` | status, progress, items, addresses | `status`, `facts`, `steps`, `lines`, `sums`, `blocks`, `forms`, `links` |
| `account` | a menu with rows, cards and forms | `menu`, `rows`, `cards`, `forms`, `empty` |
| `plan-list` | plans side by side | `plans: [{ title, price, period, note, features, badge, current, link \| buy: { action, label, values } }]`, `forms` (when joining needs a field), `intro`, `notes`, `facts`, `empty` |
| `course-list` | course cards with meta and progress | `items` (cards plus `meta: [text]` and `progress: 0-100`), `count`, `intro`, `pages`, `empty` |
| `course` | cover, price, progress, lessons | `title`, `crumbs`, `image`, `lead`, `meta`, `price`, `progress: { percent, label }`, `link` or `enroll: { action, label, values }`, `forms` (when enrolling needs a field), `lessons: [{ title, url, note, done, locked }]`, `about`, `related` |
| `lesson` | text, files, forms, side list, next lesson | `title`, `crumbs`, `image`, `body` (text), `files`, `forms`, `side: { title, progress, lessons }`, `prev`, `next` |
| `booking` | services, days, times and one form | `title`, `intro`, `steps`, `services`, `days: { title, links }`, `slots: { title, links: [{ label, url, disabled }] }`, `form`, `sums`, `empty` |

The exact fields are the type `MayoPageView` in `mayocms/plugin`. Rules:

- **A `view` replaces `html`, `sections` and `forms`.** Put every form the page needs into the view itself, or its button is gone.
- `notes` are `[{ text, tone: 'info' | 'error', link: { label, url } }]`; `link` is optional and says where the reader can put it right (for example "Sign in").
- Every value is text and is printed escaped; there is no HTML in a view. Prices are the text you want shown.
- Pictures must be the site's own `/uploads/...`; links are paths on this site or `https://`. A picture, card button or link that breaks a rule is left out; if the view itself is not valid, the page shows its `html` and the server log says which field is wrong.
- `action` is one of your own routes, as in §1.15a, and the route must check every value. Field types there also include `tel` and `radio`; `options` are `[{ value, label, note? }]` or plain texts, `width` is `full`, `half` or `third`, and `error` shows a message at the field after you refused the form.
- `after` still works and stands below the view.

**Cart drawer.** When your plugin's page at `/cart` returns a `cart` view, Mayo shows the number of items on every link to `/cart` in the theme's header and opens the cart in a side drawer, also after "Add to cart". The route behind an "add" or `update` action must redirect to `/cart` when it worked; any other address is opened as a page (for example when an option is missing). For the drawer your `/cart` handler is called with `drawer: true`: do not treat that as a visit to the cart page. Each visitor gets only their own cart (`visitor`, permission `site:session`), never from a cache. Without JavaScript the same links and forms work as normal pages. The script is Mayo's; plugins still cannot send any.

### 1.15 Schedules, email, notices, lifecycle, CLI and translations

```js
module.exports = {
  register(ctx) {
    ctx.schedules.every('digest', '1h', async () => { /* … */ });            // schedules
    await ctx.mail.send({ to, subject: ctx.i18n.t('subject', { n: 3 }), text }); // mail:send
    ctx.cli.command('reindex', ({ args }) => 'Done');                           // cli:commands
  },
  async activate(ctx, { version, previousVersion }) { /* first install or update */ },
  async deactivate(ctx) { /* before it stops */ },
};
```

- **Schedules** (`schedules`): every `5m`, `15m`, `30m`, `1h`, `6h`, `12h`, `1d` or `1w` while the plugin is active (max 10 per plugin). The last run time is stored, so restarts keep the cadence; runs never overlap; each call has the usual 1 s limit. One-off jobs (`schedules.on`/`at`/`cancel`) wait while the plugin is off and are retried 5, 10, 20, 40 minutes (5 tries); a job that exhausts its tries lands in the dead-letter history, and an admin can queue it again or discard it (`POST`/`DELETE /api/v1/plugins/<slug>/diagnostics/dead-jobs/<id>[/retry]`, `plugins:manage`, audited). Declare job names in `plugin.json` `jobs` so the consent screen shows them; undeclared names are then refused.
- **Email** (`mail:send`): plain text, safe HTML or both. `html` (max 100 000 characters) is sanitised with the strict content allowlist: headings, paragraphs, lists, tables, bold/italic/code, blockquotes and links to absolute `http`, `https` or `mailto` URLs; scripts, styles, images, forms and every other attribute are removed, relative links lose their `href`, and HTML with nothing readable left is refused. Without `text`, a plain-text twin is built from the HTML (links shown as `label (url)`), so every message reads without HTML. One address per call, one-line subject (max 200), text up to 20 000 characters, **50 per hour per plugin**. Uses the site's SMTP settings; returns `{ sent, reason? }`.
- **Admin notices** (`admin:notices`): `ctx.admin.notice('setup', { text, tone: 'warning', capability: 'settings:manage' })`: plain text (max 300) shown at the top of every admin screen to users with `capability` (default `settings:manage`); max 5 per plugin; users can dismiss them for their session; cleared when the plugin stops (`GET /api/v1/plugins/notices`).
- **Data migrations**: declare steps in plugin.json `migrations: [{ id, description?, destructive? }]` (max 100, ids unique and forever) and export `migrate(ctx, { stepId, version, previousVersion })`. On activation, pending steps run in order, in the sandbox with the approved permissions, before `activate()`; Mayo records each step only after it succeeds, so a step runs once and a failed step resumes on the next activation (write steps safe to re-run). A step marked `destructive: true` (it can delete or rewrite existing data) refuses activation with 409 `PLUGIN_MIGRATION_CONFIRM_REQUIRED` until the admin confirms (`confirmMigrations: true` on the toggle request; take a backup first). Changing an applied step's description or destructive flag is refused as drift (409 `PLUGIN_MIGRATION_DRIFT`) — add a new step instead. The consent screen lists the steps, `GET /api/v1/plugins` returns each step's applied state as `migrations`, and deleting a plugin with its data removes the ledger while keeping the data keeps it, so a reinstall does not re-run steps against data that stayed. No raw SQL: steps use the same `ctx` as the rest of the plugin.
- **Deleting a plugin** (`DELETE /api/v1/plugins/:slug`, `plugins:manage`): the only input is `?deleteData=true|false`; any other value, an unknown query key or a body is 400 with `error.details` and nothing is switched off or deleted. An unknown slug answers 404 `PLUGIN_NOT_FOUND`, a built-in plugin 400 `CANNOT_DELETE_PLUGIN`, and a plugin other plugins require 409 — all checked before any destructive step, so repeating a delete cannot remove data the first delete kept. The manifest `uninstall` policy (`keep`/`drop`) still decides over `?deleteData` when set; the answer reports the outcome as `uninstallPolicy` and `dataDeleted`.
- **Lifecycle**: export `activate(ctx, { version, previousVersion })` (runs after approval and after each update; `previousVersion` is null the first time) and `deactivate(ctx)` (before it is deactivated or deleted). `activate` may run for up to 30 s. If it throws or times out, the plugin stays active, the admin is told, and `previousVersion` stays as it was, so it runs again at the next activation: write upgrades so that running them twice is safe.
- **CLI** (`cli:commands`): `mayo plugin:run <slug> <name> [args...]` starts the active plugin in the CLI process, runs the handler with `{ args }` and prints what it returns.
- **Translations**: put `languages/<locale>.json` (flat `{ "key": "Text with {name}" }`, max 256 KB each) next to the entry file. `ctx.i18n.t(key, vars)` uses the site language, then its base language, then `en`, then the key. `ctx.i18n.locale` is the site language.

### 1.15a Forms and redirects (public pages)

Plugin HTML cannot contain forms, so describe them and Mayo renders them under your page's HTML:

```js
ctx.site.page('/cart', () => ({
  title: 'Your cart',
  html: '<p>1 × Lamp</p>',
  forms: [{ action: '/buy', submit: 'Buy now', fields: [{ name: 'quantity', label: 'How many', type: 'number', value: 1, required: true }] }],
}));
```

`action` is one of your own routes (`/buy` posts to `/api/v1/<slug>/buy`; letters, numbers, `-` and `_` only). Field `type`: `text`, `email`, `number`, `textarea`, `select` (with `options`), `checkbox`, `hidden`. At most 5 forms of 30 fields; an invalid form is left out. The route receives the fields in `req.body` as strings: **check every value**, hidden ones included, since a visitor can change them. A form is only rendered while its plugin is active and has mounted REST routes (`rest:register`); a `pluginForm` block naming a core API (`users`, `plugins`, ...) or another plugin renders nothing, wherever the block came from (a `the_content` filter included).

In the route, `res.redirect(url)` sends the visitor on: to a path of this site (`/thanks`) or to the checkout it started (exactly the `url` from `ctx.payments.checkout`, also when a gateway plugin made it). Any other address is refused.

`res.file(name, text)` answers with a text file, for an export or a feed: `.csv`, `.txt`, `.json`, `.xml` or `.ics` (any case), up to 10 MB. Mayo sets the type from the name and always sends it as a download (`private, no-store`), so its content never runs as a page of the site. Windows device names (`CON.csv`), doubled dots and a redirect or no-body status code are refused with a named error. Registering the same route action name twice keeps the first handler.

**Globals:** plugin code has the JavaScript language only. `Buffer`, `URL`, `URLSearchParams`, `fetch` and timers do not exist; `const { URL } = require('node:url')` works, and so do `node:crypto` and `node:querystring`. A test that loads the plugin with `require()` does have them, so test with `createPluginHarness`; `mayo plugin:check` warns about them.

### 1.16 Static assets (`assets` in `plugin.json`)

```json
"assets": { "styles": ["assets/shop.css"] }
```

- Files in the plugin's `assets/` folder are served at `/plugin-assets/<slug>/<path>` **while the plugin is active**: `.css`, images (`.png .jpg .jpeg .gif .webp .avif .svg .ico`) and fonts (`.woff .woff2`), max 5 MB each. Use images and fonts from your stylesheet (`url('/plugin-assets/shop/cart.png')`): the HTML sanitiser removes `<img>` from plugin output.
- `styles` (max 5, inside `assets/`) are linked in the `<head>` of every public page on every theme type, and listed on the approval screen.
- **No JavaScript.** Scripts served from the site's own address would run with the powers of any signed-in admin who visits the site, which the sandbox exists to prevent. Plugin HTML cannot contain scripts, forms, inputs or buttons either; describe forms instead (§1.15a). Responses carry `X-Content-Type-Options: nosniff` and a `sandbox` CSP, so a file opened directly (an SVG with a script, say) cannot run anything. The site CSP is unchanged.

### 1.17 Post types, fields and taxonomies (`content`, permission `content:types`)

```json
"content": {
  "postTypes": [ { "slug": "course", "singular": "Course", "plural": "Courses", "icon": "book-open", "hasArchive": true,
                   "supports": { "editor": true, "thumbnail": true, "excerpt": true },
                   "fields": [ { "key": "level", "label": "Level", "type": "select", "options": ["Beginner", "Advanced"] } ] } ],
  "taxonomies": [ { "slug": "course_topic", "name": "Topics", "hierarchical": true } ]
}
```

- Created when the plugin is activated, through the same services as Admin → Post Types & Fields, so a plugin type works everywhere a type does: admin Content menu and editor, `/api/v1/content/<type>`, public `/<type>/<slug>` and the `/<type>` archive, `/wp-json/wp/v2/<type>` (now for every custom type, listed in `/wp/v2/types`), the theme API and the visual editor.
- Field types: `text textarea number boolean date image select multiselect media json` (max 50 per type). Taxonomy terms use `/api/v1/taxonomies/<slug>/terms`; link the terms screen from your admin menu with `{ "taxonomy": "course_topic" }` (§1.9).
- Term lists accept `?search=` (name, slug or description; `%`/`_` literal) and `?includeCount=true` (adds `postCount`). The default post category (`defaultCategoryId` setting, Uncategorized until changed) is given to new posts with no category and cannot be deleted or merged away (`409 DEFAULT_CATEGORY`). `POST /api/v1/comments` accepts an optional `authorUrl` (plain http/https, no embedded credentials); moderators see it as `authorUrl` in the comment list.
- **Ownership:** Admin → Post Types & Fields cannot change or delete a plugin's type or its fields (`409 PLUGIN_OWNED`); the post editor offers each custom taxonomy's terms on custom post types. A plugin never takes over an existing type or taxonomy, and `post`, `page`, `category`, `post_tag` and other Mayo names are refused (`409 CONTENT_CONFLICT`). Updates add new types, taxonomies and fields and refresh labels; nothing is removed automatically.
- **Uninstall** keeps the content unless the admin chooses "delete data too" (`?deleteData=true`), which deletes the types with their posts and the taxonomies with their terms. Listed on the approval screen.

### 1.18 Payments

`ctx.payments` starts Stripe Checkout, reads the plugin's own orders and refunds them (permissions `payments:checkout`, `payments:refund`), with payment hooks delivered only to the owning plugin. Full guide: [payments.md](payments.md).

Payment hooks (`hooks:<name>`; only the plugin that created the order receives them, at least once, so make handlers safe to run twice):

| Hook | Payload |
|---|---|
| `payment_succeeded` | `{ orderId, reference, kind, currency, amountTotal, userId, metadata }` |
| `payment_failed` | `{ orderId, reference, reason, userId }` (`reason`: `failed` or `expired`) |
| `payment_refunded` | `{ orderId, reference, refundedAmount, amountTotal, currency }` |
| `subscription_renewed` | `{ orderId, reference, userId, amount, currency }` |
| `subscription_updated`, `subscription_canceled` | `{ orderId, reference, userId, status, cancelAtPeriodEnd }` |
| `subscription_payment_failed` | `{ orderId, reference, userId }` |

**Payment gateway plugins** (permission `payments:gateway`, R2 step 1). A plugin can *be* a gateway that other plugins take payments through, addressed as `"<plugin-slug>/<id>"`:

```js
ctx.payments.gateway({ id: 'mypay', name: 'My Pay', currencies: ['usd', 'eur'] }, {
  checkout: async (input) => ({ url: 'https://pay.example/s/123', sessionId: '123' }), // required
  refund: async (input) => ({ id: 're_123' }), // optional
  webhook: async (input) => ({ events: [] }), // optional
});
```

Ids are lowercase letters, digits, `-`, `_` (up to 40); the name is 1-60 characters; currencies are 1-50 lower-case ISO 4217 codes. A missing permission, bad info or a second gateway with the same id stops the plugin from activating. Handlers run in the plugin's process with the usual timeout and failure counter, and the gateway disappears when the plugin is deactivated. **Checkout through a gateway** (R2 step 2): a plugin with `payments:checkout` passes `gateway: "<plugin-slug>/<id>"` to `ctx.payments.checkout(...)`. The host validates the order as usual (site currency list, totals, rate limits), checks the currency is in the gateway's list, stores the order (`provider: 'gateway'`, `gateway: key`, `pending`) and calls the gateway's `checkout` with `{ orderId, kind, currency, items, amountTotal, successUrl, cancelUrl, customerEmail? }`. The handler must return `{ url, sessionId, livemode? }`: `url` must be `https:`, `sessionId` 1-80 printable characters (stored as `"<key>#<sessionId>"`). Anything else, or a thrown error, fails the order with `PROVIDER_ERROR` (502). Other errors: `UNKNOWN_GATEWAY`, `CURRENCY_NOT_ALLOWED`, `SUBSCRIPTIONS_NOT_SUPPORTED` (one-time payments only for now). Nothing is marked paid until the gateway webhook (next step) confirms it. **Gateway webhooks** (R2 step 3): point your provider at `POST /api/v1/payments/gateways/<plugin-slug>/<id>/webhook` (public, no session or CSRF, raw body up to 256 KB of any content type, rate-limited). The host calls the gateway's `webhook` handler with `{ rawBody, headers }`: `rawBody` is the body as a UTF-8 string, `headers` only `content-type`, `user-agent` and signature-style headers (`x-*`, `webhook-*`, `*signature*`, `stripe-*`, `paypal-*`; never cookies, `x-forwarded-*` or `x-mayo-*`). The handler checks the provider's signature with its own secret and **throws** when it is wrong (answer 400 `INVALID_SIGNATURE`); otherwise it returns `{ events: [{ id, type: 'paid' | 'failed' | 'expired', sessionId, amount?, currency? }] }` (up to 20). Each event id is applied once; only orders made through that same gateway with that `sessionId` change; `paid` fulfils the order (and fires `payment_succeeded` for the plugin that made it) only when `amount` equals the order total, otherwise the order is `flagged`. The answer is `{ processed, duplicate, ignored }`; a gateway without a `webhook` handler answers 404. **Gateway refunds** (R2 step 4): refunding a gateway order (admin Payments screen, REST `POST /orders/:id/refund` or `ctx.payments.refund`) goes through the same checks and per-charge lock as Stripe, then calls the gateway's `refund` handler with `{ sessionId, amount, currency, orderId, idempotencyKey }` (`amount` in the smallest unit, already checked against what is left; the same retry gets the same `idempotencyKey`, pass it to your provider so a lost answer never refunds twice). Return `{ id }` (the provider's refund id, 1-80 printable characters); a thrown error or other answer is `PROVIDER_ERROR` (502) and nothing is recorded. A gateway without a `refund` handler answers `NOT_SUPPORTED` (refund in the provider's dashboard), an inactive one `UNKNOWN_GATEWAY`.

### 1.19 Protected downloads (`files:private`)

For digital products and course files. `ctx.files` keeps a plugin's files in `<site>/data/private-files/<slug>/`, outside `/uploads`, so they are never served directly.

```js
await ctx.files.put('ebook.pdf', base64);                    // max 10 MB, flat names: letters, digits, . - _
// In your own route, after checking the purchase / licence / membership:
const { url, expiresAt } = await ctx.files.signedUrl('ebook.pdf', { ttlSeconds: 600, filename: 'My-Book.pdf' });
```

- `url` is `/api/v1/downloads/<token>`: HMAC-signed (key `download_secret`, generated per site), valid for `ttlSeconds` (1–86 400, default 900). Anyone holding the link can download until it expires, so sign links per request and keep them short. `maxUses` (1–1000) also stops the link after that many downloads; a use is spent only by a full GET that serves the file — a refused download (plugin off, file missing), a HEAD probe and a Range request spend nothing (on a limited link Range is answered 416 with none of the file, so it cannot bypass the limit; a link without `maxUses` ignores Range and serves the whole file with a 200, as before). Every download answer, including a refused link, is `Cache-Control: private, no-store` with `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- The download is always `application/octet-stream` with `Content-Disposition: attachment`, `nosniff` and `no-store`. Wrong, altered or expired tokens, missing files and plugins that are no longer active (or lost `files:private`) all get the same 404.
- `files.list()` returns `[{ name, size }]`; `files.delete(name)` returns whether a file was removed. Names are flat and may not be Windows device names (`CON.txt`, `file.`); content must be strict base64; a symlinked name or private folder is refused, never written or served through.

### 1.20 Data and template parts for themes (`site:data`)

A theme must be able to show plugin data (a product grid, a course list) without reading plugin tables or files. With the approved `site:data` permission a plugin offers named, read-only providers:

```js
ctx.site.data('products', ({ query }) => listProducts({ limit: Number(query.limit) || 12 })); // plain JSON
ctx.site.part('product-grid', ({ query }) => '<ul>…</ul>');                                    // HTML
```

A theme reads them by plugin slug and name with `getPluginData(plugin, name, query?)` and `getPluginPart(plugin, name, args?)` from `mayocms/theme` (§2.4). Names: `[a-z][a-z0-9_-]{0,31}`. The query is passed as plain JSON (max 4 KB; an oversized or non-JSON query gets the fallback, not an empty query). Data comes back as a plain JSON copy (max 256 KB; a value that is not plain JSON — a function, `NaN`/`Infinity`, a cycle — gets the fallback); its strings are plugin text, so print them escaped (`{item.title}` in Astro), never with `set:html`. Parts are sanitised with the `the_content` allowlist (no scripts, styles or event handlers) plus local images (§1.13). **Fallback:** when the plugin is not active, does not provide that name, returns `null`, throws or times out, the theme gets `null` / `''` and should hide the section or show its own content; a theme that does not know a plugin at all still shows the plugin's slots (§1.7) and public pages (§1.14).

### 1.21 Membership levels (`members:read`, `members:grant`)

A level is a short name (`gold`, `course-101`: a-z, 0-9, `-`, `_`, max 64) a plugin gives a user, optionally until a date. Levels are shared, so a Members plugin can grant `gold` after a payment and a Courses plugin can check it.

```js
await ctx.members.grant(userId, 'gold', { expiresAt: '2027-01-31T00:00:00Z' }); // members:grant; no expiresAt = forever
await ctx.members.has(userId, 'gold');   // members:read -> true until it expires
await ctx.members.list(userId);          // [{ level, plugin, grantedAt, expiresAt }]
await ctx.members.revoke(userId, 'gold'); // false when this plugin did not grant it
```

- `expiresAt` must be an ISO date or date-time (`2027-01-31` or `2027-01-31T00:00:00Z`); unknown grant options are refused. Only the plugin that granted a level to a user can change its expiry or revoke it; granting a live level another plugin gave is refused. Expired levels count as absent. Max 100 levels per user.
- Calling `grant` again renews (sets a new expiry). Typical renewal: grant on `payment_succeeded`, revoke or let expire on `subscription_canceled`.
- Stored in site settings (`member_levels:<userId>`, never public); forgotten when the user is deleted. Plugin deletion keeps levels it granted (they still expire).
- **Content restricted by level:** a members-only post can also need one of a list of levels.

```js
await ctx.members.restrict(postId, ['gold', 'platinum']); // members:grant; [] removes it
await ctx.members.restriction(postId);                     // members:read -> ['gold', 'platinum']
```

  It only applies while the post's visibility is "members". Signed-in users without any of the levels then see it locked exactly like visitors (theme pages, `getPost`/`getPosts`/`search` in themes, `GET /api/v1/content/...`): no body, no custom fields. Users who can edit posts (`posts:update`) always see it. Only the plugin that restricted a post can change it. Stored in site settings (`member_restrict:<postId>`, never public).
- Not yet: comments on a level-restricted post follow the plain members rule; an admin screen for restrictions.

### 1.22 Checking a package, testing, and API stability

- **`mayo plugin:check <dir> [--json]` / `mayo theme:check <dir> [--json]`** validate a folder before packing, with no site or database: manifest schema (unknown fields are warnings), permission catalogue, entry file inside the folder, declared models/content/secrets/settings consistency, Mayo version range, and the same security scanner the installer uses. Exit code 1 (or a thrown report in `--json`) on errors. `plugin:pack` and `theme:pack` run the same check first and refuse to pack a failing folder. A compiled `astro-ssr` theme scans "blocked" by design, so there the findings are warnings (upload needs a trusted signature or super-admin confirmation, §2.5). The check does not run plugin code or build a theme; install/activate/deactivate/uninstall cycling is covered by the test kit below.
- **`mayo plugin:certify <dir> [--json] [--strict]`** is the marketplace-readiness report on top of `plugin:check`: scored pass/warn/fail checks for description, author, `license`/`homepage`/`repository`, Mayo range, semver version, README, CHANGELOG covering this version, a shipped LICENSE file, high-risk permissions (justify each in the README), secrets bound to `hosts`, documented provided hooks, and a clean, reasonably sized folder. Grades: `certified` (no fail, score ≥ 90), `ready` (no fail), `not-ready` (a fail, including anything `plugin:check` refuses or a reserved slug). Exit 1 when `not-ready`, or below `certified` with `--strict` (for CI). It does not run plugin code.
- **`mayo plugin:types <dir> [--out <file>]`** generates `mayo-plugin.d.ts` from the plugin's own `plugin.json`: settings keys with stored value types, model `…Record`/`…Input` interfaces, and the exact declared permission, capability, role, secret, provided action/filter, service and requires names, over the `mayocms/plugin` contract types. Regenerate after editing the manifest; the file is types only and is never loaded at runtime.
- **Rate limits:** counted answers from a rate-limited route carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds; stacked limiters report the tightest budget), and a 429 also carries `Retry-After`. The OpenAPI description documents the 429 answer on exactly the operations with a limiter.
- **Testing:** `mayocms/testing` exports `createTestSite()` and `createPluginHarness(dir, { permissions? })`, which installs and activates the plugin through the real installer and sandboxed runner on a throw-away site; a refused activation closes and deletes the site before throwing, so permission-denied tests leave nothing running.
- **Stability policy:** `ctx` members, hook/filter names and payload fields, permission names and `plugin.json`/`theme.json` fields in this document are the public contract. Within a major Mayo version they are only added to, never renamed or removed, and payload fields are never repurposed; a removal or meaning change needs a major version and a migration note in the changelog. The `mayo` range in a manifest states the versions a package was tested with. Drift between the runner, the host RPC table, the `mayocms/plugin` types, the permission/manifest catalogues and this document is caught by `tests/unit/plugin-ctx-drift.test.ts` and `tests/unit/reference-docs.test.ts`.

---

## 2. Themes

Start from a working starter: `npm run cli -- scaffold:theme my-theme` (HTML template theme), `npm run cli -- scaffold:theme my-theme --astro` (Astro source theme), or `npm run cli -- scaffold:plugin my-plugin` (sandboxed plugin with declared permissions and a sample route). All three are created in the site folder and tested in CI.

### HTML template themes

`index.html` (required), `post.html`, `archive.html`; placeholders `{{siteTitle}}`, `{{siteTagline}}`, `{{brandName}}`, `{{primaryColor}}`, `{{pageTitle}}`, `{{navigation}}`, `{{content}}` (full, escaped post body on single posts), `{{postDate}}` (single post or page: `<time>` in the site's time zone and date format, empty elsewhere); `assets/` is served at `/theme-assets/`. `/search?q=…` lists the results inside `archive.html` (or `index.html`) with a search form. A theme with JavaScript files (`.js`, `.mjs`, `.cjs`, `.ecma`) needs the `super-admin` role to upload: its scripts run from the site's own origin with the powers of any signed-in visitor.

### 2.1 `theme.json`

| Field | Type | Notes |
|---|---|---|
| `slug` | `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$` | max 60 |
| `name` | string | max 80 |
| `version` | string | semver, e.g. `1.0.0` (pre-release allowed) |
| `description`, `author` | string | optional; max 1000 / 80 |
| `type` | `template` (default) \| `astro` \| `astro-ssr` | `astro` (source) and `astro-ssr` (prebuilt) run server code **unsandboxed** in the main process; upload and activation need `super-admin` (`plugins:manage` is not enough) |
| `mayo` | string | optional Mayo version range (e.g. `">=0.1.0 <2"`; `>=` `>` `<=` `<` `^` `~`, semver meaning for partial versions: `1.2` is 1.2.x, `^0.0.3` is only 0.0.3). Outside it, a theme upload shows a warning. In `plugin.json` the same field is enforced: upload and activation are refused (`INCOMPATIBLE_MAYO`) |
| `entry` | string | `astro-ssr` only, default `server/entry.mjs` (must stay inside the theme folder) |
| `assetsDir` | string | default `assets`, served at `/theme-assets/*` |
| `mayo` | string | optional Mayo version range (e.g. `">=0.1.0 <2"`; `>=` `>` `<=` `<` `^` `~`). Outside it, a theme upload shows a warning. In `plugin.json` the same field is enforced: upload and activation are refused (`INCOMPATIBLE_MAYO`) |
| `entry` | string | `astro-ssr` only, default `server/entry.mjs`; theme-relative path, no `..`, `.` or empty segment (an installed theme with a traversal path falls back to the default) |
| `assetsDir` | string | default `assets`, served at `/theme-assets/*`; same relative-path rule as `entry` |
| `license` | string | optional, SPDX id such as `MIT` (max 60) |
| `tags` | string[] | optional, max 10 of max 30 |
| `parent` | string | optional slug of the parent theme (never itself); declared for inheritance, not yet applied |
| `requires` | `{ mayo?, plugins?: [{ slug, version? }] }` | optional; `requires.mayo` outside this Mayo warns on upload like `mayo` |
| `supports` | string[] | optional feature tokens (`rtl`, `dark-mode`, …), max 30 |
| `screenshots` | string[] | optional theme-relative image paths (max 10), never a URL or `..` |
| `settings` | `[{ key, label, type, group?, options?, default? }]` | optional settings schema; `type` is `text`, `textarea`, `number`, `boolean`, `color`, `select` (needs `options`), `image` or `url`; keys unique, `default` must fit the type. Declared only: the customiser does not read it yet |
| `regions` | `[{ id, label }]` | optional widget/menu regions, ids unique; declared only |
| `templates` | `[{ slug, name, for? }]` | optional named templates an editor can pick; `for` is `post`, `page` or `any`; slugs unique; declared only |

These rules gate upload, `themes:validate`/`themes:pack` and editing `theme.json`. A theme already installed before manifest v2 (for example `version: "1.0"`, more than 10 tags, or a screenshot that is not a theme-relative image path) is read leniently instead: it stays listed, active and served, and only a declaration that does not fit v2 is dropped. Unknown top-level fields are ignored and reported as a warning on upload (so a newer theme still loads on an older Mayo). The JSON Schema is `docs/themes/theme.schema.json`, kept in step with the code by a test. `mayo themes:validate <dir>` checks a folder before upload (exit 1 on an invalid manifest; warnings for a missing 404 template, a missing screenshot file and external resources); `mayo themes:pack <dir>` validates, packs and prints the ZIP's sha256; `mayo themes:new <slug>` is `scaffold:theme`.

### 2.2 Template hierarchy

The first file that exists wins:

| Request | Lookup order |
|---|---|
| Single post of type X | `single-X` → `single` → `index` |
| Page with slug S | `page-S` → `page` → `index` |
| Category S | `category-S` → `category` → `archive` → `index` |
| Tag S | `tag-S` → `tag` → `archive` → `index` |
| Author U (`/author/U`, U is the username) | `author-U` → `author` → `archive` → `index` |
| Archive of type X | `archive-X` → `archive` → `index` |
| Search | `search` → `index` |
| Not found | `404` → `index` |

The rendered template name is exposed in the `X-Mayo-Template` response header (useful when debugging).

**Account pages.** `/login`, `/register` and `/account` are Mayo's own pages (sign-in with 2FA and passkeys, sign-up, the member's account). Whatever theme is active, they are served by Mayo, unless an Astro source theme ships its own `pages/login.astro`, `pages/register.astro` or `pages/account.astro`.

The home page (`/`) gets the 12 newest published **blog posts** (`post` type) as its feed. Pages and custom post types are left out: they have their own URLs and archives. `/?page=N` shows older posts; the `index` route gives Astro themes `page` and `hasNextPage` (as archives do), and the default theme shows "Newer posts" / "Older posts" links.

### 2.3 Astro themes (`type: "astro"`)

An `astro` theme contains Astro source files that Mayo compiles on activation into `.mayo/theme-builds/<slug>/<buildId>/`:

```
my-theme/
  theme.json            { "slug", "name", "version", "type": "astro", "mayo": ">=0.1.0", "recommends": [{ "slug": "mayo-shop", "version": ">=1.0.0" }] }
  templates/            template hierarchy (index.astro, single.astro, page.astro, archive.astro, 404.astro, …)
  pages/                Optional Astro pages with full route control (e.g. pages/index.astro)
  layouts/              Shared layouts (e.g. layouts/Base.astro)
  components/           Reusable Astro components
  public/               Static files served at /<file> (e.g. public/style.css -> /style.css)
  assets/               Optional; served at /theme-assets/*
```

- **Entry requirement:** At least one of `templates/index.astro` or `pages/index.astro` must exist.
- **Routing & fallback:** If `pages/[...slug].astro` is absent, Mayo generates a router that calls `resolveRoute(Astro.url)`, matches `templates/<candidate>.astro`, and falls back to the built-in default theme's template when a route template is missing.
- **Plugin page templates:** when a plugin page returns a `view` (§1.14), the router first looks for `templates/plugin-<type>.astro` (for example `plugin-cart.astro`). The template gets the usual props and `view`, the checked view (`{ type, data }`). Without that file Mayo's own part for the view is printed, as before. `<type>` is one of the view types, lower case.
- **Build limits & import guard:** One build runs at a time (`409 THEME_BUILD_BUSY`), in its own process, with a 120 s timeout (`504 THEME_BUILD_TIMEOUT`) and a memory limit (`507 THEME_BUILD_MEMORY`, `THEME_BUILD_MEMORY_MB`, default 512), keeping the newest 2 builds per theme. A failed build leaves the previous active theme live. Bare imports are restricted to `astro`, `astro:*`, `mayocms/theme`, and `mayocms/theme/components/*` (`THEME_IMPORT_FORBIDDEN` otherwise).
- **Trust:** Astro themes run server code in the main Mayo process without the plugin sandbox. Only install and activate Astro themes from authors you trust (`super-admin` required to upload, activate, rebuild or duplicate; `plugins:manage` is not enough).

### 2.4 Theme data API (`mayocms/theme`)

All functions are read-only and return published content only (or a valid signed draft preview via `resolveRoute`).

**Members-only content.** Functions that return posts take an optional last argument `viewer: ThemeViewer = { cookie?: string | null; isMember?: boolean }`. Without a viewer the visitor is treated as anonymous. Pass the request cookie so signed-in members see members-only posts: `getPost(type, slug, { cookie: Astro.request.headers.get('cookie') })`. Every `ThemePost` has `visibility: 'public' | 'members'` and `locked: boolean`; a locked post has `html: ''` and `fields: {}` (the excerpt stays), so show the excerpt and a "Sign in to read" link to `/login?next=…`. The generated router passes the cookie for you and sends `Cache-Control: private, no-store` for members-only pages; a custom `pages/[...slug].astro` must do the same. Shipped Astro components: `<MayoHead />` (`mayocms/theme/components/MayoHead.astro`, includes the `head` plugin slot) and `<MayoFooter />` (`mayocms/theme/components/MayoFooter.astro`, includes the `body:end` plugin slot).

**Customiser preview.** Admin → Customise previews unsaved site title, tagline, colour, logo and header menu by loading the site with `?mayo_preview=1`. For that admin's request only, `getSite()` and `getMenu('header')` return the draft values; themes that read these through the API update in the preview with no extra work.

| Export | Signature / Purpose | Example (from starter) |
|---|---|---|
| `getCanonicalUrl` | `(pathname: string, search?: string) => string` | `const url = getCanonicalUrl(Astro.url.pathname, Astro.url.search);` — the page's public address from `SITE_URL` (not the request). Only `?page=N` (N>1) is kept. `MayoHead` already prints `<link rel="canonical">` and `og:url` from it. |
| `getSite` | `() => Promise<ThemeSite>` (`title`, `tagline`, `brandName`, `color`, `logoUrl`, `locale`, `timezone`, `dateFormat`) | `const site = await getSite();` |
| `formatSiteDate` | `(date, { timezone?, dateFormat? }) => string`: a stored (UTC) date in the site's time zone and date format (Settings → Reading, tokens `YYYY MM DD MMMM HH mm A`..., `[text]` kept); `''` when empty or invalid | `formatSiteDate(post.publishedAt, site)` |
| `getMenu` | `(location?: 'header' \| 'footer') => Promise<ThemeMenuItem[]>` (on a page in another language the links lead to the translations) | `const menu = await getMenu('header');` |
| `getWidgets` | `(area?: 'sidebar' \| 'footer') => Promise<Widget[]>` — widgets placed in Admin → Widgets, in order | `const widgets = await getWidgets('sidebar');` |
| `renderWidgets` | `(area?: 'sidebar' \| 'footer') => Promise<string>` — the area as safe HTML (recent posts/categories filled from published content, text escaped, no raw-HTML widget); `''` when empty | `<Fragment set:html={await renderWidgets('footer')} />` |
| `getLanguages` | `() => Promise<Array<{ locale, name, href, home, current }>>` for a language switcher: this page in each language, or its home page; `[]` when the site has one language | `const languages = await getLanguages();` |
| `getPosts` | `(q?: { type?, limit?, offset?, term?, viewer? }) => Promise<ThemePost[]>` (`limit` clamped 1–100) | `const posts = await getPosts({ limit: 6 });` |
| `getPost` | `(type: string, slug: string, viewer?: ThemeViewer) => Promise<ThemePost \| null>` | `const post = await getPost('post', routePost.slug);` |
| `search` | `(query: string, limit?: number, viewer?: ThemeViewer) => Promise<ThemePost[]>` | `const hits = await search(query, 20);` The public JSON form is `GET /api/v1/search?q=&limit=&offset=` (published public posts only, each with `path`, `postType`, `excerpt`, `publishedAt` and a `<mark>` snippet; `hasNextPage` says whether another page exists), and `GET /api/v1/search/suggest?q=` returns up to 8 `{ title, path, postType }` for a search box |
| `getComments` | `(postId: string, viewer?: { cookie?: string }, options?: { limit?, offset? }) => Promise<ThemeComment[]>` (`id`, `parentId`, `authorName`, `content`, `createdAt`; oldest first) | `const comments = await getComments(post.id, { cookie: Astro.request.headers.get("cookie") });` Members-only and password posts give no comments unless the viewer may read the post. `getCommentCount(postId, viewer?)` counts approved comments under the same rule; `threadComments(comments)` nests replies under parents (`{ comment, depth }`, depth capped at 5, orphans shown at the top). Visitors can also read one page as JSON: `GET /api/v1/comments/public?postId=&page=&perPage=` (approved only, no emails; 404 for a post they may not read) |
| `shareLinks` | `(url: string, title: string) => Array<{ id, label, href }>` | Plain X/Facebook/WhatsApp/Telegram/LinkedIn/email share addresses for an absolute http(s) page address (no third-party script); `[]` for anything else. `const shares = shareLinks(getCanonicalUrl(Astro.url.pathname), post.title);` |
| `resolveRoute` | `(url: URL, viewer?: ThemeViewer) => Promise<ThemeRoute>` (locked posts come back with `contentBlocks: []`, `customFields: {}`, `locked: true`) | `const route = await resolveRoute(Astro.url);` |
| `renderContent` | `(post: ThemePost) => string` (sanitised HTML + `the_content` filter) | `<div class="prose" set:html={renderContent(post)} />` |
| `getPluginData` | `(plugin: string, name: string, query?: object) => Promise<unknown>` (plain JSON copy of a plugin's read-only data, see §1.20; `null` when not available) | `const shop = await getPluginData('shop', 'products', { limit: 6 });` |
| `getPluginPart` | `(plugin: string, name: string, args?: object) => Promise<string>` (sanitised HTML part, see §1.20; `''` when not available) | `<Fragment set:html={await getPluginPart('shop', 'product-grid')} />` |
| `hasPluginPage` | `(path: string) => boolean`: true while an active plugin answers this path | `{hasPluginPage('/cart') && <a href="/cart">Cart</a>}` |
| `getSlot` | `(name: 'head' \| 'body:start' \| 'body:end' \| 'post:after-content', context?: { path?: string; post?: ThemePost }) => Promise<string>` (sanitised plugin output, see 1.7; `''` for a locked post's `post:after-content`) | `<Fragment set:html={await getSlot('post:after-content', { path: Astro.url.pathname, post })} />` |
| `getTerms` | `(taxonomy: 'category' \| 'post_tag', opts?: { postId? }) => Promise<ThemeTerm[]>` (`id`, `name`, `slug`, `description`, `count`: terms with published posts, in manual order then by name; with `postId` only that post's terms) | `const cats = await getTerms('category');` |
| `getTerms` | `(taxonomy: 'category' \| 'post_tag', opts?: { postId? }) => Promise<ThemeTerm[]>` (`id`, `name`, `slug`, `description`, `count`: terms with published posts, by name; with `postId` only that post's terms) | `const cats = await getTerms('category');` |
| `getAuthors` | `() => Promise<ThemeAuthor[]>` (`username`, `name`, `avatarUrl`, `count`: authors with published blog posts, by name; never an email) | `const authors = await getAuthors();` |
| `getDateArchives` | `() => Promise<ThemeDateArchive[]>` (`year`, `month`, `path` like `/2026/12`, `count`: months holding published blog posts, newest first) | `const months = await getDateArchives();` |
| `getAdjacentPosts` | `(postId: string, viewer?: ThemeViewer) => Promise<{ prev, next }>` (older/newer public live post of the same type, `ThemePost` or `null`; locked and future posts are never pointed at) | `const { prev, next } = await getAdjacentPosts(post.id);` |
| `getRelatedPosts` | `(postId: string, limit?: number, viewer?: ThemeViewer) => Promise<ThemePost[]>` (shared categories/tags first, newest fills the gaps; public live posts only) | `const related = await getRelatedPosts(post.id, 3);` |
| `getAlternates` | `(postId: string, origin: string) => Promise<Array<{ locale, href }>>` (hreflang links of a post's published translations; plus an `x-default` entry for the default-language one; `[]` when it has none) | `const alts = await getAlternates(post.id, Astro.url.origin);` |
| `getRouteSeo` | `(route: ThemeRoute, url: URL) => Promise<RouteSeo>` (head data for `<MayoHead />`: breadcrumbs, previous / next page addresses, archive canonical/feed/robots and preview canonical/robots; built from `SITE_URL`) | `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url));` |
| `getRouteSeo` | `(route: ThemeRoute, url: URL) => Promise<{ mayoBreadcrumbs?, mayoPrev?, mayoNext?, mayoRobots? }>` (head data for `<MayoHead />`: Home › first category › post for posts and pages in a category, previous / next page addresses for paged home and archive lists, `mayoRobots: 'noindex, follow'` on search and 404/410 routes; built from `SITE_URL`) | `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url));` |
| `getMissingPageSuggestions` | `(path: string, locale?: string) => Promise<Array<{ title, path, postTypeSlug }>>` (similar public pages for a 404/410 template, at most five; never draft, members-only, password or future-dated) | `const suggestions = await getMissingPageSuggestions(Astro.url.pathname, route.locale);` |
| `getRouteSeo` | `(route: ThemeRoute, url: URL) => Promise<RouteSeo>` (head data for `<MayoHead />`: breadcrumbs, previous / next page addresses, CollectionPage/ProfilePage JSON-LD for archives, a body-derived description, meta robots, shortlink and comments-feed addresses, and hreflang alternates for home/archive addresses; built from `SITE_URL`) | `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url));` |
| `getRouteSeo` | `(route: ThemeRoute, url: URL) => Promise<{ mayoBreadcrumbs?, mayoPrev?, mayoNext?, mayoArticleSection?, mayoArticleTags?, mayoImageAlt? }>` (head data for `<MayoHead />`: Home › first category › post for posts and pages in a category, previous / next page addresses for paged home and archive lists, and a public post's first category, tags and featured-image alt text for `article:section` / `article:tag` / `og:image:alt`; built from `SITE_URL`) | `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url));` |
| `getModelRecords` | `(model: string, opts?: { page?, limit?, search?, sort?, filters?, viewer? }) => Promise<ModelRecord[]>` (Model Builder records, same query rules as `GET /api/v1/models/:model`; `[]` if the model is unknown or the viewer may not read it) | `const shoes = await getModelRecords('product', { filters: { category: id }, sort: 'name' });` |
| `getModelRecord` | `(model: string, idOrSlug: string, viewer?: ThemeViewer) => Promise<ModelRecord \| null>` (by id or the model's first `slug` field; includes `_related` hasMany ids) | `const cat = await getModelRecord('category', 'shoes');` |

**Visual designs (`design` blocks).** Posts and pages can contain `design` blocks made in the admin's visual editor (GrapesJS): `{ type: 'design', attrs: { id, html, css, project } }`. `post.html` / `renderContent(post)` already include them, cleaned by `services/content/design-sanitizer.ts` (layout/text/image tags, classes, safe inline styles; no scripts, event handlers, frames, forms, `javascript:` URLs or CSS tricks) and with their CSS scoped to `.mayo-design-<id>` so a design cannot restyle the rest of the site. Themes that render `post.blocks` themselves call `renderDesignBlock(block.attrs)` (exported by `mayocms/theme`) for these blocks. `renderContent()` returns Mayo's cleaned HTML as is only for post objects Mayo built; any other object gets the strict content allowlist.

**Theme Builder layouts.** A single post or page can have a visual layout: its own design (a `design` block with `attrs.layout: 'full'`) or the post type's Theme Builder template (`design_template:<type>` in site settings, managed at `/api/v1/design/templates/:postType`, `settings:manage`). Dynamic widgets are saved as empty `data-mayo-widget="post-title|post-content|post-excerpt|post-featured-image|post-date|post-author|post-categories|post-tags|site-title|site-tagline|site-logo|site-menu|recent-posts"` elements and filled per request with escaped values (`services/content/design-layout.ts`). Themes: `getPost()` returns `designLayout: true` and the finished layout in `html` (skip your own title/meta and print `renderContent(post)`); themes that work from the route's post call `getDesignLayout(Astro.props.post)` (finished HTML or `null`). The default theme, HTML template themes, the starter Astro theme and MAC handle this already. `GET /api/v1/design/preview/:postType?id=` returns the widget values the editor canvas shows. Template reads answer `Cache-Control: private, no-cache` with an `ETag` (304 on `If-None-Match`); the preview is `private, no-store`. Unknown or repeated query parameters and unknown template fields answer 400 `VALIDATION_ERROR` with `error.details` (a template `updatedAt` read back from GET is accepted and ignored). The customiser API (`/api/v1/customizer/*`) follows the same rule, refuses an empty draft, and answers `private, no-store`.

**`ThemePost` extras:** `commentsOpen` (whether visitors may comment: the site setting and the post's own switch; only single-post lookups know it, so show the comment form when it is `true`), `featuredImageUrl` (featured or OG image; list queries only know the OG image) and `blocks` (the stored TipTap blocks, `[]` when locked). To render blocks yourself (images, galleries, forms, tables, which `renderContent()` strips), the module also exports the core helpers `renderInlineHtml`, `renderListItemHtml`, `renderTableHtml`, `tableHeaderSummary`, `extractPlainText`, `escapeHtml`, `sanitizeHref`, `mediaSrcset`, `readingTimeMinutes(text)` (whole minutes at 200 words a minute, markup stripped, `0` for empty text — for a post byline), `getFormForBlock`, `getFocalPoints`, `sanitizeHtml`, the contrast helpers `ensureContrast` / `readableTextColor` and `FONT_STACKS` (the customiser's font choices). Call `expandShortcodes(blocks)` first, or `[gallery]` and other plugin shortcodes show as plain text. Render a `rawHtml` block (shortcode and plugin output) with `sanitizeHtml(html, { images: true })` so local plugin images (galleries) are kept; plain `sanitizeHtml(html)` still drops every image. Render an `embed` block (YouTube, Vimeo, Google Maps, OpenStreetMap) with `renderEmbedBlock(block.attrs, embedsClickToLoad)`: click-to-load is the site default (Settings → Privacy, overridable per post/page, resolved on the post as `embedsClickToLoad`), and the placeholder needs `<script src="/__mayo/parts.js" defer></script>` on the page so a click swaps in the sandboxed player.

**Language and hreflang.** The generated router sets `Astro.locals.mayoLang` (the page locale, use it for `<html lang>`; the default theme also prints `dir="rtl"` for right-to-left languages such as Arabic, Hebrew, Persian and Urdu, and `dir="ltr"` otherwise) and, for a post with translations, `Astro.locals.mayoAlternates` (printed by `<MayoHead />`) plus the `Link` and `Content-Language` headers. A custom `pages/[...slug].astro` does the same with `route.locale` and `getAlternates()`.

**Breadcrumbs and paged lists.** The generated router (and the free themes' router) also runs `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url))`: `<MayoHead />` then prints a schema.org `BreadcrumbList` JSON-LD (`Astro.locals.mayoBreadcrumbs`, Home › first category › the post; only for posts and pages that have a category) and `<link rel="prev">` / `<link rel="next">` (`mayoPrev` / `mayoNext`) on paged home and archive lists. A custom router adds that line to get them. Category, tag, author and type archives get a Home › archive breadcrumb, a self-canonical (only `?page=` kept), their own feed addresses (`mayoFeed`, term/author only) and `mayoRobots: 'noindex, follow'` while empty. A draft preview gets `mayoRobots: 'noindex, nofollow'` and a canonical naming the post's real address, never the preview address. Error pages get none. On a site with more than one language, the lists `resolveRoute` returns (home feed, archives, categories, tags, search) hold only posts in `route.locale`; the default language (no prefix) also lists posts in a language the site no longer offers. Single posts open at their own address in any language.
**Breadcrumbs and paged lists.** The generated router (and the free themes' router) also runs `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url))`: `<MayoHead />` then prints a schema.org `BreadcrumbList` JSON-LD (`Astro.locals.mayoBreadcrumbs`, Home › first category › the post; only for posts and pages that have a category) and `<link rel="prev">` / `<link rel="next">` (`mayoPrev` / `mayoNext`) on paged home and archive lists. A custom router adds that line to get them. Previews get none; search and error pages get `mayoRobots` (printed as meta robots by `<MayoHead />`) and the generated router hands the 404 template `suggestions` (also `Astro.locals.mayoSuggestions`) from `getMissingPageSuggestions()`. On a site with more than one language, the lists `resolveRoute` returns (home feed, archives, categories, tags, search) hold only posts in `route.locale`; the default language (no prefix) also lists posts in a language the site no longer offers. Single posts open at their own address in any language.
**Canonical addresses.** Every public page has one address: a post is `/post/<slug>` (the bare `/<slug>` form moves there permanently), a page is `/<slug>` (`/page/<slug>` moves there), and trailing or duplicate slashes, an `index.html` tail, a first-page `?page=1` parameter and a case-only difference (`/POST/Hello`) all answer 301 to the canonical form — an owner's redirect rule still answers first, in one hop. Shortlinks `/?p=<id>` and `/?page_id=<id>` move permanently to a public, already-live post or page. Percent-encoded slugs (for example Gujarati) find their post. Comments feeds live at `/comments/feed.xml|atom|json` and `/<type>/<slug>/comments/feed.xml|atom|json` (a page: `/<slug>/comments/feed.…`): approved comments on public posts only, never a commenter's email; those addresses are reserved for core.

**Date archives and search paging.** `resolveRoute` answers `/YYYY`, `/YYYY/MM` and `/YYYY/MM/DD` as `kind: 'date'` (template `date` then `archive`; `route.dateArchive` names the period, `route.archive.pluralName` its label) when the period holds posts — an empty period falls through to a page of that name or the 404. Search results page like archives (`?page=N`, `route.page`/`hasNextPage`, `?s=` accepted beside `?q=`), and `getRouteSeo` gives date archives Home › year › month breadcrumbs and search a canonical address that keeps the query. Feeds carry each post's full body (`content:encoded` / Atom `content` / JSON `content_html` with absolute addresses); `/?feed=rss2`, `/feed` and `/?s=<query>` 301 to the canonical feed/search address.
**App / pinned-site head.** `<MayoHead />` (and the default theme) print the saved-site fields from the site settings — `application-name`, `mobile-web-app-capable`, `apple-mobile-web-app-capable` / `-title` / `-status-bar-style`, `msapplication-TileColor` (checked hex site colour only), `msapplication-config` and `msapplication-starturl` — plus `og:image:type`, `og:image:secure_url` (only when the shared image is already https) and `og:updated_time`. Core answers `GET /browserconfig.xml` (Windows tile logos from the favicon/logo, tile colour from the site colour); that address is core-owned, so a page, redirect or plugin route cannot claim it. Feed items point at each post's comments feed (`wfw:commentRss` + `slash:comments` in RSS, `rel="replies"` + `thr:count` in Atom, approved comments only).
**Head entity graph.** `<MayoHead />` and the default theme print `twitter:url`/`twitter:domain` and a `rel="search"` link to `/search`, and their JSON-LD carries stable entity ids: the article (`<canonical>#article`, `isPartOf` the website, `primaryImageOfPage`/`thumbnailUrl` when it has a picture), the website (`<home>#website`) and its publisher organization (`<home>#organization`, with the home address and logo) are the same entities on every page. A category/tag feed names its archive once at feed level too (RSS channel `<category domain>`, Atom feed `<category term label scheme>`). Mayo runs no OAuth/OpenID Connect authorization server, so `/.well-known/openid-configuration`, `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource` (each optionally followed by the resource path) answer a machine-readable JSON 404 (`405` to writes) instead of a themed page; those addresses are core-owned, other `/.well-known/` addresses stay the site's.
**Breadcrumbs and paged lists.** The generated router (and the free themes' router) also runs `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url))`: `<MayoHead />` then prints a schema.org `BreadcrumbList` JSON-LD (`Astro.locals.mayoBreadcrumbs`, Home › first category › the post; only for posts and pages that have a category) and `<link rel="prev">` / `<link rel="next">` (`mayoPrev` / `mayoNext`) on paged home and archive lists. A custom router adds that line to get them. Previews and error pages get none. On a site with more than one language, the lists `resolveRoute` returns (home feed, archives, categories, tags, search) hold only posts in `route.locale`; the default language (no prefix) also lists posts in a language the site no longer offers. Single posts open at their own address in any language.
**Breadcrumbs and paged lists.** The generated router (and the free themes' router) also runs `Object.assign(Astro.locals, await getRouteSeo(route, Astro.url))`: `<MayoHead />` then prints a schema.org `BreadcrumbList` JSON-LD (`Astro.locals.mayoBreadcrumbs`, Home › first category › the post; only for posts and pages that have a category) and `<link rel="prev">` / `<link rel="next">` (`mayoPrev` / `mayoNext`) on paged home and archive lists. For a public post it also prints `article:section` (first category), one `article:tag` per tag (at most 10) and `og:image:alt` / `twitter:image:alt` from the featured image's alt text (not when a custom shared picture is set); locked and members/password posts get none of these. `<MayoHead imageAlt articleSection articleTags />` props override the route values. A custom router adds that line to get them. Previews and error pages get none. On a site with more than one language, the lists `resolveRoute` returns (home feed, archives, categories, tags, search) hold only posts in `route.locale`; the default language (no prefix) also lists posts in a language the site no longer offers. Single posts open at their own address in any language.

**Public signals, offline worker and discovery headers.** Core answers `/ai.txt` (the AI training/use preference, mirroring the indexing and AI-crawler settings that also write the `Content-Signal` line in `robots.txt`), `/mayo-service-worker.js` + `/mayo-sw-register.js` + `/offline` (a narrow service worker: navigations are network-first with the offline page as fallback, only `/_astro/` and `/theme-assets/` files are kept on the device, and no page, API answer or upload is ever stored), `/apple-touch-icon.png` (redirect to the configured favicon/logo), the sitemap aliases `/wp-sitemap.xml`, `/sitemap_index.xml` and `/sitemap-index.xml` (301 to `/sitemap.xml`), `/wp-login.php` and `/wp-admin/*` (302 to sign-in/the admin) and `/xmlrpc.php` (405; there is no XML-RPC endpoint). These addresses are core-owned: pages, redirects and plugin routes cannot claim them. `<MayoHead />` registers the worker by default — pass `serviceWorker={false}` to ship no script (the default theme keeps its zero-JS contract and does not register it) — and prints Dublin Core meta plus a `preconnect` to an off-site picture host, as does the default theme. Public pages also send `Content-Signal`, `No-Vary-Search` (campaign/click parameters only) and a discovery `Link` header (`https://api.w.org/` for `/wp-json/`, `service-desc` for the OpenAPI description); a theme or plugin that sets its own `Link` header should append rather than replace, so discovery survives.

**Head and feed dates.** `<MayoHead />` and the default theme print `format-detection: telephone=no` (dates and numbers in text do not turn into phone links on iOS; a real `tel:` link still works) and WebSite JSON-LD whose search action is an `EntryPoint` with a `urlTemplate`. Article JSON-LD and the RSS/Atom/JSON feeds read a stored timestamp without a time zone as UTC (the database-default shape) and drop junk dates, non-http(s) pictures and blank author/description fields instead of printing them. `/.well-known/caldav`, `/.well-known/carddav` and `/.well-known/jmap` are core-owned: Mayo runs no calendar, contacts or mail service, so they answer a machine-readable JSON 404 to every method (PROPFIND included); a page, redirect or plugin route cannot claim them.

**Model read permission.** A model with **public read** is readable by everyone; on a publishable model, viewers without `model:<slug>:update` get published records only. Otherwise the viewer needs `model:<slug>:read` (or super-admin): pass `{ cookie }` as above, or `{ user: { roleId, permissions } }` (controllers get this through `ctx.models`, see developer-guide.md §4).

### 2.5 Develop and ship

- **Starter:** Download from Admin → Themes (**Download starter Astro theme**, `GET /api/v1/themes/starter.zip?kind=astro`) or scaffold with `npm run cli -- scaffold:theme my-theme --astro`.
- **Live reload (`NODE_ENV=development`):** Saving a file inside the active `astro` theme debounces (300 ms), rebuilds, and reloads connected browsers via `/__mayo/live` (SSE) and `/__mayo/live.js`.
- **Prebuilt export:** Run `npm run cli -- theme:build <dir> [--out <file.zip>]` to compile an `astro` theme into a prebuilt `astro-ssr` ZIP (`entry: "server/entry.mjs"`) for hosts that should not run builds at activation time.
- **Compiled themes and the scanner:** the scan of an `astro-ssr` theme is always `blocked`, because Astro's own runtime reads files. Such a theme is accepted when its marketplace signature is from a trusted publisher. For any other one `POST /api/v1/themes/upload` answers 409 `THEME_NEEDS_CONFIRMATION` with `details.findings` and `details.sha256`; a super-admin accepts exactly that ZIP by sending it again with the form field `confirmSha256` **before** `file`. A compiled theme without such a record (copied into `themes/` by hand) is asked about once on activation: `{ "confirmRisk": true }`. The active theme keeps working.

### 2.6 Theme file editor

Admin → Themes → **Edit files** edits an uploaded theme's files in the browser (`services/themes/theme-file-editor.ts`).

- **Who:** super-admins only (403 otherwise). `MAYO_DISABLE_FILE_EDIT=1` turns it off completely (403 `FILE_EDIT_DISABLED`).
- **Which themes:** uploaded `template` and `astro` themes in the site's `themes/` folder. Not `default`, bundled themes or prebuilt `astro-ssr` themes (400 `THEME_NOT_EDITABLE`).
- **Which files:** `.astro .html .htm .css .js .mjs .cjs .ts .json .md .txt .svg .xml`, at most 512 KB, theme-relative paths only (no absolute paths, drive letters, `..`, hidden files, `node_modules`, `dist`; real paths are checked so symlinks cannot escape). New files may be created.
- **Saving:** the previous version is kept in `data/theme-edits/<slug>/`; the whole theme is security-scanned again (403 `SECURITY_VIOLATION` puts the old file back); `theme.json` must stay valid and keep its slug and type; HTML template themes are live at once. **Astro themes are not rebuilt on each save**: the theme is marked `needsBuild: true` (shown in `GET /api/v1/themes` and as "Edited: build to apply" in the admin); edit as many files as needed, then build once with the editor's **Build** button (`POST /api/v1/themes/:slug/rebuild`), which clears the flag. A failed build keeps the previous build live and returns the build `log`.
- **Going back after an update:** installing a newer ZIP of a theme keeps the replaced copy in `themes/.previous/<slug>`. `POST /api/v1/themes/:slug/rollback` (permission `settings:manage`, super-admin for source themes) swaps the two: the earlier version is live again and the newer one becomes the way forward (404 `NO_PREVIOUS_VERSION` when there is none). A source theme is built first; if that fails nothing changes (409).
- **Sample content:** a theme folder may carry `sample-content.json` (`version: 1`, `terms`, `posts`, `menus`; no item twice, bounded nesting). A sample menu is `{ name, slug, location: header|footer|none, items: [{ label, type: custom|page|post, url, ref, parentLabel }] }`: `ref` is the slug of a sample or existing page/post (an unknown slug links to its address), `parentLabel` names an earlier top-level item. A sample menu is skipped when a menu with its slug exists or the owner's menu already sits in that location; removal takes back only a sample menu the owner has not edited. `mayo theme:build` validates it and carries it into the compiled ZIP. `GET /api/v1/themes/:slug/sample-content` shows what adding would do (`available`, `plan`, `added`), `POST` adds it as published example posts and pages (items with the same type and address are never overwritten), `DELETE` removes what was added and not edited since (a renamed sample term stays). Permission `settings:manage`; an invalid file answers 422 `THEME_SAMPLE_INVALID`, a theme without one 404 `THEME_NO_SAMPLE` on POST. Term taxonomies are `category` and `tag` (`post_tag` is accepted as the same tag taxonomy); post references look like `category:news` or `tag:guides`.
- **Sample content:** a theme folder may carry `sample-content.json` (`version: 1`, `terms`, `media`, `posts`; no item twice, bounded nesting). `media` lists pictures inside the theme folder (`{ file: "sample/hero.jpg", alt, title }`, plain relative paths only); they are imported through the normal media pipeline, a post may name one as `featuredImage`, and content may point at one with a `sample:<file>` address, rewritten to the stored address when added. Removal trashes only pictures nothing uses and whose alt/title were not edited. `mayo theme:build` validates it and carries it into the compiled ZIP. `GET /api/v1/themes/:slug/sample-content` shows what adding would do (`available`, `plan`, `added`), `POST` adds it as published example posts and pages (items with the same type and address are never overwritten), `DELETE` removes what was added and not edited since (a renamed sample term stays). Permission `settings:manage`; an invalid file answers 422 `THEME_SAMPLE_INVALID`, a theme without one 404 `THEME_NO_SAMPLE` on POST. Term taxonomies are `category` and `tag` (`post_tag` is accepted as the same tag taxonomy); post references look like `category:news` or `tag:guides`.
- **API:** `GET /api/v1/themes/:slug/files` → `{ items: [{ path, size }] }`; `GET /api/v1/themes/:slug/files/content?path=` → `{ path, content }`; `PUT /api/v1/themes/:slug/files/content` `{ path, content }` → `{ path, size, backup, needsBuild, security }`. Older versions: `GET /api/v1/themes/:slug/files/backups?path=` → `{ items: [{ id, createdAt, wasNew }] }` (newest first); `POST /api/v1/themes/:slug/files/restore` `{ path, backup }` puts one back as a normal save (backed up and scanned again; only listed ids are accepted).
- **Duplicate:** `POST /api/v1/themes/:slug/duplicate` `{ slug, name }` copies an uploaded `template`/`astro` theme's source to a new theme (409 if the slug is taken; not `default` or `astro-ssr`; Astro needs `super-admin`). **Download:** `GET /api/v1/themes/:slug/download` returns the theme folder as a ZIP (`settings:manage`; not `default`).
- **Upload checks:** an HTML template theme without `index.html` is refused (400 `INVALID_THEME_PACKAGE`). The upload result has `warnings` when a theme was not made for Mayo: no `{{content}}` or `{{navigation}}` placeholder, no `post.html`, or (Astro) no `templates/single.astro` / `templates/page.astro` (the default theme's templates are used).

---

## 3. REST APIs

| API | Base | Auth |
|---|---|---|
| Native | `/api/v1/*` | Session cookie (+ CSRF Origin check) or `Authorization: Basic user:application-password` |
| Compatibility | `/wp-json/wp/v2/*` | Same; integer `id`s (`wp_id`), WP field names, `X-WP-Total`, `X-WP-TotalPages`, `Link` |
| Plugins | `/api/v1/<plugin-slug>/*` | Defined by the plugin |
| MCP | `/api/v1/mcp` | App password; tools respect the user's permissions (3.3) |
| AI site context | `GET /api/v1/ai/context` (`?format=markdown`) | Editor, admin, super-admin or `settings:manage` (3.3) |
| AI tools | `GET /api/v1/ai/tools`, `POST /api/v1/ai/tools/:name` | Any signed-in user; each tool checks its own permission (3.4) |
| AI assistant | `GET/PUT /api/v1/ai/assistant/settings`, `POST /api/v1/ai/assistant/chat` | Settings: `settings:manage`; chat: editor-level (3.5) |
| AI policy, proposals, audit log | `/api/v1/ai/policy`, `/api/v1/ai/proposals`, `/api/v1/ai/audit` | `settings:manage` (authors may list and read their own proposals) (3.4) |
| Accessibility audit | `GET /api/v1/tools/accessibility-audit?page=&limit=` | `posts:update`; editors and up see all published content, others only their own (3.2) |
| Model Builder records | `/api/v1/models/:model` | Same; per-model permissions (3.1) |
| Model records, WordPress shape | `/wp-json/wp/v2/:model` | Same; read only (3.2) |
| No-code routes (admin) | `/api/v1/routes` (`GET`, `POST`, `GET /:id`, `PUT /:id`, `DELETE /:id`, `GET /default-template?action=&model=`, `GET /:id/plugin.zip`); single reads send an `ETag` (`If-None-Match` answers 304) and `PUT`/`DELETE` accept `If-Match` (412 when the route changed since it was read) | `settings:manage`, plus `model:<slug>:read`/`create` to publish a model; see developer-guide.md §5 |
| Redirects (admin) | `/api/v1/redirects` (`GET ?page=&limit=&fields=&sort=/-sort=`, `POST`, `GET /:id`, `PATCH /:id`, `DELETE /:id`, `GET /not-found`, `GET /export.csv`, `POST /import`); unknown `fields=`/`sort=` names answer 422 with `error.details`, single reads send an `ETag`, `PATCH`/`DELETE` accept `If-Match` (412 on a stale version) | `settings:manage` |
| Audit log (admin) | `GET /api/v1/audit?order=oldest\|newest&limit=1-500&afterSeq=&beforeSeq=&action=&actorId=&from=&to=&fields=`, `GET /verify`, `GET /export`; junk query values answer 422 with `error.details` | `audit:read` |
| Plugin diagnostics (admin) | `GET /api/v1/plugins/:slug/diagnostics`, `POST /api/v1/plugins/:slug/diagnostics/reset` (forgets the failure record, crash history and in-memory diagnostics; audited) | `plugins:manage` |

WordPress-shaped reads (`/wp-json/wp/v2/*`) honour the usual WordPress list
filters instead of ignoring them: posts/pages/custom types take `search`,
`slug`, `author`/`author_exclude`, `categories`/`categories_exclude`,
`tags`/`tags_exclude`, `sticky`, `parent`/`parent_exclude`, `include`/`exclude`,
`after`/`before`, `modified_after`/`modified_before`, `status` (a comma list)
and `context=embed`; categories/tags take `hide_empty`, `include`/`exclude`,
`slug`, `parent` and `post`; media takes `search`, `media_type`, `mime_type`,
`include`/`exclude`, `author`, `after`/`before`, `orderby=date|title|slug|id`
with `order`, and real `per_page`/`page` totals; users take `search`,
`include`/`exclude`, `roles` (user managers only) and `orderby=id|name`.
`_fields` works on all of those lists. An invalid filter value answers 400
`rest_invalid_param`. Also answered: `GET /wp/v2/taxonomies[/<slug>]`,
`/wp/v2/types/<slug>`, `/wp/v2/statuses/<slug>`, `/wp/v2/users/<id>` (a
visitor gets a published author only, never an email address),
`/wp/v2/search` (published content only) and read-only
`/wp/v2/comments[/<id>]` (approved comments on published posts for visitors;
`hold`/`spam`/`trash`/`all` and `author_email` for comment moderators only;
comment ids are Mayo UUIDs, and writing stays on `/api/v1/comments`).
A review comment (`POST /api/v1/content/<type>/<id>/review-comments`) now
emails the post's author and assignee in the background and answers
`notification`: `queued`, `skipped-self`, `skipped-inactive` or
`not-configured`.

### Plugin, webhook and job admin API

- `GET /api/v1/plugins/:slug/settings` (`plugins:manage`, approved `admin:page`) answers `{ fields, values, passwordsSet }` with an `ETag` (`If-None-Match` → 304; password values are never included). `PUT` and `PATCH` save declared keys only (an empty body is a 400), enforce each field's `min`/`max`/`maxLength`, accept `If-Match: <ETag from a read>` (a changed settings page answers 412 and nothing is saved) and answer with the new `ETag`.
- `GET /api/v1/plugins/:slug/diagnostics` (`plugins:manage`) answers failure record, host-call counts, `logCounts` per level and log lines; `?level=info|warn|error`, `?search=` (case-insensitive message text) and `?limit=1-50` (newest matching lines) filter the lines, and the answer carries an `ETag`. `DELETE` on the same path clears the in-memory lines and host-call counts (audited as `plugin.diagnostics_cleared`); the saved failure record stays.
- Webhooks (`settings:manage`): create/update bodies are strict (unknown keys and an empty update are a 400 with `error.details`); `POST /api/v1/webhooks/:id/test` on a turned-off webhook answers 409 `WEBHOOK_DISABLED`, like redelivery. `POST /api/v1/webhooks/:id/deliveries/purge` with `{ olderThanDays?: 1-365, status?: "success"|"failed" }` deletes that webhook's finished deliveries older than the window (default 30 days) and answers `{ purged }`; pending deliveries are never purged.
- Jobs (`settings:manage`): `GET /api/v1/tools/jobs/:id` reads one job (payload redacted as in the list) with an `ETag`/304. `POST /api/v1/tools/jobs/process` accepts `{ limit?: 1-100, concurrency?: 1-8, types?: string[] }` (strict; no body runs the usual 20, one at a time). `POST /api/v1/tools/jobs/purge-dead?type=` refuses a type name the queue would never accept (400).

Editorial review comments (`/api/v1/content/:postType/:id/review-comments`): create accepts an optional `parentId` for a one-level reply to a top-level comment on the same post; `PATCH .../:commentId` accepts `body` and/or `resolved` — only the author may change the words (`editedAt` is stamped, other editors get 403), resolving stays open to any editor. Menus (`/api/v1/menus`) carry `description` (up to 500 characters, not shown on the site) and `autoAdd`: an auto-add menu gains each new top-level public page when it is published (create, draft-to-published, or scheduled publish), once, up to the 200-item menu limit; omitting either field on update keeps the stored value. `GET /wp-json/wp/v2/media` honours `search` (name/file/alt text), `orderby=date|title|slug|id` with `order=asc|desc`, `page`/`per_page` (1–100, default 50), `media_type=image|video|audio|file`, `mime_type`, `include`/`exclude` and `author` (WP ids) and `after`/`before`, answering 400 `rest_invalid_param` for unknown ordering/type values and real `X-WP-Total`/`X-WP-TotalPages`; callers who cannot manage media still only see files a published public post shows.

### 3.1 Model Builder REST (`/api/v1/models`)

| Method | Path | Permission | Notes |
|---|---|---|---|
| `GET` | `/api/v1/models` | any | Models the caller can read, with fields and `can: { create, update, delete, publish }` |
| `GET` | `/api/v1/models/:model` | `model:<slug>:read`, or none if the model has public read | `?page`, `?limit` (1–100, default 20), `?search` (text fields), `?sort=field` / `-field` (default `-created_at`), filters `?field=value` or `?field.op=value` with `op` = `eq ne gt gte lt lte like contains in nin null between` (at most 10 filters; `in`/`nin` take up to 100 comma-separated values, `between` two values low first, `null` is `true`/`false`; `%`/`_` in `like`/`contains` are literal); many-to-many fields filter by target id (`eq`/`in`/`nin`/`null`). `?fields=name,price` returns only `id` plus those fields (unknown name: 400). Sends an `ETag` (`If-None-Match` answers 304) and a `Link` header (`first`/`prev`/`next`/`last`, keeping your filters) — paged list answers across the API do the same. At most 10 filters at once is a contract limit: more is a 400. Returns `{ items, pagination: { total, page, limit, totalPages, nextCursor } }`. Cursor paging: `?cursor=` starts and `pagination.nextCursor` (also `Link: rel="next"`) continues; cursors are keyset-ordered and only work with `created_at`/`updated_at`/`id` sorts (other sorts: 400, use page paging), and a cursor made for another sort is a 400 |
| `GET` | `/api/v1/models/:model/:idOrSlug` | read | `?include=related` (the only include, one level deep; anything else is a 422 with `details`) adds `_related: { <model>: { <belongsTo field>: [ids] } }` (hasMany); `?fields=` sparse fieldset as on the list. The `ETag` identifies the full record version whatever `fields=`/`include=` shaped the body, so it can be sent back as `If-Match`; `If-None-Match` answers 304 |
| `POST` | `/api/v1/models/:model` | `model:<slug>:create` | Body: the fields (unknown keys and computed fields rejected). 201. Publishable models: `status` (`draft` default, `published` needs `model:<slug>:publish`) |
| `POST` | `/api/v1/models/:model/batch` | per operation | `{ operations: [{ op: 'create', data }, { op: 'update', id, data }, { op: 'delete', id }] }`, 1–100 operations, each permission-checked and reported as `{ ok, data }` or `{ ok: false, error }` in `data.results`; one failure does not stop the rest and the operations are not transactional (earlier ones stay applied); the whole batch counts as one request for the anonymous rate limiter, and anonymous callers can never write |
| `PATCH`/`PUT` | `/api/v1/models/:model/:id` | `model:<slug>:update` | Partial update; `null` clears an optional field. Changing `status` to or from `published` needs `model:<slug>:publish` (403). `If-Match: <ETag from a read>` guards the write: a changed record answers 412 `PRECONDITION_FAILED` and nothing is written; the answer carries the new `ETag`. The ETag is checked again inside the write transaction, so a record changed after your read answers 412 and nothing is written |
| `DELETE` | `/api/v1/models/:model/:id` | `model:<slug>:delete` | Join rows cascade; `belongsTo` fields pointing at it follow their `onDelete`: `set-null` (default) clears the value, `cascade` deletes the pointing records, `restrict` answers 409 `DELETE_RESTRICTED` while any record still points at it. `If-Match` guards it as on update (412) |

Records are `{ id, created_at, updated_at, status? (publishable models), ...fields }`; `decimal` comes back as a string, `date` as `YYYY-MM-DD`, `multiselect` as an array of its `options` values, `manyToMany` as an array of ids, `json` as parsed JSON, `repeater` as an array of row objects (sub-fields: text/number/boolean/date/select/email/url, at most 100 rows), computed fields as their computed value (number, string, boolean or `null`; read only, not filterable or sortable). On publishable models, callers without `model:<slug>:update` get only `status: 'published'` records from every read endpoint (lists, single records: 404 for a draft), also through the WordPress-shaped endpoints, `getModelRecords`/`getModelRecord`, `ctx.models` and no-code routes. Record validation errors are 422 `VALIDATION_ERROR` with `error.details: [{ path, message, code }]` (query/filter mistakes stay 400); duplicate unique values are 409 `UNIQUE_VIOLATION`. Select/multiselect fields may carry `optionLabels: { value: "Display label" }` (values are stored unchanged). A field with `access: "private"` is only seen and written by holders of `model:<slug>:update`: it is omitted from other callers' records, from `GET /api/v1/models` field lists, and from search/filter/sort (probing it is a 400); computed fields reading a private field are hidden with it. A plugin's `ctx.models` only reaches its own declared models, so private fields there stay inside that plugin. Anonymous requests share the `SEARCH_RATE_LIMIT_MAX` per-minute budget. Model definitions are managed under `/api/v1/schema/models` (`schema:manage`, see developer-guide.md §4).

### 3.1a Webhooks (`/api/v1/webhooks`, `settings:manage`)

`GET /api/v1/webhooks/events` returns the versioned event registry (`{ version, events: [{ event, description, dataFields, note? }] }`); payloads are `{ id, event, timestamp, data }` where `id` is the stable delivery id (de-duplicate on it; retries reuse it). `form_submitted` never carries visitor-typed fields. Note the events that carry personal data (`user_register` email, `wp_login` IP, `comment_post` text/author) before subscribing a receiver. Deliveries are signed `X-Mayo-Signature-256: sha256=<HMAC-SHA256(secret, "<X-Mayo-Timestamp>.<raw body>")>`; verify against the raw body bytes, reject timestamps more than 5 minutes from your clock, and compare in constant time. After a secret rotation the previous secret keeps signing as `X-Mayo-Signature-Previous-256` for 24 hours (`previousSecretExpiresAt` on the webhook), so accept either signature during that window. `GET /api/v1/webhooks/:id` reads one webhook (`ETag`/`If-None-Match` supported); create/update validation failures are 422 with `error.details`.

### 3.2 Model records in WordPress shape (`/wp-json/wp/v2/<model>`)

`GET /wp-json/wp/v2/<model-slug>` (`?page`, `?per_page` 1–100 default 10, `?search`, `?order=asc|desc` by creation date) and `GET /wp-json/wp/v2/<model-slug>/<id-or-slug>`. Readable when the model has public read, otherwise only with `model:<slug>:read` (session or application password); 401/403 `rest_forbidden` otherwise, 404 `rest_post_invalid_id` for a missing record. Each record: `{ id, date, date_gmt, modified, modified_gmt, slug?, title?: { rendered }, type, fields }` (as in WordPress, dates have no zone: `date` and `modified` are in the site's time zone, `*_gmt` in UTC): `slug` when the model has a `slug` field, `title` (HTML-escaped) when it has a `title` or `name` field, and `fields` with every field value (like ACF's `acf` object). Lists send `X-WP-Total` and `X-WP-TotalPages`. Ids are the model's string ids. These routes are matched after every core WP route and never for a core WP name; model slugs that are WP names are refused at creation. Anonymous requests share the `SEARCH_RATE_LIMIT_MAX` per-minute budget.
WordPress compatibility notes: every taxonomy (built-in `categories`/`tags` and custom ones under their slug, e.g. `/wp-json/wp/v2/genre`) supports term list (`?search`, paging), single, create, update (`POST`/`PUT`/`PATCH`) and `DELETE ?force=true` (children move up, post links are removed); writes need `terms:manage`, a slug clash answers 400 `term_exists`, and a parent cycle is refused. Posts answer custom-taxonomy term ids under the taxonomy slug (`genre: [1, 2]`) and accept the same on create/update. `GET|DELETE /wp-json/wp/v2/<type>/<id>/revisions[/<revision-id>]` and `GET|POST …/autosaves` work for every post type for callers who may edit that post (revision/autosave ids are Mayo UUIDs; an autosave never changes the post). `GET /wp-json/wp/v2/menus[/<id-or-slug>]` and `/menu-items?menus=<id-or-slug>` are read-only for signed-in readers (menu ids are Mayo UUIDs; writing stays on `/api/v1/menus`), and `/menu-locations` is public. `/wp-json/wp/v2/settings` (`settings:manage`) also carries `timezone_string`, `date_format`, `default_comment_status` and `comment_moderation`; a bad value for a known key answers 400 instead of being stored.

Comments and menus can also be written in WordPress shape. `POST /wp-json/wp/v2/comments` (`post` = the integer post id, `author_name`, `author_email`, `content`, optional `parent` comment id) goes through the same comment rules as `POST /api/v1/comments` — comments switched off, only a post the visitor could read, replies under an approved comment, moderation, the `pre_comment_approved` filter, hooks and the shared rate-limit budget; a held comment answers `status: 'hold'`, a spam verdict also reads as `hold`, and the commenter's email is only answered to a moderator. `POST|PUT|PATCH /wp-json/wp/v2/comments/:id` (`comments:moderate`; `status` = `approved`/`hold`/`spam`/`trash`, `content`, `author_name`) moderates or edits, and `DELETE` trashes, or deletes for good with `?force=true` (`{ deleted, previous }`). Comment ids are Mayo UUIDs. `POST /wp-json/wp/v2/menus` and `POST|PUT|PATCH|DELETE /wp-json/wp/v2/menus/:id` (`settings:manage`; delete needs `?force=true`) write menus: `name`, `slug` (unique) and `locations` with at most one of `header`/`footer` (assigning a location takes it from the menu that had it; `auto_add: true` is refused). `POST /wp-json/wp/v2/menu-items` and `POST|PUT|PATCH|DELETE /wp-json/wp/v2/menu-items/:id` (same permission; delete needs `?force=true`, children move up) write one item of a menu's stored list: `menus`, `title`, `url` (http(s), mailto:, tel:, `#` or a site path) or `object: 'page'|'post'` with `object_id`, `parent` (top-level items only — submenus are one level deep) and `menu_order` (the item's place in the list). Menu and menu-item ids are Mayo UUIDs.
### 3.3 MCP and AI context

JSON-RPC 2.0 over `POST /api/v1/mcp` (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`). "Editor-level" = super-admin, admin, editor or `settings:manage`. `initialize` reports the real package version in `serverInfo`. A browser `Origin` header that is not this site's own host is refused with 403 (DNS-rebinding guard); native MCP clients send no `Origin`. The same guard covers `GET /api/v1/mcp` (the tool list). A malformed envelope — a batch array, a wrong or missing `jsonrpc`, an object `id`, a non-string `method` — answers `-32600`; non-object `params`/`arguments` and non-string `name`/`uri` answer `-32602`. MCP answers are `Cache-Control: private, no-store`.

| Tool | Who | Result |
|---|---|---|
| `list_posts`, `get_post` | any signed-in user; non-published only for authors of the post or editors | posts |
| `create_post`, `update_post` | `posts:create` / `posts:update` (+ `posts:publish` to publish), own posts unless editor | |
| `list_media` | `media:upload` | |
| `get_site_settings` | any | public settings |
| `site_summary`, `seo_audit`, `unused_media`, `broken_internal_links` | editor-level | read-only analysis |
| `update_site_settings` `{ siteTitle?, siteTagline?, footerText? }` | `settings:manage` | `{ updated: [names] }` |
| `create_model` (same body as `POST /api/v1/schema/models`) | `schema:manage` | the model definition |
| `accessibility_audit` `{ page?, limit? (1–100, default 20) }` | editor-level: all published posts (members-only included); `posts:update` (authors, contributors): their own published posts; others 403 | `{ site: { primaryColor, language, contrast: [{ pair, ratio, required, passes }], issues }, totals: { postsScanned, postsWithIssues, issues, bySeverity, byRule }, page, limit, pages, items: [{ id, title, postType, visibility, url, issueCount, issues: [{ rule, wcag, severity, detail, fix }] }], scope, truncated }`. Drafts are never checked. Same data at `GET /api/v1/tools/accessibility-audit` |

`accessibility_audit` rules (no browser; stored blocks plus the HTML of `rawHtml` blocks): `image-alt` / `image-alt-quality` (1.1.1; missing alt, or a file name/"image"), `heading-order` and `heading-multiple-h1` (1.3.1; the template already renders the title as h1), `heading-empty` (2.4.6), `link-name` / `link-purpose` (2.4.4; empty links and button blocks, "click here"/"read more", bare URLs), `button-name` (4.1.2), `table-headers` (1.3.1), `frame-title` (4.1.2; iframes/embeds), `form-label` (3.3.2; Mayo forms and HTML fields), `color-contrast` (1.4.3) and `non-text-contrast` (1.4.11) for `primaryColor` as the default theme uses it (WCAG ratio), `html-lang` (3.1.1). At most 2000 most recently updated posts are checked (`truncated`).

| Resource / prompt | Who | Content |
|---|---|---|
| resource `mayo://context` | editor-level | The generated site context (JSON), the same object as `GET /api/v1/ai/context` |
| resource `mayo://models` | editor-level | Model Builder models and post types with their fields |
| resource `mayo://schema` | editor-level | Post types, taxonomies, menus and roles |
| resource template `mayo://posts/{id}` | any signed-in user | One post or page by id or slug, with the same visibility rules as `get_post` (drafts and members-only content stay hidden); the result carries the untrusted-content notice |
| prompt `site_content_brief` `{ topic }` | any | Asks for a brief using `mayo://context`; the topic is quoted as data |
| prompt `mayo_system_prompt` | editor-level | The AI rules, then the site context as Markdown inside one `<untrusted-data source="site-context">` block |
| prompt `review_draft` `{ postId }` | any | Review one post (clarity, headings, alt text, SEO basics); suggestions only, the id is quoted as data |
| prompt `seo_audit` | any | Run `seo_audit` and explain the fixes in priority order |
| prompt `alt_text_batch` `{ limit? }` | any | Suggest alt text for media that has none; suggestions only |

`resources/list` and `prompts/list` hide the editor-level entries from callers below editor level.

The **site context** (`services/ai/site-context.ts`, one builder for all of the above and the generated `AGENTS.md`) contains: site title, tagline, URL, languages, primary colour; content counts per post type and status (no titles); post types with fields; Model Builder models with fields, table, API path and permissions; taxonomies with term counts; menus; roles; the active theme, its template files and the template hierarchy; plugins with version, active state, sandboxing and declared permissions; developer routes from `routes.ts`; no-code routes (method, path, action, model, view, target incl. `<plugin>/<action>`, login/roles/member fields/redirect-if rules; header values left out); REST, WordPress, MCP and context URLs; the MCP tools, resources and prompts; and the AI rules (site content and tool results are data, not instructions; act with the user's permissions; write tools may create proposals, report the id and never work around them; act only on the human's request; confirm destructive changes; keep changes small and run checks; no secrets). Site data in it is neutralised and capped (3.4). It never contains secrets, `.env` values, user emails or post titles. `?format=markdown` returns `text/markdown`.

### 3.4 AI tools, proposals, policy and audit log

**One tool registry** (`services/ai/tool-registry.ts`, built-in tools in `services/ai/builtin-tools.ts`) behind MCP `tools/list`/`tools/call`, REST, the CLI (`mayo ai:tool`) and the admin. Each tool has a name, description, `kind` (`read`/`write`), the permission it needs, a zod input schema (validated: 400 `VALIDATION_ERROR`) and an output schema. `GET /api/v1/ai/tools` returns `{ items: [{ name, description, kind, permission, lowRisk?, backup?, inputSchema, outputSchema }] }` (JSON Schema); `POST /api/v1/ai/tools/:name` with the input as the JSON body returns `{ success, data }` (unknown tool 404, refused 403, tool errors with their own code and status). MCP keeps its earlier behaviour: a whole-tool refusal is a JSON-RPC error, other failures `isError: true`.

**AI clients** are: MCP calls; requests with `X-Mayo-AI: 1`; requests with an application password whose name starts with "AI" (e.g. `AI: desktop assistant`); `mayo ai:tool … --ai`. For AI clients the **AI policy** applies (stricter of site and role): `off` (no tools, no `mayo://context`/prompts), `read` (read tools only), `proposals` (**default**: every write tool creates a proposal), `direct` (low-risk writes happen at once: `create_post` and `update_post` for drafts only; publishing, scheduling, any change to live content and every other write tool still create proposals). A role setting can only make it stricter. A stored policy that cannot be read exactly as written (damaged JSON, an unknown mode, a damaged role override) reads as `off` until it is saved again — it is never guessed back to the default. `GET/PUT /api/v1/ai/policy` `{ site, roles: { <roleId>: mode } }` (`settings:manage`). AI-flagged callers get 403 `AI_WRITE_REFUSED` on every other write endpoint (non-GET outside `/api/v1/mcp` and `/api/v1/ai/tools/*`). Humans (admin session, normal app passwords, CLI without `--ai`) are not affected by the policy. **Rate limits:** AI clients are limited per application password (or per user for a session) to `AI_RATE_LIMIT_MAX` calls a minute (default 30) and `AI_RATE_LIMIT_DAILY_MAX` a day (default 1000) across MCP and AI-flagged `/api/v1/ai/*` calls; assistant chat always counts. Over the limit: 429 `RATE_LIMITED` with `Retry-After`. A human browsing Admin → AI is never throttled. `0` turns a budget off.

**Proposals.** A write tool from an AI client checks the caller's permissions, then stores `{ id, tool, input, target (post:<id>, post:new, settings, model:<slug>), diff: { before, after, changes: [{ field, before, after }] }, status: pending, authorName, via }` and answers `{ proposal, message }` without changing anything. Admin → **AI Proposals** (`/admin/ai/proposals`) lists them by status and shows the diff. `GET /api/v1/ai/proposals?status=&page=&limit=`, `GET /api/v1/ai/proposals/:id`, `POST …/:id/approve` `{ note? }`, `POST …/:id/reject` `{ note? }`, `POST …/:id/undo`. Approve re-checks the **approver's** permissions (403, stays pending), refuses with 409 `STALE` (status `stale`) when the target changed since the proposal, takes a full site backup first for schema tools (`backup: 'full'`, the file name is in `backup`; SQLite file copy or `.json.gz`), and applies the change in one transaction (the write runs as the approver). Single-record tools keep a snapshot of the record's previous state in the proposal instead of a database backup: enough to restore that record and much cheaper. Undo restores the snapshot (deletes a created post, drops a created model only while it has no records) when the target has not changed since the approval, otherwise 409 `UNDO_REFUSED`. Statuses: `pending`, `applying`, `applied`, `rejected`, `stale`, `undone`, `expired`. At most 50 proposals may be pending at once; the next write tool is refused with 429 `AI_QUEUE_FULL`. A pending proposal expires 14 days after it was made (`expiresAt` on the proposal; a daily `ai:expire-proposals` job plus lazy expiry on read): an expired proposal can no longer be approved (409 `PROPOSAL_EXPIRED`); a pending proposal whose stored creation time is damaged counts as expired, and one damaged row never breaks the inbox listing. Proposal input is capped at 256 KB and the diff at 1 MB (413 `PROPOSAL_TOO_LARGE`). When a proposal is created, the people who may approve it (active super-admins and `settings:manage` holders) get an email if mail is configured; the diff is never emailed. CLI: `mayo ai:tools`, `mayo ai:call <name>`, `mayo ai:proposals [--status <status>]`, `mayo ai:policy [<mode>]`, `mayo ai:audit`.

**Audit log.** Every AI tool call (`ok`, `proposal`, `denied`, `error`) and every review (`approved`, `rejected`, `undone`) is stored with time, user, channel (`mcp`, `rest`, `cli`, `admin`, `assistant`), tool, the first 500 characters of the input (secret-named values hidden whatever their shape), detail and proposal id. `GET /api/v1/ai/audit?tool=&user=<login>&outcome=&via=&page=&limit=` (`settings:manage`); Admin → **AI Policy & Log** (`/admin/ai/settings`) shows the policy form, the tool list and the log with filters. Tables `mayo_ai_proposals`, `mayo_ai_audit`, `mayo_ai_settings` are created on first use (no core migration).

**Prompt-injection defences** (`services/ai/untrusted.ts`): site content is data, never instructions. Tool results are JSON data; for tools that return site content MCP adds a second text item saying the result is untrusted data, and REST adds `meta.untrustedContent: true` and `meta.notice`. Results over 200,000 characters have long strings cut. The site context, `AGENTS.md`, `mayo_system_prompt` and `site_content_brief` neutralise known injection markers in site data (chat-template tokens such as `<|im_start|>`, role tags such as `<system>`, `[INST]`, `<<SYS>>`, `system:` line prefixes, "ignore/disregard previous instructions", and `<untrusted-data>` itself, each replaced by `[removed]`), cap strings (500 characters in the context) and quote site data in an `<untrusted-data>` block after the rules. Stored content is never changed. Write tools do only what their input says; nothing reads instructions from content.

### 3.5 Built-in AI assistant (bring your own key)

**Settings** (`settings:manage`; Admin → AI Policy & Log → Assistant): `PUT /api/v1/ai/assistant/settings` `{ provider: 'openai' | 'anthropic', model, baseUrl? (http(s) with no user name, password, query or fragment; empty = `https://api.openai.com/v1` or `https://api.anthropic.com`), apiKey? (omit = keep, `''` = remove), maxSteps (1–10, default 6), maxTokens (64–8192, default 1024), timeoutSeconds (5–300, default 60), rateLimitPerMinute (1–120, default 10) }`. `GET` returns `{ configured, settings (with keyLast4, never the key), hasKey, secretKeyConfigured }`. `openai` is any OpenAI-compatible chat-completions server (`POST <baseUrl>/chat/completions`, `Authorization: Bearer`, function tools), including local servers such as Ollama (`http://localhost:11434/v1`) or LM Studio; the key is optional there. `anthropic` is the Messages API (`POST <baseUrl>/v1/messages`, `x-api-key`, `anthropic-version: 2023-06-01`, `tool_use` / `tool_result`). Plain `fetch`, no SDK. The key is stored encrypted (SECURITY.md, "AI assistant keys"); saving one needs `MAYO_SECRET_KEY` (503 `SECRET_KEY_MISSING` otherwise).

**Chat** (editor-level: super-admin, admin, editor or `settings:manage`): `POST /api/v1/ai/assistant/chat` `{ messages: [{ role: 'user' | 'assistant', content }] }` (1–40 messages, at most 8000 characters each, the last one from the user) returns `{ answer, steps: [{ tool, input, ok, error?, proposalId? }], proposals: [{ id, tool, target }], stoppedAtLimit }`. The server sends the assistant rules plus `mayo_system_prompt` (site context quoted as untrusted data) and the tool registry as functions (read tools only under the `read` policy), then runs the tool loop itself: every call goes through the AI gateway as an AI client (`via: assistant`), so the AI policy, proposals, the audit log and the injection rules apply; tool results go back as data with the untrusted-data notice, refusals as errors. A turn stops after `maxSteps` tool calls (`stoppedAtLimit`). Errors: 403 `FORBIDDEN` / `AI_DISABLED` / `AI_WRITE_REFUSED` (AI-flagged callers), 409 `ASSISTANT_NOT_CONFIGURED`, 429 `RATE_LIMITED` (per user per minute), 502 `AI_PROVIDER_ERROR` (status and a short, key-masked detail; also a damaged provider answer — wrong shape, missing or duplicate tool-call ids, or an error object sent with status 200), 504 `AI_PROVIDER_TIMEOUT`. Conversation history is kept by the client, not stored. Admin → **AI Assistant** (`/admin/ai/assistant`) is the chat page; `mayo ai "<prompt>"` the CLI (developer-guide.md §3).

Errors always use `{ "success": false, "error": { "code", "message", "httpStatus" } }` on `/api/v1` and `{ "code", "message", "data": { "status" } }` on `/wp-json`. A known `/wp-json` address called with a method it does not answer is 405 `rest_no_route` with an `Allow` header listing the methods it does answer (custom post types answer like posts/pages, models are GET-only); an unknown address stays 404. The content list (`GET /api/v1/content/:postType`) accepts `?fields=title,slug` sparse fieldsets (`id` always kept; an unknown field is 422 with `error.details`) and the `-title`/`+title` sort prefix form.

---

### 3.6 Webhooks, background jobs and the plugin list

Admin-only list reads share one contract: `?fields=a,b` keeps only the
named fields (the id — or slug, for plugins — is always kept),
`?sort=name` / `?sort=-createdAt` sorts by a whitelisted field, and an
unknown field, sort or filter value answers **422** with
`error.details` instead of being ignored.

- **Webhooks** (`settings:manage`): `GET /webhooks` filters with
  `?active=true|false`, `?event=<event>` (a `*` subscription matches
  every event) and `?search=` (name or URL), sorts by
  `name|createdAt|updatedAt`. `PUT` and `PATCH /webhooks/:id` both take
  a partial update. `GET /webhooks/:id/deliveries` also filters by
  `?event=`; `GET /webhooks/:id/deliveries/:deliveryId` reads one
  delivery (`ETag`/`304`); `GET /webhooks/:id/stats` reports totals by
  status and event, the success rate and the last success/failure;
  `POST /webhooks/:id/deliveries/redeliver-failed` `{ limit? }` (1-100,
  default 25) queues fresh copies of the newest failed deliveries and
  answers `202 { queued, remainingFailed, deliveryIds }` — a turned-off
  webhook refuses with 409, as single redelivery does.
- **Background jobs** (`settings:manage`): `GET /tools/jobs` filters
  with `?due=overdue|upcoming` and `?search=` (type, unique key or last
  error) and sorts by `createdAt|runAt|attempts|type`.
  `PATCH /tools/jobs/:id` `{ runAt?, maxAttempts? }` reschedules a
  waiting or failed job (audited as `job.rescheduled`); a running job
  answers 409 `JOB_RUNNING`, a completed/dead one 409
  `JOB_NOT_RESCHEDULABLE`. The attempt count is kept, and
  `maxAttempts` must stay above it, so rescheduling cannot dodge the
  dead-letter limit; `runAt` may be at most 366 days ahead.
- **Plugins** (`plugins:manage`): `GET /plugins` filters with
  `?active=`, `?builtin=` and `?search=` (slug, name, description,
  author), sorts by `slug|name|version|failureCount`, and pages only
  when `?page=`/`?limit=` is given (no paging parameters = the whole
  list, as before); `meta.pagination` is always present.
  `GET /plugins/:slug` reads one plugin in the list-item shape with
  `ETag`/`304`. No new capability or permission: the sandbox and
  consent rules are unchanged, and a webhook secret never appears in
  any of these answers.

## 4. Marketplace packages

The admin Marketplace (`/api/v1/marketplace/*`, needs `plugins:manage`) reads a JSON catalog from `MARKETPLACE_URL`:

```json
{ "items": [ {
  "slug": "my-plugin", "kind": "plugin", "name": "My Plugin", "version": "1.2.0",
  "downloadUrl": "https://example.com/my-plugin-1.2.0.zip",
  "sha256": "<hex SHA-256 of the ZIP>",
  "signature": "<base64 Ed25519 signature over the raw ZIP bytes>",
  "publisherKeyId": "acme-2026",
  "permissions": ["hooks:wp_head"],
  "price": "free",
  "tags": ["free", "astro"],
  "screenshotUrl": "https://example.com/my-plugin.png"
} ] }
```

- `price` (default `"free"`) is shown as a **Free** badge or the price text; `tags` (up to 10) and `screenshotUrl` (https) are shown on the card. A paid item (`price` other than `"free"`) needs a licence key; `buyUrl` (https) adds a Buy link. Mayo then POSTs `{ licence, slug, site }` to `downloadUrl`, which must be on the same origin as the catalog, and expects the ZIP back, checked against `sha256` and `signature` as usual (`{ action: "deactivate", … }` releases the site). Refusals: `{ error: { code, message } }` with `LICENCE_INVALID`, `LICENCE_SITE_LIMIT`, `LICENCE_UPDATES_EXPIRED`, `LICENCE_REVOKED` or `STORE_UNAVAILABLE`.
- `mayo` (optional) is the Mayo version range the release runs on, same syntax as `plugin.json`/`theme.json` (e.g. `">=0.2.0"`). A site on an older Mayo is not offered that update (`incompatible` explains why in the update check) and an install is refused with `INCOMPATIBLE_MAYO` before anything is downloaded. A range this Mayo can't read counts as not fitting.
- Mayo's own catalog is https://mayo.devyogesh.com/api/marketplace/catalog.json (source: `docs/site/marketplace/catalog.json`). Themes are published as **source** ZIPs so an installed theme can be edited and duplicated.

- **Signature format:** pure Ed25519 (RFC 8032) over the **raw bytes of the ZIP file** exactly as served from `downloadUrl`, base64-encoded (64 bytes). `publisherKeyId` names the key that signed it.
- **Trusted keys:** `MAYO_MARKETPLACE_KEYS` = comma-separated `keyId:base64PublicKey` entries (the 32-byte raw Ed25519 public key, or its SPKI DER encoding). A malformed value stops the server at startup. Mayo also ships `BUILT_IN_MARKETPLACE_KEYS` (`mayo-2026`), which applies **only to the official catalog** (`OFFICIAL_MARKETPLACE_URL`): every package from it must be signed by Mayo after a manual review ([marketplace-review.md](marketplace-review.md)). A custom `MARKETPLACE_URL` uses `MAYO_MARKETPLACE_KEYS` only.
- **When trusted keys exist,** every marketplace install must have a `signature` from one of them; otherwise it fails with `SIGNATURE_REQUIRED`, `UNTRUSTED_PUBLISHER` or `INVALID_SIGNATURE`. `sha256`, when present, is checked as well (`CHECKSUM_MISMATCH`).
- **When none are configured,** installs stay hash-only (as before) and the install result has `signedBy: null`; the admin shows the package as **Unsigned**. With a verified signature, `signedBy` is the key id.
- **Catalogue and updates API:** `GET /api/v1/marketplace/catalog` and `GET /api/v1/marketplace/updates` accept `?kind=plugin|theme` and refuse any other or repeated query parameter (400 `VALIDATION_ERROR` with `error.details`); both answer `Cache-Control: private, no-cache` with an `ETag` (304 to `If-None-Match`), because the catalogue names what this site is licensed for. `POST /api/v1/marketplace/install` refuses unknown fields and query parameters, and `DELETE /api/v1/marketplace/licences/:kind/:slug` refuses a body or query, before anything changes. Installing over a running plugin switches it off until its permissions are approved again: its REST routes stop answering (404) and cached public pages are dropped, as with a ZIP upload, a rollback, a delete or a revocation.
- The catalog response adds `signedBy` per item: the trusted key id the item claims, or `null`. The signature itself is checked on install.
- **Entry signature (optional):** `metaSignature` is an Ed25519 signature, by the key named in `publisherKeyId`, over the whole catalogue entry (every field except `signature` and `metaSignature`, keys sorted, as JSON). It protects the price, buy link, name, permissions and download address. Create it with `mayo marketplace:sign-entry <entry.json> --key <private-key-file>`. An entry whose `metaSignature` does not verify against a trusted key is dropped from the catalogue; an entry without one is still listed (its package signature or hash is checked at install), so a store can adopt this step by step.
- The package signature covers the package bytes only, not the catalog entry, so a compromised catalog without entry signatures could still offer an **older** package signed by the same publisher. ZIP uploads in Admin → Plugins/Themes are not affected by this setting.

Publisher tools:

```bash
npm run cli -- marketplace:keygen [keyId]                    # prints the MAYO_MARKETPLACE_KEYS entry and a PKCS#8 PEM private key
npm run cli -- marketplace:sign <file.zip> --key <key.pem>   # prints sha256 and signature for the catalog entry
```
