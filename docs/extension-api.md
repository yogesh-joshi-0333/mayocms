# Mayo Extension API (v0.1)

**Status:** pre-release. This is the contract for plugin and theme authors. Until v1.0, breaking changes are allowed but must be listed in `CHANGELOG.md` under **Extension API**. From v1.0 this API follows semver.

Everything here is taken from the code: `services/plugins/*`, `services/shared/plugin-runner.cjs`, `services/themes/theme-service.ts`. If code and doc disagree, the code wins and this file must be fixed in the same PR.

---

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
| `slug` | string `^[a-z0-9-]+$` | ✅ | Unique id; also the API mount prefix (`/api/v1/<slug>`) |
| `name` | string | ✅ | Display name |
| `version` | string | ✅ | Semver recommended (used by marketplace update checks) |
| `description` | string | | |
| `author` | string | | |
| `entry` | string | | Default `index.ts` (built-in) — third-party must be `.cjs`/`.js` |
| `permissions` | string[] | | See 1.3. Undeclared capabilities are denied at runtime |
| `settings` | `PluginSettingField[]` | | Declarative settings form rendered in Admin → Plugins → Settings (requires `admin:page`). Fields: `{ key, label, type: "text" \| "textarea" \| "number" \| "boolean" \| "select", options?, default? }`. Saved in the plugin options store and read via `ctx.options.get(key)`. |
| `defaultActive`, `apiPrefix`, `adminPath`, `adminLabel` | | | Built-in plugins only |

### 1.3 Permissions (admin must consent; re-upload ⇒ re-consent)

| Permission | Grants |
|---|---|
| `hooks:<name>` | Register an action or filter on hook `<name>` (no wildcards) |
| `posts:read` | `ctx.posts.list/get` for published content |
| `posts:read:all` | Same, including drafts/private |
| `posts:write` | `ctx.posts.create` |
| `terms:read`, `terms:write` | Taxonomy terms |
| `users:read` | Read users (no password data) |
| `options:own` | `ctx.options.get/set` in the plugin's own namespace |
| `options:read:<key>` | `ctx.options.readCore(key)` for one core setting |
| `storage` | `ctx.storage.get/set` key-value store |
| `rest:register` | `ctx.createRouter()` + `ctx.mountApiRouter()` |
| `http:fetch:<host>` | `ctx.http.fetch(url)` to exactly that host (HTTPS only; private/loopback IPs blocked; no cross-host redirects) |
| `admin:page` | Add an admin page |

### 1.4 Runtime and `ctx`

**Types:** `mayocms/plugin` exports `MayoPlugin`, `MayoPluginContext`, `MayoActionPayloads`, `MayoFilterName`, `MayoPermission` and `MayoPluginManifest`. Add `// @ts-check` and `/** @type {import('mayocms/plugin').MayoPlugin} */` above `module.exports` (the `scaffold:plugin` starter already does) to get autocomplete and errors for wrong hook names, payload fields and filter return types. CI type-checks the starter against these types.


Third-party plugins run in a **separate Node process** started with `--permission` (read-only access to the plugin and runner folders; no file writes, no child processes, no workers, no native addons, **no network**). Calls to `ctx` are sent to the host, which checks the granted permissions.

```js
// index.cjs
module.exports = {
  register(ctx) {
    ctx.hooks.on('save_post', async (payload) => { /* action */ });
    ctx.filters.on('the_content', async (html) => html + '<p>Thanks for reading</p>');

    const router = ctx.createRouter();
    router.get('/hello', (req, res) => res.json({ hello: 'world' }));
    ctx.mountApiRouter('/', router); // served at /api/v1/<slug>/hello
  },
};
```

| `ctx` member | Returns | Permission |
|---|---|---|
| `hooks.on(name, fn)` | — | `hooks:<name>` |
| `filters.on(name, fn)` | — | `hooks:<name>` |
| `createRouter()` → `get/post/put/patch/delete(path, handler)` | router | `rest:register` |
| `mountApiRouter(prefix, router)` | — (prefix is forced to `/<slug>`) | `rest:register` |
| `posts.list(opts)`, `posts.get(idOrSlug)` | Promise | `posts:read` / `posts:read:all` |
| `posts.create(data)` | Promise | `posts:write` |
| `options.get(key)`, `options.set(key, value)` | Promise | `options:own` |
| `options.readCore(key)` | Promise | `options:read:<key>` |
| `storage.get(key)`, `storage.set(key, value)` | Promise | `storage` |
| `http.fetch(url)` | Promise `{ status, body }` | `http:fetch:<host>` |

Limits: 5 s to start, 1 s per hook/filter/route call (the process is killed on timeout), 64 MB heap, crash backoff and auto-restart.

**Live reload (development):** with `NODE_ENV=development` (the default), saving a file in an active plugin's folder restarts that plugin with the new code. If you change `permissions` in `plugin.json`, the plugin is deactivated instead and must be approved again in Admin → Plugins — new permissions are never granted automatically.

### 1.5 Hooks (actions)

| Hook | Payload |
|---|---|
| `init` | `{ version }` |
| `rest_api_init` | `{ namespaces: ['mayo/v1', 'wp/v2'] }` |
| `save_post` | `{ postId, postTypeSlug, title, status, isNew }` |
| `transition_post_status` | `{ postId, postTypeSlug, oldStatus, newStatus }` |
| `deleted_post` | `{ postId, postTypeSlug }` |
| `user_register` | `{ userId, username, email, roleId }` |
| `wp_login` | `{ userId, username, ipAddress }` |
| `wp_logout` | `{ userId }` |
| `add_attachment` | `{ mediaId, fileName, mimeType, uploadedBy }` |
| `switch_theme` | `{ slug, name }` |
| `pre_get_posts` | `{ path, isSearch }` |

### 1.6 Filters

| Filter | Value | Notes |
|---|---|---|
| `the_title` | string | Tags are stripped from the result |
| `the_content` | HTML string | Result is sanitised (allowlist) |
| `the_excerpt` | string | |
| `wp_head`, `wp_footer` | HTML string | Result is sanitised; no inline scripts (CSP `script-src 'self'`) |

---

## 2. Themes

Start from a working starter: `npm run cli -- scaffold:theme my-theme` (HTML template theme) or `npm run cli -- scaffold:plugin my-plugin` (sandboxed plugin with declared permissions and a sample route). Both are created in the site folder and tested in CI.

### HTML template themes

`index.html` (required), `post.html`, `archive.html`; placeholders `{{siteTitle}}`, `{{siteTagline}}`, `{{brandName}}`, `{{primaryColor}}`, `{{pageTitle}}`, `{{navigation}}`, `{{content}}` (full, escaped post body on single posts); `assets/` is served at `/theme-assets/`.

### 2.1 `theme.json`

| Field | Type | Notes |
|---|---|---|
| `slug` | `^[a-z0-9-]+$` | |
| `name`, `version` | string | |
| `description`, `author` | string | optional |
| `type` | `template` (default) \| `astro-ssr` | `astro-ssr` runs server code **unsandboxed** in the main process; upload/activation needs `plugins:manage` |
| `entry` | string | `astro-ssr` only, default `server/entry.mjs` (must stay inside the theme folder) |
| `assetsDir` | string | default `assets`, served at `/theme-assets/*` |

### 2.2 Template hierarchy

The first file that exists wins:

| Request | Lookup order |
|---|---|
| Single post of type X | `single-X` → `single` → `index` |
| Page with slug S | `page-S` → `page` → `index` |
| Category S | `category-S` → `category` → `archive` → `index` |
| Tag S | `tag-S` → `tag` → `archive` → `index` |
| Archive of type X | `archive-X` → `archive` → `index` |
| Search | `search` → `index` |
| Not found | `404` → `index` |

The rendered template name is exposed in the `X-Mayo-Template` response header (useful when debugging).

---

## 3. REST APIs

| API | Base | Auth |
|---|---|---|
| Native | `/api/v1/*` | Session cookie (+ CSRF Origin check) or `Authorization: Basic user:application-password` |
| WordPress-compatible | `/wp-json/wp/v2/*` | Same; integer `id`s (`wp_id`), WP field names, `X-WP-Total`, `X-WP-TotalPages`, `Link` |
| Plugins | `/api/v1/<plugin-slug>/*` | Defined by the plugin |
| MCP | `/api/v1/mcp` | App password; tools respect the user's permissions |

Errors always use `{ "success": false, "error": { "code", "message", "httpStatus" } }` on `/api/v1` and `{ "code", "message", "data": { "status" } }` on `/wp-json`.
