> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Astro Themes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let theme developers write themes as Astro source (`pages/index.astro`, `templates/single-product.astro`, layouts, components) that Mayo compiles on activation, with safe fallback, a stable data API (`mayocms/theme`), a starter, and live reload in development.

**Architecture:** A new theme type `astro` holds Astro **source**. On activation Mayo copies the theme into a private build folder, adds a generated router page, and runs Astro's programmatic `build()` (Astro is already a runtime dependency). A successful build is stored as a versioned folder and only then becomes active; a failed build leaves the current theme untouched. At request time the existing theme dispatcher loads the build's `server/entry.mjs` handler, exactly as it already does for prebuilt `astro-ssr` themes. Theme code reads data only through `mayocms/theme`, which is kept external during the build so the theme shares Mayo's running database connection.

**Tech Stack:** Node 26.13, Express 5, Astro 7.4 (`build()` from `astro`), `@astrojs/node` 11 (middleware mode), Zod 4, Vitest 5, React admin (Tailwind).

**Spec:** this document. The design was agreed with the owner in conversation on 2026-11-30 (decision: "allow `.astro` pages in themes"; compile on activation; keep plugins for hooks; super-admin-only install). The Design section below is the spec.

---

## Design (the spec)

### D1. Theme types after this change

| `theme.json` `type` | Contents | Who can upload/activate | Built by |
|---|---|---|---|
| `template` (default) | HTML + placeholders | `settings:manage` | nothing (unchanged) |
| `astro` (**new**) | Astro **source** | super-admin or `plugins:manage` | Mayo, on activation |
| `astro-ssr` | prebuilt Astro server output | super-admin or `plugins:manage` | the developer (`mayo theme:build`) |

### D2. Astro theme folder

```
my-theme/
  theme.json            { "slug", "name", "version", "type": "astro", "mayo": ">=1.0.0" }
  templates/            optional; WordPress-style hierarchy (index, single, single-<type>, page, page-<slug>,
                        archive, archive-<type>, category, category-<slug>, tag, tag-<slug>, search, 404)
  pages/                optional; normal Astro pages with full control of their route (e.g. pages/index.astro,
                        pages/shop/[slug].astro). A file here wins over the template router for its route.
  layouts/  components/ any structure; imported relatively
  public/               static files served at /<file> (Astro publicDir)
  assets/               kept for parity with template themes; served at /theme-assets/*
```

At least one of `templates/index.astro` or `pages/index.astro` must exist (validated on install).

### D3. Routing and fallback

Mayo generates `pages/[...slug].astro` in the build copy **only if the theme does not have one**. The generated router:
1. Resolves the request with `resolveRoute(Astro.url)` from `mayocms/theme` (same rules as `src/client/pages/[...slug].astro` today: locale prefix, `__preview`, `search`, page → post → archive, `category/<s>`, `tag/<s>`, `<type>/<slug>`, else 404).
2. Picks the first existing theme template from `getTemplateCandidates(kind, slugOrType)` + `index` (existing function in `services/themes/template-hierarchy.ts`), using `import.meta.glob('../templates/*.astro')`.
3. If the theme has no matching template, renders the **built-in default theme's** template for that route (imported from Mayo's packaged `themes/default/templates`). So a theme with only `pages/index.astro` still has working post, page, archive, search and 404 views.
4. Sets `X-Mayo-Template: <name>` and, for 404, status 404.

### D4. Data API `mayocms/theme` (stable, documented, typed)

All functions are read-only and return published content only (except `getPreview` with a valid token, via `resolveRoute`).

```ts
getSite(): Promise<ThemeSite>                       // { title, tagline, brandName, color, logoUrl, locale }
getMenu(location?: 'header' | 'footer'): Promise<ThemeMenuItem[]>   // nested: { label, href, children? }
getPosts(q?: { type?: string; limit?: number; offset?: number; term?: { taxonomy: 'category' | 'post_tag'; slug: string } }): Promise<ThemePost[]>
getPost(type: string, slug: string): Promise<ThemePost | null>
search(query: string, limit?: number): Promise<ThemePost[]>
getComments(postId: string): Promise<ThemeComment[]>
resolveRoute(url: URL): Promise<ThemeRoute>        // { kind: TemplateRouteKind; slugOrType?: string; post?; posts?; archive?; term?; query?; status: 200 | 404; locale }
renderContent(post: ThemePost): string             // sanitised HTML of the block content (existing blocksToHtml + sanitiser + the_content filter)
```

`ThemePost = { id, type, title, slug, url, excerpt, html, publishedAt, updatedAt, author, seoTitle, seoDescription, fields: Record<string, unknown> }` — `url` follows the existing permalink rule (page → `/<slug>`, other → `/<type>/<slug>`), `fields` is the existing `customFields`.

Also exported: the types above, `TemplateRouteKind`, and Astro components `<MayoHead />` (SEO/OG/JSON-LD + `wp_head` filter output) and `<MayoFooter />` (`wp_footer`), so themes get SEO and plugin output without copying code.

### D5. Build

- Build copy: `<siteDir>/.mayo/theme-builds/<slug>/<buildId>/src` (theme files copied; `node_modules`, dotfiles skipped). Output: `<…>/<buildId>/dist`. `buildId` = `<UTC yyyymmddHHMMss>-<first 8 hex of sha256 of the theme files>`.
- The build folder is inside the site folder so Node resolves `mayocms/theme` from the site's own `node_modules` at runtime — the **same module instance** Mayo uses (one DB connection, one cache).
- Astro inline config: `root` = build `src` parent, `srcDir` = `src`, `publicDir` = `src/public`, `outDir` = `dist`, `output: 'server'`, `adapter: node({ mode: 'middleware' })`, `vite.ssr.external: ['mayocms']`, `vite.build.assetsInlineLimit: 0` (CSP: `script-src 'self'`), `logLevel: 'error'`, base `/` (theme client assets land in `dist/client/_astro/*`).
- Import guard (Vite plugin, build-time): bare imports allowed only for `astro`, `astro:*`, `mayocms/theme`; everything else (`node:*`, `fs`, `child_process`, any npm package) fails the build with `Theme imports "<id>" — themes may only import relative files, "astro" and "mayocms/theme".` This is a guardrail, not a sandbox (see D7).
- Limits: one build at a time (others get `409 THEME_BUILD_BUSY`); 120 s timeout (`THEME_BUILD_TIMEOUT`); keep the newest 2 builds per theme, delete older ones.
- Success: write `<buildId>/build.json` `{ buildId, slug, version, builtAt, mayoVersion }`, then set site settings `active_theme = <slug>` and `active_theme_build = <buildId>` in one transaction, then `publicRouteCache.invalidateAll()`.
- Failure: delete the failed build folder, keep the previous `active_theme`/`active_theme_build`, return the first 40 lines of the build error.

### D6. Serving

`handleCustomThemeRequest` gains a branch for `type === 'astro'`: load (and memoise by build path) `<build>/dist/server/entry.mjs` → `handler`; serve `<build>/dist/client` statics before it. If the stored build folder is missing (e.g. site copied without `.mayo/`), rebuild once at startup; if that fails, log an error and serve the default theme (never a blank site).

### D7. Security

- `astro` themes run server code in the main process with full access, like WordPress PHP themes. Upload and activation require super-admin or `plugins:manage` (same rule as `astro-ssr` today, routes/themes.ts lines ~102–160).
- The admin shows a warning before activation: "This theme runs code on your server. Only install themes from people you trust."
- Existing `scanPackageSecurity` still runs (it already scans `.astro`); the import guard (D5) adds build-time enforcement.

### D8. Developer experience

- Starter: `starterAstroThemeFiles(slug)` + admin "Download starter Astro theme" + `mayo scaffold:theme <slug> --astro`.
- `mayo theme:build <dir> [--out file.zip]` builds outside a site and zips the result as `type: "astro-ssr"` (for hosts too small to build).
- Live reload (`NODE_ENV=development` only): watching the active `astro` theme folder; on save → rebuild (debounced 300 ms) → swap handler → browser reloads through `/__mayo/live` (Server-Sent Events) and `/__mayo/live.js` (served by Mayo, so CSP `script-src 'self'` allows it), injected before `</body>` of theme HTML in development only.

---

## Global Constraints

- Node `>=26.13.0`; ensure Node 26.13+ is first on `PATH`; build before tests: `rm -rf packages/core/dist && npm run build`.
- **No new npm dependencies.** Use `astro` (`build`), `@astrojs/node`, Node `fs.watch(dir, { recursive: true })`, `node:crypto`.
- Migrations are immutable and hash-locked; this plan needs **no** schema change (settings are key/value rows in `site_settings`).
- Paths: never build import specifiers by string-joining OS paths; use `pathToFileURL(...).href` or POSIX-normalised relative paths (Windows CI runs every job).
- CSP stays `script-src 'self'`: no inline scripts in generated pages or the live-reload snippet.
- Commits authored `Yogesh Joshi <joshiyogesh0333@gmail.com>`; no AI names or Co-Authored-By trailers in commits, PRs or docs. Never mention the owner's employer anywhere.
- One branch `feat/astro-themes`, one PR; update `docs/planning/implementation/framework-master-plan.md` and `docs/AGENT_LOG.md` in the same PR.

## Review Focus

1. **Theme imports something forbidden** (`node:fs`, an npm package) → activation fails with the guard message naming the import; the previous theme stays live. Test in Task 3.
2. **Activate while another build is running / double-click Activate** → second request gets `409 THEME_BUILD_BUSY`; exactly one build folder is created. Test in Task 4.
3. **Server restarts after activation** → serves the stored build without rebuilding; if `.mayo/theme-builds` was deleted, rebuilds once, and on failure serves the default theme with an error log. Test in Task 5.
4. **Theme page throws at request time** (bad template code, missing field) → Mayo's normal 500 handling, the error logged with theme slug + template name; other routes keep working. Test in Task 5.
5. **Windows paths** (`C:\…` in generated imports, backslashes in `import.meta.glob`) → build works on `windows-latest` CI. Test is the existing CI matrix running Task 3/4 integration tests; Task 2 unit-tests the generated router source for forward slashes only.

---

## File Structure

| File | Responsibility |
|---|---|
| `packages/core/src/server/theme-api.ts` (create) | Public `mayocms/theme` API (D4). Thin, typed wrappers over existing services. |
| `packages/core/src/server/theme-components/MayoHead.astro`, `MayoFooter.astro` (create) | Shipped Astro components exported via `mayocms/theme/components/*`. |
| `packages/core/src/server/services/themes/route-resolver.ts` (create) | `resolveRoute(url)` — logic moved out of `src/client/pages/[...slug].astro` so the built-in theme and Astro themes share it. |
| `packages/core/src/server/services/themes/astro-theme-builder.ts` (create) | Copy, generate router, import guard, `build()`, versioning, pruning, lock, timeout. |
| `packages/core/src/server/services/themes/astro-router-template.ts` (create) | Pure function returning the generated `[...slug].astro` source. |
| `packages/core/src/server/services/themes/theme-service.ts` (modify) | Manifest type `astro`; install validation; activation via builder; serving branch; startup recovery. |
| `packages/core/src/server/routes/themes.ts` (modify) | Permission rule for `astro`; `POST /:slug/rebuild`; `GET /:slug/build` status; starter `kind=astro`. |
| `packages/core/src/server/services/themes/live-reload.ts` (create) | Dev watcher + SSE endpoint + snippet injection. |
| `packages/core/src/server/services/starters/starter-files.ts` (modify) | `starterAstroThemeFiles(slug)`. |
| `packages/core/src/server/cli.ts` (modify) | `scaffold:theme --astro`, `theme:build`. |
| `packages/core/src/admin/views/ThemesView.tsx` (modify) | Type badge, trust warning, build progress/errors, Rebuild, starter download. |
| `packages/core/package.json` (modify) | `exports["./theme"]`, `exports["./theme/components/*"]`, `files` includes `dist/server/theme-components`. |
| `packages/core/src/client/pages/[...slug].astro` (modify) | Use `resolveRoute` (no behaviour change). |
| `docs/extension-api.md` (modify) | §2.3 Astro themes, §2.4 data API reference. |

---

### Task 1: `resolveRoute` extracted and shared (no behaviour change)

**Files:**
- Create: `packages/core/src/server/services/themes/route-resolver.ts`
- Modify: `packages/core/src/client/pages/[...slug].astro` (lines ~30–110: the locale/segment/lookup block)
- Test: `packages/core/tests/integration/route-resolver.test.ts`

**Interfaces:**
- Produces: `resolveRoute(url: URL): Promise<ThemeRoute>` and type `ThemeRoute = { kind: TemplateRouteKind; slugOrType?: string; status: 200 | 404; locale: string; post?: PublicPostDTO; posts?: PublicPostDTO[]; archive?: { slug: string; pluralName: string; description: string | null }; term?: { taxonomy: string; slug: string; name: string }; query?: string; preview?: boolean }`.

- [ ] **Step 1: Write the failing test** `route-resolver.test.ts` (installs a site as in `menu-builder.test.ts`, creates page `about-us`, post `launch-day`, a `products` type with item `mug`, category `news` on the post):

```ts
expect(await resolveRoute(new URL('http://x/'))).toMatchObject({ kind: 'index', status: 200 });
expect(await resolveRoute(new URL('http://x/about-us'))).toMatchObject({ kind: 'page', slugOrType: 'about-us', post: { slug: 'about-us' } });
expect(await resolveRoute(new URL('http://x/post/launch-day'))).toMatchObject({ kind: 'single', slugOrType: 'post' });
expect(await resolveRoute(new URL('http://x/products'))).toMatchObject({ kind: 'archive', slugOrType: 'products', archive: { slug: 'products' } });
expect(await resolveRoute(new URL('http://x/products/mug'))).toMatchObject({ kind: 'single', slugOrType: 'products', post: { slug: 'mug' } });
expect(await resolveRoute(new URL('http://x/category/news'))).toMatchObject({ kind: 'category', slugOrType: 'news' });
expect(await resolveRoute(new URL('http://x/search?q=launch'))).toMatchObject({ kind: 'search', query: 'launch' });
expect(await resolveRoute(new URL('http://x/nope'))).toMatchObject({ kind: '404', status: 404 });
```

- [ ] **Step 2: Run it** — `npx vitest run tests/integration/route-resolver.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** by moving the existing lookup from `[...slug].astro` into `resolveRoute`; the page keeps rendering exactly as before but calls `resolveRoute(Astro.url)`.
- [ ] **Step 4: Run** the new test and the existing `ssr-and-plugins.test.ts`, `i18n` and preview tests → PASS.
- [ ] **Step 5: Commit** `refactor(themes): share public route resolution`.

### Task 2: `mayocms/theme` data API and shipped components

**Files:**
- Create: `packages/core/src/server/theme-api.ts`, `packages/core/src/server/theme-components/MayoHead.astro`, `MayoFooter.astro`
- Modify: `packages/core/package.json` (`exports`: `"./theme": { "types": "./dist/server/theme-api.d.ts", "default": "./dist/server/theme-api.js" }`, `"./theme/components/*": "./dist/server/theme-components/*"`; `build:assets` copies `src/server/theme-components` to `dist/server/theme-components`)
- Test: `packages/core/tests/integration/theme-api.test.ts`

**Interfaces:**
- Consumes: Task 1 `resolveRoute`, `ThemeRoute`; existing `getPublicSiteSettings`, `getPublicNavigation`, `getPublishedPosts`, `getPublishedPostBySlug`, `getPublishedPostsByTerm`, `searchPublishedPosts`, `getApprovedCommentsForPost`, `blocksToHtml`, `sanitizePluginHtml`, `pluginEngine` filters.
- Produces: exactly the D4 signatures and types `ThemeSite`, `ThemeMenuItem`, `ThemePost`, `ThemeComment`, `ThemeRoute`.

- [ ] **Step 1: Failing test** (same site fixture as Task 1, product `mug` with custom field `price: 12`):

```ts
expect(await getSite()).toMatchObject({ title: 'Themes', color: '#3b82f6' });
expect((await getPosts({ type: 'products' }))[0]).toMatchObject({ slug: 'mug', url: '/products/mug', fields: { price: 12 } });
expect(await getPost('page', 'about-us')).toMatchObject({ url: '/about-us' });
expect((await getPosts({ term: { taxonomy: 'category', slug: 'news' } })).map((p) => p.slug)).toEqual(['launch-day']);
expect(await getPost('post', 'draft-one')).toBeNull();            // drafts never leak
expect((await getPosts({ limit: 500 })).length).toBeLessThanOrEqual(100); // limit clamped to 1..100
expect(renderContent(post)).not.toContain('<script');              // sanitised
expect(await getMenu('header')).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Home', href: '/' })]));
```

- [ ] **Step 2: Run** → FAIL. 
- [ ] **Step 3: Implement** `theme-api.ts` as wrappers; clamp `limit` to 1–100 and `offset` ≥ 0; `renderContent` applies `the_content` filter then the existing sanitiser. Components render the same tags the built-in `SEO.astro` renders today (move shared logic, do not duplicate).
- [ ] **Step 4: Run** test + `npm run typecheck` → PASS; `node -e "import('mayocms/theme').then(m=>console.log(Object.keys(m)))"` from `site/` prints the D4 names.
- [ ] **Step 5: Commit** `feat(themes): mayocms/theme data API`.

### Task 3: Astro theme builder (copy, router, guard, build, versions)

**Files:**
- Create: `packages/core/src/server/services/themes/astro-router-template.ts`, `packages/core/src/server/services/themes/astro-theme-builder.ts`
- Test: `packages/core/tests/unit/astro-router-template.test.ts`, `packages/core/tests/integration/astro-theme-build.test.ts` (timeout 180 s)

**Interfaces:**
- Consumes: Task 2 package export `mayocms/theme`; existing `getTemplateCandidates`, `getSiteDir`, `PACKAGE_DIR`.
- Produces:
  - `routerPageSource(opts: { defaultTemplatesDir: string }): string` — generated `[...slug].astro`; all paths POSIX.
  - `buildAstroTheme(themeDir: string, slug: string, opts?: { siteDir?: string; timeoutMs?: number }): Promise<AstroThemeBuild>` where `AstroThemeBuild = { buildId: string; dir: string; entry: string; clientDir: string }`.
  - `class ThemeBuildError extends ThemeError` with codes `THEME_BUILD_FAILED` (422), `THEME_BUILD_BUSY` (409), `THEME_BUILD_TIMEOUT` (504), `THEME_IMPORT_FORBIDDEN` (422); `.log: string` (≤ 40 lines).
  - `pruneThemeBuilds(slug: string, keep?: number /* default 2 */, siteDir?: string): void`.
  - `isThemeBuildRunning(): boolean`.

- [ ] **Step 1: Unit test** `routerPageSource({ defaultTemplatesDir: 'C:\\site\\node_modules\\mayocms\\themes\\default\\templates' })` → contains `import.meta.glob('../templates/*.astro')`, contains `resolveRoute`, contains no `\\`.
- [ ] **Step 2: Integration test** (fixtures written in the test into a temp site dir):
  - theme `ok-theme` with only `pages/index.astro` printing `<h1>OK {site.title}</h1>` → `buildAstroTheme` resolves; `dist/server/entry.mjs` exists; `build.json.slug === 'ok-theme'`.
  - theme `bad-import` whose `pages/index.astro` has `import fs from 'node:fs'` → rejects `THEME_IMPORT_FORBIDDEN`, message contains `node:fs`; no folder left under `.mayo/theme-builds/bad-import`.
  - theme `syntax-error` (`<div>{</div>`) → rejects `THEME_BUILD_FAILED` with non-empty `.log`.
  - two concurrent `buildAstroTheme` calls → one rejects `THEME_BUILD_BUSY`.
  - three successful builds of `ok-theme` then `pruneThemeBuilds('ok-theme')` → exactly 2 build folders remain.
- [ ] **Step 3: Run** → FAIL.
- [ ] **Step 4: Implement.** Copy with `fs.cpSync` filtered (skip `node_modules`, names starting with `.`); write the router page only if `src/pages/[...slug].astro` is absent; import guard = Vite plugin `resolveId(id)` that throws for bare ids not in the allowlist (relative, absolute-inside-build, `astro`, `astro:*`, `mayocms/theme`, `mayocms/theme/components/*`, Vite virtual ids starting with `\0` or `/@`); run `build()` with the D5 config under `Promise.race` with the timeout; module-level lock flag released in `finally`.
- [ ] **Step 5: Run** → PASS (locally and note duration in the PR).
- [ ] **Step 6: Commit** `feat(themes): build Astro themes from source`.

### Task 4: Install, activate, permissions and admin API

**Files:**
- Modify: `packages/core/src/server/services/themes/theme-service.ts` (`ThemeManifestSchema.type` adds `'astro'`; `installThemeFromZip` checks D2 entry rule → `INVALID_THEME_PACKAGE`; `activateTheme` builds first for `astro`, then writes `active_theme` + `active_theme_build` in `execTransaction`)
- Modify: `packages/core/src/server/routes/themes.ts` (extend the `astro-ssr` permission checks to `astro`; add `POST /:slug/rebuild` and `GET /:slug/build` → `{ running: boolean, buildId: string | null, builtAt: string | null, lastError: string | null }`)
- Test: `packages/core/tests/integration/astro-theme-activation.test.ts` (timeout 180 s)

**Interfaces:**
- Consumes: Task 3 `buildAstroTheme`, `ThemeBuildError`, `pruneThemeBuilds`, `isThemeBuildRunning`.
- Produces: setting keys `active_theme_build` (value = buildId) and `theme_build_error:<slug>` (last error text, not public); route shapes above.

- [ ] **Step 1: Failing test:**
  - upload starter-like ZIP (`type: "astro"`) as an editor without `plugins:manage` → 403; as admin → 201.
  - ZIP with neither `templates/index.astro` nor `pages/index.astro` → 400 `INVALID_THEME_PACKAGE`.
  - activate good theme → 200; `GET /` HTML contains `OK Themes`; response header `X-Mayo-Template` present on `/post/hello-world`.
  - upload theme `bad-import`, activate → 422; `GET /` still contains `OK Themes`; `GET /api/v1/themes/bad-import/build` → `lastError` contains `node:fs`.
  - two parallel `POST /api/v1/themes/ok-theme/rebuild` → statuses sorted `[200, 409]`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(themes): activate Astro themes with safe fallback`.

### Task 5: Serving, startup recovery and runtime errors

**Files:**
- Modify: `packages/core/src/server/services/themes/theme-service.ts` (`handleCustomThemeRequest` branch for `astro`: static `dist/client` then memoised `handler`; `ensureActiveThemeBuild(db)` called from `createApp` before mounting)
- Modify: `packages/core/src/server/app.ts` (call `ensureActiveThemeBuild` once at startup; log outcome)
- Test: `packages/core/tests/integration/astro-theme-serving.test.ts` (timeout 180 s)

**Interfaces:**
- Consumes: Task 4 settings keys; Task 3 builder.
- Produces: `ensureActiveThemeBuild(db: MayoDB, siteDir?: string): Promise<'ok' | 'rebuilt' | 'fallback-default'>`.

- [ ] **Step 1: Failing test:**
  - after activation, close and recreate the app (same site dir) → `ensureActiveThemeBuild` returns `'ok'`; `GET /` contains `OK Themes`; no new build folder created.
  - delete `.mayo/theme-builds`, recreate the app → returns `'rebuilt'`; `GET /` still themed.
  - make the theme source broken, delete builds, recreate → returns `'fallback-default'`; `GET /` returns 200 with the default theme's header class `ap-header`.
  - theme template `templates/single.astro` that throws `new Error('boom')` → `GET /post/hello-world` is 500; `GET /` still 200.
  - theme client asset (`public/logo.svg`) served at `/logo.svg` with 200.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(themes): serve built Astro themes and recover on startup`.

### Task 6: Starter, CLI and prebuilt export

**Files:**
- Modify: `packages/core/src/server/services/starters/starter-files.ts` (`starterAstroThemeFiles(slug: string): Record<string, string>`; `starterZip(kind: 'theme' | 'astro-theme' | 'plugin', slug)`)
- Modify: `packages/core/src/server/routes/themes.ts` (`GET /starter.zip?kind=astro&slug=…`)
- Modify: `packages/core/src/server/cli.ts` (`scaffold:theme <slug> --astro`; `theme:build <dir> [--out <file.zip>]` → builds via Task 3 into a temp site dir, zips `dist` + `theme.json` with `type: "astro-ssr"`, `entry: "server/entry.mjs"`)
- Test: extend `tests/integration/starter-download.test.ts`; new `tests/integration/theme-build-cli.test.ts` (timeout 180 s)

**Starter contents (exact files):** `theme.json`, `layouts/Base.astro` (uses `<MayoHead/>`, `<MayoFooter/>`, `getMenu()` with nested submenus), `templates/index.astro` (latest 6 posts as cards), `templates/single.astro` (title, date, `renderContent`), `templates/page.astro`, `templates/archive.astro`, `templates/404.astro`, `components/PostCard.astro`, `public/style.css` (CSS variables using `getSite().color`), `README.md` (folder map, data API table, `mayo dev`, `theme:build`, trust note).

- [ ] **Step 1: Failing tests:** downloaded `kind=astro` ZIP uploads, activates and renders `/` with the site title and `/post/hello-world` with the post title; `runCli(['scaffold:theme','shop','--astro'])` creates `themes/shop/templates/index.astro`; `runCli(['theme:build', dir, '--out', zip])` produces a ZIP whose `theme.json.type === 'astro-ssr'` and which activates and renders `/`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(themes): Astro theme starter and theme:build`.

### Task 7: Live reload in development

**Files:**
- Create: `packages/core/src/server/services/themes/live-reload.ts`
- Modify: `packages/core/src/server/app.ts` (mount only when `NODE_ENV === 'development'`)
- Test: `packages/core/tests/integration/astro-theme-live-reload.test.ts` (timeout 180 s)

**Interfaces:**
- Consumes: Task 3 builder, Task 5 handler swap.
- Produces: `startThemeLiveReload(app: Express, db: MayoDB, logger: Logger): () => void` (returns stop); routes `GET /__mayo/live` (SSE, events `reload` and `build-error`) and `GET /__mayo/live.js`; HTML injection `<script src="/__mayo/live.js" defer></script>` before `</body>` for theme responses only.

- [ ] **Step 1: Failing test:** with `NODE_ENV=development`, activate starter, open SSE, edit `templates/index.astro` text → within 30 s receive `event: reload`, and `GET /` shows the new text; edit to a syntax error → receive `event: build-error` and `GET /` still shows the last good text; with `NODE_ENV=production`, `GET /__mayo/live` is 404 and pages contain no `/__mayo/live.js`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (debounce 300 ms; ignore events while a build runs, then rebuild once more if files changed meanwhile). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(themes): live reload for Astro themes in development`.

### Task 8: Admin UI

**Files:**
- Modify: `packages/core/src/admin/views/ThemesView.tsx`
- Test: browser check (scratch Playwright script, not committed) + axe scan of `/admin/themes` (0 violations)

**Interfaces:**
- Consumes: Task 4 routes (`POST /api/v1/themes/:slug/activate`, `POST /:slug/rebuild`, `GET /:slug/build`), Task 6 starter URL.

- [ ] **Step 1:** Theme cards show a type badge (`HTML`, `Astro`, `Astro (prebuilt)`).
- [ ] **Step 2:** Activating an `astro`/`astro-ssr` theme first shows a confirm dialog with the D7 warning text.
- [ ] **Step 3:** While building: button shows "Building… (this can take up to a minute)", polling `GET /:slug/build` every 2 s; on failure show `lastError` in a `<pre>` (max-height, scroll) with role `alert`; on success show the normal active state.
- [ ] **Step 4:** "Rebuild" button on the active Astro theme; "Download starter Astro theme" next to the existing starter button.
- [ ] **Step 5:** Build, run the scratch Playwright script (activate starter, see Active; activate `bad-import`, see the error) and the axe scan → 0 violations.
- [ ] **Step 6: Commit** `feat(admin): build status and Astro theme actions`.

### Task 9: Documentation, plan, log, PR

**Files:**
- Modify: `docs/extension-api.md` (§2.1 table adds `astro`; new §2.3 "Astro themes" = D2, D3, D5 limits, D7 trust; new §2.4 "Theme data API" = D4 table with one example per function; §2.5 "Develop and ship" = starter, `mayo dev`, `theme:build`)
- Modify: `docs/planning/implementation/framework-master-plan.md` (new row in section C: "Astro source themes compiled on activation" ✅)
- Modify: `docs/AGENT_LOG.md` (dated entry with "Verified by": test files, build durations, CI result)

- [ ] **Step 1:** Write the docs; every code sample must be copied from the starter files (no invented APIs).
- [ ] **Step 2:** Full run: `npm run lint && npm run typecheck && npm test` → 0 errors, all tests pass.
- [ ] **Step 3:** Push `feat/astro-themes`, open the PR, wait for all 8 CI checks (Windows included).
- [ ] **Step 4: Commit** `docs(themes): Astro themes guide and data API reference`.

---

## Out of scope (named so nobody builds them)

- Sandboxing theme server code (themes are trusted code, like WordPress PHP themes).
- npm dependencies inside themes (blocked by the import guard; revisit with a vetted allowlist later).
- Client-side frameworks in themes (React/Vue islands) — would need extra Astro integrations and dependencies.
- Theme settings UI (Customizer) — separate feature (master plan C17).
