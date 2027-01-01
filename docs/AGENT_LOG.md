# Agent Work Log

Shared log for every agent (human or AI) working on Mayo.
**Rule: before you stop, append a dated entry below: what you did, how you verified it, and what is still open.** Newest entry at the bottom. Read the whole file before starting.

> **What to do next is in [docs/TASKS.md](TASKS.md), not here.** This file is the history. The "Next tasks" block further down is old: it is kept for its reasoning, but `TASKS.md` replaces it.

## Project goals (from the owner)

- Mayo must work on **Windows, macOS and Linux** with no platform-specific setup. CI (`.github/workflows/ci.yml`) runs on all three; it must stay green.
- **Not publishing to npm yet.** Pre-release; people run it from a git clone (see README Quick Start).
- Later: a small **theme and plugin marketplace on the Mayo website** (revenue source). Not started.
- The owner has a **ChatGPT security audit** to hand over. Ask for it; it is not in the repo.

## Environment notes

- Node **26.13.x** is required (`engines`). On the owner's Windows machine: nvm-windows, Node 26.13.1.
- npm 11.20 blocks install scripts unless listed in root `package.json` → `allowScripts` (esbuild, argon2, sharp, better-sqlite3).
- After any build problem, **`rm -rf packages/core/dist` then `npm run build`**. Stale chunks once caused `Cannot write private member #consumed` (two copies of AstroCookies).
- Integration tests use the **built** `dist` (Astro SSR). Run `npm run build` before `npm test`.
- Adding npm dependencies was blocked by the session's permission classifier; ask the owner first.

---

## Next tasks (OLD, from 2026-12-14 and 2026-12-20: the current list is docs/TASKS.md)

### Updated 2026-12-20 evening (read this block first; the 2026-12-14 block below is partly done)

**Done and merged on `main`:** security follow-ups F1–F20 (except F13 Razorpay, skipped by the owner), compression and long caching, canonical links and `og:url`, catalogue entry signatures, editor featured image and unsaved-changes warning, revision limit, `npm run clean`, default SEO step 1 (structured data, robots.txt, noindex, the "allow search engines" setting now works), Vercel template (`vercel.json`, `api/`), Render blueprint (`render.yaml`), installed marker restored from the database, one-click updates with rollback, admin views.

**Open, in this order (core first, owner's rule):**
1. The deeper gap and quality review (admin accessibility, edge cases, doc gaps). Cross-platform and TODO scans were clean.
2. Dependency upgrades for 5 moderate `npm audit` advisories (css-what via the Astro toolchain, `@astrojs/node`): **ask the owner first** (rule: no dependency changes without asking). CI stays at `--audit-level=high` until then.
3. SEO step 2: image sitemap (`og:locale` done 2026-12-21, branch `feat/seo-og-locale`).
4. Skipped on purpose, owner may overrule: G7 (keep a plugin active across an update: touches the consent flow), G8, G9/G10 (wide refactors), site URL in the setup wizard.
5. Deploy: Docker, Railway, Fly, DigitalOcean (master plan M5). Vercel and Render are written but **not tested live** (need a hosted database; creating one needs the owner's approval).
6. Themes and plugins (private repo `mayo-premium`, not on a server without it): devyogesh design as a sellable theme (owner decides what to keep: shader, deck, lens), a shop theme (check how the Shop plugin exposes products to themes first), more plugins, licence enforcement after a cancelled subscription (product decision), PayPal and shop features, public demo site, white-label kit.

**Rules that bit this week:** work on a branch, never `main`; commits have no `Co-Authored-By` and no tool names; run build, typecheck, lint and the tests locally before pushing, then push once per finished chunk; every CI job must stay under its timeout (5 minutes; the install and database jobs have 8); the full local suite takes about 10 minutes and one timing test (`sanitizer-linear-time`) can fail under that load but passes alone; after a squash-merge of an earlier branch, rebase with `git rebase --onto origin/main <old-base> <branch>`; never put private business details, keys or store data in this public repo.


### Updated 2026-12-14 (start here)

A full review ran on 2026-12-14: three security audits, a weak-spots review ([docs/reviews/2026-12-14-weak-spots.md](reviews/2026-12-14-weak-spots.md)) and Shopify research ([docs/planning/research/shopify-admin-research.md](planning/research/shopify-admin-research.md)). The full security reports are kept outside the repo (private). All High and Medium findings are fixed on the branches below.

**0. Done 2026-12-14:** the 13 fix branches and `docs/next-tasks` (PRs #87–#100) were merged into `main` together through `release/security-fixes-2026-12-14` (one CI run). Each fix has a test that failed before it and a dated entry at the end of this file.

**Owner decisions already made (2026-12-14):** setup code in the console (done); `admin` < `super-admin` (backups done); compression as a small built-in `node:zlib` middleware, **no new dependency**.

**F. Low-severity security findings (one small PR each, test first)**
1. ~~**Two-factor guessing has no lockout.**~~ **Done 2026-12-20 (the "correct password, wrong 2FA code" email is on branch `feat/email-on-wrong-2fa`, 2026-12-22)** `routes/auth.ts` (`MAX_TOTP_TICKETS`, ~10 tickets × 5 guesses per 15 min), `services/auth/totp-service.ts` (accepts steps −1, 0, +1). Fix: after a few failed 2FA tickets for an account, require a password reset or email confirmation; email the user on "correct password, wrong 2FA code"; key the limit on the resolved user id.
2. ~~**Login CSRF.**~~ **Done 2026-12-20** `app.ts` CSRF guard runs only when a session cookie exists; `express.urlencoded` on every route. Fix: apply the Origin/`Sec-Fetch-Site` check to unauthenticated auth endpoints too (login, login/totp, passkey login, register, password reset), or accept only JSON on `/api/v1/auth/*`.
3. ~~**Password-reset timing reveals accounts.**~~ **Done 2026-12-20** `routes/auth.ts` awaits `requestPasswordReset`, which awaits `sendMail` only for real accounts. Fix: send in the background (`void sendMail(...).catch(log)`) or through the job queue.
4. ~~**Re-authentication for credential changes (audit F14).**~~ **Done 2026-12-20 (current password; the user is emailed on every credential change since 2026-12-22; ending other sessions when 2FA is turned on is on branch `fix/2fa-enable-end-other-sessions`)** `/auth/totp/setup|enable`, `/auth/app-passwords`, `/auth/passkeys/register/*` need no current password. Fix: require the current password (and the 2FA code when on), email the user, end other sessions when 2FA is enabled. Needs password prompts in `UsersView.tsx` / `TwoFactorCard`.
4. ~~**Re-authentication for credential changes (audit F14).**~~ **Done 2026-12-20 (current password; other sessions end when 2FA is turned on since 2026-12-22; emailing the user is still open)** `/auth/totp/setup|enable`, `/auth/app-passwords`, `/auth/passkeys/register/*` need no current password. Fix: require the current password (and the 2FA code when on), email the user, end other sessions when 2FA is enabled. Needs password prompts in `UsersView.tsx` / `TwoFactorCard`.
5. ~~**A successful login resets the per-IP limit**~~ **Done 2026-12-20** (`routes/auth.ts`, `take('login', 'ip:<ip>')`), so one IP can spray many accounts. Fix: on success clear only the signed-in account's key; keep a never-reset failure counter per IP.
6. ~~**`/wp-json/wp/v2/users` (anonymous) lists login usernames**~~ **Done 2026-12-20** as `slug` (`routes/wp-v2.ts`). Fix: return a public author slug (display-name based), not the username. Also load author ids with `SELECT DISTINCT` (no full scan).
7. ~~**No-code update/delete routes**~~ **Done 2026-12-20 (save-time rule; saved routes are not re-checked at load)** (`services/routes/no-code-routes.ts`) let any signed-in member edit or delete every record of a non-`ownerOnly` model. Fix: refuse to save such routes without listed roles, or check `model:<slug>:update|delete` for the visitor; warn in the route editor.
8. **Comments on drafts/private/members-only posts** (`routes/comments.ts`): the post is looked up by id only and `parentId` is not checked. Fix: only `status = 'published'` and (`public` or signed in); `parentId` must be an approved comment on the same post.
7. **No-code update/delete routes** (`services/routes/no-code-routes.ts`) let any signed-in member edit or delete every record of a non-`ownerOnly` model. Fix: refuse to save such routes without listed roles, or check `model:<slug>:update|delete` for the visitor; warn in the route editor.
8. ~~**Comments on drafts/private/members-only posts**~~ **Done 2026-12-20** (`routes/comments.ts`): the post is looked up by id only and `parentId` is not checked. Fix: only `status = 'published'` and (`public` or signed in); `parentId` must be an approved comment on the same post.
9. ~~**Admin comment list has no paging**~~ **Done 2026-12-20** (`GET /api/v1/comments` loads everything). Fix: `page`/`perPage` like `/api/v1/users`.
10. ~~**Search returns unescaped HTML**~~ **Done 2026-12-20** (`services/content/search-service.ts`, `snippet(... '<mark>' ...)` over raw `content_text`). Fix: snippet with private markers (`\u0001`/`\u0002`), `escapeHtml`, then replace the markers with `<mark>`; document the field.
11. **MCP errors leak internal messages** (`routes/mcp.ts`): non-`ToolError` errors return `err.message` (SQL identifiers, absolute paths). Fix: return the message only for `ToolError`/`SchemaError`; log the rest and reply "Tool execution failed".
10. **Search returns unescaped HTML** (`services/content/search-service.ts`, `snippet(... '<mark>' ...)` over raw `content_text`). Fix: snippet with private markers (`\u0001`/`\u0002`), `escapeHtml`, then replace the markers with `<mark>`; document the field.
11. ~~**MCP errors leak internal messages**~~ **Done 2026-12-20** (`routes/mcp.ts`): non-`ToolError` errors return `err.message` (SQL identifiers, absolute paths). Fix: return the message only for `ToolError`/`SchemaError`; log the rest and reply "Tool execution failed".
12. ~~**Original uploads keep EXIF/GPS**~~ **Done 2026-12-20** (`services/media/media-service.ts`, `<id>-original.<ext>` is public). Fix: re-encode the original with sharp (drops metadata), or keep the raw original private.
13. **SKIPPED by the owner for now (2026-12-20): Razorpay duplicate check uses the unsigned `x-razorpay-event-id` header** (`routes/payments.ts`, `services/payments/payment-service.ts`). Fix: de-duplicate on a value inside the signed body (payment id + event) and refuse events older than a set window.
14. ~~**Admin-defined field `pattern` regex runs on public input**~~ **Done 2026-12-20** (`services/schema/model-service.ts`, `new RegExp(f.pattern)`; `model-ddl.ts` only limits length) → ReDoS. Fix: refuse nested quantifiers when saving (simple safe-regex check), and limit the input length checked.
15. ~~**AI provider base URL**~~ **Done 2026-12-20** (`services/ai/assistant.ts`, `assistant-config.ts`): plain `fetch` follows redirects, no private-IP check, error shows 300 chars of the reply body. Fix: `redirect: 'error'`; refuse private/link-local addresses unless `MAYO_AI_ALLOW_PRIVATE=1` (local models); show only the status code; update SECURITY.md.
16. ~~**Marketplace signature covers only the ZIP bytes**~~ **Partly done 2026-12-20/22 (package must match its catalogue entry; downgrades refused unless `allowDowngrade`; per-entry `metaSignature` exists but is optional, making it required needs a coordinated catalogue release)** (`services/marketplace/package-signing.ts`, `marketplace-service.ts`): old signed packages can be replayed as updates. Fix: sign `{slug, kind, version, sha256}` (canonical JSON), check it against the catalog entry and the extracted manifest, refuse downgrades unless explicit.
17. ~~**Custom `MARKETPLACE_URL` may be plain HTTP**~~ **Done 2026-12-20** (`config/env.ts`, `marketplace-service.ts`), redirects followed, no keys means no signature check. Fix: require HTTPS (except localhost in tests), `redirect: 'error'`, warn at startup and in the Marketplace screen when a custom catalog has no trusted keys.
18. ~~**Security scanner is a heuristic**~~ **Done 2026-12-20 (SECURITY.md; the upload screens still say "scanned" only)** (`services/shared/security-scanner.ts`, easy to bypass): document it as advisory in SECURITY.md and the UI; `plugins:manage` stays the real gate for server-code themes.
19. ~~**Consent text understates personal data**~~ **Done 2026-12-20** (`services/plugins/plugin-permissions.ts`): add lines for `user_register` ("…including each new user's email address") and `wp_login` ("…with the IP address").
20. ~~Follow-ups from the fixes~~ **(menu part done 2026-12-20; the JS MIME idea stays open):** Admin → Forms is still listed for authors (they now get 403 on save; nav filters by permission only); blocking JavaScript MIME types when serving theme assets as a second line of defence would need a per-theme "installed by" record.

**G. Quick wins from the weak-spots review** (details: [weak-spots §(c)](reviews/2026-12-14-weak-spots.md))
1. ~~**Fix the 3 always-failing tests:**~~ **Done 2026-12-20** `tests/integration/server-scaffold.test.ts` never sets `MAYO_SITE_DIR`, so on any machine with an installed `<repo>/site` it runs against the real site. Set `process.env.MAYO_SITE_DIR ??= mkdtempSync(...)` in `tests/setup/server-database.ts` (protects `<repo>/site` too). Every PR so far reports these 3 as "known failures".
2. ~~**Compression:**~~ **Done 2026-12-20** small built-in `node:zlib` (brotli/gzip) middleware for HTML, JSON, JS, CSS (owner decision: no `compression` package).
3. ~~**Browser caching:**~~ **Done 2026-12-20** `immutable, maxAge: '1y'` for content-hashed `/_astro` and `/admin-assets/assets` (`app.ts`).
4. **Site URL in setup:** a field (default `window.location.origin`) written to `.env`; today OG/JSON-LD say `localhost:4321`, sitemap/RSS `localhost:4444`.
5. **SEO:** `og:url`/JSON-LD from `SITE_URL`, add `<link rel="canonical">`.
6. ~~**Forgot password without email:**~~ **Done 2026-12-20** say "this site can't send email yet" instead of silently sending nothing; dashboard warning.
7. **Plugin updates switch plugins off** even when permissions did not grow (`plugin-loader.ts`); keep `isActive` when new permissions ⊆ granted ones.
8. **Start plugins in parallel after `listen`** (`activateInstalledPlugins`, `Promise.allSettled`).
9. **API version:** one `apiMeta()` using `getMayoVersion()` instead of 334 copies of `version: '1.0.0'`.
10. **One `getDbPath()`** in `config/paths.ts` instead of ~20 private copies.
11. Editor: `beforeunload` guard, featured-image box (existing `MediaLibraryModal`); revisions retention job; `npm run clean`; CLI `user:reset-password` reads the password from a prompt, not argv; CI `npm audit --omit=dev --audit-level=moderate` with an allowlist; default theme home shows posts only.

**H. Shopify-style admin (research done, not started: ask the owner before building)** — [shopify-admin-research.md](planning/research/shopify-admin-research.md)
- Copy Shopify's **flow, page structure and words**, not its look: Polaris and its icons may only be used in apps that connect to Shopify; keep Mayo's colours and lucide icons; no Shopify logo or product names.
- Shopify's own themes (Dawn, Horizon) cannot be ported; only a merchant's/agency's own theme code. Migration through the merchant's own **CSV exports** (Shopify API terms forbid migration-off apps).
- Phases: S (menu regroup, toasts, Ctrl/Cmd+K, unsaved-changes bar, setup checklist), M (shared list/detail components, Settings area, CSV import, Customers), L (fulfilment, variants/inventory, sections-and-blocks theme editor).
- **Waiting on the owner:** commerce in core or in the private shop plugin? A light admin theme next to the dark one? Lawyer review of "switch from Shopify" wording and any API importer?

### Earlier list (2026-12-03)

Updated 2026-12-03 by the owner's request. Pick the first open task, write `TAKEN by <agent>, branch <name>` in your PR, one task per branch/PR, follow `AGENTS.md` (a test that fails without the change, cross-platform paths, no new npm dependencies without asking). Done earlier: F10, F12, F13, AI1–AI7, M4, MAC theme.

**A. Unblock (do first)**
1. **CI was broken on `main`** since the full-suite-DB work: `ci.yml` lost the `audit:` job name, so GitHub rejected the file and no CI ran for PRs #4x–#55 (fixed in branch `feat/marketplace-themes`). After it merges, fix every job that is red; nothing after cc20873 was CI-verified.
2. **Local Vitest: "Vitest failed to find the current suite"** at `afterAll` in `tests/setup/server-database.ts` (owner's Windows PC, 2026-12-03). Even a one-line setup file with `afterAll` failed. Check whether CI shows it too; fix the setup file (Vitest 5 setupFiles hooks) so `npm test` works locally.

**B. Beta and marketplace**
3. **Beta notice in the product:** a dismissible "Beta, still in development" notice in the admin dashboard and the setup wizard (README, docs site and homepage already have it).
4. **Marketplace error:** a network/DNS failure or non-JSON catalog gave a generic 500 (fixed with `tests/unit/marketplace-offline.test.ts`). The admin should show the message ("marketplace could not be reached") instead of "internal server error".
5. **Only one bundled theme:** ship only `default` in the core package; move `packages/core/themes/mac` out (e.g. `free-themes/mac`), pack it as a ZIP and list it in the marketplace **Themes** section. Update `theme-mac.e2e.ts` to install it from a ZIP.
6. **Hosted catalog:** publish `catalog.json` + signed ZIPs at `https://mayo.devyogesh.com/api/marketplace/catalog.json` (the default `MARKETPLACE_URL`; static files on the owner's shared hosting), add the publisher public key to `BUILT_IN_MARKETPLACE_KEYS`, theme screenshots and a preview/demo link in the catalog.
7. **Paid items (needs owner decision on Lemon Squeezy / Paddle / Razorpay):** licence key entry in Admin → Marketplace, authenticated downloads, and listing pages + checkout on mayo.devyogesh.com.

**C. Themes: gaps found 2026-12-03**
8. **Any uploaded theme must show posts and pages without editing code.** Today only themes built for Mayo work (HTML with `{{content}}`/`{{navigation}}` placeholders, or Astro themes using `mayocms/theme`). Add: (a) an upload check that warns when a theme lacks `index` / `single` / `page` templates or the content placeholder; (b) a fallback so a missing template uses the default theme's one inside the theme's layout; (c) a guided "convert an HTML theme" step that marks where the menu, title and content go.
9. ~~**Theme file editor**~~ **Done 2026-12-03 (basic version):** API + Admin → Themes → Edit files, tests in `theme-file-editor.test.ts`. Still open: syntax highlighting (needs an editor dependency: ask the owner), a list/restore UI for the backups in `data/theme-edits/`. Original task: **Theme file editor** (Admin → Themes → Edit files, like WordPress's theme editor): browse and edit theme files with syntax highlighting, validation and a backup/undo per save; rebuild Astro themes on save. Security: super-admin only, every save security-scanned, can be turned off with an env setting (like WordPress `DISALLOW_FILE_EDIT`), never for files outside the theme folder.
10. **Visual editor: phase 1 done 2026-12-04 (visual page designs).** Next phases: (b) visual editing of uploaded HTML template theme files (round-trip index/post/archive.html with `{{placeholders}}` as locked elements), (c) Astro themes: theme-declared sections/settings in `theme.json` edited visually (Astro source cannot be round-tripped through a visual editor). Owner's references (licences checked 2026-12-03): **GrapesJS** (BSD-3-Clause, 26k stars, active: OK to use), **grapesjs-tailwindcss-plugin** (MIT: OK), **VvvebJs** (Apache-2.0: OK), **givanz/Vvveb CMS** (AGPL-3.0: reference only, never copy code into MIT Mayo), **tailwind-builder** (MIT but tiny/new: reference only). Recommended: GrapesJS in the admin (bundled, no CDN, CSP `script-src 'self'` kept), output saved as data and sanitised before it reaches the public site; adding `grapesjs` is a new dependency, so ask the owner first. Original task: **Visual theme editor** for themes that follow Mayo's conventions: themes declare sections and settings in `theme.json` (e.g. hero, features, colours, fonts, which posts to show); the admin edits them visually with live preview; values are stored as data, never code. Extend Admin → Customise.
11. **Missing theme features** compared with WordPress: theme screenshots in Admin → Themes, preview before activating, per-page template choice in the editor (page templates), theme-declared menu locations, demo/starter content import with a theme, child themes, sidebar/widget areas.
12. **Free theme collection:** port free themes listed at astro.build/themes (price: free) to Mayo themes, **only those with MIT or another permissive licence**, keeping the original licence and author credit in each theme. Check each licence first; skip themes without one. Ship them through the marketplace (task 6), not in the core package.

13. **Convert the owner's theme ZIPs into Mayo free themes.** The owner supplies ZIP files. **Licence check (2026-12-03):** HTML Codex free templates (CC BY 4.0 + own terms) must not be uploaded to template collections, resold or sub-licensed without written permission, and the "Designed by HTML Codex" credit must stay: do not ship them in the repo or marketplace unless HTML Codex agrees in writing. ThemeWagon is a distributor: the original author's licence decides (e.g. MAC by Hummingbird UI is MIT, OK); ThemeWagon's own page forbids using its themes in "generators" or to build a competing service. Use MIT/CC0 templates. For each: check the licence first (it must allow modification and redistribution; keep the original licence and credit), then convert to a Mayo theme (Astro theme using `mayocms/theme`, template hierarchy, no inline scripts, passes the upload security scan), add screenshots, and ship it through the marketplace (task 6).

**E. WordPress-style plugin collection (concept ports)**
> **Plan:** `docs/planning/implementation/wordpress-parity-plan.md` (2026-12-04): WordPress capability gap, clean-room porting rules (GPL), Plugin Platform v2 (hooks v2 + plugin-defined hooks, admin menus/pages, post types, models, roles, shortcodes, blocks, routes, schedules, email, payments), flagship plugins Members / Shop / LMS, phases P0–P4 with acceptance criteria. Start with P0.
14. **Mayo versions of the most popular WordPress plugins** (SEO, contact forms, caching, security/2FA, redirects, sitemaps, backups, page builder blocks, analytics, galleries, sliders, social sharing, cookie consent, e-commerce later), so developers recognise the concepts. Rules, because WordPress plugins are GPL and their names are trademarks:
    - **Rebuild the features, do not copy WordPress plugin code.** Copied or translated GPL code makes the Mayo plugin GPL too (it could not be MIT or sold under a closed licence). Read the public feature list and docs, then write Mayo code from scratch.
    - **Use our own names** ("Mayo SEO", not "Yoast"); don't use other plugins' names, logos or wording.
    - Each plugin runs in the sandbox with the fewest permissions, has tests that fail without it, a settings page, docs on the docs site, and is packaged for the marketplace.
    - First list (pick by usefulness): Mayo SEO, Mayo Forms (extends the built-in form builder), Mayo Cache (on top of the route cache), Mayo Security (login limits, audit log), Mayo Redirects (exists in core: extend), Mayo Sitemap (exists in core: extend), Mayo Cookie Consent, Mayo Analytics (privacy-friendly), Mayo Gallery, Mayo Social Share.
    - Missing plugin APIs these need (add to the core first, with tests): settings pages, scheduled jobs for plugins, admin dashboard widgets, editor blocks from plugins, shortcodes.
15. ~~Theme file editor + build (task 9)~~: basic version done 2026-12-03.

16. **Port Mayo Default to the public theme API.** `packages/core/themes/default` imports Mayo internals (`src/server/services/content/public-content-service`, `src/shared/*`), so it cannot be copied as a standalone theme; "Duplicate" on Mayo Default currently creates the starter Astro theme instead (similar structure, not identical look). Rewrite Default to use only `mayocms/theme` (+ `mayocms/theme/components/*`) with the standard template names, then make Duplicate copy it exactly. Keep the zero-JS output, JSON-LD and block rendering identical (snapshot tests).

**D. Waiting on the owner (do not start):** M11 (header branding), promoting PostgreSQL/MySQL out of experimental, payment provider (task 7), M10 trademark check.

Known gap: macOS CI often gets no GitHub runner; re-run the macOS job before merging when possible.

---

## 2026-11-27 → 2026-11-29 — Claude (Opus 5.5), branch `fix/windows-node26-test-suite`

### Committed
- `5551305` Windows + Node 26 test-suite fixes:
  - stale `package-lock.json` (still described the pre-monorepo `astro-press`; `npm ci` and CI failed everywhere)
  - `allowScripts`
  - Zip-Slip check used hardcoded `/` (all theme and plugin uploads failed on Windows)
  - DB singleton moved to `globalThis` (the Astro SSR bundle opened a second, never-closed connection)
  - `.gitattributes` forcing LF (migration hash lock)
  - plugin init errors now reported (`PLUGIN_INIT_FAILED`, includes codes like `ERR_ACCESS_DENIED`)
  - `rmSync` retries in tests
- `a4cde69` Comment and contact forms:
  - CSP `script-src 'self'` blocked their inline scripts; forms silently did a GET and leaked the email into the URL. Scripts are now bundled into `/_astro/*.js`, with `assetsInlineLimit: 0`.
  - Removed helmet's `upgrade-insecure-requests` (it forced HTTPS on plain-HTTP installs).
  - Regression test in `ssr-and-plugins.test.ts`.

### Committed in the final wrap-up commit (verified only partly, see below)
- **Path containment:** `media-service.ts` and `theme-service.ts` checked `startsWith(root)` without a separator (sibling-folder traversal, e.g. `/theme-assets/../assets-x/`). Now `root + sep`. *No dedicated test yet.*
- **Plugins never restarted after a server restart:** only the toggle route called `activatePluginRuntime`. Added `activateInstalledPlugins()` (`routes/plugins.ts`), called from `createApp`; it covers custom plugins only, because form-builder is mounted statically.
- **Security:** re-uploading a plugin now sets `isActive: false` and stops the running worker, so new code and new permissions need fresh admin consent. Test in `theme-plugin-zip.test.ts`; I confirmed it fails without the fix.
- **WP REST `content.rendered`** dropped bold and headings and **did not HTML-escape text**. `tiptap-html.ts` moved to `src/server/services/content/`, and the theme file re-exports it. The WP API uses it; the sanitizer allowlist gained `h1–h6`, `blockquote`, `pre` and `s`; the draft excerpt is escaped. Test in `wp-v2-api.test.ts`.
- Setup health check: Node minimum 20.18 → **26.13** (server check and UI text).
- Favicon: `/favicon.svg` route plus `<link rel=icon>` in the admin, setup and theme heads; `/favicon.ico` returns 204.
- README Quick Start: clone route instead of the unpublished `npm create mayo`.
- **Flaky tests under CPU load:**
  - plugin init timeout 1500ms → **5000ms** (`security-scanner.ts`); a cold `node --permission` start exceeded 1.5s on a loaded 4-core machine, and would on 1-CPU VPS hosts too
  - added `packages/core/vitest.config.ts` (testTimeout 30s, hookTimeout 60s)
  - CLI boot wait in `site-dir.test.ts` 6s → about 20s

### Verification status
- Typecheck: passes. Targeted test files pass.
- **NOT DONE:** a full-suite run after the last batch (timeouts, vitest config, plugin boot activation). The previous full runs on a machine at 100% CPU showed load-related flakes. **First job for the next agent:** `rm -rf packages/core/dist && npm run build && npm test` several times, ideally with the machine idle, then push the branch and confirm CI is green on all 3 OSes.

### Open / pending (priority order)
1. Verify the full suite (above); push `fix/windows-node26-test-suite`; check CI on ubuntu/macos/windows; merge into `main`.
2. Get the owner's **ChatGPT security audit** and work through it.
3. **Lint is broken:** ESLint 9 with no config, no TS or Astro parser, and the `--ext` flag removed in v9. Needs the `typescript-eslint` dev dependency plus `eslint.config.js` (and `eslint-plugin-astro` for `.astro` files). Ask the owner before adding dependencies.
4. **`npm audit`** reports 16 issues (3 critical, 4 high). Every fix is a major upgrade: Astro 5→7, `@astrojs/node`→11, Vitest→5, Zod→4. Checked so far:
   - Astro's `define:vars` XSS does not apply (only used on a `<style>` tag with a hex-validated colour)
   - Server Islands are not used
   - Plan the upgrade as its own task.
5. Add a test for the path-containment fix (theme-assets traversal).
6. **Product decision for the owner:** the public site header shows the *admin* brand name (Header.astro uses `settings.brandName`), while setup says branding is "admin dashboard identity". Should it show the site title?
7. A clone-based site lives inside the framework source (`packages/core/data`, `themes/default`), so updates will conflict with site customizations. Before release, decide on the separate-site-folder model (`create-mayo` + `mayocms` package) and test it locally with `npm pack`, without publishing.
8. Marketplace (themes and plugins on the Mayo site): not started; design needed.
9. Known flaky test history: `security-hardening › cleanly removes hooks/filters…` (`pid` undefined) and `create-mayo` scaffold, both only under heavy CPU load. Root cause not proven; re-check after the timeout changes.

---

## 2026-11-29 — Antigravity, branch `fix/windows-node26-test-suite`

### What was done
- Ran a clean `packages/core/dist` removal and full `npm run build` + `npm test` (26 files / 73 tests passed).
- Surveyed the full codebase (`packages/core/src`, `packages/core/themes/default`, `packages/core/tests`, `packages/create-mayo`, `scripts/`).
- Fixed `/theme-assets/` fall-through in `packages/core/src/server/services/themes/theme-service.ts` so missing or traversal-blocked `/theme-assets/*` paths return `404` instead of falling through to the custom theme's HTML template renderer.
- Added a dedicated integration test in `packages/core/tests/integration/theme-plugin-zip.test.ts` verifying that valid `/theme-assets/style.css` serves `200` while raw unnormalized sibling-folder traversal (`/theme-assets/../assets-secret/secret.txt`) returns `404` and does not leak `assets-secret/`.
- **Gate 1 Security & Integrity Fixes (from `MAYO_CMS_TECHNICAL_AUDIT (1).md`):**
  - **F-01 (Astro SSR entry containment):** Enforced `themeRoot + sep` containment on `theme.entry` in `theme-service.ts` before dynamic `import()`.
  - **F-02 & F-03 (Safe staged ZIP extraction & pre-decompression limits):** Rewrote `extractPackageZip()` in `packages/core/src/server/services/shared/zip-utils.ts` to check per-entry/total ZIP header sizes & compression ratios before `getData()`, validate all paths & duplicates before touching disk, extract into a `.mayo-stage-*` sibling dir, and atomically swap into `targetDir` with backup/rollback.
  - **F-04 (CSRF guard):** Hardened the cookie-authenticated mutation guard in `packages/core/src/server/app.ts` to reject `Origin: null`, malformed `Origin`/`Referer`, cross-origin `Origin`/`Referer`, and `Sec-Fetch-Site` values other than `same-origin`/`none`.
  - **F-05 (Bounded dual-key login rate limiter):** Updated `packages/core/src/server/routes/auth.ts` to use `getEnvConfig().LOGIN_RATE_LIMIT_MAX`, prune expired keys, cap the map at 10,000 entries, and throttle by both client IP and normalized account identifier.
- Added Gate 1 regression tests in `theme-plugin-zip.test.ts` (malformed update preserves existing theme) and `security-hardening.test.ts` (CSRF matrix + `astro-ssr` entry traversal).
- **Gate 2 Runtime & Docs Fixes (from `MAYO_CMS_TECHNICAL_AUDIT (1).md`):**
  - **F-06 (SQLite-only docs):** Clarified in `docs/planning/README.md` that v0.1.0 is SQLite-only and PostgreSQL is future roadmap work.
  - **F-07 (Env config wiring):** Exported `getSessionCookieName()` and `getSessionTtlMs()` from `auth-service.ts` backed by `getEnvConfig()`, and wired them across `app.ts`, `middleware/auth.ts`, `routes/auth.ts`, and `passkey-service.ts`; added `tests/unit/env-auth-config.test.ts`.
  - **F-08 (Media failure cleanup & pixel limit):** Added `limitInputPixels: 40_000_000` and best-effort cleanup of written PDF/WebP files on Sharp or DB failure in `media-service.ts`.
  - **F-10 (Scanner UI label):** Changed `ThemesView.tsx` badge from `Security Scan Passed` to `Static Scan Passed`.
  - **F-11 (Scheduler error handling):** Added `.catch()` error logging to `publishDueScheduledPosts(db)` in `scheduler.ts`.
- **v1.x Roadmap:** Added `docs/planning/implementation/v1-roadmap.md` covering the 9-feature phased implementation plan; removed the empty `PostgreSQL adapter for larger installati.md` placeholder from the root.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (`astro check` on 20 files: 0 errors, 0 warnings, 0 hints; `tsc --noEmit` on `tsconfig.server.json` and `tsconfig.admin.json` passed).
- `npm test`: passed (**27 test files, 78 tests passed**).
- `npm run lint`: still fails (exit code 2) due to missing ESLint 9 flat config (`eslint.config.*`) and TS/Astro ESLint plugins.

### Open / pending
- **`npm audit`** major upgrades (Astro 5→7, `@astrojs/node`→11, Vitest→5, Zod→4).
- **Product decision:** `Header.astro` uses `settings.brandName` (admin dashboard identity) vs `siteTitle`.
- **Packaging:** Test `create-mayo` + `mayocms` locally with `npm pack` before release.

---

## 2026-11-29 — Antigravity, branch `chore/eslint9-config`

### What was done
- Fixed `npm run lint` (ESLint 9):
  - Added `typescript-eslint` and `eslint-plugin-astro` to `packages/core/package.json` and updated `"lint": "eslint ."`.
  - Created `packages/core/eslint.config.mjs` (ESLint 9 flat config for `.ts`, `.tsx`, `.astro`).
  - Fixed `astro/no-unused-define-vars-in-style` in `packages/core/themes/default/layouts/ThemeLayout.astro` and removed unused imports in `job-queue.ts`, `storage-provider.ts`, `media-service.ts`, and `background-jobs.test.ts`.

### Verification
- `npm run lint`: passed (**0 errors**, 4 warnings).
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm test`: passed (**36 test files, 103 tests passed**).

---

## 2026-11-29 — Antigravity, branch `feat/security-review-and-async-db`

### What was done
- Merged `docs/ai-native-plan` (`ed53b77`) into `main`, bringing in `docs/planning/implementation/ai-native-framework-plan.md`.
- **Security review of new features:**
  - `packages/core/src/server/services/webhooks/webhook-service.ts`: added `redirect: 'error'` on `deliverWebhookJob()` to block redirect-based SSRF, and added `targetWebhookId` scoping so `POST /api/v1/webhooks/:id/test` only dispatches to the targeted webhook.
  - `packages/core/src/server/routes/webhooks.ts`: passed `webhookId` to `dispatchWebhookEvent()` on `/:id/test`.
  - `packages/core/src/server/services/marketplace/marketplace-service.ts`: added `redirect: 'error'` and HTTPS/public-host validation on `downloadUrl` when `MARKETPLACE_URL` is non-local.
- **Phase 2 (Async data layer audit — foundation):**
  - Audited all synchronous Drizzle `.get()`/`.all()`/`.run()` calls across `packages/core/src/server/` (~300 calls across 35+ files, led by `wp-v2.ts` (63), `content-dynamic.ts` (29), `plugin-loader.ts` (22), `tools.ts` (18), `webhook-service.ts` (17)).
  - Added `packages/core/src/server/db/async-adapter.ts` (`execGet`, `execAll`, `execRun`) + `packages/core/tests/unit/async-adapter.test.ts` bridging SQLite sync and PostgreSQL Promise queries.

### Verification
- `npm run lint`: passed (**0 errors**, 4 warnings).
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm test`: passed (**37 test files, 105 tests passed**).

### Open / pending (from `ai-native-framework-plan.md`)
- Migrate remaining services/routes incrementally to `async-adapter.ts` (`execGet`/`execAll`/`execRun`), then add real PostgreSQL migrations & setup wizard engine selection (Phases 2–3).
- `npm audit` major upgrades, public header branding decision (`siteTitle` vs `brandName`), and `npm pack` verification of `create-mayo` + `mayocms`.

---

## 2026-11-29 — Antigravity, branch `feat/phase2-async-data-layer` (Phase 2 Batch 1)

### What was done
- Added `execTransaction()` to `packages/core/src/server/db/async-adapter.ts` (supporting async callbacks on both SQLite `better-sqlite3` and PostgreSQL `node-postgres`, with rollback tests in `tests/unit/async-adapter.test.ts`).
- Migrated core auth & i18n services/middleware/routes to `async`/`await` via `async-adapter.ts`:
  - `packages/core/src/server/services/auth/auth-service.ts` (`getPermissionsForRole`, `loginWithCredentials`, `resolveSession`, `revokeSession`, `cleanupExpiredSessions`)
  - `packages/core/src/server/services/auth/app-passwords.ts` (`createApplicationPassword`, `listApplicationPasswords`, `revokeApplicationPassword`, `verifyBasicAuthAppPassword`)
  - `packages/core/src/server/middleware/auth.ts` (`optionalAuth`, `requireAuth`)
  - `packages/core/src/server/services/content/i18n-service.ts` (`getLocaleConfig`, `setLocaleConfig`, `getPostTranslations`, `linkPostTranslation`)
  - Updated callers in `routes/auth.ts`, `routes/settings.ts`, `routes/content-dynamic.ts`, `routes/wp-v2.ts`, and `src/client/pages/[...slug].astro`.

### Verification
- `npm run lint`: passed (**0 errors**, 4 warnings).
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm test`: passed (**37 test files, 105 tests passed**).

### Open / pending
- Continue Phase 2 async migration for remaining services/routes (`schema-service.ts`, `content-dynamic.ts` CRUD, `public-content-service.ts`, `wp-v2.ts`, `plugin-loader.ts`, `tools.ts`, `users.ts`, `comments.ts`, `menus.ts`, `taxonomies.ts`), then proceed to Phase 3 (PostgreSQL migrations & setup wizard engine selection).
- **Root untracked files:** `mayocms.zip` is still untracked in the repo root.

---

## 2026-11-29 — Antigravity, branch `feat/db-backup-restore` (Feature 1)

### What was done
- Merged `fix/windows-node26-test-suite` (`5dbf5f3`) into `main` (`292c7a8`) and pushed `main`.
- Implemented **Feature 1: Automated Database Backup & Restoration** from `docs/planning/implementation/v1-roadmap.md`:
  - `packages/core/src/server/services/db/backup-service.ts`: online SQLite backup (`sqlite.backup()`), `PRAGMA integrity_check` + schema verification, retention pruning, rollback-safe restore (`pre-restore-*.db` safety backup), and `startBackupScheduler()`.
  - `packages/core/src/server/routes/tools.ts`: `GET/POST /api/v1/tools/backups`, `GET /api/v1/tools/backups/:fileName/download`, `POST /api/v1/tools/backups/:fileName/restore`, `DELETE /api/v1/tools/backups/:fileName` (all guarded by `settings:manage`).
  - `packages/core/src/server/server.ts`: wired `startBackupScheduler()` and graceful shutdown.
  - `packages/core/src/server/cli.ts`: added `backup:create`, `backup:list`, and `backup:restore <fileName>`.
  - `packages/core/src/admin/views/ToolsView.tsx`: added Database Backups & Restore UI card.
  - `packages/core/tests/integration/db-backup-restore.test.ts`: integration tests for RBAC, online backup, download, restore round-trip, retention pruning, path traversal/corrupt DB rejection, and CLI commands.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (28 test files including `db-backup-restore.test.ts`; `backup-service.ts` 75.8% statements / 90.9% functions; `tools.ts` 79.06% statements / 100% functions).

### Open / pending
- Next feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 2: Background Job Infrastructure (Image Processing & Scheduled Tasks)**.

---

## 2026-11-29 — Antigravity, branch `feat/background-jobs` (Feature 2)

### What was done
- Implemented **Feature 2: Background Job Infrastructure (Image Processing & Scheduled Tasks)**:
  - `packages/core/src/server/db/schema.ts` & `migrations/0008_rare_doctor_doom.sql` (+ `migrations.lock.json`): added `background_jobs` table (`pending`, `running`, `completed`, `failed`, `dead`, exponential backoff, `run_at` index).
  - `packages/core/src/server/services/jobs/job-queue.ts`: atomic transactional job claim, `enqueueJob`, `listJobs`, `retryJob`, `processNextJob`, `drainJobQueue`, and `startJobWorker()`.
  - `packages/core/src/server/services/jobs/builtin-jobs.ts`: built-in `post:publish-due` and `media:generate-variants` handlers.
  - `packages/core/src/server/routes/tools.ts`: `GET /api/v1/tools/jobs`, `POST /api/v1/tools/jobs/process`, `POST /api/v1/tools/jobs/:id/retry` (guarded by `settings:manage`).
  - `packages/core/src/server/app.ts` & `server.ts`: registered built-in handlers and wired `startJobWorker()` + graceful shutdown.
  - `packages/core/tests/integration/background-jobs.test.ts`: integration tests for RBAC, scheduled post + async media variant jobs, exponential retry -> dead -> manual retry.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**29 test files**; `services/jobs` 86.71% statements, `builtin-jobs.ts` 92.98%, `job-queue.ts` 84.92%).

### Open / pending
- Next feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 3: Webhooks and Event-Driven Integrations**.

---

## 2026-11-29 — Antigravity, branch `feat/webhooks` (Feature 3)

### What was done
- Implemented **Feature 3: Webhooks and Event-Driven Integrations**:
  - `packages/core/src/server/db/schema.ts` & `migrations/0009_hard_the_executioner.sql` (+ `migrations.lock.json`): added `webhooks` and `webhook_deliveries` tables.
  - `packages/core/src/server/services/webhooks/webhook-service.ts`: SSRF-safe URL validation (blocking private/loopback/link-local IPs), HMAC-SHA256 signing (`X-Mayo-Signature-256`), `dispatchWebhookEvent`, `deliverWebhookJob`, and `registerWebhookEventBridge()` bridging `pluginEngine.hooks` to `background_jobs`.
  - `packages/core/src/server/services/jobs/builtin-jobs.ts`: registered `'webhook:deliver'` job handler.
  - `packages/core/src/server/routes/webhooks.ts` & `api.ts`: mounted `/api/v1/webhooks` CRUD, delivery log, and test-dispatch endpoints (`settings:manage`).
  - `packages/core/tests/integration/webhooks.test.ts`: integration tests for RBAC, SSRF blocking, CRUD, `save_post` event bridge, HMAC-SHA256 signature verification, and failure/retry logging.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**30 test files**; `webhook-service.ts` 91.8% statements / 100% functions; `routes/webhooks.ts` 67.51% statements / 100% functions).

### Open / pending
- Next feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 4: Gutenberg / WXR Migration Compatibility Improvements**.

---

## 2026-11-29 — Antigravity, branch `feat/gutenberg-wxr` (Feature 4)

### What was done
- Implemented **Feature 4: Gutenberg / WXR Migration Compatibility Improvements**:
  - `packages/core/src/server/services/importer/gutenberg-parser.ts`: converts WordPress Gutenberg block markup (`<!-- wp:heading -->`, `wp:paragraph`, `wp:image`, `wp:quote`, `wp:code`, `wp:list`, `wp:separator`) and classic HTML with inline formatting (`strong`, `em`, `code`, `s`, `a href`) into structured TipTap JSON nodes while rejecting unsafe `javascript:` links.
  - `packages/core/src/server/services/importer/wxr-importer.ts`: wired `parseGutenbergToTipTap()` into WXR post/page import.
  - `packages/core/tests/unit/gutenberg-parser.test.ts`: unit & WXR integration tests.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**31 test files**; `gutenberg-parser.ts` 78.49% statements / 100% functions).

### Open / pending
- Next feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 5: Advanced Custom-Field Types and Relationships**.

---

## 2026-11-29 — Antigravity, branch `feat/advanced-acf` (Feature 5)

### What was done
- Implemented **Feature 5: Advanced Custom-Field Types and Relationships**:
  - `packages/core/src/server/db/schema.ts`, `routes/schema.ts`, `services/schema/schema-service.ts`, `routes/content-dynamic.ts`, `cli.ts`: added `multiselect`, `relation`, `media`, `repeater`, and `json` field types + TypeScript typegen mappings.
  - `packages/core/src/server/services/schema/field-validator.ts`: validation, serialization, and JSON deserialization for all new field types (including option checks, repeater object array cap, and required relation checks).
  - `packages/core/tests/unit/advanced-acf.test.ts`: unit tests for round-tripping and invalid payload rejection.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**32 test files**; `field-validator.ts` 71.04% statements / 100% functions).

### Open / pending
- Next feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 6: Object Storage Support (S3-Compatible)**.

---

## 2026-11-29 — Antigravity, branch `feat/object-storage` (Feature 6)

### What was done
- Implemented **Feature 6: Object Storage Support (S3-Compatible)**:
  - `packages/core/src/server/config/env.ts`: added `STORAGE_PROVIDER` (`local` | `s3`), `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_URL`.
  - `packages/core/src/server/services/media/storage-provider.ts`: added `StorageProvider` interface, `LocalStorageProvider` (with path-containment guard), and zero-dependency `S3StorageProvider` using AWS Signature Version 4 (`node:crypto`).
  - `packages/core/src/server/services/media/media-service.ts`: wired `getStorageProvider()` for PDF, WebP, and variant uploads + rollback cleanup.
  - `packages/core/tests/unit/object-storage.test.ts`: unit tests for local path containment, S3 SigV4 `PUT`/`DELETE` signing, and env selection.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**33 test files**; `storage-provider.ts` 95.71% statements / 100% functions).

### Open / pending
- Next feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 7: Plugin Marketplace and Update Mechanism**.

---

## 2026-11-29 — Antigravity, branch `feat/marketplace-updater` (Feature 7)

### What was done
- Implemented **Feature 7: Plugin Marketplace and Update Mechanism**:
  - `packages/core/src/server/config/env.ts`: added `MARKETPLACE_URL`.
  - `packages/core/src/server/services/marketplace/marketplace-service.ts`: Zod-validated catalog client, `compareSemver()`, `checkInstalledUpdates()`, SHA-256 verified package downloader, and `installOrUpdateFromMarketplace()` (keeping fresh admin consent on plugin updates).
  - `packages/core/src/server/routes/marketplace.ts` & `api.ts`: mounted `/api/v1/marketplace` (`/catalog`, `/updates`, `/install`, guarded by `plugins:manage`).
  - `packages/core/tests/integration/marketplace.test.ts`: end-to-end tests with mock registry server covering catalog, install, semver update detection, and SHA-256 mismatch rejection.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**34 test files**; `marketplace-service.ts` 78.7% statements / 100% functions).

### Open / pending
- Next feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 8: Multilingual Content Management**.

---

## 2026-11-29 — Antigravity, branch `feat/multilingual` (Feature 8)

### What was done
- Implemented **Feature 8: Multilingual Content Management**:
  - `packages/core/src/server/db/schema.ts` & `migrations/0010_needy_millenium_guard.sql` (+ `migrations.lock.json`): added `locale` and `translation_group_id` columns + indexes on `posts`.
  - `packages/core/src/server/services/content/i18n-service.ts`: `getLocaleConfig`, `setLocaleConfig`, `getPostTranslations`, `linkPostTranslation`, and `buildHreflangLinks`.
  - `packages/core/src/server/routes/settings.ts` & `content-dynamic.ts`: added `GET/PUT /api/v1/settings/locales`, `?locale=` filtering on `GET /api/v1/content/:postType`, and `GET/POST /api/v1/content/:postType/:id/translations*`.
  - `packages/core/src/client/pages/[...slug].astro`: added localized SSR prefix routing (e.g. `/fr/post/...`), `Content-Language`, and `Link` `hreflang` headers.
  - `packages/core/tests/integration/multilingual.test.ts`: end-to-end integration test covering locale config, translation linking, filtering, and SSR `/fr/` rendering.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**35 test files**).

### Open / pending
- Final feature in `docs/planning/implementation/v1-roadmap.md`: **Feature 9: PostgreSQL Adapter for Larger Installations** (requires owner approval to add `pg` / `@types/pg` dependencies).

---

## 2026-11-29 — Antigravity, branch `feat/postgres-adapter` (Feature 9)

### What was done
- Implemented **Feature 9: PostgreSQL Adapter for Larger Installations** (with owner approval for `pg` & `@types/pg`):
  - `packages/core/package.json` & `package-lock.json`: added `pg` and `@types/pg`.
  - `packages/core/src/server/config/env.ts`: added `DATABASE_CLIENT` (`sqlite` | `postgres`) and `DATABASE_URL`.
  - `packages/core/src/server/db/pg-schema.ts`: Drizzle `pgTable` schema mirroring all 26 Mayo tables.
  - `packages/core/src/server/db/postgres-client.ts` & `client.ts`: `createPostgresDatabase()` (`pg.Pool` + `drizzle-orm/node-postgres`), `validatePostgresUrl()`, `healthCheck()`, `searchPostsTsvector()` (`plainto_tsquery` + `ts_rank`), and `detectDatabaseDialect()`.
  - `packages/core/tests/unit/postgres-adapter.test.ts`: unit tests for dialect detection, URL validation, 26-table schema parity, `healthCheck`, and parameterized `tsvector` search.

### Verification
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm run test:coverage`: passed (**36 test files**).

### Open / pending
- **`npm audit`** major upgrades (Astro 5→7, `@astrojs/node`→11, Vitest→5, Zod→4).
- **Product decision:** `Header.astro` uses `settings.brandName` (admin dashboard identity) vs `siteTitle`.
- **Packaging:** Test `create-mayo` + `mayocms` locally with `npm pack` before release.

---

## 2026-11-29 — Antigravity, branch `feat/phase2-async-data-layer` (Phase 2 Batch 1)

### What was done
- Added `execTransaction()` to `packages/core/src/server/db/async-adapter.ts` (supporting async callbacks on both SQLite `better-sqlite3` and PostgreSQL `node-postgres`, with rollback tests in `tests/unit/async-adapter.test.ts`).
- Migrated core auth & i18n services/middleware/routes to `async`/`await` via `async-adapter.ts`:
  - `packages/core/src/server/services/auth/auth-service.ts` (`getPermissionsForRole`, `loginWithCredentials`, `resolveSession`, `revokeSession`, `cleanupExpiredSessions`)
  - `packages/core/src/server/services/auth/app-passwords.ts` (`createApplicationPassword`, `listApplicationPasswords`, `revokeApplicationPassword`, `verifyBasicAuthAppPassword`)
  - `packages/core/src/server/middleware/auth.ts` (`optionalAuth`, `requireAuth`)
  - `packages/core/src/server/services/content/i18n-service.ts` (`getLocaleConfig`, `setLocaleConfig`, `getPostTranslations`, `linkPostTranslation`)
  - Updated callers in `routes/auth.ts`, `routes/settings.ts`, `routes/content-dynamic.ts`, `routes/wp-v2.ts`, and `src/client/pages/[...slug].astro`.

### Verification
- `npm run lint`: passed (**0 errors**, 4 warnings).
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm test`: passed (**37 test files, 105 tests passed**).

### Open / pending
- Continue Phase 2 async migration for remaining services/routes (`schema-service.ts`, `content-dynamic.ts` CRUD, `public-content-service.ts`, `wp-v2.ts`, `plugin-loader.ts`, `tools.ts`, `users.ts`, `comments.ts`, `menus.ts`, `taxonomies.ts`), then proceed to Phase 3 (PostgreSQL migrations & setup wizard engine selection).

---

## 2026-11-29 — Antigravity, branch `feat/phase2-async-batch2` (Phase 2 Batch 2)

### What was done
- Migrated schema, revision, content, public SSR content, and WordPress v2 compatibility services/routes to `async`/`await` via `packages/core/src/server/db/async-adapter.ts` (`execGet`, `execAll`, `execRun`, `execTransaction`):
  - `packages/core/src/server/services/schema/schema-service.ts` (`listPostTypes`, `getPostTypeBySlug`, `registerPostType`, `deletePostType`, `addCustomField`, `deleteCustomField`) and `packages/core/src/server/routes/schema.ts`
  - `packages/core/src/server/services/content/revision-service.ts` (`archivePostRevision`, `listPostRevisions`, `getPostRevision`)
  - `packages/core/src/server/routes/content-dynamic.ts` (`hydrateCustomFieldsForPosts`, CRUD, revision listing/restore, and `execTransaction` blocks)
  - `packages/core/src/server/services/content/public-content-service.ts` (`getPublicSiteSettings`, `getPublicNavigation`, `getApprovedCommentsForPost`, `getPublishedPostsByTerm`, `searchPublishedPosts`, `hydratePostCustomFields`, `getPublishedPosts`, `getPublishedPostBySlug`, `getArchivePostType`) and callers (`src/client/pages/index.astro`, `src/client/pages/[...slug].astro`, `themes/default/layouts/ThemeLayout.astro`, `themes/default/templates/SinglePostTemplate.astro`, `src/server/app.ts`, `src/server/services/themes/theme-service.ts`, `tests/integration/roles-and-statuses.test.ts`)
  - `packages/core/src/server/routes/wp-v2.ts` (all 63 sync DB calls across discovery, users, settings, taxonomies, media, posts, and pages)

### Verification
- `npm run lint`: passed (**0 errors**, 4 warnings).
- `npm run build`: passed.
- `npm run typecheck`: passed (0 errors, 0 warnings, 0 hints).
- `npm test`: passed (**37 test files, 105 tests passed**).

### Open / pending
- Continue Phase 2 async migration for remaining services/routes (`plugin-loader.ts`, `tools.ts`, `webhook-service.ts`, `users.ts`, `wxr-importer.ts`, `seeder.ts`, `job-queue.ts`, `media-service.ts`, `passkey-service.ts`, `app.ts`, `taxonomies.ts`, `cli.ts`, `mcp.ts`, `search-service.ts`, `menus.ts`, `comments.ts`, `auth.ts`, `settings.ts`, `plugin-engine.ts`, etc.), then proceed to Phase 3 (PostgreSQL migrations & setup wizard engine selection).

---

## 2026-11-30 — branch `chore/review-hardening` (review + master plan + Batches 1–3)

### What was done
- `docs/reviews/2026-11-30-framework-review.md` (full code/security/workflow/user/CEO review) and `docs/planning/implementation/framework-master-plan.md` (master checklist with status). Linked from `AGENTS.md`.
- **Security:** WebAuthn origin/rpIdHash/user-presence/sign-counter checks + bounded challenge store (B1, B2); serialised SQLite transactions isolated from concurrent adapter calls (B4); `TRUST_PROXY` (B5); shared rate limiter on comments, forms, passkeys, setup, password reset, search (B6); page cache key allowlist (B7); `wp_logout` no longer leaks the session token to plugins (B15); actionable `NATIVE_MODULE_MISMATCH` error (B13).
- **Features:** zero-dependency SMTP mailer (C14); password reset by email with `/admin/reset-password` and "Forgot password?" (C15, migration `0011`); signed draft preview links + editor Preview button (C16); `docs/extension-api.md` plugin/theme/REST contract (F6).
- **Workflow:** lint + non-blocking `npm audit` in CI (W2); PR template (W9); AGENTS.md rules: PRs instead of merging to `main`, no AI co-author trailers; removed duplicated log sections (W4). README/SECURITY.md: SQLite-only, single instance, theme sandbox and proxy notes (B8, B11).
- Docker image: written, then **dropped at the owner's request** (M5 skipped).

### Verified by
- Node 26.13.1 (nvm): `rm -rf packages/core/dist && npm run build` ✅, `npm run lint` 0 errors ✅, `npm run typecheck` 0 errors ✅, `npm test` **45 files / 125 tests passed** ✅.
- Each fix has a test that fails without it (checked for B1/B2 and B4 by reverting the source).
- Browser: built app on a temp site → setup → `/admin/login` "Forgot password?" → `/admin/reset-password` → success message; server log shows "SMTP is not configured" as intended.
- Local env note: after switching Node versions run `npm rebuild` (native modules); the root `.env` is a stale astro-press file (not used by tests).

### Open / next (see master plan)
- **Needs owner:** B3 major upgrades (Astro 7, @astrojs/node 11, Zod 4; then make the CI audit blocking), W1/W6 GitHub branch protection + deleting merged branches, W5 history rewrite for 5 commits with AI co-author trailers, M10 trademark/employer IP, M11 header `siteTitle` vs `brandName`.
- **Next engineering:** B9 finish async migration (167 sync calls), B11 UI warning for `astro-ssr` uploads, C19 TOTP, F7/F8 site-folder model + `create-mayo` via `npm pack`, F16 typed plugin SDK, then multi-DB, Model Builder, AI layer.

---

## 2026-11-30 — branch `chore/security-upgrades` (master plan B3; history cleanup)

### What was done
- **History cleanup (owner-approved, before this branch):** removed the `Co-Authored-By: Claude …` lines from 5 commit messages on `main` (files, authors and dates unchanged; force-pushed with lease). GitHub contributors now show only the owner. Deleted the 16 merged remote branches and enabled auto-delete on merge.
- **Security upgrades (B3):** astro 5.18 → 7.4.13, @astrojs/node 9.5 → 11.1.14, zod 3.25 → 4.6.7, sharp 0.35.5 → 0.35.6, @astrojs/check 0.9.12, vitest + @vitest/coverage-v8 3.2 → 5.1.2.
- Zod 4 change: `z.record(value)` → `z.record(z.string(), value)` (2 places in `routes/content-dynamic.ts`). No other code changes were needed.
- CI dependency audit is now **blocking** (`npm audit --omit=dev --audit-level=high`). README/AGENTS.md say Astro 7.

### Verified by
- `npm audit --omit=dev`: **0 vulnerabilities** (was 1 critical, 4 high). Full audit: 0 critical/high; 4 moderate remain inside `drizzle-kit` (dev-only migration generator).
- Node 26.13.1: clean `npm run build` ✅, `npm run lint` 0 errors ✅, `npm run typecheck` 0 errors ✅, `npm test` **45 files / 125 tests** ✅.
- Smoke test of the built app: setup, install, login, create post, home page, post page with content, `/_astro/*.js` bundle, `/admin` — all 200, no server errors.

### Open / next
- Build shows deprecation warnings from `@vitejs/plugin-react` 4 under the newer Vite (`esbuild`/`optimizeDeps.esbuildOptions` → `oxc`/`rolldownOptions`). Works today; upgrade the plugin to 6 in a follow-up.
- Not security-related, left for later: React 19, Tailwind 4, TypeScript 7, ESLint 10, pino 10, better-sqlite3 13.
- **Other machines with a clone of the repo** (the owner's Windows PC) must run `git fetch && git reset --hard origin/main` after the history rewrite.

## 2026-11-30 — branch `feat/b9-async-migration` (master plan B9)

### What was done
- Completed Phase 2 async data layer migration (`execGet`, `execAll`, `execRun`, `execTransaction` from `packages/core/src/server/db/async-adapter.ts`) across all remaining services, routes, plugins, and CLI:
  - **Services:** `plugin-loader.ts`, `webhook-service.ts`, `wxr-importer.ts`, `seeder.ts` (converted `db.transaction` to `execTransaction` using `tx`), `job-queue.ts` (converted `db.transaction` to `execTransaction` using `tx`), `media-service.ts`, `passkey-service.ts`, `theme-service.ts`, `scheduler.ts`, `builtin-jobs.ts`, `marketplace-service.ts` (awaited async calls).
  - **Routes:** `tools.ts`, `users.ts`, `taxonomies.ts`, `mcp.ts`, `menus.ts`, `comments.ts`, `settings.ts`, `plugins.ts`, `auth.ts`, `media.ts`, `themes.ts`, `webhooks.ts`.
  - **Plugins & Themes & CLI:** `plugins/form-builder/form-service.ts`, `plugins/form-builder/index.ts`, `themes/default/components/blocks/FormBlock.astro`, `server/cli.ts`.
  - **Tests:** Updated async callers in `tests/integration/webhooks.test.ts`, `tests/integration/background-jobs.test.ts`, and `tests/unit/gutenberg-parser.test.ts`.
- Annotated the 3 remaining raw `better-sqlite3` calls (`backup-service.ts:66`, `search-service.ts:53,59`) with one-line comments explaining why they are intentional (raw SQLite integrity probe and FTS5 queries, not Drizzle).
- Updated `docs/planning/implementation/framework-master-plan.md` B9 status to `✅`.

### Grep count (`grep -rnE "\.(get|all|run)\(\)" packages/core/src --include=*.ts | grep -v async-adapter`)
- **Before:** 167 sync calls across 22 files.
- **After:** 3 intentional raw `better-sqlite3` calls (`backup-service.ts` ×1, `search-service.ts` ×2), 0 Drizzle sync calls.

### Verified by
- Node 26.13.1: `rm -rf packages/core/dist && npm run build` ✅
- `npm run lint`: 0 errors (4 pre-existing warnings) ✅
- `npm run typecheck`: `astro check` 0 errors, `tsc --noEmit` (server & admin) 0 errors ✅
- `npm test`: **45 test files, 125 tests passed** ✅

---

## 2026-11-30 — branch `chore/lint-promises-and-theme-warning` (W10, B11)

### What was done
- Reviewed and merged PR #2 (security upgrades) and PR #3 (B9 async migration). PR #3 conflicted only in this log after #2 landed; resolved by keeping both entries, then re-verified the combined code.
- **W10:** `packages/core/eslint.config.mjs` now runs type-aware `no-floating-promises`, `no-misused-promises` and `await-thenable` on `src/server` and `src/plugins`, so CI blocks missing `await`s after the async migration.
- **B11:** Themes screen shows a "Runs server code (not sandboxed)" badge on `astro-ssr` themes and asks for confirmation before activating one.

### Verified by
- Combined main (Astro 7 + B9): build ✅, lint 0 errors ✅, typecheck 0 errors ✅, `npm test` 45 files / 125 tests ✅, CI green on 3 OSes before merging PR #3.
- Lint rules proven active: a deliberately broken sample file triggers `no-floating-promises` and `no-misused-promises`; the real codebase has 0 findings.
- ThemesView: `tsc -p tsconfig.admin.json` and ESLint clean. Not covered by an automated UI test (the admin has no component-test setup yet).

### Open / next
- PostgreSQL end-to-end (F11) is now unblocked (B9 done); 3 raw SQLite calls (FTS5 search, backup probe) need dialect versions then.
- Small items: C19 TOTP, `@vitejs/plugin-react` 6 (Vite deprecation warnings).

---

## 2026-11-30 — branch `feat/c19-totp` (master plan C19)

### What was done
- **Two-factor login (TOTP, RFC 6238)** with no new dependencies: `services/auth/totp-service.ts` (base32, HOTP/TOTP, ±1 step drift, replay protection via `last_used_step`, bounded in-memory login tickets: 5 min, single use, 5 attempts).
- New table `user_totp` (migration `0012`, hash-locked; pg-schema parity).
- `auth-service.ts`: `loginWithCredentials` split into `verifyCredentials` + `createUserSession`; password login returns `{ mfaRequired, mfaTicket }` (no cookie) when 2FA is on.
- Routes: `POST /auth/login/totp`, `GET /auth/totp`, `POST /auth/totp/setup|enable|disable` (disable needs the current password; all rate limited). CLI `user:reset-2fa <username>`.
- Admin: code step on the login screen; "Two-factor login" card on the Users screen (setup key + otpauth link, confirm code, turn off).

### Verified by
- RFC 6238 SHA-1 test vectors pass (unit test).
- Integration: enrol only after a valid code; login needs a code; no cookie before it; wrong code, replay and single-use ticket rejected; ticket burnt after 5 wrong codes; disable needs the password; CLI reset.
- Browser: password → code step → valid code → `/admin`; Users screen shows "Two-factor login is on".
- Node 26: lint 0 errors, typecheck 0 errors, `npm test` **47 files / 132 tests** ✅.

### Open / next
- No QR code image (would need a library); users type the setup key or open the otpauth link. Recovery codes not added (CLI reset instead).
- TOTP secrets are stored unencrypted (noted as a shortcut in the service).

---

## 2026-11-30 — branch `feat/f7-site-folder` (master plan F7, F8)

### What was done
- **F7:** `config/paths.ts` `resolveSiteDir()`: `MAYO_SITE_DIR` → else the folder Mayo runs from → but when that is the framework package inside the repo, `<repo>/site/` (git-ignored). Site data, uploads and uploaded themes no longer mix with framework source (`packages/core/themes` holds the default theme). Startup logs the site folder and warns if old data is still in `packages/core/data` (nothing is moved automatically).
- **F8:** `scripts/e2e-install.mjs` fixed (removed `--prefer-offline`, which failed on a stale npm cache; start the CLI with `node` so it works on Windows) and added as a CI `install` job on ubuntu/macOS/Windows.
- Master plan: F7 🟡, F8 ✅; W5/W6 marked done (history rewrite and branch cleanup earlier today).

### Verified by
- Unit test for the site-folder rule (env wins; repo dev → `site/`; installed site → its own folder).
- `node scripts/e2e-install.mjs` on Node 26: `E2E_INSTALL_OK` (pack → create-mayo → install → start → setup → login → /admin 200).
- Lint 0 errors, typecheck 0 errors, `npm test` **48 files / 135 tests** ✅.

### Open / next
- F7 remainder: `mayo.config.ts` (env vars cover config today) and MVC folders/generators (F9/F10).
- Local dev data from older versions is in `packages/core/data` + `packages/core/uploads`; move into `site/` if you want to keep it.

---

## 2026-11-30 — branch `feat/f16-starter-kit` (master plan F16, partial)

### What was done
- `scaffold:plugin`: manifest now declares `permissions` (`hooks:save_post`, `hooks:the_content`, `rest:register`), entry uses the real `ctx` API (`hooks.on`, `filters.on`, `createRouter` + `mountApiRouter` → `GET /api/v1/<slug>/hello`), plus README. The old starter declared no permissions and used a non-existent `ctx.router`, so it failed in the sandbox.
- `scaffold:theme`: now a working HTML template theme (`theme.json` `type: template`, `index.html`, `post.html`, `archive.html`, `assets/style.css`, README). The old starter wrote Astro layout files that template themes can't render.
- **Bug fix:** HTML template themes showed only the title + excerpt on single posts; `{{content}}` now contains the full escaped body. The block renderer moved from `wp-v2.ts` to the shared `services/content/tiptap-html.ts` (`blocksToHtml`).
- docs/extension-api.md: starters + template-theme contract.

### Verified by
- New `starter-kit.test.ts`: scaffold → plugin discovered → activated with consent → route 200; theme activated → home renders, post body renders, `<script>` escaped, `/theme-assets/style.css` 200.
- Lint 0 errors, typecheck 0 errors, `npm test` **49 files / 137 tests** ✅ (updated one assertion that expected the old broken starter).

### Open / next
- F16 remainder: typed SDK package for plugin `ctx` (JSDoc/TypeScript types) and starter repos on GitHub.

---

## 2026-11-30 — branch `feat/f16-typed-plugin-api` (F16 + F6 complete)

### What was done
- `src/server/plugin-api.ts`: public types for plugin authors (`MayoPlugin`, `MayoPluginContext`, hook payloads, filters, permissions, manifest, route request/response), matching `plugin-runner.cjs`.
- `packages/core/package.json` `exports`: `mayocms/plugin` (types + empty runtime module) and `./package.json`. No code in the repo imported `mayocms` by package path, so the exports map breaks nothing.
- `scaffold:plugin` starter now has `// @ts-check` and `/** @type {import('mayocms/plugin').MayoPlugin} */`.
- Docs: extension-api §1.4 types; master plan F6 + F16 done.

### Verified by
- `plugin-types.test.ts`: the scaffolded starter type-checks with 0 errors; a broken plugin fails with errors for an unknown hook name, a wrong payload field and a filter returning a number.
- Full suite, lint and typecheck (see PR).

---

## 2026-11-30 — branch `feat/batch-9-19` (items 9, 11, 12, 13, 14, 18, 19 + port option)

### What was done
- **19:** `@vitejs/plugin-react` 6 for Vite 8: build deprecation warnings gone, duplicate Vite 6 removed.
- **9:** coverage gate (`vitest.config.ts` thresholds 70/57/70/72 on `src/server/**/*.ts`, baseline 74.7/61.5/75.6/76.2) + CI `coverage` job; `test:coverage` works on Windows.
- **18:** `scripts/release.mjs` (`npm run release -- <version>`), changelog `[Unreleased]` format, release steps in CONTRIBUTING.
- **13 + port:** readable startup errors (`ConfigError`, busy/forbidden port, native mismatch); `mayo start --port <n>` / `npm start -- --port <n>`; interactive port prompt when busy; listen errors no longer crash; `/api/v1/health` with version/DB/jobs; `GET /api/v1/tools/update-check`.
- **12:** plugin live reload in development; permission changes deactivate instead of auto-granting.
- **11:** `make:model <slug> --fields "price:number!,size:select(s|m|l)"`, `make:theme`, `make:plugin`.
- **14:** accessibility: `src/shared/contrast.ts` (`readableTextColor`, `ensureContrast`, `brandStyle`) used by admin and theme; 37 admin labels linked to fields; icon buttons/editor named; small grey text slate-500 → 400; light-colour white-text buttons → 700 shade; default brand colour `#2563eb` (existing sites keep theirs and get readable text automatically).

### Verified by
- axe-core WCAG 2.0/2.1/2.2 A/AA scan of 18 pages on the built app: 24 → **0** violations.
- Coverage gate proven (99% threshold fails with exit 1); release script run in a throwaway clone (versions, changelog, commit, tag); port flag/prompt checked by hand and in tests.
- Lint 0 errors, typecheck 0 errors, `npm test` **55 files / 156 tests** ✅.

### Open / next
- Item 11: `make:controller/middleware/view` wait for MVC conventions (F10). Item 13: admin banner for the update check. Item 14: automated scan only — do a manual keyboard + screen-reader pass.

---

## 2026-11-30 — branch `fix/node-version-guard` (owner's first real-user test)

### What happened
The owner cloned the repo, ran `npm install` under Node 20 (nvm default on this machine) and `npm start` under Node 26 → `ERR_DLOPEN_FAILED`. The friendly "run npm rebuild" message worked, but npm should have refused the install, and a debug stack trace followed the message. The build also warned about a 570 KB admin chunk.

### What was done
- Root `.npmrc` `engine-strict=true`: `npm install` on Node < 26.13 now fails up front with "Required node >=26.13.0" (checked with Node 20). `create-mayo` sites get the same `.npmrc` and an `engines` field.
- Startup failure details only print with `LOG_LEVEL=debug`/`trace`; users see the one-line instruction.
- Admin screens lazy-loaded (`React.lazy` + `Suspense`): main admin bundle 570 KB → 31 KB; the editor (437 KB) loads only when opened; no more chunk-size warning.
- README: troubleshooting table (engine error, native module mismatch, busy port).

### Verified by
- `nvm exec 20 npm install --dry-run` → `EBADENGINE` with the required/actual versions.
- Browser: dashboard, new post (editor present), settings, users render with no console errors.
- Lint/typecheck 0 errors; `npm test` 55 files / 156 tests (create-mayo test asserts `.npmrc` + `engines`).

---

## 2026-11-30 — branch `feat/feedback-round-1` (owner's visual feedback)

### What was done
1. **Starter downloads**: Themes and Plugins screens have "Download starter" buttons (`GET /api/v1/{themes,plugins}/starter.zip?slug=`, admin only). The ZIPs are the same files `mayo scaffold:*` writes and upload back unchanged.
2. **Menus**: items have a type (custom URL, page, post); page/post items pick from published content and their URL is resolved at render time (unpublished/deleted targets are hidden). One submenu level via a parent select or drag-and-drop; up/down buttons for keyboard users. Old `{id,label,url}` items keep working. Default theme renders submenus as hover/focus dropdowns; the HTML-template theme lists them inline. "New menu" button and a menu switcher.
3. **Post types**: builder offers all 12 field types with plain-language help; field key filled from the label; slug and plural filled from the singular name; edit type settings (`PATCH /schema/post-types/:id`, slug fixed), edit fields (`PATCH /schema/fields/:id`, key/type fixed), reorder fields (`PUT /schema/post-types/:id/field-order`); delete confirms with the item count (`postCount` in the list). The post editor now renders every type properly (dropdown, checkboxes, long text, number, relation picker, media id, repeater rows, JSON with validation).
4. **Admin look**: the owner first asked for glassmorphism, then for a professional WordPress-style colour scheme. Final (owner's mockup): monochrome liquid glass. Light grey gradient page, frosted white cards (24 px radius, soft shadow, pointer-following sheen from `src/admin/liquid.ts`), graphite glass sidebar with a lighter active pill and a collapse-to-icons button (remembered per browser), black primary buttons, white pill secondary buttons, black icons, green status dot. Two separate colours: **Site colour** (`primary_color`, one colour, used by themes) and **Admin colour** (`admin_color`, one colour or a two-colour gradient such as `#6d28d9,#0e7490`, default black). Both are chosen in Settings → Branding with preset swatches plus a custom picker ("Mix your own" for the admin colour, modelled on the owner's site palette); a floating palette button in the admin changes the admin colour live and saves it. Button text is picked by `accentStyle()` to stay readable on both ends of a gradient; a unit test checks every preset keeps 4.5:1. 240 ms staggered fade-up on screen change and press feedback; all motion off under `prefers-reduced-motion`; no animation library added. Smaller corner radii, no all-caps tracked labels. All `slate-*` and light accent utilities now read CSS tokens (`tailwind.config.js` + `src/admin/styles/index.css`), so the palette lives in one file; the sidebar re-declares the tokens for its dark scheme.

### Verified by
- New tests: `menu-tree.test.ts` (ordering rules), `menu-builder.test.ts` (validation, nesting, page/post resolution, SSR dropdown), `post-type-editing.test.ts` (patch/reorder/postCount, new options enforced), `starter-download.test.ts`, `admin-color.test.ts` (separate admin colour, validation, public read) and preset-contrast unit test.
- axe WCAG 2.0/2.1/2.2 A/AA scan of 19 pages on the built app: **0** violations after the palette change (one badge fixed).
- Lint 0 errors, typecheck 0 errors, `npm test` **60 files / 167 tests** ✅.

### Open / next
- Submenus are one level deep by design. Repeater columns are plain text (no typed sub-fields yet).

---

## 2026-12-01 — branch `fix/audit-bugs-and-plan-status` (audit of all planning docs)

### What happened
The owner said many planned items were never built. Four parallel read-only reviews checked every implementation, requirement, module and workflow doc against the code and tests. Result: the core is real and tested, but several items were marked done that aren't, several backends have no admin screen, and three real bugs turned up.

### What was done
- **B16 (security):** MCP `create_post`/`update_post` let a Contributor publish and edit other people's posts and skipped revisions, the search index and hooks. Both APIs now use one rule module (`services/content/content-rules.ts`); MCP edits keep a revision, update FTS and fire `save_post`/`transition_post_status`.
- **B17:** expired sessions were never deleted (lazy delete used the raw token; rows store its SHA-256). Fixed, plus `startSessionCleanup()` every 6 h, started and stopped with the server.
- **B18:** public form `select` fields rendered as text boxes; now a real dropdown with linked labels, and the server rejects values not in the field's options.
- **Master plan corrected:** B1, B9, C10, C12, C14, C24, C25, F9, F11, F14, AI2, W3, W8 statuses now match the code; new section G lists 19 gaps the older docs promised (emails, invites, form editing, editor blocks, admin screens for webhooks/marketplace/languages, S3, `srcset`, members, roles, plugin admin pages, E2E/Lighthouse/axe in CI, outdated docs, payments decision).
- **W7 made true:** 27 older planning docs now open with a "historical document" notice pointing to the master plan.

### Verified by
- New failing-first tests: `mcp-permissions.test.ts` (2), `session-cleanup.test.ts` (2), `form-select.test.ts` (1) — each failed before its fix and passes after.
- Lint 0 errors, typecheck 0 errors, `npm test` **63 files / 172 tests** ✅.

### Open / next
- Section G of the master plan, starting with G1/G2 (form and invite emails), G3 (form editing), G5/G7 (admin screens).

---

## 2026-12-01 — branch `fix/patch-keeps-fields` (data-loss bug found while seeding the preview site)

### What happened
Seeding the owner's preview site, a `PATCH` that only changed a page's content unpublished it. Cause: `UpdatePostSchema = CreatePostSchema.partial()`; Zod keeps `.default()` through `.partial()`, so every field left out of a PATCH got its create default — status `draft`, `contentBlocks` `[]` (content wiped), `isSticky` `false`, `locale` `en`. The admin editor always sends every field, so only API clients (scripts, integrations) were hit.

### What was done
- One base `PostFieldsSchema` without defaults; `CreatePostSchema` adds the four defaults; `UpdatePostSchema = PostFieldsSchema.partial()`.

### Verified by
- `patch-keeps-fields.test.ts`: title-only PATCH keeps status, content, sticky and the Hindi URL (failed before the fix); a new post still gets the defaults.
- Lint 0 errors, typecheck 0 errors, `npm test` **67 files / 183 tests** ✅.

---

## 2026-12-01 — branch `feat/mcp-resources`

### What was done
- Added authenticated MCP discovery and reads for `mayo://context`, which returns the site title/tagline, active theme, post-type models, public API routes, and installed plugins.
- Added the `site_content_brief` MCP prompt and advertised resources/prompts during initialization.

### Verified by
- Lint: 0 errors; typecheck and build passed.
- `tests/integration/mcp-permissions.test.ts`: 3/3 passed.

### Open / next
- MCP analysis tools (SEO, accessibility, and unused media) remain open under AI2.

## 2026-12-01 — branch `feat/batch-d` (G15, G17, G13, G18)

### What was done
- **G15 (Branding & setup):**
  - Added `POST /api/v1/setup/logo` (pre-install only, magic-byte validated, resized to WebP, locked with 403 once installed) and updated `StepBranding.tsx` with logo upload + preview while keeping the URL field as fallback.
  - Updated `SettingsView.tsx` (General & Branding tab) to pick/upload logo and favicon via `MediaLibraryModal` (keeping URL fields as fallback), plus added `faviconUrl`, `footerText` (max 300 chars, escaped), and `fontFamily` (`system`, `serif`, `rounded`, `mono`).
  - Added `src/shared/fonts.ts` and wired `favicon_url`, `footer_text`, and `font_family` (`--mayo-font`) into `routes/settings.ts`, `public-content-service.ts`, `ThemeLayout.astro`, `Footer.astro`, and `style.css`.
  - Updated `GET /setup` in `app.ts` to redirect (302) to `/admin` after installation.
- **G17 (Zero JS where possible & `og:image`):**
  - Updated `SinglePostTemplate.astro` to render the comment form and its `<script>` only when `comments_enabled` is true.
  - Added `featuredImageUrl` to `PublicPostDTO` (`loadPostDTO` joins `media_assets`) and added `og:image` and `twitter:image` (resolved to absolute URLs from featured image or fallback site logo) to `SEO.astro`.
- **G13 (Roles editor):**
  - Added `POST /api/v1/users/roles`, `PATCH /api/v1/users/roles/:id`, and `DELETE /api/v1/users/roles/:id` (`users:manage`), enriching `GET /api/v1/users/roles` with `permissions`, `userCount`, and `availablePermissions`. Built-in roles cannot be deleted; `super-admin` cannot be edited; roles in use return 409; unknown permissions return 400; role editing checks only ADDED permissions (non-`super-admin` may add only permissions they hold and never `users:manage`, while keeping/removing existing permissions is allowed).
  - Added `src/server/services/auth/role-rules.ts` (`canAssignRole`, `canModifyTargetUser`, `checkAddedPermissions`) enforced on `POST /users`, `POST /users/invite`, `PATCH /users/:id`, and `DELETE /users/:id` so non-`super-admin` callers cannot assign `super-admin` or roles with permissions they lack, nor edit/suspend/delete `super-admin` accounts.
  - Added `src/admin/components/RolesSection.tsx` to `UsersView.tsx` with grouped plain-language permission labels, create/edit modal, and delete confirmation.
- **G18 (Outdated docs):**
  - Updated `docs/planning/` references (`filterPostContent` → `the_content`, DOMPurify → Mayo allowlist sanitiser, port 3000 → 4444, image sizes 300/800/1400/1920 + original, URL patterns `/<page-slug>` & `/<type>/<slug>` & `/<locale>/...`), rewrote `docs/planning/workflows/plugin-developer.md` to match `docs/extension-api.md` and `starter-files.ts`, and updated `docs/planning/implementation/release-plan.md` to reflect `0.1.0` pre-release (no tags yet). Kept the "Historical document" notice on every planning doc.

### Verified by
- New failing-first integration tests: `branding-and-setup.test.ts` (3 tests), `theme-zero-js-og.test.ts` (2 tests), `roles-editor.test.ts` (4 tests, incl. added-only role edit & role assignment escalation guards).
- Clean build (`rm -rf packages/core/dist && npm run build`): passed.
- `npm run lint`: 0 errors.
- `npm run typecheck`: 0 errors.
- `npm test`: **70 files / 190 tests passed** ✅.

---

## 2026-12-01 — branch `feat/batch-e` (B1: Passkey UV verification)

### What was done
- **B1 (Passkey UV flag):** Added `getPasskeyUserVerification()` and `isPasskeyUserVerificationRequired()` (defaults to `'required'`, configurable via `PASSKEY_USER_VERIFICATION`) in `src/server/services/auth/passkey-service.ts`, verified the `0x04` UV bit in `verifyPasskeyLogin()`, and included `userVerification` in `POST /api/v1/auth/passkeys/login/options` (`src/server/routes/auth.ts`). Updated `framework-master-plan.md` B1 to `✅`.

### Verified by
- Failing-first test in `tests/integration/security-and-emdash.test.ts` (authenticator response with UP `0x01` without UV `0x04` returns `401 USER_NOT_VERIFIED`).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors), `vitest run tests/integration/security-and-emdash.test.ts` (7/7 passed).

---

## 2026-12-01 — branch `feat/batch-e` (B2: Redirects manager)

### What was done
- **B2 (Redirects manager, C21):** Added `redirects` table (`0013_happy_mindworm.sql`, hash-locked in `migrations.lock.json`, plus `pgRedirects` in `pg-schema.ts`), `src/server/services/content/redirect-service.ts` (trailing-slash normalization, http(s)/relative target validation, loop detection), `src/server/routes/redirects.ts` (`/api/v1/redirects` CRUD, `settings:manage`), Express redirect middleware before the page cache in `src/server/app.ts` (recording hits), and `src/admin/views/RedirectsView.tsx` mounted in `AdminLayout.tsx` and `AdminApp.tsx`. Updated `framework-master-plan.md` C21 to `✅`.

### Verified by
- Failing-first test `tests/integration/redirects.test.ts` (2 tests: 301/302 redirects, trailing-slash match, hit counter, loop & unsafe protocol rejection).
- `tests/unit/migrations-lock.test.ts` (1 test), `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B3: WXR 1.2 XML export)

### What was done
- **B3 (WXR export, C24):** Added `src/server/services/importer/wxr-exporter.ts` (`exportWxrXml()` producing WordPress WXR 1.2 XML with authors, categories, tags, custom terms, posts/pages/custom post types rendered via `blocksToHtml`, and comments), wired `GET /api/v1/tools/export?format=wxr` in `src/server/routes/tools.ts` (`settings:manage`), and added the `Download WXR (.xml)` button to `src/admin/views/ToolsView.tsx`. Updated `framework-master-plan.md` C24 to `✅`.

### Verified by
- Failing-first test `tests/integration/wxr-export.test.ts` (1 test: WXR 1.2 export + round-trip re-import via `POST /api/v1/tools/import`).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B4: Members, registration, profile & paywall)

### What was done
- **B4 (Members, G12 + C20):**
  - Added `posts.visibility` (`public | members`) and `password_reset_tokens.purpose` (`password_reset | email_verification`) in migration `0014_strong_leo.sql` (hash-locked in `migrations.lock.json`, plus `pg-schema.ts`).
  - Added `registrationOpen` (`registration_open`, default `false`) to `routes/settings.ts`, `PublicSiteSettings`, and `SettingsView.tsx`.
  - Added `POST /api/v1/auth/register` (rate-limited, honeypot, `NewPasswordSchema`, `subscriber` role, email verification via `sendEmailVerification`), `POST /api/v1/auth/verify-email`, and `PATCH /api/v1/auth/profile` (`requireAuth()`).
  - Added public Astro pages `/register`, `/login`, and `/account` (`src/client/pages/`), plus `Visibility` selector in `PostEditorView.tsx`.
  - Enforced `visibility = 'members'` in `[...slug].astro`, `SinglePostTemplate.astro`, `PageTemplate.astro` (excerpt + "Sign in to read"), `search-service.ts`, `public-content-service.ts`, `/sitemap.xml`, `app.ts` page cache, `content-dynamic.ts`, and `wp-v2.ts`. Updated `framework-master-plan.md` C20 and G12 to `✅`.

### Verified by
- Failing-first test `tests/integration/members.test.ts` (2 tests: registration toggle, honeypot, password rules, email verification, profile update, members-only paywall, and no leak in search/sitemap/REST/WP-JSON).
- `tests/unit/migrations-lock.test.ts` (1 test), `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B5: Declarative plugin settings pages & failure counter)

### What was done
- **B5 (Plugin settings pages & failure counter, G14):**
  - Added `settings` (`PluginSettingFieldSchema`) to `PluginManifestSchema` (`plugin-loader.ts`) and `MayoPluginManifest` (`plugin-api.ts`).
  - Added `GET /api/v1/plugins/:slug/settings` and `PUT /api/v1/plugins/:slug/settings` (`plugins:manage`) in `src/server/routes/plugins.ts`, validating `admin:page` permission, declared keys only, and field types/options, storing values in `site_settings` (`plugin_<slug>_<key>`) so `ctx.options.get(key)` reads them.
  - Added per-plugin `failureCount` tracking on crashes and timeouts (`security-scanner.ts` + `plugin-loader.ts`) exposed in `GET /api/v1/plugins`.
  - Updated `src/admin/views/PluginsView.tsx` with a failure-count badge, "Settings" button, and declarative settings modal (no plugin JS). Documented in `docs/extension-api.md`. Updated `framework-master-plan.md` G14 to `🟡`.

### Verified by
- Failing-first test `tests/integration/plugin-settings-page.test.ts` (1 test: `failureCount`, `settings` schema, undeclared/invalid rejection, save + `ctx.options.get` read).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B6: Editor slash/bubble menus, Columns/Button, OG image, block validation)

### What was done
- **B6 (Editor, G4):**
  - Added `src/server/services/content/block-validator.ts` (`validateContentBlocks`) wired into `POST` and `PATCH` in `content-dynamic.ts`, rejecting unknown block types and wrong attribute types.
  - Added `posts.og_image` (`0015_lean_boomer.sql`, hash-locked in `migrations.lock.json`, plus `pg-schema.ts`), `ogImage` in `content-dynamic.ts` / `public-content-service.ts`, and `Social Share Image (OG Image)` picker in `PostEditorView.tsx`, preferred before featured image in `SinglePostTemplate.astro` / `PageTemplate.astro`.
  - Added `ColumnsBlock` & `ButtonBlock` in `src/admin/editor/custom-blocks.ts` + `ColumnsBlock.astro` / `ButtonBlock.astro` in `themes/default/components/blocks/` and `BlockRenderer.astro`.
  - Added `/` slash menu (keyboard ArrowUp/ArrowDown/Enter/Escape) and `BubbleMenu` (`@tiptap/react/menus`) in `TipTapEditor.tsx`. Table block skipped (requires a new package). Updated `framework-master-plan.md` G4 to `🟡`.

### Verified by
- Failing-first test `tests/integration/editor-blocks-validation.test.ts` (2 tests: invalid block/attribute rejection, Columns/Button HTML rendering, `ogImage` preference).
- `tests/unit/migrations-lock.test.ts` (1 test), `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B7: Media focal point, crop copy, and bulk actions)

### What was done
- **B7 (Media editing, C18):**
  - Added `focalPoint` (`{ x, y }` 0–1) to `media-service.ts`, `PATCH /api/v1/media/:id`, and `GalleryBlock.astro` / `BlockRenderer.astro` (`object-position` via `getFocalPointsForUrls`).
  - Added `getObject` to `LocalStorageProvider` (`storage-provider.ts`) and `POST /api/v1/media/:id/crop` (`cropMediaAsset`) creating a new asset via `processAndStoreMedia` without overwriting the original.
  - Added `POST /api/v1/media/bulk-alt` and `POST /api/v1/media/bulk-delete` plus focal point picker, crop ratio selector (`free`, `1:1`, `4:3`, `16:9`), and bulk select bar in `MediaLibraryModal.tsx`. Updated `framework-master-plan.md` C18 to `✅`.

### Verified by
- Failing-first test `tests/integration/media-editing.test.ts` (1 test: focal point validation/save, crop creating new asset, bulk alt, bulk delete).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B8: Dashboard update banner & 24h cache)

### What was done
- **B8 (Update banner, F19):** Added a 24-hour in-memory cache (`UPDATE_CACHE_TTL_MS`) and `changelogUrl` to `checkForUpdate()` in `src/server/services/system/system-info.ts`, and added a dismissible update banner to `src/admin/views/DashboardView.tsx` (persisted per version in `localStorage`). Updated `framework-master-plan.md` F19 to `✅`.

### Verified by
- Failing-first test in `tests/integration/startup-and-health.test.ts` (`update check: newer version, not published yet, 24h cache, and admin-only route`).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B9: MCP read-only analysis tools)

### What was done
- **B9 (MCP analysis tools, AI2):** Added `src/server/services/ai/mcp-analysis.ts` (`runSiteSummary`, `runSeoAudit`, `runUnusedMedia`, `runBrokenInternalLinks`) and registered `site_summary`, `seo_audit`, `unused_media`, and `broken_internal_links` in `src/server/routes/mcp.ts` (all requiring `posts:read`). Updated `framework-master-plan.md` AI2 to `🟡`.

### Verified by
- Failing-first test `tests/integration/mcp-analysis.test.ts` (1 test covering all 4 tools).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors).

---

## 2026-12-01 — branch `feat/batch-e` (B10: Recurring scheduled-post job)

### What was done
- **B10 (Jobs, G8 remainder):** Replaced `setInterval` in `src/server/services/content/scheduler.ts` with `scheduleNextPublishJob()` enqueuing a recurring `post:publish-due` job in `background_jobs`, and updated `post:publish-due` in `src/server/services/jobs/builtin-jobs.ts` to schedule the next run on completion. Updated `framework-master-plan.md` G8.

### Verified by
- Failing-first test in `tests/integration/background-jobs.test.ts` (`B10: startPostScheduler schedules a recurring post:publish-due job that publishes due posts`).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors).


---

## 2026-12-01 — branch `feat/astro-themes` (Tasks 1–5 + Pending Work Handoff)

### What was done
- **Task 1 (`resolveRoute`):** Extracted shared public route resolution into `src/server/services/themes/route-resolver.ts` and updated `src/client/pages/[...slug].astro` to call `resolveRoute(Astro.url)`.
- **Task 2 (`mayocms/theme` API & components):** Added `src/server/theme-api.ts`, `src/server/theme-components/MayoHead.astro`, `MayoFooter.astro`, and exported `./theme` and `./theme/components/*` in `packages/core/package.json`.
- **Task 3 (Astro theme builder):** Added `src/server/services/themes/astro-router-template.ts` and `src/server/services/themes/astro-theme-builder.ts` (programmatic Astro `build()`, Vite import guard, `buildId`, `build.json`, newest-2 pruning, concurrency lock, 120s timeout).
- **Task 4 (Install, activation & permissions):** Added `type: 'astro'` to `theme-service.ts` and `routes/themes.ts` (`plugins:manage` guard, `INVALID_THEME_PACKAGE` check, `POST /:slug/rebuild`, `GET /:slug/build`, safe fallback on failed build).
- **Task 5 (Serving & startup recovery):** Added buffered Astro handler + static `dist/client` serving in `handleCustomThemeRequest`, plus `ensureActiveThemeBuild(db)` at startup in `src/server/app.ts` (auto-rebuild or fallback to `default`).

### Verified by
- `tests/integration/route-resolver.test.ts` + `tests/integration/ssr-and-plugins.test.ts` — passed.
- `tests/integration/theme-api.test.ts` — passed.
- `tests/unit/astro-router-template.test.ts` + `tests/integration/astro-theme-build.test.ts` — passed.
- `tests/integration/astro-theme-activation.test.ts` — passed.
- `tests/integration/astro-theme-serving.test.ts` — passed.
- `npm run lint` (0 errors, 7 pre-existing warnings) and `npm run typecheck` (0 errors across 26 Astro files, server, and admin).

### Pending work (per `astro-themes-plan.md` & `framework-master-plan.md`)
1. **Astro Themes (`feat/astro-themes`, Tasks 6–9):**
   - **Task 6 (F20–F22):** `starterAstroThemeFiles(slug)`, `GET /starter.zip?kind=astro`, `mayo scaffold:theme <slug> --astro`, `mayo theme:build <dir> [--out file.zip]` (`astro-ssr` export).
   - **Task 7 (F23):** Dev live reload (`/__mayo/live` SSE + `/__mayo/live.js`, HTML injection in `NODE_ENV=development` only).
   - **Task 8:** Admin UI in `ThemesView.tsx` (type badges, trust warning dialog, build polling/error alert, Rebuild button, Download starter Astro theme button).
   - **Task 9:** Update `docs/extension-api.md`, `framework-master-plan.md` (F20–F23), `docs/AGENT_LOG.md`, full `npm test`, and open PR.
2. **Blocked on new npm dependencies / infra (per `framework-master-plan.md`):**
   - **G4 (Table block):** Requires `@tiptap/extension-table`.
   - **G16 / C25 (Quality gates):** Playwright E2E suite (`tests/e2e`), automated axe CI check, Lighthouse CI, migration-keeps-data test, session-expiry test.
3. **P1 Missing / Partial:**
   - **F9 / F10 / F12:** MVC conventions (`models/`, `controllers/`, `middleware/`, `views/`, `routes.ts`), remaining `make:*` generators, and Model Builder (real per-model tables, relations, auto CRUD/API).
   - **F11 / G15 (DB wizard) / W3:** End-to-end PostgreSQL & MySQL support (`DATABASE_URL`, dialect migrations, wizard DB choice, `db:switch`, CI Postgres job).
   - **AI2 (partial):** MCP resources and prompts (the 4 read-only analysis tools are done).
   - **M4:** First-party premium themes.
4. **P2 / P3 Missing:**
   - **B10 / B12:** Multi-instance safety (shared rate limits/cache/leader election); ed25519 marketplace package signing.
   - **C17:** Live theme customiser preview.
   - **F13:** Declarative routes/views/rules screen.
   - **G14 (partial):** Public-site plugin components.
   - **AI1, AI3–AI7:** Typed tool services, proposals inbox, AI policies/audit/undo, prompt-injection defences, generated site context, admin AI assistant / `mayo ai`.
   - **M2, M3, M8:** Verified publishers, marketplace website (`mayo.devyogesh.com`), opt-in telemetry.
5. **Needs owner decision / on hold:**
   - **W1:** Branch protection on `main`.
   - **F24, M9, M10, M11, G19:** Marketplace Astro theme trust model, Mayo Cloud, trademark/IP check, `siteTitle` vs `brandName`, payments/bookings.
   - **M6, M7:** Demo site + Docs site (on hold until website access).

---

## 2026-12-01 — branch `feat/astro-themes` (Tasks 6–9: Starter, CLI `theme:build`, Live Reload, Admin UI, Docs)

### What was done
- **Task 6 (F20–F22):** Added `starterAstroThemeFiles(slug)` and `starterZip('astro-theme', slug)` in `src/server/services/starters/starter-files.ts`; added `?kind=astro` on `GET /api/v1/themes/starter.zip` in `src/server/routes/themes.ts`; added `scaffold:theme <slug> --astro` and `theme:build <dir> [--out <file.zip>]` in `src/server/cli.ts`; updated `theme-service.ts` to serve `client/` static assets and allow prebuilt `astro-ssr` bundles (`plugins:manage` gated). Also fixed Windows `symlinkSync` (`junction` on `win32`) in Astro theme integration tests.
- **Task 7 (F23):** Added `src/server/services/themes/live-reload.ts` (`startThemeLiveReload`) and mounted it in `src/server/app.ts` only when `NODE_ENV === 'development'` (300 ms debounced watcher, `/__mayo/live` SSE `reload` and `build-error` events, `/__mayo/live.js` HTML injection).
- **Task 8 (Admin UI):** Updated `src/admin/views/ThemesView.tsx` with theme type badges (`HTML`, `Astro`, `Astro (prebuilt)`), trust confirmation dialog, 2 s build status polling, `<pre role="alert">` build error display, **Rebuild** button, and **Download starter Astro theme** button.
- **Task 9 (Docs & plan):** Updated `docs/extension-api.md` (§2.1, §2.3–2.5) and `docs/planning/implementation/framework-master-plan.md` (C27, F20–F23 ✅).

### Verified by
- `npm run lint` (0 errors, 7 pre-existing warnings), `npm run typecheck` (0 errors across 26 Astro files, server, and admin), `npm run build` (passed).
- `npm test`: **85 test files, 213 tests passed** (including `starter-download.test.ts`, `theme-build-cli.test.ts`, `astro-theme-live-reload.test.ts`, `astro-theme-activation.test.ts`, `astro-theme-serving.test.ts`).

### Open
- Review and merge PR for `feat/astro-themes` after CI is green.

---

## 2026-12-02 — branch `fix/review-ci` (Track 6 V3: CI & E2E Install Script Review)

### What was done
- **`scripts/e2e-install.mjs`:** Captured `serverChild` stderr for startup failures, added `GET /` and `GET /api/v1/health` (200) checks alongside `GET /admin`, and added `rmSync` retry options for Windows cleanup.

### Verified by
- `npm run lint` (0 errors), `npm run typecheck` (0 errors), `npm test` (**85 files, 215 tests passed**).

### Open
- Review and merge PR for `fix/review-ci`.

## 2026-12-01 — branch `fix/review-admin-site` (Track 6 V2: Admin UI & Public Site Review)

### What was done
- **`src/client/pages/login.astro`:** Blocked protocol-relative open redirects (`//evil.com`, `/\\evil.com`) in `next` query parameter on both server and client.
- **`themes/default/components/SEO.astro` & `src/server/theme-components/MayoHead.astro`:** Escaped `<` as `\u003c` inside `<script type="application/ld+json">` to prevent `</script>` breakout.

### Verified by
- Failing-first regression suite `tests/integration/review-v2-admin-site.test.ts` (2 tests).
- `npm run build`, `npm run lint` (0 errors), `npm run typecheck` (0 errors), `npm test` (**86 files, 217 tests passed**).

### Open
- Review and merge PR for `fix/review-admin-site`.

## 2026-12-01 — branch `fix/review-themes-plugins` (Track 6 V1: Themes, Plugins, Marketplace, Uploads Security Review)

### What was done
- **`services/themes/theme-service.ts`:** Enforced `themeRoot + sep` containment on `theme.json` `assetsDir` and `statSync(filePath).isFile()` for `/theme-assets/*` (preventing `mayo.db` leak and `EISDIR` 500s); validated `slug` and `themesRoot + sep` containment in `deleteTheme`.
- **`services/plugins/plugin-loader.ts`:** Validated `slug` and `customRoot + sep` containment in `deleteCustomPlugin`; enforced `pluginRoot + sep` containment on `plugin.manifest.entry` in `activatePluginRuntime`.
- **`services/marketplace/marketplace-service.ts`:** Blocked private/reserved IPv4/IPv6, `localhost`, and `.local` download URLs using `isPrivateOrReservedIp`.

### Verified by
- Failing-first regression suite `tests/integration/review-v1-security.test.ts` (4 tests).
- `npm run build`, `npm run lint` (0 errors), `npm run typecheck` (0 errors), `npm test` (**86 files, 219 tests passed**).

### Open
- Review and merge PR for `fix/review-themes-plugins`.

---

## 2026-12-02 — branch `feat/postgres-wizard-ci` (Track 3 P4–P6: Setup Wizard DB Step, Postgres CI Job, Docs)

### What was done
- **P4 (Setup wizard DB choice + connection test):** Added `POST /api/v1/setup/test-db` and PostgreSQL support in `POST /api/v1/setup/install` (`src/server/routes/setup.ts`, persisting `DATABASE_CLIENT`/`DATABASE_URL` in site `.env` and running `runPostgresMigrations`), and updated `StepDatabase.tsx`, `SetupWizard.tsx`, and `setup/types.ts` with a PostgreSQL option, URL input, and **Test Connection** button.
- **P5 (CI PostgreSQL job):** Added `.github/workflows/ci.yml` `postgres` job (`postgres:16-alpine` service) running `tests/integration/postgres-smoke.test.ts` with `DATABASE_CLIENT=postgres`.
- **P6 (Docs & master plan):** Updated `README.md` (PostgreSQL marked experimental) and `docs/planning/implementation/framework-master-plan.md` (`F11` 🟡, `W3` ✅, `G15` ✅).

### Verified by
- `npm run build`, `npm run lint` (0 errors), `npm run typecheck` (0 errors), `tests/integration/setup-api.test.ts` (3 tests passed), and full `npm test`.

### Open
- Review and merge PR for `feat/postgres-wizard-ci`.

---

## 2026-12-02 — branch `feat/postgres-wizard-ci` (Track 3 P7: Real PostgreSQL Install & Smoke Suite)

### What was done
- **`src/server/db/client.ts`:** Added `schemaFor(db?)` with explicit `PG_SCHEMA_MAP` mapping all 29 SQLite table keys to `pg-schema.ts` `pg*` Drizzle tables so boolean/enum columns serialize properly on PostgreSQL.
- **`src/server/db/pg-schema.ts` & `pg-migrations/0001_schema_parity.sql`:** Aligned PostgreSQL schema and migrations with `schema.ts` (`users.status`, `custom_post_types.*`, `media_assets.wp_id`, `post_revisions.author_id`, `forms.name`/`notify_email`/`updated_at`, `menus.slug`, `application_passwords.token_hash`, `posts.visibility`/`og_image`, `password_reset_tokens.purpose`, and `redirects`).
- **Services & routes:** Switched `seeder.ts`, `auth-service.ts`, `i18n-service.ts`, `schema-service.ts`, `revision-service.ts`, `public-content-service.ts`, `system-info.ts`, `routes/auth.ts`, and `routes/content-dynamic.ts` from direct SQLite `schema.js` imports to `schemaFor(db)`.
- **`.github/workflows/ci.yml` & `tests/unit/schema-for.test.ts`:** Added dialect schema/migration parity unit test and removed `continue-on-error: true` from the `postgres` CI job after verifying it passes on GitHub Actions.

### Verified by
- GitHub Actions `postgres` job (`46742788214`): `postgres-smoke.test.ts` passed (`test-db`, `install`, `login`, `POST /api/v1/content/post`, `tsvector` search, SSR `/`, `/api/v1/health`).
- `npm run lint` (0 errors), `npm run typecheck` (0 errors), `npm run build`, `tests/unit/schema-for.test.ts`, and full `npm test` (**88 test files passed, 223 tests passed**; `postgres-smoke.test.ts` skipped locally without `DATABASE_CLIENT=postgres`).

### Open
- Review and merge PR #29 (`feat/postgres-wizard-ci`).

---

## 2026-12-02 — Overnight tech-lead summary (owner asleep; work coordinated across agents)

### Merged into `main`
- #21 branding/setup, zero-JS comments, roles editor · #22 Batch E · #23 MCP `mayo://context` resource + prompt
- #24 Astro source themes (starter, `theme:build`, live reload, admin UI; Windows 8.3 short-path and macOS `/private/var` real-path fixes; theme chunks no longer bundle Mayo internals)
- #25 themes/plugins review fixes · #27 admin/site review fixes (login open redirect, JSON-LD escaping) · #28 CI review fixes
- #26 PostgreSQL P1–P3 (dialect selection, pg migrations, tsvector search, `requireSqlite()` guards)
- #29 PostgreSQL P4–P7 (wizard option behind `MAYO_EXPERIMENTAL_POSTGRES=1`, schema parity migration, required `postgres` CI job with smoke test passing)
- #30, #31 security: authors/contributors could list other users' drafts via `/wp-json/wp/v2/posts?status=draft` and `/api/v1/content/:type?status=draft|all`; now own drafts only (WordPress rule)

### Verified by
- CI on every PR: ubuntu + windows (+ postgres job); macOS jobs were repeatedly cancelled by GitHub runner capacity ("not acquired by Runner") and merged per owner approval when all other jobs passed.

### Open
- PostgreSQL is still marked experimental in the setup wizard; promote after real-site testing.
- Premium themes (Business, Magazine, Portfolio, Landing) live in a separate private local repo (not pushed).
- F24 (trust model for selling Astro themes) needs an owner decision.
- Remaining master-plan items: MVC conventions (F10), Model Builder (F12), declarative routes (F13), AI layer (AI1, AI3–AI7), marketplace website (M3).

---

## 2026-12-02 — branch `fix/overnight-review` (review of the code merged overnight without review)

### What happened
PRs #22 and #24–#31 were merged overnight while the planned reviews were cut off by a usage limit. Three read-only reviews (members content; redirects/export/media/plugins; editor/MCP/scheduler/passkeys/banner) found real issues; the critical ones were spot-checked by hand. Three engineers then fixed them in parallel on separate branches (`fix/members-leaks`, `fix/redirects-export-media`, `fix/editor-mcp-scheduler`), merged here.

### What was done
- **Members-only content (critical):** Astro source themes and HTML-template themes served full members-only posts to anyone (and the page cache could store them). Theme data API now takes a `viewer` (cookie); locked posts return no body/fields; members pages are `private, no-store`. Custom fields hidden for locked posts (REST + theme). Search indexes only public published posts and filters at query time (SQLite + PostgreSQL); MCP edits no longer re-index members posts. Translations list shows only published public siblings to unprivileged callers.
- **Accounts:** password change ends other sessions; registration always answers the same (no account enumeration) and stale unverified sign-ups older than 24 h can be replaced (no email squatting).
- **Redirects:** `/\evil.com` and control characters rejected; reserved prefixes on segment boundaries (`/admin-old` works); own-site absolute URLs count for loop detection; decoded path matching; in-memory map; errors logged; dialect-aware tables.
- **WXR:** visibility and statuses round-trip (`_mayo_visibility`, `_mayo_status`); CDATA decoding/rejoin fixed; only post authors and non-spam comments exported; illegal XML characters stripped; dialect-aware tables; imported posts keep their dates.
- **Media:** alt text/focal point editable only by the uploader or `media:delete` holders (bulk skips others, returns the real count); DB row deleted before files; crops stored as WebP within the upload limit; focal-point lookup no longer scans the table.
- **Plugin settings:** gated on approved (not declared) permissions; settings declaration validated (unique keys, no `__proto__`, select options, typed defaults).
- **Editor:** null optional attributes accepted (pasted images without alt saved fine); depth 32 / 5000-node limits (400 instead of 500); button URLs checked with `sanitizeHref`.
- **MCP:** analysis tools and `mayo://context` require editor-level access; `list_media` needs `media:upload`; `unused_media` also scans menus and revisions; `broken_internal_links` follows the public URL rules and is capped at 2000 posts.
- **Jobs:** scheduled-publish job always re-queues and is re-seeded if missing; publishing updates the search index, emits `save_post`, and only touches rows still scheduled; install seeds the job on the chosen database; completed jobs older than 7 days pruned.
- **Passkey login** uses the server's user-verification setting. **Update banner:** failures cached 15 min, concurrent checks shared, dashboard storage errors handled.
- Docs: theme data API `viewer` argument (extension-api.md §2.4); master plan B20, B21, F14, AI6.

### Verified by
- Every new test failed before its fix (members-theme-lock, members-html-theme, members-search-index, members-custom-fields, translations-visibility, password-change-sessions, register-enumeration, redirects, wxr-export, media-editing, plugin-settings-page, plugin-setting-fields, block-validator, mcp-permissions, mcp-analysis, scheduler-job-chain, scheduled-publish-side-effects, admin-passkey-login, update-check-cache).
- Combined branch: lint 0 errors, typecheck 0 errors, `npm test` **101 files / 262 tests** ✅ (PostgreSQL smoke tests run in CI only).

### Open / next
- B21 passkey registration verification (own PR). Breaking change for third-party Astro themes: pass the viewer to show members-only content to members.

---

## 2026-12-02 — branch `feat/framework-mvc` (F7 mayo.config, F9 generators, F10 MVC, F11 db:switch)

### What was done
- **F7:** `mayo.config.ts`/`.js`/`.mjs` in the site folder (`config/site-config.ts`), `defineConfig()` exported from the new `mayocms` root entry (`src/server/index.ts`). Options: `port`, `host`, `siteUrl`, `database { client, url, path }`, `uploadsDir`, `logLevel`; they only fill unset env vars (shell and `.env` win). Loaded by `startServer()` and by the CLI before any command (the CLI now also reads `.env`, so `migrate` uses the site's real database). Relative `DATABASE_PATH`/`UPLOADS_DIR` are resolved against the site folder. Invalid/unloadable file → `ConfigError` with the file name (startup-errors.ts). `.ts` loads via Node 26 native type stripping (verified; also proven by `e2e-install`, whose create-mayo site now has a `mayo.config.ts` importing `mayocms`). `create-mayo` writes a starter config.
- **F10:** `site-app.ts`: `routes.ts` table → `controllers/` (class or object), built-in middleware `auth`, `member`, `role:<role>`, `rateLimit` plus `middleware/<name>`, `views/*.html` rendered with escaped `{{a.b}}` / raw `{{{x}}}` (own properties only). Typed `ControllerContext` (req/res/params/query/body, user, viewer, theme data API, json/html/redirect/render). Mounted in app.ts after redirects and all security middleware, before the theme/Astro catch-all; the CSRF origin guard (now a named `csrfOriginGuard`) runs on every developer route; reserved paths (`/api`, `/admin`, `/setup`, `/wp-json`, …) rejected at load and skipped at request time. Signed-in responses get `private, no-store`.
- **F9:** `make:controller`, `make:middleware`, `make:view`, `make:migration` (name validation, no overwrite without `--force`). `db:migrate` (alias `migrate`) is dialect-aware and runs the site's `migrations/*.sql` once each in a transaction (`mayo_site_migrations`, created at runtime; no core migration added).
- **F11:** `mayo db:switch --to postgres --url … | --to sqlite [--path …] [--force]` (`services/db/db-switch.ts`): migrates the target, refuses non-empty targets without `--force`, copies all 29 tables in FK order via both Drizzle schemas, verifies per-table row counts (+ SQLite FK check, FTS rebuild), then updates `.env` via new `config/env-file.ts` (also used by setup's `persistPostgresEnv`).
- Docs: new `docs/developer-guide.md` (linked from README and extension-api.md), CHANGELOG, master plan F7 ✅, F9 ✅, F10 🟡, F11 🟡.

### Verified by
- New tests: `site-config`, `site-routes`, `make-generators`, `db-switch` (skipped unless `DATABASE_SWITCH_TEST_URL`), create-mayo updated. `rm -rf packages/core/dist && npm run build`, lint 0 errors, typecheck 0 errors, `npm test` **104 files / 300 tests passed (3 skipped)**.
- `db-switch.test.ts` run with `DATABASE_SWITCH_TEST_URL=postgres://…@127.0.0.1:55432/mayo_switch`: SQLite → PostgreSQL → SQLite round trip, identical per-table counts, booleans preserved, search index rebuilt.
- Real CLI run from `dist` on a temp site (config in `mayo.config.mjs`): migrate, seed, `make:migration` + `db:migrate`, `db:switch` to PostgreSQL (83 rows / 29 tables), `db:migrate` on PostgreSQL via `.env`, `db:switch` back to SQLite; users intact.
- `node scripts/e2e-install.mjs` → `E2E_INSTALL_OK`.

### Open
- MySQL (needs a driver dependency: owner decision). `db:switch` is not in CI (the `postgres` job only runs the smoke test). `models/` is a convention only (no ORM models; see F12). No hot reload for site code. Views have no loops/partials.
## 2026-12-02 — branch `feat/admin-c17-g14` (live theme customiser C17, public-site plugin slots G14)

### What was done
- **C17 customiser:** new Admin → Customise screen (`/admin/customise`, nav item under Themes, needs `settings:manage`): site title, tagline, site colour, logo (media picker or URL) and header menu on the left, live site in an iframe on the right. Every change is saved as a draft in server memory for **this admin session only** (`PUT/GET/DELETE /api/v1/customizer/draft`, `POST /api/v1/customizer/publish`, `routes/customizer.ts`), and the iframe reloads with `?mayo_preview=1`. A middleware in `app.ts` applies the draft (AsyncLocalStorage on `globalThis`, `services/themes/customizer-preview.ts`) only when the request's session owns it and has `settings:manage`; every `?mayo_preview` response is `private, no-store` + `noindex` and the page cache already skips it. For authorised preview requests only, `frame-ancestors 'none'` becomes `'self'` so the admin can frame it; all other pages keep `'none'`. `getPublicSiteSettings()`/`getPublicNavigation('header')` overlay the draft, so the default theme, HTML-template themes and Astro themes (via `getSite`/`getMenu`) all update. Publish writes `site_title`, `site_tagline`, `primary_color`, `logo_url` and moves the chosen menu to the header location; Discard drops the draft. No migration.
- **G14 public-site slots:** new permission `site:render` (admin consent like the others) and `ctx.site.render(slot, handler)` in the sandbox runner. Slots `head`, `body:start`, `body:end`, `post:after-content` (`services/plugins/site-slots.ts`). Each plugin's output is sanitised separately on the host: `head` keeps only `<meta name|property content>` (new `sanitizeHeadHtml`), other slots use the existing `sanitizePluginHtml` allowlist. Rendered in the default theme (`ThemeLayout`, single post and page templates), HTML-template themes (injected into the page), `<MayoHead />`/`<MayoFooter />`, and exposed as `getSlot(name, context)` in `mayocms/theme`. Plugins get `{ slot, path, post?: { id, type, slug, title } }`, never the body; `post:after-content` is skipped for locked members-only posts. Same 1 s timeout/failure counter/crash backoff as other hooks. Plugin toggle now clears the page cache (activation never showed up on cached pages before).
- Docs: `extension-api.md` §1.3, §1.4, new §1.7, §2.4 (`getSlot`, customiser preview); `plugin-api.ts` types (`MayoSiteSlot`, `MayoSlotContext`, `ctx.site`); CHANGELOG; master plan C17 ✅, G14 ✅.

### Verified by
- New tests: `tests/integration/customizer-preview.test.ts` (draft shown only to the owning admin session with `?mayo_preview`; not to anonymous visitors, another session of the same admin or an editor; `no-store`, never page-cached; HTML-template theme; discard keeps settings; publish persists settings + header menu), `tests/integration/plugin-site-slots.test.ts` (unapproved `site:render` → activation refused, nothing rendered; approved plugin renders in all four slots of the default theme and HTML themes; scripts/handlers/`http-equiv` stripped; locked members post gets no after-content; `getSlot()`; throwing and hanging plugin → page still 200, failure counted), `tests/unit/html-sanitizer.test.ts` (`sanitizeHeadHtml`). The HTML-theme preview test fails with the draft overlay removed.
- `rm -rf packages/core/dist && npm run build`, lint 0 errors (8 old warnings), typecheck 0 errors, `npm test` **103 files / 274 tests passed** (1 file / 2 tests skipped: PostgreSQL, CI only).

### Open
- Links clicked inside the customiser preview frame go to the live page (no `mayo_preview` on them); the frame reloads on the next change.
- HTML-template themes have no `{{logoUrl}}` placeholder, so the logo control only shows in themes that render the logo (default, Astro via `getSite`).
- Plugin slots cannot load plugin-shipped scripts or stylesheets (plugin static files aren't served yet); output is limited to the sanitiser allowlist.
- Existing `wp_head`/`wp_footer` filter output is not sanitised by `applyThemeFilter` even though §1.6 says it is. Not changed here; it needs its own fix.

## 2026-12-02 — branch `feat/multi-instance-b10` (B10 multi-server safety, G8 revisit)

### What was done
- **`MAYO_SHARED_STATE`** (`config/env.ts`, default `memory`). With `db`, state that used to live in one process goes to a new `shared_state` table (SQLite migration 0016, PostgreSQL `pg-migrations/0002_shared_state.sql`): one interface in `services/shared/shared-state.ts` with memory and DB implementations; callers use `getSharedState()`.
  - Rate limits (`middleware/rate-limit.ts`) and the login limiter (`routes/auth.ts`): fixed-window counters, one atomic upsert per hit.
  - Passkey challenges and 2FA login tickets: `take()` is `DELETE … RETURNING`, so a challenge works once even if two servers race.
  - Singleton lease (30 s, renewed by the job worker every 5 s): only the holder seeds the post scheduler, prunes jobs, cleans expired shared rows and runs backups. Every server still drains the queue (claims were already atomic).
  - Page cache: `invalidateAll()` bumps a DB version; every server checks it at most every 2 s (`RouteCache.syncShared`, middleware in `app.ts`) and clears its pages and redirect map.
  - Before installation the memory store is used (no tables yet).
- Setup limiters got separate names (`setup-test-db`, `setup-install`, `setup-logo`) so they keep separate budgets now that budgets are keyed by name.
- **G8:** image sizes stay in-process (decision). The receiving server has the file, so it is already multi-server safe; queuing would return uploads without thumbnails, and the old `media:generate-variants` handler writes to local disk only (bypasses S3).
- Docs: `.env.example`, SECURITY.md "Running more than one server" (sessions are already DB-only; files and plugins are not shared), README limitation line; master plan B10, G8.

### Verified by
- `tests/integration/shared-state.test.ts`: two stores on two connections to one SQLite file (and to PostgreSQL when `DATABASE_CLIENT=postgres`): shared rate limit, one-time challenge incl. race, lease handover after expiry, cache invalidation across instances, cleanup; plus app wiring in db mode (budget used by "server B" gives 429, challenge consumable from another connection once, lease, cached page dropped after another server's bump).
- lint 0 errors, typecheck 0 errors, `npm test` 102 files passed / 1 skipped, 271 tests passed / 7 skipped (PG-only).
- Local PostgreSQL: `postgres-smoke.test.ts` 2/2 passed (also with `MAYO_SHARED_STATE=db`); `shared-state.test.ts` 14/14 on PostgreSQL.

### Open
- Plugins are still per process: after activating a plugin, restart the other servers.
- PostgreSQL migration number 0002 may collide with other parallel branches.

## 2026-12-02 — branch `feat/security-b21-b12` (B21 passkey registration, B12/M2 marketplace signing)

### What was done
- **B21 passkey registration:** `POST /api/v1/auth/passkeys/register/verify` now takes `{ name, clientDataJSON, attestationObject }` (base64url, the browser's raw attestation response). The server checks `type === 'webauthn.create'`, consumes a challenge issued to **this** user (anonymous login challenges and other users' challenges are refused), checks the origin, decodes the attestation with a new strict minimal CBOR decoder (`services/auth/cbor.ts`: no indefinite lengths, tags, floats or duplicate keys; bounds checks; depth limit 16), then checks rpIdHash, UP, UV (when required) and AT, and takes the credential id and COSE public key from authData (ES256, RS256, EdDSA → SPKI). Client-supplied keys and ids are ignored. Attestation statements are not verified (any `fmt`, no attestation trust). Login verifies EdDSA keys too. Registration options now send `authenticatorSelection.userVerification` and `attestation: 'none'`. Admin Users screen sends the raw response.
- **B12/M2 marketplace signing:** catalog items may have `signature` (base64 Ed25519 over the raw ZIP bytes) and `publisherKeyId`. `MAYO_MARKETPLACE_KEYS` (`keyId:base64,...`, zod-validated in `config/env.ts`) plus an empty built-in list. With keys set, installs need a valid signature (`SIGNATURE_REQUIRED`, `UNTRUSTED_PUBLISHER`, `INVALID_SIGNATURE`); without, hash-only as before with `signedBy: null`. CLI `marketplace:keygen [keyId]` and `marketplace:sign <zip> --key <pem>`. Admin Marketplace shows "Signed by <keyId>" / "Unsigned". Documented in extension-api.md §4.

### Verified by
- New tests failed before the change: `passkey-registration.test.ts` (14 tests: ES256/RS256/EdDSA register then log in, client-supplied key ignored, old payload rejected, wrong type/origin/rpIdHash, missing UP/UV/AT, reused challenge, other-user and login challenges, 7 malformed CBOR cases) all failed on the old code; the marketplace signing test failed with enforcement disabled.
- `security-and-emdash.test.ts` passkey test now registers through the attestation path and still logs in.
- lint 0 errors (8 old warnings, none in touched files), typecheck 0 errors, `npm test` **102 files passed, 1 skipped / 278 tests passed, 2 skipped**.

### Open
- **Breaking:** old registration payload (`credentialId`, `publicKeySpki`, `challenge`) now returns 400. Existing stored passkeys keep working.
- Signatures cover the package bytes, not the catalog entry, so a compromised catalog can still offer an older package signed by the same publisher (downgrade). A signed catalog or version binding would fix it.
- No attestation trust (certificate chains, FIDO MDS) on purpose.

## 2026-12-02 — branch `fix/wp-head-sanitize`

### What was done
- `applyThemeFilter()` in `theme-api.ts` now cleans plugin output: `wp_head` through `sanitizeHeadHtml` (safe `<meta>` only), `wp_footer` through `sanitizePluginHtml`. Themes print both unescaped (`MayoHead`, `MayoFooter`, default `ThemeLayout`), so before this a plugin with `hooks:wp_head` could inject scripts. `the_content` was already cleaned at every call site.

### Verified by
- New `tests/unit/theme-filter-sanitize.test.ts` (fails without the fix); `npm run ci:local` with PostgreSQL.

### Open / next
- Plugins that relied on adding `<link>`/`<style>` through `wp_head` must now use static assets once plugin file serving exists.
## 2026-12-02 — branch `feat/model-builder` (F12 Model Builder)

### What was done
- **Models with real tables** (`services/schema/model-ddl.ts` pure definitions/validation/DDL, `model-service.ts` I/O). Source of truth is the database: definitions as JSON in `mayo_models`, every generated DDL change in `mayo_model_changes` (statements, SHA-256, backup file, user). Both tables are created at runtime like `mayo_site_migrations`, so **no core migration** was added (no conflict with the parallel MySQL work). Tables `m_<slug>`, many-to-many join tables `m_<slug>__<field>`, unique indexes `ux_m_<slug>_<field>`. All engine-specific DDL/values sit in `dialectDdl(dialect)` (a `switch` over `'sqlite' | 'postgres'`; MySQL is one more case). Identifiers: `^[a-z](?:_?[a-z0-9])*$`, max 24, reserved-word list, and `quote()` re-checks; values are always parameters.
- Field types: text, richtext (sanitised), number, decimal, boolean, datetime, select, media, json, slug, email, url, belongsTo (FK, `ON DELETE SET NULL`), manyToMany (join table); hasMany via `?include=related` / `getModelRecord`. Validation: required, min/max, pattern, unique, options, relation targets exist, unknown keys rejected (zod schema built from the fields). `field-validator.ts` was not reused: it serialises to strings for the post JSON column; the new validator is the zod schema per field.
- **Changes**: `PUT /api/v1/schema/models/:slug` with the full definition; fields keep `id` (same id + new name = rename). Type/target changes refused. Renames/removals/model rename/delete → 409 `CONFIRMATION_REQUIRED` with `impact: [{ description, rowsAffected }]`; with `confirm` a backup is taken first (SQLite `createDatabaseBackup`; PostgreSQL JSON copy of the model's tables) and DDL + definition + permissions + audit row run in one transaction (failed DDL → 409 `SCHEMA_CHANGE_FAILED`, nothing changed). Model rename renames PG `_pkey` indexes, moves permissions and other models' relation targets.
- **REST** `routes/models.ts` (`/api/v1/models`, `/:model`, `/:model/:id`): filters `field` / `field.op`, search, sort, pagination; `model:<slug>:read|create|update|delete` permissions are rows in `permissions` (so the roles editor shows them; granted to super-admin + admin); public read opt-in per model; anonymous requests rate limited; CSRF by the existing `/api/v1` origin guard. Management under `/api/v1/schema/models` (`schema:manage`).
- **Admin**: `/admin/models` (ModelsView: create/edit/delete, field editor, impact confirmation dialog) and sidebar "Data" section `/admin/data/<slug>` (ModelRecordsView: search, select/boolean filters, pagination, generated form incl. relation pickers and media library).
- **Theme/controllers**: `getModelRecords`/`getModelRecord` in `mayocms/theme`; `ThemeViewer.user`; `ctx.models.list/get` (uses the signed-in user's permissions).
- **CLI**: `make:model <slug> --table --fields "name:text!,category:belongsTo(category)" [--public]` (old post-type behaviour unchanged without `--table`); `generate:types` also writes `models/mayo-models.d.ts`.
- `SchemaError` got an optional `details`; `waitForForeignSqliteTx` is exported for raw SQLite calls.
- Docs: developer-guide §4, extension-api §2.4 + §3.1, CHANGELOG, master plan F12 🟡. CI `postgres` job and `ci:local` also run `model-builder.test.ts`.

### Verified by
- `tests/unit/model-ddl.test.ts` (identifier/injection rules, definition rules, create/drop/diff DDL on both dialects, record schema, types) and `tests/integration/model-builder.test.ts` (injection names via API, create with all types, CRUD, validation, unique, relations, filters/sort/search/pagination, hasMany, permissions incl. custom role from the roles editor and CSRF, theme API, controller `ctx.models`, failed DDL rollback, confirm + backup + field remove/rename, model rename + delete, `make:model --table`, `generate:types`). The integration file runs on PostgreSQL with `DATABASE_CLIENT=postgres` (creates and drops its own database next to `DATABASE_URL`'s): 10/10 on SQLite and 10/10 on local PostgreSQL.
- `rm -rf packages/core/dist && npm run build`, lint 0 errors, typecheck 0 errors, `npm test` 110 files passed / 2 skipped, 352 tests passed / 8 skipped. `CI_POSTGRES_URL=postgres://…@127.0.0.1:55432/mayo_models npm run ci:local` (fresh database): all 8 steps PASS (lint, build, typecheck, test, coverage, install, audit, postgres: postgres-smoke + model-builder 2 files / 12 tests).
- Manual check in a browser on a built site: Models list, field editor, impact dialog → backup and apply, generated record form and list.

### Open
- `db:switch` does not copy model tables or `mayo_models`; no WP-style model endpoints, computed fields or `publish` permission; definitions are not loaded from `models/*.ts` files (database only).
- PostgreSQL "backup" before destructive changes is a JSON copy of the affected model only (no full PG backup service exists); it is not listed in Tools → Backups.
- SQLite stores `decimal` as a float (NUMERIC affinity). Relation columns in the admin list show ids. `media` fields are not checked against the media library.

## 2026-12-02 — branch `feat/mysql` (F11 MySQL / MariaDB)

### What was done
- New dependency `mysql2` (^3.24.6, owner-approved) in `packages/core`; Drizzle's `mysql2` driver.
- `db/mysql-schema.ts`: same tables, columns and JS keys as `schema.ts` (keys/indexed columns `varchar(255)`, redirect paths, passkey credential ids and shared-state keys `varchar(768)`, free text/JSON `longtext`, booleans `tinyint(1)`, timestamps as UTC strings with `DEFAULT (UTC_TIMESTAMP())`).
- `db/mysql-migrations/0000_baseline.sql` (+ `meta/_journal.json`, `migrations.lock.json` checked by `migrations-lock.test.ts`): whole current schema incl. `shared_state`, InnoDB `utf8mb4`, FULLTEXT index on `posts(title, excerpt)`.
- `db/mysql-client.ts`: pool, URL validation (`mysql://`, `mariadb://`), FULLTEXT search (`MATCH … AGAINST` natural language, published + public only, same as SQLite/PostgreSQL). Maps `onConflictDoNothing`/`onConflictDoUpdate` onto `ON DUPLICATE KEY UPDATE` once (prototype shim) so services stay dialect-neutral; `setWhere` throws on MySQL.
- `db/client.ts`: dialect `mysql` (from `DATABASE_CLIENT` or the URL scheme), `createServerDatabase(dialect, url)`, `dialectOf(db)`, `schemaFor` table per dialect. `db/migrate.ts`: `runMysqlMigrations`, `runDialectMigrations(connection)` now used by server start, CLI `db:migrate`, setup and `db:switch`.
- No `RETURNING` on MySQL: `execUpdateReturning()` in `async-adapter.ts` (job claim, scheduled publish); `DbSharedState` uses a transaction (rate-limit hit, lease) or the affected-row count (one-time `take`) on MySQL.
- Search: `searchPublished(connection, …)` in `search-service.ts` dispatches per engine (route + public search).
- Setup wizard: "MySQL / MariaDB" option + Test Connection behind `MAYO_EXPERIMENTAL_MYSQL=1` (health report `experimentalMysql`); setup route generalised with a `SERVER_DATABASES` table (PostgreSQL flag unchanged). Test Connection now runs `SELECT 1` through Drizzle for both engines.
- `db:switch --to mysql --url …` (and back to SQLite). Site `migrations/*.sql` on MySQL run on their own multi-statement connection; `mayo_site_migrations` is now created with `VARCHAR` columns (works on all three).
- `mayo.config` `database.client: 'mysql'`, `DATABASE_CLIENT=mysql` in env schema.
- CI: new `mysql` job (mysql:8.0 service) running `mysql-smoke`, `shared-state` and `db-switch` suites one file at a time; `ci:local` takes `CI_MYSQL_URL` (and passes `DATABASE_SWITCH_MYSQL_URL` through).
- Docs: README, developer-guide (new "Databases" section with MySQL notes), `.env.example`, SECURITY.md, CONTRIBUTING.md, CHANGELOG, master plan F11/W3.

- **After merging main (F12 Model Builder), MySQL for models:** `dialectDdl('mysql')` in `model-ddl.ts` (backticks, `VARCHAR(255)` for ids/foreign keys/unique columns, `TEXT` otherwise, `DOUBLE`, `DECIMAL(38,10)`, `ENGINE=InnoDB utf8mb4`, `RENAME TABLE`, `DROP INDEX … ON`, table-level foreign keys named `m_<slug>_ibfk_<hash of field id>` so MySQL renames them with the table and a field rename keeps them; dropping a belongsTo column drops its foreign key first; a TEXT field that becomes unique is `MODIFY`d to VARCHAR first). `model-service.ts`: MySQL raw-SQL runner and transactions; bookkeeping tables use `VARCHAR(255)` keys; permission sync is plain SELECT-then-INSERT (no `ON CONFLICT`/`CAST AS TEXT`) on every engine; `ER_DUP_ENTRY` → 409; decimal padding trimmed; JSON-copy backup as on PostgreSQL. New unique fields are checked for duplicates before any DDL (all engines). On MySQL the DDL runs first and the definition/permissions/audit row are written in a transaction only after every statement succeeded; a half-way failure returns `SCHEMA_CHANGE_FAILED` with the applied statements in `details.appliedStatements` and the stored definition unchanged.

### Verified by
- `model-builder.test.ts` runs on MySQL (`DATABASE_CLIENT=mysql`, user needs CREATE DATABASE) incl. a MySQL-only half-applied-change test; `model-ddl.test.ts` has a MySQL DDL case. Both added to the CI `mysql` job and the `ci:local` mysql step (CI now uses root for MySQL).
- New tests: `tests/integration/mysql-smoke.test.ts` (install via wizard API, login, posts, utf8mb4 round trip, FULLTEXT search excluding members-only, redirects, WXR export/import, scheduled publish + job claim), MySQL backend in `shared-state.test.ts`, MySQL target in `db-switch.test.ts` (`DATABASE_SWITCH_MYSQL_URL`), `tests/unit/mysql-adapter.test.ts`, MySQL parity case in `schema-for.test.ts`, mysql folder in `migrations-lock.test.ts`.
- Against a local MySQL 8.0.46: mysql-smoke 3/3, shared-state 14 passed (5 PG skipped), db:switch SQLite → MySQL → SQLite passed. Against local PostgreSQL: postgres-smoke 2/2, shared-state 14/14 on PG, db:switch PG round trip still passes.
- `rm -rf packages/core/dist && npm run build`, lint 0 errors (8 old warnings), typecheck 0 errors, `npm test` **109 files passed, 3 skipped / 342 tests passed, 17 skipped**.
- `CI_POSTGRES_URL=… CI_MYSQL_URL=… DATABASE_SWITCH_MYSQL_URL=… npm run ci:local`: all 9 steps PASS (lint, build, typecheck, test, coverage, create-mayo install, audit, postgres, mysql; mysql step 3 files / 18 tests passed).
- After the main merge + Model Builder on MySQL, `ci:local` again with fresh PostgreSQL and MySQL databases: all 9 steps PASS; `npm test` 113 files passed, 2 skipped / 361 tests passed, 17 skipped; postgres step 2 files / 12 passed (1 MySQL-only skipped); mysql step 4 files / 29 passed (6 PostgreSQL-only skipped).

### Open
- MariaDB is a target but not tested (no MariaDB in CI or locally). Expression defaults and FULLTEXT should work on 10.6+.
- Case-insensitive collation: usernames/emails/slugs differing only in case or accents collide (db:switch from SQLite fails on such rows).
- MySQL DDL is not transactional: a failed migration or model change can be half-applied (model changes report what was applied; nothing is undone automatically).
- Full test suite still runs on SQLite only; PostgreSQL/MySQL run the smoke, shared-state and db:switch suites.
- The SQLite `wp_id` triggers have no PostgreSQL/MySQL equivalent (new rows keep `wp_id` NULL there, as before on PostgreSQL).

## 2026-12-02 — branch `feat/routes-builder` (F13 no-code routes)

### What was done
- **Admin → Routes** (`/admin/routes`, `settings:manage`; `admin/views/RoutesView.tsx`): create/edit/delete routes with path pattern, action, template, rules. Admin API `/api/v1/routes` (`routes/no-code-routes.ts`). Publishing a model also needs the saver's `model:<slug>:read` (`create` for forms), so `settings:manage` alone cannot leak model data.
- **Actions** (`services/routes/no-code-routes.ts`): list (filters/sort/search/pagination from the query, page size), show (last `:param`, id or slug), page (existing page/post by slug, members-only posts stay locked), redirect (same target checks as Redirects), create (GET generated form, POST validated by the model's zod schema, field allowlist, strict same-origin check even without a session), JSON (list or one). Plugin-provided actions not done (needs a sandboxed action API).
- **Views**: generated template from the model fields (shown in the editor) or `views/<name>.html` via `renderView` from site-app.ts, which got an `allowRaw` option: `{{{x}}}` is raw only for richtext fields (re-sanitised), everything else escaped. List views are per-item templates; Mayo adds title + pagination.
- **Rules**: signed-in only (401), login redirect, roles (super-admin passes), members-only fields (removed from HTML and JSON for visitors; filter/sort/search on them refused), rate limit (`createRateLimiter`, bucket `route:<id>`), cache TTL (public only when the answer cannot depend on the user; otherwise `private, no-store`), CORS for JSON routes (exact origins, no `*`, Allow-Credentials removed), custom headers (name/value validated, security and managed headers refused).
- **Storage/runtime**: `mayo_routes` (id VARCHAR(255), JSON definition) created on first use through the model-service `sqlFor` helper (now exported); plain parameterised SQL, works on SQLite/PostgreSQL/MySQL. Compiled router mounted in app.ts after developer routes (`routes.ts` wins) and before the theme; reserved paths are skipped at runtime too. Rebuilt on the next request after a save; with `MAYO_SHARED_STATE=db` a `no-code-routes` version in shared state makes other servers rebuild (checked every 2 s). Save-time conflicts: invalid patterns, `.`/`..`, reserved paths, duplicate method + path shape, overlap with `routes.ts` routes (`getSiteRoutePatterns()` new in site-app.ts).
- Merged main (MySQL, PR #42); test added to the CI `postgres` and `mysql` jobs and both `ci:local` steps.
- Docs: developer-guide §5, extension-api §3 table row, CHANGELOG, master plan F13 🟡.

### Verified by
- `tests/integration/no-code-routes.test.ts` (9 tests): acceptance (Products model via Model Builder API + list + detail + members-only price, anonymous vs member), hot reload on save/update/delete, pick-up of another server's save via the shared version, page/JSON/CORS/TTL/headers, login/role/redirect rules, rate limit 429, form route (no Origin / foreign Origin / cross-site → 403, zod + allowlist validation, 303 on success, JSON errors), invalid/reserved/traversal/duplicate/developer-route conflicts, header injection, CORS wildcard, admin API permissions. Passes on SQLite, local PostgreSQL and local MySQL.
- Manual check on a built site: created a route in the admin screen, `/shop` and `/products/:slug` render, price hidden for visitors.
- After merging main: `CI_POSTGRES_URL=… CI_MYSQL_URL=… DATABASE_SWITCH_MYSQL_URL=… npm run ci:local` with fresh databases: all 9 steps PASS (lint 0 errors / 8 old warnings, build, typecheck, test 114 files passed / 2 skipped, 370 tests passed / 17 skipped, coverage, install, audit, postgres 3 files / 21 tests, mysql 5 files / 38 tests).

### Open
- Plugin-provided actions and the "custom code → plugin skeleton" escape hatch; conditions other than signed-in/role; PUT/PATCH/DELETE routes; views still have no loops (list views are per-item).
- Developer-route overlap check is segment-based (Express `*splat`/`{opt}` count as "matches anything").
- `db:switch` does not copy `mayo_routes` (same as `mayo_models`).

## 2026-12-03 — branch `feat/routes-complete` (F13 complete)

### What was done
- **Plugin route actions:** new plugin permission `routes:action` (admin-approved like the others). `ctx.routes.action(name, handler)` in the sandbox runner (`plugin-runner.cjs`); the host (`security-scanner.ts`) refuses the registration without the permission or with a bad name (`^[a-z0-9][a-z0-9_-]{0,39}$`) and stores it in `services/plugins/route-actions.ts` as `<slug>/<name>` (removed on deactivate). Calls go through the same RPC as hooks (1 s timeout, process killed, crash backoff, failure counter; a thrown error is counted too). The handler gets `{ method, path, params, query (strings), body (writes only), viewer { isMember, roleId } }`, never cookies/headers/tokens, and returns `{status?, json}`, `{status?, html}` (sanitised with the content allowlist) or `{redirect}` (checked like Redirects); anything else, a throw or a timeout → generic 500 page; plugin inactive → 503. `GET /api/v1/routes` lists only running, approved actions; saving checks it. Types in `mayocms/plugin` (`MayoRouteActionRequest`, `MayoRouteActionResult`).
- **Bug fix found on the way:** after a sandboxed plugin crashed and was restarted, every hook/filter/slot/action call timed out, because replies from the new process went to a per-spawn `pending` table the old closures never read. The table is now shared across respawns (`security-scanner.ts`).
- **Custom code:** `GET /api/v1/routes/:id/plugin.zip` (Routes screen: code icon per route) downloads a plugin skeleton (`routePluginFiles` + `zipFolder` in `starter-files.ts`): `plugin.json` with only `routes:action`, `index.cjs` with one `ctx.routes.action('handle', …)`, README. Nothing is written to the server and no code runs until the admin uploads and approves it.
- **Update/delete routes:** actions `update` (PUT and PATCH both answer) and `delete` (DELETE) on the record named by the last `:param` (id or slug). Saving needs `model:<slug>:update|delete` and a signed-in or role rule. Update uses `updateRecord` (zod partial schema) plus the route's field allowlist. JSON answers. Every write method (POST/PUT/PATCH/DELETE) goes through the strict same-origin check.
- **Redirect if:** `rules.redirectIf` = ordered `{ when: signedIn | signedOut | role (roles) | query (param, value), to, status? }`, validated (roles exist, param name pattern, target via `validateRedirectTarget`), evaluated after the rate limit and before login/role rules; user-based conditions make the response `private, no-store`.
- Admin Routes screen: new action types, method choice, plugin action picker, update field allowlist, redirect-if editor, custom-code download.
- Docs: extension-api §1.3/§1.4 rows and new §1.8 (route actions), §3 row; developer-guide §5; CHANGELOG; master plan F13 ✅. `db-switch.ts` not touched (another agent is adding `mayo_routes` there).

### Verified by
- `tests/integration/no-code-routes-plugins.test.ts` (5 tests, SQLite): unapproved plugin cannot activate and nothing is listed/saveable; approved action serves GET/POST with only the safe request keys, sanitised HTML, JSON, same-origin on POST, valid/invalid redirects, malformed result → 500; throwing and slow actions → 500, failure counter goes up, server healthy, plugin serves again after restart (failed before the pending-table fix); deactivated → 503; skeleton ZIP downloads, uploads, activates and serves the route.
- `tests/integration/no-code-routes.test.ts` (now 11 tests, SQLite/PostgreSQL/MySQL): update/delete rules, same-origin, zod + allowlist, 404, permission of the saver; redirect-if validation and all four conditions.
- Manual: Routes screen in a browser on a built site: update route with method choice, field allowlist and a redirect-if row saved and reloaded.
- `CI_POSTGRES_URL=… CI_MYSQL_URL=… DATABASE_SWITCH_MYSQL_URL=… npm run ci:local` with fresh databases: all 9 steps PASS (lint 0 errors, build, typecheck, test 115 files / 377 tests passed, 17 skipped, coverage, install, audit, postgres 3 files / 23 tests, mysql 5 files / 40 tests).

### Open
- Views still have no loops (list views are per-record templates).
- Update/delete routes have no record ownership rule (anyone matching the route's login/role rule may change any record of that model).
## 2026-12-03 — branch `feat/models-files` (F10 models/ + hot reload, F12 db:switch, WP model endpoints)

### What was done
- **Models in files** (`services/schema/model-files.ts`): `models/*.ts|.js|.mjs` default-export `defineModel({...})` (new in the public `mayocms` export, typed with `ModelInput`; `ModelDefinition`/`ModelField` types exported too). On an installed site, `createApp` syncs them through `createModel`/`updateModel` (same validation, DDL, audit row with `applied_by = 'models/'`, permissions). Fields match stored ones by name (or an explicit `id`); unchanged files do nothing. Stored definitions get `file: 'models/<name>.ts'` (code-owned): admin `PUT`/`DELETE /api/v1/schema/models/:slug` → 409 `CODE_OWNED`, ModelsView shows "Defined in …" and hides edit/delete. Destructive changes (field removed/renamed, model file deleted) are not applied: startup logs one warning per file with the impact; `mayo models:sync [--confirm]` applies them (backup first through the existing confirm path). Relation targets are created first (retry passes). `make:model <Name> --file [--fields …] [--public]` writes `models/<snake_name>.ts`.
- **Hot reload** (F10): `watchSiteFiles()` in `site-app.ts` (node:fs `watch`, recursive per folder: `controllers/`, `middleware/`, `views/`, `models/`, plus a non-recursive watch of the site folder for `routes.*` and folders created later; 150 ms debounce; watchers `unref`'d). `app.ts` mounts one dispatcher that delegates to the current router; on change it re-syncs models (if `models/` changed), rebuilds the router and swaps it, and invalidates no-code routes; a failed load keeps the old router and logs `Developer routes not reloaded; keeping the previous version`. Only when `NODE_ENV !== 'production'`; `mayo dev` = `start` with `NODE_ENV=development`. `importSiteModule` adds `?v=<mtimeNs>` (integer: a decimal mtime made Vite/vitest treat `.ts` as JS). `getSiteRoutePatterns()` is now published only after a full successful load.
- **db:switch** also copies `mayo_models`, `mayo_model_changes`, `mayo_routes` (F13) and every `m_<slug>` + join table: tables are created on the target through `planModelChange` for the target dialect, first without relation fields, then rows (booleans converted per engine), then relation columns/join tables are added and filled (so circular belongsTo between models works on PG/MySQL), each count verified. With `--force` the target's old model tables are dropped first. `ensureRoutesTable` exported from `no-code-routes.ts`.
- **WP-style model endpoints**: `GET /wp-json/wp/v2/<model>` (page, per_page, search, order) and `/<model>/<id-or-slug>`, registered after all core WP routes, never for WP names; public-read models or `model:<slug>:read`; `{ id, date, date_gmt, modified, modified_gmt, slug?, title?: { rendered }, type, fields }`, `X-WP-Total`/`X-WP-TotalPages`; anonymous rate limit shared with `SEARCH_RATE_LIMIT_MAX`. `WP_RESERVED_SLUGS` in `model-ddl.ts`; creating or renaming a model to such a slug → 400.
- Docs: developer-guide (intro hot reload, CLI table, db:switch, §4 models in files / names / WP endpoints), extension-api §3 table + new §3.2, CHANGELOG, master plan F10 ✅ / F12 🟡 (updated open list).

### Verified by
- New `tests/integration/model-files.test.ts` (5 tests: startup sync + CODE_OWNED + no change row on unchanged restart; WP list/single/headers/escaped title/401 private/admin read/core posts route/reserved slug 400; destructive change held back with warning then `models:sync --confirm` with backup; hot reload controller change, broken file keeps old router and logs, model field added without restart; `make:model --file`). Extended `db-switch.test.ts` (models with unique, decimal, boolean, belongsTo self + cross + a brand↔product cycle, manyToMany, a no-code route; all table counts compared after SQLite → server → SQLite, relation joins and FK list checked). All 6 fail on main's `src/`.
- db-switch round trip passed against throwaway PostgreSQL (55432) and MySQL (33307).
- `rm -rf packages/core/dist && npm run build`, lint 0 errors (8 old warnings), typecheck 0 errors, `npm test` 115 files passed, 2 skipped / 375 tests passed, 17 skipped.
- `CI_POSTGRES_URL=…/mf_ci_pg CI_MYSQL_URL=…/mf_ci_my DATABASE_SWITCH_MYSQL_URL=…/mf_ci_switch npm run ci:local` (fresh databases): all 9 steps PASS (lint, build, typecheck, test, coverage, create-mayo install, audit, postgres 3 files / 21 passed, mysql 5 files / 38 passed incl. the extended db-switch).

### Open
- Hot reload re-imports only the changed site files; helpers a controller imports stay cached until restart. Each reload keeps the old module instances in memory (dev only).
- Two new file models that point at each other cannot be created in one sync; a model file added before install is applied on the next start; moving a model to another file name is refused (old file counts as deleted).
- WP model ids are the model's string ids (not integers); records are read-only through `/wp-json`.
- F12 still open: computed fields, `publish` permission, full PG/MySQL backup.
## 2026-12-03 — branch `feat/table-a11y` (G4 Table block, C25/G16 automated accessibility + e2e)

### What was done
- **New packages (owner-approved):** `@tiptap/extension-table` 3.35.0 (exact, same as the installed `@tiptap/core`/`pm`; one package with `TableKit`, row/cell/header included) in `packages/core` dependencies; devDependencies `@playwright/test` ^1.65.2, `@axe-core/playwright` ^4.14.1, `axe-core` ^4.14.1. None have install scripts, so `allowScripts` is unchanged; browsers come from `npx playwright install chromium`.
- **G4 Table block:** editor (`TipTapEditor.tsx`) gets `TableKit` (not resizable), a `/Table` slash item and a "Table" toolbar button (3 x 3 with header row), and a "Table tools" toolbar shown only while the cursor is in a table (`useEditorState`): add row below, delete row, add column right, delete column, toggle header row, delete table. Tab moves between cells, so **Escape inside a table moves focus to the table tools** (keyboard way out). Editor table CSS in `styles/index.css` with the ink tokens.
- `block-validator.ts`: `table`/`tableRow`/`tableHeader`/`tableCell` only in that structure (table → rows → cells, cells only inside rows, no bare text in cells, table needs ≥1 row); table/row take no attributes; cells only `colspan`/`rowspan` (integers 1–20), `colwidth` (null or ≤20 integers 1–5000) and `align` (null/left/center/right, written by TipTap 3.35, ignored by the renderer).
- `tiptap-html.ts`: `renderTableHtml()` (first all-header row → `<thead>` with `scope="col"`, other header cells `scope="row"`, spans only when valid, all text escaped) used by `blocksToHtml` (WP API, WXR export, HTML-template themes); `tableHeaderSummary()`. `html-sanitizer.ts` (plugin `the_content`) now keeps table tags; `th`/`td` keep only `scope`, `colspan`, `rowspan`.
- Default theme `BlockRenderer.astro`: `<div class="ap-table-wrap" role="region" tabindex="0" aria-label="Table N: headers">` around the table, horizontal scroll + focus ring in `style.css`.
- Importer: Gutenberg `core/table` and classic-HTML `<table>` (also inside `<figure>`) → table node (`parseTableHtml`).
- **C25/G16:** `packages/core/playwright.config.ts` + `tests/e2e/` (`*.e2e.ts`, so vitest ignores them). `global-setup.ts` starts `dist/server/cli.js start` on a temp site folder and free port, installs via the setup API, creates a post (with table) and a page, opens registration, saves an admin session. `accessibility.e2e.ts`: axe with `wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa` on 7 public pages (home, post, page, search, 404, member login, sign-up) and 14 admin screens (login, dashboard, posts, media, settings, users, themes, plugins, menus, forms, models, routes, customise, editor with a table inserted); serious/critical fail, moderate/minor are warnings. `flows.e2e.ts`: login form; create + publish a post with the keyboard slash menu and table tools and see it on the site; media upload; Customise site colour → public HTML. `npm run test:e2e` (root and core), CI job `e2e` (ubuntu, `npx playwright install --with-deps chromium`, traces uploaded on failure), `CI_E2E=1` step in `scripts/ci-local.mjs`.
- **Violation found and fixed:** `label-content-name-mismatch` (serious, WCAG 2.5.3) on every admin screen: the sidebar brand button had `aria-label="<brand> dashboard"` while its visible text includes the initials badge. Now the name comes from the visible brand text plus a `sr-only` " dashboard"; the badge is `aria-hidden`. No other serious/critical/moderate/minor violations were reported on the 21 screens. No rules disabled.
- **Bug found by the e2e:** TipTap 3.35 table cells write an `align` attribute; the first validator rejected it, so saving a table from the editor failed. Fixed and covered by a unit test.
- G16 extras: `tests/integration/migration-keeps-data.test.ts` (for every SQLite migration N: migrate to N, insert a row in every table that accepts placeholder values (6–29 tables per step), migrate to latest, check every row is still there); HTTP session-expiry test in `session-cleanup.test.ts` (expired session → 401 on `/auth/me`, content write and settings PUT; log in again works).
- Docs: CONTRIBUTING (how to run e2e), CHANGELOG, master plan G4 ✅, C25 ✅, G16 🟡.

### Verified by
- `tests/unit/table-block.test.ts` (validator accept/reject incl. spans/colwidth/align/structure, HTML output, XSS escaped, Gutenberg/classic import, sanitizer) and the new case in `editor-blocks-validation.test.ts` (bad table 400, REST round trip identical, public page region + `<th scope="col">` + escaped script, WP API, WXR export). These fail without the change (`table` was an unknown block type).
- `npm run test:e2e`: 25 passed (21 axe pages + table editor, 4 flows). The first run failed 12 admin screens on the label-in-name violation and the publish flow on the `align` bug; both fixed.
- `rm -rf packages/core/dist && npm run build`, lint 0 errors (8 old warnings), typecheck 0 errors, `npm test` 115 files passed / 3 skipped, 393 tests passed / 18 skipped.
- `CI_E2E=1 CI_POSTGRES_URL=…/ta_ci_0312 npm run ci:local` (fresh database): all 9 steps PASS (lint, build, typecheck, test, coverage, create-mayo install, audit, e2e 25 passed, postgres 3 files / 21 passed); mysql skipped (no CI_MYSQL_URL).

### Open
- Lighthouse CI not added (G16 stays 🟡). The migration data test is SQLite only.
- Table cell `align` is accepted but not rendered; no merge/split cells or column resize UI.
- Uploading a corrupt image returns 500 (sharp error) instead of 400 (seen while writing the media flow; not fixed here).
- The axe scan covers what the page shows on load (plus the editor with a table); dialogs and menus opened later are not scanned.

## 2026-12-03 — branch `feat/ai-context` (AI2 accessibility audit, AI6 site context)

### What was done
- **AI2 `accessibility_audit`** (`services/ai/a11y-audit.ts`): WCAG 2.2 checks of published posts without a browser or new dependency. Walks the stored TipTap blocks (image/gallery alt, heading order and h1 in content, empty headings, link marks joined across bold/italic, button/hero labels, TipTap `table`/`embed` nodes, form blocks → form field labels) and the stored HTML of `rawHtml` blocks (regex scan: img alt, headings, links, buttons, tables without `<th>`, iframes/embeds without title, unlabelled fields). Site level: `primaryColor` contrast as the default theme uses it (`shared/contrast.ts`, button text, white text, colour as text, adjusted accent text, 3:1 borders) and `html-lang`. Output per post `{ id, title, postType, visibility, url, issues[{ rule, wcag, severity, detail, fix }] }` + totals, `page`/`limit` (≤100), max 2000 posts scanned. Visibility: editor-level (`canViewWholeSite`) sees all published posts incl. members-only; `posts:update` users (authors, contributors) only their own published posts; others 403; drafts never. MCP tool + `GET /api/v1/tools/accessibility-audit` (`requirePermission('posts:update')`).
- **AI6 context**: MCP tool/resource/prompt lists moved to `services/ai/mcp-catalog.ts`. `services/ai/site-context.ts` `buildSiteContext()` is the one builder for `mayo://context`, new `GET /api/v1/ai/context` (`routes/ai.ts`, editor-level, `?format=markdown`), new MCP prompt `mayo_system_prompt` (rules + context, editor-level) and `AGENTS.md`. Includes site info, content counts (no titles), post types + fields, Model Builder models + fields, taxonomies, menus, roles, active theme + templates + hierarchy, plugins (from manifests on disk + DB active flag) with declared permissions, developer routes (`listSiteRoutes()` in `site-app.ts`), F13 no-code routes (header values omitted), API URLs, MCP catalog, AI rules. No settings beyond title/tagline/colour/locales, no emails, no `.env`.
- **Breaking for `mayo://context` readers:** the old `routes` array and `site.activeTheme` are gone (now `api.*` and `theme.slug`).
- **`AGENTS.md`**: `mayo ai:context` writes it into the site folder (marker comment first line + context Markdown + "How to work on this site"). Refusal (error) when a file without the marker exists. Refresh: `refreshAgentsAfterChange()` middleware on `/api/v1/schema`, `/routes`, `/plugins`, `/themes` schedules a debounced rewrite after any successful non-GET request, only if the file exists and has the marker; CLI `make:model` (both kinds) refreshes too. `scanDirectoryForManifests` in `plugin-loader.ts` is now exported.
- Docs: extension-api §3 table + new §3.2 (MCP tools/resources/prompts, context, a11y rules), developer-guide §3 (`ai:context`, AGENTS.md), CHANGELOG, master plan AI2/AI6 ✅.

### Verified by
- New `tests/unit/a11y-audit.test.ts` (every rule, clean post, contrast/lang) and `tests/integration/ai-context.test.ts` (editor/contributor/subscriber/anonymous on MCP and REST, members-only included, drafts excluded, pagination; context equal over REST and MCP, no emails/draft titles/header values, model + post type + no-code route present, markdown, 403/401; `mayo_system_prompt` access; `ai:context` write, automatic refresh after an API change, hand-written file untouched, no recreation when absent). `mcp-permissions.test.ts` assertion updated for the new context shape.
- `rm -rf packages/core/dist && npm run build`, lint 0 errors (8 old warnings), typecheck 0, After rebasing on main (F13 complete): `npm test` 116 files passed, 3 skipped / 389 tests passed, 18 skipped. `CI_POSTGRES_URL=…/ai_ctx3 npm run ci:local` (fresh database): all 8 steps PASS (mysql skipped). One earlier ci:local run hit a timing flake in `plugin-live-reload.test.ts` (unrelated file watcher; 3/3 passes alone).

### Open
- Context Markdown lists tool names and descriptions, not JSON schemas/examples; no repo-versioned `system-prompt.md`; no evals (plan 4.6 acceptance).
- The a11y HTML scan is regex based (fine for editor/import markup, not for malformed nested HTML); `rawHtml` is sanitised at render time, so img/table/iframe issues there describe stored content that the default theme strips anyway.
- Plugin/theme changes made outside the API (files copied by hand) do not refresh AGENTS.md until the next API change or `ai:context`.
- Tests that restore `process.env.DATABASE_PATH = prev.db` when it was unset (e.g. `mcp-analysis.test.ts`) leave `packages/core/undefined*` SQLite files behind; the new `ai-context.test.ts` deletes the variable instead.
## 2026-12-03 — branch `feat/full-suite-dbs` (F11: full test suite on PostgreSQL, MySQL and MariaDB)

### What was done
- **Test harness:** `tests/setup/server-database.ts` (vitest `setupFiles`). With `DATABASE_CLIENT=postgres|mysql` and `DATABASE_URL`, every test file gets its own empty `fs_*` database next to `DATABASE_URL`'s, and every `createApp()` on a new site folder gets another one (a restart on the same folder keeps it); all are dropped after the file. On SQLite it does nothing. `tests/helpers/dialect.ts`: `testDialect`, `onSqlite`, `itSqliteOnly` / `describeSqliteOnly`, and `rawQuery()` (raw SQL on any engine). `model-builder` and `no-code-routes` now use the shared harness instead of creating their own database.
- **Scripts/CI:** `npm run test:postgres` / `npm run test:mysql` (`scripts/test-db.mjs`, sets `DATABASE_CLIENT`, the experimental flags, defaults `DATABASE_URL` to the CI service). CI `postgres` and `mysql` jobs run the whole suite; new `mariadb` job (service `mariadb:11.4`, `mariadb://` URL). `ci:local` postgres/mysql steps run the whole suite.
- **Product fixes (dialect bugs the suite found):**
  - PostgreSQL: `post_custom_fields` has an `id` primary key there (not on SQLite/MySQL) and services never set it → every post save with custom fields was a 500. `pg-schema.ts` now generates it (`$defaultFn(randomUUID)`).
  - PostgreSQL + MySQL/MariaDB: `wp_id` was never assigned on new users/posts/terms/media (the SQLite triggers of migration 0007 had no equivalent), so `/wp-json/wp/v2` returned 404 for new content and ids were not monotonic. New `pg-migrations/0003_wp_id_triggers.sql` (backfill + `BEFORE INSERT` trigger using `wp_id_sequences`, same rule as SQLite) and `mysql-migrations/0001_wp_id_auto_increment.sql` (backfill + `wp_id` `AUTO_INCREMENT`; no triggers because `CREATE TRIGGER` needs SUPER on MySQL with binary logging, checked on MySQL 8.0 with a non-root user). Lock file and journals updated.
- **Tests made engine-neutral** (they used better-sqlite3 handles or sync Drizzle `.get()/.run()`): background-jobs, scheduler-job-chain, session-cleanup, register-enumeration, security-hardening, setup-api (also clears `MAYO_EXPERIMENTAL_POSTGRES` because it tests the default), make-generators (site migration SQL valid on all engines, same-engine `db:switch` check per engine), site-dir (SQLite file checks only on SQLite), inkastra-parity (waits for the fire-and-forget `deleted_post` hook; on server databases the webhook listener before it awaits the DB).
- **Skipped on PostgreSQL/MySQL (SQLite-only, reason in the test):** db-backup-restore: 3 tests (backups are SQLite file copies); members-search-index: whole file, 2 tests (reads the FTS5 table directly).

### Verified by
- MariaDB 11.4.14 generic Linux tarball from archive.mariadb.org (sha256 checked against `sha256sums.txt`), datadir in the scratchpad, `mariadbd --no-defaults` on 127.0.0.1:33308.
- Full suite: SQLite (`npm test`), PostgreSQL 16 (`npm run test:postgres`), MySQL 8.0 and MariaDB 11.4 (`npm run test:mysql` with a `mariadb://` URL): MariaDB 422 passed / 14 skipped; PostgreSQL and MySQL green after the three timing fixes below.
- Three tests assumed SQLite's instant writes and were fixed to wait: `session-cleanup` (a missing `await`), `redirects` (hit counts are written in the background) and `webhooks` (the save_post delivery is queued in the background). The webhooks one failed 2 of 3 runs on MySQL before the fix and passed 5 of 5 after.

### Open
- MySQL/MariaDB full suite takes ~8–12 minutes (each install runs the MySQL baseline DDL, which is slow); PostgreSQL ~3 minutes.
- Backups/restore and the FTS5 index stay SQLite-only (no server-database backup service).
- Explicit `wp_id` values (WXR import, db:switch) do not advance `wp_id_sequences` on SQLite/PostgreSQL (same as before on SQLite); MySQL's AUTO_INCREMENT does advance.

## 2026-12-03 — branch `fix/small-issues`

### What was done
- Media: a file with a valid image signature but undecodable data (or over the 40 MP limit) made the upload return 500. The first conversion now turns a decode failure into `MediaError('INVALID_IMAGE', …, 400)`; nothing is stored before that point.
- Tests: 85 lines in 43 test files restored env vars with `process.env.X = prev`, which sets the string "undefined" when the variable was unset, so later tests created `packages/core/undefined` database files. They now `delete` the variable when it was unset.

### Verified by
- New test in `media-revisions.test.ts` failed with 500 before the fix, passes after. `npm run lint` (0 errors), `typecheck`, `npm test` 419 passed; after a full run no `packages/core/undefined*` file is created.

## 2026-12-03 — branch `feat/telemetry` (M8: opt-in anonymous install telemetry)

### What was done
- `services/system/telemetry.ts`: state in private `site_settings` keys (`telemetry_enabled`, `telemetry_install_id`, `telemetry_last_sent`, no migration). Opt-in creates a random UUID; opt-out deletes it; `resetId` replaces it. Payload `{ schema, installId, mayoVersion, nodeMajor, os, database, multiServer, counts{posts,users,plugins,models} (buckets 0/1-10/11-100/101-1000/1000+), themeType (default/astro/html), features{members (registration_open), multilingual (>1 locale), s3} }`.
- Sending: `maybeSendTelemetry()` runs in the job worker's hourly lease-holder chores (`runWorkerCycle`, prune branch), so only the leader sends. It records the attempt before the `POST` (5 s timeout, `credentials: 'omit'`, `redirect: 'error'`), so a failing endpoint waits a week; logs at debug only; never throws.
- Env: `MAYO_TELEMETRY` (`off`/`false`/`0` forces off), `MAYO_TELEMETRY_URL` (default `https://mayo.devyogesh.com/api/telemetry`, does not exist yet).
- API: `GET/PUT /api/v1/settings/telemetry` (`settings:manage`), both return state + the exact payload. Setup: `telemetry` boolean on `/setup/install` (default false), `telemetryAvailable` on `/setup/health`.
- Admin: Settings → Privacy tab (`components/TelemetryPanel.tsx`: toggle, reset id, last sent, "Show exactly what is sent"; forced-off note instead of the toggle). Setup wizard: unchecked checkbox on the Branding step, hidden when forced off.
- Docs: SECURITY.md "Telemetry", README limitations, `.env.example`, CHANGELOG, master plan M8 ✅.

### Verified by
- `tests/integration/telemetry.test.ts` (6 tests): buckets; setup opt-in → UUID, reset, opt-out deletes id and stops sending; 401/403 (editor)/400/200 on the API; payload keys exact and free of site title, emails, host, username, site path; weekly limit and no retry storm after a failure (mocked fetch, no network); worker does not send while another server holds the lease and sends once it holds it; `MAYO_TELEMETRY=off` hides the option and blocks enabling and sending.
- `rm -rf packages/core/dist && npm run build`, `npm run lint` (0 errors, 8 old warnings), `npm run typecheck` (0). Full suite / ci:local / database suites not run (owner asked for feature tests only).

### Open
- The receiving endpoint on mayo.devyogesh.com does not exist yet (sends fail silently at debug level).
- The admin Privacy tab is always shown; when forced off it shows a note instead of the toggle.
- Not checked in a browser (UI not screenshot-tested; no e2e axe run).
## 2026-12-03 — branch `feat/ai-safety` (AI1 tool registry, AI5 injection defences, AI3 proposals, AI4 policy/audit/undo)

### What was done
- **AI1** `services/ai/tool-registry.ts` (types, `prepareTool`, `describeTool`, `userHas`, `canViewWholeSiteUser`) and `services/ai/builtin-tools.ts` (the 11 existing MCP tools moved over with the same checks and messages, plus new write tools `update_site_settings` and `create_model`). Write tools also define `check` / `snapshot` / `preview` / `restore` for proposals and undo. `MCP_TOOLS` is now derived from the registry (existing tools keep their hand-written JSON schemas). REST `GET /api/v1/ai/tools`, `POST /api/v1/ai/tools/:name`; CLI `mayo ai:tool [<name> --json … --user … --ai]`; the admin lists the registry on Admin → AI Policy & Log.
- **AI5** `services/ai/untrusted.ts`: `neutralize` / `neutralizeDeep` (chat tokens, role tags, `[INST]`, `<<SYS>>`, `system:` prefixes, "ignore previous instructions", our own `<untrusted-data>` delimiter → `[removed]`), size caps, `quoteUntrusted`, `toolResultText` (200k cap). The site context neutralises and caps every string (500 chars); `mayo_system_prompt` puts rules first and the context in one `<untrusted-data>` block; `site_content_brief` quotes the topic. MCP results of content tools get a second "untrusted data" text item; REST adds `meta.untrustedContent`. Stored content is never changed. AI rules updated (proposals, act only on the human's request). Fixed: context read `tagline` instead of `site_tagline`.
- **AI3** `services/ai/proposals.ts`: tables `mayo_ai_proposals`, `mayo_ai_settings`, `mayo_ai_audit` created on first use with portable SQL via `sqlFor`. AI clients = MCP, `X-Mayo-AI: 1`, application passwords whose name starts with "AI", `ai:tool --ai` (`UserSession.aiClient`, set in `middleware/auth.ts`; AI-flagged callers get 403 `AI_WRITE_REFUSED` on any other write endpoint). Approve: claim (no double apply), approver re-check (`deny` + `check`), stale check by state hash, full `createSiteBackup` for `backup: 'full'` tools (create_model), record snapshot otherwise (documented in the module and extension-api §3.4), apply in `execTransaction` (create_model outside, it has its own DDL transaction). Admin → AI Proposals (`/admin/ai/proposals`).
- **AI4** `services/ai/ai-gateway.ts` `invokeTool` (used by MCP, REST, CLI): policy off/read/proposals/direct (default proposals; role can only be stricter; `direct` runs `lowRisk` tools = create_post/update_post), audit of every AI call and every review, `GET /api/v1/ai/audit` with filters, undo (`POST /api/v1/ai/proposals/:id/undo`) only when the target's hash still equals the post-apply hash. Admin → AI Policy & Log (`/admin/ai/settings`).
- Existing MCP write tests (`mcp-permissions`, `security-and-emdash`) now set the AI policy to `direct` first, since MCP writes are proposals by default.
- Docs: extension-api §3 table + new §3.4, developer-guide CLI table, CHANGELOG, master plan AI1/AI3/AI4/AI5 ✅.

### Verified by
- New `tests/integration/ai-tools.test.ts` (REST/MCP listing equal, REST call, 400/403/404, CLI), `ai-injection.test.ts` (helpers; payloads in post title/body/excerpt, tagline, model and field labels, a comment: tools return them unchanged as data with the notice, nothing gets published, context/system prompt/brief neutralise and quote them, stored values unchanged), `ai-proposals.test.ts` (proposal via MCP/header/AI password/CLI, nothing written, permission check before storing, own-only listing, approve/reject/double approve, stale, approver re-check, backup file for create_model, undo + refused undo + undo of created post/model, policy modes per site/role, audit filters).
- `rm -rf packages/core/dist && npm run build`, `npm run lint` (0 errors, 8 old warnings), `npm run typecheck` (0 errors). The 7 AI/MCP files: 39 tests passed. `ai-proposals.test.ts` also passed on PostgreSQL (fresh `ai_safety_pg` on :55432) and MySQL (fresh `ai_safety_my` on :33307). Full suite, ci:local and e2e not run (owner's instruction).

### Open
- Tools cover posts, site title/tagline/footer and model creation; no tools yet for menus, routes, model updates, taxonomies or media writes (each needs check/snapshot/preview/restore).
- No AI tool to read a proposal's status (AIs can use `GET /api/v1/ai/proposals/:id` over REST with their app password).
- An approved proposal runs as the approver (e.g. a created post's author is the approver, not the AI's user).
- AI detection depends on the channel (MCP), the header or the app password name; an AI using a normal app password over REST is treated as a human.
- Output schemas are documentation (JSON Schema in the listing); results are not validated against them at runtime.
- No rate limit specific to AI tool calls; no admin e2e/axe test of the two new screens.
- `main` gained the telemetry PR after this branch was created; merge main before the PR.
## 2026-12-03 — branch `feat/premium-themes` (M4: first-party premium themes)

### What was done
- **`premium-themes/`** (top level, commercial licence `premium-themes/LICENSE-COMMERCIAL` placeholder, not MIT, not in the npm package; root README and AGENTS.md say so): three Astro themes, each with `theme.json` (version, `license: commercial`, price placeholder), README (features, customising, licence note) and Playwright screenshots (`screenshots/home.png`, `home-dark.png`, `post.png`, `mobile.png`).
  - **Studio** (agency/portfolio): print-style hero, About from page `home`, services / case studies / testimonials from Model Builder models `service` / `project` / `testimonial` (case studies fall back to posts in category `work`, then latest posts), contact band from page `contact` (form block), case-study post layout.
  - **Journal** (magazine/blog): nameplate masthead, lead story + latest rail, the three biggest categories as sections, article with drop cap, reading time, author box, tags, related stories, newsletter (form `newsletter`) or membership CTA.
  - **Launch** (product/SaaS landing, chosen over a docs theme: wider buyer base, and docs needs nested page trees Mayo does not have): hero with CSS product window, features (`feature` model), overview (page `home`), pricing tables (`plan` model, "Most popular"), FAQ (`faq` model, `<details>`), changelog, CTA.
- **`premium-themes/_shared`**, copied in at pack time: `Blocks.astro` (every core block incl. Table, Columns, Button, Form, Gallery, Hero, Callout, rawHtml), `Document.astro` (MayoHead/MayoFooter, `body:start` slot, brand tokens via `ensureContrast` for light and dark backgrounds, skip link), its own `pages/[...slug].astro` router (template hierarchy, viewer cookie, `private, no-store` for members pages, preview headers, hreflang, `mayoLang`), Nav (mobile disclosure), Comments, MembersLock, SearchForm, Pagination, ThemeToggle, `kit.css`, `kit.js` (the only JS: saved dark-mode choice, menu toggle, form/comment submit; static file, no inline scripts).
- **`npm run themes:pack [-- <slug>…] [--key <pem>]`** (`scripts/themes-pack.mjs`): stages theme + shared kit, runs `mayo theme:build`, writes `premium-themes/dist/<slug>-<version>.zip` (git-ignored), prints sha256 and, with `--key`, the `marketplace:sign` signature.
- **Theme API additions** (docs/extension-api §2.4): `getTerms`, `getAlternates`, `ThemePost.blocks` / `featuredImageUrl`, re-exported block-render/contrast/font helpers (`renderContent()` strips images, forms and galleries, so themes need these). The generated Astro router now sets `mayoLang`, hreflang alternates, `Link` and `Content-Language`.

### Verified by
- `packages/core/tests/e2e/premium-themes.e2e.ts` (run alone: `npx playwright test premium-themes` in packages/core, 24 passed): packs all themes (asserts sha256 output), seeds content (posts with images and categories, members-only post, page with every core block, form, menus, models), uploads + activates each ZIP through the theme API, then per theme: home/post/page/search 200 and 404 → 404, banner/main/footer, one h1, skip link, no inline scripts, axe WCAG 2.2 AA (serious/critical fail) in light mode and dark mode, no horizontal scroll at 320 px, members post locked for visitors and readable for a signed-in user. `MAYO_THEME_SCREENSHOTS=1` regenerates the screenshots.
- `npm run themes:pack -- studio --key <pem>`: signature verified against the `marketplace:keygen` public key with node:crypto.
- `rm -rf packages/core/dist && npm run build`, `npm run lint` (0 errors, 8 old warnings), `npm run typecheck` (0). Full suite, ci:local and database suites were NOT run (owner asked for theme tests only).

### Open
- **astro-ssr themes need `mayocms` resolvable from the site folder** (`<site>/node_modules/mayocms`). True for create-mayo installs and `<repo>/site`, not for a `MAYO_SITE_DIR` elsewhere (e.g. the e2e temp site: the test adds the symlink). Without it every page is a bare 500 with nothing logged (the theme build uses `logLevel: 'silent'`, also at runtime).
- **Re-uploading an astro-ssr theme with the same slug keeps serving the old code** until restart (ESM import cache on the same `entry.mjs` path).
- **The generated Astro router bundles the default theme's templates as fallbacks, so the default theme's global CSS (`*{margin:0;padding:0}`, body background) is loaded on every page of every generated-router theme.** The premium themes ship their own router to avoid it; the starter theme is affected.
- Price is a placeholder, LICENSE-COMMERCIAL is a placeholder for the owner/lawyer. Marketplace listing (M3) not done. No RTL styling; Journal author box has only the author's name (no bio/avatar in the theme API).

## 2026-12-03 — branch `feat/ai-assistant` (AI7 admin AI assistant + `mayo ai`, bring your own key)

### What was done
- `services/ai/secret-box.ts`: AES-256-GCM (`v1:iv:tag:data`, base64url), key = HKDF-SHA256 of `MAYO_SECRET_KEY` (≥ 32 chars, read from the site `.env`; not in `EnvSchema` on purpose, because `ConfigError` prints bad values). Missing/short secret → 503 `SECRET_KEY_MISSING` with instructions, never echoing the value. No existing server secret was available to reuse.
- `services/ai/assistant-config.ts`: settings in `mayo_ai_settings` (`name = 'assistant'`): provider `openai` (any OpenAI-compatible chat completions, configurable base URL, key optional for local servers) or `anthropic` (Messages API), model, limits, encrypted key + last 4. `GET/PUT /api/v1/ai/assistant/settings` (`settings:manage`). Startup (`app.ts`) logs an error when a key is stored but `MAYO_SECRET_KEY` is missing.
- `services/ai/assistant.ts` `runAssistant`: editor-level only, policy `off` refuses, per-user rate limit through shared state (`rl:ai-assistant`), system = assistant rules + `mayo_system_prompt`, tools = registry (read tools only under `read`), plain `fetch` with `AbortSignal.timeout`, server-side loop via `invokeTool` (`ai: true`, `via: 'assistant'`), tool results with the untrusted notice, stop at `maxSteps`, provider errors 502 with the key masked, timeout 504. `setAssistantFetchForTests` swaps the HTTP call. `POST /api/v1/ai/assistant/chat`; AI-flagged callers are refused by the existing `AI_WRITE_REFUSED` guard.
- CLI `mayo ai "<prompt>" [--user] [--json]` (shares the user lookup with `ai:tool`).
- Admin: `/admin/ai/assistant` (AiAssistantView: chat log `role="log"`, loading state, tools used, proposal links; nav for `posts:publish`) and an Assistant card in AI Policy & Log (write-only key field, remove option, limits, MAYO_SECRET_KEY warning); audit filter gains `assistant`.
- Docs: extension-api §3 table + §3.5, developer-guide CLI table, SECURITY.md "AI assistant keys", `.env.example` `MAYO_SECRET_KEY`, CHANGELOG, master plan AI7 ✅.

### Verified by
- New `tests/integration/ai-assistant.test.ts` (no network, fetch mocked): secret box round trip/fresh IV/tamper/wrong secret/missing and short secret; settings permissions, URL validation, key never in API responses, DB row, context, AGENTS.md or logs (pino at trace captured); 503 without the secret; OpenAI-format and Anthropic-format tool call → result → answer round trips (URLs, auth headers, system prompt, tools, tool result shape and notice); default policy makes a proposal and writes nothing; read-only policy hides and refuses write tools, `off` refuses chat; injected post content that makes the model try to publish only yields a proposal; step limit, provider 401 with the key masked, per-user rate limit 429; contributor 403, anonymous 401, empty messages 400, AI app password refused; CLI text and `--json`, contributor refused. 9 tests pass.
- `rm -rf packages/core/dist && npm run build`, `npm run lint` (0 errors, 8 old warnings), `npm run typecheck` (0). `ai-tools` and `ai-proposals` tests still pass. Full suite not run (owner's instruction).

### Open
- No streaming; one request per turn. History lives in the browser only (lost on reload).
- The two admin screens were not opened in a browser or scanned with axe.
- The startup warning for a stored key without `MAYO_SECRET_KEY` has no automated test.
- No key rotation command (changing `MAYO_SECRET_KEY` means entering the API key again). No per-site cost/token accounting.
- Chat is limited to editor level (`canViewWholeSite`) instead of a new `ai:use` permission (would need a seeded permission).

## 2026-12-03 — branch `feat/theme-mac` (free theme MAC)

### What was done
- **`packages/core/themes/mac`**: free source Astro theme ported from the MIT "MAC" template (Hummingbird UI, design Shahab Aslam Paracha). Reuses the template's compiled CSS (`public/mac/template.css`, its `/mac/...` URLs match the theme's public folder, so no rewrite needed), images, Unsplash photos (resized WebP from its build) and icons; no npm dependency, no Tailwind. Own router (`pages/[...slug].astro`, adapted from the premium kit, so no default-theme CSS), templates `index` / `single` / `page` / `404`, block renderer, comments and members lock adapted from `premium-themes/_shared` (now MIT inside this theme: owner's call), `mac.js` (static, no inline scripts). README has the content mapping and credits; `LICENSE-MAC` keeps the original notice.
- **Bundled free themes**: `listInstalledThemes` now also lists every `PACKAGE_DIR/themes/<slug>` (except `default`) with a valid `theme.json` as `bundled: true` (a site theme with the same slug wins); `deleteTheme` refuses them; Admin → Themes hides Delete for them. `themes/mac` added to `packages/core/package.json` `files`. Activation builds it like any source Astro theme into `<site>/.mayo/theme-builds`.
- Test `packages/core/tests/e2e/theme-mac.e2e.ts`: listed as bundled, activates, home/post/page 200 and 404 → 404 with one h1, the template CSS and no inline scripts.

### Verified by
- `rm -rf packages/core/dist && npm run build`, `npx playwright test theme-mac` (4 passed), `npm run lint` (0 errors, 8 old warnings), `npm run typecheck` (0 errors). Nothing else run (owner's instruction).

### Open (scope cut by the owner for a fast test build)
- No dark mode, no case-study filter/drag JS (filter buttons stay hidden; the row scrolls natively), no video modal (the play button links out to YouTube: CSP has no third-party frame-src), no search/archive/category templates (they fall back to the landing template), no screenshots, no axe / 320 px tests. Not checked visually in a browser.
- Same limitation as all built Astro themes: needs `mayocms` resolvable from the site folder (`<site>/node_modules/mayocms`).
- Plus Jakarta Sans is not bundled (the template used Google Fonts); MAC falls back to the system font.

## 2026-12-03 — branch `feat/marketplace-themes` (CI fix, marketplace error, beta notices, docs site)

### What was done
- **CI:** `.github/workflows/ci.yml` had lost the `audit:` job name (its `runs-on`/`steps` were duplicated into `e2e`), so GitHub rejected the workflow and every run on `main` failed in 0 s. Restored the job name.
- **Marketplace 500:** `fetchMarketplaceCatalog` let a network/DNS error or a non-JSON body escape as a generic 500 (seen in Admin → Marketplace when the catalog host is unreachable). Now 502 `MARKETPLACE_UNAVAILABLE` / `INVALID_CATALOG`; package downloads give `DOWNLOAD_FAILED`. Test: `tests/unit/marketplace-offline.test.ts`.
- **Beta notices:** README warning + limitations, docs site banner on every page, homepage banner.
- **Docs site** `docs/site/` (Starlight, own package, not a workspace; dependencies approved by the owner) and a static homepage `docs/site/homepage/`. Live: https://mayo.devyogesh.com (homepage) and https://mayo.devyogesh.com/docs/ (Hostinger, `~/domains/devyogesh.com/public_html/mayo/`, SSH port 65002). To update: `cd docs/site && npm install && npm run build`, upload `dist/*` to `mayo/docs/` and `homepage/*` to `mayo/`.
- **Next tasks** rewritten with the owner's new requests (themes gaps, file editor, visual editor, free theme collection, marketplace).

### Verified
- Docs build: 28 pages, no broken internal links; live pages return 200 with the beta banner.
- **Not verified locally:** Vitest on the owner's PC fails every test file with "Vitest failed to find the current suite" (setup file `afterAll`), also for unchanged tests, so the new test could not be run here. CI is the check (Next tasks A1/A2).

### Open
- See Next tasks A–D.

## 2026-12-03 — branch `feat/marketplace-themes` (theme file editor, DB test fix)

### What was done
- **Theme file editor** (Next tasks 9, basic): `services/themes/theme-file-editor.ts`, routes in `routes/themes.ts` (`GET/PUT /api/v1/themes/:slug/files…`, super-admin only), `admin/views/ThemeFileEditor.tsx` and an **Edit files** button in Admin → Themes for super-admins. Backups in `data/theme-edits/<slug>/`, security scan on every save, theme.json validation, rebuild of an active Astro theme with rollback on failure, `MAYO_DISABLE_FILE_EDIT=1` off switch. Docs: extension-api.md §2.6, docs site Themes page, `.env.example`.
- **CI on PostgreSQL/MySQL/MariaDB** failed only in `telemetry.test.ts`, which expected `database: 'sqlite'`; it now expects the active engine.
- Licence notes for HTML Codex and ThemeWagon added to Next tasks 13.

### Verified
- `npm run typecheck` clean, `npm run lint` 0 errors, `npm run build` OK. Tests: CI (local Vitest is broken on the owner's PC, Next tasks A2). New test file: `tests/integration/theme-file-editor.test.ts` (listing/reading, save + backup, super-admin only, path escapes incl. absolute and drive-letter paths, scanner rollback, theme.json rules, off switch).

### Open
- Syntax highlighting for the editor; the visual theme editor (task 10).

### Later the same day (commits with [skip ci], CI to run once at the end)
- Only `default` ships in the core package; MAC moved to `free-themes/mac`, published as a **source** ZIP in the marketplace catalog (https://mayo.devyogesh.com/api/marketplace/catalog.json, source in `docs/site/marketplace/catalog.json`), so an installed MAC is editable. `theme-mac.e2e.ts` installs it from the folder.
- Editor: Astro themes are marked `needsBuild` on save and built once with the Build button (no rebuild per save); older versions list + restore (`/files/backups`, `/files/restore`).
- Upload: HTML theme without `index.html` refused; `warnings` when a theme lacks `{{content}}`/`{{navigation}}`/`post.html` or Astro single/page templates; shown in Admin → Themes.
- Beta notice in the admin dashboard (dismissible) and the setup wizard.

- Themes screen: active theme listed first; "Are you sure?" before activating and deleting; icon buttons Edit files / Duplicate / Download / Delete; one "Download starter theme" (Astro); security warnings expand to show file and reason (e.g. MAC `public/mac/mac.js` uses browser `fetch` to post forms to the site's own API: harmless).
- Duplicate (`theme-duplicate.ts`) and Download (`theme-download.ts`) APIs with tests.
- Marketplace: catalog items have `price` (default free), `tags`, `screenshotUrl`; Free badge in Admin → Marketplace. Published 5 free source themes (MAC, Business, Landing, Magazine, Portfolio; the last four from the owner's `mayo-themes` folder, at the owner's request). Studio, Journal and Launch (`premium-themes/`, commercial licence) are not in the catalog: ask the owner.
- Open: theme screenshots for the catalog (none exist for Business/Landing/Magazine/Portfolio).
- Mayo Default: Edit offers to make an editable copy; Duplicate creates an editable Astro theme from the starter (Default uses Mayo internals; exact copy = Next tasks 16). Duplicating Default needs plugins:manage like other Astro themes.
- **No browser popups in the admin:** new `src/admin/components/Dialog.tsx` (`confirmDialog`, `promptDialog`, `formDialog`, `alertDialog`; promise-based, one `<DialogHost />` in `main.tsx`, admin colour on the main button, red for destructive actions, Esc/backdrop cancel, focus moved in and restored, `role="dialog"`/`alertdialog`, labelled fields, inline validation). Replaced all 28 `window.confirm`/`window.prompt` calls (themes, theme editor, media, roles, forms, models, redirects, routes, post types/fields, backups restore, webhooks, AI proposals, and the post editor: columns, button, hero and link now use one form dialog each; the form block picks from the site's forms). ESLint now errors on `window.confirm/prompt/alert` and the globals in `src/admin/**` (`eslint.config.mjs`).
- **F24 decided (owner): review + sign every official marketplace package.** Built-in public key `mayo-2026` (applies only to `OFFICIAL_MARKETPLACE_URL`; custom catalogs use `MAYO_MARKETPLACE_KEYS` only); private key stored offline by the owner (never in the repo). The 5 free themes are signed; catalog republished; install on the preview site verified `signedBy: mayo-2026`. Checklist: `docs/marketplace-review.md`. Test: `tests/unit/marketplace-official-key.test.ts`.
- **Visual editor phase 1 (owner approved GrapesJS 0.23.9, BSD-3):** `design` block (`admin/editor/DesignEditor.tsx`, lazy-loaded chunk ~290 KB gzip, only when opened; Design toolbar button and `/design`; ready blocks: section, columns, spacer, hero, features, CTA, testimonial, heading, text, image (media library assets), button, list). Server: `services/content/design-sanitizer.ts` (HTML allowlist + CSS sanitiser, scoped to `.mayo-design-<id>`), validator limits (html 500k, css 200k, project 2 MB), rendered in the default theme, HTML template themes (`blocksToHtml`) and Astro themes (`post.html`/`renderContent`, `renderDesignBlock` export). GrapesJS has no eval/new Function, so CSP `script-src 'self'` is unchanged. Tests: `tests/unit/design-sanitizer.test.ts` (XSS/CSS attack cases checked with Node against the build; Vitest still broken locally). **Not checked in a browser** (Chrome extension not connected): the owner should try Design in the post editor.
- **Visual editor phase 2: HTML template themes.** Admin → Themes → Visual edit (palette icon, super-admins, `template` themes): `admin/editor/ThemeVisualEditor.tsx` + `admin/editor/theme-html.ts` (keeps doctype/head/body tag and body scripts out of the editor, `{{content}}`/`{{navigation}}` as locked `mayo-placeholder` components, round-trip back to placeholders, adds one `<link>` to `/theme-assets/visual-editor.css`). The theme's linked CSS is injected into the canvas for an accurate preview. Saves go through the file editor API (backup, scan). Test: `tests/unit/theme-html-visual.test.ts` (checked with Node). Not checked in a browser (Chrome extension not connected). Phase 3 (Astro: theme-declared sections) is still open.
- Visual editor moved out of the post editor (owner feedback: it was hidden behind the Publishing panel): **Visual editor** button in the page/post top bar → confirm dialog → page saved → `/admin/visual/<type>/<id>` opens full screen in a new tab (`views/VisualDesignPage.tsx`, no admin layout); Save design PATCHes `contentBlocks` (first design block, or appended) and notifies the editor tab via `BroadcastChannel('mayo-visual-design')`, which reloads. Design toolbar button and `/design` removed from TipTap.
- **Visual editor phase 3 (Elementor-style Theme Builder), 2026-12-04:** `services/content/design-layout.ts` (templates per post type in `site_settings` `design_template:<type>`; own full-layout `design` block per post overrides; widget markers filled server-side with escaped values; `resolveDesignLayout`), `routes/design.ts` (`/api/v1/design/templates[/:type]`, `/api/v1/design/preview/:type`), default theme Single/Page templates take a `design` prop (design before/after around the normal BlockRenderer, so content renders exactly as before), HTML template themes (`theme-service` postArticleHtml), theme API (`getPost` → `designLayout` + html; new `getDesignLayout(post)`), MAC and the starter Astro theme use it. Admin: Theme Builder screen (`/admin/theme-builder`), visual editor tab `/admin/visual/<type>/<id|template>` with "Design for: All … (template) / Only this …", "Use for all …" switch, "Use the template again", site stylesheets in the canvas, live widget previews, 40 Elementor-like elements in Layout/Basic/Sections/Post/Site categories, desktop/tablet/mobile. `details`/`summary` allowed in designs. Verified on the preview site with curl (template applied with real title/content, script stripped, CSS scoped, own design overrides, off switch). Test: `tests/integration/design-layout.test.ts`. Not clicked through in a browser.
- **Theme Builder: header, footer, blog archive** (`_header`, `_footer`, `_archive` keys; `resolveDesignPart`, `resolveArchiveLayout`; widgets `archive-title`, `posts-grid`; theme API `getDesignPart()`, `getArchiveLayout()`; default theme ThemeLayout + ArchiveTemplate use them). Verified live with curl; test added to `design-layout.test.ts`. MAC and the premium themes do not yet call getDesignPart/getArchiveLayout (open).
- Antigravity: building 3 free plugins (mayo-seo, mayo-social-share, mayo-related-posts) in worktree a separate local worktree, branch `feat/free-plugins` (task: `AG_TASK.md` there).
- **Form widget** in the visual editor (Basic → Form; "Form" setting lists Admin → Forms): `formHtml()` renders a no-JavaScript form (POST to `/api/v1/forms/:id/submit`, honeypot); the form-builder submit route now answers classic browser form posts with a small "Thank you" / error page (same-site back link, no open redirect) and keeps JSON for script requests. Verified live (footer design with the contact form, real submission → Thank you page).
- **Free plugins (built by Claude; Antigravity could not run unattended: every command needs a click in its UI, and approving another agent's prompts is not allowed):** `free-plugins/mayo-seo`, `mayo-social-share`, `mayo-related-posts` (MIT, sandboxed, settings forms). Core additions for them: slot context `url` (SITE_URL + path) and `ctx.posts.list({ type, limit })` newest first with `type`, `excerpt`, `publishedAt` (`plugin-loader.ts`, types in `plugin-api.ts`). Verified live: SEO metas incl. rejected invalid fb:app_id and noindex on /search, share links (fixed a double-escaped `&`), related posts ranking; signed with `mayo-2026` and published in the marketplace catalog; marketplace install verified `signedBy: mayo-2026`. Test: `tests/integration/free-plugins.test.ts`. Docs: docs site "Free plugins" group, README.
- Sanitizer note (open): `sanitizePluginHtml` escapes `&` in attribute values without decoding existing entities first, so `&amp;` in a plugin/content href becomes `&amp;amp;`. Plugins should emit raw percent-encoded URLs; a fix in the sanitizer (decode then escape) is a small follow-up.
- **Premium themes:** Studio, Journal and Launch now support the Theme Builder (own/template layouts in single + page, designed header/footer in Base; comments kept under designed posts). Two new premium themes on the shared kit: **Bistro** (restaurant/café: priced menu from a `menu_item` model grouped by category, story, reviews, journal, visit & reservations; warm serif design) and **Practice** (law/clinic/consulting: services, about, team `team_member`, client quotes, FAQ from a `faq` model with `<details>`, insights, appointments; navy/teal). Both build with `npm run themes:pack`, screenshots taken with Playwright (Chrome channel) on the preview site. All five premium themes are listed in the marketplace as paid ("Coming soon"); the server refuses to install paid items (`PAID_ITEM`, 402) until licence keys exist.

### 2026-12-04 night summary (owner asleep; decisions taken on the owner's behalf)
- Visual editor is now Elementor-style: full-screen tab, Theme Builder (post/page/custom type templates, header, footer, blog archive), per-post "own design", 45 elements incl. live widgets (post title/content/image/meta/terms, site logo/menu/title, recent posts, archive title, posts grid, forms), real content and site CSS in the canvas, desktop/tablet/mobile. Works in the default theme, HTML themes, MAC, the starter and all premium themes.
- Free plugins: Mayo SEO, Social Share, Related Posts (signed, marketplace). Premium themes: Bistro and Practice added; all 5 premium listed as paid (install refused until licences exist).
- Security fixes found in review: preview API draft leak (fixed + test); `&amp;amp;` double-escaping of links in the content sanitizer (fixed + test).
- Antigravity could not be used unattended (every action needs a click in its UI); all work above was done directly.
- CI: everything since commit 63f0844 was pushed with `[skip ci]`; this commit runs the full CI once. Local Vitest is still broken on the owner's PC.
- Open: browser click-through of the visual editor (Chrome extension not connected), MAC/premium themes' archive pages do not use `getArchiveLayout` yet, licence keys + payments for paid items, Practice/Bistro demo content (models menu_item/team_member/faq) for nicer screenshots.

## 2026-12-04 — branch `docs/wordpress-parity-plan`
- Wrote `docs/planning/implementation/wordpress-parity-plan.md` (owner request: WordPress plugin parity, plugin-defined hooks, Membership/Shop/LMS plugins, porting WordPress plugins). Plan only; nothing built. Next: P0 tasks.

## 2026-12-04 — branch `feat/hooks-v2` (Plugin Platform v2, P1-1)
- **Hooks v2:** priorities (`{ priority }`, -1000..1000, default 10), `off()`, plugin-defined actions/filters (`ctx.hooks.emit`, `ctx.filters.apply`) restricted to the plugin's own `<slug>/<name>` hooks declared in `plugin.json` `provides`; listeners need `hooks:<slug>/<name>` (permission validator and plain-English consent text updated); 64 KB payload cap; 32 in-flight hook calls per plugin. Types in `mayocms/plugin`. Docs: extension-api §1.4a.
- **Bug fixed:** registering the same hook twice in one plugin ran every handler twice (one host bridge per `on()` call that ran all handlers). Now one bridge per (hook, priority).
- Verified live on the preview site with three plugins (shop/lms/nosy): priority order, filter chain (100+1)*2=202, off(), once-each, spoofing and undeclared hooks refused, missing permission refused. Tests: `tests/integration/plugin-hooks-v2.test.ts`, `tests/unit/plugin-permissions-hooks-v2.test.ts`.
- Local Vitest on the owner's PC fails at random ("failed to find the current suite"), even for unit files; CI is the test run.

## 2026-12-04 — security review of the core (branch `feat/hooks-v2`)
Independent review by the Antigravity CLI (`agy -p … --mode plan --sandbox`, read-only) plus own checks; every finding verified against the code (and live where possible) before fixing. Fixed, each with a test:
1. **Plugin sandbox escape** (high, confirmed live with a probe plugin): objects handed into the `vm` belong to the runner realm, so `x.constructor.constructor('return process')()` reached the runner's `process`. Fix: plugin processes run with `--disallow-code-generation-from-strings`; runner in strict mode. Probe now blocked; SEO/Share/Related plugins still work.
2. **Admin → server code via theme upload** (high): the `plugins:manage` check ran after the ZIP replaced `themes/<slug>`; overwriting the active Astro theme could not be rolled back. Fix: `installThemeFromZip(…, { allowServerCode })` refuses Astro themes before extraction.
3. **Design CSS `<style>` breakout** (high): single-pass stripping and a loose `@media` header check. Fix: no `<` and no `\` survive in design CSS at all; `@media/@supports/@container` headers limited to condition characters.
4. **Drafts by id** (high): `GET /api/v1/content/:type/:id` and `/translations` let authors/contributors read anyone's unpublished posts. Fix: editors+ or own posts only.
5. **Form submissions and comments** (high): subscribers (self-registration) could download form submissions (PII); authors/contributors could list/moderate all comments. Fix: `requireEditorLevel()` for submissions/CSV and comment list/moderation; form list needs `posts:create`; public form endpoint hides `notifyEmail`.
6. **2FA brute force** (medium): a correct password reset the login rate limit before the TOTP step. Fix: counters reset only after the full login; max 10 code tickets per account per 15 min.
7. **URL schemes** (medium/low): image/gallery URLs and custom menu links limited to http(s)/mailto/tel/#/site paths.
8. **Export secrets** (low): `/tools/export` no longer includes `preview_secret`, plugin options/storage or key/token/password settings.
9. **SSRF**: IPv6 now public only for global unicast (blocks `::127.0.0.1`, NAT64, 6to4, Teredo); marketplace download hosts must resolve to public addresses.
Also: theme duplicate never copies symlinks; session cookies `Secure` on HTTPS requests/https sites even without `NODE_ENV=production`.
**Open:** DNS-rebinding pinning for plugin `http.fetch` is **fixed** (`plugin-http.ts` `safePluginFetch` now uses `https.request` with a custom `lookup` returning the pre-validated IP + family, keeping TLS SNI `servername` and `Host` header; webhooks in `webhook-service.ts` and marketplace downloads in `marketplace-service.ts` still perform a separate DNS check before `fetch()`); `/wp-json/wp/v2/*?context=edit` returns raw blocks of others' published posts (no new exposure: any signed-in user can read members-only posts); local Vitest still fails at random on the owner's PC (two unit tests reported failing in three runs but could not be named locally; CI will show them).

## 2026-12-04 — plugin route auth + admin menus/pages (branch `feat/hooks-v2`, P1-3 part 1)
- **Plugin REST route auth:** `router.get(path, handler, { auth })` with `'public'` (default), `'user'` or a permission; core checks it before plugin code runs (401/403); invalid values stop activation. Handlers get `req.user` (`id, username, displayName, roleId, permissions`, never tokens/cookies/hash). Files: `security-scanner.ts` (mount_router), `plugin-runner.cjs`, `plugin-api.ts`. Test: `tests/integration/plugin-route-auth.test.ts`.
- **Declarative admin menus/pages:** manifest `admin.menu` / `admin.pages` (schema + visibility filter in `services/plugins/plugin-admin-pages.ts`), `GET /api/v1/plugins/admin-pages` (only what the user may open), admin sidebar sections and `/admin/p/<slug>/<page>` rendered by `src/admin/views/PluginPageView.tsx` (`markdown`, `notice`, `stats`, `table` with row actions + Mayo confirm dialog, `form`). Data only from `rest:/…` on the plugin's own API (other hosts/APIs, `..`, `//`, query strings rejected). Docs: `extension-api.md` §1.4 (route protection) and §1.9. Test: `tests/unit/plugin-admin-pages.test.ts`.
- **Verified:** typecheck (server + admin), lint 0 errors; route auth and schema assertions run with node against `dist` (local Vitest still hits "failed to find the current suite"); live on the preview site (port 4700) with a demo "Demo Tickets" plugin: sidebar section, stats, create form, table Close/Delete with confirm, markdown help page; anonymous call to its routes → 401.
- **Open (P1-3):** `chart`, `detail`, `tabs` components; model-backed tables/forms (after P1-5 plugin models); table pagination/search/filters; plugin-defined capabilities (P1-6). Demo plugin `demo-tickets` is installed only on the local preview site.

## 2026-12-04 — plugin models (branch `feat/hooks-v2`, P1-5)
- `plugin.json` `models` (Model Builder format, short slugs) + permission `models:own`. Real slug `<plugin>_<name>`; validated at upload (`services/plugins/plugin-models.ts` `pluginModelInputs`: valid definitions, relations only to own models, max 20). Synced in the toggle route at consent time (`syncPluginModels`), owned via `file: "plugin:<slug>"` (admin/models folder cannot change them; models-folder sync skips them). Destructive upgrades → `409 DATA_CHANGE_CONFIRMATION` with impact; `confirmDataChanges: true` applies with a backup; PluginsView asks with Mayo's dialog. `ctx.models.list/get/create/update/delete` in the runner → apiHandler, own models only; validation errors name the fields.
- **Verified:** typecheck (server + admin), lint 0 errors; node script against `dist` covering every case in `tests/integration/plugin-models.test.ts` (local Vitest still broken).
- **Model shortcut (same day):** admin menu child `{ "model": "ticket" }` links to `/admin/data/<plugin>_<model>` (Model Builder records screen); install refuses menu models the plugin does not declare; such models are not repeated under Data. Checked live on the preview site with a "Help Desk (demo)" plugin (model + overview page using ctx.models).
- **Uninstall (same day):** plugin delete now asks in Mayo's dialog (it had no confirmation at all), then asks separately whether to delete the plugin's data; `?deleteData=true` drops its models (relation order handled, backup each); default keeps them and a reinstall adopts them. `GET /api/v1/plugins` lists `dataModels`.
- **Open:** built-in (in-process) plugins do not get `ctx.models`; dev watcher reload does not re-sync models.

## 2026-12-04 — plugin capabilities (branch `feat/hooks-v2`, P1-6 part 1)
- `plugin.json` `capabilities: [{ name, description, roles }]` → permissions `<slug>:<name>` (`services/plugins/plugin-capabilities.ts`), synced in the toggle route at activation, removed on uninstall. Ownership in site_settings `plugin_capabilities:<slug>`; an existing permission not owned by the plugin → `409 CAPABILITY_CONFLICT` (blocks a plugin named `posts` granting `posts:create`). Default roles only on first creation. Permissions are loaded per request, so they apply immediately.
- **Verified:** typecheck, lint 0 errors; node script against `dist` covering `tests/integration/plugin-capabilities.test.ts` (editor 200 / author 403 on a route with `auth: "help-desk:manage"`, conflict, removal).
- **Roles (same day):** `plugin.json` `roles` → role `<slug>-<name>` (`services/plugins/plugin-roles.ts`), limited to own capabilities + subscriber's (checked at activation; own caps must be declared, checked at upload; widened roles are trimmed on reactivation). `ctx.users.setRole` (permission `users:roles:own`) only between subscriber and own roles. `ctx.auth.can(user, cap)` in the runner. Uninstall/removal moves users to subscriber. Verified with node against `dist` (= `tests/integration/plugin-roles.test.ts`).
- **Open (P1-6):** namespaced user meta (plugin models with a user field cover most needs for now).

## 2026-12-04 — consent screen v2 (branch `feat/hooks-v2`, P1-11)
- `services/plugins/plugin-declarations.ts` turns admin menus, models (fields, public read), capabilities (+ default roles), roles (+ permissions) and provided hooks into plain-language lines; `GET /api/v1/plugins` returns `declarations`; PluginsView approval dialog lists them under the permissions. Re-upload already deactivates, so new declarations need a new approval.
- Admin shell reloads plugin menus/models after activate/deactivate/delete (`mayo:plugins-changed` event) instead of only at page load.
- **Verified:** typecheck, lint; node assertions against `dist` (= `tests/unit/plugin-declarations.test.ts`); live on the preview site: "Demo LMS" approval dialog showed all sections, approving created the Courses menu, role `demo-lms-student` and capability `demo-lms:teach` (checked through the API; the browser extension disconnected before the event-reload could be seen live).

## 2026-12-05 — shortcodes (branch `feat/hooks-v2`, P1-7 part 1)
- `ctx.shortcodes.add(name, handler)` (permission `shortcodes`) via the site.render-style filter bridge (`shortcode:<name>`), names unique across plugins (`services/plugins/shortcodes.ts`, registry on `globalThis` because the Astro SSR bundle has its own module copy; released on deactivate).
- `expandShortcodes` turns a paragraph that is only a registered shortcode into a sanitised `rawHtml` block, after `the_content`, in: Default theme page (`[...slug].astro`), theme API (HTML/Astro themes), REST single post, WP API rendered content. `blocksToHtml` now renders `rawHtml` (sanitised) — it silently dropped those blocks before. Visual editor: new **Shortcode** element (`data-mayo-widget="shortcode" data-mayo-shortcode="[…]"`), filled in full-layout designs and header/footer/archive parts.
- **Verified:** full `npm run build`, typecheck, lint; node script against `dist` covering `tests/integration/plugin-shortcodes.test.ts` (page/REST/WP/design widget, script/`javascript:`/onclick stripped, unknown + inline left as text, permission and duplicate-name refusals) and `tests/unit/shortcodes.test.ts`.
- **Plugin blocks (same day):** `plugin.json` `blocks` (settings form tied to one of the plugin's shortcodes, `PluginBlocksSchema` in shortcodes.ts); `GET /api/v1/plugins/blocks` lists blocks whose shortcode that plugin registered; post editor **Plugin block** button → Mayo form dialog → inserts `[shortcode k="v"]` paragraph (`src/admin/editor/plugin-blocks.ts` `buildShortcode`, strips quotes/]/newlines). Listed on the approval screen. Verified in a real browser with Playwright + installed Chrome (`channel: "chrome"`; Playwright's own browsers are not downloaded): dialog → `[pricing plan="Pro" price="$49" featured]` → published post shows the plugin card. Demo plugin `demo-pricing` on the preview site.
- **Open (P1-7):** live preview of plugin blocks inside the editor (they show as shortcode text there).

## 2026-12-05 — plugin public pages (branch `feat/hooks-v2`, P1-8)
- `ctx.site.page(path, handler)` (permission `site:pages`, `services/plugins/plugin-pages.ts`): registry on `globalThis`, paths `/seg(/seg|/:param)*`, reserved paths refused, one owner per path, released on deactivate. `resolvePluginPage` builds a virtual `PublicPostDTO` page (sanitised `rawHtml`) or a same-site redirect.
- Wired where nothing of the site's own matched: `resolveRoute` (Default theme, generated Astro-theme router, premium `_shared` router: redirect + `private, no-store`), and HTML-template themes in `handleCustomThemeRequest` (now also 404 for 3+ segment paths instead of an empty index page). Real pages/posts/archives always win.
- **Verified:** full build, typecheck, lint; node script against `dist` = `tests/integration/plugin-pages.test.ts` (Default + HTML-template theme: layout, sanitising, user/query/params, 404, redirect, no-store, real page wins, reserved/duplicate/permission refusals). Premium Astro themes not run (need a theme build); their router change is the same two lines.
- **Open (P1-8):** plugin pages in the sitemap/menus picker; POST handling for forms on plugin pages (use plugin REST routes for now).

## 2026-12-05 — schedules, email, notices, lifecycle, CLI, i18n (branch `feat/hooks-v2`, P1-9)
- New permissions `schedules`, `mail:send`, `admin:notices`, `cli:commands`. Runner: `ctx.schedules.every`, `ctx.mail.send`, `ctx.admin.notice/clearNotice`, `ctx.cli.command`, `ctx.i18n.t/locale` (languages/*.json loaded by the runner; site locale passed as a fork argument), `activate`/`deactivate` exports. Host: `plugin-schedules.ts` (timers, stored last run, no overlap), `plugin-notices.ts` (+ `GET /api/v1/plugins/notices`, admin banner in AdminLayout), mail validation + 50/hour limit in plugin-loader, lifecycle calls in the toggle/delete routes (`plugin_version:<slug>` setting), `mayo plugin:run` in cli.ts.
- **Verified:** typecheck, lint; node script against `dist` = `tests/integration/plugin-p19.test.ts` (schedule run sends translated mail, notice from activate with previous version, mail validation + rate limit, deactivate hook, cleanup, CLI output).
- **Note:** `mayo plugin:run` starts its own copy of the plugin; in the same process as a running server it would stop the server's copy (only relevant to tests).

## 2026-12-05 — static plugin assets (branch `feat/hooks-v2`, P1-10)
- `services/plugins/plugin-assets.ts`: registry (globalThis) filled when a sandboxed plugin starts, released on deactivate; `GET /plugin-assets/<slug>/<file>` (app.ts) serves CSS/images/fonts only, realpath containment (no symlink escape), 5 MB cap, `nosniff` + `sandbox` CSP. `plugin.json` `assets.styles` → `<link>` appended by `renderSlot('head')` (all theme types). `/plugin-assets` added to reserved paths. Listed on the approval screen.
- **Decision taken:** no JavaScript assets (same-origin JS = admin-session takeover risk). The plan said "loads its CSS/JS"; the owner should confirm, or we design an opt-in later (e.g. a separate origin or sandboxed iframe).
- **Verified:** full build, typecheck, lint; node script against `dist` = `tests/integration/plugin-assets.test.ts`.

## 2026-12-05 — plugin post types, fields, taxonomies (branch `feat/hooks-v2`, P1-4)
- `plugin.json` `content` + permission `content:types` (`services/plugins/plugin-content.ts`): synced in the toggle route via registerPostType/updatePostType/addCustomField and the taxonomies table; ownership in site_settings `plugin_content:<slug>`; reserved/existing slugs → `CONTENT_CONFLICT`; uninstall with deleteData deletes types (posts cascade) and taxonomies (terms cascade). Admin: generic `/admin/taxonomies/<slug>` screen (TaxonomiesView now takes any taxonomy + label), admin menu child `{ taxonomy }`; delete dialog lists content too.
- **Also fixed:** `/wp-json/wp/v2/<type>` now works for every custom post type (it only served posts/pages); `/wp/v2/types` lists them.
- **Verified:** full build, typecheck, lint; node script against `dist` = `tests/integration/plugin-content.test.ts`.
- **Follow-ups (same day):** schema routes refuse edits/deletes of plugin-owned post types and their fields (`409 PLUGIN_OWNED`, `postTypeOwner`), tested; post editor shows a checkbox panel per custom taxonomy (with terms) on custom post types, saved through the existing `termIds` (typechecked; not clicked through in a browser).
- **Open:** taxonomies are not linked to specific post types (every custom taxonomy shows on every custom type); "meta boxes" beyond custom fields.

## 2026-12-05 — core hooks wave 1 (branch `feat/hooks-v2`, P1-2 part 1)
- `services/plugins/core-hooks.ts` `fireHook` (fire-and-forget). New actions: plugins_loaded, save_post_<type> (engine rule), before_delete_post (awaited), created_term, delete_term, comment_post, transition_comment_status, delete_comment, profile_update, set_user_role, delete_user, password_reset, wp_login_failed, delete_attachment, form_submitted, updated_option (keys only), job_failed, wp_mail_failed. Privacy: no commenter/user emails, passwords or setting values; form_submitted and wp_login_failed have explicit consent wording.
- **Verified:** node script against `dist` = `tests/integration/core-hooks-wave1.test.ts` (13 hooks received, no email/password leaks).
- **Filters (same day):** `wp_nav_menu_items` in getPublicNavigation (all themes; result validated, untouched when no plugin listens) and `comment_text` in getApprovedCommentsForPost (plain text). Verified with node against a full build = `tests/integration/core-filters-wave1.test.ts`.
- **Open (P1-2):** document_title_parts, body_class, excerpt_length, post_link, authenticate/registration filters, edited_term (no term edit endpoint yet), admin_init.

## 2026-12-05 — P0 docs: manifest JSON Schema, hook inventory, WordPress cheat sheet
- `plugin.json` gets optional `manifestVersion` (1|2); `pluginManifestJsonSchema()` (zod 4 `toJSONSchema`) → `docs/plugins/plugin.schema.json`, regenerated with `npm run plugin:schema -w mayocms` after a build; `tests/unit/plugin-schema.test.ts` fails if it drifts and checks v1 manifests still parse.
- `docs/plugins/hook-inventory.md` (WordPress hook → Mayo name/alternative/status) and `docs/plugins/wordpress-cheat-sheet.md` (function-by-function table + what is different on purpose + porting rule). Linked from extension-api.md.
- **Open:** publish both pages and the schema on mayo.devyogesh.com (the `$id` URL).

---

## 2026-12-05 — branch `feat/ag-platform-followups` (Plugin Platform follow-ups: Parts 1–3)

### What was done
- **Part 1 (DNS-rebinding pinning in `safePluginFetch`, commit `f87a4ca`):**
  - Updated `packages/core/src/server/services/plugins/plugin-http.ts` (`safePluginFetch`) to connect via `node:https` `https.request` with a custom `lookup` returning the pre-validated IP and address family while preserving TLS SNI (`servername`) and `Host` header, HTTPS-only, `redirect: 'manual'` hop re-validation (max 3), response size/timeout limits, and `requirePerm`. Added `requestFn` injection in `SafePluginFetchOptions` for unit testing.
  - Added `packages/core/tests/unit/plugin-http-pinning.test.ts` covering DNS-rebinding refusal, pinned IP usage, redirect-to-private refusal, and IPv6/mapped-IPv4 private/loopback checks.
  - Note: `webhook-service.ts` and `marketplace-service.ts` still perform a separate DNS check before `fetch()`.
- **Part 2 (`chart`, `detail`, `tabs` admin components, commit `1b11a02`):**
  - Added `ChartComponent`, `DetailComponent`, and `TabsComponent` (using `LeafComponentSchema` so `tabs` cannot nest, max 6 tabs, max 10 components per tab) to `packages/core/src/server/services/plugins/plugin-admin-pages.ts` and `MayoAdminLeafComponent` / `MayoAdminComponent` in `packages/core/src/server/plugin-api.ts`.
  - Implemented `Chart` (accessible React-only inline SVG `bar` and `line` charts, empty/non-numeric/negative handling, 200-point cap + `sr-only` list), `Detail` (key/value rows hiding `_`-prefixed keys by default, optional `actions` with confirm/tone and reload), and `Tabs` (`role="tablist"`, `role="tab"`, `role="tabpanel"`, Left/Right/Home/End keyboard navigation, shared `renderComponent` helper) in `packages/core/src/admin/views/PluginPageView.tsx`.
  - Documented all three components with JSON examples in `docs/extension-api.md` §1.9 and added schema tests in `packages/core/tests/unit/plugin-admin-pages.test.ts`.
  - Manual check: built `packages/core`, zipped a temp `demo-analytics` plugin with `adm-zip`, uploaded via `POST /api/v1/plugins/upload`, approved via `POST /api/v1/plugins/demo-analytics/toggle`, and verified `GET /api/v1/plugins/admin-pages` returned `chart`, `detail`, and `tabs` (2 tabs), `/api/v1/demo-analytics/visits`, `/profile`, `/profile/sync` responded 200, and `/admin/p/demo-analytics/overview` served 200 (`DEMO_PART2_OK`).
- **Part 3 (Table paging and debounced search, commit `f29c9ec`):**
  - Added optional `search` (`boolean`) and `pageSize` (`1..100`) to `TableComponent` in `plugin-admin-pages.ts` and `MayoAdminLeafComponent` in `plugin-api.ts`.
  - Exported `buildTableUrl` and `normalizeTableResponse` from `PluginPageView.tsx`; updated `useSource` with `AbortController` + request sequence counter to drop stale responses; added 300 ms debounced search input (resets to page 1) and `Page X of Y` / `Previous` / `Next` controls when `{ items, total }` is returned while keeping plain-array compatibility.
  - Documented `search`, `pageSize`, query params, and an example paged plugin route in `docs/extension-api.md` §1.9; added unit tests for schema bounds, `buildTableUrl`, and `normalizeTableResponse` in `packages/core/tests/unit/plugin-admin-pages.test.ts`.
- Updated `docs/planning/implementation/wordpress-parity-plan.md` (P1-3 marked done + DNS rebinding security note).

### Verified by
- `cd packages/core && npx vitest run tests/unit/plugin-admin-pages.test.ts` — **10/10 passed**.
- `cd packages/core && npx vitest run tests/unit/plugin-http-pinning.test.ts` — **4/4 passed**.
- `cd packages/core && npx tsc --noEmit -p . && npx tsc --noEmit -p tsconfig.admin.json` — **0 errors**.
- `npm run lint` — **0 errors** (12 pre-existing warnings).
- `cd packages/core && npm run build` — **passed**.

### Open
- `webhook-service.ts` and `marketplace-service.ts` still perform a separate DNS check before `fetch()`.

## 2026-12-05 — review of `feat/ag-platform-followups`
- **Regression found and fixed:** the DNS-pinning change made `isPrivateOrReservedIp` return true for any non-IP string. Marketplace downloads and webhooks pass host names to it, so every normal domain would have been refused. Host names return false again; resolved DNS records that are not IP addresses are refused where they are resolved. Pinned requests use `agent: false` so a pooled socket cannot skip the pinned lookup.
- **Checks:** typecheck, lint 0 errors; `plugin-http-pinning`, `plugin-http`, marketplace and webhook tests passed (15 tests).
- **Still open:** webhooks still resolve and then connect separately (rebinding gap); the pinned request has an idle timeout but no overall deadline. Chart/detail/tabs and table paging reviewed only by typecheck, lint and their schema tests, not in a browser.

## 2026-12-12 — CI fixes after PR #57 (branch `fix/ci-plugin-platform`)
CI on `main` (run 47550104290) failed: 9 tests in 4 files on every OS and MySQL/MariaDB, 15 on PostgreSQL.
- **PostgreSQL (real bug):** my new plugin code wrote through the SQLite table objects (`db/schema.js`). PostgreSQL stores flags like `is_system`/`is_public` as booleans, so inserts of roles, ownership records, schedule times and the plugin-version setting failed (500). Also `GET /api/v1/plugins` ran the first model lookup for every plugin at once; that lookup creates tables and seeds permissions, so concurrent first calls hit a unique violation (23505) and broke the plugin list and several unrelated tests. Fix: `schemaFor(db)` in plugin-roles, plugin-capabilities, plugin-content, plugin-schedules and the routes; plugin list runs lookups one at a time. The existing plugin-settings save had the same pattern and got the same fix.
- **security-hardening (2 tests):** they relied on `require.constructor('return process')()` reaching the permission model. The sandbox now blocks code generation from strings first, so activation fails earlier (500, "Code generation from strings disallowed"). Tests now assert that stronger outcome and that nothing the plugin tried ran.
- **plugin-pages / plugin-shortcodes:** the permission-refusal tests compared against raw JSON with escaped quotes (a test bug that also broke the rest of each file); now compare the parsed JSON.
- **plugin-schema:** the published `docs/plugins/plugin.schema.json` had drifted (new admin components); regenerated.
- **Verified locally (SQLite):** plugin-roles, capabilities, content and P1-9 tests pass; server and admin typecheck, lint 0 errors. Local Vitest still crashes before running plugin-pages, plugin-shortcodes, security-hardening, plugin-site-slots, starter-kit and plugin-settings-page on this PC, so those are checked by CI only. **PostgreSQL could not be run locally.**
- Note for later: `npx tsc --noEmit -p .` only checks the client config; use `-p tsconfig.server.json` for server code.

## 2026-12-12 — Stripe payments (P2), webhook rebinding fix, Windows test crash (branch `fix/ci-plugin-platform`)
- **Vitest "failed to find the current suite" on Windows: fixed.** Cause: a lower-case drive (`c:\\`, as VS Code starts shells) made Vitest load itself twice. `vitest.config.ts` now uses the on-disk path case.
- **Webhooks** connect to the address that was checked (shared `resolvePublicAddress` + `pinnedRequest`), with an overall deadline and a truncated response.
- **Payments:** `services/payments/` (Stripe over fetch, no SDK), `/api/v1/payments`, `ctx.payments`, permissions `payments:checkout`, `payments:refund`, `payments:manage`, admin Payments screen, outbox delivery of payment hooks, payment tables in backups and db:switch. Guide: `docs/payments.md`.
- **Security review** found 17 defects in the first version (lost events, lost hooks, no subscription refunds, plugin killed during slow Stripe calls, email disclosure through checkout userId, and more); all were fixed and have tests.
- **Also fixed for all plugins:** slow host calls (mail, http.fetch, payments) no longer count against the 1 s plugin time limit; a plugin role can only hold capabilities its plugin actually created.
- **Not done:** a real Stripe test-mode purchase (needs the owner's test keys), marketplace licence keys (P2-3).

## 2026-12-12 — Stripe checked against a real sandbox (branch `fix/ci-plugin-platform`)
- **Verified on a real Stripe test sandbox** (API `2026-11-18.endive`): one-time payment with 3D Secure, partial and full refund, over-refund refused, subscription checkout, subscription refund and cancel. Events were fetched from Stripe and delivered to the local webhook signed with a local secret, including `invoice.paid` arriving before `checkout.session.completed` and repeated deliveries.
- **Fixed, found by that run:** a subscription cancelled at period end stays `active` in Stripe and Mayo did not record that it was ending. Orders now have `cancelAtPeriodEnd` (the flag, or a `cancel_at` inside the current period), the admin shows it and hides the cancel button. Each cancel request now uses its own idempotency key, so cancelling again after a resume reaches Stripe.
- **Not tested against real Stripe:** delivery by Stripe to a public webhook URL (needs a public HTTPS site), a subscription renewal (needs a test clock), live mode.

## 2026-12-12 — PostgreSQL / MySQL / MariaDB CI fixes (branch `fix/server-db-ci`)
- CI on `main` (after PR #58) failed only on the server databases.
- **Product bug (PostgreSQL):** a plugin role declared without a description inserted `null` into the `NOT NULL` column, so plugin activation failed. Now stored as `''` (test added).
- **Test bugs:** two payment tests used the SQLite handle directly; `db:switch` test did not expect the empty payment tables.
- Verified on a local throwaway MariaDB 10.4 and SQLite. PostgreSQL: CI only.

## 2026-12-12 — New website, docs update and README (branch `feat/website-readme`)
- **Website** (`docs/site/homepage`, generated by `scripts/site-pages.mjs`): home, themes and security pages with real screenshots (`scripts/site-screenshots.mjs`, a temporary demo site), social image, JSON-LD, `robots.txt`, `sitemap.xml`, and the plugin JSON Schema at `/schemas/`.
- **Docs:** new pages for payments, security, visual editor and five plugin topics; stale reference pages corrected.
- **README** rewritten.
- **Verified:** docs build; `scripts/site-links.mjs` (0 broken); `scripts/site-check.mjs` (axe clean, no overflow, light/dark, desktop/mobile).
- **Published 2026-12-12** to mayo.devyogesh.com.
- **Found while writing docs, not fixed (code and `docs/extension-api.md` disagree):** (1) `the_content` receives editor blocks (array) on the public site and `/api/v1`, a string only in `/wp-json`; the documented string example would corrupt content. (2) `transition_post_status` has `postTypeSlug` only for scheduled publishing. (3) Plugin HTML strips `form`, `input`, `button`, `img`, `div`, but §1.16 says to use them. (4) `terms:read`, `terms:write`, `users:read` are grantable permissions with no `ctx` members.

## 2026-12-12 — Plugin docs mismatches fixed (branch `fix/plugin-docs-mismatches`, on top of PR #60)
- **Code:** `transition_post_status` now always carries `postTypeSlug` (it was missing for REST and AI-tool changes).
- **Docs/types:** `the_content` is documented as blocks (site, `/api/v1`) or HTML (`/wp-json`), with an example that `tests/integration/plugin-docs-contract.test.ts` runs; plugin HTML cannot hold images or forms; `terms:*` and `users:read` are marked reserved (also on the approval screen); `options`/`storage` value types explained.
- **Open product decision:** plugin public pages cannot show images, forms or buttons (sanitiser). A shop plugin needs a theme for its Buy button. Allowing a safe subset is the owner's call.

## 2026-12-12 — One-line installer (branch `feat/installer`)
- `docs/site/homepage/install.sh` (macOS, Linux) and `install.ps1` (Windows PowerShell 5.1+): clone or download, private checksum-verified Node 26 if missing, `npm ci`, build, launcher `start.sh` / `start.cmd`, update on rerun. CI job `installer` runs both with the Node download on all three systems.
- Verified on the owner's PC (system Node): install, start, update. The Node download path is checked in CI only.
- Publish both scripts to the website root after CI is green.
- Review fixes: updates for pinned installs, staged download, no-Git copies say they are not updated, BusyBox wget, terminal stdin, trailing backslash, PowerShell stderr. Also: the WordPress API now fires `save_post`, `transition_post_status`, `before_delete_post` and `deleted_post` like `/api/v1` (test added).

## 2026-12-13 — Licence keys for paid themes (branch `feat/licence-keys`)
- **Mayo:** paid marketplace items take a licence key (Admin → Marketplace). The key is POSTed only to the catalog's own origin, stored in `data/licences.json` (not in settings), never returned to the browser; the ZIP still needs its hash and signature. Remove licence frees the site at the store.
- **Paid themes moved** to the private repo `mayo-premium`, which also holds the store (plain PHP: Stripe Checkout, signed webhook, key page, licensed download, support CLI). `MAYO_PREMIUM_DIR` points `themes:pack` and the premium e2e test at it. Old versions remain in this repo's history (owner's choice).
- Terms (owner): one key, one theme, one live site, one year of updates; installed themes keep working; localhost and `.test` do not count.
- **Not live yet:** needs the Stripe keys and webhook on the host, signed releases, catalog entries with `sha256`/`signature`/`downloadUrl=/store/download.php`, and Buy buttons on the website.

## 2026-12-13 — HTML sanitiser fix (branch `fix/sanitizer`)
- **Security:** removing a disallowed tag could join the text around it into a new tag, which then reached public pages. `sanitizePluginHtml` now escapes every `<` that is not a tag it wrote itself and drops comments; `stripAllTags` removes the `<` of an unfinished tag. Regression tests with hostile input in `tests/unit/html-sanitizer.test.ts`.
- **Next:** WordPress API updates lose content; `ctx.posts.create` fails; listing indexes; plugin time limit and upgrade handling; plugin runner isolation.

## 2026-12-13 — WordPress API no longer loses content (branch `fix/wp-api-writes`)
- `content.raw` is HTML (was block JSON); unchanged content keeps the stored blocks; Mayo-only blocks travel as `<!-- mayo:block N -->`; HTML and Gutenberg are read into headings, lists, links, images, tables (`services/content/wp-content.ts`).
- Updates: `POST /:id` works; excerpt, slug, parent, date, categories, tags and featured image are applied; a revision is kept; duplicate slugs get `-2` instead of a 500.

## 2026-12-13 — `ctx.posts.create` works (branch `fix/plugin-content`)
- It always failed (`author_id` was the non-existent user `system`). Now: real author, free slug, search index, cache and save hooks (skipped inside the plugin's own save hooks, so no loop). Still title-only; no update/delete or post meta yet.

## 2026-12-13 — Faster listings and search (branch `fix/listing-speed`)
- Migrations `0017` / pg `0004` / mysql `0002`: indexes for listing by type and status and for the public order.
- Search and every post save no longer `count(*)` the whole FTS table.
- Custom fields and related posts are loaded once per list, not once per post.
- **Still open:** category/tag pages load every post (needs paging in the theme routes); the search "published" filter; deep pages; logical backups load whole tables into memory.

## 2026-12-13 — Busy plugins are no longer killed (branch `fix/plugin-timeouts`)
- The 1 s clock started when a request was sent, so queued requests expired: a burst killed a healthy plugin, and three bursts switched it off. A request now keeps waiting while the plugin is answering others (10 s limit); a stuck plugin is still killed.
- **Still open:** upgrade lifecycle is capped at 1 s, swallows errors and records the new version anyway; plugin code can reach the runner's `process` through host objects (see the private audit notes).

## 2026-12-13 — Audit fixes, round 2 (branch `fix/audit-round-2`, on top of round 1)
- **Sandbox:** the runner disables signals, debugger and priority changes before plugin code loads (a plugin could reach the runner's `process` and kill other programs). Still damage limitation, not isolation: see SECURITY.md.
- **Upgrades:** `activate()` gets 30 s; a failure shows in the admin and `previousVersion` is kept so it runs again.
- **Archives:** category, tag and type pages show 50 posts per page instead of loading everything.
- **Versions:** plugins may declare `"mayo": ">=0.1.0"` (enforced); themes only warn, because four published free themes declare `>=1.0.0` and need repackaging.
- **AI (decided):** in `direct` mode only drafts are written at once; publishing and changes to live content need approval.

## 2026-12-13 — Framework features (branch `feat/framework-round-3`, on top of rounds 1 and 2)
Owner asked the agent to decide what a framework needs.
- **AI:** publishing and changes to live content need approval, also in `direct` mode.
- **Owner-only models** (`ownerOnly`, permission `model:<slug>:all`), enforced in the record functions for REST, wp/v2, theme API, controllers and no-code routes.
- **Record events** `record_created|updated|deleted` (plugins, webhooks) and `ctx.models.create/update/delete` in controllers.
- **Plugin forms:** pages return `forms`, Mayo renders them; `res.redirect` to the site or Stripe checkout.
- **Decided:** one installation per customer; no shared-database multi-tenancy.
- **Two-factor secrets** are encrypted at rest; setup writes `MAYO_SECRET_KEY` to the site's `.env`, and older plain rows are re-encrypted on next use.
- **CLI startup:** each command imports only what it needs (`--help` 18 s → 1 s on Windows).
- **Shutdown** ends plugin processes and closes the database. **Admin user list** is paged (50 a page) with search; `GET /api/v1/users` takes `page`, `perPage`, `search` and returns `total`.
- **PostgreSQL/MySQL backups** are written and restored in batches (format 2; format 1 still restores). `db:switch` still reads one table at a time into memory.

## 2026-12-13 — Website and free themes published (branch `chore/theme-versions`)
Owner approved: website update, theme republish, closing #63, protecting `main`.
- Uploaded the changed docs pages and plugin schema (backup first, upload only).
- Business, Landing, Magazine and Portfolio **1.0.1** (`"mayo": ">=0.1.0"`, otherwise identical), signed with `mayo-2026` and uploaded beside 1.0.0; all four installed from the live catalogue on a fresh site.
- `main` is protected: pull request and all 15 CI checks required, admins included, so `[skip ci]` commits cannot be merged.

## 2026-12-13 — Theme store moved to Dodo Payments; legal pages live
- The private store sells through a merchant of record. Details are in the private repository.
- Catalogue and themes page published.
- `/terms/`, `/refunds/` (14 days), `/privacy/` and `/contact/` are live (PR #74), built by `scripts/site-pages.mjs`; support address `support@devyogesh.com`.
- **Open:** one test purchase with a real Dodo test key; upload the store and register its webhook; Dodo verification (owner submits); Mayo's built-in payments are still Stripe-only.

## 2026-12-13 — Store deployed in test mode
- A real Dodo **test-mode purchase** worked end to end on a local copy (checkout, test card, licence key, download).
- The private store is uploaded to the website host in **test mode with placeholder releases**; without the two secrets it answers "Not on sale yet". Test webhook registered.
- **Open:** owner pastes the API key and webhook secret into the server config, then a purchase to prove the webhook. Before going live: Dodo approval, live product ids, real releases, `allow_test` off, live webhook, Buy buttons on `/themes/`.

## 2026-12-13 — Faster search on large sites
- SQLite search ranks first and checks visibility and builds snippets only for the best 200, falling back to the full query when those do not fill the page. 100,000 posts, common word: 1.2 s → about 0.25 s. A word that is in every post still takes about 1.7 s. Other 100k timings (pages, listings, REST) were all under 0.7 s.

## 2026-12-13 — Sitemap lists every post
- `/sitemap.xml` stopped at 500 entries and read each post in full. It now lists all public published posts (index and `/sitemap-N.xml` past 50,000), reading only address and date.

## 2026-12-13 to 14 — Commerce foundations (overnight)
- **Razorpay** is a second gateway (PR #82), tested against a stand-in, not a real account.
- Plugins can keep a cart (`site:session`) and show pictures on their pages (PR #83).
- WordPress import has a preview and 301 redirects from old addresses (PR #84); RSS at `/feed.xml` (PR #85).
- `db:switch` copies in batches (PR #81). `npm run speed` times the main pages on a large throwaway site.
- A shop plugin lives in the private repository; its test is `tests/integration/premium-shop.test.ts` (needs `MAYO_PREMIUM_DIR`).
- **Open:** shop variants, coupons, shipping, tax; private downloads; PayPal; post locking; session list.

## 2026-12-14 — Theme scripts need plugins:manage (branch `fix/theme-scripts-need-plugins-manage`)
- The `admin` role (`settings:manage`, no `plugins:manage`) could upload a template theme with a `.js` file. `/theme-assets/` is the site's own origin, so the CSP let it run in a visiting super-admin's browser with their session (e.g. to install a plugin). A theme ZIP with script files (`.js`, `.mjs`, `.cjs`, `.ecma`, incl. Windows trailing dots) now needs `plugins:manage`, checked before anything is written, like Astro themes. Other ways to add theme files were already gated (editor: super-admin; marketplace: `plugins:manage`; duplicate copies an installed theme).
- Test: `security-hardening.test.ts` "refuses template themes with script files from the admin role" (failed with 201 before).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures. Docs: `docs/extension-api.md` (HTML template themes).
- Follow-up (same branch): the check reads archive names, so names Windows writes differently are refused for every package ZIP (`:` as in `a.js::$DATA`, and trailing dots/spaces; audit F4), and `/theme-assets/` serves the real file (symlinks cannot leave the assets folder, a Windows short name cannot change the content type). Tests in `review-v1-security.test.ts` (failed before: accepted, and a symlink served an outside file).

## 2026-12-14 — HTML readers run in linear time (branch `fix/sanitizer-linear-scan`)
- The HTML sanitizers, the design-block sanitizer, the editor's HTML reader and the WordPress importer used tag patterns that rescanned the rest of the input from every unclosed `<`, quote, script or `url(`: 200 KB took up to a minute, and one request blocks the whole server (bodies may be 2 MB). Tag patterns no longer cross `<`, unclosed pairs run to the end (as comments already did), and the importer finds tag pairs with a linear helper (`pairedTags`) that keeps its old output.
- Test: `tests/unit/sanitizer-linear-time.test.ts` (17 hostile inputs × 8 readers, 1.5 s budget each; failed before with 2–62 s, now the file runs in about 2 s).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures (local `site/` folder, see weak-spots quick wins).
- One behaviour change: a raw `<` inside an attribute value (`title="1<2"`) is now escaped as text instead of read as part of the tag; editors write `&lt;` there.

## 2026-12-14 — Admins cannot take over stronger accounts (branch `fix/admin-cannot-modify-stronger-users`)
- `canModifyTargetUser` only protected super-admin accounts, so an `admin` (`users:manage`) could set the password of a user whose role holds more (e.g. `plugins:manage`), sign in as them and install server code. Editing, suspending, deleting or resetting the password of another user now follows the role-assignment rule: a non-super-admin may not act on an account whose role has permissions they lack (`role-rules.ts`, shared helper `roleHoldsMore`).
- Test: `roles-editor.test.ts` A3 (failed with 200 before; editors and other admins stay manageable).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures.

## 2026-12-14 — Plugin forms only post to plugin routes (branch `fix/plugin-forms-own-routes-only`)
- A `the_content` filter could return a `pluginForm` block naming any `plugin`, which rendered a same-origin form to a core API (`/api/v1/users/roles`, `/api/v1/plugins/...`); one click by an admin ran it with their session. `renderPluginForm` now needs an active plugin that mounted REST routes and never a core API prefix (`plugin-routes-registry.ts`, kept on globalThis for the SSR bundle; a test checks the prefix list against `routes/api.ts`).
- Test: `tests/unit/plugin-form-target.test.ts` (failed before: the form to `/api/v1/users` rendered).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures. Docs: `docs/extension-api.md` §1.15a.

## 2026-12-14 — AI policy on every write route (branch `fix/ai-policy-on-optional-auth`)
- AI clients (an "AI ..." app password or `X-Mayo-AI`) were refused direct writes only behind `requireAuth`; routes that use `optionalAuth` (models, plugin and no-code routes, comments) accepted them, with no proposal or audit entry. `optionalAuth` now applies the same refusal and reads `X-Mayo-AI` on cookie sessions.
- Test: `ai-proposals.test.ts` (model writes from an AI password or with the header; failed before with MODEL_NOT_FOUND, i.e. the request reached the route).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures.

## 2026-12-14 — App passwords cannot manage credentials (branch `fix/app-passwords-cannot-manage-credentials`)
- A request authenticated with an app password could create more app passwords, register a passkey or turn on two-factor sign-in, so revoking a leaked app password did not end access. Those routes (`/auth/app-passwords`, `/auth/passkeys/register/*`, `DELETE /auth/passkeys/:id`, `/auth/totp/*`) now need a signed-in browser session (`SIGN_IN_REQUIRED`), as WordPress does. Password changes already need the current password.
- Test: `password-change-sessions.test.ts` (failed before: the app password created another one, 201).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures.
- **Still open (audit F14, low):** ask for the current password before creating app passwords or passkeys and enabling 2FA (needs password prompts in the admin).

## 2026-12-14 — Forms are changed by editors and up (branch `fix/forms-need-editor-level`)
- Any author or contributor could change any form's notification email and fields (`PUT /api/v1/forms/:id` needed only `posts:update`), so visitors' submissions could be emailed to them although submissions are editor-only. Creating, changing and deleting forms now needs editor level (`requireEditorLevel`), like reading submissions. Authors can still list forms to insert them in posts.
- Test: `access-control-review.test.ts` (failed before: author PUT returned 200).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures.
- Open (UI): Admin → Forms is still listed for authors (nav filters by permission only); saving shows the 403 message.

## 2026-12-14 — Published content needs publish rights to change (branch `fix/published-posts-need-publish-rights`)
- A contributor (no `posts:publish`) could edit their own post after an editor published it, through `/api/v1/content` and the AI `update_post` tool; the change went live without review (wp-v2 already refused). One rule, `canSavePostStatus` in `content-rules.ts`: without publish rights, published/scheduled/private content cannot be edited, restored from a revision or deleted, and nothing can become so. Used by `/api/v1/content` (update, revision restore, delete), wp-v2 (update, delete) and the AI tool. Authors keep `posts:publish`, so only contributors and custom roles without it are affected (WordPress behaves the same).
- Test: `roles-and-statuses.test.ts` (failed before: the contributor's PATCH returned 200).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures.

## 2026-12-14 — Setup needs a one-time setup code (branch `fix/setup-code`)
- Owner decision: setup code in the console. Before install anyone who reached the server (it listens on 0.0.0.0) could run `/setup` and become super-admin, and two installs at once could create two super-admins and then delete the winner's database. Now the first start writes a random code to `data/setup-token` (printed at start; `MAYO_SETUP_TOKEN` sets it for scripted installs); `/setup/install`, `/setup/test-db`, `/setup/logo` and the new `/setup/check-code` need it (`X-Mayo-Setup-Token`, constant-time compare, removed after install). The guard runs before the logo upload is read (audit API F7). An exclusive `data/install.lock.tmp` lets one install run at a time (409 for the other; a lock older than 10 minutes is taken over).
- Wizard: "Setup code" field on step 1, checked before moving on. Tests: the shared setup file (`tests/setup/server-database.ts`) sets a test code and adds it to setup requests; `e2e-install.mjs`, Playwright global setup, `speed-check` and `site-screenshots` read the real code from `data/setup-token`.
- Test: `tests/integration/setup-token.test.ts` (no/wrong code refused, real code works and is removed, two simultaneous installs → 200 + 409). Failed before (no code file).
- Verified: build, typecheck, lint (0 errors), full suite (only the 3 known `server-scaffold.test.ts` failures), `node scripts/e2e-install.mjs` (E2E_INSTALL_OK), Playwright `flows.e2e.ts` (4 passed), and the wizard in a browser (wrong code: error on step 1; right code in lower case: next step). Docs: README, SECURITY.md, `.env.example`.

## 2026-12-14 — Backups: download and restore are super-admin only (branch `fix/backups-super-admin-only`)
- Owner decision: `admin` ranks below `super-admin`. A backup holds every user's password hash (the super-admin's too), webhook secrets and plugin settings, and restoring one rolls back role and password changes; `settings:manage` was enough for both. Download and restore now need super-admin (`requireSuperAdmin` in `middleware/auth.ts`, also used by the theme file editor). Creating, listing and deleting stay at `settings:manage`; Admin → Tools shows Download/Restore to super-admins only.
- Test: `db-backup-restore.test.ts` (failed before: the admin downloaded the backup, 200).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures. Docs: SECURITY.md.

## 2026-12-14 — Plugins cannot read secret settings (branch `fix/plugin-options-no-secrets`)
- `options:read:<key>` accepted any key, so a plugin could read `preview_secret` (and forge draft-preview links), passwords, API keys, or another plugin's `plugin_*` / `storage_*` data. Such a permission is now invalid (`isValidPluginPermission`), and `options.readCore` refuses secret keys too, for plugins approved earlier. `isSecretSettingKey` moved to `services/shared/secret-settings.ts` (still exported from `routes/tools.ts`).
- Test: `tests/unit/plugin-option-secrets.test.ts` (failed before: `options:read:preview_secret` was valid).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures. Docs: `docs/extension-api.md`.

## 2026-12-14 — Login next= cannot leave the site (branch `fix/login-next-redirect`)
- `/login?next=` checked only the first characters, so `/%09/evil.com` (browsers drop tab/CR/LF and read `\` as `/`) sent a signed-in user to another site. `safeLocalPath` (`src/shared/safe-local-path.ts`) resolves the value like a browser and keeps it only on this site; the page's script checks the origin again.
- Test: `review-v2-admin-site.test.ts` (tab, newline, backslash and absolute variants; failed before).

## 2026-12-14 — Admin password reset signs the user out (branch `fix/admin-password-reset-ends-sessions`)
- An admin setting a user's password (`PATCH /api/v1/users/:id`) left that user's sessions valid, so an attacker with a stolen cookie stayed signed in. The user's sessions are now deleted (the caller's own session stays), as `/account` and password reset already do. App passwords and passkeys are kept (same as `/account`).
- Test: `password-change-sessions.test.ts` (failed before: the old cookie still worked, 200).
- Verified: build, typecheck, lint (0 errors), full suite: only the 3 known `server-scaffold.test.ts` failures.

## 2026-12-14 — Next tasks after the full review (branch `docs/next-tasks`)
- Added the "Updated 2026-12-14" block at the top of Next tasks: the 13 fix branches to push and merge, the remaining low-severity security items (F1–F20) with where and how to fix, the weak-spots quick wins (G), and the Shopify research summary and open owner decisions (H).
- Saved the weak-spots review as `docs/reviews/2026-12-14-weak-spots.md` and the Shopify research as `docs/planning/research/shopify-admin-research.md`. The three security audit reports stay private (they describe holes that are fixed only on unmerged branches).

## 2026-12-20 — Updates, phase 1: the update engine and CLI (branch `feat/self-update-engine`)
- Design: `docs/planning/implementation/self-update-design.md` (signed release manifest, snapshots, supervisor, admin screen in three phases).
- New `services/system/updater/`: `manifest.ts` (strict schema, Ed25519 signature, no downgrade, Node minimum, HTTPS only), `updater.ts` (lock, snapshot of `package.json`, lockfile and `node_modules/mayocms`, database backup first, `npm install` with an argument array, integrity check against the signed manifest, automatic file rollback on any failure, manual `rollbackTo`, keep last 2 snapshots), `service.ts` (release source and trusted keys, `checkForRelease`, `runUpdate`), `health.ts` (the new version confirms itself after start through its own `/api/v1/health`).
- CLI: `update:check`, `update`, `update:status`, `update:rollback <snapshot> [--files-only]`. Sites run from a git clone are refused with a pointer to `git pull`.
- Tests: `tests/unit/updater/*` (35 cases: tampered/unknown-key/old manifests, half-installed npm, wrong integrity, wrong version, busy lock, path-trick snapshot ids, symlinked workspace, real npm start) and `tests/integration/update-cli.test.ts`.
- Open (phases 2 and 3): supervisor that restarts on exit code 75 and rolls back at the health deadline; Admin → Updates screen (check, update, progress, roll back); the release-manifest endpoint and the release procedure (publish to npm, sign manifest) which wait for the npm release.
## 2026-12-20 — Mayo's own wording (branch `docs/own-wording`)
- Removed claims that present Mayo as a copy of another product (taglines, "works like", "extend it like", page title) from the README files, AGENTS.md, the site generator and the docs. Kept factual compatibility wording (WXR importer guide, `/wp-json/wp/v2` API, hook inventory table). The "not affiliated" line is now neutral and names no company. `wordpress-cheat-sheet.md` is now `migration-cheat-sheet.md`.
- Verified: `site-pages`, `site-links` (0 broken), `site-check`, `plugin-docs-contract` test.
- Open: one-click updates with rollback; deploy guides; default SEO; read-only backend screens; a gap and bug review.

## 2026-12-20 — Updates, phase 2: supervisor and dashboard notice (same branch `feat/self-update-engine`)
- `services/system/updater/supervisor.ts`: `mayo start` on an installed site runs the server as a child process. It restarts after an update (exit code 75, or a new update appearing in `data/updates/state.json`), rolls back when the new version crashes or is not healthy by its deadline (files, and the database when that release migrated it), restarts a crashed server with a growing delay and gives up on a crash loop, and stops the server through IPC (Windows has no usable signals for children) with a force-kill after a grace period. A rollback that leaves the update pending is marked `failed` so it can never loop.
- `launch.ts` decides who is supervised: only npm package installs; not git clones, `NODE_ENV=development`, TypeScript sources, the supervised child (`MAYO_SUPERVISED=1`) or `MAYO_SUPERVISOR=off`. `server.ts` stops on the supervisor's IPC message.
- `notice.ts` + `GET /api/v1/tools/update-check`: newer signed release (with notes), npm registry only as a fallback when the signed feed is unreachable (never after a bad signature), whether the site can update itself, whether it is supervised, and how the last update ended. The dashboard shows an update banner with the first line of the notes and how to update, plus an amber notice when the last update was rolled back or failed (dismissible).
- Tests: supervisor (12, real child processes; crash, 75, crash loop, rollback paths, graceful restart, stop, force stop, failing and looping rollback), launch (4), notice (7), route (2). Fixed along the way: a second IPC send was misread as a crash; tests wait for the child to really start.
- Open (phase 3): Admin → Updates screen with a one-click update, progress and roll-back buttons; the signed release feed and release procedure, which wait for the npm release.

## 2026-12-20 — Updates, phase 3: Admin → Updates screen (branch `feat/updates-screen`)
- New screen `/admin/updates` (super-admin only, menu permission `system:update` that only super-admin holds): installed version, the newer signed release with its notes, an **Update** button, progress that survives the restart (the page keeps polling until Mayo is back), and the saved earlier versions with **Go back, keep my content** and **Go back and restore the database** (danger confirm that says what is lost). When the site cannot act (git clone, or not under the supervisor) it shows the command to run instead. The dashboard banner links to it.
- Why a request and not the work itself: replacing program files under a running server fails on Windows (locked native modules) and a database restore must not happen under a live server. `POST /api/v1/tools/updates/install|rollback` only records a request in `data/updates/state.json` (`update-requested` / `rollback-requested`); the supervisor stops the server, runs `applyUpdate` / `rollbackTo` (with the database backup or restore) with the server stopped, and starts the right version. A request that cannot start is cleared with its reason, so it never repeats. A request found at start is handled before the first start.
- API: `GET /api/v1/tools/updates` (`?refresh=1` re-checks), `POST .../install`, `POST .../rollback {snapshotId, restoreDatabase}` (strict body). Error codes map to 400/404/409/502.
- Tests: updater requests (5), supervisor actions (4), `tests/integration/updates-api.test.ts` (6). Looked at the real screen on a local site with a fake signed release (update button, confirm dialog, waiting state).
- Not tested end to end: a real `npm install` of a published release (no release exists yet); everything up to that is tested with a simulated npm.
## 2026-12-20 — Admin views (branch `feat/admin-views`)
- A personal "Admin view" switch in the top bar changes how the admin looks, never what it does. Views: **Glass** (the default, unchanged), **Classic** (flat white panels, dark menu, compact text) and **Commerce** (dark frame with an inset white work area, flat cards). Colour tokens live in `src/admin/admin-view.ts` and are applied as `html[data-admin-view]`; the other rules are in `styles/index.css`. The corner radii are now CSS variables in `tailwind.config.js` (same defaults). The admin colour keeps colouring primary buttons in every view. The choice is kept in this browser and applied before the first paint.
- Design references: general admin-dashboard practice (fixed collapsible sidebar, compact tables, 4 px grid, hierarchy through type) and the principles in Shopify's published admin article (lead with what matters, fewer nested boxes). No third-party assets, colours or names are used.
- Tests: `tests/unit/admin-view.test.ts` (ids, saved choice, token apply/remove, WCAG AA contrast of every text token in each view). Checked by eye on a local site in all three views (dashboard, posts list, picker).
- Open: a site-wide default view setting; more views (dense "Focus"); a search box inside the sidebar; per-view axe scan in the browser tests.

## 2026-12-20 — Faster start-up: the Astro build toolchain loads only when a theme is built (branch `perf/lazy-astro-build`)
- `astro-theme-builder.ts` imported `astro` and `@astrojs/node` at the top, so every start loaded Vite and its native bundler even though only building a source theme needs them. They are now imported inside the function that builds. Found while testing Mayo as a serverless function (the bundler's native part is not shipped there); it also trims every normal start.
- Test: `tests/unit/startup-imports.test.ts` fails if server code statically imports `astro`, `@astrojs/node` or `vite` (failed before this change). Theme build, CLI and activation tests still pass.

## 2026-12-20 — Scaffold tests no longer depend on the machine's site (branch `fix/scaffold-test-isolation`)
- `tests/integration/server-scaffold.test.ts` built the app without setting `MAYO_SITE_DIR`, so on any machine with an installed repo `site/` it ran against that real site and its "not installed yet" checks could not pass. It now uses its own empty temp site folder and restores the environment.
- Verified: with `MAYO_SITE_DIR` pointing at an installed folder the old test did not pass (all three skipped) and the new one passes.
## 2026-12-20 — No-code update/delete routes need named roles on a shared model (branch `fix/no-code-routes-authz`)
- Security follow-up F7. A `login: true` update or delete route on a model that is not `ownerOnly` let any signed-in member edit or delete every record. Saving such a route now fails with a clear message unless it lists the roles that may use it; on an `ownerOnly` model (each person reaches only their own records) signed-in-only stays allowed.
- Test: `no-code-routes.test.ts` "a signed-in-only update or delete route is refused on a shared model; an owner-only model may use it" (failed before: 201 instead of 400); the older update/delete test now names the `subscriber` role.
- Open: routes saved before this change are not re-checked when loaded (there are no public installs yet); if needed, refuse them at load time as well.
## 2026-12-20 — Comments only on posts the visitor can read (branch `fix/comments-only-on-visible-posts`)
- Security follow-up F8. `POST /api/v1/comments` looked the post up by id only: anyone who knew a draft's id could attach a comment to it, and a reply's `parentId` was not checked at all. Now the post must be `published` (and, for `visibility: members`, the visitor signed in); editors and above may still comment on posts they are working on. Every refusal is one `404 POST_NOT_FOUND`, so a draft's existence is not revealed. A reply must name an approved comment on the same post (`400` otherwise).
- Test: `tests/integration/comments-visibility.test.ts` (draft, members-only, signed-in subscriber, editor on a draft, reply to a comment of another post, to a pending one and to an unknown one; failed before).
## 2026-12-20 — Search snippets are HTML-safe (branch `fix/search-snippet-escape`)
- Security follow-up F10. The SQLite search wrapped matches in `<mark>` over the raw post text, so any markup in a post (for example `<img onerror=…>` typed as text) came back as live HTML wherever a theme prints `snippet`. The engine now marks matches with private characters, the snippet is HTML-escaped, and only those characters become `<mark>` (`renderSnippet`). The `snippet` field is documented as safe HTML; the admin Tools search renders it as HTML so the highlight shows.
- Test: `tests/unit/search-snippet.test.ts` (3 tests, 2 failed before). PostgreSQL and MySQL searches return no snippet today.
## 2026-12-20 — MCP tool errors no longer leak internals (branch `fix/mcp-error-messages`)
- Security follow-up F11. A tool that failed unexpectedly returned its raw `err.message` (SQL names, file paths) to the MCP client. Only `ToolError` and `SchemaError` messages (written for people) are returned now; anything else is logged and answered with "Tool execution failed".
- Test: `tests/integration/mcp-errors.test.ts` (unexpected failure hidden: failed before; the two people-facing errors keep their text). MCP permission and analysis tests still pass.

## 2026-12-20 — Public author names, not login names (on `release/core-fixes-2026-12-20`)
- Security follow-up F6. The anonymous `GET /wp-json/wp/v2/users` returned each published author's login username as `slug`. The public slug now comes from the display name only (`publicAuthorSlug`, unique per author by adding the id when two names collide), and the author ids are loaded with `SELECT DISTINCT` instead of scanning every post row. Callers with `users:manage` still see the login name, for tools that sync users.
- Test: `wp-v2-api.test.ts` "the anonymous users list shows a public author name, never the login username" (failed before).

## 2026-12-20 — Password-reset answer time no longer shows which accounts exist (on `release/core-fixes-2026-12-20`)
- Security follow-up F3. `POST /api/v1/auth/password-reset/request` awaited the reset work, including the email, which only real accounts trigger: a slow mail server made existing accounts visibly slower (measured 620 ms against 7 ms). The reset now runs after the answer (errors are logged), so both cases answer at the same speed.
- Test: `password-reset.test.ts` "answers as fast for a real account as for an unknown one" (failed before); the other reset tests wait for the mail to arrive.

## 2026-12-20 — The admin comment list is paged (on `release/core-fixes-2026-12-20`)
- Security/robustness follow-up F9. `GET /api/v1/comments` loaded every comment in one answer. It takes `page` and `perPage` now (default 50, most 200, junk falls back) and returns `total`, `page` and `perPage`; the order is stable (`createdAt`, then id). Admin → Comments has Previous/Next and steps back when the last comment of a page is removed.
- Test: `comments-visibility.test.ts` "the admin comment list is paged…" (failed before: 6 rows instead of 2).

## 2026-12-20 — A successful login no longer refills an address's guess budget (on `release/core-fixes-2026-12-20`)
- Security follow-up F5. After a correct password the login route cleared both the account's and the address's counters, so someone with one real account could sign in between batches of guesses at other accounts and never reach the per-address limit (45 wrong guesses went through in the test). Now only the signed-in account's failures are forgotten. An address has its own budget of 4× the per-account limit per 15 minutes (`LOGIN_RATE_LIMIT_MAX` × 4, 20 by default, so people sharing an office address are not locked out) that sign-ins do not refill; the same applies after the second-factor step.
- Test: `tests/integration/login-ip-limit.test.ts` (the attack loop is blocked before 45 wrong guesses, failed before; six normal sign-ins in a row still work). Auth, session, 2FA and shared-state tests still pass.

## 2026-12-20 — Consent text names the hooks that carry personal data (on `release/core-fixes-2026-12-20`)
- Security follow-up F19. The plain-English consent line for `hooks:user_register` and `hooks:wp_login` was the generic "Listen to or filter…", although those events carry each new user's email address and who signed in with their IP address. They now say so, like `form_submitted` and `wp_login_failed` already did. Test: `plugin-permissions-hooks-v2.test.ts` (new case).

## 2026-12-20 — Public originals no longer carry EXIF/GPS (on `release/core-fixes-2026-12-20`)
- Security follow-up F12. The resized variants were metadata-free WebP, but `<id>-original.<ext>` (a public file) was the raw upload, with camera data and the GPS position. It is now re-encoded in its own format (JPEG quality 95, PNG, WebP quality 95) after the orientation is applied to the pixels; GIF is left as uploaded to keep its animation. A file that cannot be decoded is refused with `INVALID_IMAGE`.
- Test: `tests/integration/media-original-metadata.test.ts` (a JPEG with GPS EXIF and an orientation tag, a PNG and a WebP; failed before). Media editing and revision tests still pass.

## 2026-12-20 — Login CSRF: account endpoints check the request's origin even without a session (on `release/core-fixes-2026-12-20`)
- Security follow-up F2. The same-origin guard only ran when a session cookie was present, so another site could submit a form to `/api/v1/auth/login` (or register, password reset, the second-factor step) and sign the visitor in to the attacker's account. Requests to `/api/v1/auth/*` are now checked without a session too: a foreign `Origin`/`Referer`, `Origin: null` or `Sec-Fetch-Site: cross-site` gets `403`; requests with no such headers (curl, apps) and same-site ones pass, and the allowed `CORS_ORIGIN` hosts still work.
- Test: `tests/integration/auth-csrf.test.ts` (five endpoints × three kinds of foreign request, failed before; same-site and header-less requests still work; reads are not affected). Auth, 2FA, reset and passkey tests still pass.
- Not done here: `express.urlencoded` is still on every route (a form POST reaches handlers that expect JSON); it matters less now that the account endpoints are checked.

## 2026-12-20 — Two-factor lockout across tickets (on `release/core-fixes-2026-12-20`)
- Security follow-up F1. Each login ticket allowed 5 code guesses, and an attacker who knew the password could ask for more tickets, so the 6-digit code could be guessed at about 100 tries per hour per account. Wrong codes are now counted per account across tickets (`recordFailedTotpCode`, window 1 hour). After 15 (`MAX_FAILED_CODES`) two-factor sign-in for that account is paused for an hour: `POST /login` with the right password and `POST /login/totp` answer `429 MFA_LOCKED`. A correct code clears the count. Looking at the lock never extends it. The lock lives in shared state (also across servers in db mode).
- Tests: `tests/unit/totp-lockout.test.ts` (threshold, hour, per account, clearing; with a clock) and `two-factor.test.ts` (the route answers MFA_LOCKED).
- Open: the CLI `user:reset-2fa` does not clear a running server's lock (it waits out the hour); email the owner when a lock starts.

## 2026-12-20 — Adding a way to sign in needs the current password (on `release/core-fixes-2026-12-20`)
- Security follow-up F4 (audit F14). Starting 2FA setup (`POST /auth/totp/setup`), creating an application password (`POST /auth/app-passwords`) and starting a passkey registration (`POST /auth/passkeys/register/options`) now need `password` (the current one) in the body: a stolen or left-open session alone can no longer plant a lasting way back in. Missing → `403 PASSWORD_REQUIRED`; wrong → `403 PASSWORD_INCORRECT` (403, not 401, so the browser does not treat it as an expired session); the three endpoints share the 2FA rate limiter. Admin: the prompt dialog has a `secret` option (password field), used when turning on 2FA, creating an application password and adding a passkey, and Users now shows the error when creating an application password fails.
- Tests: `tests/integration/credential-reauth.test.ts` (no password, wrong password, right password on all three; nothing is created; the session survives). Seven older test files now send the password.
- Open: email the user when a way to sign in is added, and end their other sessions (the rest of audit F14); the 2FA enable step and deleting credentials are unchanged.

## 2026-12-20 — Field patterns that could hang the server are refused (on `release/core-fixes-2026-12-20`)
- Security follow-up F14. A Model Builder field `pattern` is a regular expression run against what visitors send; `(a+)+$` on a short input can keep the server busy for minutes. `services/schema/safe-pattern.ts` (`unsafePatternReason`) refuses, when the model is saved, a repeated group that repeats or branches inside (`(a+)+`, `(a|aa)*`, `(\w+\s?)*`), back-references, look-around and named groups; ordinary patterns (classes, counted repeats, optional groups, `(?:…)`) stay valid. At run time a value longer than 10 000 characters is refused before the expression runs (one `refine`, not a separate length check that would still let the regex run).
- Test: `tests/unit/model-ddl.test.ts` "refuses field patterns that can hang the server on public input (F14)" (nine bad shapes, five look-around/back-reference cases, seven good patterns; failed before).
- Open: patterns saved before this change are not re-checked at load time (pre-release, no public sites).

## 2026-12-20 — The AI provider request is guarded (on `release/core-fixes-2026-12-20`)
- Security follow-up F15. The assistant called the admin-set provider address with a plain `fetch`: redirects were followed, nothing stopped it pointing at the server's own network, and an error showed 300 characters of the reply. `services/ai/ai-http.ts` now checks the address first (https only for public hosts; private, loopback and link-local addresses, written or resolved, are refused with `AI_PROVIDER_BLOCKED` unless the owner sets `MAYO_AI_ALLOW_PRIVATE_URLS=1`, for a model on their own network), never follows redirects, and error text is only a short message taken from a JSON error (the API key hidden), never a raw body.
- Test: `tests/unit/ai-http.test.ts` (public accepted; IPs, host names resolving to private addresses, localhost refused; opt-in; redirect option; error text). Assistant and proposal tests still pass.
- Open: the address is resolved before the request, not pinned to that answer (DNS rebinding is a narrow remaining gap; webhooks use a pinned request).

## 2026-12-20 — Marketplace: https catalogue, no redirects, package must match its entry (on `release/core-fixes-2026-12-20`)
- Security follow-ups F16 (first part) and F17.
- F17: `MARKETPLACE_URL` must be `https://` (plain http only for localhost, 127.0.0.1 and [::1], used in development and tests): `INSECURE_MARKETPLACE_URL` otherwise. The catalogue fetch uses `redirect: 'error'`. At start-up a custom catalogue with an empty `MAYO_MARKETPLACE_KEYS` logs a warning that its packages are checked by hash only.
- F16: the signature covers the ZIP's bytes only, so before installing, `assertPackageMatchesCatalog` reads the package's own `plugin.json`/`theme.json` and refuses (`PACKAGE_MISMATCH`) when its slug or version differs from the catalogue entry. That stops another package signed by the same publisher, or an older signed version, from being installed under a newer entry. A package with no readable manifest is left to the installer.
- Tests: `tests/unit/marketplace-package-binding.test.ts` (five cases) and two new cases in `marketplace-offline.test.ts` (failed before); the marketplace, licence and official-key integration tests still pass.
- Open: signing the catalogue metadata itself (`{slug, kind, version, sha256}` as canonical JSON) so a compromised catalogue cannot lie about a version; that changes the signing tool and the published catalogue, so it needs a coordinated release.

## 2026-12-20 — SECURITY.md brought up to date (on `release/core-fixes-2026-12-20`)
- Security follow-up F18 plus the facts of this branch: the upload scanner is advisory (the sandbox and permissions are the real limits), the account endpoints are origin-checked without a session, the per-address login budget, the two-factor lockout, the password check before adding a way to sign in, same-speed password-reset answers, the guarded AI provider address (`MAYO_AI_ALLOW_PRIVATE_URLS`), marketplace rules (https catalogue, no redirects, a package must match its entry, hash-only when no keys), safe search snippets and metadata-free originals.

## 2026-12-20 — The admin menu hides editor-only screens from lower roles (on `release/core-fixes-2026-12-20`)
- Security follow-up F20 (first part). Forms and Comments need an editor-level role on the server (`requireEditorLevel`), but the menu showed them to authors, who then got 403s. The menu items carry `editorLevel` and `isNavItemVisible` applies the same rule as the server. Test: `tests/unit/admin-nav.test.ts` (failed before: Forms and Comments were visible to an author).
- Open from F20: refusing JavaScript MIME types when serving theme assets as a second line of defence (needs a per-theme "installed by" record).

## 2026-12-20 — Compression and long caching for hashed files (on `release/core-fixes-2026-12-20`)
- Weak-spots quick wins G2 and G3 (owner decision: no new package). `middleware/compression.ts` compresses text answers (HTML, JSON, CSS, JavaScript, SVG, XML) with brotli or gzip from `node:zlib` when the browser accepts it (`q=0` honoured), including streamed answers and handlers that give their headers to `writeHead` (Astro's page handler). It leaves alone: images and other compressed types, an answer that already has a `Content-Encoding`, `Cache-Control: no-transform`, range requests, HEAD, 204/304 and answers under 1 KB; it adds `Vary: Accept-Encoding`. The compressor's `drain` is passed on to the response so a file piped into it does not stall (found by the integration test timing out; the unit test now pipes 40 000 chunks and fails without that line).
- Files named after their content (`/admin-assets/assets/*-<hash>.js`, `/_astro/*.<hash>.css`) get `Cache-Control: public, max-age=31536000, immutable`; `index.html` keeps the normal rule.
- Tests: `tests/unit/compression.test.ts` (5) and `tests/integration/static-caching.test.ts` (3, on the built app).

## 2026-12-20 — "Forgot password" says so when the site cannot send email (on `release/core-fixes-2026-12-20`)
- Weak-spots quick win G6. With no mail setup the reset request used to answer "we sent a link" and send nothing. Now it says the site cannot send email yet and points to the administrator or `mayo user:reset-password <username>`; the words are the same for every account, so nothing about which accounts exist is revealed. `GET /api/v1/tools/dashboard-stats` returns `emailConfigured`, and the dashboard shows admins a notice (set `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`).
- Tests: `password-reset.test.ts` (new case, failed before) and `wordpress-parity.test.ts` (`emailConfigured` false on the test site).
- Not done from the quick wins: G7 (keep a plugin active across an update when its permissions did not grow: needs re-activation in both the upload route and the marketplace service), G8 (start plugins in parallel: no good way to test it here), G9/G10 (one `apiMeta()` and one `getDbPath()`: wide mechanical edits), G4/G5 (site URL in setup, canonical and `og:url`) which belong with the SEO work, and the small editor items in G11.

## 2026-12-20 — The remaining core items (branch `fix/core-remaining-2026-12-20`)
- **Compression fix first (PR #114 CI):** the new compression middleware also compressed `text/event-stream`, so the live-reload event never reached the browser (the live-reload test failed on ubuntu and windows). Event streams are now never compressed. Test: `compression.test.ts` (failed before); the live-reload test fails without the fix and passes with it.
- **F16 rest, catalogue entry signatures:** optional `metaSignature` per catalogue entry (price, buy link, name, permissions, download address); an entry that does not verify against a trusted key is dropped (`withoutForgedEntries`). `mayo marketplace:sign-entry`. Entries without it are still listed, so the store can adopt it step by step. The live store does not sign entries yet; that needs the private key off the server (sign when the catalogue changes). Test: `marketplace-entry-signature.test.ts`.
- **F20 rest, JS from theme assets:** closed as already covered. Every theme install path (upload route and marketplace) requires `plugins:manage` before extraction, and an upload with script files is refused without it, so a MIME block at serve time would only break legitimate Astro themes.
- **G4/G5, canonical and `og:url`:** `getCanonicalUrl()` (`services/content/canonical-url.ts`, exported from `mayocms/theme`) builds the page address from `SITE_URL` instead of the request; `MayoHead` and the default theme print `<link rel="canonical">` and `og:url` from it. Startup warns when `NODE_ENV=production` and `SITE_URL` is still a local address. Tests: `canonical-url.test.ts`, `theme-zero-js-og.test.ts`. Not done: asking for the site URL in the setup wizard (it lives in `.env`, which the wizard does not write).
- **G11:** warning before closing the tab with unsaved changes in the post editor (`admin/editor/unsaved-guard.ts`, test `unsaved-guard.test.ts`); featured image box in the editor and `featuredImageId`/`featuredImageUrl` in the single-post API (`post-featured-image.test.ts`); revisions kept to the newest 50 per post (`revision-retention.test.ts`, fails without the pruning); `npm run clean` (`scripts/clean.mjs`, removes build output only); `mayo user:reset-password <user>` generates and prints a password when none is given (`task8-fixes.test.ts`).
- **Decided not to do (owner can overrule):** G7 (keeping a plugin active across an update: it re-activates code on two paths, the upload route and the marketplace service, next to the permission consent flow; not worth the risk for a convenience), G8 (parallel plugin start: no reliable test), G9/G10 (wide mechanical refactors with no user-visible gain).
- **Open, needs the owner:** `npm audit --omit=dev --audit-level=moderate` reports 5 moderate advisories (css-what via the Astro toolchain, `@astrojs/node`); fixing them means upgrading dependencies. CI stays at `--audit-level=high` until then.

## 2026-12-20 — Default SEO, step 1 (branch `feat/default-seo`)
- Roadmap item "default SEO" (meta, Open Graph, JSON-LD, sitemap, robots, canonical, RSS, redirects). Most already existed; this step fills the gaps. `src/shared/seo.ts` is the one place for structured data and robots.txt: an Article gets `dateModified`, `image`, `mainEntityOfPage` and a publisher logo; the home page gets a `WebSite` with a site-search action; `article:published_time` and `article:modified_time` meta; `robots.txt` now also disallows `/admin`, `/api/`, `/setup` and `/search`; search results and 404 pages answer with `X-Robots-Tag: noindex, follow`. `MayoHead` (starter themes) and the default theme's `SEO.astro` both use it, so a theme author gets it without extra work; `modifiedAt` is a new optional prop on both.
- Tests: `tests/unit/seo.test.ts`, and a new case in `theme-zero-js-og.test.ts` (article data, robots, noindex on search and 404, none on a normal post).
- Open for SEO: a per-site "discourage search engines" switch, an image sitemap, and `og:locale`.

## 2026-12-20 — Vercel edition (branch `feat/default-seo`, same branch as the SEO step)
- Turns the throwaway `spike/vercel` into a real template. `vercel.json`, `api/index.mjs` (the site as one function), `api/cron.mjs` (scheduled posts and queued jobs from Vercel Cron, refused without `CRON_SECRET`), `api/_boot.mjs` (shared start-up). Differences from the spike: no hardcoded demo setup code (`MAYO_SETUP_TOKEN` is required; `DATABASE_URL` is required unless `MAYO_DEMO=1`), a missing setting shows a plain page that names it, and a failed start shows no stack trace (it goes to the function log).
- `restoreInstalledMarker()` (`services/installer/health-check.ts`, called at the start of `createApp`): the "installed" marker is a file, but a function's disk is wiped; when the marker is missing and the database already has a super-admin, the marker is written back, so setup stays locked. Also closes a hole on normal servers: deleting `data/installed.lock` by accident no longer lets a stranger with the setup code run setup again. A fresh site creates nothing. Tests: `installed-marker-restore.test.ts` (fails without the call), `vercel-functions.test.ts`.
- Docs: `docs/site/.../deploy/vercel.mdx` with the Deploy button and the limits (uploads need S3 storage, uploaded themes/plugins and one-click updates do not apply, Cron is daily on the free plan).
- Not verified here: a live deploy with a real Postgres database (needs a Neon/Vercel database, which needs the owner's approval to create). The existing throwaway Vercel project `mayocms` will now show the "not ready" page until it gets the three variables.

## 2026-12-20 — Vercel: set up on your own computer first; "allow search engines" now works
- Owner's idea, adopted: run the one-time `/setup` on your own computer against the hosted Postgres or MySQL database, then deploy to Vercel with the same `DATABASE_URL`; the site is already installed (the marker comes back from the database). So `MAYO_SETUP_TOKEN` is no longer required on Vercel (without it a random code nobody knows keeps `/setup` shut); `DATABASE_URL` is, and the page says SQLite cannot work there. `vercel.mdx` rewritten around this order.
- The Settings checkbox "Allow search engines to index this site" (`blog_public`) was saved but never used. Now off means `robots.txt` is `Disallow: /` (no sitemap) and public pages answer `X-Robots-Tag: noindex, nofollow` (`services/content/search-visibility.ts`, 5 s cache reset on save). Test in `theme-zero-js-og.test.ts`.

## 2026-12-20 — Render blueprint (branch `feat/render-deploy`)
- `render.yaml` (web service, free plan, `npm ci && npm run build`, `npm start`, health check `/api/v1/setup/health`, `DATABASE_URL` pasted in the dashboard, `MAYO_SETUP_TOKEN` generated there) and the docs page `deploy/render`. Same rule as Vercel: SQLite cannot work on a host whose disk is wiped, so set up once on your own computer against a hosted Postgres/MySQL database, then deploy with the same `DATABASE_URL`. Master plan M5 reopened as partly done (Vercel, Render).
- Test: `deploy-files.test.ts` (render.yaml uses real scripts and holds no secret; vercel.json functions exist and the cron is at most daily, which the free plan requires).
- Not verified: a live Render deploy (needs a Render account and a database). `NODE_VERSION: "26"` is an assumption about Render's supported versions: if the build says it cannot find Node 26, set it to the newest it lists and tell the owner.

## 2026-12-22 — SEO step 2: image sitemap (branch `feat/seo-image-sitemap`)
- `sitemap.xml` now lists a post's featured image as `<image:image><image:loc>` (Google image sitemap namespace), joined from `media_assets` in the same query; only `image/*` files, path segments URL-encoded. `og:locale` is on `feat/seo-og-locale`.
- Test: `sitemap.test.ts` (image entry present, PDF featured file skipped); fails without the change. Server typecheck and eslint clean. Not run: full suite, Postgres/MySQL.

## 2026-12-22 — Task queue and start-up rules for the next agent (branch `docs/task-queue`)
- New **`docs/TASKS.md`**: the one list of what to do next (Ready now R1–R7 with "done when", Waiting on the owner W1–W11 with what to ask, Needs the owner's PC, Done recently) and the rules for every task (branch, test first, local checks, one PR, merge only when green, never add dependencies or create accounts without asking, nothing private in this repo).
- `AGENTS.md` (loaded by `CLAUDE.md`) now starts with a "Start here" list: pull, read `TASKS.md`, skim this log, check open PRs, take the first free Ready task and keep going, update both files before stopping. The slash command `/next-task` (`.claude/commands/next-task.md`) runs those steps.
- This file stays the history; its old "Next tasks" block is marked OLD and points to `TASKS.md`.
- Test `tests/unit/agent-docs.test.ts`: CLAUDE.md imports AGENTS.md, every repository link in AGENTS.md exists, `TASKS.md` keeps its sections, the command file exists, no key-like text in the queue.
- Open: R1 (merge #143) is the first task a new session will pick up.

## 2026-12-22 — Owner's ecosystem direction recorded (branch `docs/task-queue`)
- The owner wants a full ecosystem anyone can use: many themes (Shopify-like range, built on Astro), and our own equivalents of the most popular WordPress plugin kinds (store like WooCommerce, membership, LMS, payment gateways and the add-ons that extend them), plus a developer programme. Decision: **re-implement with our own names and code, never copy** (WooCommerce and the others are PHP/GPL, cannot run here, and their names and branding are not ours), free basics in the public repo, full suites and premium themes paid and private (`mayo-premium`).
- `docs/TASKS.md` now has R2 (plugin platform readiness: gateway API, HTML email, protected downloads, theme integration, plugin dependencies, background work, members), R3 (developer kit and docs), R4 (free plugin and theme collection in this repo). The paid suites are listed under "Needs the owner's PC". W12 asks the owner to confirm the free/Pro split and the first plugin.
## 2026-12-22 — branch `feat/email-on-credential-change` (F4/F14 leftover)

### What was done
- New `services/auth/credential-notice.ts`: `notifyCredentialChange()` emails the account owner in the background (never blocks or fails the request) with the site title, what changed and when.
- Called after: password change (`PATCH /auth/profile`, and an admin setting a password via `PATCH /users/:id`, sent to the address on file before the update), 2FA turned on/off, a new application password, a new passkey (`routes/auth.ts`, `routes/users.ts`).

### Verified
- New `tests/integration/credential-change-email.test.ts` (3 tests: app password, 2FA on/off, password change but not a failed attempt; all 3 fail without the route changes). `password-change-sessions`, `credential-reauth`, `patch-keeps-fields`, `password-reset` pass. `members.test.ts` has 1 failure that also fails on origin/main (theme page render, needs a build). `tsc` server clean, eslint clean on changed files. Passkey notice not covered by a test (needs a WebAuthn attestation fixture).

### Open
- Merging with `fix/2fa-enable-end-other-sessions` touches the same `totp/enable` handler (trivial conflict).

## 2026-12-22 — branch `feat/email-on-wrong-2fa` (F1 leftover, stacked on `feat/email-on-credential-change`)

### What was done
- `redeemLoginTicket()` takes an optional `onWrongCode(userId, attempt)` callback (`services/auth/totp-service.ts`).
- `POST /auth/login/totp` uses it to email the owner (`notifyCredentialChange(..., 'totp-wrong-code')`) on the first wrong code of each login ticket, so one sign-in attempt sends one mail; tickets per account are already limited (10 per 15 min).

### Verified
- New test in `tests/integration/credential-change-email.test.ts` (two wrong codes on one ticket send exactly one mail; fails without the route change). `two-factor.test.ts` 7/7. `tsc` server clean, eslint clean on changed files.

### Open
- Needs `feat/email-on-credential-change` merged first (same PR or after it).
## 2026-12-22 — Catalogue `mayo` range (branch `feat/marketplace-mayo-range`)
- Weak-spots quick win 11 (rest) / K2: `MarketplaceItemSchema` takes an optional `mayo` range. `updateStatus()` no longer offers an update that needs a newer Mayo (`incompatible` says why); `installOrUpdateFromMarketplace` refuses with `INCOMPATIBLE_MAYO` (409) before the download. An unreadable range counts as not fitting, so one newer entry never breaks the whole catalogue. Documented in `docs/extension-api.md`.
- Test: `tests/unit/marketplace-mayo-range.test.ts` (3, all fail without the fix); marketplace integration + `mayo-range.test.ts` pass; server tsc clean.
- Open: admin Marketplace/Updates views could show the `incompatible` text; `changelog`/`versions[]` and rollback (K2) still open.

- Follow-up to the optional `mayo` range (PR #138): Admin → Marketplace now shows why a newer release is not offered ("Installed 1.0.0. Version 2.0.0 needs a newer Mayo: …") in amber, instead of a plain "Installed 1.0.0". The text comes from `installStatusText()` in `src/admin/marketplace-status.ts`; the view keeps the `incompatible` field the updates API already returns. Test: `tests/unit/admin-marketplace-incompatible.test.ts` (3/3, fails without the change); admin typecheck and eslint clean. Stacked on `feat/marketplace-mayo-range`.

## 2026-12-22 — Home feed shows blog posts only (branch `fix/home-feed-posts-only`)
- Weak-spots quick win 17 (part) / G11 "default theme home shows posts only": `getHomeFeedPosts()` in `public-content-service.ts` returns the 12 newest published `post` items. The default theme (`src/client/pages/index.astro`), HTML themes (`theme-service.ts`) and the `index` route given to Astro themes (`route-resolver.ts`) all use it, so pages and custom post types no longer fill the home page. Documented in `docs/extension-api.md` §2.2.
- Test: new case in `tests/integration/route-resolver.test.ts` (fails without the change: the feed held `mug` and pages); server tsc clean; eslint 0 errors. `archive-paging.test.ts` "50 posts a page" fails on `main` too (needs a fresh `dist` build), not related.
- Open from quick win 17: "Older posts" paging link on the home page and the public footer "Admin" link.

## 2026-12-22 — Home "Older posts" paging (branch `feat/home-older-posts`, stacked on `fix/home-feed-posts-only`)
- Weak-spots quick win 17 (part): the home feed pages with `?page=N` (12 per page, `getHomeFeedPage()` in `public-content-service.ts`, same clamp as archives). The `index` route now carries `page` and `hasNextPage` for Astro themes; the default theme (`index.astro` and the Astro-router fallback) shows "Newer posts" / "Older posts" links. The page cache already keys on `page`. Documented in `docs/extension-api.md` §2.2.
- Test: new case in `tests/integration/route-resolver.test.ts` (fails without the change); route-resolver 3/3; server tsc clean; eslint 0 errors.
- Open from quick win 17: the public footer "Admin" link (drop it or put it behind a setting: owner's call on which).

## 2026-12-22 — branch `fix/cli-reset-password-end-sessions`

- Edge case from the quality review (Next tasks Open #1): `mayo user:reset-password` changed the password but left every session alive, so whoever held an old session cookie stayed signed in (the emailed reset link already deletes sessions). The CLI now deletes all of the user's sessions after the reset (`src/server/cli.ts`). CLI reference doc updated (`[newPassword]` is optional, sign-out noted).
- Verified: new `tests/integration/cli-reset-password-sessions.test.ts` (fails without the fix: old cookie still gets 200 from `/auth/me`), `task8-fixes` and `inkastra-parity` pass; `tsc` server and eslint on the changed files clean.
- Open: `user:reset-2fa` does not end sessions either (lower risk: the password is unchanged); decide whether it should.

## 2026-12-22 — CLI `user:reset-password --stdin` (branch `feat/cli-reset-password-stdin`, stacked on `fix/cli-reset-password-end-sessions`)
- Weak-spots G11 "CLI `user:reset-password` reads the password from a prompt, not argv": `--stdin` reads the new password (first line, `\n` or `\r\n`) from standard input, so it stays out of shell history and the process list; the output never echoes it. Leaving the password out still generates and prints one. `runCli` takes an optional `readStdin` for tests. Help text, `docs/site` CLI reference, setup-wizard tip and users-and-roles page updated (they no longer suggest a password on the command line).
- Test: two cases in `tests/integration/cli-reset-password-sessions.test.ts` (the `--stdin` one fails without the change); 3/3 pass. `cli-startup.test.ts` fails the same way without the change (needs a built `dist`), not related.
- Open: an interactive hidden prompt (TTY) was not added; `--stdin` covers scripts and `read -s` piping without a new dependency.
## 2026-12-21 — SEO step 2: `og:locale` (branch `feat/seo-og-locale`)
- `toOgLocale()` / `ogLocales()` in `src/shared/seo.ts`: the page language (`mayoLang`) becomes `og:locale` (`pt-BR` → `pt_BR`), and each other translation becomes one `og:locale:alternate`; invalid tags print nothing. Used by `MayoHead` (starter themes) and the default theme's `SEO.astro` (new optional `locale` prop, passed by `ThemeLayout`).
- Test: `tests/unit/seo.test.ts`. Server typecheck clean; `astro check` shows only the existing `mayocms/theme` resolution errors when `dist` is not built. Not run here: integration tests (need a build).
## 2026-12-22 — branch `fix/2fa-enable-end-other-sessions` (F4 leftover)

### What was done
- `POST /api/v1/auth/totp/enable` (`routes/auth.ts`) now deletes the user's other sessions after 2FA is turned on, keeping the current browser session (same pattern as a password change). A session stolen before 2FA no longer outlives it.

### Verified
- New `tests/integration/totp-enable-sessions.test.ts` (fails without the fix: old session still 200). `two-factor.test.ts` and `credential-reauth.test.ts` pass. `tsc` server clean, eslint clean on changed files. Full suite and build not run (low-memory server).

### Open
- F4: email the user on credential changes.
## 2026-12-22 — Admin a11y: grouped custom fields are labelled (branch `fix/admin-a11y-custom-field-groups`)
- Multiselect, relation and repeater custom fields have no single control for `<label for>`, so their visible label was not tied to anything. The label now has id `cf-<key>-label` and the field's container is `role="group"` with `aria-labelledby` pointing at it (`CustomFieldInput.tsx`, `PostEditorView.tsx`).
- Test: `admin-custom-field-group-a11y.test.tsx` (2/2 fail without the fix). Admin typecheck and eslint clean.


## 2026-12-21 — Admin dialog accessibility (branch `fix/admin-a11y-labels`, part of Open #1)
- `components/Dialog.tsx`: a prompt with no `label` had an input with no accessible name (placeholder only); it is now named by the dialog title (`aria-labelledby`). Required fields in form dialogs now carry `aria-required`, so screen readers announce them (the red `*` is visual only). `DialogView` is exported for tests.
- Test: `tests/unit/admin-dialog-a11y.test.tsx` (static render with `react-dom/server`); 2 of 3 cases fail without the fix. Admin typecheck and eslint on the changed files are clean. Not run: full suite and build (low-memory machine).
- Still open: on a missing required field the form dialog does not move focus to it or set `aria-invalid` (needs an interaction test, e.g. a DOM test environment).

## 2026-12-21 — branch `fix/admin-a11y-media-alt-label` (media ALT label)

### What was done
- Media library: the "ALT Text" label was not tied to its input. Moved the field into an exported `AltTextField` component in `MediaLibraryModal.tsx` that links label and input with `useId` (`htmlFor`/`id`).

### Verified
- `tests/unit/admin-media-alt-label-a11y.test.tsx` passes, and fails when `htmlFor` is removed. `tsc` (admin) and eslint clean on the changed files. Full suite and build not run (small server).

### Open
- Rest of the quality review (Open #1); SEO image sitemap.

## 2026-12-21 — Admin input labels (branch `fix/admin-a11y-media-labels`, part of Open #1)
- Text inputs that had only a placeholder now have an accessible name (`aria-label`): media library search, content list search, dashboard Quick Draft title and content, Tools content search. The decorative search icons are `aria-hidden`.
- Test: `tests/unit/admin-input-labels-a11y.test.tsx` (static render); all 4 cases fail without the fix. Admin typecheck and eslint on the changed files are clean. Not run: full suite and build (low-memory machine).
- Still open: the media ALT text `<label>` is not tied to its input (`htmlFor`/`id`); it only renders after a file is selected, so it needs a DOM interaction test. App password and passkey name inputs in `UsersView.tsx` and the theme file editor textarea also lack names.

## 2026-12-21 — Users view input labels (branch `fix/admin-a11y-users-labels`, part of Open #1)
- The application password name and passkey name inputs in `UsersView.tsx` had only a placeholder; they now have an `aria-label`. The theme file editor textarea already had one (no change).
- Test: `tests/unit/admin-users-input-labels-a11y.test.tsx` (static render); both cases fail without the fix. Admin typecheck and eslint on the changed files are clean. Not run: full suite and build (low-memory machine).
- Still open: the media ALT text `<label>` is not tied to its input (`htmlFor`/`id`).

## 2026-12-22 — branch `fix/cli-reset-2fa-end-sessions`

- Edge case from the quality review (Next tasks Open #1): `mayo user:reset-2fa` turned off two-factor login but left every session alive, so a session on the lost (maybe stolen) phone stayed signed in. The CLI now deletes all of the user's sessions after turning 2FA off (`src/server/cli.ts`); the password is unchanged. CLI reference doc updated.
- Verified: new `tests/integration/cli-reset-2fa-sessions.test.ts` (fails without the fix: old cookie still gets 200 from `/auth/me`); `tsc` server and eslint on the changed files clean.
## 2026-12-22 — Marketplace refuses downgrades (branch `fix/marketplace-no-downgrade`, F16 remainder)
- `installOrUpdateFromMarketplace` reads the installed plugin/theme manifest version and refuses an older catalogue version with `DOWNGRADE_REFUSED` (409) before downloading, unless `allowDowngrade: true` (also accepted by `POST /api/v1/marketplace/install`). Stops a catalogue rolling a site back to an older, still validly signed release.
- Test: `tests/unit/marketplace-no-downgrade.test.ts` (2 of 3 fail without the change). tsc server + eslint clean. No admin UI for `allowDowngrade` yet.

## 2026-12-22 — branch `fix/docs-cli-gaps` (Open #1, doc gaps)

- `docs/site/.../reference/cli.mdx` was missing `update:check`, `update`, `update:status`, `update:rollback` and `marketplace:sign-entry`, and showed `user:reset-password` with a required password (the CLI generates one when left out). Added an Updates section and the missing rows.
- New `packages/core/tests/unit/cli-docs.test.ts`: every namespaced command printed by `mayo --help` must appear in the CLI reference (fails on `main` with the 4 missing commands).
- Verified: `npx vitest run tests/unit/cli-docs.test.ts` 2/2 pass, 2/2 fail without the doc change; eslint clean.

## 2026-12-22 — branch `fix/docs-env-vars` (Open #1, doc gaps)

- `docs/site/.../develop/configuration.mdx` did not list `MAYO_SETUP_TOKEN`, `MAYO_SUPERVISOR`, `MAYO_UPDATE_URL`, `MAYO_AI_ALLOW_PRIVATE_URLS` and `PAYMENTS_PROVIDER`, which the server reads. Added rows.
- New `packages/core/tests/unit/env-docs.test.ts`: every `process.env.X` / `env.X` read under `packages/core/src` and every key of the env schema must appear on the configuration page (fails on `main` with the 5 missing). Excluded: `MAYO_SUPERVISED` (internal) and the `RAZORPAY_*` keys (F13, owner).
- Verified: `npx vitest run tests/unit/env-docs.test.ts` 1/1 pass, fails without the doc change; eslint clean.

## 2026-12-22 — branch `fix/env-example-gaps` (Open #1, doc gaps)

- `packages/core/.env.example` did not mention `STORAGE_PROVIDER`, the six `S3_*` keys, `PASSKEY_RP_ID`, `PASSKEY_USER_VERIFICATION`, `MARKETPLACE_URL`, `MAYO_UPDATE_URL`, `MAYO_SUPERVISOR` and `STRIPE_API_VERSION`. Added them (optional ones commented out, defaults unchanged).
- New `packages/core/tests/unit/env-example.test.ts`: every env var the server reads must appear as `KEY=` (or `# KEY=`) in `.env.example` (fails on `main` with the 15 missing). Excluded: `MAYO_SUPERVISED` (internal), `MAYO_SITE_DIR` (shell only), `PAYMENTS_PROVIDER` and `RAZORPAY_*` (F13, owner).
- Verified: `npx vitest run tests/unit/env-example.test.ts` 1/1 pass, fails without the `.env.example` change.
## 2026-12-22 — Admin: upload scanner shown as advisory (branch `fix/admin-scanner-advisory`)
- F18 leftover: the Themes and Plugins screens now say the upload scan is a heuristic, not a guarantee (same wording as SECURITY.md). The theme badge "Static Scan Passed" is now "No scan warnings" with that note as its tooltip (`admin/components/ScanNotice.tsx`).
- Test: `tests/unit/admin-scanner-advisory.test.tsx` (3/3; fails without the change). Admin typecheck clean.


## 2026-12-22 — branch `fix/theme-editor-scan-wording`

Open #1 (quality review): the theme file editor said every save is "security-scanned", which promises more than the heuristic scanner gives (SECURITY.md, "The upload scanner is advisory"). Now it says saves are checked by the scanner (a heuristic, not a guarantee) and saves with critical findings are refused, which is what `saveThemeFile` does. Test `tests/unit/theme-editor-scan-wording.test.ts` (2/2, fails without the change); admin `tsc` clean. Open: nothing new.

### 2026-12-22 - compareSemver handles pre-release tags

Weak-spots quick win 11 (K2): `compareSemver` split `1.0.0-rc.1` on dots, so it ranked above `1.0.0` and a release candidate could hide the real release from the update check; build metadata (`+build.5`) also counted as a version part. It now follows semver precedence (release > its pre-releases, numeric identifiers as numbers, build metadata ignored). Test `tests/unit/semver-prerelease.test.ts` (3/3, fails without the change); marketplace tests 22/22, server `tsc` clean. Open: `mayo` field on `MarketplaceItemSchema`.

## 2026-12-22 — The 22 open PRs combined into one (branch `release/combined-prs-2026-12-22`)
- PRs #119–#142 (the server session's work) were reviewed and merged here as one branch, so one CI run and one merge replace 22: #120 (contains #119), #139 (contains #138), #141 (contains #140), #142 (contains #130), and #122–#129, #131–#137. They all appended to this log, so the entries above were joined by hand; the three code conflicts (`routes/auth.ts`: 2FA enable now ends other sessions and then sends the notice; `marketplace-service.ts`: the incompatible-Mayo check runs before the downgrade check; `reference/cli.mdx`) kept both sides.
- Review change: the "correct password, wrong 2FA code" email (#120) is sent on the **third** wrong code of a sign-in, not the first (`WRONG_CODE_NOTICE_AT` in `routes/auth.ts`), so one typo by the real owner sends nothing. The test sends two wrong codes (no mail) and a third (one mail).
- Open decision for the owner: the home feed now lists blog posts only (#140/#141). A site whose front page was made of pages or custom post types shows an empty home page with no fallback. Left as built and documented here.
- Not in this change: the `.env.example` still lacks `PAYMENTS_PROVIDER` (the Razorpay variables are left out on purpose, Razorpay is skipped).
- macOS jobs on those PRs were red for 15 minutes to over an hour on docs-only PRs too: runner availability, not code. Re-run them if they repeat.

## 2026-12-22 — Unsaved editor changes: ask on in-app navigation too (branch `fix/admin-unsaved-in-app-nav`)
- The G11 guard only covered closing or reloading the tab (`beforeunload`). Clicking a sidebar link moves pages with `pushState`, which fires no `beforeunload`, so unsaved post edits were dropped silently. `confirmLeave()` (`admin/editor/unsaved-guard.ts`) asks first; the admin router's `navigate` calls it and stays put when the user says no. Not covered: the browser Back button (`popstate` cannot be cancelled).
- Test: `unsaved-guard.test.ts` (3 new cases, fail without the fix).
## 2026-12-22 — CI: per-system runs only on a full run (branch `ci/skip-mac-ubuntu`)
- Owner's request, twice: macOS and Ubuntu, then Windows too, were too slow (macOS jobs waited 15 minutes to over an hour for a runner and were cancelled, on docs-only PRs too). New switch `allos` (job `changes`): true only on the weekly schedule, a manual run, or a pull request labelled `full-ci`. On a normal pull request the `test`, `install` and `installer` jobs do nothing and pass in seconds; Linux still runs lint, build and typecheck; the database suites, browser tests and audit still run when their files change.
- A skipped job still needs a runner to report "passed", so every non-Linux matrix entry runs on a Linux runner when `allos` is off (its name stays `(windows-latest)` / `(macos-latest)`, which `main` requires). Every job name and every operating system stays in the matrix. Test: `tests/unit/ci-workflow.test.ts`.
- Trade-off, for the owner: a pull request is no longer tested on Windows, macOS or by the Linux suite in CI. The author runs the full suite locally before pushing (`AGENTS.md`, `docs/TASKS.md`), and the weekly run plus the `full-ci` label (add it before a release) cover the three systems. Production servers (Vercel, Render, Docker, VPS) run Linux, so do not skip the label before a release.

## 2026-12-22 — mysql2 security advisory (branch `fix/mysql2-advisory`)
- `npm audit --omit=dev --audit-level=high` (the CI `audit` job) started failing on **GHSA-f763-mv98-7rv9**: `mysql2` up to 3.24.6, SQL injection when the MySQL server runs in `NO_BACKSLASH_ESCAPES` mode. Mayo uses parameterised queries, so the risk was low, but the check blocks every full run.
- Fix: the lockfile now resolves `mysql2` to 3.27.0 (`npm update mysql2 --package-lock-only`). It is inside the declared range `^3.24.6`, so `package.json` did not change and no dependency was added; one sub-dependency (`named-placeholders`) that mysql2 no longer needs left the lockfile. The audit command exits 0 again. The real MySQL and MariaDB suites in CI are the check for the new minor version.
- Still open (needs the owner, task W2 in `docs/TASKS.md`): the 5 moderate advisories (`css-what` through the Astro toolchain).
- Also fixed here: `tests/integration/sitemap.test.ts` (added by the image-sitemap PR #121) failed on **Postgres** because its `media_assets` rows left out `variants_json`, which is `NOT NULL` on Postgres but nullable on SQLite and MySQL. #121 only ran the SQLite suites (the database jobs run when database files change), so `main` had a red Postgres run waiting. The test now sets `variantsJson`. Finding for the gap review (TASKS R2): column nullability differs between the three schemas (`media_assets.variants_json`); check the others and, where it matters, align them with a new migration (old ones are immutable).

## 2026-12-23 — Plugin and theme reference that cannot drift (branch `feat/docs-reference-drift`)
- TASKS R3 "reference list": `packages/core/tests/unit/reference-docs.test.ts` reads the lists from the source (exact plugin permissions, every core action fired with `fireHook`/`hooks.emit`/`enqueueHook`, every filter, model and plugin post-type field types, every theme API function) and fails when a docs page does not name one.
- Gaps it found and that are now documented: permission `site:session` (plugin-api reference), 9 model field types (`richtext`, `decimal`, `datetime`, `slug`, `email`, `url`, `belongsTo`, `manyToMany`, `computed`) in Post types and models, and 21 theme API helpers (Theme Builder layouts, block renderers, contrast, srcset, canonical URL) in the theme data API page. Hooks and filters were already complete.

## 2026-12-23 — Docs: build a theme in 30 minutes (branch `feat/docs-build-theme`)
- New tutorial `themes/build-a-theme.mdx` (sidebar under Themes): the **Paper** HTML template theme, step by step (`theme.json` with `type` and `mayo`, `index.html`, `post.html`, `archive.html`, `assets/style.css`, zip + upload), plus where plugin slots go.
- Tested as written: `tests/integration/docs-build-theme.test.ts` zips the page's own files, uploads and activates them, and checks the home page, a post, a post type archive and the stylesheet (placeholders, escaping, brand colour). Fails without the page.
- The theme dispatcher is only mounted next to a built Astro front end, so the test mounts `handleCustomThemeRequest` on its own server and does not need a build. Finding: a site without `dist/` cannot serve uploaded HTML template themes either; worth a look in the gap review.
## 2026-12-23 — Docs: "Your first plugin in 30 minutes" (R3 slice 3, branch `feat/docs-first-plugin`)
- New tutorial `plugins/first-plugin.mdx` + sidebar entry: build **Notice Bar** (settings form, `body:start` slot, `[notice]` shortcode, public REST route, packaging) in six steps.
- Test `tests/integration/docs-first-plugin.test.ts` takes `plugin.json` and `index.cjs` straight from the page, installs and activates them, saves settings and checks the route, the slot (`getSlot`) and the shortcode (WordPress API), so the tutorial cannot drift from the code (2/2; fails without the page).
- Next R3 slices: build a theme tutorial, package + publish, review guidelines, reference list, CONTRIBUTING + issue templates.
## 2026-12-23 — R3 slice 1: `plugin:pack` / `theme:pack` and a scaffold -> pack -> install test (branch `feat/scaffold-install-test`)
- New CLI commands `plugin:pack <dir> [--out]` and `theme:pack <dir> [--out]`: read the slug from `plugin.json` / `theme.json` and write a ZIP with every file under `<slug>/` (the upload layout). Dot files (`.env`, `.git`), `node_modules` and symlinks are left out. Documented in `reference/cli.mdx`.
- Test `tests/integration/scaffold-pack-install.test.ts`: a plugin scaffolded in an author folder is packed, uploaded (security scanner included), activated with its declared permissions and serves its route; a scaffolded HTML theme is packed, uploaded and activated; a folder without a manifest is refused. Fails without the commands.
- Note: `starter-kit.test.ts` "starter theme renders the home page" fails on the 1 GB server (placeholder page, no built dist) and on main too; the new test checks install + activation only and leaves rendering to that test.
- R3 next: plugin test recipe (`plugin:test` or a Vitest recipe), then the docs pages.

## 2026-12-23 — R3 slice 3c: "Package and publish" docs, tested as written (branch `feat/docs-package-publish`, stacked on #162)
- New page `plugins/package-and-publish.mdx` (sidebar: Plugins): scaffold, `plugin:pack`, `marketplace:keygen`, `marketplace:sign`, the catalogue entry, `marketplace:sign-entry`, the catalogue and the site's `.env`, plus the listing rules for the official catalogue.
- Bug found while writing it: sites verify `metaSignature` on the entry **after** the catalogue schema fills in defaults (`price`, `tags`, `author` ...) and drops unknown fields, but `marketplace:sign-entry` signed the raw file. A short `entry.json` signed fine and was then silently dropped from every site's marketplace as forged. `sign-entry` now validates the entry with `MarketplaceItemSchema` and signs the parsed form (same bytes as before for a full entry; a bad entry gets a clear error).
- Test `tests/integration/docs-package-publish.test.ts` runs the page's own `npm run cli --` lines and `entry.json`, serves the catalogue locally, trusts the printed key, and checks the entry is listed as signed, installs (signedBy) and serves its route. Fails without the fix (entry dropped).
- R3 next: review guidelines page, reference list (generated from code), CONTRIBUTING section + issue templates.
## 2026-12-23 — Plugin one-off jobs (branch `feat/plugin-jobs`)
- TASKS R2 item 6: `plugin-schedules` only had fixed intervals, so renewals, drip lessons and abandoned-cart mail (one run per order/member/cart at a given time) had no home. New, same `schedules` permission: `ctx.schedules.on(name, handler)`, `ctx.schedules.at(name, when, data)` (JSON up to 8 KB, at most a year ahead, 1000 pending per plugin) and `ctx.schedules.cancel(id)`. Jobs are stored in `site_settings` (`plugin_job:<slug>/<id>`, no migration), checked every minute, run once, retried after 5/10/20/40 minutes when the handler throws (5 tries), wait while the plugin is off and are deleted with the plugin. Docs: `plugins/schedules-and-mail.mdx`, plugin API reference.
- Test: `tests/integration/plugin-jobs.test.ts` (4/4, fails without the change); `plugin-p19.test.ts` 4/4.
- Open: several servers can run the same job twice (documented: make handlers safe to repeat; a claim/lock column would need a table); an admin list of pending jobs; notes for `docs/planning/implementation/ecosystem-platform.md` once #149 merges (that file is not on `main` yet).
## 2026-12-23 — Plugin dependencies, slice 1 (branch `feat/plugin-dependencies`)
- TASKS R2 item 5: `plugin.json` `requires: [{ slug, version? }]` (version = range in the `mayo` format). Switching a plugin on is refused (409 `PLUGIN_REQUIREMENTS_MISSING`) with a sentence saying which plugin is not installed, switched off or the wrong version; switching off or deleting a plugin an active plugin needs is refused (409 `PLUGIN_REQUIRED_BY_OTHERS`); at start-up required plugins start first (`services/plugins/plugin-dependencies.ts`). Extension points for add-ons already exist (`provides`, Hooks v2). Schema JSON + plugin API reference updated.
- Tests: `tests/unit/plugin-dependencies.test.ts` (4/4), `tests/integration/plugin-requires.test.ts` (1/1, fails without the route change); `plugin-schema.test.ts` passes.
- Open (next slice): re-uploading a base plugin deactivates it while add-ons stay on; marketplace install could offer to install the missing required plugins; admin Plugins list could show "needs X".
## 2026-12-23 — R2.2 HTML email for plugins, slice 1 (branch `feat/plugin-html-email`)
- `ctx.mail.send` now takes `text`, `html` or both. `html` (max 100 000 characters) goes through the strict content allowlist (`sanitizeEmailHtml` in `services/email/email-html.ts`): no scripts, styles, images, forms or attributes; links only to absolute http/https/mailto (relative and `//` links lose their href); HTML with nothing readable left is refused. Without `text`, a plain-text twin is built from the HTML (`htmlToText`, links as `label (url)`).
- The mailer sends `multipart/alternative` (base64 text + HTML parts, random boundary) when a message has `html`; plain messages are unchanged. Docs: `extension-api.md` §1.15. Tests: `tests/unit/email-html.test.ts`, new case in `tests/integration/plugin-p19.test.ts` (both fail without the change).
- Next slice: a template hook (site-wide email layout a theme or plugin can supply, applied to core and plugin HTML mail). Planning notes go into `ecosystem-platform.md` once PR #149 (which adds it) is merged.

## 2026-12-23 — R2.2 HTML email, slice 2: email layout filter (branch `feat/plugin-email-layout`, stacked on `feat/plugin-html-email`)
- New core filter `email_html` (`hooks:email_html`): plugins can wrap every outgoing HTML email (core and plugin) in a site-wide layout. Context is `{ subject }` only (the recipient is private). Applied in the mailer (`applyEmailLayout` in `services/email/mailer.ts`) before the transport; the result is sanitised again with `sanitizeEmailHtml`, and a non-string or empty result keeps the original HTML. Plain-text-only mail never runs it; the text twin is unchanged.
- `MayoFilterName` gains `email_html`; docs in `extension-api.md` (filters section). Test: `tests/unit/email-layout.test.ts` (2/2, both fail without the change).
- Next: R2.3 protected downloads (signed short-lived links).
## 2026-12-22 — R2 step 1: plugins can be payment gateways (branch `feat/plugin-payment-gateways`)
- New permission `payments:gateway` and `ctx.payments.gateway({ id, name, currencies }, { checkout, refund?, webhook? })`. The host keeps running gateways in `services/payments/gateway-registry.ts` (`"<plugin>/<id>"`, validated info, removed on deactivate) and runs their handlers in the plugin's process.
- Test `tests/unit/plugin-payment-gateways.test.ts` (3/3; all fail without the change). Docs: `extension-api.md` §1.18, notes and next slices in `docs/planning/implementation/ecosystem-platform.md`.
- Open (next slices): checkout through a gateway, public signature-checked webhook route, refunds through the gateway.

## 2026-12-22 — R2 step 2: checkout through a plugin gateway (branch `feat/plugin-gateway-checkout`, stacked on #149)
- `ctx.payments.checkout({ gateway: '<plugin>/<id>', ... })` stores the order (`provider 'gateway'`, new `gateway` column via `ensurePaymentTables`), calls the gateway's `checkout` and returns its URL. The URL must be https and the session id is namespaced `<key>#<id>`; a bad answer fails the order. One-time payments only; gateway orders are not refundable yet (slice 4).
- Test `tests/unit/plugin-gateway-checkout.test.ts` (4/4; all fail without the change); server tsc + eslint clean. Docs: `extension-api.md` §1.18, `ecosystem-platform.md`.
- Next: slice 3, the public webhook route for gateways.

## 2026-12-22 — R2 step 3: plugin gateway webhooks (branch `feat/plugin-gateway-webhooks`, stacked on #150)
- Public `POST /api/v1/payments/gateways/:plugin/:id/webhook` (raw body, 256 KB, rate limit). The gateway's `webhook` handler gets `{ rawBody, headers }` (allowlisted headers, never cookies), checks the signature and returns `{ events }`; each event is applied once and only to orders made through that gateway (`paid` with the exact total, `failed`, `expired`), and the usual payment hooks fire.
- Test `tests/integration/plugin-gateway-webhook.test.ts` (4/4; all fail without the change); related payments tests 19/19. Docs: `extension-api.md` §1.18, `ecosystem-platform.md`.
- Next: slice 4, refunds through the gateway's `refund` handler + gateway name on the admin Payments screen.

## 2026-12-22 — R2 step 4: refunds through a plugin gateway (branch `feat/plugin-gateway-refunds`, stacked on #151)
- `refundOrder` now refunds gateway orders with the gateway's `refund` handler (`{ sessionId, amount, currency, orderId, idempotencyKey }` -> `{ id }`), same checks and per-charge lock as Stripe; no handler = `NOT_SUPPORTED`, bad answer = `PROVIDER_ERROR` with the lock released.
- Test `tests/integration/plugin-gateway-refund.test.ts` (3/3; 2 fail without the change, the third guards the no-handler refusal); related payments tests 33/33; server tsc + eslint clean. Docs: `extension-api.md` §1.18, `ecosystem-platform.md`.
- Next: gateway name on the admin Payments screen; refund events from gateway webhooks.

## 2026-12-22 — R2 step 5: gateway name on the admin Payments screen (branch `feat/plugin-gateway-admin-name`, stacked on #152)
- Each order row shows "via Stripe / Razorpay / plugin gateway <plugin>/<id>" (helper `paidVia` in `src/admin/payment-labels.ts`; data already in the orders API).
- Test `tests/unit/admin-payments-gateway-name.test.ts` (3/3; fails without the change); admin tsc + eslint clean.
- Next: refund events from gateway webhooks (optional), then R2.2 HTML email.
## 2026-12-22 — R5 Docker and Fly/Railway/DigitalOcean templates (branch `feat/deploy-docker`)
- Added `Dockerfile` (two stages, Node 26 slim, `npm ci` + `npm run build`, runs as the unprivileged `node` user, `HOST=0.0.0.0`, `PORT=4444`, `MAYO_SITE_DIR=/data` volume, health check on `/api/v1/setup/health`), `.dockerignore`, `docker-compose.yml` (Mayo + Postgres 17, secrets only from `.env` via `${VAR:?}`), `fly.toml` (Dockerfile, `/data` mount, health check), `railway.json` (Dockerfile builder, health path), `.do/app.yaml` (Node buildpack, secrets declared without values). Docs: `deploy/docker`, `deploy/fly`, `deploy/railway`, `deploy/digitalocean` + sidebar.
- Verified: `tests/unit/deploy-files.test.ts` 10/10 (7 new tests fail without the files): real scripts, non-root `USER`, port and health path read from the app, no secrets, docs pages in the sidebar.
- **Written, not tested live.** No `docker build` or platform deploy was run (agent server has 1 GB RAM). Open: owner or CI to try `docker compose up` once and a real Fly/Railway/DO deploy.

## 2026-12-23 — R2.3 protected downloads, slice 1 (branch `feat/plugin-protected-downloads`)
- New permission `files:private` and `ctx.files` (`put`, `delete`, `list`, `signedUrl`): a plugin keeps files in `<site>/data/private-files/<slug>/` (outside `/uploads`; flat names only, max 10 MB per file through the worker channel) and, after its own purchase/licence/membership check, signs a short-lived link (`services/plugins/plugin-files.ts`, HMAC key `download_secret` in site_settings, TTL 1–86 400 s, default 900).
- New public route `GET /api/v1/downloads/:token` (`routes/downloads.ts`, rate limited): serves the file as `application/octet-stream` attachment with `nosniff` and `no-store`; bad/expired tokens, missing files and plugins no longer running with `files:private` all get 404.
- Docs: `extension-api.md` §1.19, plugin API reference. Tests: `tests/unit/plugin-files.test.ts` (4), `tests/integration/plugin-files.test.ts` (real plugin worker; both fail without the change). Server tsc clean.
- Later slices (optional): admin upload of large files for a plugin (no 10 MB worker limit), one-time links, download hook for logging. Next queue item: R2.4 theme integration.

## 2026-12-23 — R2.4 theme integration, slice 1 (branch `feat/plugin-theme-data`)
- New permission `site:data`: `ctx.site.data(name, fn)` (read-only JSON) and `ctx.site.part(name, fn)` (HTML part) let a plugin offer product grids, course lists etc. to themes without themes reading plugin internals (`services/plugins/theme-data.ts`).
- Theme API (`mayocms/theme`): `getPluginData(plugin, name, query?)` returns a plain JSON copy (max 256 KB, query max 4 KB); `getPluginPart(plugin, name, args?)` returns HTML sanitised with the plugin allowlist. Fallback: `null` / `''` when the plugin is off, the name is unknown, or the plugin fails/times out.
- Docs: `extension-api.md` §1.19 + §2.4 rows, plugin API reference, theme data API page. Test: `tests/integration/plugin-theme-data.test.ts` (4/4, real plugin worker; fails without the change).
- Seen, not changed: `tests/integration/plugin-site-slots.test.ts` has 4 failures on this server on `main` too (default theme slot markers missing; likely needs a built theme). Later slice (optional): default theme sample section using `getPluginPart`.
## 2026-12-23 — Plugin membership levels (branch `feat/plugin-members`, TASKS R2 item 7, slice 1)
- New permissions `members:read` (`ctx.members.has/list`) and `members:grant` (`ctx.members.grant/revoke`). A level is a short shared name a plugin gives a user, optionally until `expiresAt`; only the granting plugin can renew or revoke it; expired levels count as absent; max 100 per user. Stored in site settings `member_levels:<userId>` (not public), removed when the user is deleted. Docs: `extension-api.md` §1.19 and the plugin API reference.
- Test: `tests/integration/plugin-members.test.ts` (two plugins: grant/check across plugins, permission refusal, bad input, expiry, revoke only own).
- Not yet (slice 2): core content restricted by level (today `visibility: members` = any signed-in user), theme viewer levels, admin view of a user's levels.
- `tests/integration/plugin-types.test.ts` fails on `main` on the 1 GB server too (child `tsc`), not caused by this change.

## 2026-12-23 — Content restricted by member level (branch `feat/plugin-members-content`, TASKS R2 item 7, slice 2, stacked on #160)
- `ctx.members.restrict(postId, levels)` (`members:grant`, `[]` removes; only the restricting plugin can change it) and `ctx.members.restriction(postId)` (`members:read`). Stored in site settings `member_restrict:<postId>` (not public).
- A members-only post with a restriction is locked for signed-in users without one of the levels, like for visitors: theme routes (`resolveRoute`), theme API `getPost/getPosts/search` (new `lockPostsForViewer`), and `GET /api/v1/content/:type` + `/:type/:id`. Users with `posts:update` always see it. Docs: `extension-api.md` §1.19, plugin API reference.
- Test: `tests/integration/plugin-members-content.test.ts` (3/3; 2 fail without the change).
- Not yet: comments on a restricted post follow the plain members rule; admin screen for restrictions. `members*.test.ts` (4 tests) fail on this 1 GB server with and without this change (pre-existing).
## 2026-12-23 — Plugin test kit `mayocms/testing` (R3 slice 2, branch `feat/plugin-test-kit`)
- New `packages/core/src/server/testing.ts`, exported as `mayocms/testing` (new `exports` subpath, no dependency change): `createTestSite()` starts a throw-away site (temp folder, SQLite, admin signed in); `installPlugin(dir)` zips a plugin folder (dot files, `node_modules`, symlinks left out), uploads it through the real installer and activates it with its `plugin.json` permissions; `request`/`get`/`close` (close restores env vars and deletes the folder).
- Docs: `plugins/testing.mdx` ("Test your plugin") + sidebar. Test: `tests/integration/plugin-test-kit.test.ts` (4/4). Server tsc + eslint clean.
- Next R3 slices: docs (first plugin in 30 minutes, build a theme, package and publish, review guidelines, reference list), CONTRIBUTING section + issue templates.
## 2026-12-23 — R3 docs: review guidelines (branch `feat/docs-review-guidelines`)
- New page `plugins/review-guidelines.mdx` (sidebar under Plugins): the automatic scan (every rule with its severity, critical = upload refused, warning = advisory; `astro-ssr` themes not refused), the plugin sandbox (only `crypto`, `url`, `querystring` can be required; `ctx` areas need approved permissions; `ctx.http` only to approved hosts), and the human review checklist from `docs/marketplace-review.md` without owner-only paths.
- `security-scanner.ts` now exports `SECURITY_SCAN_RULES` (read-only list, additive). Test `tests/unit/review-docs.test.ts` checks the page table matches it exactly, so a new or changed rule fails until the page is updated.
- Found while writing it: `SAFE_SANDBOX_MODULES` in `security-scanner.ts` is unused (eslint warning) and lists `path`, but the real sandbox in `plugin-runner.cjs` does not allow `path`. Docs follow the runner. Left the constant alone (cleanup for a later PR).

## 2026-12-23 — Seven open PRs combined into one (branch `release/combined-2-2026-12-23`)
- Combined #156 (protected downloads), #157 (data and template parts for themes), #160 (membership levels), #161 (content restricted by member level), #163 (plugin test kit), #167 (review guidelines) and #147 (unsaved-changes prompt on in-app navigation) so one check run and one merge replace seven (each merge made the next one conflict).
- Real conflicts, resolved by keeping both sides: the permission and `ctx` lists (`plugin-api.ts`, `plugin-permissions.ts`) and the imports in `plugin-loader.ts`; in the plugin-loader request switch the `schedules.*` and `members.*` branches each keep their own closing brace; the docs sections got new numbers (§1.19 protected downloads, §1.20 theme data, §1.21 membership levels) and the `site:data` row points at §1.20.
- #147 failed lint (`window.confirm` is banned in the admin). `confirmLeave` is now async and asks with the admin's own `confirmDialog`; the router's `navigate` waits for the answer. Tests updated.
- #163's only red check was the dependency audit, which was a new **high** advisory in `domutils` (up to 4.0.2; DoS on deeply nested documents), reached only through Astro's SVG tooling (`svgo` → `css-select`), i.e. build time, not visitors. The suggested fix downgrades Astro to 5, which is not acceptable. Fix: root `package.json` `overrides` pins `domutils` to `^4.1.2` (lockfile: `domutils` 4.1.2, `dom-serializer` 3.2.0, `entities` 9.0.0 and their small dependencies). **Owner: this is a dependency-resolution change; it is one line to remove.** Verified by `npm audit --omit=dev --audit-level=high` (exit 0), build, typecheck, lint and the full suite. The five moderate advisories (`css-what`) remain (TASKS W2).

## 2026-12-23 — Whole-framework scan (branch `docs/framework-scan-2026-12-23`)
- Reviewed all of `packages/core/src`. Result: `docs/reviews/2026-12-23-framework-scan.md` (bugs in groups A, B and C, missing features F1–F20, code improvements, order of work). Security findings are in the owner's private notes, not here.
- Checked: 14 findings were made to happen on a throwaway site with a temporary test (since deleted), most others were confirmed by reading the code, and the few that were not are marked "Reported". One reported bug was wrong and was removed.
- `docs/TASKS.md` R1 is now "fix the scan bugs"; the old R1 (finish open PRs) was done. No code changed.

## 2026-12-23 — Tighter access checks (branch `fix/access-checks`)
- One rule decides who may read a members-only post: `lockedPostIds` in `services/content/post-access.ts` (themes: `lockPostsForViewer`). The content API, AI tools, comments and HTML-template themes now use it. Being allowed to write posts is not a membership; editors and above, and a post's own author, read everything. **New code that returns a post body must use it.**
- `/wp-json` lists with `context=edit` return only the caller's own posts below editor. Its application-password routes follow the same rules as `/api/v1/auth/app-passwords` (shared guards in `middleware/credential-guards.ts`), so creating one now needs `password` in the body.
- A role with permissions the caller does not hold can no longer be edited or deleted by that caller (`canEditRole`).
- Tests: `plugin-members-content.test.ts`, `roles-editor.test.ts`, `wp-v2-api.test.ts`; the new cases failed before the change.
- Second batch, same branch: a stored AI key is dropped when the provider or address changes; only a super-admin deletes backups; account endpoints are matched without regard to case in the cross-site guard; search pages are not cached and share the search API's limit; sign-up answers before the verification mail is sent; `SharedState.peek` (the two-factor lock is read, not taken); `/api/v1/health` shows details only to people with `settings:manage`; `.env` is written with mode 600. Test: `security-hardening.test.ts`.

## 2026-12-23 — Editing never loses work (branch `fix/access-checks`, third commit)
Scan items A1 to A6, A13 and B3 to B7. **Handoff: next is A7 (docs/TASKS.md, R1).**
- **Stored text for editing (A1):** `GET /api/v1/content/:type/:id?context=edit` returns the post without plugin filters or shortcodes, only to people who may edit it. Both editors load it. Anything that loads a post to save it back must use it.
- **Conflicts (A2):** `PATCH` accepts `baseUpdatedAt`; if the post was saved since, it answers 409 `POST_CONFLICT`. Leaving it out works as before. Autosave runs only when something changed, never sends the status, and stops after a conflict; the Save button offers to overwrite.
- **Unknown blocks (A3, A4):** `admin/editor/unknown-blocks.ts` wraps blocks TipTap cannot load and puts them back on save; the design block declares `layout`.
- **Packages (A5):** `extractPackageZip` takes a `checkStaged` callback that runs before the swap, so a refused theme or plugin leaves the installed one alone.
- **Users (A6, B7):** the last active super-admin cannot be demoted or suspended (409 `LAST_SUPER_ADMIN`). Deleting a user with content answers 409 `USER_HAS_CONTENT` until `?reassignTo=<user id>` is given; the Users screen asks.
- **Dates (B3, B4):** `shared/local-datetime.ts` converts stored UTC to the date input. `publishedAt` is validated and stored as UTC ISO; `scheduled` needs a date in the API, `/wp-json` and the AI tools (which got `publishedAt`).
- **Fields (B5, B6):** excerpt, SEO title and description can be cleared with `null`; a slug in use answers 409 `POST_SLUG_EXISTS`.
- **Records (A13):** links outside the first 100 options are listed too, so a save keeps them.
- Tests: `editing-safety.test.ts`, `editor-safety.test.ts`.
- Not checked: the new dialogs were not clicked through by hand; Postgres, MySQL, macOS and Linux were not run; the `.env` mode test is skipped on Windows.

## 2026-12-23 — Rollback checks the database backup first (branch `fix/updater-backup-check`, scan A8)
- `rollbackTo` and `requestRollback` (`services/system/updater/updater.ts`) now check that the snapshot's database backup is still in `data/backups` **before** any file is put back, when the database is to be restored. Missing: `UpdateError` `BACKUP_MISSING` (409 from `POST /api/v1/tools/updates/rollback`, the CLI prints the message); nothing changes and a files-only rollback still works.
- `pruneOldBackups` (`services/db/backup-service.ts`) skips backups named in `data/updates/<id>/meta.json`, so scheduled backups (10 kept) no longer delete the one a rollback needs.
- Tests: two new cases in `tests/unit/updater/updater.test.ts` (both failed before the change); `tests/unit/updater/` 65/65; eslint clean on changed files.
- Not checked: Postgres/MySQL (the logic is file-only), the admin Updates screen was not clicked through. **Next: A9** (WXR import into another site: drop `wpId`, remap parents, one transaction).
## 2026-12-23 — Restoring an old backup migrates it (branch `fix/restore-migrate`, scan A7)
- `restoreDatabaseBackup` (SQLite `.db`) now runs the pending migrations on the restored file right away (failure puts the pre-restore copy back), refuses a backup whose `__drizzle_migrations` has a migration newer than this Mayo knows (409 `BACKUP_TOO_NEW`, site untouched), and clears the route, redirect, no-code route and search-indexing caches. New helper `latestMigrationTime()` in `db/migrate.ts`.
- Test: `tests/unit/backup-restore-migrate.test.ts` (3 cases, all fail without the change). `db-backup-restore.test.ts` still passes.
- Not done: logical `.json.gz` restores of an older version (they load into the current schema already); Postgres/MySQL not run. **Next: A8.**
- **CI fix (same branch):** the Postgres/MySQL/MariaDB jobs had been failing on `main` since #171, in `tests/integration/members.test.ts`. #171 sends the sign-up verification mail without waiting for it (so a quick answer does not show which addresses exist), and the test read the outbox right away. The test now waits for the mail (`vi.waitFor`). Checked: with a 300 ms delay added to the test's mail transport, the old test fails and the new one passes. On this server the members-only page test still fails without a `dist` build (known).

## 2026-12-23 — A Mayo JSON import is all or nothing (branch `fix/json-import-remap`, scan A9)
- `importJsonExport` (`services/importer/wxr-importer.ts`) now runs in one transaction (`execTransaction`): if any item fails, nothing from the file is written. Imported posts and terms get new ids and drop the old site's `wpId` (this site's trigger numbers them), so internal numbers no longer collide. `parentId` of posts and terms is moved to the new id, or to the row this site already has with the same type and slug; a parent that is in neither becomes `null`.
- Test: `tests/unit/json-import-remap.test.ts` (3 cases, all fail without the change). `wp-import-preview`, `wxr-export`, `inkastra-parity` still pass (9/9).
- Not done: the WXR importer still ignores `wp:post_parent` (the WXR exporter does not write it either), and it keeps its per-item error reporting without a transaction. Postgres/MySQL not run locally (CI DB suites cover the smoke import). **Next: A10.**

## 2026-12-23 — A WordPress import keeps gaps and nesting (branch `fix/gutenberg-gaps-nesting`, scan A10)
- `parseGutenbergToTipTap` (`services/importer/gutenberg-parser.ts`) now reads block comments into a tree (indexOf scan, linear time, each opener matched with its own closer, depth capped at 32) instead of one lazy regex. Text and HTML between blocks (classic-editor text, plain paragraphs split at blank lines) is converted, not dropped. Containers (group, columns, ...) convert their inner blocks and the text between them.
- Lists are matched by depth (`topLevelElements`): a list inside a list item stays a nested `bulletList`/`orderedList` in that item (WordPress 6.1+ `list-item` blocks and classic HTML), nesting capped at 10 (deeper is flattened into the item text). Heading, paragraph and list-item text no longer starts or ends with the newline space from the markup.
- Tests: `tests/unit/gutenberg-nesting.test.ts` (4 of 5 fail without the change; the deep-nesting one guards the caps). Two new hostile payloads in `sanitizer-linear-time.test.ts`. `gutenberg-parser`, `table-block`, `wp-import-preview`, `wxr-export`, `json-import-remap`, `inkastra-parity` pass; server tsc and eslint clean.
- Note: `sanitizer-linear-time` `fromEditableHtml` once went over 1500 ms when run in parallel with other files on this 1 GB server; alone it passes (not touched here).
- Not done: blocks with no Mayo equivalent (columns layout, gallery captions, buttons) still become plain paragraphs/images. **Next: A11.**

## 2026-12-23 — Images, galleries, buttons and columns render outside the default theme (branch `fix/tiptap-html-blocks`, scan A11)
- `blocksToHtml` (`services/content/tiptap-html.ts`, used by HTML themes, the theme API, `/wp-json` and the WordPress export) now renders `image` (figure, alt as caption, srcset for uploads), `gallery`, `button`, `columns`, `hero`, `callout`, `codeBlock` and `horizontalRule` through a new `renderLayoutBlockHtml`: text escaped, URLs through `sanitizeHref` (an unsafe image is dropped, an unsafe link becomes `#`). Classes `mayo-figure`, `mayo-gallery`, `mayo-button[-style]`, `mayo-columns[-2|3]`, `mayo-hero`, `mayo-callout[-variant]` for theme CSS.
- The theme API (`blocksToThemeHtml`) ran all text blocks through the strict plugin allowlist, which has no `<img>`: those renderer-built blocks now skip it, like designs. `/wp-json` sanitises `content.rendered` only when a `the_content` filter changed it. `rawHtml` (plugin output) still always goes through the allowlist.
- Tests: `tests/unit/tiptap-html-blocks.test.ts` (5) and `tests/integration/theme-api-blocks.test.ts` (2), all 7 fail without the change. `tiptap-html`, `table-block`, `plugin-blocks`, `shortcodes`, `theme-api`, `wp-v2-api`, `wp-v2-writes`, `wxr-export` pass; server tsc and eslint clean. `design-layout`, `editor-blocks-validation`, `plugin-shortcodes` fail the same 8 page checks on `main` on this server (no `dist` build); CI builds it.
- Not done: the `form` block in HTML themes / WP API (needs async form data; it still renders nothing there). When a plugin's `the_content` filter changes the `/wp-json` HTML, images are still removed by the allowlist. **Next: A12.**

## 2026-12-23 — "Trash" from a WordPress app no longer deletes for good (branch `fix/wp-trash`, scan A12)
- `DELETE /wp-json/wp/v2/<posts|pages|custom type>/:id` (`routes/wp-v2.ts`) now works like WordPress: without `force=true` (query or body) it sets `status: 'trash'`, updates the search index, clears the route cache, emits `transition_post_status` and returns the post in the edit shape. A second delete of a trashed post answers 410 `rest_already_trashed`. `?force=true` deletes for good as before (`before_delete_post` / `deleted_post`).
- Test: new case in `tests/integration/wp-v2-writes.test.ts` (fails without the change). `wp-v2-writes`, `wp-v2-api`, `roles-and-statuses` pass (17/17); eslint clean on changed files (one old unused-import warning in `wp-v2.ts`). Docs: `reference/rest-api.mdx`.
- Also merged #176 (A11). **Next: A14.**

## 2026-12-23 — The admin colour button no longer switches comment moderation back on (branch `fix/admin-color-partial-save`, scan A14)
- New `PATCH /api/v1/settings` (`routes/settings.ts`, same `settings:manage` check and validation as `PUT`) saves only the fields in the body (an empty body is 400). `PUT` and `PATCH` share one handler; `PUT` behaves as before.
- `AdminApp.tsx`: the palette button sends `PATCH {adminColor}` only, and settings are reloaded after sign-in (`loadSettings`), so the admin (and the Settings form) no longer works from the public copy loaded on the login page, where `commentModeration` is always `true`.
- Tests: two new cases in `tests/integration/branding-and-setup.test.ts` (both fail without the change). `admin-color`, `core-hooks-wave1`, `security-hardening`, `register-enumeration` pass; `customizer-preview` (3) and the G15 public-HTML case fail the same on `main` on this server (no `dist` build). Server tsc and eslint clean. Docs: `reference/rest-api.mdx`.
- Not done: the Settings form still sends `adminColor` from when it was opened (changing the palette, then saving the form in the same visit, puts the old colour back). Also merged #177 (A12). **Next: A15.**

## 2026-12-23 — Sign-in, sign-up and account pages work with any theme (branch `fix/theme-account-pages`, scan B2)
- `handleCustomThemeRequest` (`services/themes/theme-service.ts`) now hands `/login`, `/register` and `/account` (with or without a trailing slash) to Mayo's built-in pages whatever theme is active, instead of the theme's 404. An Astro source theme that ships its own `pages/<name>.astro` keeps its page (`coreAccountPage`).
- HTML template themes now answer `/search?q=…`: results (or "No results for …", query escaped) with a search form, inside `archive.html` or `index.html`, `Cache-Control: private, no-store`.
- Test: `tests/integration/theme-account-pages.test.ts` (4 cases; the account-page and search cases fail without the change). `docs-build-theme` passes; eslint clean. `astro-theme-serving`, `members-html-theme`, `members-theme-lock`, `theme-plugin-zip` fail the same 7 cases on `main` on this server (no `dist` build); CI builds it. Docs: `extension-api.md` §2 (HTML themes, account pages).
- **Next: B8.**
## 2026-12-23 — db:switch and logical backups keep the AI data (branch `fix/ai-tables-backup`, scan A15, stacked on #178)
- The AI tables (`mayo_ai_settings`, `mayo_ai_proposals`, `mayo_ai_audit`) are created on first use, not by migrations, and were not in `BOOKKEEPING_TABLES`: a `db:switch` or a logical backup/restore dropped the AI policy, assistant settings (provider, key), proposals and audit log. Their DDL moved to `services/ai/tables.ts` (`AI_TABLES`, `ensureAiTables`; `proposals.aiTables` points to it, so `logical-backup.ts` does not import `proposals.ts`, which imports it). They are now in `BOOKKEEPING_TABLES`, created on both sides of a switch, a backup and a restore; `mayo_ai_settings` is paged by `name`.
- Tests: `tests/integration/ai-tables-backup.test.ts` (3, all fail without the change; SQLite backup -> restore into another SQLite file keeps policy, audit and a proposal). `db-switch.test.ts` sets an AI policy and checks it after SQLite -> MySQL/MariaDB -> SQLite (runs in CI only). `ai-proposals`, `ai-assistant`, `logical-backup*`, `db-backup-restore`, `db-switch-batches` pass; server tsc and eslint clean (one old unused-var warning in `db-switch.ts`). Docs: `develop/databases.mdx`.
- A restore now skips a bookkeeping table that the backup's row counts do not list (`RuntimeTablesSource.has`): a backup made before a table was copied (AI, or payments for very old backups) leaves that table as it is instead of emptying it. Third test case covers it (fails without).
- Server tsc ran before this last small change (CI checks it). **Next: B1.**

## 2026-12-23 — People with 2FA can sign in on the public /login page (branch `fix/public-login-2fa`, scan B1)
- `client/pages/login.astro` treated the `mfaRequired` answer of `POST /api/v1/auth/login` as a sign-in and sent the visitor to `/account` without a session. The sign-in steps now live in `client/scripts/login-flow.ts` (`loginStep`, no DOM): after the password, an account with 2FA gets an "Authentication code" field (`autocomplete="one-time-code"`), the code goes to `/api/v1/auth/login/totp` with the ticket, and an expired or used ticket (`MFA_TICKET_INVALID`) sends the visitor back to the password step, like the admin login.
- Test: `tests/integration/public-login-2fa.test.ts` (4 cases: runs `loginStep` against a real server with a 2FA account; no session from the password alone, wrong code, right code signs in, bad ticket restarts; the page uses `loginStep` and has the code field). The page check fails without the change. Eslint clean, `login-flow.ts` type-checks strict.
- Also on #179 (`fix/ai-tables-backup`): the Postgres/MySQL/MariaDB jobs failed in `plugin-docs-contract.test.ts`, which still expected a WordPress-API DELETE to delete for good (it trashes since A12, #177). The test now sends `?force=true` (fails without, passes with). This branch is stacked on #179.
- Not done: the passkey sign-in is still only on the admin login. **Next: B2.**

## 2026-12-23 — "Posts per page" setting is used (branch `fix/posts-per-page`, scan B8 part 1, PR #182)
- Settings → Reading → Posts per page was saved but read nowhere: the home feed showed a fixed 12 and archive/category/tag pages a fixed 50. `getPostsPerPage()` in `public-content-service.ts` reads `posts_per_page` (1-100, fallback 10); `getHomeFeedPage`, `getHomeFeedPosts()` (HTML-theme home) and `resolveRoute` archives/terms use it. Sites on the seeded default now show 10 a page.
- Tests: new case in `tests/integration/archive-paging.test.ts` (sets 7; category page 2, `/post` archive, home first/last page; fails without the change). The 50-a-page case sets 50 first; `route-resolver.test.ts` home page expects the seeded 10. The HTML-page case of `archive-paging` and 4 cases in model-files/members-theme-lock/no-code-routes/model-builder fail the same on `main` on this server (no `dist` build). Eslint clean; server tsc -> CI.
- Not done in B8: timezone and date format (theme dates ignore them), permalink structure (routing ignores it: build it or hide the field). **Next: B8 timezone + date format.**

## 2026-12-23 — Timezone and date format settings are used (branch `fix/site-date-format`, scan B8 part 2)
- New `src/shared/site-date.ts`: `formatSiteDate(date, { timezone, dateFormat })` (Intl, no new dependency; tokens `YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm ss A a`, `[text]` kept; unknown zone -> UTC, empty format -> `YYYY-MM-DD`, bad date -> '') and `isValidTimeZone`.
- `PublicSiteSettings` and the theme API `getSite()` now carry `timezone` and `dateFormat`; `formatSiteDate` is exported from `mayocms/theme`. Used by the default theme (post date and comment dates, now in `<time>`), the starter Astro theme, the visual-editor `post-date` and `posts-grid` widgets (were fixed English formats in server time), and a new `{{postDate}}` token for HTML template themes (single post/page only). `PUT`/`PATCH /api/v1/settings` refuse an unknown time zone (400); the Settings form shows a hint under both fields.
- Tests: `tests/unit/site-date.test.ts` (5) and `tests/integration/site-date-settings.test.ts` (4: bad zone refused, `getSite` + formatter, widgets, `{{postDate}}`; all 4 fail without the change). `reference-docs`, `theme-account-pages`, `starter-download` pass; `design-layout` (4), `starter-kit` (1) and the G15 public-HTML case fail the same page checks on this server (no `dist` build). Eslint clean (one old warning). Docs: `themes/data-api.mdx` (Dates), `themes/html-templates.mdx`, `extension-api.md`.
- Not done in B8: permalink structure (routing ignores it: build it or hide the field). Admin lists still show dates in the browser's own zone (that is the editor's view, on purpose). **Next: B8 permalinks.**

## 2026-12-23 — S3 media links point to the bucket, and cropping works on S3 (branch `fix/s3-media-urls`, scan B9)
- With `STORAGE_PROVIDER=s3` the main media URL was always `/uploads/<key>` (media API and list, `/wp-json/wp/v2/media` `source_url`, featured image URLs in the content API and public pages, MCP unused-media list), and `S3StorageProvider` had no `getObject`, so every crop answered 501.
- `storage-provider.ts`: `S3StorageProvider.getObject` (SigV4-signed GET, 404 -> "not found") and a new `mediaPublicUrl(key)` (`S3_PUBLIC_URL/<key>`, else `S3_ENDPOINT/S3_BUCKET/<key>`, else `/uploads/<key>`; needs no credentials). `media-service.ts` (`toMediaDTO`, focal points), `routes/wp-v2.ts`, `routes/content-dynamic.ts`, `public-content-service.ts` and `mcp-analysis.ts` use it. Local sites are unchanged.
- Test: `tests/integration/s3-media-urls.test.ts` (3 cases with the real S3 provider over an in-memory bucket: signed GET; upload -> media DTO, list and WP API link to the CDN; crop of an S3 image works). All 3 fail without the change. `object-storage`, `mcp-analysis`, `media-editing`, `media-original-metadata`, `post-featured-image`, `wp-v2-api` pass (26/26); the `batch-c` srcset case fails the same on `main` on this server (no `dist` build). Eslint clean (old warnings only). Docs: `develop/configuration.mdx`.
- Not done: the `media:generate-variants` background job (nothing enqueues it outside its test) still reads and writes the local folder only. Files uploaded before a switch to S3 must be copied to the bucket by hand (documented). **Next: B10.**
## 2026-12-23 — Permalink structure setting hidden (branch `fix/hide-permalink-setting`, scan B8 part 3)
- Settings → Permalinks offered `/:postType/:slug` or `/:slug`, but no URL used it: links are built as `/<slug>` (pages) and `/<type>/<slug>` in about 12 places (theme API, sitemap, feeds, design widgets, i18n, importer redirects, admin lists) and the router resolves only those. Building a real structure means one link helper plus routing and redirects; too big and risky for this fix, so the choice is gone: the tab is now **Date & Time** (timezone, date format) with a read-only line showing the real link pattern. The API still accepts and returns `permalinkStructure` (no caller breaks); the admin no longer sends a default for it.
- `SettingsView` got an optional `initialTab` prop (used by the test).
- Test: `tests/unit/admin-settings-permalinks.test.tsx` (2, both fail without the change). `admin-input-labels-a11y` passes; admin tsc and eslint clean.
- B8 is done. Possible later feature: a real permalink structure (shared `postUrl()` helper first, then routing + 301 from the old form). **Next: B9** (S3 storage links and cropping).

## 2026-12-23 — Uploads are written to and served from the same folder (branch `fix/uploads-dir`, scan B10)
- With `MAYO_SITE_DIR` and `UPLOADS_DIR` both set, the media and WP-API upload routes and the setup logo wrote to `<site>/uploads` while `/uploads` was served from `UPLOADS_DIR`, so every new file was a broken link. New `getUploadsDir(siteDir?)` in `config/paths.ts` (read live: `UPLOADS_DIR`, relative to the site folder, else `<site>/uploads`) is now the one rule for `routes/media.ts`, `routes/wp-v2.ts`, `routes/setup.ts` (logo), the `/uploads` static route in `app.ts`, the image-sizes job (`builtin-jobs.ts`) and the setup health check.
- Test: `tests/integration/uploads-dir.test.ts` (upload with both set: file lands in `UPLOADS_DIR`, not `<site>/uploads`, and `GET /uploads/...` is 200; fails without the change). `media-editing`, `media-original-metadata`, `media-revisions`, `site-config`, `site-dir-rule`, `startup-and-health` pass; `site-dir` (2) and `branding-and-setup` (1 public-HTML case) fail the same on `main` on this server (no `dist` build). Eslint clean (2 old warnings); tsc -> CI.
- Also merged #185 (B9). **Next: B11** (active Astro theme not rebuilt on update).

## 2026-12-23 — Updating the active Astro theme rebuilds it (branch `fix/theme-update-rebuild`, scan B11)
- Uploading a new ZIP of the active Astro source theme (Themes → Upload, or a marketplace update; both go through `installThemeFromZip`) replaced its files but the site kept serving the old build until someone pressed Build or switched themes. `installThemeFromZip` now calls `rebuildAstroTheme` when the updated theme is the active `astro` theme. If the build fails, the old build stays live, `theme_needs_build:<slug>` is set (the Themes list shows "needs build") and the upload answer carries a warning ("The new version did not build ..."), which the admin already shows. For other active theme types the public route cache is cleared.
- Test: `tests/integration/theme-update-rebuild.test.ts` (3 cases, builder mocked: active theme rebuilt from the new files; failed build keeps the old build + warning + needsBuild; inactive theme not built). The first 2 fail without the change. `theme-file-editor`, `mayo-range`, `scaffold-pack-install`, `docs-build-theme` pass (30/30). Eslint clean; tsc -> CI.
- Not done: an updated active `astro-ssr` pack whose entry file keeps the same path is still served from Node's import cache until a restart (ESM modules cannot be unloaded; a fix needs versioned entry folders). Also merged #186 (B10). **Next: B12** (WP API links always `http://localhost:4444`).

## 2026-12-23 — WP API links use SITE_URL (branch `fix/wp-api-links`, scan B12)
- `/wp-json` (`url`), `/wp-json/wp/v2/settings` (`url`, GET and POST) and every post `link` (list, create, single, delete `previous`) read a `site_url` setting that nothing ever writes, so they were always `http://localhost:4444`. New `wpSiteUrl()` in `routes/wp-v2.ts` returns `SITE_URL` without a trailing slash, the same source as canonical links, the sitemap and the feed; the 7 `site_url` reads are gone.
- Test: `tests/integration/wp-api-links.test.ts` (2 cases with `SITE_URL=https://blog.example.test/`; both fail without the change). `wp-v2-api` and `wp-v2-writes` pass (17/17 with the new file). Eslint clean (1 old warning); no tsc errors in the touched files.
- Also merged #187 (B11). **Next: B13** (standard MCP clients refused after connecting).

## 2026-12-23 — Standard MCP clients stay connected (branch `fix/mcp-standard-clients`, scan B13)
- A Streamable HTTP MCP client sends `initialize`, then the `notifications/initialized` notification; Mayo answered that with 400 "Unsupported MCP method", so clients dropped the connection. `routes/mcp.ts` now answers any JSON-RPC message without an `id` (notifications) and client replies (`result`/`error`, no method) with `202` and no body, answers `ping` with `{}`, agrees on the protocol version the client asks for when it is one Mayo knows (`2024-11-05`, `2025-03-26`, `2025-06-18`; else `2024-11-05`), and answers `GET` asking only for `text/event-stream` with `405` + `Allow: POST` (no server stream). Plain `GET` (server info) and unknown methods with an id (400) are unchanged.
- Test: `tests/integration/mcp-standard-clients.test.ts` (6 cases; 5 fail without the change). `mcp-errors`, `mcp-permissions`, `mcp-analysis`, `security-and-emdash`, `ai-tools`, `ai-context`, `ai-injection`, `ai-proposals` pass (47/47). Eslint and server tsc clean.
- Not done: JSON-RPC batches (only in protocol 2025-03-26) are still refused. Also merged #188 (B12). **Next: B14** (revision restore + form changes do not clear the cache / update search).

## 2026-12-23 — Revision restore and form changes refresh the page cache and search (branch `fix/revision-restore-cache`, scan B14)
- `POST /api/v1/content/:type/:id/revisions/:revisionId/restore` changed the post's title and blocks but left the cached public page and the SQLite search index (FTS) on the old text. It now re-syncs the FTS row (same rule as a save: only published + public posts are indexed) and clears the public route cache. The form builder's create, update and delete routes now clear the route cache too (pages embed forms by slug, so a cached page kept the old fields or a deleted form).
- Test: `tests/integration/revision-restore-cache.test.ts` (2 cases: restore -> cached page gone, restored words found and edited words gone in `/api/v1/search`; form create/update/delete each drop a cached page). Both fail without the change. `media-revisions`, `forms-and-invites`, `roles-and-statuses`, `core-hooks-wave1` pass (11/11); `form-select` fails the same on `main` on this server (no `dist` build). Eslint clean; tsc -> CI.
- Not done: restore does not fire `save_post` (no hook contract for it yet). **Next: B15** (imported posts missing from search).

## 2026-12-23 — Imported posts can be searched (branch `fix/import-search`, scan B15)
- The WordPress (WXR) and Mayo JSON importers wrote posts straight into `posts` and never into the SQLite search index (FTS). The index is only filled from `posts` while it is empty, so on a site that already had a searchable post, imported posts could not be found. `importWxrXml` and `importJsonExport` now take an optional `sqlite` handle (`ImportOptions.sqlite`) and call `syncPostToFts` for each imported post (same rule as a save: only published + public posts are indexed). The JSON import does it after its transaction commits, so a failed import leaves no search entries. `POST /api/v1/tools/import` passes the handle; on Postgres/MySQL it is absent and nothing changes.
- Test: `tests/integration/import-search.test.ts` (2 cases on a site whose index already holds a post: WXR import -> published post found, draft not; JSON import -> post found). Both fail without the change. `json-import-remap`, `wp-import-preview`, `wxr-export`, `gutenberg-parser`, `inkastra-parity` pass (17/17 with the new file). Eslint and server tsc clean.
- Also merged #190 (B14). **Next: B16** (bad JSON / oversized upload answer 500 and fill the error log).

## 2026-12-23 — Client mistakes answer 400/413, not 500 (branch `fix/client-errors-4xx`, scan B16)
- A request with bad JSON, a JSON body over the 2 MB limit, or an upload over `MAX_UPLOAD_SIZE_MB` (or in an unexpected multipart field) reached the global error handler without `httpStatus`, so it answered 500 "An internal server error occurred" and wrote an error-level log line with a stack. New `toClientError()` in `middleware/error-handler.ts` maps body-parser errors (`entity.parse.failed` -> 400 `INVALID_JSON`, `entity.too.large` -> 413 `PAYLOAD_TOO_LARGE`), multer errors (`LIMIT_FILE_SIZE` -> 413 `FILE_TOO_LARGE`, other limits -> 400 `INVALID_UPLOAD`) and any other exposed 4xx http-error (400-499 `BAD_REQUEST`); these are logged at `warn` without the stack. Errors that set `httpStatus` and real server errors are unchanged (500, generic message, error log).
- Test: `tests/unit/error-handler-client-errors.test.ts` (5 cases on a real Express app with `express.json` + multer; 4 fail without the change, the 500 case guards today's behaviour). `error-handler-native` passes. Eslint clean; server tsc -> see PR.
- Also merged #191 (B15). **Next: B17** (`CORS_ORIGIN` origins cannot save when signed in).

## 2026-12-23 — Origins in CORS_ORIGIN can save when signed in (branch `fix/cors-origin-csrf`, scan B17)
- A front end on an origin listed in `CORS_ORIGIN` (say `https://app.example` for a CMS on `https://cms.example`) is marked `Sec-Fetch-Site: same-site` or `cross-site` by the browser. `csrfOriginGuard` in `server/app.ts` refused every such request before it looked at the allowlist, so a signed-in user of that front end could read but never save (and could not sign in through `/api/v1/auth/*`). The guard now lets such a request through only when its `Origin` header matches a listed origin exactly (scheme, host and port, via `URL.origin`); a missing Origin, `null`, a Referer alone, another scheme or port, or a look-alike host are still refused. Same-origin requests and non-browser clients are unchanged. Configuration docs say so.
- Test: `tests/integration/cors-origin-csrf.test.ts` (3 cases: signed-in create from the listed origin with same-site / cross-site; 7 refused variants; login from listed vs unlisted origin). 2 fail without the change. `auth-csrf`, `security-hardening`, `security-and-emdash` pass; `review-v1-security` has 2 theme-asset failures that are the same on `main` on this server (no `dist`). Eslint clean (1 old warning); tsc -> CI.
- Also merged #192 (B16). **Next: B18** (password reset by username fails with capital letters).

## 2026-12-23 — Password reset works for usernames with capital letters (branch `fix/reset-username-case`, scan B18)
- `requestPasswordReset` lower-cased the whole identifier and compared it with both `users.email` and `users.username`. Emails are stored lower-case, but usernames keep their case, so "AdminUser" never matched and no reset mail was sent (the caller still saw the usual "if the account exists" answer). It now matches the email lower-cased and the username exactly as typed (trimmed), the same rule login uses in `auth-service.ts`.
- Test: new case in `tests/integration/password-reset.test.ts` (renames the admin to `AdminUser`, asks for a reset by that name, expects the mail). Fails without the change. `password-reset`, `auth-csrf`, `forms-and-invites` pass (14/14). Eslint clean; server tsc -> see PR / CI.
- Stacked on #193 (B17 docs) so the TASKS/scan lines do not conflict. **Next: B19** (`/fr` shows posts of all languages).

## 2026-12-23 — Each language lists only its own posts (branch `fix/locale-listings`, scan B19)
- `resolveRoute` stripped the `/fr` prefix and set `route.locale`, but the home feed, post-type archives, category/tag pages and search it returned ignored the language, so `/fr` listed English and French posts alike (and `/` listed French ones). New `localeCondition()` in `public-content-service.ts`: on a site with more than one language, a non-default language lists only posts with that `locale`; the default language lists its own posts plus posts in a language the site no longer offers (nothing disappears when a language is turned off). With one language, or no locale given, nothing changes. `getPublishedPosts`, `getHomeFeedPosts`, `getHomeFeedPage`, `getPublishedPostsByTerm` and `searchPublishedPosts` take an optional locale; `resolveRoute` passes `activeLocale`, the default theme home (`index.astro`) and HTML-theme home pass the default language (`getDefaultLocale()`). Single posts still open at their address. Extension API docs say so.
- Test: `tests/integration/locale-listings.test.ts` (2 cases: one-language site lists every post; en+fr site -> `/fr`, `/fr/post`, `/fr/category/news`, `/fr/search` list only French, `/`, `/post`, `/category/news`, `/search` list English + a `de` post, never French). The multilingual case fails without the change. `import-search`, `translations-visibility` pass; `multilingual`, `batch-b`, `archive-paging` have 3 SSR-page cases that fail the same on `main` on this server (no `dist`). Eslint clean (1 old warning); tsc -> CI.
- Not done: HTML themes (`theme-service.ts`) still do not understand a `/fr` prefix at all (only their home is filtered to the default language). Also merged #194 (B18). **Next: B20** (content list shows only the newest 50 posts).

## 2026-12-23 — Admin content list pages through every post (branch `fix/content-list-pages`, scan B20)
- `ContentListView` asked `/api/v1/content/:type` for `limit=50` and ignored the `pagination` the API already returns, so posts after the newest 50 could only be reached by search. It now keeps a page number, asks for that page (`contentListQuery(status, search, page)`), shows "Page x of y (n items)" with Previous / Next buttons under the table (`ContentListPager`, hidden when one page is enough), goes back to page 1 when the search or status filter changes, and steps back to the new last page when trashing empties the current one. The view is keyed by post type, so a new type starts on page 1. No API change.
- Test: `tests/unit/content-list-pages.test.tsx` (5 cases: page/status/search in the query, empty search left out, pager position + disabled buttons on first/last page, hidden on one page). All 5 fail without the change. `admin-input-labels-a11y` passes. Eslint clean; tsc -> CI.
- Stacked on #195 (B19 docs) so the TASKS/scan lines do not conflict. **Next: B21** (editors and authors have no screen for their own 2FA, passkeys and app passwords).

## 2026-12-24 — My account screen for every role (branch `fix/own-account-security`, scan B21)
- App passwords, two-factor (`TwoFactorCard`) and passkeys lived inside `UsersView`, which only people with `users:manage` can open, so editors, authors and contributors had no way to turn on 2FA or add a passkey, although the `/api/v1/auth/{totp,passkeys,app-passwords}` routes already only need a session and act on the caller. They now live in a new `AccountSecurityView` at `/admin/account` ("My account" in the menu, no permission needed); the code moved as it was (same password re-check before adding a sign-in method). Users & Roles keeps users and roles and links to My account. Docs: `basics/users-and-roles.mdx` says where to find it.
- Test: new case in `tests/unit/admin-nav.test.ts` (editor, author, contributor, subscriber and admin all see `/admin/account` with no required permission); fails without the change. `admin-users-input-labels-a11y` now renders the new view (same label checks), and `/admin/account` is in the axe e2e page list. Admin tsc clean, eslint clean.
- Stacked on #196 (B20 docs) so the TASKS/scan lines do not conflict. **Next: B22** (HTML code in articles decoded twice on import).

## 2026-12-24 — Escaped HTML in articles survives import (branch `fix/entity-double-decode`, scan B22)
- An article that shows HTML code stores `&lt;b&gt;` as `&amp;lt;b&amp;gt;`. `decodeEntities()` in `importer/gutenberg-parser.ts` replaced `&amp;` first and `&lt;` afterwards, so the imported paragraph, code block or image alt text showed a real `<b>` instead of `&lt;b&gt;`. The same two-step decode in `content/design-sanitizer.ts` (attribute values, used by `safeDesignUrl` and `style`) changed links like `?q=&amp;lt;`. Both now decode in one pass with one regex, the way a browser does; the design sanitizer still decodes numeric (`&#106;`, `&#x6a;`) and `&colon;`/`&tab;`/`&newline;`, so encoded `javascript:` is still refused.
- Test: `tests/unit/entity-double-decode.test.ts` (3 cases: Gutenberg paragraph/code/alt, inline text, design attribute decode + `safeDesignUrl` incl. encoded `javascript:` refusals). All 3 fail without the change. `gutenberg-parser`, `gutenberg-nesting`, `design-sanitizer`, `sanitizer-linear-time`, `table-block`, `json-import-remap`, `tiptap-html`, `tiptap-html-blocks`, `site-date-settings` pass; `design-layout` fails 4/6 the same on `main` on this server (no `dist`). Eslint 0 errors (1 old unused-disable warning). tsc -> CI.
- Stacked on #197 (B21 docs) so the TASKS/scan lines do not conflict. **Next: B23** (MySQL Model Builder long text cannot be saved).

## 2026-12-24 — MySQL Model Builder records keep long text (branch `fix/mysql-long-text`, scan B23)
- `dialectDdl('mysql')` gave every non-key field a `TEXT` column, which holds only 65,535 bytes, while record validation allows 200,000 characters of rich text (and JSON has no limit), so saving a long article in a Model Builder model failed with a database error on MySQL. Field columns now use a new `long` type: `LONGTEXT` on MySQL (like the core tables in `mysql-schema.ts`), `TEXT` on SQLite and PostgreSQL (no change there). Unique text fields stay `VARCHAR(255)` on MySQL (it cannot index TEXT); `recordSchema(model, partial, dialect)` now caps them at 255 characters on MySQL so a longer value is a field error, not a 500.
- Test: new case in `tests/unit/model-ddl.test.ts` (MySQL DDL uses LONGTEXT for richtext/JSON, VARCHAR(255) for a unique url; 80 KB rich text accepted, 300-char unique url refused on MySQL only). Fails without the change. The old MySQL DDL case now expects `ADD COLUMN sku LONGTEXT`. `model-expression`, `model-files`, `make-model`, `model-builder`, `model-owner-only`, `plugin-models` pass; `model-computed-publish` has 1 case that fails the same without the change on this server. Eslint clean; tsc -> CI. Not run on a real MySQL server.
- Open: MySQL model tables created before this keep their `TEXT` columns; change them by hand if needed (`ALTER TABLE m_<model> MODIFY COLUMN <field> LONGTEXT`). Stacked on #198 (B22 docs). **Next: C1** (daily backups never run if the server restarts every day).

## 2026-12-24 — Daily backup survives daily restarts (branch `fix/backup-after-restart`, scan C1)
- `startBackupScheduler()` used `setInterval(…, 24h)`, so the first backup came only after 24 hours of uptime; a server restarted every night (deploys, host reboots, `pm2` restarts) never backed up. It now checks every hour (`checkEveryMs`, default `min(interval, 1h)`; first check after at most 5 minutes) and backs up only when the newest file in `data/backups` (scheduled, manual or pre-update) is older than the interval. Still lease-guarded on multi-server setups; a check is skipped while a backup is running. `server.ts` call unchanged. Docs: `guides/backups.mdx`.
- Test: `tests/integration/backup-scheduler.test.ts` (3 cases: no backup -> one soon after start and no more; 25-hour-old backup -> new one; 2-hour-old backup -> none). The first two fail without the change. `db-backup-restore`, `logical-backup`, `ai-tables-backup` pass. Eslint clean; tsc -> CI.
- Noticed (not changed): a SQLite backup leaves `<file>.db-shm`/`.db-wal` next to it in `data/backups` (the listing ignores them). Branch has `fix/mysql-long-text` (#199) merged in so the TASKS/scan lines do not conflict. **Next: C2** (power cut during an update blocks later updates).
## 2026-12-24: scan C2, an interrupted update no longer blocks later ones

- Problem: a power cut or kill during `applyUpdate` or `rollbackTo` left `data/updates/state.json` at `installing` or `rolling-back`. `assertIdle` treats those as busy, so every later update or rollback from the admin was refused for ever, and the package folder could be half written (or missing, between the two renames of a swap).
- Fix (`services/system/updater/updater.ts`): `recoverInterruptedUpdate` runs when the state is `installing`/`rolling-back` and it can take the lock (no live holder). It removes swap leftovers, puts the snapshot files back and ends the state: an interrupted install becomes `rolled-back`; an interrupted files-only rollback is finished (`rolled-back`); a rollback that was also restoring the database becomes `failed` with a message to ask for the rollback again; a missing snapshot becomes `failed` with a reinstall hint. `assertIdle` and the supervisor (before every server start) call it. A run whose process is still alive is left alone.
- Verified: 4 new cases in `tests/unit/updater/updater.test.ts` (all fail without the fix); all updater unit suites 69/69; eslint clean; typecheck left to CI.
- Open: C1 is in PR #200 (waits for #201, the DB-suite fix on `main`); next C3.
## 2026-12-24: DB suites red on main (B23 + B14 tests)

- After #199 merged, the postgres and mariadb jobs failed on `main`: `model-builder.test.ts` still expected the new MySQL column as `TEXT` (B23 made it `LONGTEXT`), and `revision-restore-cache.test.ts` searched for body words, which PostgreSQL and MySQL search does not cover (title and excerpt only).
- Fix (branch `fix/ci-db-suites`): the model-builder case expects `LONGTEXT`; the B14 case checks title words on every engine and body words on SQLite only.
- Verified: B14 file passes on SQLite locally (2/2); the PostgreSQL and MySQL runs are proven by CI on the PR.
- Open: body search on PostgreSQL and MySQL added to `docs/TASKS.md` R7.
## 2026-12-24: scan C6, payment hooks retried on gateway-only sites

- Problem: the 30-second payment retry timer (`startPaymentDelivery`) returned early unless the site's own Stripe or Razorpay keys were set. A site that takes payments only through a plugin gateway never retried a failed `payment_succeeded` hook, so a paid order whose shop plugin was busy or off was never delivered.
- Fix (`services/payments/payment-service.ts`): new `paymentDeliveryTick(conn)` runs when the site's keys are set **or** at least one plugin gateway is active; it matches early refunds and delivers waiting hooks. The timer calls it. A site with no keys and no gateway does nothing, as before.
- Verified: `tests/integration/plugin-gateway-hook-retry.test.ts` (2 cases: the 30 s timer delivers a waiting hook with no keys and one gateway; no keys and no gateway does nothing). The first fails without the fix. `payments`, `plugin-gateway-checkout/webhook/refund`, `plugin-payment-gateways`, `admin-payments-gateway-name` pass (53 tests). Eslint clean; tsc -> CI.
- Open: #203 (C3), #204 (C4), #205 (C5) wait for CI; TASKS/scan lines will need main merged in after each merge. **Next: C7** (failed Postgres/MySQL setup, then SQLite still uses the failed server).

## 2026-12-24: scan C5, a rollback puts back every package the update changed

- Problem: the update snapshot holds `package.json`, `package-lock.json` and `node_modules/mayocms` only. `npm install mayocms@x` can also upgrade, add or remove other packages of the site, so after a rollback (failed install, failed health check, or one asked for in the admin or with `mayo update:rollback`) the old Mayo ran on the new versions of its dependencies.
- Fix (`services/system/updater/updater.ts`): after the snapshot files are back, `restoreOtherPackages` runs `npm install --prefer-offline --no-audit --no-fund`, which makes `node_modules` match the restored lock file (from npm's cache when it can). `RollbackOptions` has a new optional `runNpm`; the supervisor's rollbacks (`launch.ts`) and the CLI pass the real npm runner, and `applyUpdate`'s own fail path uses its runner (skipped when npm never started). If npm fails, the rollback still ends `rolled-back`, with a `packages-not-restored` history event and a message telling the owner to run `npm install` (the CLI prints it). Design doc updated.
- Verified: the fake npm in `tests/unit/updater/updater.test.ts` now also upgrades a second package; 2 new cases plus a check in "npm fails half way" (all 3 fail without the fix); all updater unit suites 71/71; `tests/integration/update-cli.test.ts` 5/5; tsc for `packages/core` clean; eslint clean.
- Open: `recoverInterruptedUpdate` (sync, runs before every start) still puts back only Mayo's own files after a power cut; it would need to become async in the supervisor. Next: C6 (C1, C3, C4 are in PRs #200, #203, #204).
## 2026-12-24: scan C4, the update health check asks the bound address

- Problem: after an update, `confirmUpdateHealthy` asked `http://127.0.0.1:<port>/api/v1/health`. A server started with `HOST=10.0.0.5` (bound to one address) does not answer on loopback, so the good new version never confirmed and the supervisor rolled it back at the deadline.
- Fix (`services/system/updater/health.ts`, `server.ts`): new `healthProbeUrl(host, port)`: a wildcard or missing host (`0.0.0.0`, `::`) goes through loopback (`127.0.0.1` / `[::1]`), any other host is asked directly (IPv6 in brackets). `server.ts` passes `HOST`.
- Verified: 2 new cases in `tests/unit/updater/health.test.ts` (both fail without the fix); all updater unit suites 71/71; eslint clean; typecheck left to CI.
- Open: C1 (#200) and C3 (#203) wait for CI; next C5 (a rollback restores Mayo but not the other packages the update changed).
## 2026-12-24: scan C3, a job cut off by a server stop is retried

- Problem: `processNextJob` marks a job `running` before calling its handler and only claims `pending`/`failed` jobs. If the server stopped or crashed mid-run, the row stayed `running` for ever: the webhook delivery, media variants or plugin job was silently lost (and the recurring publish job only came back because `scheduleNextPublishJob` re-seeds it).
- Fix (`services/jobs/job-queue.ts`): `recoverStaleJobs` (called at the start of `processNextJob`) hands back every job still `running` 15 minutes (`STALE_RUNNING_JOB_MS`) after it was claimed. The cut-off run counts as an attempt: the job becomes `failed` (due now, retried at once) or `dead` when that was its last attempt, with `lastError` "Interrupted: the server stopped while this job was running." A job claimed less than 15 minutes ago is left alone (another server may still be running it; no job type runs that long).
- Verified: new case in `tests/integration/background-jobs.test.ts` (stale job retried and completed with attempts 2, exhausted one dead with attempts 3, recent one untouched); fails without the fix. `background-jobs`, `plugin-jobs`, `scheduler-job-chain` 13/13; eslint clean; typecheck and the PG/MySQL suites left to CI.
- Open: C1 (#200) and C2 (#202) wait for green CI after main was merged in. **Next: C4** (updates rolled back on a server bound to one address).

## 2026-12-24: scan C9, page views no longer rescan every theme

- Problem: with an uploaded theme active, `handleCustomThemeRequest` called `listInstalledThemes` on every public request. That listed every theme folder, ran `scanPackageSecurity` over all files of each uploaded theme and asked the database whether each Astro theme needed a build, only to pick the active one.
- Fix (`services/themes/theme-service.ts`): new `findServedTheme(slug, baseDir)` reads only the active theme's `theme.json` (folder named after the slug first, then the other manifests, then the bundled themes). The request handler uses it. The admin list, activation, rebuild, telemetry and marketplace still use `listInstalledThemes` with the scan.
- Verified: `tests/integration/theme-request-no-rescan.test.ts` (3 cases: three page views run 0 scans, was 6 before the fix; the admin list still scans both themes; folder-name/default/unknown lookups). `theme-account-pages`, `site-date-settings`, `docs-build-theme` pass (13 tests). `theme-plugin-zip`, `members-html-theme` and other SSR theme suites fail the same way on `main` here (no `dist` build): left to CI. Eslint clean; tsc -> CI.
- Open: C7 (#207) and C8 (#208) wait for CI. **Next: C10** (a plugin that dies while restarting stays off but shows as active).
## 2026-12-24: scan C8, plugin jobs and schedule runs happen on one server only

- Problem: with two servers on one database, both minute pollers read the same due one-off job (`ctx.schedules.at`) and both ran it (two emails, possibly two charges); both servers' timers also ran every `ctx.schedules.every` task. The only guards were in-process (`busy` sets).
- Fix (`services/plugins/plugin-schedules.ts`): new `swapSetting` (compare-and-swap on the site_settings row: update only while the row still holds the value that was read; `execUpdateReturning`, so it works on SQLite, PostgreSQL and MySQL). `runDueJobs` claims a job before running it: its time moves `JOB_LEASE_MS` (15 min) ahead and the attempt is counted, so a second server skips it and a server that dies mid-run hands it back as a failed try. Timer runs (`runSchedule(..., { claim: true })`) skip when another server ran the schedule in the last half interval or won the swap. A direct `runSchedule()` call still runs at once (tests, admin).
- Verified: new case in `tests/integration/plugin-jobs.test.ts` (slow job + second "server" with empty memory: runs once) and in `plugin-p19.test.ts` (timer run right after a run is skipped); both fail without the fix. `plugin-jobs`, `plugin-p19`, `background-jobs` 15/15; eslint clean; typecheck and PG/MySQL suites left to CI. Docs: plugins/schedules-and-mail.mdx (no more "make it safe to repeat because every server runs it").
- Open: #206 (C6) and #207 (C7) wait for CI. **Next: C9** (custom theme lists all themes on every page view), then C10.

## 2026-12-24: scan C7, SQLite setup after a failed server database

- Problem: `POST /api/v1/setup/install` with PostgreSQL or MySQL set `DATABASE_CLIENT`/`DATABASE_URL` in `process.env` and in `.env` before connecting. When that install failed (server down, wrong password), both stayed set, so the next try with SQLite still opened the failed server (500) and a restart would have used it too.
- Fix (`server/routes/setup.ts`): `persistDatabaseEnv` now remembers the previous env values and `.env` text and returns an undo; the install `catch` calls it, so a failed server install leaves the site exactly as before.
- Verified: new `tests/integration/setup-failed-server-db.test.ts` (PostgreSQL on port 1 fails, then SQLite installs, env and `.env` clean, dialect sqlite); fails without the fix. `setup-api`, `setup-token` pass; `branding-and-setup` G15 public-HTML case fails the same on main (no dist build). eslint clean; typecheck left to CI.
- Open: #205 (C5) and #206 (C6) wait for CI / a main merge. Next: C8 (plugin jobs run twice with two servers).

## 2026-12-24: scan C10, a plugin that dies during a restart is counted as a crash

- Problem: the crash supervisor in `activatePluginInWorkerSandbox` restarts a crashed plugin with backoff and deactivates it after 3 crashes in 60 s. But when the *restarted* process died before it said "ready" (out of memory while loading, killed, spawn error), its `exit` handler only rejected the start promise, which the supervisor swallowed: no crash counted, no new restart, no deactivation. The plugin stayed off while the database and admin showed it as active.
- Fix (`services/shared/security-scanner.ts`): crash handling moved into `handleCrash()`; a restart that fails before ready (`exit` or `error`) now goes through it (once per child), so it is restarted again or deactivated with the usual notice. The first start is unchanged (its failure still reaches the caller).
- Verified: new `tests/unit/plugin-restart-crash.test.ts` (plugin crashes, every restart runs out of its 64 MB heap while loading, expects auto-deactivation and 3 crashes); fails without the fix (`expected null to be 'restart-crash'`). `plugin-runner-escape`, `plugin-payment-gateways` pass; `plugin-site-slots` 4 SSR cases fail the same on main (no dist build). eslint 0 errors; typecheck left to CI.
- Open: #208 (C8) and #209 (C9) wait for CI. After C8 to C10 merge, R1 (2026-12-23 scan, groups A to C) is complete; next is R2.
## 2026-12-24: R3 last item, CONTRIBUTING for plugin and theme authors (branch `docs/plugin-author-contributing`)

- `CONTRIBUTING.md` has a new section "Plugin and theme authors": scaffold, the 30-minute guides and `docs/extension-api.md`, `mayocms/testing`, `plugin:pack` / `theme:pack` / `theme:build`, signing and listing rules, review guidelines, and the rules for the free collection (`free-plugins/`, `free-themes/`, MIT, own names and code, one per PR with README, manifest, licence and tests).
- New issue templates `.github/ISSUE_TEMPLATE/plugin_request.md` and `theme_request.md` (labels `plugin-request` / `theme-request`; GitHub ignores a label that does not exist yet, the owner can add them).
- Verified: new `tests/unit/contributing-docs.test.ts` (section present, every link points to a real file, every CLI command named exists in `cli.ts`, both templates have name/about/title/labels); 4 of 5 cases fail without the change. `agent-docs`, `review-docs`, `reference-docs` pass; eslint clean.
- Open: R3 is done. #209 (C9) and #210 (C10) wait for CI, then R1 is done. **Next: R4 free plugins and themes** (first: newsletter signup), or R5/R7 items.

## 2026-12-24: R4 free plugin "Newsletter" (branch `feat/free-plugin-newsletter`)

- Merged #211 (R3 CONTRIBUTING, all CI green, Vercel = rate limit only); merged main into #210 (C10, clean) so its CI runs again.
- New `free-plugins/mayo-newsletter` (MIT, own code): `/newsletter` sign-up page (form rendered by Mayo), subscriber stored `pending` in its own model `signup` with only a SHA-256 hash of a random link key, confirmation email; `/newsletter/confirm` and `/newsletter/unsubscribe` act only on a button press (form POST), so mail scanners that open links change nothing; welcome email carries the unsubscribe link. The sign-up answer is the same whether or not the address is already on the list. Optional link under posts (`post:after-content`). Admin → Newsletter: counts + searchable list with delete (routes need `settings:manage`, the hash is never sent). Plugin routes get no site address, so the setting **Site address** is required for the email links; until it is set the page says "Sign-up opens soon" and nothing is sent. Note for plugin authors: `URL` is not a global in the sandbox, use `require('url')`.
- Verified: new case in `tests/integration/free-plugins.test.ts` (install from ZIP, closed without address, invalid email, sign-up mail with link, confirm page has the button, bad token refused, confirm + welcome mail with unsubscribe link, repeat sign-up sends nothing, stats, unsubscribe, 401 for visitors, delete). It reads the plugin pages through `resolvePluginPage` + `renderPluginForm`, so it does not need the Astro build; the three older cases in that file need `dist` (fail here without a build, same on main) and run on CI. eslint clean.
- Open: catalogue entry needs the signed ZIP (owner's PC). Sending newsletters is not included (plugin mail is 50/hour); README says how to export the confirmed list. **Next R4 item: redirects manager UI.**

## 2026-12-24: R4 free plugin "Booking" (branch `feat/free-plugin-booking`)

- PR #213 (FAQ) had a stale conflict flag: merged main in (no file changes), pushed; it waits for CI again.
- Contact forms: the built-in form builder already does them, so no plugin. New `free-plugins/mayo-booking` (MIT, own code): `/book` step 1 picks a service and an open day (form POST `/pick`, which only redirects), step 2 offers only the free times of that day plus name, email, message (POST `/request`). Each booking stores `slot = "YYYY-MM-DD HH:MM"` in a **unique** model field, so the database refuses a second booking of the same time; declined or cancelled bookings get `slot = "free:<id>"`. Visitor email with a cancel link (`/book/cancel`, button only; SHA-256 hash of the key stored); optional owner notify address for new requests and cancellations. Admin → Bookings: counts, list (no hash or slot key sent), Confirm / Decline (emails the visitor, 409 when not active any more) / Delete; routes need `settings:manage`. Settings: site address (closed until set), services, open days, hours, slot length, days ahead. Days and times are UTC; the first bookable day is tomorrow.
- Note for plugin authors: plugin model fields have no `textarea` type (use `text`; the form field can still be a textarea).
- Verified: new `tests/integration/free-plugin-booking.test.ts` (3 cases: closed without address; step 1/2 lists, invalid service/day/time/email refused, request + both emails, held time hidden and refused, two simultaneous requests for one time give one booking, cancel by button frees the time; admin-only list without keys, confirm/decline emails, decline frees the time, 409/404, stats, delete), 3/3 pass. With `unique` removed the simultaneous case still passed (the two requests ran one after another here), so the unique guard is only partly covered by the test. eslint clean.
- Open: catalogue entry needs the signed ZIP (owner's PC). No per-staff calendars, no payments. **Next R4 item: analytics (check for a page-view hook first), then events calendar, image gallery.**
## 2026-12-24: R4 free plugin "FAQ and Testimonials" (branch `feat/free-plugin-faq`, stacked on #212)

- Merged #210 (C10, all CI green, Vercel = rate limit only). #212 (newsletter) was still running CI; this branch is based on it with main merged in.
- R4 "redirects manager UI": already in core (Admin → Tools → Redirects), skipped. Cookie consent and comments spam filter need core hooks first: added as R4a / R4b in `TASKS.md`.
- New `free-plugins/mayo-faq` (MIT, own code): models `question` (question, answer, topic, order) and `testimonial` (quote, name, role, order), edited on Mayo's own model screens via admin menu children (`"model"`), plus a help page. Shortcodes `[faq topic limit]` and `[testimonials limit]` with editor blocks; `/faq` page grouped by topic (setting to turn it off, returns 404); `site.part` + `site.data` `faq` / `testimonials` for themes (data has no ids). All text escaped, answers split into paragraphs. No REST routes of its own.
- Verified: new case in `tests/integration/free-plugins.test.ts` (empty output, topic filter case-insensitive, order, limit, escaping, /faq grouping, theme part + data, page off -> 404); fails without the plugin (ENOENT on install). Newsletter + FAQ cases pass locally (no dist needed); the three older cases need `dist` and run on CI. eslint clean on the test (the plugin folder is outside the lint base path, like the other free plugins); `node --check` on the plugin.
- Open: catalogue entry needs the signed ZIP (owner's PC). **Next R4 item: contact and booking forms.**

## 2026-12-24: R4 free plugin "Events Calendar" (branch `feat/free-plugin-events`)

- Merged #214 (Booking; all CI green, Vercel = rate limit only) and merged main into this branch.
- R4 analytics checked first: a plugin cannot count page views (slots run only on a route-cache miss, no request hook), so it is a core item now: R4c in `TASKS.md`.
- New `free-plugins/mayo-events` (MIT, own code): model `event` (title, starts, ends, all day, location, description, link, optional address name) edited on Mayo's model screens under Admin → Events, plus a help page. `/events` lists running events (started, end still ahead) and coming ones by month, `/events/past` the latest 100 finished ones (setting to turn it off: 404), `/event/<address name or id>` one event (404 when unknown). `[events limit]` shortcode and editor block; theme part and data `upcoming` (no record ids). Times in the site time zone (`options:read:timezone`) and site language via `Intl`. Queries use the model `where` operators (`starts.gte`, `ends.gte`), so no full table scan. Note: Mayo's sanitiser drops `<div class>` wrappers from plugin HTML, so the output is plain `<h3>` + `<p>`.
- Verified: new `tests/integration/free-plugin-events.test.ts` (empty state; order running -> coming, finished one only on /events/past; 04:30 UTC shown as 10:00 in Asia/Kolkata; all-day without time; escaping; page by address name and by id, unknown 404; theme part/data; past page off). 2/2 pass; fails without the plugin (ENOENT). eslint clean on the test; `node --check` on the plugin.
- Open: catalogue entry needs the signed ZIP (owner's PC). No `.ics` download (plugin routes answer JSON only). **Next R4 item: image gallery.**

## 2026-12-24: R4 "backup to S3", off-site copy of scheduled backups (branch `feat/backup-s3-copy`)

- PR #216 (gallery) still had `test (ubuntu-latest)` and `e2e` running, so not merged at first; it turned green while this PR was made and was merged (#238); this branch has `origin/main` merged in.
- A plugin cannot do this (the sandbox gives no file access to `data/backups`), so it is a small opt-in core feature: new env `BACKUP_S3_BUCKET` and `BACKUP_S3_PREFIX` (default `mayo-backups/`). `copyBackupOffsite()` in `services/db/backup-service.ts` uploads a backup with a SigV4 PUT through the existing `S3StorageProvider`, using `S3_ENDPOINT`/`S3_REGION`/keys. It refuses `BACKUP_S3_BUCKET == S3_BUCKET` (the media bucket must be public; backups hold password hashes). The scheduler calls it after each scheduled backup; a failed upload is logged and the local backup stays. Off by default, so nothing changes for existing sites.
- Docs: `guides/backups.mdx` (new "Off-site copy (S3)" section, lifecycle rule for old copies), `configuration.mdx`, `.env.example`.
- Verified: new `tests/unit/backup-offsite.test.ts` (5: off without bucket, signed PUT URL/body/credential scope, empty prefix, media bucket refused, unsafe name + 403 reported) and a new case in `tests/integration/backup-scheduler.test.ts` (scheduler uploads the backup to a local fake S3 server, same size); all 6 fail without the change. `env-docs`, `env-example`, `object-storage`, `db-backup-restore`, `backup-restore-migrate` pass; `tsc --noEmit` for core clean; eslint clean.
- Open: manual backups (admin/CLI) are not copied, only scheduled ones; old copies in the bucket are not pruned (bucket lifecycle rule). Not tested against real AWS/R2 (no account). #216 merged. **Next: the free themes (first: blog).**
## 2026-12-24: R4 free plugin "Image Gallery" (branch `feat/free-plugin-gallery`)

- Merged #215 (Events Calendar; all CI green, Vercel = rate limit only).
- Found first: the plugin HTML allowlist dropped every `<img>`, so no shortcode or theme part could show a picture. Core change (opt-in, strict): `sanitizePluginHtml(html, { images: true })` also keeps `figure[class]`, `figcaption` and `img` whose `src` is the site's own `/uploads/…` (no host, query, `..`, `%2e%2e` or `%2f`), rebuilt with only `src`, `alt`, `width`, `height` plus `loading="lazy" decoding="async"`. Used for shortcode output, theme parts, plugin pages and `rawHtml` blocks (`blocksToHtml`, default theme, free `mac` theme). Without the option nothing changes (`renderContent()`, emails, model rich text, `the_content` filters still drop images).
- New `free-plugins/mayo-gallery` (MIT, own code): models `photo` (media-picker picture, required description for screen readers, caption, album, order) and `album` (title, address name, description, cover, order) on Mayo's model screens under Admin → Gallery, plus a help page. `[gallery album limit]` + editor block (12 by default), `/gallery` (album tiles with cover and count, then photos without an album; setting turns it off: 404), `/gallery/<album>` (by address name, id or title), `site.part('gallery')`, `site.data('photos' | 'albums')`. Default theme CSS lays `figure.mayo-gallery-item` out three per row.
- Verified: new `tests/integration/free-plugin-gallery.test.ts` 3/3 (empty state; figures with escaped alt/caption, outside image left out, order, limit, album by name/title, unknown album empty; shortcode survives `blocksToHtml`; /gallery tiles and counts; album page, 404; theme part/data; pages off) and fails without the sanitizer change (2 cases). `tests/unit/html-sanitizer.test.ts` +15 cases (allowed image rebuilt; 12 hostile `src` forms dropped; off by default; no rebuilt tags). Existing shortcode/tiptap/design/table/plugin-blocks/booking/plugin-theme-data suites pass; `plugin-pages.test.ts` SSR cases need `dist` (not built on this server) and run on CI. eslint 0 errors; tsc -> CI.
- Open: catalogue entry needs the signed ZIP (owner's PC). Pictures on S3 are not shown (local uploads only). Premium themes should pass `{ images: true }` for `rawHtml` (TASKS, owner's PC). **Next R4 item: backup to S3 (check core backup first), then free themes.**

## 2026-12-24: R4 first free theme "Margin" (blog, branch `feat/free-theme-blog`)

- Merged #217 (backup to S3; all CI green, Vercel = rate limit only).
- New `free-themes/margin` (MIT, own design and code): Astro source theme installed like MAC (folder or source ZIP, built on activation). Own router with the template hierarchy (members pages, previews and plugin pages `private, no-store`, hreflang, plugin redirects), templates `index` (site title, tagline, optional `home` page text, latest posts, newer/older), `single`/`page` (categories, lede, author, date via `formatSiteDate` in the site time zone, reading time, cover, every core block, tags, `post:after-content` slot, comments, members lock, visual-editor layout), `archive` (category/tag/type), `search` (GET form, works without JS), `404`. Light and dark from `prefers-color-scheme`, accent from the site colour checked for 4.5:1 on both backgrounds, system fonts only (Settings font honoured), header submenus as `<details>` (no JS needed), footer newsletter box when a `newsletter` form exists. One deferred script `public/margin/margin.js` sends forms and comments to Mayo's API.
- Verified: new `tests/unit/free-themes.test.ts` (7: manifest via `ThemeManifestSchema`, MIT licence, README, router + all 6 templates, imports only `mayocms/theme`/`astro`/own files that exist, no inline `<script>`, no outside URL, `@import` or `@font-face`, referenced public files exist, dark mode + reduced motion + focus styles + skip link, scanner: only the browser `fetch` warning to `/api/v1/`); fails without the theme (ENOENT). Every `.astro`/`.ts` file compiles with `@astrojs/compiler` + TypeScript transpile (syntax only). New `tests/e2e/theme-margin.e2e.ts` (copy, activate = real build, home/post/page/tag/search/404 with one h1, own stylesheet, no inline scripts, `expectAccessible` light and dark): runs on CI (no `dist` on the agent server). eslint clean.
- Open: catalogue entry and screenshots need the owner's PC (signed source ZIP). **Next R4 theme: magazine.**

## 2026-12-24: R4 free theme "Press", magazine (branch `feat/free-theme-magazine`)

- Merged #218 (Margin; all CI green, Vercel = rate limit only) and merged main into this branch.
- New `free-themes/press` (MIT, own design and code, Astro source theme built from Margin's structure): centred masthead with a section bar (the `header` menu; without one, the six categories with the most posts), front page with the newest post as the lead story (picture, section, title, excerpt), a "Latest" grid of the next posts with their pictures, newer/older links, then sections for the three biggest categories (their newest posts not already shown) and a "Topics" list; post pages end with "More in <section>" (up to three stories from the first category); category archives show the category description and the newest story large; search results as a compact list. Crimson accent (Mayo's default blue = not chosen), serif body with sans-serif headlines, light and dark from the visitor's setting, system fonts only, no inline script. No date in the masthead on purpose (the route cache would show a stale day).
- Verified: `tests/unit/free-themes.test.ts` now checks `press` too, 13/13 pass; fails without the theme folder. All `.astro` files compile with `@astrojs/compiler` (0 errors). New `tests/e2e/theme-press.e2e.ts` (build on activation; home, post, page, category, search, 404 with one h1, own CSS, no inline script, axe; lead story and "More in" stories; dark background) runs on CI (no Astro build on this server). eslint clean on both test files.
- Open: catalogue entry needs the signed ZIP (owner's PC). Press repeats Margin's shared parts: move them to `free-themes/_shared` with a pack step before or with the third theme. **Next: portfolio theme.**

## 2026-12-24: R4 free theme "Folio", portfolio (branch `feat/free-theme-portfolio`, stacked on #219)

- #219 (Press) still had `test (ubuntu-latest)` and `e2e` running at the start of this run, so it is not merged yet; this branch is stacked on it.
- New `free-themes/folio` (MIT, own design and code, built from the Press structure): header with name or logo left and the `header` menu right (without a menu: "Work" and "Search"), home page 1 with a large introduction (site title, tagline, text of a published `home` page), type filters (`Filters.astro`: "All" and the eight categories with the most posts as plain links, the current one marked with `aria-current` and always listed), work grid of picture tiles (`Tile.astro`: featured or first image, a lettered tile with the initials when a post has no picture, title, type); project pages with a facts row (type, date in the site time zone and format, tags, members badge), full-width cover, narrow text column, comments and "More work" (three more of the same category, or the newest of the type); category archives with the filters; search as a list. Teal accent (Mayo's default blue = not chosen, contrast-checked for light `#ffffff` and dark `#101112`), system sans-serif, small tile zoom only with `prefers-reduced-motion: no-preference`, no inline script.
- Verified: `tests/unit/free-themes.test.ts` now checks `folio` too, 19/19 pass; fails without the theme folder. All `.astro`/`.ts` files compile with `@astrojs/compiler` + TypeScript transpile (0 errors). New `tests/e2e/theme-folio.e2e.ts` (build on activation; home, project, page, category, search, 404 with one h1, own CSS, no inline script, axe; tile with type and lettered mark, filters marked, facts and "More work"; dark background) runs on CI (no Astro build on this server). `no-legacy-branding` passes. eslint clean on both test files.
- Open: catalogue entry needs the signed ZIP (owner's PC). Three themes now repeat the same parts: new TASKS row R4d (move them into `free-themes/_shared`). **Next: R4d, then the agency theme.**

## 2026-12-24: R7 small gaps (PAYMENTS_PROVIDER, wizard SITE_URL line)
- `packages/core/.env.example` now lists `PAYMENTS_PROVIDER` (commented, Stripe); `tests/unit/env-example.test.ts` drops it from the skip list (fails without the line). Razorpay variables stay out.
- Setup wizard: the done screen moved to `src/admin/setup/InstallComplete.tsx`; it shows the browser address and the exact `SITE_URL=<origin>` line for `.env` (wizard does not write `.env`). Docs: `install/setup-wizard.mdx`. Test `tests/unit/setup-site-url.test.tsx` (3 tests, fail without the component).
- Verified: both unit files pass; `tsc -p tsconfig.admin.json` clean; eslint clean on changed files. Full suite/typecheck -> CI.
- Open: R7 body search on PostgreSQL/MySQL; #221 (free themes shared kit) waiting for CI, then the agency theme.
## 2026-12-24: R4d free themes shared kit (branch `feat/free-themes-shared`, based on main after #220 merged)

- #220 (Folio) still had `test (ubuntu-latest)` and `e2e` running at the start of this run, so this branch is stacked on it.
- New `free-themes/_shared` (README with the file map): `Blocks`, `Comments`, `MembersLock`, `Footer`, `Pager` (labels now a `noun` prop: Margin "posts", Press "stories", Folio "work", same text as before), `kit.ts` (the common `lib.ts` helpers plus `accentTokensFor(color, fallback, {light, dark})` and `topTerms`), the router `pages/[...slug].astro` and `public/forms.js`. New `scripts/free-themes-sync.mjs` copies them into each theme (`components/shared/*`, `pages/*`, `public/<slug>/<slug>.js`); the copies are committed so each theme folder and ZIP stays self-contained and the e2e folder copies keep working. Each theme's `lib.ts` re-exports `shared/kit` and keeps its own accent (`accentTokens`) and `topSections` / `topTypes`. Only comments changed in the shared files (theme names replaced); no visual change.
- Verified: `tests/unit/free-themes.test.ts` 23/23 (new: `--check` exits 0, every theme carries unchanged copies and no leftover private copy); the 3 new cases fail when a copy drifts or an old `components/Pager.astro` is put back. All 87 `.astro`/`.ts` files under `free-themes` compile with `@astrojs/compiler` + TypeScript transpile (0 errors). eslint clean on the test. The theme e2e suites (Margin, Press, Folio) prove the real build on CI.
- Open: catalogue entries need signed ZIPs (owner's PC). **Next: agency theme on the kit.**

## 2026-12-24: R4 free theme "Signal", agency (branch `feat/free-theme-agency`)

- #222 (R7 small gaps) still had `test (ubuntu-latest)` and `e2e` running at the start of this run, so it is not merged yet; this branch is based on main.
- New `free-themes/signal` (MIT, own design and code, on the `_shared` kit; `signal` added to `KIT_THEMES` and `COLLECTION`): header with the `header` menu, "Search" and a "Contact" button when a published `contact` page exists (a fresh install has one); front page 1 with the tagline as the headline (site title above it), "Start a project" (to `contact`) and "See our work", the `home` page text, "What we do" (the blocks of the published `services` page, a columns block becomes service cards, link to the page), the type filters and the newest case studies (posts) as cards with type, title and excerpt (lettered card without a picture), newer/older, then "What clients say" (up to three testimonials from `getPluginData('mayo-faq', 'testimonials')`, left out when the plugin is not active); case study pages with facts, cover and "More case studies"; a "Have a project in mind?" band (contact page excerpt as the line) above the footer on every page except the contact page. Violet accent, contrast-checked against the surface colours (#f4f3f8 / #1b1922) so it also passes on the page backgrounds; dark background #0f0e14; system fonts; no inline script. The quote parser is in `components/quotes.ts` (no imports) so the unit test can run it.
- Verified: `tests/unit/free-themes.test.ts` 32/32 (Signal through every collection check, plus the quote parser: wrong shapes dropped, trimmed, empty role = null, limit; and the wiring of contact, services, quotes and the band); fails without the theme folder. All 23 `.astro`/`.ts` files compile with `@astrojs/compiler` + TypeScript transpile (0 errors); `free-themes-sync --check` clean; `no-legacy-branding` passes; eslint clean on both test files. New `tests/e2e/theme-signal.e2e.ts` (build on activation; home, case study, page, category, search, 404 with one h1, own CSS, no inline script, axe; hero and header CTA to `/contact`, services cards, card excerpt and lettered mark, no quotes section without the plugin, band with the contact excerpt, band hidden on `/contact`; dark background) runs on CI (no Astro build on this server).
- Open: catalogue entry needs the signed ZIP (owner's PC). The quotes section is not covered by an e2e test with the plugin installed (no e2e installs a third-party plugin yet). **Next: restaurant theme.**

## 2026-12-24: R4 free theme "Ember", restaurant (branch `feat/free-theme-restaurant`, stacked on #223)

- #223 (Signal) still had `test (ubuntu-latest)`, `e2e`, `mysql` and `mariadb` running at the start of this run, so this branch is stacked on it (both touch the kit README, the sync script and the collection test).
- `toQuotes` moved from `free-themes/signal/components/quotes.ts` into the kit (`free-themes/_shared/components/quotes.ts`, copied to every kit theme as `components/shared/quotes.ts`); Signal imports it from there, no behaviour change.
- New `free-themes/ember` (MIT, own design and code, on the kit; `ember` added to `KIT_THEMES` and `COLLECTION`): header with the `header` menu (or "Menu" when a `menu` page exists), "Search" and a "Book a table" button when a published `reservations` page exists; front page 1 with the tagline as the headline, "Book a table" and "See the menu", the `home` page text, "From the menu" (the first six dishes), "Visit us" (blocks of the `visit` page), "Coming up" (`getPluginPart('mayo-events', 'upcoming', { limit: 3 })`), "What guests say" (`mayo-faq` testimonials), then news cards; `templates/page-menu.astro` reads the `menu` page as a menu with `components/menu.ts` (no imports): a heading starts a section, text before the first dish is the section note, a line ending in a price (after dots, a dash, ` | ` or a tab; currency marks allowed) is a dish, the next unpriced line its description; lines can be paragraphs, list items or hard-break lines; no priced line, a visual-editor layout or a members lock -> the normal page view. Booking band ("Come and eat with us", reservations excerpt) above the footer on every page except `reservations`. Terracotta accent contrast-checked on the surface colours (#f6ece0 / #221b16), cream background, dark #15110e, system serif headings, no inline script.
- Verified: `tests/unit/free-themes.test.ts` 43/43 (Ember through every collection check; menu parser: six separator/currency forms, non-dish lines, sections, notes, descriptions, hard breaks, list items, junk blocks, no-price page = []; wiring); the Ember cases fail without the theme folder. All 141 `.astro`/`.ts` files under `free-themes` compile with `@astrojs/compiler` + TypeScript transpile (0 errors); `free-themes-sync --check` clean; `no-legacy-branding` passes; eslint clean on both test files. New `tests/e2e/theme-ember.e2e.ts` (build on activation; home, post, page, menu, category, search, 404 with one h1, own CSS, no inline script, axe; hero and header buttons, dishes and price on the front page, visit text, no events/quotes sections without the plugins, booking band and its absence on `/reservations`, menu sections/note/price/description; dark background) runs on CI (no Astro build on this server).
- Open: catalogue entry needs the signed ZIP (owner's PC). A line like "Open 9 - 5" inside the menu page reads as a dish (documented rule: a line ending in a number after a dash). **Next: local service theme.**

## 2026-12-24: R4 free theme "Keystone", local service (branch `feat/free-theme-local-service`, stacked on #224)

- #224 (Ember) still had `test (ubuntu-latest)` and `e2e` running at the start of this run, so it is not merged yet; this branch is stacked on it.
- New `free-themes/keystone` (MIT, own design and code, on the `_shared` kit; `keystone` added to `KIT_THEMES` and `COLLECTION`) for plumbers, electricians, cleaners and other local services: header with the `header` menu (without one: "Services" and "Areas" when those pages exist), "Search", the phone number as a tap-to-call link and a "Get a quote" button; front page 1 with the tagline as the headline, "Get a quote" (the published `quote` page, else `contact`) and "Call <number>", the `home` page text, "Our services" cards, "Areas we cover", "What customers say" and "Common questions" (both from `mayo-faq`, left out without it; questions as `<details>`, link to `/faq`), tips and news cards, newer/older; posts with facts, cover and "More tips and news"; a "Need a hand?" band (quote page excerpt, quote button, call button) above the footer on every page except the quote page. The parsers are in `components/service.ts` (no imports): `phoneOf` (contact page: first `tel:` link, else the first phone-like text; `toPhone` keeps only digits and a leading + in the `tel:` link, 6 to 15 digits), `toServices` (a heading per service with the paragraph under it, or list items "Name — line" / "Name: line", up to 9, text cut at 280), `toAreas` (list items, or paragraph lines split at commas; deduplicated, names up to 60 characters), `toQuestions` (mayo-faq data). Deep green accent contrast-checked on the surface colours (#edf3ef / #17201b); dark background #0e1411; system fonts; no inline script.
- Verified: `tests/unit/free-themes.test.ts` 56/56 (Keystone through every collection check, plus the four parsers and the wiring); the new cases fail without the theme (ENOENT, seen before the theme files were written). All 25 `.astro`/`.ts` files compile with `@astrojs/compiler` + TypeScript transpile (0 errors; a regex literal with `{2,}` inside template markup broke the compiler, moved to the frontmatter); `free-themes-sync --check` clean; `no-legacy-branding` passes; eslint clean on both test files. New `tests/e2e/theme-keystone.e2e.ts` (build on activation; home, post, page, category, search, 404 with one h1, own CSS, no inline script, axe; quote and call buttons with `tel:02079460958` from the contact page text, services cards, areas, card excerpt and lettered mark, no reviews or questions without the plugin, band with the quote excerpt, band hidden on `/quote`; dark background; the `quote` page it creates is deleted afterwards) runs on CI (no Astro build on this server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Reviews and questions are not covered by an e2e test with `mayo-faq` installed. **Next: documentation theme.**

## 2026-12-24: R4 free theme "Quire", documentation (branch `feat/free-theme-docs`)

- Merged #225 (Keystone) at the start of this run (all GitHub Actions checks green; the external Vercel status is not a CI check). This branch was stacked on it and now has origin/main merged in.
- Kit: `free-themes/_shared/components/anchors.ts` (`slugifyHeading`, `headingAnchors(blocks)`: unique ids for level 2 and 3 headings) and a `Blocks` `anchors` prop (default off, so the other themes render exactly as before), synced to every kit theme.
- New `free-themes/quire` (MIT, own design and code, on the kit; `quire` in `KIT_THEMES` and `COLLECTION`) for product docs, help centres and handbooks: the `header` menu is the sidebar (item with children = section, its own link the first page; top-level pages share an untitled section; links to `/` are dropped because the site name links home; without a menu, or with only Mayo's stand-in Home menu, every published page except `home` by title, up to 100); breadcrumbs, previous / next (on-site paths only) from the reading order; "On this page" when a page has two or more headings; "Last updated" in the site time zone and date format; front page with the tagline as headline over a search box, the `home` page text, "Browse the docs" cards (first five pages per section) and "Latest updates" (posts) with newer/older; posts get an "Updates" breadcrumb, date and comments. Helpers in `components/docs.ts` (no imports: `pathOf`, `toSections`, `readingOrder`, `placeOf`). README with a three-step setup.
- Verified: `tests/unit/free-themes.test.ts` + `no-legacy-branding` 71/71 (Quire through every collection check, plus `pathOf` refusing outside / protocol-relative / backslash links, sections from a menu with the home link dropped, the stand-in menu treated as no menu, the 100-page cap, reading order with duplicates and outside links skipped, `placeOf`, and the wiring); the home-link case fails without the `pathOf(href) !== '/'` check. All 23 `.astro`/`.ts` files compile with `@astrojs/compiler` + TypeScript transpile (0 errors); `free-themes-sync --check` clean; eslint clean on the test files. New `tests/e2e/theme-quire.e2e.ts` (build on activation; home, page, post, category, search, 404 with one h1, own CSS, no inline script, axe; search hero, "Start here" card, updates, breadcrumbs, contents linked to heading anchors, sidebar current page, previous / next, "Last updated", Updates breadcrumb on a post; dark background) runs on CI (no Astro build on this server).
- Open: catalogue entry needs the signed ZIP (owner's PC). The sidebar-from-menu path is unit-tested only (the e2e site has no header menu). **Next: landing page theme.**

## 2026-12-24: R4 free theme "Beacon", landing page (branch `feat/free-theme-landing`, stacked on #226)

- #226 (Quire) still had `test (ubuntu-latest)` and `e2e` running at the start of this run, so it is not merged yet; this branch is stacked on it (both touch `KIT_THEMES`, `COLLECTION` and the kit README).
- `toQuestions` (mayo-faq questions) moved from `free-themes/keystone/components/service.ts` into the kit (`_shared/components/quotes.ts`, copied to every kit theme); Keystone imports it from there, no behaviour change. Kit README: fixed a broken table row, lists every kit theme.
- New `free-themes/beacon` (MIT, own design and code, on the kit; `beacon` added to `KIT_THEMES` and `COLLECTION`) for a product, app, SaaS or launch: header with the `header` menu (without one: "Features", "Pricing", "Blog" (`/#blog`) when they exist), "Search" and a "Get started" button (published `signup` page, else `contact`); front page 1 with a centred hero (site title, the tagline as headline, the `home` excerpt, "Get started" and "See pricing" or "Learn more"), the `home` text, numbered feature cards from the `features` page (its title and excerpt head the section), "What people say" (`mayo-faq`), plan cards from the `pricing` page, "Common questions" (`mayo-faq`), "From the blog" cards; `templates/page-pricing.astro` shows the pricing page as plans (normal view without prices, with a visual-editor layout or when locked) with questions under them; a "Ready to start?" band above the footer on every page except the start page. Parsers in `components/landing.ts` (no imports): `toFeatures` (headings + first paragraph, or list items "Name — line"), `parsePrice` (`$19`, `19 €`, `₹499`, `19.99 USD`, `From £9`, `Free`, period after `/`, `per` or `a`), `toPlans` (a heading per plan, the first price line, one description line, list items as features up to 10, `(popular)` / `(recommended)` / `(best value)` / `★` marks the featured plan, headings without a price dropped, up to 4). Warm orange accent contrast-checked on the surface colours (#fbf1ea 4.65:1 / #221811); dark background #110c09; system fonts; no inline script.
- Verified: `tests/unit/free-themes.test.ts` 81/81 (Beacon through every collection check, plus the price, plans and features parsers and the wiring); fails without the theme folder (module not found). All 27 `.astro`/`.ts` files of Beacon compile with `@astrojs/compiler` + TypeScript transpile (0 errors); `free-themes-sync --check` clean; `no-legacy-branding` passes; eslint clean on both test files. New `tests/e2e/theme-beacon.e2e.ts` (build on activation; home, pricing, post, page, category, search, 404 with one h1, own CSS, no inline script, axe; hero and header buttons to `/signup`, "See pricing", feature cards with the page title and excerpt, plan cards with the popular badge, price, period and start link, no quotes or questions without the plugin, start band text and its absence on `/signup`; dark background; the features, pricing and signup pages it creates are deleted afterwards) runs on CI (no Astro build on this server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Quotes and questions are not covered by an e2e test with `mayo-faq` installed. **Next: shop starter theme.**
## 2026-12-24: fix #226 e2e (Quire sidebar with a header menu present)

- CI `e2e` failed on #226: on `/quire-install` the sidebar had no current page. The e2e site has a header menu (the installer seeds Home, Blog, About, Contact; without it Mayo's stand-in is Home + "Posts", because `post` has an archive), so the sidebar showed that menu, not the test pages. Quire's rule only knew the stand-in as "Home" alone.
- Fix: `toSections(menu, pages)` treats a menu with no submenu that links to none of the site's pages as Mayo's stand-in (when the site has pages), and `getSections` always passes the pages. README says so and tells owners to replace the sample menu. The e2e now creates its own header menu ("Guides" with both docs pages) and puts the site's header menu back afterwards; the front page card is "Guides".
- Verified: new unit case (stand-in with archives, without pages, with a page link, with a submenu) fails without the fix and passes with it, `free-themes.test.ts` 71/71; Quire files compile (23, 0 errors); sync check and eslint clean. The e2e itself runs on CI.
## 2026-12-24: R4 free theme "Counter", shop starter (branch `feat/free-theme-shop`, stacked on #227)

- #226 and #227 still had `e2e` running at the start of this run (everything else green), so they are not merged; this branch is stacked on #227 (`KIT_THEMES`, `COLLECTION`, kit README).
- New `free-themes/counter` (MIT, own design and code, on the kit; added to `KIT_THEMES` and `COLLECTION`): a shop starter that works without a shop plugin. Products are posts in the category `shop` (or `products`). `components/shop.ts` (no imports): `parsePrice` (`$24`, `24 €`, `₹1,499`, `19.99 USD`, `From £9`, `Free`, plus a sale `$18 (was $24)` / `$18 was $24`), `toProduct` (first price line, first button block with a real address as the buy button), `withoutProductParts` (drops that price line and button from "Details"), `toPromises` (list items "Free delivery — On orders over $50", up to 4), `isProduct`, `orderHref`. A product without a button gets "Order" to the `order` page (or "Ask about it" to `contact`) with `?product=<slug>`; tag `sold-out` shows "Sold out" on cards and page and renders the buy button as a disabled `<button>`. Product page: square picture and buying box side by side (category, title, excerpt, price with struck-through old price and "Sale", buy button named with the product for screen readers, tags), "Details", plugin slot, comments, "You may also like" (4 products). Shop category archive: "Shop" kicker, square product cards with prices, "products" pager noun. Front page: hero with "Shop now" (shop category) and "Our story" (`about`), promises row, `home` text, "New in" (8 newest products), "What customers say" (`mayo-faq`), "From the journal" (posts that are not products). No header fallback menu (Mayo always returns a stand-in or the seeded menu). Deep rose accent (#be123c light / #fb7185 dark) through `accentTokensFor` on the surfaces #fbf3f4 / #23161a; dark background #120b0d.
- Verified: `tests/unit/free-themes.test.ts` 95/95 (Counter through every collection check, plus price, product, part removal, category, promises and wiring cases; fails without the theme: module not found). All Counter `.astro` files compile with `@astrojs/compiler` (0 errors); `free-themes-sync --check` clean; eslint clean on both test files. New `tests/e2e/theme-counter.e2e.ts` (build on activation; home, shop, product, post, page, search, 404 with one h1, own CSS, no inline script, axe; hero buttons, promises, "New in" order, sale and sold-out cards, products out of the journal, buy button from the button block, details without the price line and button, order fallback link, disabled sold-out button, dark background; deletes the pages and terms it creates) runs on CI only (no Astro build on this 1 GB server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `mayo-faq` quotes. **Next: course site theme.**

## 2026-12-24: R4 free theme "Syllabus", course site (branch `feat/free-theme-course`, stacked on #228)

- #228 (Counter) had `e2e` still running at the start of this run (every other check green), so it is not merged yet; this branch is stacked on it (`KIT_THEMES`, `COLLECTION`, kit README, TASKS row).
- New `free-themes/syllabus` (MIT, own design and code, on the kit; added to `KIT_THEMES` and `COLLECTION`): a course site that works without a course plugin. Courses are posts in the category `courses` (or `course`). `components/course.ts` (imports only the kit's `anchors.ts`): `parseFact` (known labels Level, Duration/Length, Lessons, Starts/Start date, Format, Language, Certificate, Price/Cost; a price must parse), `parseCoursePrice` (`$49`, `Free`, `₹2,999`, `From £9`, sale `$49 (was $79)`), `toCourse` (facts only from paragraphs whose every line is a fact, first value per label wins, first button with a real address is the enrol button), `toOutline` (level 2 headings = modules with the same ids as `headingAnchors()`; lessons = level 3 headings, else the first list under the module; link marks give lesson addresses), `lessonCount`, `withoutCourseParts`, `isCourse`, `enrolHref`. Course page: kicker, title, excerpt and course box (facts as a `dl`, the lesson count from the outline when no `Lessons` fact, price, enrol button named with the course) beside the picture, then "Course outline" (labelled `nav`, numbered modules linking to `#id`, lessons; lesson links through `sanitizeHref`), the body with `Blocks anchors`, topics, plugin slot, comments, "More courses". Fallback: "Enrol" to the `enrol` page or "Ask about it" to `contact`, with `?course=<slug>`. Front page: hero with "Browse courses" and "Meet your teacher" (`about`), `home` text, six newest courses, "What students say" and "Common questions" (`mayo-faq`), "From the blog" (posts that are not courses). Deep blue accent (#1d4ed8 / #93b4fd) through `accentTokensFor` on the surfaces #f1f5fe / #141c2e; dark background #0b1120.
- Verified: `tests/unit/free-themes.test.ts` 108/108 (Syllabus through every collection check, plus facts, price, course, outline with anchor ids, part removal, category and wiring cases; fails without the theme: module not found). All 20 Syllabus `.astro` files compile with `@astrojs/compiler` (0 errors); `course.ts` passes `tsc --strict --noUncheckedIndexedAccess`; `free-themes-sync --check` clean; eslint clean on both test files. New `tests/e2e/theme-syllabus.e2e.ts` (build on activation; home, courses, course, post, page, search, 404 with one h1, own CSS, no inline script, axe; hero buttons, course cards with level, duration, "4 lessons" and sale price, courses out of the blog, course box facts and enrol button from the button block, outline modules linking to anchored headings and lessons, facts and button not repeated in the text, enrol page fallback, dark background; deletes the pages and terms it creates) runs on CI only (no Astro build on this 1 GB server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `mayo-faq` quotes and questions. Lesson progress and previous/next between lesson pages need a course plugin. **Next: membership site theme.**

## 2026-12-24: R4 free theme "Commons", membership site (branch `feat/free-theme-membership`, stacked on #229)

- #229 (Syllabus) had `test (ubuntu-latest)` and `e2e` still running at the start of this run (every other check green; Vercel fails on its rate limit as before), so it is not merged yet; this branch is stacked on it (`KIT_THEMES`, `COLLECTION`, kit README, TASKS row).
- New `free-themes/commons` (MIT, own design and code, on the kit, started from Beacon's files; added to `KIT_THEMES` and `COLLECTION`): a membership site on Mayo's own members-only posts, no plugin needed. `components/membership.ts` (no imports): `toPerks` and `toPlans`/`parsePrice` (Beacon's readers, renamed for perks), `planSlug` (ASCII letters and digits joined by `-`, at most 60) and `joinHref` (`?plan=` or `&plan=`; no plan or an empty slug keeps the address). `lib.ts`: `getJoinTarget` (`join`, `signup`, then `/register` when `registrationOpen`, then `contact`), `getPerksPage`, `getMembershipPage` (`membership`, `plans`, `pricing`), `getMemberAndFreePosts` (newest 24 posts split by visibility). Header: menu (fallback Perks, Membership, Blog), Search, "Sign in" (`signInHref` of the page, not on `/login`), "Join". Front page: hero, `home` text, perks, "New for members", plans, quotes, questions, "Free to read" (members posts shown above are left out). `MembershipPage.astro` for `page-membership`/`page-plans`/`page-pricing`. `MembersGate.astro` (kit `MembersLock` + plans) replaces the lock in `Article.astro`. `JoinBand.astro` hidden on the join page, `/login`, `/register`, `/account`. Indigo accent (#4338ca) through `accentTokensFor` on the surfaces #eff0fb / #191a36; dark background #0c0d1d. The header is the same for every visitor (route cache), so "Sign in" always shows.
- Verified: `tests/unit/free-themes.test.ts` 118/118 (Commons through every collection check, plus plans, perks, plan slug and join link cases and wiring; the wiring test fails with the plain `MembersLock` back in `Article.astro`). All 26 Commons `.astro` files compile with `@astrojs/compiler` (0 errors); `membership.ts` passes `tsc --strict --noUncheckedIndexedAccess`; `free-themes-sync --check` clean; eslint clean on both test files. New `tests/e2e/theme-commons.e2e.ts` (build on activation; home, membership, locked members post, post, page, category, search, 404 with one h1, own CSS, no inline script, axe; hero and header links, perks, members-only card with badge and not in "Free to read", plans with `/join?plan=member`, membership page, locked post without its body plus sign-in link and plans, join band except on `/join`, dark background; deletes the pages it creates) runs on CI only (no Astro build on this 1 GB server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `mayo-faq` quotes and questions, the `/register` and `contact` fallbacks of "Join". Paid plans that grant access need a members plugin (R2.7 `ctx.members`). **Next: nonprofit theme.**

## 2026-12-24: R4 free theme "Kindred", nonprofit (branch `feat/free-theme-nonprofit`, stacked on #230)

- #230 (Commons) had no CI run at all: it was opened against the Syllabus branch and retargeted to `main` after #229 merged, and a base change is not a `pull_request` event CI listens to (`opened, synchronize, reopened, labeled`). Merged `origin/main` into it and pushed, which starts CI; merge it when green. This branch is stacked on it (`KIT_THEMES`, `COLLECTION`, kit README, TASKS row).
- New `free-themes/kindred` (MIT, own design and code, on the kit, started from Commons's files; added to `KIT_THEMES` and `COLLECTION`): a nonprofit site without a donations plugin. `components/cause.ts` (no imports): `parseFigure`/`toImpact` (number first, "Label: number" or "label — number" last; currency, `%`, `+`, `k`, `m`, `million`; lines without a number left out), `toProgrammes` (Commons's perk reader), `toAmounts` (list items starting with `$25`, `₹500`, `50 €`, `25 USD`), `firstButton`, `withoutAmounts` (drops lists made only of amounts), `amountValue` (whole number, digits only, at most 9) and `giveHref` (`?amount=` or `&amount=`, before a `#part`; no digits keeps the address). `lib.ts`: `getDonate` (`donate`, `give`, else `contact`; the give link is the first button through `sanitizeHref`, else the page), `getInvolved` (`get-involved`, `volunteer`, else `about`), `getImpactPage`, `getProgramsPage` (`programs`, `programmes`, `our-work`), events, stories and questions. Header: menu (fallback Our work, Impact, Get involved, News), Search, "Donate". Front page: hero, `home` text, impact (`dl`, value shown above its label), programmes, "Ways to give", events, stories, questions, news. `DonatePage.astro` for `page-donate`/`page-give`. `DonateBand.astro` hidden on the donate page, `/login`, `/register`, `/account`. Article uses the kit `MembersLock`. Teal accent (#0f766e / #5eead4) through `accentTokensFor` on the surfaces #ecf6f4 / #13282a; dark background #0a1718.
- Verified: `tests/unit/free-themes.test.ts` 129/129 (Kindred through every collection check, plus figures, programmes, amounts, button, amount-list removal, give link and wiring cases; fails without the theme: module not found; the first run caught `50 €` not read as an amount, fixed). All 26 Kindred `.astro` files compile with `@astrojs/compiler` (0 errors); `cause.ts` passes `tsc --strict --noUncheckedIndexedAccess`; `free-themes-sync --check` clean; eslint clean on both test files. New `tests/e2e/theme-kindred.e2e.ts` (build on activation; home, donate, post, page, category, search, 404 with one h1, own CSS, no inline script, axe; hero and header links, impact figures and labels, programme cards, amount cards linking to `/pay/kindred?amount=25`, "Give another amount", donate page cards with the amount list left out of the text, band except on `/donate`, dark background; deletes the pages it creates) runs on CI only (no Astro build on this 1 GB server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `mayo-events` and `mayo-faq` sections, the `contact` and `about` fallbacks. Taking the gift itself needs a payment link or a donations plugin (R2.1 gateways). **Next: real estate theme.**

## 2026-12-24: R4 free theme "Hearth", real estate (branch `feat/free-theme-real-estate`, stacked on #231)

- #231 (Kindred) CI was still running at the start of this run (all finished checks green); merge it when green. This branch is stacked on it (`KIT_THEMES`, `COLLECTION`, kit README, TASKS row).
- New `free-themes/hearth` (MIT, own design and code, on the kit, started from Syllabus's files; added to `KIT_THEMES` and `COLLECTION`): a real estate site without a property plugin. `components/property.ts` (no imports): `parseListingPrice` (amount with an optional period `/ month`, `per week`, `pcm`; `lakh`/`crore`; `k`/`m`; `From`; `Price on request`/`POA`; reduced `(was …)`), `parseFact` (known labels with aliases: Rent and Asking price → Price, Bedrooms → Beds, Address/Neighbourhood → Location, Year built → Built …), `toListing` (price, status, facts in order, first real button; the first value of a label wins), `isGone` (Status Sold/Let/Rented/Sold STC/Let agreed or tag `sold`), `keyFacts` ("3 beds · 2 baths · 1,450 sq ft"), `withoutListingParts`, `viewingHref` (keeps an existing query and `#part`), `toAreas` (list items, else a comma line). Pages: `PropertyBox` (sanitised own button, else the viewing page with `?property=`, none when sold), `Tile` (status on the picture, also in the title for screen readers), `Areas`, `Reviews`, `ValuationBand`, listing archive, front page with a "Find a home" search form.
- Verified: `tests/unit/free-themes.test.ts` 141/141 (Hearth through every collection check, plus price, fact, listing, part removal, key facts, sold, viewing link, areas and wiring cases; fails without the theme: module not found). All 26 Hearth `.astro`/`.ts` files compile with `@astrojs/compiler` (0 errors); `property.ts` passes `tsc --strict --noUncheckedIndexedAccess`; `free-themes-sync --check` clean; eslint clean on both test files. New `tests/e2e/theme-hearth.e2e.ts` (build on activation; home, listings, listing, post, page, search, 404 with one h1, own CSS, no inline script, axe; front page buttons, cards, areas, blog without listings, band; listing box; viewing fallback; sold listing; no band on the valuation page; dark mode) runs on CI (no browser build here).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `mayo-faq` sections, the `contact` fallbacks. Search filters (price range, beds) and a map need a property plugin. **Next: photography theme.**

## 2026-12-24: R0 post lists carry the featured image (branch `fix/list-featured-image`)

- #233, #234, #235 (Loupe, Podium, Garland) had `e2e` and `test (ubuntu-latest)` still running at the start of this run (all finished checks green); merge them in that order when green.
- `public-content-service.ts`: `getPublishedPosts` (and so the home feed and post-type archives), `getPublishedPostsByTerm` and both paths of `searchPublishedPosts` now left-join `media_assets` on `posts.featuredImageId` and return `featuredImageUrl` (`mediaPublicUrl`, `null` without a picture), like `loadPostDTO` already did. Plain Drizzle join, same on all three dialects.
- Verified: new case in `tests/integration/post-featured-image.test.ts` (a post with only a featured image and one without, in a category: home feed, post list, category and search) fails without the fix (`featuredImageUrl` undefined) and passes with it; `locale-listings` passes; `archive-paging` fails the same way on the unchanged code here (needs the Astro `dist`, not built on this server; CI builds it). `tsc --noEmit` for core clean; eslint 0 errors on both files.
- After the PR opened, #233, #234 and #235 turned green and were merged (in that order); merged `origin/main` into this branch, removed the Loupe e2e workaround (the market and harbour posts now carry their cover only as the featured image, so the wall's "3 photos" and the lead picture depend on the fix) and marked R0 done in `docs/TASKS.md`.
- Open: the Loupe e2e change runs on CI only (no browser here). **Next: podcast and personal resume themes.**
- #231 (Kindred) and #232 (Hearth) had `e2e` and `test (ubuntu-latest)` still running at the start of this run (all finished checks green), so they are not merged yet; this branch is stacked on #232 (`KIT_THEMES`, `COLLECTION`, TASKS row).
- New `free-themes/loupe` (MIT, own design and code, on the kit, started from Folio's files; added to `KIT_THEMES` and `COLLECTION`): a photography site. `components/shot.ts` (no imports): `parseShotFact` (known labels with aliases: Body → Camera, F-stop → Aperture, Shutter speed/Exposure → Shutter, Location/Where → Place, Date taken/Shot on → Taken; values cut at 60), `toShot` (only paragraphs whose every line is a shot fact, first value per label wins, fixed order Camera, Lens, Focal length, Aperture, Shutter, ISO, Film, Place, Taken), `withoutShotParts`, `photosOf` (featured image, image blocks, gallery pictures; no repeats; only `/path` or `http(s)://` addresses, at most 60), `photoCount`. `lib.ts`: Loupe's rust accent (#9a3412 / #fdba74 through `accentTokensFor` on the surfaces #f1eee9 / #1a1918; dark background #0e0d0d), `BAND_PAGES` and `bandPage` (`prints`, `booking`, `book`, then `contact`). Front page: the newest unlocked post with a picture as a full-width lead (`h2` title link on a gradient), site title and tagline (`h1`), `home` text, `Collections` (top ten categories), the photo wall (CSS columns, pictures uncropped, "N photos" for stories), pager, band. Photo page (`Article.astro`, `data-lightbox`): cover on a dark stage (max 85vh, uncropped), collection kicker, title, lede, `dl.shot` "Shot details" with Published, tags and members badge, the body without the cover and the fact paragraphs, "More from <collection>" (four), band. `public/loupe/lightbox.js` (own file, not in the kit): wraps each photo of the story in a labelled button and opens a modal `<dialog>` (Close, Previous, Next, arrow keys, `aria-live` "Photo n of m", backdrop click closes, focus back to the opener); builds elements with createElement only, no network.
- Verified: `tests/unit/free-themes.test.ts` 152/152 (Loupe through every collection check incl. the security scan, plus shot facts, part removal, photos with unsafe addresses refused, photo count and wiring incl. "no innerHTML / fetch / eval" in the viewer; fails without the theme: module not found). All 18 Loupe `.astro` files compile with `@astrojs/compiler` (0 errors); `shot.ts` passes `tsc --strict --noUncheckedIndexedAccess`; eslint clean on both test files. New `tests/e2e/theme-loupe.e2e.ts` (uploads three PNGs through `/api/v1/media/upload` (first CI run posted to `/api/v1/media`, which is no API route: Astro refused it as a cross-site form, fixed); build on activation; home, collection, photo, page, search, 404 with one h1, own CSS, no inline script, axe; lead photo not repeated on the wall, "3 photos", collections link, band with the prints excerpt; stage photo, shot details in order and not in the text, "More from"; viewer opens photo 2 of 3, arrow keys wrap both ways, Escape closes and focus returns; no band on `/prints`; dark background) runs on CI only (no Astro build on this 1 GB server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `booking`/`contact` band fallbacks. Real EXIF reading from the file (instead of typed lines) needs a core media feature. The R4 theme list is complete (14 themes). **Next: more starter themes (events/conference, wedding, podcast, personal resume).**

## 2026-12-24: R4 free theme "Podium", events and conference (branch `feat/free-theme-events`, stacked on #233)

- #233 (Loupe) had `e2e` and `test (ubuntu-latest)` still running at the start of this run (all finished checks green), so it is not merged yet; this branch is stacked on it (`KIT_THEMES`, `COLLECTION`, TASKS row).
- New `free-themes/podium` (MIT, own design and code, on the kit, started from Hearth's files; added to `KIT_THEMES` and `COLLECTION`): an event or conference site without an event plugin. `components/event.ts` (no imports): `parseEventFact` / `toEventFacts` / `withoutEventFacts` (home page fact lines: Date, Time, Venue, City, Format with aliases), `parseSession` (a clock time with minutes or am/pm, optional end time, title, detail after ` — ` / ` · `; "2026 was ..." and "12 people" are not sessions) and `toSchedule` (headings are days, max 7 days and 40 sessions a day, empty days dropped), `toSpeakers` (headings with role and first picture, or list items "Name — role"), `parseTicketPrice` / `toTickets` (Beacon-style plans plus `(sold out)`), `ticketSlug` / `ticketHref`, `firstButton`, `toSponsors` (list items grouped by the heading above). Views: hero with facts and "Get tickets" / "See the schedule", schedule at a glance, speakers, tickets, sponsors, "More events" (`mayo-events`), "Common questions" (`mayo-faq`), news; `page-schedule|agenda|programme|program`, `page-speakers`, `page-tickets|registration` templates fall back to the normal page view with a visual-editor layout, when locked or when nothing parses; "Get tickets" in the header and a "Join us" band.
- Verified: `tests/unit/free-themes.test.ts` 166/166 (Podium through every collection check incl. the security scan, plus facts, sessions, schedule, speakers, tickets, ticket links, button, sponsors and wiring; fails without the theme: module not found). All 38 Podium `.astro`/`.ts` files compile with `@astrojs/compiler` (0 errors); `event.ts` passes `tsc --strict --noUncheckedIndexedAccess`; `free-themes-sync --check` clean; eslint clean on both test files. New `tests/e2e/theme-podium.e2e.ts` (build on activation; home, schedule, speakers, tickets, post, page, search, 404 with one h1, own CSS, no inline script, axe; hero and header links, home facts (only when the site had no `home` page, which the test then removes), glance limits, speakers, sold-out and popular tickets with `/shop/podium?ticket=standard`, sponsors by tier, band; full timetable; no band on `/tickets`; dark background) runs on CI only (no Astro build on this 1 GB server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `mayo-faq` / `mayo-events` sections, the `contact` fallback, speaker photos. A countdown or "add to calendar" file would need a script or a core route. **Next: wedding, podcast, personal resume starter themes.**

## 2026-12-24: R4 free theme "Garland", wedding (branch `feat/free-theme-wedding`, stacked on #234)

- #233 (Loupe) and #234 (Podium) had `e2e` and `test (ubuntu-latest)` still running at the start of this run (all finished checks green), so they are not merged yet; this branch is stacked on #234 (`KIT_THEMES`, `COLLECTION`, TASKS row).
- New `free-themes/garland` (MIT, own design and code, on the kit, started from Podium's files; added to `KIT_THEMES` and `COLLECTION`): a wedding site without a plugin. `components/wedding.ts` (no imports): `parseEventFact` / `toEventFacts` / `withoutEventFacts` (home page fact lines: Date, Time, Venue, City, Dress code, with aliases When, Ceremony, Where, Location, Address, Dress, Attire), `parseSession` / `toSchedule` (the day: headings are days, lines that start with a time are moments with a place after ` — ` / ` · `) and `toParty` (headings with role and photo, or "Name — role" list items). `components/lib.ts`: pages by address name (`the-day`/`schedule`/`timeline`/`programme`, `wedding-party`/`party`, `rsvp` else `contact`, `our-story`/`story`, `travel`/`getting-there`, `stay`/`accommodation`/`hotels`, `registry`/`gifts`), sage accent checked against Garland's surfaces. Front page: names (tagline) as the headline, facts, "RSVP" and "The day", the rest of `home`, "Our story", the day at a glance, the wedding party, "Plan your visit" cards, "Common questions" (`mayo-faq`), "Updates". Page views `templates/page-<slug>.astro` for the day and the party (fall back to a normal page when designed, locked or without parts). "Will you join us?" RSVP band above the footer (not on the RSVP, sign-in and account pages). Ticket, sponsor and events parts of Podium are removed.
- Verified: `tests/unit/free-themes.test.ts` 177/177 (Garland through every collection check incl. the security scan, plus facts with the dress code, moments, the day, wedding party and wiring; fails without the theme: module not found). All 28 Garland `.astro` files compile with `@astrojs/compiler` (0 errors); `wedding.ts` passes `tsc --strict --noUncheckedIndexedAccess`; `free-themes-sync --check` clean; eslint clean on both test files. New `tests/e2e/theme-garland.e2e.ts` (build on activation; home, the day, wedding party, rsvp, post, page, search, 404 with one h1, own CSS, no inline script, axe; front page parts, timeline page with RSVP button, no band on the RSVP page, dark mode) runs in CI only (no browser on this server).
- Open: catalogue entry needs the signed ZIP (owner's PC). Not checked by e2e: the `mayo-faq` section, the `contact` fallback, party photos, the story picture. A countdown or "add to calendar" file would need a script or a core route; a guest list with RSVP counts would need a plugin. **Next: podcast, personal resume starter themes.**
- Same run: #233 and #234 `e2e` failed on one Loupe check (the lead photo was "Loupe market morning", not the newer "Loupe harbour fog"). Cause: the public post-list queries do not return `featuredImageUrl`, so a post with only a featured image has no card picture in lists (core bug, all themes). Fixed the test on `feat/free-theme-photography` (both posts also carry their picture as an image block) and merged it up the stack; the core fix is the new Ready task **R0** in `docs/TASKS.md`.

## 2026-12-24: R4b core part, `pre_comment_approved` filter (branch `feat/pre-comment-approved`)

- Merged #236 (R0 list featured image, all checks green) this run.
- `routes/comments.ts`: after Mayo picks the default status, plugins get `pre_comment_approved` (value `pending`/`approved`/`spam`; context `{ postId, authorName, content, parentId, userId }`, never the email or IP). Any other value, or an error, keeps the default. A `spam` comment sends no mail to the post's author and the sender gets the usual "awaiting moderation" answer (status shown as `pending`). `comment_post` fires with the final status. `MayoFilterName` gains `pre_comment_approved`; docs in `extension-api.md` §1.6, `hooks-and-filters.mdx`, `hook-inventory.md` (also marks `comment_text` as done).
- Verified: `tests/integration/pre-comment-approved.test.ts` (sandboxed plugin marks spam / approves / returns an invalid value / leaves default; context has no email or IP; only the approved one is listed publicly) passes; fails without the route change (`expected 'pending' to be 'approved'`). eslint on changed files clean; core tsc on CI.
- Open: the plugin itself (`free-plugins/mayo-spam-guard`: word list, link count, honeypot timing, admin settings) is the next R4 item. R4a (cookie consent) and R4c (page views) core parts are still open.

## 2026-12-24: R4c core part, `page_view` action (branch `feat/page-view-action`)

- PR #238 (Spam Guard) still had `mysql` and `test (ubuntu-latest)` running at the start of this run (all finished checks green), so not merged at first; it turned green while this PR was made and was merged (#238); this branch has `origin/main` merged in.
- New `services/plugins/page-view.ts`, mounted in `app.ts` after the redirects and before the preview, developer routes, no-code routes and the public route cache: for a GET that is not a reserved path (`/admin`, `/api`, ...), not `/_astro`, not `?mayo_preview`, not a prefetch/prerender and not a bot user agent (or none), it waits for `finish` and, if the answer was 200 `text/html`, fires `page_view` `{ path, referrerHost }` through `fireHook` (fire-and-forget). Cache hits count. Never the IP, cookie, user agent or query string. `MayoHookPayloads.page_view` typed; plain-English consent text for `hooks:page_view`; docs in `extension-api.md` §1.5, `hooks-and-filters.mdx`, `hook-inventory.md`.
- Verified: `tests/integration/page-view-hook.test.ts` (two views of `/` with referrer host lower-cased and query/cookie dropped; Googlebot, empty UA, prefetch, `/api`, `/admin` skipped; helper cases) passes and fails without the `app.use` line. `reference-docs.test.ts` and `plugin-permissions-hooks-v2.test.ts` pass; core `tsc --noEmit` clean; eslint 0 errors on changed files. No Astro `dist` here, so locally the pages were the placeholder; CI runs it on the built site (the 404 check there is real).
- Open: the analytics plugin itself (`free-plugins/mayo-page-counts`) is the next R4 item; R4a (cookie consent core) still open.
## 2026-12-24: R4 free plugin "Spam Guard" (branch `feat/free-plugin-spam-guard`)

- Merged #237 (R4b `pre_comment_approved` filter, all required checks green; only the optional Vercel status was red) this run.
- New `free-plugins/mayo-spam-guard` (MIT, own code; permissions `hooks:pre_comment_approved`, `options:own`, `admin:page`): checks each new comment before it is saved, in order: spam word in name or text -> `spam`; web address in the name (on by default) -> `spam`; more links than allowed (default 2; `http(s)://`, `www.`, bare common domains) -> `pending`, or `spam` with the switch; hold word -> `pending`. Words: one per line or comma separated, max 500, NFKC + lower case, whole-word match (Unicode letter/number boundaries, escaped literals so no ReDoS). Only makes a status stricter, never looser; signed-in users skipped unless `trust_members` is off. README with settings and permissions.
- Verified: `tests/integration/free-plugin-spam-guard.test.ts` (installed from a ZIP of the folder, defaults with moderation on and off, word lists incl. full-width letters and "occasional" not matching "casino", link limit 0 with spam switch, signed-in trust on/off, name check off) 2/2 pass; fails with the verdict line disabled (`expected 'pending' to be 'spam'`). eslint clean on the test (free-plugins/ is outside the lint base); core tsc on CI.
- Open: catalogue entry needs the signed ZIP (owner's PC). The plan's "honeypot timing" idea is not possible: the filter context has no form fields or timing (would need a core change). R4a (cookie consent) and R4c (page views) core parts are still open.

## 2026-12-24: R4 free plugin "Page Counts" (branch `feat/free-plugin-page-counts`, stacked on #239)

- PR #239 (`page_view` action) still had CI queued at the start of this run, so it is not merged; this branch is based on it (PR base `main`, it also carries #239's commits until that merges).
- New `free-plugins/mayo-page-counts` (MIT, own code; permissions `hooks:page_view`, `models:own`, `rest:register`, `options:own`, `schedules`, `admin:page`): on every `page_view` it adds one to three records of its model `count` (`day` UTC, `kind` total/page/referrer, `item`, `views`). Writes go through one promise queue, so simultaneous views are not lost. Path without trailing slash (max 300 chars), referrer host lower case without `www.`, an owner list of ignored hosts (full addresses accepted). At most 500 pages and 200 sites per day; more go to "(other pages)" / "(other sites)". Hourly schedule `cleanup` deletes up to 100 rows older than `keep_days` (7-730, default 90) within 600 ms. Admin page "Page Counts": stats (today, 7, 30 days), bar chart per day, top 50 pages and linking sites over 30 days (routes need `settings:manage`). README with settings and permissions.
- Verified: `tests/integration/free-plugin-page-counts.test.ts` 3/3 (installed from a ZIP of the folder; 5 parallel views all counted, query string dropped, Googlebot and `/api` skipped, ignored hosts `www.blog.test` and `self.test` not listed, `news.example.com` counted twice; report routes 401 without a session; `runSchedule` removes a 2020 row and keeps a 5-day-old one). Fails without the plugin (upload of a missing folder) and on `main` without #239 (`hooks:page_view` never fires). `page-view-hook` and `free-plugin-spam-guard` tests still pass; `node --check` on the entry; eslint clean on the test (free-plugins/ is outside the lint base).
- Open: catalogue entry needs the signed ZIP (owner's PC). Unique visitors are not counted on purpose (no cookie or IP). R4a (cookie consent core) is the next R4 core item.

## 2026-12-24: R4a core part, cookie consent (branch `feat/consent-cookie`)

- No open PRs at the start of this run.
- New `services/plugins/consent.ts`: `POST /api/v1/consent` (mounted in `app.ts` before the API router; plain form, `choice` = accepted/declined/reset, `back` = local path only, Origin/Referer from another site -> 403) sets or clears the http-only `mayo_consent` cookie (SameSite=Lax, Secure on https, 180 days) and answers 303. A middleware after the install guard puts the choice in an `AsyncLocalStorage` on `globalThis` (the Astro bundle has its own module copy), `renderSlot` passes it as `consent` in the slot context. A `body:start`/`body:end` handler may answer `{ consentBanner: {...} }` (plugin-runner keeps the object; `sanitizeSlotHtml` builds the banner from escaped text, policy link through `sanitizeAllowedHref`, shown only while consent is null, optional reset button). The public route cache key gets `#consent=<choice>` so the banner copy and the chosen copy never mix.
- Verified: `tests/integration/consent-cookie.test.ts` 6/6 (banner escaped, cookie flags + 303, plugin sees the choice and no banner right after the cookie-less copy was cached, cross-site 403 via Origin and Referer, 5 open-redirect forms go to `/`, unknown choice 400, reset clears). Fails without the `app.ts` change (5/6) and the cache-key line alone (1/6). `plugin-site-slots`, `free-plugin-page-counts`, `page-cache-key`, `plugin-runner-escape` pass. eslint clean on changed files (only old warnings). Full tsc and suites -> CI (local astro build was needed for the SSR tests).
- Open: a CDN in front of Mayo must bypass/vary on the cookie (documented). The free plugin `mayo-cookie-consent` on top of this is the next R4 item.

## 2026-12-24: free plugin Cookie Consent (branch `feat/free-plugin-cookie-consent`, stacked on #241)

- PR #241 (R4a core) had one CI job (`test (ubuntu-latest)`) still running at the start of this run, so it is not merged; this branch is based on it.
- New `free-plugins/mayo-cookie-consent` (MIT, own code; permissions `site:render`, `options:own`, `admin:page`): answers `{ consentBanner }` from `body:end` (or `body:start` when the setting `position` is `top`) with the owner's notice text, Accept/Decline labels, policy link and label, and the change-my-choice label (empty turns the link or button off; never-saved settings use the defaults). README covers how other plugins read `context.consent`.
- Default theme `style.css`: styles `.mayo-consent` (dark bar; sticky at the bottom when it comes after `main`) and `.mayo-consent-settings`.
- Bug found and fixed: `PUT /api/v1/plugins/:slug/settings` did not clear the public page cache, so a changed setting of any slot or shortcode plugin showed only after the cache expired. It now calls `publicRouteCache.invalidateAll()` when something was saved (extension-api §1.2 `settings` row updated).
- Verified: `tests/integration/free-plugin-cookie-consent.test.ts` 3/3 (installed from a ZIP of the folder; default banner after `</main>`, hidden for both choices with the reset button; owner texts escaped, `javascript:` policy link dropped, banner moved before `<main`, no reset button when empty; https policy link; nothing once turned off). The settings test failed before the cache fix (old cached banner). `consent-cookie`, `plugin-settings-page`, `free-plugins`, `free-plugin-spam-guard`, `auth-rbac`, `marketplace-licence` pass; eslint clean on the route and test.
- Open: catalogue entry needs the signed ZIP (owner's PC). Other free themes (`free-themes/*`) do not style `.mayo-consent` yet (the banner is readable unstyled); a later theme pass can add it.

## 2026-12-24: free themes style the cookie consent banner (branch `feat/free-themes-consent-style`)

- PR #242 (free Cookie Consent plugin) still had `e2e` and `test (ubuntu-latest)` running at the start of this run; it turned green during the run and was merged (#242), and `origin/main` is merged into this branch.
- New shared kit file `free-themes/_shared/public/plugins.css`, copied by `scripts/free-themes-sync.mjs` to `<theme>/public/<slug>/plugins.css` and linked after the theme stylesheet in all 16 collection `Base.astro` files: styles for the banner Mayo builds for a consent plugin (`.mayo-consent`, text, actions, Accept filled with the accent, Decline outlined; `.mayo-consent-settings` as a small muted link button), sticky at the bottom when it comes from `body:end`, a plain bar from `body:start`. Only theme tokens (`--surface`, `--text`, `--line`, `--accent`, `--on-accent`, `--muted`, `--font-ui`), so light and dark mode follow each theme.
- Verified: `tests/unit/free-themes.test.ts` 193/193 (new per-theme case: layout links `/<slug>/plugins.css`, the file styles every banner class, every token it uses is defined in `<slug>.css`; the shared-copy case covers the new file). With the theme files reverted 32 cases fail. `free-themes-sync.mjs --check` clean, eslint clean. Not looked at in a browser (no build on this server); e2e of the themes runs on CI.
- Open: MAC (older port with its own files) has no banner style yet.

## 2026-12-24: R7 item 3, post body search on PostgreSQL and MySQL (branch `feat/db-body-search`)

- PR #243 (free themes style the cookie banner) was green (only the external Vercel preview status failed, as on earlier merges) and was merged at the start of this run.
- PostgreSQL: new `pg-migrations/0005_post_body_search.sql` adds the plpgsql IMMUTABLE function `mayo_blocks_text(text)` (every `text` string of the content blocks via `jsonb_path_query(..., 'strict $.**.text', '{}', true)`, `''` on bad JSON); `searchPostsTsvector` builds one weighted tsvector (title A, excerpt B, body C) per published public post.
- MySQL / MariaDB: new `mysql-migrations/0003_post_body_search.sql` adds the STORED generated column `posts.content_text` (`IF(JSON_VALID(content_blocks), JSON_UNQUOTE(JSON_EXTRACT(content_blocks, '$**.text')), NULL)`; no triggers, they need SUPER), the FULLTEXT index `ft_posts_search (title, excerpt, content_text)`, and drops `ft_posts_title_excerpt`; `searchPostsFulltext` matches the three columns. The column is not in the Drizzle schema, so inserts, backups and db:switch never write it. Lock and journals updated.
- No write path had to change: the engine works the text out on save (MySQL) or at search time (PostgreSQL), so import, revision restore and restore are covered.
- Verified locally: `tests/unit/db-body-search.test.ts` (new), `postgres-adapter.test.ts`, `migrations-lock.test.ts`, `schema-for.test.ts` pass; with the `src` changes stashed 3 cases fail. `revision-restore-cache.test.ts` 2/2 on SQLite with the "PostgreSQL and MySQL skip body search" guard removed, so the DB suites in CI now check body search live (not run here: no PostgreSQL/MySQL on this server). tsc of packages/core clean, eslint clean.
- Open: if CI shows MariaDB or MySQL refusing FULLTEXT on the generated column or the `$**` path, fall back to a plain column filled by the app. Still open: R8 SEO step 3, more free themes (podcast, personal resume), MAC banner style.

## 2026-12-24: R4 free theme Vita, personal resume / CV (branch `feat/free-theme-resume`)

- PR #245 (SEO step 3) still had `test (ubuntu-latest)` and `e2e` running at the start of this run; left open, merge when green.
- Podcast theme looked at first and skipped: no audio uploads (media accepts images and PDF) and the CSP has no `media-src` (default `'self'`), so a player cannot play audio from a podcast host. Owner item W13 added in `TASKS.md`; not changing the CSP without the owner.
- New `free-themes/vita` (Margin base, shared kit, added to `KIT_THEMES` and the test `COLLECTION`): `components/resume.ts` (no imports) reads the `experience` / `work` and `education` pages as timeline entries (heading `Role — Organisation` split at ` — `, ` – `, ` - `, ` | `, ` @ `, ` at `; first short line with a year or "now" = period; next paragraph = summary; list items = points, max 8), the `skills` page as chip groups (list items or a comma line; no repeats), and the `contact` page links (only `mailto:`, `tel:`, http(s); quotes, spaces, `javascript:` refused). Home: name, role, portrait (home page featured image via `sanitizeHref`), contact links, print button, intro, latest 4 jobs / 3 schools with "All of …" links, skills, latest posts. `page-experience|work|education|skills.astro` show the full parts and fall back to the normal page (no headings, visual-editor layout, members-only). Print CSS (one column, no header/footer/forms/comments/posts, entries kept together, web addresses after the label); `public/vita/print.js` shows the "Print or save as PDF" button (hidden without JS).
- Verified: `tests/unit/free-themes.test.ts` 208/208 (new `vita (resume)` cases for the parser, safe links and the wiring; the per-theme checks run for Vita too: manifest, imports, no inline scripts, no other host, dark mode, security scan). `free-themes-sync.mjs --check` clean, eslint clean on the tests, `tsc --noEmit` of packages/core clean. New `tests/e2e/theme-vita.e2e.ts` (render + axe light/dark, front page parts, full experience page, print media) not run here (no build on this server); it runs on CI.
- Open: W13 (audio) before a podcast theme; MAC banner style; catalogue entries need the signed ZIPs (owner's PC).
## 2026-12-24: R8 SEO step 3 (branch `feat/seo-step3`)

- PR #244 (R7 body search) had the `mysql`, `mariadb`, `postgres` and `test (ubuntu-latest)` jobs still running at the start of this run, they turned green during the run (Vercel status = rate limit only) and #244 was merged; `origin/main` is merged into this branch.
- `shared/seo.ts`: `buildBreadcrumbJsonLd(items)` (schema.org `BreadcrumbList`, drops nameless or non-http items, null under two), `pagedLinks(url, page, hasNextPage)` (prev/next addresses, page 1 without `?page`), `withXDefault(alternates, defaultLocale)`; `ogLocales` skips `x-default`.
- Theme API `getRouteSeo(route, url)` returns `mayoBreadcrumbs` (Home › first category › post, for posts and pages with a category, locale prefix kept) and `mayoPrev` / `mayoNext` (index, archive, category, tag), all from `SITE_URL`; nothing for previews and non-200 routes. `getAlternates` adds `x-default`. Set on `Astro.locals` by the default theme (`[...slug].astro`, `index.astro`), the generated router, `free-themes/_shared/pages/[...slug].astro` (synced to all 16 collection themes) and MAC; printed by `<MayoHead />` and the default `SEO.astro`. Docs: extension-api (theme API table + "Breadcrumbs and paged lists"), `themes/data-api.mdx`.
- Verified: `tests/unit/seo.test.ts` 16/16; `tests/integration/seo-step3.test.ts` 5/5 after `astro build` (on the old build 4 of 5 fail: no BreadcrumbList, no rel prev/next, no x-default); `multilingual`, `archive-paging`, `route-resolver`, `astro-router-template`, `free-themes`, `contributing-docs` pass; `tsc --noEmit` clean; eslint clean on changed files.
- Open: free-theme e2e builds were not run locally (CI). Breadcrumbs are JSON-LD only (no visible trail in the themes).
## 2026-12-24: free plugin Notice Bar (branch `feat/free-plugin-notice-bar`)

- PR #246 (Vita) was all green (Vercel status = rate limit only) and is merged. PR #247 (MAC banner style) had a `docs/TASKS.md` conflict after that: `origin/main` merged into its branch (both lines kept), pushed; `test (ubuntu-latest)` was still running, merge when green.
- The R4 list is done, so this is a new free plugin beyond it: `free-plugins/mayo-notice-bar` (permissions `site:render`, `options:own`, `admin:page`; `assets.styles: ["assets/notice-bar.css"]`). A notice at the top of every public page (`body:start`): escaped text (max 300 characters), an optional link (local path without `//` or `\`, or an http(s) address; anything else is no link), colour `info` / `success` / `warning` (AA contrast, hidden in print), optional "show from" / "show until" dates as `YYYY-MM-DD` in UTC (end day included; an unreadable date hides the bar), "only on the home page". No scripts or cookies. Pages are cached up to 10 minutes, so dates take effect within that (said in the README).
- Found: the plugin sandbox (`shared/plugin-runner.cjs`) has no `URL` global; the first version used `new URL()` and silently dropped every https link. The plugin now checks with a regular expression. Worth a line in `docs/extension-api.md` later (globals a plugin has).
- Verified: `tests/integration/free-plugin-notice-bar.test.ts` 5/5 (install from a ZIP with the `assets/` folder, stylesheet linked and served, escaping, local + https links, five bad links dropped, date window incl. bad dates, home only, empty text); with the bar output removed 4 of 5 fail. eslint clean on the test.
- Open: catalogue entry needs the signed ZIP (owner's PC). Ideas next: image optimiser settings, multilingual helper, backup UI (check core first).

## 2026-12-24: MAC cookie banner style (branch `feat/mac-consent-style`)

- PR #246 (free theme Vita) still had `test (ubuntu-latest)`, `e2e` and the DB suites running at the start of this run (Vercel status = ignore); left open, merge when green.
- `free-themes/mac/public/mac/theme.css`: rules for the `.mayo-consent` banner and `.mayo-consent-settings` button Mayo builds for a consent plugin, with MAC's own tokens (`--background-color-subtle`, `--text-color-default`, `--border-color-muted`, `--color-primary`, `--mac-on-primary`, `--text-color-subtle`): sticky at the bottom after `main` (body:end), plain bar at the top; Accept filled with the accent (lime by default, so the text is `--mac-on-primary`), Decline outlined in ink; 44px pill buttons. MAC README mentions it.
- Verified: new case in `tests/unit/free-themes.test.ts` (classes present, every `var()` it uses is defined by MAC) fails without the CSS and passes with it; the whole file 194/194; eslint clean. No TypeScript changed, so no tsc run.
- Open: not looked at in a browser (no e2e change; the MAC e2e runs on CI). Next: more free themes/plugins (backup UI, image optimizer, multilingual helper) or R5 quality review.

## 2026-12-24: R5 slice 1, routes without tests (branch `fix/r5-untested-routes`)

- PR #248 (Notice Bar plugin) had `test (ubuntu-latest)` still running at the start of this run; it merges cleanly with `main` (checked locally); merge when green.
- Scanned every route in `src/server/routes/*.ts` (with its mount from `api.ts`) against `tests/**`: only `POST /webhooks/:id/test`, `GET /payments/status` and `GET /plugins/blocks` had no test. Findings in `docs/reviews/2026-12-24-gap-review.md`.
- Bug: `POST /webhooks/:id/test` with an unknown id answered `202 { queuedDeliveries: [] }`; now `404 WEBHOOK_NOT_FOUND` (`routes/webhooks.ts`).
- Verified: `tests/integration/webhooks.test.ts` 4/4 (the new case fails on the 404 without the fix); `payments.test.ts` + `plugin-shortcodes.test.ts` 24/24 with the new status and blocks cases; eslint clean on the changed files.
- Open in R5: docs vs code, empty/error states, admin axe scan on every screen.

## 2026-12-24: W13 slice 1, MP3 and M4A audio uploads (PR `feat/w13-audio-uploads`)

- Owner approved W13 on 2026-12-24 (STATUS decisions): audio uploads with strict content checks and CSP `media-src 'self'`. Done before R5 docs slice 2 as the owner asked. PR #250 (R5 docs slice 1) was still waiting on `test (ubuntu-latest)`.
- New `src/server/services/media/audio-validator.ts`: MP3 = optional ID3v2 (valid version, syncsafe size) followed by a chain of at least 3 consistent MPEG frames to the end of the file (only an APEv2 or ID3v1 trailer or a cut-off last frame allowed after it); MP4/M4A = well-formed ISO BMFF box tree (no box past its parent, known top-level boxes only), `ftyp` first with an audio brand (`M4A `, `M4B `, `mp41`, `mp42`, `isom`, `dash`), exactly one `moov`, `mdat`/`moof` present, a `soun` track and **no `vide` track** (decision: audio only, `.mp4` accepted only when it is audio-only; video needs its own owner decision). Both: refused when they contain `<script`, `<html`, `<!doctype`, `<?php`, `<svg`, `<iframe`, `<body`, `<object`, `<embed` (any case) or a ZIP end record. Name must end in `.mp3` / `.m4a` / `.mp4` matching the content, no path parts, no risky inner extension (`x.php.mp3`); a declared type that does not fit (e.g. `image/png`) is refused, empty/`application/octet-stream` is allowed.
- `media-service.ts`: audio goes through `storeAudio` (stored as is, random `<uuid>.mp3` / `.m4a`, MIME `audio/mpeg` / `audio/mp4`); new env `MAX_AUDIO_UPLOAD_SIZE_MB` (default 10, 1-100; multer takes the larger of the two caps and the service applies the right one, so images still stop at `MAX_UPLOAD_SIZE_MB`). The `/api/v1/media/upload` and `/wp-json/wp/v2/media` routes pass the declared type. `detectMimeFromMagicBytes` is unchanged (the setup logo upload still takes images only). CSP gets `media-src 'self'`. The admin picker's `accept` lists audio.
- No virus scanner on this server (`clamscan` absent); not hooked in this slice. Served files carry `X-Content-Type-Options: nosniff` (helmet) and the audio type from the extension.
- Verified: `tests/unit/audio-validator.test.ts` 6/6; `tests/integration/media-audio.test.ts` 4/4, 3/4 fail on the old media-service/app (the refusal case passes both ways, by design); real ffmpeg MP3/M4A/MP4 files pass the validator, an ffmpeg H.264+AAC MP4 is refused; existing media-editing, media-original-metadata, media-revisions, s3-media-urls, uploads-dir, wp-v2-writes, env-example, env-docs, admin-media-alt a11y all pass; eslint on changed files; full tsc left to CI.
- Open (W13): slice 2 = admin media library shows audio with a player (and an optional `clamscan`/`clamdscan` check when the host has one); slice 3 = the free Podcast theme.
### 2026-12-24: R5 docs vs code, slice 1 (branch `fix/r5-docs-vs-code`, stacked on #249)
- **Did:** compared the real plugin permissions and every core action/filter with `docs/extension-api.md`, the site page `plugins/hooks-and-filters.mdx` and the `mayocms/plugin` types. Fixed: 12 permissions added to the §1.3 table, payment hook table in §1.18, wrong section links (§1.19 → §1.20/§1.21), `record_*` hooks and `email_html` filter on the site page, `MayoPermission` + `content:types`, `MayoActionPayloads` now has all 42 core actions (incl. payment hooks), `ctx.filters.on` accepts `comment_text` and `wp_nav_menu_items` (`MayoMenuItem[]`). Findings: section 2 of `docs/reviews/2026-12-24-gap-review.md`.
- **Verified:** `tests/unit/reference-docs.test.ts` extended (permission table, hooks in the contract file, types accept every permission/action/filter; hook scan now also catches `announce(...)`, ternary `hooks.emit` and multi-line `filters\n.apply<T>(`): 4 of 7 failed before the fix, 7/7 pass after. `tsc --strict` on `plugin-api.ts`, eslint on changed files clean. Full suite left to CI.
- **Open:** docs vs code slice 2 (REST routes and settings in `docs/site`, `ctx` members table vs `plugin-runner.cjs`); empty/error states; admin axe scan.


## 2026-12-24 — W13 slice 2a: audio player in the admin media library
- Media library tile shows "Audio" (not "PDF") for MP3/M4A; details panel has an `<audio controls preload="none">` player with a download fallback (`AudioPreview`, `isAudioMime`, `assetKindLabel` exported from `MediaLibraryModal.tsx`).
- Checked: `tests/unit/admin-media-audio.test.tsx` (3) and the existing alt-label a11y test pass; eslint on changed files.
- Open: 2b optional clamscan/clamdscan hook, then 3 Podcast theme. Added to PR #251.

## 2026-12-24 — W13 slice 2b: optional antivirus scan for audio uploads
- Added `services/media/av-scan.ts` (clamdscan/clamscan from PATH or `AV_SCANNER_PATH`, no shell, 30 s timeout, temp file mode 0600; absent or failing scanner = skipped, "infected" = `INFECTED_FILE` 400). Wired into `storeAudio`. No new npm dependency. Documented in configuration.mdx and `.env.example`.
- Checked: `tests/unit/av-scan.test.ts`, `tests/integration/media-audio.test.ts` (5/5), env-docs/env-example tests, eslint on changed files. POSIX-only cases skip on Windows.
- Open: W13 slice 3 (free Podcast theme) after PR #251 merges.

## 2026-12-24 — R5 empty and error states, slice 1: silent failures
- Failed delete (term, form, redirect) and restore (content list) did nothing visible; now the page error banner shows the API message. New `failureMessage()` in `admin/ui.ts` (also used for trash/delete in the content list, which could show a JSON parse error on a non-JSON body).
- Checked: `tests/unit/admin-failure-message.test.ts` (3/3), eslint on changed files, `tsc -p tsconfig.admin.json` clean. Findings in section 3 of the gap review.
- Open: walk Media, Users, Plugins, Themes, Webhooks, Comments, Menus for the same; then the admin axe scan. PRs #252 and #253 were waiting on CI when this run started.
## 2026-12-24 — R5 docs vs code slice 2: ctx table
- `docs/extension-api.md` ctx table was missing `filters.off`, `hooks.emit/off`, `filters.apply`, one-off `schedules.on/at/cancel`, `payments.checkout/getOrder/refund/cancelSubscription/gateway` and `members.*`. Added them.
- New guard in `tests/unit/reference-docs.test.ts` reads every `ctx` member from `plugin-runner.cjs` and requires it in the table (fails without the doc fix, checked).
- Open: REST routes and settings in `docs/site` vs code, then empty/error states, then the admin axe scan.
## 2026-12-24 — W13 slice 3: free Podcast theme "Cadence"
- New `free-themes/cadence` (copy of the Vita base on the shared kit; added to `KIT_THEMES` and `COLLECTION`): latest episode with a player in the front-page hero, "Listen on" links from the `subscribe` page, episode list with players, episode page with player, facts and show notes. Audio only from this site's own `/uploads/` (`toAudio`), never autoplay or preload.
- Checked: `tests/unit/free-themes.test.ts` 222/222 (new `cadence` block + the generic collection checks: manifest, licence, README, no inline script, kit copies in sync), eslint on the test files. The e2e `theme-cadence.e2e.ts` (uploads a real MP3, checks CSP `media-src`, axe) was not run here (Astro build needs more RAM): CI.
- Stacked on PR #251. Open: R5 docs vs code slice 2, admin axe scan, empty/error states.

## 2026-12-24 — R5 empty/error states, slice 2 (Comments, Menus)
- Comments view: a failed load, moderate or delete now shows a red alert with the API message (before: blank list / nothing). Menus view: failed load and failed create show the existing notice.
- Checked: Users, Themes, Plugins, Webhooks already report failures. Test `tests/unit/admin-silent-failures-2.test.ts` (fails without the fix). eslint clean.
- Stacked on PR #254 (slice 1). Open: Media library walk, admin axe scan, then the security bucket (MAYO-01...).

## 2026-12-24 — R5 empty/error states, slice 3: Media library
- Walked Media, Users, Plugins, Themes, Webhooks for silent failures. Only the media library had them: alt-text save, focal-point save and delete ignored a failed response. Now `patchMediaAsset` / `deleteMediaAsset` (exported from `MediaLibraryModal.tsx`) return a message that the existing error banner shows.
- Checked: `tests/unit/admin-media-failures.test.ts` (4) plus the two other admin-media tests pass; `tsc -p tsconfig.admin.json` clean; eslint on changed files.
- Stacked on #255 (and #254). Open: admin axe scan on every screen, then the security bucket items from STATUS.md.

## 2026-12-24 — R5 error states slice 4 (Plugins, Webhooks)
- Walked Users, Plugins, Themes, Webhooks: Users and Themes already report every failure. Fixed: Plugins toggle/delete/settings threw an unhandled rejection on a network error (now a readable message); the Webhooks delivery log showed "Nothing sent yet" when the load failed (now an alert).
- Checked: `tests/unit/admin-silent-failures-3.test.ts` (fails without the change), eslint on changed files. Full tsc/suite left to CI.
- Open: admin axe scan across every screen; security bucket items; W13; Podcast theme. Stacked on #256.
## 2026-12-24 — main CI fix: plugin-types test
- `tests/integration/plugin-types.test.ts` failed on main (all DB suites and coverage): since `the_content` got its own overload, TypeScript reports the last overload and the message no longer contains "number". The test now asserts the error on the bad filter line (7). Not run locally (needs the built `mayocms/plugin` types); CI will show it.
## 2026-12-24 — security bucket: MAYO-09, no ZIP tracked in git
- `git rm mayocms.zip` (a stray build artefact) and `*.zip` added to `.gitignore`. New test `tests/unit/repo-hygiene.test.ts` fails when a `.zip` is tracked or the ignore line is missing.
- Checked: that test 2/2, eslint on it. Open: the other bucket items (MAYO-01, 03/07/08, 05, 12, R-03, R-08, 11), R5 axe scan and empty states.
## 2026-12-24 — security bucket: MAYO-12, GitHub Actions pinned to commit SHAs
- Every `uses:` in `.github/workflows/ci.yml` (checkout, setup-node, upload-artifact) now points at a 40-character commit SHA with the old `# v4` tag as a comment. New test `tests/unit/workflow-pins.test.ts` fails on any unpinned action in any workflow file.
- Checked: the test fails with the old `@v4` lines and passes with the pins; eslint on it. Open: MAYO-01, 03/07/08, 05, R-03, R-08, 11, R5 axe scan and empty states.
## 2026-12-24 — security bucket: MAYO-07 (live reload) and MAYO-08 (create-mayo key)
- `create-mayo` wrote `MAYO_SECRET` (a name Mayo never reads); it now writes `MAYO_SECRET_KEY` and creates `.env` with mode 0600 (not on Windows). Test updated and checks the mode.
- `/__mayo/live` (dev only) now answers only loopback clients (404 otherwise), caps clients at 20 (503), and no longer broadcasts the theme build log (it has file paths); the log stays server side. New `tests/unit/live-reload-guard.test.ts`.
- Checked: both test files pass, eslint clean. Open: MAYO-03 (`NODE_ENV=production` default) and the other bucket items.
## 2026-12-24 — security bucket: R-08 (partial, no CLA)
- Added `CODE_OF_CONDUCT.md` (linked from CONTRIBUTING), a Supported Versions table in `SECURITY.md`, and a note that the login lockout is temporary (15 minutes) and also hits the real owner (U-05).
- Checked: `tests/unit/repo-hygiene.test.ts` 3/3 (new case fails without the files), eslint. Open: MAYO-01, 03/07/08, 05, R-03, 11, R5 axe scan.
## 2026-12-24 — security bucket: MAYO-05 (Astro themes are super-admin only)
- Uploading, activating, rebuilding and duplicating an `astro`/`astro-ssr` theme (and uploading a theme with script files) now needs the `super-admin` role; `plugins:manage` alone is no longer enough, because these run code in the main process without the sandbox. Docs in `docs/extension-api.md` updated.
- Test: a user with `settings:manage` + `plugins:manage` gets 403 on upload in `astro-theme-activation.test.ts` (201 before). Locally the later home-page assertion of that file returns 500 on main too (stale dist), so CI is the judge. eslint clean.
- Open: R-04 (Admin → Roles warning for `plugins:manage`, marketplace theme rules doc), R-03, MAYO-01, MAYO-11, axe scan, W13, Podcast theme.
## 2026-12-24 — security bucket: MAYO-03 (production default)
- `mayo start` now sets `NODE_ENV=production` when neither the shell nor the site's `.env` sets it (`applyProductionDefault` in `cli.ts`); `mayo dev` still forces development. `.env.example` now says `NODE_ENV=production`. New `tests/unit/cli-production-default.test.ts` fails without the helper.
- Checked: that test plus env-example and cli-docs tests, eslint. Open: the installers/`create-mayo` `.env` writers and a single `getEnvConfig().NODE_ENV` helper for `logger.ts`/`secure-cookie.ts` (follow-up), MAYO-01, 05, R-03, 11, R5 axe scan.
## 2026-12-24 — security bucket: R-03 (explicit auth on plugin write routes)
- A sandboxed plugin whose `post`/`put`/`patch`/`delete` route has no `auth` option now stops at activation (`security-scanner.ts`, `mount_router`); `{ auth: 'public' }` is still allowed. Free plugins Booking and Newsletter now mark their visitor form routes `{ auth: 'public' }`. Docs (`extension-api.md` 1.4, README) updated. #264 had a conflict with main: merged main into it and pushed.
- Checked: new case in `plugin-route-auth.test.ts` fails without the change; 12 plugin integration files plus booking/free-plugins tests pass. Open: MAYO-01, MAYO-11 foundation, R5 axe scan, W13, Podcast theme.

## 2026-12-24 — security bucket: R-04 (roles warning, theme rules)
- Admin → Roles now shows an amber note under `plugins:manage` (server-level power; Astro themes need a Super Admin). `docs/marketplace-review.md` got a "Theme rules for the marketplace" table (template vs astro, signed only, Super Admin to install).
- Checked: new `tests/unit/admin-roles-warning.test.tsx` (fails without the change), eslint. Open: R-03, MAYO-01, MAYO-11, axe scan, W13, Podcast theme.

## 2026-12-24 — security bucket: MAYO-01 (suite on every code PR)
- New CI job `suite` in `.github/workflows/ci.yml`: the unit and integration suite on Linux in 4 shards (`npm test -- --shard=N/4`) on every pull request that changes code; docs-only changes skip it. Header comment and `AGENTS.md` updated. The job is new, so no required check was renamed.
- Test: `tests/unit/ci-workflow.test.ts` (new case fails without the job). eslint clean. Not run in CI yet: whether each shard fits in the 8-minute limit; check the first run and raise the shard count if not.
- Open: MAYO-11, axe scan, W13 follow-ups, Podcast theme; #266 waits for CI.
## 2026-12-24 - R5 docs vs code slice 2b (REST route groups)
- `docs/site/.../reference/rest-api.mdx`: new "Core endpoints" table, all 26 groups mounted in `routes/api.ts` with permissions. `reference-docs.test.ts` reads the mounts and fails if one is missing (verified failing without the doc change).
- Checked: targeted vitest only. Open: per-endpoint docs, R5 admin axe scan, empty states on remaining screens. #267 and #268 waiting for CI.
## 2026-12-24 — security bucket: MAYO-11 foundation (respond helpers, getDbPath)
- New `src/server/http/respond.ts` (`sendOk`, `sendError`: same envelope as the hand-written ones) and `getDbPath()` in `config/paths.ts`. `routes/redirects.ts` migrated as the pattern; output is byte-for-byte the same. The other routes move over gradually, one file per PR.
- Checked: new `tests/unit/http-respond.test.ts` (fails without the files), `redirects.test.ts` 7/7, tsc of core, eslint. Merged #266 (R-03). Open: #267 (MAYO-01) waiting for CI, R5 axe scan, W13, Podcast theme.

## 2026-12-24 - R5 axe scan on every admin screen
- Added 14 admin routes to `packages/core/tests/e2e/accessibility.e2e.ts` (all screens in `AdminApp.tsx` are now covered).
- Checked: eslint on the file. The e2e itself runs only in CI (no browser on the agent server).
- Open: fix any violation CI reports; keyboard-only walk; empty states. #267 and #269 were still waiting for CI at the start of this run.

## 2026-12-24 - Node 24 and 26, server settings in the admin, AWS Amplify (branch `deploy/amplify`)
- **Node:** both LTS lines work (`^24.11.0 || ^26.13.0`). Node 24's `--permission` does not block network access, so `plugin-runner.cjs` closes it itself (`lockNetwork()`). After changing Node version in the same folder, run `npm rebuild better-sqlite3`.
- **Settings:** a Super Admin sets site address, email, file storage, upload limits and security in Admin → Settings, without a restart. An environment value wins and is shown as locked. Code: `services/system/server-settings.ts`, `ServerSettingsPanel.tsx`. Payment keys stay in the environment (owner's decision).
- **Amplify:** `amplify.jsonc`, `deploy/amplify/`, docs page `deploy/amplify`. Several copies of the server learn from the shared database that setup is done.
- **Fresh installs:** the site bundle now contains its own packages; before, some were missing after a clean install.
- Checked: full suite on Node 26 (1,555 passed); on Node 24 all passed after one rerun with npm available; `scripts/e2e-install.mjs` on Node 24 (fresh install works); the live Amplify preview answers on `/`, `/admin`, 404 and setup health.
- Open: scheduled jobs do not run on hosts without a lasting process; uploads there need S3 storage; the new Settings screens were not clicked through on the live site.

## 2026-12-24 - Theme demos on the website, pack script fix
- `scripts/site-pages.mjs`: each theme card on `/themes/` links to its demo at `/theme/<slug>-<version>/`; new shop themes are shown as "Coming soon".
- `scripts/themes-pack.mjs` ignored the first theme name when no `--key` was given, so asking for one theme packed all of them. Fixed.
- `premium-shop.test.ts` read the stock before the payment hook had finished; it now waits for it and checks that a repeated event does not take stock twice (3 of 3 runs pass).
- Private work now has its own guide and task list in the private repository; see "Private work" in `TASKS.md`.
- Checked: the demos by hand in Chrome.

## 2026-12-24 - Worker-only and web-only process modes (branch `feat/jobs-process-modes`)
- `WORKER_ONLY=1` runs the post scheduler, backups, job queue and session cleanup without opening an HTTP port; `JOBS_DISABLED=1` serves HTTP only. Both together fail at start. Code: `process-mode.ts`, `server.ts`.
- Verified: `process-mode.test.ts`, typecheck. Not run: two real processes on one database (left to CI/owner).

## 2026-12-25 - Theme and plugin standard, visitor forms, shortcodes in Astro themes (branch `fix/visitor-forms-and-theme-shortcodes`)
- New guide `docs/site/src/content/docs/develop/theme-plugin-standard.mdx`: the six places where themes and plugins meet, rules for theme developers, plugin developers and designers, and checklists. Goal: any theme works with any plugin.
- **403 on plain forms:** helmet's default `no-referrer` made browsers send `Origin: null` for the site's own forms, so the CSRF check refused signed-in visitors' forms and the cookie notice. The policy is now `same-origin`.
- **Shortcodes shown as text** in themes that draw blocks themselves: `theme-api` exports `expandShortcodes`; the shared `Blocks.astro` of the free themes uses it.
- Default theme: the header menu no longer overlaps on phones (`/login`).
- Verified by: the 7 related test files (26 tests), typecheck, lint (0 errors), docs site build, and a real site with 19 plugins opened in Chrome (31 pages, phone and computer; forms, cart, booking and cookie notice used). Not run: the full suite locally; the free themes were not opened again one by one.

## 2026-12-25 - Plugin services, password settings (branch `feat/plugin-services`)
- `ctx.services.provide` / `ctx.services.call`: one plugin asks another through Mayo. The owner approves each caller (`services:<plugin>/<name>`); the answer is plain JSON up to 256 KB, or `null` when the other plugin is off or fails. Code: `plugin-services.ts`.
- Setting type `password`: stored as the plugin's secret, never sent back to the browser or to the plugin; used as `{{secret:<key>}}` in `http.fetch`.
- Plugin pages: `after` shows sections below the forms. `text` model fields with `max` above 255 get a large box in the admin.
- The standard (`theme-plugin-standard.mdx`) is corrected (reserved names, long text, paging, `auth` on write routes) and has a new part "Plugins that work together". It is linked from the theme and plugin overviews, the three "build" guides and CONTRIBUTING.
- Verified by: the related test files, typecheck of server and admin, lint (0 errors), docs site build, and a real site with 37 plugins switched on, used in a browser on phone and computer. Not run: the full suite locally.

## 2026-12-25 - Vercel made to work with a real database, one-click button, Vercel Blob (branch `feat/vercel-blob-storage`)
- **The function was missing every package:** `api/_boot.mjs` built its import paths from parts, so Vercel's file tracer found 2 files. With whole paths it finds 4,640 files / 257 packages (92 MB; the limit is 250 MB). It was never noticed, because without `DATABASE_URL` the function stops before those imports.
- **Migration lock could stay taken for good behind a pooler** (Neon's `DATABASE_URL` uses PgBouncer): the Postgres lock is now held by a transaction (`pg_advisory_xact_lock`), not by a session. An idle connection closed by the database no longer ends the process.
- **Uploads:** new `STORAGE_PROVIDER=vercel-blob` (`@vercel/blob`, approved by the owner), chosen automatically when a Blob store is connected. The CSP `media-src` also allows the one address uploads are served from, so audio in cloud storage plays.
- Defaults on Vercel: shared state in the database, `TRUST_PROXY=1`, uploads up to 4 MB (Vercel accepts 4.5 MB per request).
- The Deploy button (README and docs) asks for Neon and Blob by itself; the guide `deploy/vercel` is rewritten for beginners.
- Vercel account: the owner's project `mayocms` has the free Neon database `mayocms-db` (Production only) and the public Blob store `mayocms-blob`.
- Verified by: tests (new and changed ones), typecheck, lint, and Mayo started from only the files that Vercel's tracer picks (setup page served, SQLite).
- Open: walk through `/setup`, sign-in and an upload on the live site (needs the owner's setup code and password); press the new button once from start to end.

## 2026-12-25 - New sites start on npm 12, live demo on the website (branch `fix/new-install-and-plugin-polish`)
- **A new site could not start with npm 12:** npm 12 blocks install scripts that are not listed, so `better-sqlite3` had no database file. `create-mayo` now writes `allowScripts` (better-sqlite3, argon2). npm 11 only warns.
- Image Gallery 1.0.1: albums with more than 100 photos show all of them (one list call gives 100). Booking 1.0.1: the thank-you text no longer promises an email that is not sent when no mail server is set.
- Forms that Mayo builds for plugins (`.mayo-form`) are styled in the default theme and in all free themes.
- Website: new page `/demo/` for the hosted demo, corrected FAQ, theme cards, plugin list and privacy text; seven broken links in the docs. `site-check.mjs` covers `/demo/`; `site-links.mjs` skips `/theme/` (uploaded on its own).
- Verified by: the gallery and scaffolder tests (the gallery test fails without the fix); a new site made, installed and started with npm 12.2.3 (healthy after 3 s); website link and accessibility checks; the published site opened in a browser on phone and desktop widths; typecheck, lint. Full suite: 351 files passed, 8 failed on a computer that ran a second full suite at the same time; those 8 pass when run on their own.
- `TASKS.md`: W14, remote database (owner's idea, not to be built yet).
- Open: sites made before this change need the same `allowScripts` lines in their `package.json` before they use npm 12.

## 2026-12-25 - A demo for every free theme (branch `feat/free-theme-demos`)
- The website shows all 23 free themes with a picture and a "View demo" link (`/theme/<slug>-<version>/`). The demos are saved pages of a real temporary site, built by `demo/build.mjs --free` in `mayo-premium`.
- Building them found: on 320 px phones Ember, MAC and Quire were 9 to 32 px too wide. Fixed in their stylesheets.
- The website FAQ links to the Vercel guide. Live check: https://mayocms.vercel.app starts with its Neon database, and `/setup` refuses anyone without the setup code.
- Verified by: demo builder (contrast, pictures, status), link check and sideways-scroll check of all 23 demos; e2e of Ember, MAC and Quire; `site-links.mjs` and `site-check.mjs`.
- Open: the Landing theme 1.0.1 (source in the owner's `mayo-themes` folder, not in this repository) has a header button to `#pricing` that works on the home page only; it needs `/#pricing` and a new release. Sites that already use Ember, MAC or Quire get the phone fix with the next theme release.

## 2026-12-25 - Vercel guide: how to make the two secrets (branch `docs/vercel-secrets`)
- The owner did not know where the setup code comes from. Step 1 of the guide now gives a command that makes one.
- Merging also starts a new Vercel deployment, which the new environment variables of the project `mayocms` need.

## 2026-12-25 - Marketplace catalogue: Mayo Shop 1.20.0 (branch `chore/catalog-mayo-shop-1.20.0`)
- `docs/site/marketplace/catalog.json`: new version, checksum, signature, permissions and description. Already live.
- Verified by: the signature against the built-in publisher key, and the catalogue read with `fetchMarketplaceCatalog`.


## 2026-12-25 - Vercel: themes that stay (branch `feat/vercel-themes`)
- **Bug found by the owner on the live site:** the Marketplace said "installed", but the theme was not under Themes. Every Vercel Function copy has its own temporary disk.
- The Vercel build now compiles the 19 free themes of `free-themes/` into `packages/core/themes` (`scripts/vercel-themes.mjs`, about a minute, 20 MB), so they are listed under Themes on every copy; switching is only a database setting.
- `MAYO_PACKAGES_READONLY=1` (set on Vercel): Marketplace, ZIP upload and Duplicate refuse with a clear message instead of a false success. Setup makes no `MAYO_SECRET_KEY` there: it was written to the temporary disk, and two-factor users would have been locked out once it was gone.
- Verified by: tests `packages-readonly`, `vercel-functions`, `deploy-files`; two processes with separate disks and one database, started from only the files Vercel ships: each of the 19 themes activated on one and shown with its styles on the other.
- Open: plugins cannot be added on Vercel; business, landing, magazine and portfolio (not in this repository) are not included. One-click deploy without the two secrets is proposed to the owner.

## 2026-12-25 - No Vercel check on pull requests (branch `ci/no-vercel-on-pull-requests`)
- Owner: remove Vercel from CI. It was not in GitHub Actions: the Vercel app deployed every branch and used up the daily limit of the free plan. `vercel.json` now deploys `main` only, so https://mayocms.vercel.app still updates after a merge.
- Verified by: `deploy-files.test.ts`, and no Vercel deployment on the pull request itself.
- **Live test on https://mayocms.vercel.app** (as a user, in the browser): sign-in, picture uploads to Vercel Blob, a post written in the editor, pages, menu, search, feed, sitemap, 404 and the contact form all work; pages answer in about 0.3 s. Found and fixed: headings, lists and tables in the post editor looked like plain text on every install (Tailwind dropped the `.ProseMirror` rules in `@layer`; test `editor-text-styles.e2e.ts`), and the sample pages had the site name twice in their title.
- Next: `TASKS.md` R9 (every kind of hosting). The live site gets these changes with the next Vercel deployment; the free plan's daily limit was reached on 2026-12-25.

## 2026-12-25 - Verbena and the ten shop themes are on sale (branch `feat/sell-shop-themes`)
- `docs/site/marketplace/catalog.json`: 11 new premium themes with checksum and signature. The themes page shows a Buy button for each; the nine store themes say that products need the Mayo Shop plugin. Already live.
- Verified by: checksums and signatures against the built-in publisher key and against the files on the server; all 11 checkouts open; marketplace tests; `site-links.mjs` and `site-check.mjs`.
- Open: installing one of the new themes with a real buyer's key.
- The live demo moved to https://demo.devyogesh.com (one new DNS record); the old address redirects.
## 2026-12-25 - Themes and plugins on hosts without a lasting disk (branch `feat/packages-in-database`)
- `MAYO_PACKAGES_STORE=db` (new table `kept_folders`, one migration per database): folders of added themes, theme builds and plugins (with the previous version for rollback) are kept in the database as a ZIP, signed with `MAYO_SECRET_KEY`. Every copy restores what its disk lacks at start and when another copy changes something. Vercel turns it on when `MAYO_SECRET_KEY` is set; without it, adding is refused as before.
- With `MAYO_SHARED_STATE=db`, switching, adding, updating or removing a plugin now reaches the other servers in about 2 seconds, without a restart (also with a shared disk).
- A compiled (astro-ssr) theme that is updated is served in its new version at once; before, Node kept the old one in memory until a restart.
- Verified by: `packages-two-copies.test.ts` (two real server processes, separate disks, one database: add, activate, update, roll back, delete, a fresh disk, a changed row, no key), and the full suite.
- Open: `TASKS.md` R9. Plugins on a real Vercel Function are not tried yet (the plugin runs in a child process).

## 2026-12-25 - Mayo Shop 1.21.0 in the catalogue (branch `chore/catalog-mayo-shop-1.21.0`)
- `docs/site/marketplace/catalog.json`: version, checksum and signature of Mayo Shop 1.21.0 (stock safety). Already live, and the live demo runs it. No new permissions, so an update keeps the plugin switched on.
- Verified by: signature against the built-in publisher key, checksum against the file on the server, and an update from 1.20.0 with the real ZIPs that keeps products, carts and orders.
- Open: an install with a real buyer's key.

## 2026-12-25 - Audit log: sign-in, 2FA, password reset, settings, plugin events (branch `batch/2026-12-25-audit-events`)
- `routes/auth.ts`, `settings.ts`, `plugins.ts` now write to the hash-chained audit log: `auth.login`, `auth.login_failed` (reason and IP, never the password), `auth.totp_enabled`/`disabled`, `auth.password_reset`, `settings.updated` (key names only), `plugin.installed`/`activated`/`deactivated`.
- Test: `tests/integration/audit-admin-actions.test.ts` (chain still verifies, no password in the log).
- Checked #44 against the code: recovery codes, session list/revoke, 20-session cap and `mfa_required_roles` all exist with tests; nothing left to build.

## 2026-12-25 - Image resize/WebP proof (#26) (branch `batch/2026-12-25-media-resize-proof`)
- Checked #26 against the code: `sharp` (already a dependency) turns every upload into WebP (max 1920 wide) plus thumbnail 300, medium 800 and large 1400, never enlarged, with a pixel-bomb limit. Nothing new to build.
- Test: `tests/integration/media-resize-variants.test.ts` (big PNG gives the four WebP sizes; a small JPEG is not enlarged).

## 2026-12-25 - Install crash-resume and upgrade tests (#39, #16, A9) (branch `batch/2026-12-25-install-upgrade-tests`)
- Found a real bug: an install killed after the admin was written but before `installed.lock` failed on every retry (`UNIQUE users.email`). `seedInitialDatabase` now reuses the admin it already made.
- Tests: `tests/integration/install-crash-upgrade.test.ts` (migrate twice, seed twice, one role set; a database one release old keeps its content and reaches the latest schema; every migration step chain).
- Docker build and `docker run` health check with a `/data` volume already run in `.github/workflows/docker.yml`; the host table (HO6) already lists unsupported combinations.

## 2026-12-26 - Media folders, AVIF, decorative pictures (branch `batch/2026-12-26-media2`)
- Folders: migration 0025 (SQLite) / 0012 (Postgres) / 0011 (MySQL) adds `media_folders` and `media_assets.folder_id`. `services/media/media-folders.ts`: create, rename/move (no cycles, max 8 levels, unique names per level), delete (files and subfolders move up, nothing is deleted), move files. API: `GET/POST /media/folders`, `PATCH/DELETE /media/folders/:id`, `POST /media/move`, `?folder=<id|root>` on the list, `folderId` on upload. The admin library has a folder picker, New folder, Delete folder and "Move to…" for selected files.
- AVIF: sniffed (`ftyp` avif/avis), checked against name and declared type, stored as WebP variants with an AVIF original without metadata.
- Decorative pictures (D6): `PATCH /media/:id {decorative}` stores the flag in `variants_json`, sets empty alt text, and such pictures no longer count as missing alt in the list filter and `/media/stats`.
- Test: `tests/integration/media-folders.test.ts`.
- Open: showing the missing-alt list in the post editor before publishing; AI alt suggestion; folder-aware crop.

## 2026-12-26 — Broken link check (task 68)
- Weekly `links:check` job checks outside links in post content: public addresses only (private/loopback/link-local never requested), one at a time with a 1 s pause, HEAD then GET, 3 redirects, max 300 links per run. Report kept in `site_settings.link_check_report`.
- `GET /tools/broken-links`, `POST /tools/broken-links/run`, `POST /tools/broken-links/replace` (lists the pages first; changes them only with `apply: true`). Needs `posts:update`.
- Left: admin screen in ToolsView.

## 2026-12-26 - Fourteen premium themes 2.0.0 in the catalogue (branch `chore/themes-2.0.0`)
- `docs/site/marketplace/catalog.json`: version, description, checksum and signature of Loom, Botanica, Carved, Gilt, Pantry, Stride, Volt, Kindling, Foundry, Bistro, Practice, Launch, Studio and Journal. New texts, pictures and demo links on the themes page. Already live.
- Verified by: signatures against the built-in publisher key, checksums against the files on the server, every ZIP installed on a fresh site, the live catalogue equal to this file, all live demos and links, the marketplace tests, `site-links.mjs`.
- Open: `demoUrl` for the catalogue entries; an update from 1.0.0 on a site with content; an install with a real buyer's key. `npm run themes:pack` uses an old `packages/core/dist` without a warning: after a pull run `npm install` and `npm run build` first.
- Plugins are switched off for good after three time-outs on a busy server (seen on the live demo, pages answer 404 until a restart). Next core task: slower restarts instead, and 503.

## 2026-12-26 — Redirect manager v2 slice (task 118)
- A published, public post that gets a new slug now gets a 301 from its old address. Older redirects to the old address move on to the new one (no chains); a stale redirect from the new address is dropped. Turn off with site setting `auto_redirect_on_slug_change` = `false`.
- `GET /redirects/export.csv` and `POST /redirects/import {csv, dryRun}` (dry run is the default): same checks as a single create, per-row error report, loops inside the file found, max 10,000 rows, formula-safe cells.
- Test: `tests/integration/redirects.test.ts`.
- Left: 404 log with a create-redirect action, 307/308/410 types, regex limits, admin screen for import/export.

## 2026-12-26 server: H1 plugin rest instead of switch-off, H2 password form, H9 pack check
- H1: after 3 crashes/timeouts in 60 s a plugin rests (15 s, doubling to 5 min, `crashCooldownMs`) and starts again by itself; it is no longer set inactive. Routes answer 503 `PLUGIN_UNAVAILABLE` meanwhile. Test: `plugin-restart-crash.test.ts`.
- H2: router sets `Astro.locals.mayoLock`; the shared `MembersLock` of free themes (synced to 18) shows a password form; `POST .../unlock` as a form redirects back (`?pw=wrong|slow`). Password posts are `private, no-store`. Test in `post-password.test.ts`.
- H9: `themes:pack` stops when `packages/core/src` is newer than `dist` (`MAYO_PACK_SKIP_DIST_CHECK=1` skips).

## 2026-12-26 sign-in: recovery codes and passkeys; API 404 in JSON
- The two-factor step of the sign-in screen has "No phone? Use a recovery code". Before, the box took 6 digits only, so a recovery code could not be typed.
- Passkeys are registered with `residentKey: 'required'`, because sign-in asks for no name first. Keys made earlier that were not stored on the device must be registered again. A cancelled or unknown passkey is explained in plain words.
- Unknown addresses below `/api/v1` and `/wp-json` answer in the format of that API. `WebSite` structured data has the home page address on every page.
- Tests: `diagnostics.test.ts` no longer fails on Windows; `compression.test.ts` and `plugin-live-reload.test.ts` no longer depend on the speed of the computer.
- Verified in a browser: passkey registration and sign-in with a virtual security key; sign-in with a recovery code, and the same code refused the second time.
- Open: a QR code for the two-factor set-up (needs a decision about a package); a real passkey device.

## 2026-12-26 QR code for two-factor sign-in; changing an email address
- New package `uqr` 0.1.3 (MIT, no dependencies, approved by the owner). The QR code is drawn as SVG in the browser; the secret goes nowhere. The key as text stays for apps that cannot scan.
- `POST /api/v1/auth/email` (own account, password needed): a link goes to the new address and the account changes when it is opened; the old address is told. A taken address gets the same answer. Without a mail setup only a super-admin can change their own address, at once.
- `PATCH /api/v1/users/:id` takes `email` for other accounts; Users > Edit has the field.
- No migration: the token carries the new address and only its hash is stored.
- Verified by: `email-change.test.ts`, `admin-totp-qr.test.tsx`.

## 2026-12-26 compiled themes: signature or confirmation
- A compiled (`astro-ssr`) theme that the scanner blocks was installed without a word. Now a trusted marketplace signature lets it in; any other one needs a super-admin who has read the findings, for exactly that ZIP (`confirmSha256`), or once on activation (`confirmRisk`). Written to the audit log as `theme.risk_confirmed`. Refusing them all is not possible: Astro's own runtime trips the scanner.
- Trust is kept in the setting `theme_trusted:<slug>`, written anew on every install and cleared on delete. The active theme is not touched.
- Verified by: `theme-compiled-trust.test.ts`, `marketplace.test.ts` (signed theme), `theme-build-cli.test.ts` (upload, refuse, confirm, activate).
- Open: an unsigned compiled theme from a custom catalogue cannot be confirmed in the marketplace screen; download its ZIP and upload it.

## 2026-12-26 WordPress import: the site stays awake, and tags, pictures, galleries and links come along
- The import gives way to visitors after every post. 1500 posts still take about 23 s here (mostly disk writes), but a public page answered in at most 1.2 s instead of 23.5 s. `GET /tools/import/status` gives the progress and the last report; a second import at the same time gets 409. The screen follows the import when a proxy gives up waiting.
- Terms named only on a post are created. `[gallery]` becomes a Gallery block, `[caption]` is unwrapped, other shortcodes are counted in the report. Links to the old site go to the new address of that post; the rest is counted.
- Pictures of the old site are copied into the Media Library (form field `pictures=true`, on by default on the screen), featured pictures too. Public addresses only, on every redirect; pictures of other websites stay where they are. After five failures in a row the rest is not tried.
- Found on the way: `<img ...>` without `/>`, and pictures inside a paragraph, were lost without a word.
- Verified by: `wp-import-content.test.ts`, and an import of 1500 posts in a browser. Not tried with a real old WordPress site online.
- Open: the progress is kept in one process only.

## 2026-12-26 audit log: all sensitive actions, a restore that keeps the log, plain words
- One table (`middleware/audit-actions.ts`) records server settings, users and invitations, application passwords, passkeys, sessions, models, content types, fields, routes, webhooks, plugins, themes, marketplace, import, export, backups, updates and refunds. **A new sensitive route needs a line there** and a label in `admin/readable.ts`; a test checks both, and that every address in the table exists. Names of fields only, never values. Failed requests are not recorded.
- A restore wrote the old log over the new one. Now the entries newer than the backup are put back (same hashes, the chain stays whole; at most the last 10,000), followed by "Restored a backup". A backup of another site keeps its own log.
- The screen shows the newest first, local time, names of people and plain words; the session list says "Chrome on Windows". `GET /api/v1/audit` has `order=newest`, `beforeSeq` and `names`; the old order stays the default.
- Verified by: `audit-actions-table.test.ts`, `audit-admin-actions.test.ts`, and a backup, change and restore in a browser.
- The command `backup:restore` does the same.

## 2026-12-26 public pages: second language, featured image, phones, dates
- `/gu` showed "404 Not Found" with status 200 on the default theme; it is the home page now. On pages in another language the menu leads to the translations, with their titles, in every theme (`getMenu()` reads the address of the page from `publicPathMiddleware`). New in the theme API: `getLanguages()`; the default theme has a switcher.
- One address per page: "Add translation" still saves `about-gu` (slugs are unique per post type), but the address is `/gu/about`; `/gu/about-gu`, `/about-gu` and `/gu/<page without translation>` redirect. A slug the author chose stays. No migration. `sitemap.xml` listed translations without their language; fixed.
- The featured image is shown above posts and pages and on the cards, with alt text, size and focal point.
- The comment form fits a phone. Dates of model fields on routes, in the record list and in form emails are in the site's time zone and format; `{{<field>_iso}}` has the stored time for custom views; the JSON API is unchanged.
- Verified by: `language-pages.test.ts`, `site-date.test.ts`, `no-code-routes.test.ts`, `flows.e2e.ts` (390 px), and the pages in a browser at 1280 and 390.
- Open: labels of menu items typed by hand and the theme's own words ("Search", "By") stay in one language; the paid themes have no switcher yet.

## 2026-12-26 small things from the user test (U56)
- An invited person sets a password and is signed in at once. Only for an account that was still `pending`, and never past a second factor; a normal reset still asks for the new password.
- **Changed for API clients:** `/wp-json/wp/v2` dates follow WordPress: `date` and `modified` in the site's time zone, `*_gmt` in UTC, all without "Z". A `date` sent without a zone is read as site time, `date_gmt` is accepted, a date with a zone is taken as it is.
- AI and MCP tools refuse an argument they do not know and name the known ones; before, it was dropped in silence.
- Plain words: failed test email, model events in webhooks, empty category and tag pages, answer of "Check for updates", field types in the model form (common first; limits and pattern under "Advanced"). "Publishable" is called "Drafts first" there; the API name is unchanged.
- Verified by: `wp-v2-writes`, `model-files`, `mcp-errors`, `forms-and-invites`, `password-reset`, `server-settings`, `archive-paging`, `site-date` tests, and the admin screens and an invitation in a browser.

## 2026-12-26 theme builds run in their own process, with a memory limit (#72)
- `theme-build-runner.cjs` does the Astro build; `astro-theme-builder.ts` prepares the files, starts it and waits. The site keeps answering, a timeout really stops the build, and running out of memory ends the build instead of the site.
- New setting `THEME_BUILD_MEMORY_MB` (default 512) and error `507 THEME_BUILD_MEMORY`, which says to install the theme ready-built. The limit is for JavaScript memory; the bundler's native part comes on top.
- Measured with the Business theme on Windows: about 7 s, also with 192 MB, 12 s with 96 MB; the longest pause of the site was a quarter of a second.
- A new file next to a server file that is not TypeScript must be copied in `build:assets` (`package.json`).
- Verified by: `astro-theme-build.test.ts` (limit, timeout, clean-up, no long pause), `theme-build-cli`, `theme-update-rebuild` and `docs-build-theme` tests.

## 2026-12-26 themes outside the installation, and permission windows that scroll
- A ready-built theme answered 500 on every page when the site folder was outside the installation, because its `mayocms/theme` import found nothing. `linkMayo()` now runs before a theme is loaded, not only when folders are restored from the database.
- The permission window of a plugin with many permissions was taller than the screen and did not scroll, so it could not be approved. The list scrolls now, the heading and buttons stay in view, Escape closes it. The other small windows in the admin scroll too.
- The on/off switch of a plugin has a name for screen readers ("Activate <plugin>").
- Verified by: `ready-built-theme-link.test.ts`, and a new browser test in `flows.e2e.ts` with 25 permissions at 390x700.

## 2026-12-26 checkout through a gateway plugin reaches its payment page
- A shop that took a payment through a gateway plugin answered 500, because a plugin route could redirect only to Stripe and Razorpay. It may now also send the buyer to exactly the address `ctx.payments.checkout` returned to that plugin; other pages of the same host stay refused.
- The permission text of `payments:gateway` says that buyers are sent to the gateway's own page.
- shortcut: the addresses are kept in memory (the last 1000 per plugin), so after a restart an old one is refused and the buyer starts the checkout again.
- Verified by: `plugin-payment-gateways.test.ts` (fails without the change). Not tried with real PayPal or Dodo.

## 2026-12-26 MAC 1.1.0: only the owner's own content
- The landing page showed invented testimonials, figures, case studies and the logos of real companies until the owner had content. All of it is removed, with its pictures; a section without content is left out. Testimonials and questions also come from the free FAQ and Testimonials plugin.
- **Changed for sites on 1.0.0:** blog posts are no longer shown as "case studies"; use the model `case_study` or the categories `case-studies` or `work`.
- New `archive` template: categories, tags and search showed the landing page before.
- Password box on locked posts, shortcodes, dates in the site's format. The router, `kit.ts`, `quotes.ts` and the pager now come from `free-themes/_shared` (`MAC_PARTS` in `scripts/free-themes-sync.mjs`), so plugin redirects and private caching follow the other themes.
- Verified by: `free-themes.test.ts`, `theme-mac.e2e.ts` (12 tests, with accessibility at 360 px) and screenshots. Not looked at: a home page with every field filled in.
- Open: sign and publish 1.1.0; the version on the website's theme list follows then.

## 2026-12-26 Members-only and password posts: one rule everywhere
- A copy of a post (`/duplicate`) now follows the rule for changing the post: your own posts, or `posts:edit-others`.
- The editor preview shows the text of a members-only or password post only to those who may read it, and its stand-in post is never a protected one.
- Saving a post gives back no password hash.
- `getComments(postId, viewer?)` of the theme API gives the comments of a protected post only to a viewer who may read it; the default theme and the free themes pass the visitor's cookie. Comments on a password post work for a reader who gave the right password.
- The sitemap and the feed leave out members-only and password posts. A WordPress import keeps the password of a protected post (as a Mayo password) and builds no summary from its text.
- Verified by: `protected-post-access.test.ts` (fails without the change).
## 2026-12-26 themes in the catalogue: MAC 1.1.0, Business, Landing, Magazine and Portfolio 1.0.2, Volt 2.0.2
- `docs/site/marketplace/catalog.json`: versions, checksums, signatures and demo links. The five free themes also have a ready-built ZIP (`compiled`) for hosts that cannot build themes. New pictures and demo links on the themes page. Already live.
- Verified by: signatures against the built-in publisher key, checksums on the server, both ZIPs of the five free themes installed on a fresh site, the five installed again from the live marketplace, the six demos built without a problem (accessibility, width, broken pictures), marketplace tests, `site-links.mjs`.
- Not checked: Volt with a real buyer's key, an update from the older versions on a site with content.

## 2026-12-26 Mayo Booking Pro 0.4.0 in the catalogue
- New entry in `docs/site/marketplace/catalog.json` and a card on the themes page, sold as a monthly subscription like Mayo Shop. Already live.
- Verified by: the signature against the built-in publisher key, the checksum on the server, marketplace tests (56), `site-links.mjs`, live files equal to the repo, the checkout page opens from the card.
- Not checked: a real purchase, and an install from the admin with a buyer's key.
## 2026-12-26 Rights that follow the work
- Changing a link in all posts (`/tools/broken-links/replace`) needs `posts:edit-others`.
- A new category or tag through `/wp-json/wp/v2` needs `terms:manage`, like the own API (older sites get the permission on the first use).
- `/wp-json/wp/v2/media` gives a visitor, or a user who cannot upload, only files that a published public post shows; `?_embed` gives the author's display name as slug, not the sign-in name.
- Downloading and deleting an Astro theme is for super-admins, like uploading and copying one.
- Verified by: `rights-review.test.ts` (fails without the change) and the access matrix (one line changed on purpose).
## 2026-12-26 Plugins: secrets and messages
- A plugin's password settings are stored under their own key format (`plugin_secret:<slug>:<name>`). A secret saved under the old key is moved to the new one the first time it is read or saved; nothing is lost.
- The runner sends every message to Mayo as a plain data object with no inherited properties.
- A plugin route must name who may call it (`auth: null` counts as not named), and only get, post, put, patch and delete are accepted as methods.
- Verified by: `plugin-secret-keys.test.ts`, `plugin-runner-messages.test.ts`, `plugin-route-auth.test.ts` (each fails without the change).

## 2026-12-26 Mayo Shop 1.22.2 in the catalogue
- `docs/site/marketplace/catalog.json`: version, checksum and signature. The permissions are the same as in 1.21.0. Already live.
- Verified by: the signature against the built-in publisher key, the checksum on the server, all Shop tests, an update from 1.21.0 with data on a fresh site (products, code, order, stock and settings stay). As after every update, the plugin is off until the owner turns it on again.
- `shop-themedata.test.ts` in this repo fails when it is run with the paid plugin: it expects a price sort that the plugin does not have. CI skips it.
- Not checked: an update with a real buyer's key.

## 2026-12-26 Mayo Courses 0.6.2 in the catalogue
- New entry in `docs/site/marketplace/catalog.json` and a card on the themes page, sold as a monthly subscription. "Courses" is gone from the "Coming soon" list. Already live.
- Verified by: the signature against the built-in publisher key, the checksum on the server, marketplace tests (56), `site-links.mjs`, the package installed on a fresh site (a course, its lesson and joining work), live files equal to the repo.
- Not checked: a real purchase, and an install with a buyer's key.

## 2026-12-27 Mayo Shop 1.22.3 in the catalogue
- `docs/site/marketplace/catalog.json`: version, checksum and signature. The permissions are the same as in 1.22.2. Already live.
- Verified by: the signature against the built-in publisher key, the live catalogue equal to the repo, all Shop tests (57 pass; `shop-themedata.test.ts` fails for the reason noted on 2026-12-26), an update from 1.0.0 with data, and a browser check of the change: an address without a city is refused and the typed values stay.
- Not checked: an update with a real buyer's key.
## 2026-12-27 Site search finds words in every script
- The search box kept only `a-z`, digits, `_` and `-`, so Gujarati, Hindi and other scripts always found nothing. It now keeps letters, vowel signs (marks) and digits of every script; quotes and `*` are still removed.
- Verified by: `search-scripts.test.ts` (fails without the change): Gujarati and Hindi found by the whole word and by the beginning on SQLite, English unchanged, odd quotes and stars cause no error.

## 2026-12-27 Finished plugin pages and the cart drawer
- A plugin page can return `view` (product list, product, cart, checkout, order, account): plain data that Mayo checks and prints with its own parts in the look of the active theme (`plugin-views.ts`, `src/server/parts/`). Without a valid view the page shows its `html` as before, and the log names the wrong field. It travels as a `pluginForm` block, so built themes show it without a change.
- `/__mayo/cart` gives the visitor's own cart to the side drawer and the number on the cart link; never cached. The script is Mayo's own, the CSP is unchanged, and everything works without it.
- The default theme has a cart link while a plugin has a cart. New for themes: `hasPluginPage()` and the `--mayo-*` names in the theme and plugin standard.
- Verified by: `plugin-views.test.ts` (escaping, pictures, routes, fallback, two visitors, no cache), the full test suite in CI, and a browser walk at 1440 and 390 px in the default theme and one more theme: list, product, options, drawer, cart, refused checkout, order; no sideways scrolling, one visible h1, focus returns when the drawer closes.
- Open: views for plans, courses, lessons and booking; a screen reader walk.

## 2026-12-27 Media library: next pages and bulk action errors
- The library (and the picker in the editor, which shows the same component) loaded 48 files and stopped. A "Load more files" button now asks for the next page of the API; the search and folder still apply.
- A bulk delete or bulk alt text that is refused now shows the reason of the server (it showed nothing).
- Verified by: `media-library-paging.test.ts` (fake server with 60 files: the oldest is reached; a refused bulk delete returns its reason); CI. Logic is in `src/admin/media-api.ts`.
## 2026-12-27 The JSON export says what it holds
- The JSON export leaves out the password hash of protected posts; an import of a protected post without a hash makes it members-only (was: the whole import stopped).
- The Tools screen no longer calls the file a backup. It lists what is not in it (media, comments, authors, custom field values, post-term links) and points to Database Backups. Completing the file is later work (AFTER-LAUNCH).
- Verified by: `json-import-remap.test.ts` (changed case and a new one), `tools-export-text.test.tsx`; CI.
## 2026-12-27 Account safety points
- A password reset now also ends the application passwords and says so, and tells the person to check the passkeys list. A password change in the account page can end them too (a box next to the new password).
- The request log no longer holds the tokens of reset, invite, verify, preview and download addresses, nor the setup code header.
- A sign-up that takes over an old unverified one keeps no password from the sign-up; the mailed link asks for a new one.
- Optional sign-in treats a role that must still set up two-factor as a visitor. Passkey sign-in uses the same session function as the password (limit of 20) and writes an audit line.
- Verified by: tests added to `password-reset`, `register-enumeration`, `mfa-required-roles`, `passkey-registration` and `log-address-redaction`; CI.

## 2026-12-27 Plugins: permissions approved once, data deleted fully
- The permissions an administrator approves when switching a plugin on are stored (`plugin_approved_permissions:<slug>`). At start (and when packages are synced), a plugin whose plugin.json asks for more stays off and the plugin list shows a notice. A site updated from an older version has no record: the present permissions count as approved once, so plugins that are active keep running.
- `defaultActive` switches on built-in plugins only (a folder copied in by hand no longer starts without the permission screen).
- Deleting a plugin: with "delete data" its secrets, options, stored values and private files go too (by exact slug); without it the answer names what stays. The approval record is always dropped.
- A theme with server code or scripts installed from the Marketplace now needs a super-admin, as the upload does (`marketplace-theme-server-code.test.ts`).
- Verified by: `plugin-approved-permissions.test.ts`, `plugin-data-delete.test.ts`; CI.
## 2026-12-26 U86 cart link in free theme headers
- Added a Cart link to the header of every free theme while a plugin serves /cart (shared CartLink.astro). Test: each header has it. Checked by CI.

## 2026-12-28 Plugin pages: plan list, course list, course, lesson, booking views
- `plugin-views.ts` knows five more view types, printed with the same parts (`mv-*`): plans side by side, course cards with meta and progress, a course page with lessons, a lesson page with side list and next/previous, and a booking page (services, days, times, one form). Progress uses a plain `<progress>` element, so no inline style is needed. Forms and buy buttons post only to the plugin's own routes; links, pictures and text are checked and escaped as before.
- Docs: `docs/extension-api.md` section 1.14 table. Verified by: new case in `plugin-views.test.ts`; CI.
## 2026-12-27 Small safe points, part 3
- Saving content with a known version is checked in the write itself, so two saves at the same moment cannot both pass.
- Merging terms runs in one transaction. Saving a menu and clearing its place run in one transaction; saving a menu that does not exist answers 404.
- PostgreSQL gets the indexes the other databases already had (comments by post, revisions by post, jobs by status and time, posts by author) in a new migration.
- Writes to the schema, models and media renew the kept pages.
- The delete dialog starts on Cancel and Tab stays inside it. The content list hides buttons a role cannot use and ignores old search answers.
- Verified by: `editing-safety`, `term-management`, `menu-builder`, `revision-restore-cache`, `pg-indexes`, `admin-dialog-a11y`, `content-list-pages`; CI.

## 2026-12-28 Theme template for a plugin page view
- A plugin page with a `view` now first looks for the theme's `templates/plugin-<type>.astro` (the router adds it before the page candidates and passes `view`). Without it, the page shows Mayo's own part as before.
- The type must be a plain lower-case name, so it cannot point at a path.
- Verified by: `plugin-view-of.test.ts`, `astro-router-template.test.ts`; CI.

## 2026-12-29 Test job time and tests of a separate package
- The `coverage` job had a limit of 5 minutes and was cancelled on `main`; it now has 15. The job and its thresholds are unchanged.
- Two tests that need a separate private package and are skipped here (`shop-themedata`, `premium-shop`) are removed from this repository; that package holds them.
- Verified by: CI.
## 2026-12-29 Customise: corners and buttons
- Admin → Customise has two new choices from fixed lists: corners (square, soft, round) and buttons (square, rounded, pill). They show in the live preview first and go public with Publish.
- A choice that differs from the default adds one `<style id="mayo-ui-tokens">` in the page head setting `--mayo-radius` and `--mayo-radius-button`, which Mayo's page parts and themes that use these names follow. Values are never free text.
- Verified by: `ui-tokens.test.ts`, `customizer-preview.test.ts`; CI.

## 2026-12-29 Customise: spacing
- Admin → Customise has a third look choice, spacing (compact, normal, roomy), from a fixed list. A choice other than normal sets `--mayo-space` (0.75 or 1.3) in the same `mayo-ui-tokens` style tag.
- Mayo's page parts multiply their larger gaps (shop layout, product grid, product and cart columns, sections below a product, cart rows, intro) by `--mayo-space`.
- Verified by: `ui-tokens.test.ts`, `customizer-preview.test.ts`; CI.

## 2026-12-29 Customise: font
- Admin → Customise has a Font choice from the fixed list already used in Settings (system, serif, rounded, mono). It shows in the live preview first; Publish saves it as the site font, the same value Settings changes.
- Verified by: `customizer-preview.test.ts`; CI.

## 2026-12-30 Theme Builder: sidebar and area below a post
- Two new Theme Builder areas, Sidebar and Below a post, stored like the header and footer. The default theme shows them only when switched on and not empty, so an empty area leaves no gap.
- Verified by: `design-layout.test.ts` (new case); CI. Open: the same areas in the other free themes.

- Free themes: the "below a post" Theme Builder area shows in all 18 free themes (shared comments part, empty = no gap).

## 2026-12-31 Package download read up to the size limit
- A package download is now read in pieces and stopped at 25 MB; a declared length over the limit is refused before the body is read. Before, the whole body was held in memory first and checked afterwards.
- Verified by: `marketplace-download-cap.test.ts` (failed before the change); CI.

## 2026-12-31 Sidebar area in the free themes
- The Theme Builder sidebar area shows in the footer part of all 18 free themes (empty = no gap).
- Verified by: `free-themes.test.ts` (failed before the change); CI.

## 2026-12-31 Docs match the code
- README: free theme and plugin lines match the folders and the catalogue; the audit sentence says when it runs. Developer guide: `ctx.models` can also write. `.nvmrc` is 26.13.0 (fits `engines`).
- Verified by: review (docs only); CI.
## 2026-12-31 Plugin fetch: more reserved address ranges refused
- The address check for plugin web requests now also refuses the protocol, documentation, relay and AS112 ranges (192.0.0.0/24, 192.0.2.0/24, 192.31.196.0/24, 192.52.193.0/24, 192.88.99.0/24, 192.175.48.0/24, 198.51.100.0/24, 203.0.113.0/24).
- Verified by: `plugin-http.test.ts` (new case, failed before the change); CI.

## 2026-12-31 Admin: skip link and editor toolbar semantics
- Added a skip-to-main link, `role="toolbar"` on the editor toolbar and `aria-pressed` on its toggle buttons.
- Verified by: `admin-a11y-landmarks.test.ts`; CI.

## 2026-12-31 Theme build: reduced environment
- The theme build process gets only the variables a build needs (`themeBuildEnv`), not the site settings.
- Verified by: `theme-build-env.test.ts`; CI.

## 2026-12-31 Theme Builder: saved sections
- A `section` widget shows a design saved once as `_section-<name>`; a missing section stays empty; a section cannot hold a section.
- Verified by: `design-section-widget.test.ts`; CI.

## 2026-12-27 Audit log: filters and publish events
- `GET /api/v1/audit` filters by action, actor and dates; the audit screen has controls for them; publishing and unpublishing content is recorded.
- Verified by: audit route and audit-actions tests; CI.

## 2026-12-27 Audit log: audit:read permission
- Reading, checking and exporting the audit log need `audit:read`; older sites get it for roles that had `users:manage`.
- Verified by: `audit-read-permission.test.ts`; CI.

## 2026-12-27 Account: sign-in history
- `GET /api/v1/auth/login-history` gives the signed-in person their last 20 sign-ins and failed attempts (shortened address, device); the Account security screen shows them. Sign-in entries in the audit log now carry the device.
- Verified by: `login-history.test.ts`; CI.

## 2026-12-27: one render for many visitors of the same page

- When a page is missing from the page cache, the first visitor renders it and the others wait (at most 10 seconds) and get the stored copy. Before, every visitor rendered it at the same time after a change.
- Test: `tests/unit/route-cache-single-render.test.ts`.
## 2026-12-27 New-browser sign-in email
- New setting `NEW_DEVICE_ALERT` (off by default; Admin → Settings → Security). When on, a person who signs in with a browser name not seen in their earlier sign-ins gets one email. The first sign-in never sends one.
- Verified by: `new-device-alert.test.ts`; CI.
## 2026-12-27 Image uploads wait their turn
- The resizing of an uploaded picture (four copies) now runs in at most 2 image jobs at once; more uploads at the same moment wait, so a small server does not run out of memory.
- Test: `tests/unit/image-slots.test.ts`.

## 2026-12-27: feed and sitemap kept like pages

- `/feed.xml` and the sitemap pages are built once and kept in the page cache (same limit, cleared at every change, built once for many visitors at the same time). Before, every request ran the database queries again.
- Test: `tests/unit/route-cache-text.test.ts`.

## 2026-12-27: image resize jobs limited

- Image uploads run in at most 2 resize jobs at the same time; more wait in line. Before, many uploads at once could use all memory on a small server.
- Test: see the pull request (#472).

## 2026-12-27: post lists without the full text (opt-in)

- `GET /api/v1/content/:type?summary=1` returns the rows with `contentBlocks: []` and does not read the text from the database. The default answer is unchanged, so no screen or theme breaks.
- Test: `tests/integration/post-list-summary.test.ts`.

## 2026-12-27: PostgreSQL search reads an index

- Migration `0015_post_search_index` adds the function `mayo_post_search_doc` and a partial GIN index on it for public, published posts. Search used to build the search vector of every post on each query; it now reads the index. Results and ranking are the same.
- Test: `tests/unit/pg-search-index.test.ts` (pins the migration and the query); the live search check stays in the PostgreSQL suite.

## 2026-12-27: WordPress-format export in parts

- `exportWxrChunks` reads posts 200 at a time (by id) with their terms and comments and yields the file in parts; `GET /tools/export?format=wxr` writes them as they come. `exportWxrXml` joins the same parts. The file content is unchanged.
- Test: `tests/integration/wxr-export.test.ts` (parts equal the whole file, each post once).

## 2026-12-27: JSON export in parts

- `exportJsonChunks` (new `json-exporter.ts`) writes the Mayo JSON export in parts: the small tables, then posts 200 at a time (by id), then the closing braces. `GET /tools/export` writes them as they come. Joined, the parts are the same document as before (password hashes and secret settings still left out).
- Test: `tests/integration/wxr-export.test.ts` (parts parse as one document, each post once, route sends the same posts).

## 2026-12-27: a withdrawn plugin stays off

- When the daily job applies a verified revocation list, the list is now saved (`marketplace_revocations`). `findRevocation(db, slug, version)` reads it.
- `POST /plugins/:slug/toggle` refuses to switch on a plugin covered by a saved revocation (409 `PLUGIN_REVOKED`, with the reason). Built-in plugins are not affected.
- Test: `tests/unit/marketplace-revocations.test.ts`.

## 2026-12-27: an older revocation list is not accepted again

- The saved list now keeps its `issuedAt`. A signed list that is older than the saved one is ignored by the daily check, so an old copy of the catalogue cannot undo a withdrawal.
- Test: `tests/unit/marketplace-revocations.test.ts` (an older valid list leaves the saved one in place).

## 2026-12-27: withdrawn themes

- The signed revocation list can now name a theme (`kind: "theme"`). A withdrawn theme cannot be activated (409 `THEME_REVOKED`), and when it is the live theme the daily check puts the default theme back and leaves an admin notice. A theme entry never switches off a plugin with the same name.
- Test: `tests/unit/marketplace-revocations.test.ts`.

## 2026-12-27: hourly draft limit for plugins

- `ctx.posts.create` now allows 100 drafts per hour per plugin (`services/plugins/plugin-limits.ts`); more fails with a clear message until the hour is over.
- Test: `tests/unit/plugin-hourly-limit.test.ts`.

## 2026-12-27: hourly request limit for plugins

- `ctx.http.fetch` now allows 600 outbound requests per hour per plugin; more fails with a clear message until the hour is over.
- Test: `tests/unit/plugin-hourly-limit.test.ts`.

## 2026-12-27: waiting refunds on the payments screen

- `GET /api/v1/payments/unmatched` lists refunds that wait for a payment this site does not know; `POST /api/v1/payments/unmatched/:paymentIntent/dismiss` removes one and writes a log entry.
- Test: `tests/integration/payment-reconcile-sequences.test.ts`.

## 2026-12-27: `mayo db:rollback`

- `mayo db:rollback` takes a backup, then undoes the newest database update, but only when that update ships a `<name>.down.sql` file next to it. Without one it stops and points to `backup:restore`; nothing is changed.
- Test: `tests/unit/migration-state.test.ts`.

## 2026-12-27: passphrase lock for backup files

- New `services/db/backup-crypto.ts`: `encryptBackupFile` / `decryptBackupFile` lock a file with a passphrase (AES-256-GCM in 1 MiB chunks, key from scrypt). Memory stays at about one chunk. A wrong passphrase is found before anything is written; a changed or cut file is refused and leaves no output file.
- Test: `tests/unit/backup-crypto.test.ts`. Not wired into the backup commands yet (next step: full-site bundle with a manifest).
## 2026-12-27: upgrade test from the previous release

- New test builds a database with every update except the newest, adds data, starts the current build and checks that nothing is lost, nothing is pending and the state is ok. It runs on SQLite, PostgreSQL and MySQL/MariaDB in CI.
- Test: the N-1 upgrade test added in #487.

## 2026-12-27: backup bundle manifest

- New `backup-manifest.ts`: lists every part of a backup bundle with size and sha256 (streamed, small memory) and checks a bundle against it; changed, cut, missing and out-of-folder parts are reported.
- Test: `backup-manifest.test.ts`.

## 2026-12-27: backup bundle file list

- `listBundleFiles` in `backup-manifest.ts` lists the files of media, themes, plugins and config for a bundle: sorted, symbolic links and `node_modules` skipped, missing folders ignored.
- Test: `backup-manifest.test.ts`.

## 2026-12-27: backup bundle commands

- `backup:bundle`, `backup:bundle-check`, `backup:bundle-restore`: database backup + media, themes, plugins and config in one folder with a manifest; optional passphrase lock from `MAYO_BACKUP_PASSPHRASE`. Module `backup-bundle.ts`; test `backup-bundle.test.ts`.

## 2026-12-27: gapless numbers for plugins

- `payments.numberFor(name, key)` (permission `payments:checkout`): a number from the plugin's own sequence; the same key always gets the same number, so a retry loses none. Function `numberFor` in `sequences.ts`, table `mayo_sequence_numbers`; test `payment-number-for.test.ts`.

## 2026-12-27: plugin models: one-step number change

- `ctx.models.adjust(model, id, field, delta, { min })`: the row is locked, read, checked and written in one transaction (`adjustRecordNumber` in `model-service.ts`), so two requests, even from two processes, cannot overwrite each other. Nothing is written below `min` (default 0). Test `model-adjust.test.ts`.

## 2026-12-27: themes: way back to the previous version

- A theme update keeps the replaced copy in `themes/.previous/<slug>` (also in the database store). `POST /api/v1/themes/:slug/rollback` swaps the two (a second call goes forward again); a source theme is built first and nothing changes if that build fails; themes with server code need the super-admin, as for install. Deleting a theme removes its kept copy. Function `rollbackTheme` in `theme-service.ts`; test `theme-update-rollback.test.ts` (pushed alone first).

## 2026-12-27: comments: privilege by permission

- A signed-in user who holds `comments:moderate` (and the super-admin) may comment on posts still in work and skips moderation; before, three role names were hard-coded. Test: `comments-visibility.test.ts`. Pull request 496.

## 2026-12-27: browser test of the setup wizard

- `setup-wizard.e2e.ts` starts an empty site, goes through the wizard in the browser, signs in with the form, publishes a post and opens it as a visitor (closes the e2e point of setup wizard task #6). Pull request: see the branch.

## 2026-12-27: sample content for a theme (first part)

- `services/themes/sample-content.ts`: a theme may carry `sample-content.json`; the service shows what would be added, adds it once (existing addresses are never touched) and removes only items not edited since. No screen or route yet.

## 2026-12-27: sample content for a theme (routes)

- `GET/POST/DELETE /api/v1/themes/:slug/sample-content` (permission `settings:manage`) on top of the service: preview, add, remove. The file is read from the installed theme folder (size cap, regular file only). Both writes are in the audit log. OpenAPI, access matrix and audit words updated; `tests/integration/theme-sample-content-routes.test.ts`. Open: admin button, mayo-premium export. Checked by CI only.

## 2026-12-27: sample content button on the Themes page

- A button per installed theme shows what adding the sample content does, asks, then adds it; if it was added already it asks and removes only what is unedited. Uses the routes above. Source test in `tests/unit/admin-theme-sample-content.test.ts`. PR #500 (CI decides).
## 2026-12-27: "What are you building?" in setup (service)

- `services/installer/site-kinds.ts`: five kinds (blog, business, shop, portfolio, course), each with a suggested theme, plugins and starter pages; unavailable themes/plugins are left out. Only suggestions, nothing is installed. No route or screen yet. Checked by CI only.
## 2026-12-27: "What are you building?" in setup (route)

- `GET /api/v1/setup/site-kinds` (behind the setup code) lists the five kinds with their suggestions. Read-only. Test in `tests/integration/setup-api.test.ts`. Screen and apply step still to do. CI decides.

## 2026-12-27: "What are you building?" after sign-in (list)

- `GET /api/v1/tools/site-kind-plan` (settings:manage): the kind saved at setup, its plan, and one suggestion per theme, plugin and page, marked done when the site has it. Lists only. Unit tests in `tests/unit/site-kinds.test.ts`. Admin card and apply step still to do.

## 2026-12-27: "What are you building?" dashboard card

- The dashboard shows "Suggested for your site" when a kind was saved and something is still open: one line per suggestion, done lines struck through, open lines open the Themes, Plugins or Pages screen where the owner decides. The card installs nothing. Source test in `tests/unit/admin-site-kind-card.test.ts`. Apply with sample content (#49) still to do. CI decides.

## 2026-12-27: sample content from the dashboard card

- On the "Suggested for your site" card, a done theme line has "Add sample content": it reads the preview, asks the owner, and only then adds the sample drafts. Source test in `tests/unit/admin-site-kind-card.test.ts`.

## 2026-12-27: forms and links in page views

- A `view` replaces the `html` and `forms` of a plugin page, so plan, course and lesson views could not show a button that needs a field. `plan-list` and `course` now take `forms` like `lesson`; field `options` may be plain texts as in `forms`; a lesson can have a picture; a note can have a `link` (for example "Sign in"); account rows hold up to 2000 characters. Documented in `docs/extension-api.md`.
- Verified by: `tests/integration/plugin-views.test.ts` (forms, options, picture, a note link and a refused `javascript:` link), build, typecheck and lint locally. Full suite: CI.

## 2026-12-27: database connection settings

- `DATABASE_POOL_MAX`, `DATABASE_CONNECT_TIMEOUT_MS`, `DATABASE_STATEMENT_TIMEOUT_MS` (PostgreSQL) and `DATABASE_SSL` are read in `db/pool-settings.ts` and used by the PostgreSQL and MySQL pools. Defaults are unchanged; bad values stop start-up with a message that names only the setting. Test: `tests/unit/db-pool-settings.test.ts`.

## 2026-12-27: database check on the site health screen

- `GET /api/v1/tools/site-health` now has a `database` check: ok with the answer time, warn above 500 ms, fail when the database does not answer. It names `DATABASE_URL` only, never its value. Unit test in `site-health.test.ts`. Not run on the server; CI checks it.

## 2026-12-27: slow query log

- `DATABASE_LOG_SLOW_MS` (0 = off) logs each PostgreSQL or MySQL query that takes at least that long: the time and the SQL shape (literals removed, bound values never read), from `db/slow-query-log.ts`. Test: `tests/unit/db-slow-query-log.test.ts`. SQLite is not covered (in-process, no network).

## 2026-12-27: db:switch --dry-run

- `mayo db:switch ... --dry-run` reaches the target, counts the rows that would be copied and says whether the target already has data. It writes nothing (no migrations, no new SQLite file, no `.env` change) and errors never repeat the address. Code: `planSwitch` in `services/db/db-switch.ts`. Test: `tests/integration/db-switch.test.ts` (PostgreSQL and MySQL jobs).

## 2026-12-27: db:seed and make:seed

- `mayo make:seed <name>` writes `seeders/<timestamp>_<name>.sql`; `mayo db:seed [name] [--force]` runs the site's seeders in file order, each in one transaction (SQLite, PostgreSQL, MySQL), names the file that failed, and is refused when `NODE_ENV=production` (shell or `.env`) unless `--force`. Not recorded: a seeder may run again. Code in `services/db/site-seeders.ts`; test `tests/integration/db-seed.test.ts`.

## 2026-12-27: database diagnostics

- `GET /api/v1/tools/database` (needs `settings:manage`) returns engine, version, the time of one `SELECT 1`, pool and slow-query settings, and row counts of five tables. It never returns the connection address or any row content. Code: `services/db/db-diagnostics.ts`. Test: `tests/integration/db-diagnostics.test.ts`.

- The Tools screen now shows a Database card (engine, answer time, connection settings, row counts) from that route. Code: `admin/components/DatabaseDiagnosticsCard.tsx`. Test: `tests/unit/admin-db-diagnostics-card.test.tsx`.

## 2026-12-27: plugin uninstall policy

- A plugin's `plugin.json` can set `uninstall`: `ask` (default: the admin chooses, as before), `keep` (data stays even with `?deleteData=true`) or `drop` (data is removed on delete). `GET /plugins` shows `uninstallPolicy`; the delete dialog skips the data question for `keep` and `drop`. Code: `routes/plugins.ts`, `PluginsView.tsx`. Test: `tests/integration/plugin-uninstall-policy.test.ts`.

## 2026-12-27: plugin health record

- Failures of a plugin (stopped or no answer) are now also stored in `site_settings` (`plugin_health`: count, time of the last failure, newest 20 crashes), so they survive a restart. `GET /plugins` shows `failureCount` (the larger of memory and stored), `lastFailureAt` and `crashes`. Code: `services/plugins/plugin-health.ts`. Test: `tests/unit/plugin-health.test.ts`.

## 2026-12-27: plugin diagnostics screen

- Plugins screen: a "Diagnostics" button (custom plugins) opens a dialog with failures, last failure time, host-call statistics (total, last minute, stopped by the limit, per method) and the newest log lines, read from `GET /plugins/:slug/diagnostics`. Code: `admin/components/PluginDiagnosticsDialog.tsx`, `PluginsView.tsx`. Test: `tests/unit/admin-plugin-diagnostics.test.tsx`.

## 2026-12-27: plugin secrets stored sealed

- Secrets a plugin keeps (`plugin_secret:<slug>:<name>`) are now sealed with AES-256-GCM (`enc1:` + box, purpose bound to plugin and name) when `MAYO_SECRET_KEY` is set; without the key they stay as before, and a plain old value still reads. `mayo secrets:rotate` re-seals them and seals plain ones. Code: `plugin-loader.ts` (`sealPluginSecret`, `openPluginSecret`), `services/ai/secret-rotation.ts`. Test: `tests/unit/plugin-secret-sealing.test.ts`.

## 2026-12-27: sample content tags, blocks shape, author archives

- Theme sample content with tag terms now imports: `tag` and `post_tag` in
  `sample-content.json` both store under the `post_tag` taxonomy, and post
  references accept either spelling. Imported posts store their content as a
  blocks array (the shape the editor and theme API use), and reading stored
  content also accepts rows written as a whole document object.
- `/author/<username>` resolves to an author archive (published blog posts,
  paged like other archives) with template lookup `author-<username>` →
  `author` → `archive`; unknown usernames answer 404.
- Tests: `tests/unit/sample-content.test.ts`,
  `tests/integration/route-resolver.test.ts`.

## 2026-12-27: startup environment warning, term list paging

- Starting with a public `SITE_URL` while `NODE_ENV` is not `production`
  now logs a clear warning naming the fix. Test:
  `tests/unit/node-env-warning.test.ts`.
- `GET /api/v1/taxonomies/:taxonomy/terms` pages with `?page`/`?limit`
  (default 100, at most 500) and reports `meta.pagination`
  (total/page/limit/totalPages). Test:
  `tests/integration/term-management.test.ts`.

## 2026-12-27: comment filter validation, form submissions paging

- `GET /api/v1/comments?status=<unknown>` answers 400 instead of an empty
  200. Test: `tests/integration/comments-visibility.test.ts`.
- `GET /api/v1/forms/:id/submissions` pages with `?page`/`?limit`
  (default 100, at most 500) and reports `meta.pagination`; the CSV export
  still carries every submission. Test:
  `tests/integration/forms-and-invites.test.ts`.

## 2026-12-27: list paging and status-filter validation batch

- Paged with `?page`/`?limit` (default 100, at most 500) and
  `meta.pagination` (total/page/limit/totalPages), following the term and
  form-submissions pattern: post revisions
  (`GET /api/v1/content/:postType/:id/revisions`), redirects
  (`GET /api/v1/redirects`; the CSV export still carries every redirect),
  webhooks (`GET /api/v1/webhooks`) and model change history
  (`GET /api/v1/schema/models/:slug/changes`). The services keep an
  unbounded default for internal callers; the admin revision, redirect and
  webhook screens ask for `?limit=500`. `sendOk` gained an optional
  extra-meta argument for the redirects envelope.
- Unknown status filters now answer 400 `VALIDATION_ERROR` instead of an
  empty or unfiltered 200: AI proposals, payment orders (in
  `listOrders`, so no caller can silently list every order), background
  jobs, and the content list (checked after the non-published auth check,
  so an anonymous non-published request still answers 403 first).
- Tests: `revision-retention`, `ai-proposals`, `redirects`, `webhooks`,
  `payments`, `background-jobs`, `content-bulk` and `model-builder`
  integration tests extended with paging/400 assertions.

## 2026-12-27: selective cache invalidation step 1, compiled-theme safety, backup memory test

- **Selective invalidation (task 218, step 1).** `RouteCache.invalidatePaths(paths)` drops
  only the copies of the given paths: `?page=` and `#consent=` suffixes, trailing slash,
  one locale-prefix segment and percent-encoding are normalised away; literal `xml:` keys
  match exactly and an `xml:` key ending in `:` matches by prefix (`xml:sitemap:`). It
  still bumps the shared version like `invalidateAll` (which now returns the dropped
  count), so other servers drop everything — the version carries no paths. Wired only
  where it is safe: comments (create/moderate/delete drop the post's paths only when the
  approved state actually changes; no drop when neither side is approved) and redirects
  (create/patch/delete drop old and new source paths; CSV import collects created paths
  and falls back to `invalidateAll` past 50). Published-post mutations still invalidate
  everything, pending the owner's decision on widget staleness. Tests:
  `tests/unit/route-cache-invalidate-paths.test.ts` (incl. measured: 6 of 200 entries
  dropped for one comment) and an X-Cache HIT-retained assertion in
  `tests/integration/comments-visibility.test.ts`.
- **Compiled-theme safety (task 31).** Two gaps fixed. (1) Rollback restored the kept
  copy with no scan or trust check: a blocked compiled version nobody had confirmed
  could be served at once (if active) or activated later under the current version's
  trust. `rollbackTheme` now scans the kept copy first (blocked non-compiled: refused;
  revoked: refused; blocked compiled: needs the trust recorded for that copy or a fresh
  super-admin `confirmRisk`, audited as `theme.risk_confirmed` with `via: 'rollback'`).
  Trust is recorded per version (`theme_trusted_prev:<slug>` as `<trust>:<version>`) and
  swaps with the files, so rolling back to a version confirmed when installed needs no
  new confirmation, while a hand-planted copy inherits none. (2) Download/delete were
  super-admin-only for `astro` but not `astro-ssr`; both types are covered now. New
  `tests/integration/theme-compiled-permissions.test.ts` (admin upload refused even with
  the correct `confirmSha256`, planted blocked activation 403/409/200 + audit row, admin
  rollback/download/delete 403, warning-only upload without confirmation, template theme
  still admin-manageable), regression tests in `theme-compiled-trust.test.ts`, and
  `NO_FS_ACCESS` / `NO_PROCESS_MUTATION` / warning-only cases in
  `tests/unit/security-scanner-astro-ssr.test.ts`.
- **Backup memory (task 26).** `tests/unit/backup-bundle-memory.test.ts`: a sparse
  128 MiB file with markers at start/middle/end streams through plain and encrypted
  create/check/restore with sampled-RSS and maxrss growth asserted under 64 MiB, markers
  verified by positioned reads. Measurement runs in a fresh `node --expose-gc` child
  against the built code after a tiny encrypted warm-up and one unmeasured full pass:
  in the Vitest worker the encrypted-create phase alone grew sampled RSS 78-81 MiB from
  chunk-buffer churn (lazy GC), and a first pass in a fresh process grew it 45-106 MiB
  from allocator/scrypt arenas, so neither is a stable signal at this budget; the
  steady-state pass measured +26-41 MiB sampled and +0-1.4 MiB maxrss. File size and
  budget unchanged. The test refuses to run against a stale `dist` (build first).
- Verified locally: `npm run build`, `npm run typecheck`, `npm run lint` (0 errors;
  74 pre-existing warnings, none in changed files), the targeted unit/integration files
  above (61 tests) plus neighbouring cache/theme/backup/comment suites (41 passed,
  10 skipped). Full suite not run locally; CI to confirm.

## 2026-12-28: hierarchy and reference integrity (task 61 leftovers, no migration)

- Terms: listing an unknown taxonomy is 404 `TAXONOMY_NOT_FOUND` (was an
  empty 200); creating a term under a missing/foreign-taxonomy parent is
  422 `PARENT_INVALID`, and a parent in a flat taxonomy is 422
  `NOT_HIERARCHICAL` (was silently dropped). Merging a term into its own
  child, or deleting with `?reassignTo=` that child, now re-parents the
  child to the source's parent instead of leaving `parent_id` pointing at
  the deleted term (`mergeTerms`).
- Posts/pages: create and update check references before writing — a
  missing or other-post-type `parentId` is 422 `PARENT_INVALID`, moving a
  page under its own descendant is 422 `PARENT_CYCLE` (self-parent stays
  400), an unknown `termIds` entry is 422 `TERM_INVALID` and an unknown
  `featuredImageId` is 422 `FEATURED_IMAGE_INVALID` (both were 500 FK
  failures; a refused update keeps the post's existing terms). Deleting a
  page (single and bulk) moves its children up to its parent.
- Test: `tests/integration/hierarchy-integrity.test.ts` (12 tests, all
  failed before, pass after); term-management, content-bulk,
  post-featured-image, schema-content and inkastra-parity suites pass.
  Build, lint (0 errors, 74 pre-existing warnings) and typecheck clean.
- Still open in task 61: `posts.parent_id` FK + `menu_order`/drag reorder
  and the taxonomy UI — both need a migration or browser work, so they
  were left for their own batch. WP-v2 parent writes were not changed.

## 2026-12-28: broken-link check finished (admin screen + report hardening)

- Tools now has a "Broken links" card (`admin/components/BrokenLinksCard.tsx`):
  last report, check now, outside and inside broken links with the pages they
  are on, and replace-everywhere with a page preview before applying.
- The weekly report also carries broken inside links (the existing internal
  checker), the total outside addresses, and a rotating start offset so capped
  runs eventually reach every address. Old/malformed stored reports read safely.
- Private, loopback, localhost and `.local` addresses (including redirect
  targets) are never handed to the probe; credentials are stripped from checked
  and stored addresses; 408/425/429/5xx read as temporary, not broken; redirect
  loops are named as loops.
- Replace matches the reported address against stored spellings (trailing
  slash/fragment differences), refuses unsafe targets (`//host`, credentials,
  other schemes, same address), is audited (`content.links_replaced`, counts
  only), and a check is not queued twice while one is due or running (a future
  weekly job does not block a manual run).
- Tests: `tests/unit/link-checker.test.ts` (16), `tests/unit/admin-broken-links-card.test.tsx`
  (2), `tests/integration/rights-review.test.ts` (6) pass; build, lint
  (0 errors, 74 pre-existing warnings) and typecheck pass. The admin card was
  not clicked through in a browser.

## 2026-12-28: Jobs v2 slice — timeouts, stats, cancel, drain options (tasks 160/161/163, partly)

- Per-type run limits: `setJobTimeout(type, ms | null)`; past the limit the
  job fails with `JOB_TIMEOUT` in `lastError` and `code: 'JOB_TIMEOUT'` on
  the `job_failed` hook. Handlers now receive a third argument
  `{ jobId, type, attempt, signal }`; the signal aborts at the limit and a
  late-finishing abandoned handler cannot overwrite the outcome.
- `enqueueJob` validates before storing: type shape/length, parseable
  `runAt`, whole `maxAttempts` 1-25, JSON-serialisable payload up to
  256 KiB (`JobValidationError`, code `JOB_INVALID`).
- `getJobStats` (whole-queue counts by status/type, oldest pending/running
  age) behind `GET /api/v1/tools/jobs/stats`; the admin Jobs card now reads
  it instead of counting the capped list, shows Running and the oldest
  waiting age.
- `POST /api/v1/tools/jobs/:id/cancel` (pending/failed only; running and
  finished jobs answer 409) and
  `POST /api/v1/tools/jobs/purge-completed?olderThanDays=1..365`.
  `pruneCompletedJobs` returns the removed count.
- `drainJobQueue(db, max, { concurrency, types })` and
  `processNextJob(db, now, { types })`: bounded concurrency (max 8, default
  1, worker unchanged) and type-filtered draining.
- Tests: `tests/integration/jobs-v2.test.ts` (9 tests, failed first);
  background-jobs, plugin-jobs, scheduler-job-chain and access-matrix
  suites pass with it (31 tests). Build, lint (0 errors) and typecheck
  clean. OpenAPI regenerated; access matrix gained the 3 new routes.
- Still open for 160-163: uniqueKey dedupe, priority and named queues
  (need a `background_jobs` migration on all three engines), scheduler
  registry with site-timezone cron (162), and a fuller jobs monitoring
  page. No migration was added in this batch on purpose.

## 2026-12-28: media upload safety (task 29, SEC-009/010/020, partly)

- GIF and WebP originals are re-encoded with every frame (`animated: true` in
  `withoutMetadata`), so GIF comment extensions and bytes appended after the image no
  longer reach the public original; animation is kept. Before, GIF originals were
  stored byte-for-byte and animated WebP originals lost their frames.
- PDF refusal widened: `/XFA`, `/SubmitForm`, `/ImportData`, `/GoToR`, `/GoToE`,
  `/Rendition`, `/EmbeddedFiles`, `/Sound`, `/Movie` join the active-content keys, and
  a PDF with data after the last `%%EOF` (or no end marker) is refused. Ordinary
  `/AcroForm` and `/URI` links still pass. Keys hidden inside compressed object
  streams are still not seen (no PDF parser; unchanged).
- SVG uploads are refused with a clear reason ("SVG files are not accepted: an SVG
  can carry script") instead of the generic unsupported-format message.
- Image/PDF names with a risky inner extension (`shell.php.png`) are refused, as
  audio names already were.
- `/uploads` serving (`upload-headers.ts`): `nosniff` on every upload, a
  `default-src 'none'; sandbox` CSP on images, PDFs `Content-Disposition: inline`
  (no forced download and no sandbox CSP, which would break the browser PDF viewer;
  that choice stays with the owner). S3-hosted uploads still depend on the provider
  for these headers.
- Docs (`basics/security.mdx`): new Uploads section (accepted types, metadata
  stripping, ID3/M4A tags are kept, PDF rules, serving headers); SEC-020 notes that
  the TOTP secret is unencrypted when `MAYO_SECRET_KEY` is missing and that passkey
  attestation statements are not verified.
- Tests: `tests/unit/media-safety-phase2.test.ts` (12, written first and seen failing)
  and `tests/integration/media-safety-phase2.test.ts` (5: GIF comment/trailing payload
  removed with animation kept, animated WebP frames kept, SVG refusal, PDF trailing
  refusal + inline/nosniff serving, risky inner extension). Targeted media suites
  (8 files, 40 tests) pass; build, lint (0 errors) and typecheck pass locally.
  Browser and PC checks not run. Left: 219 build file-system limit
  (CI/PC), 220 override warning/CPU limits (design; storage/call quotas in a separate
  batch), SEC-006 app-password expiry and SEC-011 webhook-secret encryption
  (migrations), SEC-015 idle timeout/`__Host-` cookie (upgrade plan).

## 2026-12-28: sitemap v2 archives/hreflang, Atom/JSON and archive feeds (task 117 slice)

- `/sitemap.xml` now also lists category, tag and author archives that hold
  at least one public published post (members/password/draft-only archives,
  suspended and post-less authors stay out), with the newest change as
  `lastmod` for home and archives. Home and archives count towards the
  per-file size limit; the ordered list (home, archives, posts) is sliced
  per file so no address moves between files.
- Translated posts carry `xhtml:link` hreflang alternates for every public
  translation plus `x-default` (members/password translations excluded).
- Feeds: `/feed.atom` and `/feed.json` join `/feed.xml`, and each category,
  tag and author has its own feed in all three formats
  (`/category/<slug>/feed.xml`, `/tag/<slug>/feed.atom`,
  `/author/<username>/feed.json`, …). Items carry author and categories;
  unknown term/author feeds answer 404, an empty archive is an empty feed.
  MayoHead and the default theme advertise all three site feeds, and
  redirects can no longer shadow the new feed addresses.
- Still open in task 117: a per-model (post type) sitemap flag — that needs
  a settings/schema decision. `security.txt` already existed.
- Tests: new `tests/integration/sitemap-feeds-v2.test.ts` (11 tests, all
  failed before the change); sitemap/feed/post-password/protected-access/
  redirects/seo/locale suites pass (46 tests). Build ok, lint 0 errors
  (74 pre-existing warnings), typecheck 0 errors.

## 2026-12-27: deeply nested content no longer overflows the stack

- `validateContentBlocks` measured size with `JSON.stringify` before its depth
  check, so a document nested ~20,000 levels threw `RangeError` instead of
  being rejected. New `services/shared/json-size.ts` (`checkJsonSize`) measures
  serialized chars/bytes iteratively with explicit stack, a 100-level JSON
  depth cap, and circular/unsupported refusal; the 1.5 MB block cap, the
  32-level block-tree cap, and `tooLarge` semantics are unchanged.
- Same pattern fixed in neighbouring validators/sanitizers and stored-block
  walks: design `project` checks (block validator and `PUT /design/templates`),
  custom-field `json`/`repeater` values, design CSS `@media` nesting (capped
  at 32), TipTap HTML rendering/plain-text (depth-capped/iterative),
  WordPress editable-HTML conversion (too-deep blocks keep the placeholder),
  search text extraction, link collection/replacement, revision block diff,
  and the accessibility audit walk (including its table-header check).
- Verified fail-first (each new deep-nesting test failed with `RangeError`
  before the fix), then targeted unit tests, design/WP/revision integration
  tests, `npm run build`, `npm run lint` (0 errors) and `npm run typecheck`.

## 2026-12-27: WP users paging, AI audit filter validation, list caps

- `GET /wp-json/wp/v2/users` pages with `?per_page`/`?page` (default and at
  most 100) and `X-WP-Total`/`X-WP-TotalPages` headers, in both the
  users:manage branch and the public published-author branch; the public
  branch counts (`count(distinct …)`) and pages in SQL instead of loading
  every author id. Test: `tests/integration/wp-v2-api.test.ts`.
- `GET /api/v1/ai/audit?outcome=<unknown>` or `?via=<unknown>` answers 400
  instead of an empty 200. Test: `tests/integration/ai-proposals.test.ts`.
- Filesystem lists cap at the newest 500: `GET /api/v1/tools/backups`,
  theme file backups (`GET /api/v1/themes/:slug/files/backups`) and update
  snapshots in `GET /api/v1/tools/updates`. Tests:
  `tests/integration/db-backup-restore.test.ts`,
  `tests/integration/theme-file-editor.test.ts`.
- Same newest-500 cap on the other unbounded lists found in `routes/*.ts`:
  application passwords (`/api/v1/auth/app-passwords` and
  `/wp/v2/users/me/application-passwords`) and passkeys
  (`/api/v1/auth/passkeys`). (Redirects and post revisions, originally
  capped here, are paged by the merged list-paging change instead.)
  Test: `tests/integration/wp-v2-api.test.ts`.
  Left alone as config/tree/picker
  or already bounded: menus, taxonomies, models (incl. model changes),
  plugins, themes, roles, webhooks, no-code routes, AI tools, marketplace
  catalog, media folders, translations, sessions (capped at 20 per user).

## 2026-12-28: webhooks v2 — rotation, redelivery, sealed secrets, auto-disable

- Task 145/146 slice (partly): unknown webhook events are
  refused (`INVALID_WEBHOOK_EVENT`) and duplicates de-duplicated; receiver
  URLs with a user name/password or `#fragment` are refused.
- Signing secrets are stored sealed (`enc1:` AES-GCM bound to the webhook)
  when `MAYO_SECRET_KEY` is set, legacy plain rows still deliver, and
  `mayo secrets:rotate` re-seals webhook secrets (a plain one is sealed).
  `POST /webhooks/:id/rotate-secret` sets a new secret (shown once, old one
  stops at once); admin "New secret" button.
- `POST /webhooks/:id/deliveries/:deliveryId/redeliver` queues a fresh copy
  (202), and while the webhook is turned off answers 409
  `WEBHOOK_DISABLED` with a clear message and queues nothing; delivery log pages (`?page`/`?limit`, `meta.pagination`), filters
  by `?status` (unknown status 400), 404s an unknown webhook, and shows the
  sent payload with secret-looking values redacted (admin "Send again" +
  payload view). Both new actions are in the audit log with plain words.
- Queued deliveries are skipped (logged, not retried) while a webhook is
  turned off, except an explicit test; a webhook turns itself off after 5
  deliveries in a row use up all 6 attempts (a success in between resets).
- Tests: 8 new cases in `tests/integration/webhooks.test.ts` (failed before,
  pass after; 13/13), audit-actions-table, secret-rotation,
  webhook-retry-policy, access-matrix (2 new routes, deny/deny/deny),
  export-secrets, outbound-callers, plugin-secret-sealing. Build, lint
  (0 errors, 74 pre-existing warnings), typecheck pass. OpenAPI regenerated.
- Left in 145/146: more event types (needs hooks that fire them), delivery
  log in admin does not page yet (API does).

## 2026-12-28: admin command palette and global search (task 55)

- Ctrl/Cmd+K (or the Search button in the top bar) opens a command palette:
  a combobox with Screens, Content, Users and Media groups, at most 8 per
  group, fully keyboard operable (arrows, Home/End, Page keys, Enter,
  Escape, Tab stays inside, focus returns on close). Typing "new page" and
  pressing Enter opens the new page editor. Inside the block editor Ctrl+K
  still adds a link, and the palette does not open over another dialog.
  Code: `admin/command-palette.ts`, `admin/components/CommandPalette.tsx`,
  wired in `AdminLayout.tsx`.
- `GET /api/v1/search/admin?q=` searches Content, Users and Media for the
  signed-in user, filtered on the server: Users only with `users:manage`
  (a contributor's answer has no Users group at all), Content follows who
  may read a post (editors everything except the trash, authors and
  contributors published plus their own), Media follows the media list
  (`posts:read`). The word is capped at 100 characters, `%` and `_` match
  literally, and the answer is `private, no-store`. Code:
  `services/content/admin-search.ts`, `routes/search.ts`; OpenAPI
  regenerated and the access matrix gained the new route
  (`deny,allow,allow`; the groups themselves are filtered per user). Search replies are newest-answer-wins (debounce, abort and
  a sequence gate), so a slow earlier answer never replaces a newer one.
- Palette links to a user or media file land on the filtered list
  (`/admin/users?search=…`, `/admin/media?search=…`); admin navigation now
  keeps the query string while screens still match on the pathname.
- Tests: `tests/unit/admin-command-palette.test.tsx` (13) and
  `tests/integration/admin-search.test.ts` (9), written first and seen
  failing (missing module, 404) before the implementation. Also checked:
  all `admin-*` unit tests (125 with the two new files), build, lint
  (0 errors) and typecheck. The Search button's accessible name includes
  its visible "Search Ctrl K" text (axe label-content-name-mismatch,
  caught by the admin accessibility e2e). Palette focus/overlay not
  live-tested; plugin command registration remains a follow-up.

## 2026-12-28: media library v2 — usage, duplicates, replace, quota, media:read (tasks 63/64/66)

No migration: title/caption/description and the sha256 checksum live in
`variants_json`, like the decorative flag.

- `media:read` permission (seeded for super-admin/admin/editor/author/
  contributor, added to older sites on first media request); browsing the
  library accepts `media:read` or the old `posts:read` alias
  (`requireAnyPermission`). Roles screen and permissions reference updated;
  OpenAPI generator now reads `requireAnyPermission([...])`.
- `GET /api/v1/media/:id/usage` lists referrers; list gains `unused=1`,
  `duplicate=1` and `sort=newest|oldest|name|size`, and unknown
  sort/type/date/boolean values answer 400. Search also matches
  caption/title and treats `%`/`_` literally.
- Uploads store a sha256 checksum; an identical later upload reports
  `duplicateOf`. Stats add `unused`, `duplicateCopies`, `quotaBytes`,
  `remainingBytes`.
- `PATCH /api/v1/media/:id` accepts title/caption/description (empty clears
  to null); admin shows a caption field, an "Only unused files" filter and a
  duplicate note.
- `POST /api/v1/media/:id/replace` swaps the file through the full upload
  pipeline, keeping id, folder, alt text and words; a refused replacement
  leaves the old file untouched.
- Quota: `media_quota_mb` site setting caps the library; uploads/replace
  over it answer 413 `MEDIA_QUOTA_EXCEEDED` (replace counts net). No
  Settings UI for it yet.
- Bulk delete returns per-file `results` (kept files carry `MEDIA_IN_USE`
  referrers or `MEDIA_NOT_FOUND`) beside the old `deleted` count.
- Tests: new `tests/integration/media-library-v2.test.ts` (8 tests, all
  failed before, pass after). Related: media editing/folders/audio/resize,
  s3 urls, access matrix, roles, openapi drift, permissions reference,
  admin media units — 60 passed. Build, typecheck pass; lint 0 errors
  (74 pre-existing warnings).
- Still open in 63/64/66: media trash + purge, `media_usage` table/backfill
  (scan-based usage instead), upload queue UI (progress/retry/cancel),
  quota Settings field, editor pre-publish missing-alt list. Files uploaded
  before this change have no checksum, so duplicates among them are not
  flagged until replaced/re-uploaded.

## 2026-12-28: broken-link report keeps earlier findings (task 68 follow-up)

- A capped link-check run no longer drops broken links found by earlier
  runs: findings stay in the report (with the current list of pages linking
  to them) until the address is checked again or leaves the content, so
  rotation past the per-run cap cannot make old broken links disappear.
- A temporary error (rate limit, server error, network failure) on recheck
  no longer downgrades a link already known to be broken or blocked; the
  last definite verdict stands, with a note that the latest check hit a
  temporary error. A link that answers again, or is removed from content,
  leaves the report as before. Retained entries are normalised and
  de-duplicated the same way checked addresses are, and the stored-report
  reader now allows well over one run's worth of retained findings.
- The Tools broken-links card says earlier findings stay listed until
  rechecked when a run is capped.
- Tests: 4 new cases in `tests/unit/link-checker.test.ts` (rotation
  retention with refreshed page titles, temporary-error recheck, removal
  from content, no resurrection/duplication; the first two failed before
  the change). Targeted link-checker + admin card 22 pass; neighbours
  rights-review, mcp-analysis, background-jobs, tools-export-text and
  admin-input-labels-a11y 25 pass. Build ok, lint 0 errors (74
  pre-existing warnings), typecheck clean, OpenAPI regen no diff.
  Admin card browser click-through not tested.

## 2026-12-28: model API hardening and field catalogue gaps (tasks 140/141/150/151/152, partly)

- List filters gained `in`, `nin`, `null`, `between` and `contains`
  (many-to-many: `eq`/`in`/`nin`/`null`), at most 10 filters and 100 values
  per list; `%`/`_` in `like`/`contains`/`search` are now literal
  (`ESCAPE '!'`, all three engines). `?fields=name,price` returns a sparse
  fieldset (`id` plus the named fields; unknown name is a 400) on list and
  single reads.
- Model list/single reads send a strong `ETag`; `If-None-Match` answers 304.
  `PATCH`/`PUT`/`DELETE` honour `If-Match`: a stale tag answers 412
  `PRECONDITION_FAILED` and writes nothing (checked against the record as
  read at the start of the request).
- `POST /api/v1/models/:model/batch`: 1–100 create/update/delete operations,
  each permission-checked on its own and reported in `data.results` as
  `{ ok, data }` / `{ ok: false, error }`; one failure does not stop the rest.
  Access-matrix fixture and OpenAPI regenerated for the new route.
- New field types `date` (real calendar date, `YYYY-MM-DD`) and
  `multiselect` (up to 50 of `options`, duplicates dropped, stored as JSON,
  read back as an array; not filterable/sortable, not usable in computed
  expressions). Fields may carry `default` (scalar fields only, validated
  against the field when the model is saved; applied when a new record leaves
  the field out and satisfies `required`), `help` text (shown in the admin
  record form) and `index: true` (plain non-unique index created, dropped and
  renamed with the field/model on SQLite, PostgreSQL and MySQL; refused with
  `unique` and on json/richtext/multiselect/relation/computed fields).
  Admin model editor and record form know the new types and the Indexed box.
- No core migration and no new dependency: model definitions are JSON and
  model tables are runtime DDL. Docs: extension-api.md §3.1,
  developer-guide.md §4, site docs models/content-and-models.
- Tests: new `tests/integration/model-api-hardening.test.ts` (7, failed
  before: unknown field types/keys), index-plan and definition-validation
  cases in `tests/unit/model-ddl.test.ts`; targeted model suites pass
  (builder, computed/publish, plugin-models, owner-only, access-matrix,
  make-model, expression, reference-docs), build, lint (0 errors, 74
  pre-existing warnings) and typecheck pass. PostgreSQL/MySQL not run
  locally (DDL plans unit-checked for all three dialects).
- Still open from these tasks: 140 shared list contract on the other list
  endpoints + cursor/Link headers + 422 details; 141 Idempotency-Key (needs
  a table) and ETags on posts/settings; 150 repeater, option labels and
  per-field access; 151 per-relation `onDelete`, include depth, SQLi fuzz in
  CI; 149 plan/rollback endpoints.
- Review fixes: an indexed text field is capped at 255 characters on MySQL
  like a unique one (field error, not a database error or truncation), and
  making a field unique or indexed while it holds longer values is refused
  before any DDL runs; a single-record `ETag` identifies the full record
  version whatever `fields=`/`include=` shaped the body, so it passes
  `If-Match`. Docs now say `If-Match` is best-effort (not atomic), batch
  operations are not transactional, and the 10-filter cap is a contract
  limit (also in the changelog).

## 2026-12-28: developer routes v2 and the unified route table (tasks 147/148, partly)

- `routes.ts` entries gain optional `name` (unique; duplicates refuse to load),
  `group` (literal prefix), `where` (param patterns; a value outside its
  pattern falls through to the next route), `validate` (field specs for
  body/query/params with coercion, unknown fields dropped, 422 with
  `details`; or any zod-like `safeParse` schema), and `cache` (seconds a
  shared cache may keep an anonymous GET answer). `defineRoutes()` and
  `HttpError` are exported from `mayocms`.
- Built-in middleware gains `permission:<permission>` and
  `rateLimit:<n>[/s|/m|/h]` (per route). Controllers gain `ctx.header`,
  `ctx.cookie`, `ctx.back` (same-site Referer only), `ctx.notFound`,
  `ctx.httpError`, `ctx.file` (site folder only) and `ctx.stream`; thrown
  `HttpError`s answer with the standard error envelope.
- Unified route table (`services/routes/route-table.ts`): core mounts,
  developer, no-code and plugin pages in serving order with
  `shadowedBy`/`overlaps`, served at `GET /api/v1/routes/table`
  (`settings:manage`; OpenAPI and access matrix updated). A plugin page
  cannot claim a developer route's shape, a developer route cannot shadow a
  plugin page, and saving a no-code route over a plugin page is a 409.
- Reserved paths now cover every core mount (`/healthz`, `/readyz`,
  `/metrics`, `/admin-assets`, `/.well-known`, `/csp-report`, favicons,
  paged sitemaps, `/feed.atom`/`/feed.json` and archive feeds),
  guarded by a contract test over `CORE_ROUTES`.
- Tests: `tests/integration/site-routes-v2.test.ts` (12),
  `tests/unit/route-table.test.ts` (4); targeted run with site-routes,
  no-code-routes, no-code-routes-plugins, plugin-pages, redirects,
  sitemap-feeds-v2, access-matrix, reference-docs, plugin-route-auth and
  route-resolver: 98 passed. Build, lint (0 errors) and typecheck pass;
  OpenAPI regenerated with no diff.
- Review fixes: `where` is checked before guards and middleware, so a
  mismatch falls through without running auth or spending rate-limit quota;
  reserved paths are the prefix mounts plus the exact core addresses only
  (`/.well-known/security.txt`, `/healthz`, …), so a site can still answer
  `/.well-known/assetlinks.json` and friends itself; `ctx.file` follows
  symlinks when checking containment and stream errors destroy the response
  instead of crashing.
- Still open in 147/148: `mayo routes:list` CLI (reads the same service;
  left for a follow-up),
  middleware-order snapshot test, and theme paths (`/login`, `/search`, …)
  are still allowed for developer/no-code routes.
## 2026-12-28: media replace keeps existing addresses (task 63 follow-up)

- `POST /api/v1/media/:id/replace` wrote the new file under a fresh id and
  deleted the old files, so every address already embedded in content
  (`/uploads/…/<id>.webp` and its variants) answered 404 after a replace, and
  embeds made after the replace named the fresh id, so usage lookup and the
  delete guard missed them.
- The replacement still goes through the whole upload pipeline first (magic
  bytes, declared-type check, PDF action check, antivirus scan, size and quota
  checks, metadata stripping, checksum), so a refused replacement leaves the
  old file untouched. The processed bytes are then written under the asset's
  existing storage keys (main file and variants) and the temporary row/files
  are removed, so existing addresses serve the new bytes and still name the
  same asset. All new files are read before any existing key is written.
- A replacement whose stored form would need a different main extension (a
  PDF for a picture, a picture for a PDF, an MP3 for an M4A, …) is refused
  with 415 `MEDIA_REPLACE_TYPE_MISMATCH` instead of breaking embedded
  addresses; upload it as a new file. Pictures keep their main and responsive
  variant addresses across formats (always WebP); only the `-original`
  variant follows the new source format's extension, and the stale original
  is removed.
- Usage lookup, the unused filter/stats and the delete guard also recognise
  an asset whose stored file name carries a different id than the row (files
  replaced before this fix), so embeds using that name still count as use.
  Addresses from before such an earlier replace were already deleted and
  cannot be restored by this change.
- Tests: 4 new cases in `tests/integration/media-library-v2.test.ts` (embed
  in a post, replace, old main/variant/original addresses serve the new bytes
  and size, usage lists the post, delete answers 409, no second row;
  cross-kind replace refused with the old file untouched and PDF-for-PDF
  keeping its address; PNG-to-JPEG keeping main/variant addresses; renamed
  stored file still protected). All 4 failed before the change; targeted
  12/12 pass. Neighbours media editing/folders/audio/resize/original
  metadata/safety, s3 urls, batch-c and access matrix 47 pass in 10 files;
  openapi-drift and reference-docs 15 pass. Build ok, lint 0 errors (74
  pre-existing warnings), typecheck clean, OpenAPI regen no diff. No new
  dependencies, migrations or env vars. Note: uploaded files are served with
  a 30-day cache lifetime, so a browser or CDN may keep showing the previous
  picture at the same address until its copy expires or is revalidated.

## 2026-12-28: plugin testing harness, ctx drift check, plugin/theme check (#136, #137 slice)

- `createPluginHarness(dir, { permissions? })` in `mayocms/testing`: throw-away
  site plus install/activate through the real installer and sandboxed runner in
  one call; a refused activation (permission-denied example in the docs) closes
  and deletes the site before throwing.
- Drift check `tests/unit/plugin-ctx-drift.test.ts`: runner ctx members =
  `MayoPluginContext`, runner `callHostApi` methods = host handlers in
  plugin-loader, `MayoPermission` = exact + patterned catalogue (exported as
  `PLUGIN_EXACT_PERMISSIONS` / `PLUGIN_PERMISSION_PATTERNS`), `MayoPluginManifest`
  = manifest schema fields. It found and fixed: missing `services:` permission,
  missing manifest fields (`mayo`, `requires`, `uninstall`, `blocks`, `assets`,
  `content`, `secrets`, `provides.services`, …), `password` setting type,
  `res.redirect()` in route types, `save_post`/`transition_post_status`
  `actorId`/`source` and optional `title`, hook inventory marking
  `wp_nav_menu_items` planned, and the theme schema stripping
  `license`/`tags`/`screenshots`.
- `mayo plugin:check <dir> [--json]` / `mayo theme:check <dir> [--json]`
  (`services/plugins/package-check.ts`): manifest schema, permissions, entry
  inside the folder, models/content/secrets/settings consistency, Mayo range
  and the installer security scanner, no site or database; exit 1 on errors.
  `plugin:pack`/`theme:pack` run the same check first and refuse a failing
  folder. Compiled `astro-ssr` themes warn instead of failing on the scan.
  All 12 free plugins and 19 free themes pass (mac screenshots missing = warning).
- Docs: extension-api §1.22 (check, testing, ctx stability policy), testing and
  package-and-publish pages, CLI reference, threat model refreshed
  (quotas/health, sealed secrets, pre-publish check).
- Tests: `tests/unit/plugin-ctx-drift.test.ts`, `tests/unit/package-check.test.ts`,
  harness case in `tests/integration/plugin-test-kit.test.ts`, check step in
  `tests/integration/docs-package-publish.test.ts`. Still open from #137:
  automated install/activate/deactivate/uninstall cycle + a11y smoke as a
  certification suite and release-workflow gates.

## 2026-12-28: plugin secret hosts (Audit 213) and storage totals (220)

- A secret declared in plugin.json may now name `hosts` (max 10 exact host
  names, optionally with a port, no wildcard): the `{{secret:name}}`
  placeholder in `ctx.http.fetch` is then refused for every other host,
  before the secret is read, and the consent screen names the hosts. Without
  `hosts` the old behaviour stays (any host the plugin may call). Published
  `docs/plugins/plugin.schema.json` regenerated.
- Totals, not only per-item caps: `ctx.storage` is capped at 10 MB and 1000
  keys per plugin (`MAYO_PLUGIN_STORAGE_MAX_MB`), private files at 100 MB
  and 1000 files (`MAYO_PLUGIN_FILES_MAX_MB`), and one `ctx.options` value
  at 256 KB. Storage/option keys must be 1-128 printable characters without
  spaces. Replacing a value or file with a smaller one is always allowed.
- Tests: `tests/unit/plugin-secret-hosts-quotas.test.ts` (9 tests, written
  first and seen failing), plus the plugin-http, declarations, schema,
  files, data-delete, secrets, env-docs and plugin integration suites.
  Build, lint (0 errors) and typecheck pass. Not verified: MySQL/PostgreSQL
  `length()` counting (approximate for non-ASCII), live hosts, the PC.
- Still open in phase 12: CPU limits for plugin workers (needs a design for
  worker CPU time), the override warning (no audit point as written), and
  secrets without a `hosts` list still work for every approved host.

## 2026-12-28: plugin package check and storage quota review fixes

- `plugin:check`/`theme:check` (and the check inside `plugin:pack`/
  `theme:pack`) now scan exactly what pack ships: dot entries and
  `node_modules` are left out of the ZIP, so dev-only dot folders
  (`.husky/`, `.github/scripts/`, `.eslintrc.cjs`) no longer fail the check.
  The installer scan is unchanged: a hand-made ZIP containing dot entries
  is still scanned on upload. Blocked code in a packed file still fails.
- `ctx.storage.delete(key)` (needs `storage`): removes one of the plugin's
  own storage keys and resolves true when a value was removed, so a plugin
  at the 1000-key cap can free a key instead of being stuck. Runner ctx,
  host handler and published types move together (drift test).
- A secret host written with the default HTTPS port (`api.example.com:443`)
  normalises to `api.example.com`, matching `URL.host`; other ports must
  still match exactly. Changelog notes the storage/option key rule.
- Tests: 3 new cases (pack with dev-only dot folders, storage.delete
  freeing a key at the cap, `:443` normalisation) failed before the change;
  targeted+neighbour 117/117 pass in 27 files. Build ok, lint 0 errors
  (74 pre-existing warnings), typecheck clean, OpenAPI regen no diff.
- Consent wording: with `secrets:read` a secret's `hosts` list is described
  as binding the placeholder only (the plugin can read the raw value);
  `storage.delete` also accepts legacy keys with spaces so they can be freed.
## 2026-12-27: settings registry, transfer, restart banner (phase 9, tasks 156-159)

Phase 9 had no partly-done task, so the first four were taken; 156 was mostly built already
(typed `mayo.config`, mail/storage in the admin), the rest was missing.

- 156: `mayo.config` gains typed `mail{}` and `storage{}` (validated, field-named errors,
  backup bucket must differ from the media bucket). Passwords/secret keys deliberately have
  no config field; they stay in the environment or the encrypted admin settings.
- 157: `services/system/settings-registry.ts` is the one catalogue (site + server + config-file
  entries, plugin entries from a manifest), 13 attributes each. `docs/configuration.md` and
  `docs/settings.schema.json` are generated (`npm run settings:catalogue` in packages/core);
  `tests/unit/settings-registry.test.ts` fails on drift or an unregistered setting.
- 158: settings validation answers 422 with `error.details` naming the field (site, server,
  cross-field, locales, telemetry; existing tests updated from 400). Timezone already existed;
  a Writing tab now exposes `revisionsPerPost`. Restart banner: `GET /settings/restart-required`
  (Super Admin) names `mayo.config` keys changed since boot; the admin shows a banner until
  restart. Saved admin settings apply at once and never trigger it.
- 159: export/import/reset/history/revert. API `GET /settings/export`, `POST /settings/import`
  (`dryRun` diff first), `POST /settings/reset`, `GET /settings/history`,
  `POST /settings/history/:id/revert` (Super Admin or `settings:server`); CLI
  `config:export|import|reset`; admin tab "Export & history". Secrets are never exported
  or imported; an import, reset or revert that changes the mail/storage account forgets
  that account's saved password (the account guard), and a partly invalid import file
  changes nothing (the dry run refuses it with the same 422). History (last 20, before/after
  snapshots) lives in `mayo_ai_settings` `settings-history`; audit rows
  `settings.exported/imported/reset/reverted`. Version 0 flat exports migrate to version 1;
  unknown keys/versions and secret keys are refused by name. Environment-locked server
  settings are skipped on import and named in the result.
- Verified: build; targeted tests (settings-registry, settings-transfer, site-config,
  server-settings, branding-and-setup, admin-color, admin-settings-permalinks, cli-docs,
  openapi-drift, reference-docs, env-example) all pass; lint 0 errors (79 warnings, mostly
  pre-existing); typecheck clean; CLI smoke on a temp site (migrate, export, import --dry-run,
  reset refused without --force, reset --force). OpenAPI regenerated.
- Not done / remains: full test suite and browser/PC checks not run; plugin settings are in
  the registry as entries but are not part of export/import (per-plugin values stay with the
  plugin); phase 9 tasks 160-171 untouched.
## 2026-12-28: AI rate limits, proposal cap/expiry, MCP resources/prompts/CLI (phase 10 #172/#173, partly)

- **#172:** AI clients are rate-limited per application password (the session now carries `appPasswordId`, never the token) or per user: `AI_RATE_LIMIT_MAX` (30/minute) and `AI_RATE_LIMIT_DAILY_MAX` (1000/day), `ai`/`ai-daily` policies in `middleware/rate-limit.ts`, applied to every MCP call, AI-flagged `/api/v1/ai/*` calls and assistant chat; 429 `RATE_LIMITED` with `Retry-After`. Humans browsing Admin → AI are not throttled. Env keys are in `.env.example`, the configuration page and Admin → Server settings (Security).
- **#172 proposals:** at most 50 pending (`AI_QUEUE_FULL`, 429; MCP tool errors now carry their code), pending proposals expire after 14 days (`expiresAt`, status `expired`, approve/reject answer 409 `PROPOSAL_EXPIRED`; daily `ai:expire-proposals` job seeded on proposal creation plus lazy expiry on read/list/create), and approvers (active super-admins + `settings:manage` holders) are emailed on a new proposal when mail is configured (diff never emailed). Admin proposals screen gained the Expired filter.
- **#173:** MCP resources `mayo://models` and `mayo://schema` (editor-level), resource template `mayo://posts/{id}` read through the gateway with `get_post` visibility, `resources/templates/list`, prompts `review_draft`/`seo_audit`/`alt_text_batch` (arguments quoted as untrusted data), editor-only resources/prompts hidden in list calls, real package version in `serverInfo` and the MCP GET info, cross-site `Origin` refused. CLI: `ai:tools`, `ai:call`, `ai:proposals`, `ai:policy` (show or set site mode), `ai:audit`.
- Verified by: `tests/integration/ai-phase10.test.ts` (10 tests, written first: 9 failed before the change), plus `ai-proposals`, `mcp-permissions`, `mcp-errors`, `mcp-standard-clients` and `ai-context` (two exact-match expectations updated for the new prompts/error code), `npm run build`, `npm run typecheck`, `npm run lint` (0 errors). Full suite and PostgreSQL/MySQL runs: not run locally.
- Still open in phase 10: #172 per-token policy mode (a token's own mode; today the token is marked AI and limited, the mode is site/role), #173 token scope `mcp`, MCP=REST=CLI parity test for every tool and a CI conformance run; #174/#175/#178 wait on owner decisions, #176/#177 not started.

## 2026-12-28: settings + AI limits combined; transfer safety fixes (phase 9 #156-159, phase 10 #172/#173 partly)

- The phase 9 and phase 10 entries above land together. Grouping drift fixed: the
  generated settings catalogue/schema now include `AI_RATE_LIMIT_MAX` /
  `AI_RATE_LIMIT_DAILY_MAX` from the phase 10 server-settings fields.
- Import atomicity: `planGroupSave` in `server-settings.ts` validates a group (field
  checks, cross-field check, account guard) without writing; save, import and the
  import dry run all plan through it. An import plans every group first and writes
  the saved settings once, so a file invalid in any group (for example a backup
  bucket equal to the media bucket) changes nothing — site values, mail account,
  saved password and history all stay as they were — and `dryRun` answers the same
  422 instead of previewing a file the import would refuse.
- Reset/revert account guard: `replaceSavedServerSettings` now forgets a group's
  saved secrets when the snapshot's mail/storage account differs from the account
  now saved, so resetting (account cleared) forgets its password and reverting that
  reset after a new account was entered does not send the new password to the old
  server. Secrets whose account is unchanged stay; admin/CLI/docs wording updated.
- `CHANGELOG.md` gains a Breaking entry for settings validation answering 422
  (was 400) on `PUT`/`PATCH /settings`, `PUT /settings/locales`,
  `PUT /settings/telemetry` and server-settings saves, plus the settings
  registry/transfer Added entry.
- Verified: build; new settings-transfer cases failed before the fix (reset kept
  the password, dry run answered 200, revert kept the new account's password) and
  pass after; phase 9 + phase 10 targeted/neighbour suites 156/156 pass in 29
  files; lint 0 errors (84 warnings); typecheck clean; OpenAPI regen no diff;
  settings catalogue regenerated. Full suite, PostgreSQL/MySQL and browser
  click-through not run locally. Still open: phase 9 tasks 160-171, plugin settings
  in export/import, and the phase 10 leftovers in its entry above.
- Review fix on the same PR: settings import now validates the site part
  with the same schema as PUT/PATCH /settings (moved to
  services/system/site-settings-schema.ts, one source of rules; v0 and v1,
  dry run included, defaults for missing fields never overwrite), so an
  imported logo/help address, font, tagline, footer or date format the form
  would refuse is a 422 naming the field and changes nothing. New
  fail-first settings-transfer case; telemetry validation test updated to
  the 422 contract with details.
- CI note: the PostgreSQL job on this PR failed once on the
  backup-bundle-memory RSS budget (66.4 MiB vs 64 MiB, unrelated code);
  budget unchanged, job re-run by this commit.
- CI note 2: the MySQL job then failed once on a jobs-v2 timing assertion
  (maxActive, all jobs processed; unrelated code, also seen on main).
  Assertion unchanged, job re-run by this commit.

## 2026-12-28: personal-data export/erasure, retention, AI crawlers (tasks 126/127/120/128, partly)

- `POST /api/v1/users/privacy/export` (users:manage) and `/erase`
  (super-admin only; both audited as `privacy.exported`/`privacy.erased`
  without the email) plus CLI
  `privacy:export <email>` / `privacy:erase <email> --yes`, backed by
  `services/privacy/personal-data.ts`. Export: account (no password/token
  hashes, no TOTP secret), comments, form submissions holding that exact
  address (never a substring of another address),
  authored posts/uploads, sessions and credential names, plus plugin data via
  the `privacy_export_data` filter. Erase anonymises account + comments
  (words stay), deletes those exact-address form submissions, revokes sessions/app
  passwords/passkeys/TOTP/reset tokens, then awaits the `privacy_erase` hook;
  refuses self-erase and erasing the only super admin.
- Settings → Privacy panel: export/erase by email, AI-crawler switch
  (`ai_crawlers_allowed`; off adds GPTBot/ClaudeBot/CCBot/Google-Extended/
  PerplexityBot etc. Disallow rules to robots.txt) and form-submission
  retention days (`form_submission_retention_days`, 0 = keep forever) with a
  daily purge sweep in the background process.
- Anonymous `GET /` and `/robots.txt` set no cookie (asserted in tests).
- Review fixes: erasing a super-admin requires another ACTIVE super-admin
  (suspended/erased rows do not count), and export follows the same
  target-rank rule as editing an account (a `users:manage` admin cannot
  export a super-admin's data).
- Tests: `tests/integration/privacy-personal-data.test.ts` (10, failed before;
  exact-address matching and super-admin-only erase included),
  `tests/unit/seo.test.ts`, `tests/unit/admin-privacy-panel.test.tsx`;
  access-matrix + OpenAPI regenerated. Not done: comment retention, plugin
  data in free plugins (they can use the new hooks), PC/browser check of the
  Privacy panel.
- Both privacy settings are registered in the settings catalogue
  (`settings-registry.ts`, group `privacy`, not public) and validated by
  the shared site-settings schema, so settings export/import/reset carry
  them like every other site setting; catalogue docs regenerated.

## 2026-12-27 night: any host + first hour

- Amplify (HO15): fixed the "uploads and uploads" comment; the guide and host
  table now name `CRON_SECRET` and `POST /api/v1/jobs/run` for scheduled
  work instead of saying it cannot run (still not tested on a live Amplify
  site). AWS guide (HO9) ends with the `host-check.mjs` live check.
- Ubuntu setup script (HO8): a second run without a domain keeps the domain
  already in `.env` (Caddy no longer drops to plain http while `SITE_URL`
  says https), and `.env` is handed back to the `mayo` user after the
  root `sed -i` rewrite of `SITE_URL` (mode 600, so root ownership locked
  Mayo out of its own keys).
- Compiled themes (HO3): `mayo theme:build` validates `sample-content.json`
  and carries it into the compiled ZIP (it was dropped, so a host that
  cannot build could never add sample content); the catalogue schema
  refuses `compiled` on a plugin and an unsigned compiled ZIP next to a
  signed source.
- Docker (HO10): `deploy/docker-entrypoint.mjs` makes `MAYO_SECRET_KEY`
  once on first start in `/data/.env` (mode 600, never replaces an existing
  key) and then runs `npm start`. A Docker workflow check that the key
  exists and survives a restart (hash compared, never printed) is still
  to land with the workflow file. No Docker on this machine, so the
  image itself was not run here.
- Sample content (P2): duplicate posts/pages/terms (`tag` = `post_tag`) and
  content nested over 50 deep or over 20,000 nodes are refused; a sample
  term the owner renamed stays on removal (manifest keeps name/slug/
  taxonomy; old id-only manifests still read); both admin dialogs now say
  the content is published, as the service adds it, not drafts.
- Site kinds (B3): a starter page counts as done only when published, not
  draft or trashed.
- Review fix: the deploy-files test no longer asserts `/data/.env` in
  `.github/workflows/docker.yml`, because that workflow check is not in
  this change; it returns together with the workflow file. The
  entrypoint test covers the key behaviour.
- Verified locally: new tests failed first (12 failed, 41 passed), then
  targeted and neighbouring tests 85 passed in 14 files (sample content,
  site kinds, deploy files, Docker entrypoint, compiled themes, admin
  cards, theme build, sample-content routes, marketplace, hosting checks,
  host-check, cron, Vercel functions); the real marketplace catalogue
  (27 items) still parses; `npm run build`, `npm run lint` (0 errors,
  84 pre-existing warnings) and `npm run typecheck` pass, and OpenAPI
  regeneration makes no change. Not run: Docker image, any live
  host, browser. Open: live Amplify/AWS/Ubuntu/Docker runs and signing
  compiled themes (owner/PC), publishing the Docker image (owner),
  sample-content export (PC), menu/pictures in sample content.

## 2026-12-28: redirects finish (#118): 307/308/410 and the 404 log

- Redirects now accept 301, 302, 307, 308 and 410 everywhere (service, API, CSV import/export, Admin screen, AI tool for 307/308). A 410 has no target: creating one with a target is refused, converting to 410 drops the old target, converting back needs a target, and visitors get a plain 410 page with `X-Robots-Tag: noindex` and no `Location`. Loop checks end at a 410. Source/target length caps (300/1000) now also apply to CSV rows, not only the form.
- Public 404s are counted in the new `not_found_log` table (SQLite `0026`, PostgreSQL `0016`, MySQL `0012`; path, hits, first/last seen only — no IP or user agent; reserved and asset paths skipped; at most 500 paths kept, least-hit pruned). Recording is buffered in memory (at most 500 distinct paths, hits aggregated) and flushed every 30 seconds — no database query runs per 404, so an unauthenticated flood cannot turn into a query flood; one flush is at most 500 upserts plus one count and, only when over the cap, one prune. Listing the log flushes first (that route needs `settings:manage`), and dismissing a line or creating its redirect also drops any buffered count so it cannot reappear. Counts are approximate across processes and a crash loses at most one 30-second window. `GET /api/v1/redirects/not-found` lists the top 100 (`settings:manage`), `DELETE` dismisses one line or clears the log, and creating a redirect (or a slug-change auto-301) clears its line. The Admin Redirects screen shows "Missing pages (404)" with a Create redirect action that fills the form. OpenAPI and the access matrix updated.
- Fail-first: 7 new tests failed before, pass after; the 5 buffer tests in `tests/unit/not-found-log-buffer.test.ts` (burst writes nothing until flush, buffer cap drops new distinct paths, prune once per flush, list flushes, clear drops buffered lines, reserved/asset paths never buffered) also failed before the buffering change and pass after. Verified locally: build, redirects + admin-redirects-codes + not-found-log-buffer (22), sitemap-feeds-v2/access-matrix/migration-state/migrations-lock/schema-parity/schema-for/openapi-drift/logical-backup/feed/sitemap neighbours (39), lint (0 errors, 84 pre-existing warnings), typecheck, OpenAPI regen no diff. Not verified: PostgreSQL/MySQL migration run (no live database here), the Admin screen in a browser.
- Migration neighbours updated for the new last migrations: the PostgreSQL search-index test looks its journal entry up by tag instead of assuming it is last, and the install-crash upgrade test only adds the folder_id column while seeding when the old schema lacks it.
- A pre-existing marketplace-licence test flake (the fake store rebuilt its zip per request, so the catalog hash could stop matching the download across a timestamp boundary) is fixed by caching the zip per version in that test.
- Still open in phase 7: regex redirects were not added (no acceptance criterion needs them; length caps are the limit work done), and the rest of phase 7 (116, 119-132; 117 partly done earlier) is untouched; 119 still waits on the owner's 410-for-deleted-posts answer.

## 2026-12-28: content list v2 slice (phase 4: #53, #54, #56)

- `GET /api/v1/content/:postType` sorts (`sort=createdAt|updatedAt|publishedAt|title`,
  `order=asc|desc`, unpublished last, id tiebreak, echoed as `data.sort`) and
  filters by `authorId`, `termId`, `parentId` (or `root`), `sticky=1|0` and a
  created `from`/`to` range (date or date-time). Unknown status/sort/order/
  locale/sticky/date values answer 400 instead of a silent empty or full list;
  search treats `%`/`_` as literal characters. The non-published auth check
  still runs before filter validation, so an anonymous caller asking for a
  non-published (or unknown) status gets 403, not 400.
- Bulk gains `author` (needs `posts:edit-others`, author must exist) and
  idempotent `add-terms`/`remove-terms` (terms must exist), per-item results
  and audit details as before.
- Trash purge: `trashRetentionDays` setting (owner decision 2026-12-29:
  default 30 days, options 7/30/90/never where never is 0; unsupported values
  answer 422 and a stored unsupported value reads as 30), registered in the
  settings catalogue with an Admin → Settings → Writing select and
  validated by the shared settings schema; the daily `content:trash-purge` job deletes
  trash older than that (batch 100, delete hooks, FTS cleanup).
- Admin content list: sort select, pending/private/scheduled status options,
  list state in the address (`?status&search&page&sort`, survives reload),
  row/page checkboxes with a bulk bar (confirm, "N done, M failed" summary),
  and a "Nothing matches" empty state when filters hide everything.
- Tests first (11 failing): `tests/integration/content-list-v2.test.ts`,
  `tests/unit/content-list-pages.test.tsx`. Verified: build, lint (0 errors),
  typecheck, targeted suites (content-list-v2, content-bulk, listing-queries,
  background-jobs, schedule-reliability, scheduler-job-chain, post-expiry,
  site-date-settings, admin labels) all green. Not verified: browser/axe walk
  of the new bulk bar, MySQL/PostgreSQL runs of the new list SQL.
- Still open in #54/#56: saved views, select-all-matching, bulk job for >50,
  page-size choice, shared list component for users/comments/media, admin
  controls for author/term/date filters.

## 2026-12-28: plugin page SEO, sitemap addresses, download use limit

- A plugin public page can return `seo: { title, description, image, canonical,
  product, breadcrumbs }` (plain fields only). Mayo checks them (same-site
  canonical, `/uploads/…` or https picture, plain non-negative price, ISO
  currency, availability enum) and builds the head tags and schema.org
  Product + Offer / BreadcrumbList JSON-LD itself; raw structured-data text is
  never accepted, and SEO is ignored on a 404 page. Printed by the Default
  theme, HTML-template themes and `<MayoHead />` (via `getRouteSeo` locals
  `mayoCanonical` / `mayoProductJsonLd`). Code: `shared/seo.ts`
  (`buildProductJsonLd`), `plugin-pages.ts` (`parsePluginPageSeo`),
  `theme-api.ts`, `theme-service.ts`. Tests: `tests/unit/product-seo.test.ts`,
  `tests/integration/shop-seo-sitemap.test.ts`.
- New filter `sitemap_urls` (permission `hooks:sitemap_urls`): plugins add
  their pages to `/sitemap.xml` as `{ path, lastmod?, image? }`. Same-site
  paths only (Mayo's own paths refused), de-duplicated, capped at 10,000,
  and counted in the sitemap paging so each address is in exactly one file.
  Code: `services/content/sitemap.ts`. Contract: `docs/extension-api.md`
  §1.6/§1.14, types `MayoPageSeo` / `MayoSitemapUrl` in `plugin-api.ts`.
- `ctx.files.signedUrl(name, { maxUses })` (1–1000): a signed download link
  stops after that many downloads. The counter is a `site_settings` row made
  at signing time and spent with a compare-and-swap update, so parallel
  downloads cannot both take the last use; a use is spent only by a full GET that
  serves the file — a refused download, a HEAD probe and a Range request spend
  nothing (on a limited link Range gets 416 with none of the file, so it cannot
  bypass the limit, and a spent link 404s for HEAD and Range too; an unlimited
  link ignores Range and serves the whole file with a 200, as before, so resume
  / download managers still work);
  expired counters are pruned when a new limited link is signed. Code:
  `plugin-files.ts` (`claimDownloadUse`), `routes/downloads.ts`. Test:
  `tests/unit/plugin-files.test.ts`.
- Also proven: a subscriber-level account is refused admin-only API routes
  (`/users`, `PUT /settings`, `/plugins` all 403) in
  `shop-seo-sitemap.test.ts`; expired membership levels already stop working
  at once (`plugin-members.test.ts`).
- Verified: build, lint (0 errors), typecheck, and the targeted unit and
  integration suites named above plus plugin-pages, seo-step3,
  plugin-members, core-filters-wave1, plugin-docs-contract and sitemap.
  Not done here: the shop-side use of these contracts (product fields,
  reviews, feeds) and an `access_grants` ledger table; membership levels and
  the download counter cover the checked cases without a migration.

## 2026-12-28: content lifecycle (tasks 57/60/70/71, partly)

- Revisions now archive a full snapshot (excerpt, slug, SEO, og image,
  featured image, sticky, parent, locale, visibility, term ids, custom
  field values) inside the existing `content_blocks` column as a
  `{ mayoRevision: 2, blocks, snapshot }` envelope — no migration, and old
  title+blocks-only rows still list, compare and restore. Restore brings
  the snapshot back (terms/custom fields that no longer exist are skipped;
  a taken slug and password visibility without a stored password are not
  restored) and archives the current state first. Compare also reports
  `fieldChanges`.
- New per-post working state in `site_settings` (no new tables), same
  edit-access rule as the post: per-user autosave
  (`PUT/GET/DELETE /content/:type/:id/autosave`, stale flag, 30-day expiry,
  cleared by a real save, never touches the post or revisions); advisory
  edit lock with 90-second heartbeat (`POST/GET/DELETE .../lock`, 409
  `POST_LOCKED` naming the holder, expired locks can be taken over);
  scheduled change to a live page (`PUT/GET/DELETE .../scheduled-change`,
  scheduler swaps it in when due — catch-up after downtime — archives a
  revision first, drops the plan if the post is no longer published);
  editorial assignment and review comments (`.../assignment`,
  `.../review-comments`, assignee must exist, comments capped at 100 x
  2000 chars, resolve toggle). `schedule-status` now also reports expiry,
  scheduled change and assignment. Deleting a post clears its lifecycle
  rows. Access matrix and OpenAPI regenerated.
- Editor: the schedule date/time is typed and shown in the site's time
  zone (Settings) instead of the browser's, and labelled with it
  (`isoToSiteInput`/`siteInputToIso` in `shared/site-date.ts`).
- Review fix: the lifecycle routes require `posts:update` (not just a
  signed-in user); planning or cancelling a scheduled change also needs
  publish rights for the post's current status (`canSavePostStatus`, 403
  otherwise), and the scheduler re-checks the requester (active account,
  `posts:update`, may edit the post, publish rights) at apply time,
  dropping the plan if rights were lost.
- Tests: `tests/integration/content-lifecycle.test.ts` (11, all failed
  before), `tests/unit/site-date.test.ts` (+1). Related suites pass
  (revision retention/restore-cache, schedule reliability, scheduled
  publish side effects, revision diff, access matrix, content bulk).
  Build ok, lint 0 errors, typecheck 0 errors.
- Still open: editor UI for autosave offer/lock warning/compare/scheduled
  change/assignment (APIs ready); calendar view for editorial work.

## 2026-12-28: theme manifest v2 + themes CLI (tasks 107/108, partly)

- New light module `services/themes/theme-manifest.ts` holds `ThemeManifestSchema`
  (re-exported from `theme-service.ts`, so imports are unchanged) plus
  `validateThemeManifest` (unknown top-level fields warn, never fail) and
  `THEME_MANIFEST_JSON_SCHEMA`. All v2 fields are optional: `license`, `tags`
  (kept now, not stripped), `parent` (never itself), `requires`
  (`mayo` range + plugin ranges), `supports`, `screenshots` (theme-relative
  image paths only), `settings` (typed, select needs options, default must fit,
  keys unique), `regions` and `templates` (ids/slugs unique). `version` must be
  semver for new uploads. Upload warnings now include unknown fields and a
  `requires.mayo` mismatch; installed-theme listings carry the new fields.
  Installed themes are read leniently (`parseInstalledThemeManifest`): pre-v2
  bounds for the tightened fields, and an optional field that does not fit v2
  is dropped rather than the theme, so a legacy theme (version "1.0", more
  than 10 tags, an odd screenshot path) stays listed, active and served.
  Strict validation still gates install/upload, `themes:validate`/`themes:pack`,
  package check and saving `theme.json` in the editor.
- `docs/themes/theme.schema.json` is the published schema; a unit test fails on
  drift from the code. Docs: `docs/extension-api.md` §2.1, CLI reference,
  CHANGELOG (Extension API).
- CLI: `themes:validate <dir>` (invalid manifest refuses; warnings for missing
  404 template, missing screenshot file, external resources by host),
  `themes:new` (= `scaffold:theme`), `themes:pack` (= `theme:pack`, now
  validates the manifest first and prints the ZIP sha256; `plugin:pack` also
  prints its sha256).
- Declared only, not applied yet: parent inheritance, settings in the
  customiser, regions/widgets and per-entry template choice (tasks 109/110/111).
- Verified locally: fail-first
  `tests/unit/theme-manifest-v2.test.ts` (17 tests, including a legacy
  version-"1.0" theme staying listed/active/served while the same manifest is
  refused on ZIP install), targeted neighbours (theme-manifest-v2,
  theme-recommends, free-themes, mayo-range, plugin-ctx-drift,
  packages-readonly, theme-editor-scan-wording: 292 passed), lint 0 errors,
  typecheck clean, build ok, OpenAPI regenerated with no diff.

## 2026-12-28: generic import — CSV, JSON, Markdown, RSS/Atom, Ghost, CSV into a model (tasks 76/77)

- `POST /api/v1/tools/import-generic` (`settings:manage`, file upload or JSON
  body) imports CSV rows or a JSON array into posts (title/content/slug/
  excerpt/status/date/tags/categories/type columns), one Markdown post with
  frontmatter, RSS/Atom feed items, and Ghost exports (posts/pages, tags
  joined by id). With `model: "<slug>"`, CSV rows become model records with
  number/boolean/JSON coercion; unknown columns are reported, not fatal.
- Markdown and RSS/Atom imports default to draft (Markdown publishes only
  with explicit `draft: false` or `status: published` in frontmatter), so
  imported posts are reviewed before they go live.
- `preview: true` is a dry run that writes nothing. A post whose type+slug
  already exists is skipped, so re-running after an interruption resumes
  instead of duplicating. At most 1000 rows/items per file. HTML bodies go
  through the WordPress-import block parser with script/style/frame bodies
  stripped first; Markdown links with unsafe targets become plain text.
- Code: `services/importer/generic-import.ts`, `routes/import-generic.ts`
  (own file; the WordPress/Mayo import in `routes/tools.ts` is untouched),
  admin card `GenericImportCard` on Tools, docs in the WordPress-import guide,
  OpenAPI regenerated. Not done: WP media import and Medium's HTML zip
  (a Medium RSS feed imports); multi-file Markdown folders.
- Tests: `tests/unit/generic-import.test.ts`,
  `tests/integration/generic-import.test.ts`,
  `tests/unit/admin-generic-import-card.test.tsx` (all written fail-first).

## 2026-12-29: generic import review fix — Ghost visibility is preserved

- Review blocker: a Ghost post with `visibility: "members"` or `"paid"` was
  imported as public (the field was ignored and the write path hard-coded
  `visibility: 'public'`), widening access to restricted content.
- `GenericPost` now carries `visibility`; Ghost `members`/`paid`/`tiers` (and
  any unrecognised non-empty value, fail-closed) map to Mayo members-only,
  only explicit `public` or a missing field stays public, and the write path
  stores the mapped value. Members-only posts also stay out of the search
  index through the existing `syncPostToFts` visibility check.
- Tests: unit mapping for public/members/paid/tiers/missing and an
  integration check of the stored `visibility` for public/members/paid Ghost
  posts, both written fail-first.
## 2026-12-29 — Owner settings defaults (embeds, webhooks, AI budget, SVG)

- Owner-approved defaults implemented as site settings (registry + schema +
  API + admin, catalogue docs regenerated): `embeds_click_to_load` ON
  (Settings → Privacy) with a per-post/page override (`posts.embeds_click_to_load`,
  migrations 0027/0017/0013, editor select, `embedsClickToLoad` in the content
  API); `webhook_auto_disable_after` 10 (options 5/10/20/0=never, Writing tab);
  `ai_monthly_budget_tokens` 0 = no cap (Writing tab).
- New `embed` block (editor slash menu, validator, renderer): YouTube/Vimeo/
  Google Maps/OpenStreetMap https URLs only, watch/share URLs normalised to
  privacy embed URLs, CSP `frame-src` lists the same hosts. Click-to-load
  ships a placeholder (button + link, `parts.js` swaps in the sandboxed
  iframe); off renders the sandboxed lazy iframe directly. Default theme,
  HTML themes and `renderContent()` all honour the resolved setting
  (single-post and list DTOs alike);
  `renderEmbedBlock` is exported for themes that render blocks themselves.
- Webhook auto-disable now reads the setting (was hardcoded 5), and on the
  active→off transition posts an admin notice (settings:manage) and writes a
  `webhook.auto_disabled` audit entry. Already-off webhooks get no repeat notice.
- AI budget: assistant usage is tracked per calendar month in
  `mayo_ai_settings` (`usage:YYYY-MM`, provider-reported tokens, text estimate
  when a provider reports none). With a cap set, the chat result and
  `GET /ai/assistant/settings` report `aiBudget`/`budget` (warn at 80%), and a
  used-up month refuses before the provider call (429 `AI_BUDGET_EXCEEDED`).
- SVG uploads are accepted sanitized-only (DP-H1): rebuilt from an
  element/attribute allow-list (`svg-sanitizer.ts`; script, foreignObject,
  animation, handlers, external refs and unsafe styles stripped; links
  unwrapped; DOCTYPE entities and >512 KB refused), stored as `.svg` with
  width/height, served nosniff + sandbox CSP. An SVG under a raster name is
  still refused (415).
- Deleted post = 404 verified (trash and permanent delete both 404, never
  410; 410 remains only for an explicit redirect rule).
- Review fixes: CSP `frame-src` keeps `'self'` ahead of the embed hosts (the
  Customise preview frames this same site; it previously came from
  `default-src`), and the SVG sanitizer keeps `xmlns:xlink` in canonical form
  whenever it keeps an `xlink:href`, declaring it on the root when the upload
  omitted it (an undeclared prefix is invalid XML). Both covered by
  fail-first tests.
- Tests: `tests/unit/owner-settings.test.ts` (13) and
  `tests/integration/owner-settings.test.ts` (7) new; media-safety and
  webhooks suites updated to the new defaults. Build, lint (0 errors) and
  typecheck green; settings catalogue regenerated; OpenAPI regenerated with
  no diff (settings fields are not enumerated there).
- Not verified: real-browser click behaviour of the placeholder, PostgreSQL/
  MySQL migration runs (SQL mirrors the post-passwords pattern), S3-served SVG
  headers (storage provider's job, as with other images).

## 2026-12-29 — Rebase onto #553 + AI usage atomicity (N1)

- `batch/owner-settings` rebased onto main `dc9e76e3` (#553); only conflict
  was this log (both sides kept). Migration numbers 0027/0017/0013 are still
  next in sequence.
- N1: `recordAiUsage` read + delete + insert now runs inside
  `inTransaction`, so concurrent calls cannot interleave (lost increments /
  UNIQUE-constraint failures) and a crash mid-write cannot wipe the month.
  New unit test records 100+50+25 concurrently and expects 175 (failed
  before the fix with a UNIQUE-constraint error).

## 2026-12-29 — CI suite (1)(2)(4) blockers fixed

- B1: default theme emits `/__mayo/parts.js` only when the rendered page
  contains a click-to-load embed placeholder (zero-JS contract restored;
  owner-settings test asserts script present with placeholder, absent with
  direct iframe).
- B2: SVG no longer gets the audio-name exemption in `checkDeclaredUpload`;
  `evil.mp3`/`audio/mpeg` and `.svg` + `audio/mpeg` are refused again.
- B3: migration-state rollback fixture now undoes 0027
  (`embeds_click_to_load` drop column, asserted gone then back).
- B4: install-crash-upgrade seeder shim for `posts.embeds_click_to_load`
  (add-then-drop, so migration 0027 still has to add it).

## 2026-12-29 — DB-suite (postgres/mysql/mariadb) failures fixed

- Cause was not migration 0027/0017/0013: the DB suites last ran on #547
  (549–553 touched no `db/` path, so their PR runs skipped them), and
  `tests/integration/generic-import.test.ts` (#553) read results through the
  raw SQLite handle (`getDatabase(...).sqlite!`), which is undefined on
  PostgreSQL/MySQL/MariaDB — two tests threw `TypeError: Cannot read
  properties of undefined (reading 'prepare')` on every server engine.
- Fix: the test now reads through `rawQuery` (`tests/helpers/dialect.ts`),
  the dialect-neutral helper; same assertions, no weakening. Verified
  locally on SQLite (generic-import + owner-settings + content-list-v2,
  18 tests), typecheck clean, lint 0 errors (84 pre-existing warnings).
- Not verified: a live PostgreSQL/MySQL/MariaDB run (no server here); the
  mariadb job showed one more error annotation than postgres/mysql, which
  may be a known flake (jobs-v2 timing / backup-bundle RSS) — CI re-run on
  this commit is the proof.

## 2026-12-30: privacy erase, settings reads, export and job queue fixes

- Erase: a person's name stayed in editorial assignments, review comments and
  edit locks. `anonymiseLifecycleUser` now replaces it in the same transaction,
  and the personal-data export lists assignments and review comments.
- Settings table: autosaves live in `site_settings`, and the site-language
  lookup on public pages read the whole table (0.65 ms normally, 64 ms with
  1,600 autosaves of 20 KB, SQLite). It now reads its two keys; the design
  template list and the plugin content-type owner lookup read only their rows.
- Export: autosave, lock, scheduled-change, assignment and review keys are
  treated as secret settings (not exported, not readable by plugins).
- Jobs: on MySQL/MariaDB a worker that lost the race for a job stopped as if
  the queue was empty. It now tries the next job. This was the cause of the
  `jobs-v2` bounded-concurrency failures.
- Plugins: `ctx.payments.listCurrencies()`.
- Tests on Windows: `create-mayo` (no folder name with a colon) and
  `wordpress-parity` (database closed before clean-up) and `backup-manifest`
  (a junction, because a file link needs extra rights on Windows).
- Admin: Sign Out is an icon with a label for screen readers below 640 px.
- Verified by: the new tests fail without the fixes. Full suite on Windows
  with SQLite: 2,681 passed and 1 failed (`backup-manifest`, repaired after the
  run and passing). Lint, build and typecheck pass; header seen at 390 px. The job fix was
  not run on MySQL or MariaDB here: the database jobs in CI cover it.
- Open: plugin admin forms always answer "Saved." and plugin pages cannot
  offer a file download.

## 2026-12-28: editor accessibility and image descriptions

- Inserting an image or gallery picture no longer uses the file name as its
  description. The author is asked to describe the image or mark it
  decorative (an image already marked decorative in the media library skips
  the question); decorative images store a `decorative` flag, render
  `alt=""` with no caption, and are validated as a boolean. Media library
  previews follow the same rule.
- Before publishing, images with no description are listed beside the
  editor with links that jump to each block, and publishing asks first.
  Publishing is never blocked by default; the new Settings → Reading option
  "Require a description for every image before publishing"
  (`requireAltText`, off by default) makes it block.
- The editor gained an "Add block" inserter panel (categories and search),
  a List View outline (jump to a block, drag to reorder, Move up/down
  buttons for keyboard-only reorder), a heading-order notice when a level
  is skipped, and screen-reader announcements for block operations.
- Block validation rejects a non-boolean `decorative` flag on image and
  gallery blocks. The `requireAltText` check runs in the editor only;
  publishing through other routes is not blocked by it.
- Tests: `tests/unit/editor-a11y.test.ts`,
  `tests/unit/editor-panels-a11y.test.tsx`, a `requireAltText` case in
  `tests/integration/branding-and-setup.test.ts`, and an axe case with the
  inserter and List View open in `tests/e2e/accessibility.e2e.ts`.
  Dragging, focus movement and screen-reader announcements were not
  checked in a real browser.

## 2026-12-28: CLI framework v2 finished (#37 / task 185)

- One registry (`CLI_COMMANDS` in `server/cli.ts`) names every command and
  its flags; validation runs through `node:util` parseArgs before dispatch.
  Unknown command (with a did-you-mean), unknown flag, missing flag value
  and a value on a boolean flag exit 2 naming the problem; `plugin:run`
  arguments pass through unchecked (they belong to the plugin).
- Destructive commands (`backup:restore`, `backup:bundle-restore`,
  `db:rollback`, `db:switch` without `--dry-run`, `update`,
  `update:rollback`) ask `[y/N]` in a terminal and need `--yes` without
  one (exit 4, nothing changed). Scripts that called them must add `--yes`.
- `mayo help [<command>]`, exit-code list in `--help`, and `--json` for
  `db:status` (exit 1 while migrations are pending), `backup:list` and
  `update:status`. Every registered command must have a help line (test).
- Tests: `tests/unit/cli-v2.test.ts` (18, fail-first: 13 failed before);
  existing destructive-command tests now pass `--yes`. Build, lint
  (0 errors, 84 pre-existing warnings) and typecheck pass; built CLI
  smoke-checked for exit codes 2/4/0. Docs: developer-guide §3 and the
  site CLI reference. The registry also covers the commands merged since
  (`privacy:*`, `config:*`, `plugin:check`, `theme:check`,
  `ai:tools/call/proposals/policy/audit`); `config:reset` (`--force`) and
  `privacy:erase` (`--yes`) keep their own handler gates. Re-verified
  2026-12-29 on current main (content lifecycle, #551, added no CLI
  commands): build, lint (0 errors, 84 warnings), typecheck and OpenAPI
  regeneration (no diff) pass; targeted suites 60 passed, 2 skipped
  (`db-switch` needs throwaway PostgreSQL/MySQL URLs, CI matrix covers it).
- Left: task 194 generators (`make:job/policy/test/block/command`) still
  open — there are no site-folder loaders for jobs/policies/blocks/
  commands yet, so generators alone would create files nothing runs.

## 2026-12-29: admin on a phone, first slice (task 78)

- Scouted the admin at phone width: the drawer, responsive grids and most
  table scroll wrappers already existed. Gaps fixed here: iOS zoomed on
  every field under 16px, many row/icon buttons were 28-36px tall, the
  webhook delivery table had no sideways-scroll wrapper, the top bar
  overflowed at 360px, the drawer had no Escape/scroll-lock and was a fixed
  256px, and heights used `100vh` (mobile browser chrome pushed content
  off-screen) with no safe-area insets.
- Fix is CSS-first (`styles/index.css`, unlayered phone block: 16px fields
  under 768px, 44px targets on coarse pointers, tighter table cells,
  safe-area padding) plus small class changes: `dvh` heights everywhere in
  the admin, `viewport-fit=cover`, icon-only Sign Out and tighter header
  gaps on phones, secondary list columns hidden (content Author/Updated,
  taxonomy Description), Settings date/time fields stack, dialog actions
  wrap, media modal padding shrinks.
- Verified: new `tests/unit/admin-phone.test.ts` (5 tests) plus
  admin-a11y-landmarks and admin-nav pass, and the built CSS carries the
  phone rules. Re-verified 2026-12-29 on current main (content lifecycle,
  #551): full build, lint (0 errors, 84 warnings), typecheck and OpenAPI
  regeneration (no diff) pass; targeted suites 48 passed (admin-phone,
  a11y landmarks, nav, command palette, dialog a11y, post-editor publish,
  content lifecycle). Not verified: a real phone (iOS Safari
  zoom, notch insets, drawer feel) and the desktop-grade screens (visual /
  theme builder, schema builder, theme file editor), which still need a
  wider screen; tables still scroll sideways rather than becoming cards,
  and there is no sticky save bar in the post editor on a phone.

## 2026-12-29: S3 presigned links and HEAD (tasks 74/75 foundation, partly)

- `StorageProvider` gains optional `presignGet` / `presignPut` / `headObject`;
  only the S3 provider implements them, local and Vercel Blob are unchanged
  and nothing calls the new methods yet, so behaviour does not change.
  Callers must check for the method and never fall back to a public link
  for a private file.
- SigV4 query-string signing in `storage-provider.ts`: path-style address
  and key prefix honoured, expiry validated (1 second to 7 days, the SigV4
  limit), a GET may carry a signed `response-cache-control` (for
  `private, no-store`), a PUT is bound to one signed content type and
  returns the exact headers the browser must send. A presigned PUT cannot
  bind the file size; the server must check the real bytes after a direct
  upload before the file becomes a media asset.
- `headObject` is a signed HEAD reporting size, content type and etag, or
  null when the object is not there, for checking a direct upload.
- Tests: `tests/unit/s3-presign.test.ts` (known-answer signatures computed
  independently from the SigV4 spec, expiry refusal, HEAD with a fake
  fetch), neighbours object-storage and vercel-blob-storage. Re-verified
  2026-12-29 on current main (content lifecycle, #551): full build, lint
  (0 errors, 84 warnings), typecheck and OpenAPI regeneration (no diff)
  pass; targeted suites 28 passed (s3-presign, object-storage,
  vercel-blob-storage, s3-media-urls, content lifecycle). Not done here: private
  visibility, the authorised serving route, `media:migrate`, direct-upload
  routes and admin flow, Blob private/client uploads, and any live
  S3/R2/MinIO check (no credentials used).

## 2026-12-30: SVG sanitizer linear scan

- Malformed SVG no longer rescans quadratically: the tag scan uses a sticky
  regex at the current position and refuses the file when no tag matches there
  (malformed markup is invalid XML). Root xmlns is forced to the SVG
  namespace. New unit tests: 300 KB malformed input refused under 1 s, foreign
  root xmlns canonicalised; owner-settings 16/16 and media-safety 5/5 pass,
  build, lint (0 errors) and typecheck pass. Attribute scan anchored at start/whitespace so a long attribute name without `=` is linear too (160 KB timing test).

## 2026-12-30: CLI registry — themes:validate/new/pack reachable again

- The flag registry (`CLI_COMMANDS`) had no entries for `themes:validate`,
  `themes:new` or `themes:pack`, so all three answered "Unknown command"
  (exit 2) even though their handlers and help lines existed; the
  `theme:validate` alias was unreachable the same way. All four are now
  registered with their flags (`--astro` for `themes:new`, `--out` for
  `themes:pack`), and the validate help line names both spellings.
- Verified: `tests/unit/theme-manifest-v2.test.ts` failed first (3 tests,
  unknown command), then passes; `tests/unit/cli-v2.test.ts` now covers the
  four names (unknown flag, missing `--out` value and `--astro=true` all
  exit 2). Group re-verified on current main: targeted unit suites 60 passed
  (cli-v2, theme-manifest-v2, editor-a11y, editor-panels-a11y, admin-phone,
  s3-presign), targeted integration suites 30 passed (branding-and-setup,
  make-generators, update-cli, scaffold-pack-install), lint 0 errors
  (84 warnings), typecheck clean, build ok, OpenAPI regeneration no diff.

- CI retrigger note: the three OS test jobs in the previous run were cancelled, so this note re-runs the full check set on the same code.
- The full-ci OS test jobs time out at the workflow 5-minute limit running the whole suite (18 other jobs green, including suite shards, databases, coverage, e2e and Node 24); the label is removed so the standard required checks run, and the workflow timeout needs an owner-side workflow update.

## 2026-12-30: Phase 8 partly leftovers — routes:list, Link headers, ETags, include cap, webhook events (tasks 140/141/145/146/147/148/151, partly)

- `mayo routes:list [--json]` reads the unified route table (core, developer
  `routes.ts` loaded as at startup, no-code from the database when one
  exists), flags shadowed routes, and notes plugin pages live on
  `GET /api/v1/routes/table`. A snapshot test pins the core mount serving
  order (147/148).
- Paged list answers (content, models, redirects, schema changes, taxonomy
  terms, webhooks and their deliveries) send an RFC 8288 `Link` header
  (`first`/`prev`/`next`/`last`, caller's filters kept) next to
  `meta.pagination` (140).
- `GET /api/v1/settings` and `GET /api/v1/content/:postType/:id` send a
  strong `ETag` of the exact data sent and answer 304 to `If-None-Match`;
  the ETag helpers moved to `http/etag.ts` (models re-export them) (141).
- Model single reads refuse an unknown or deeper-than-one-level `include`
  with 422 + `error.details` instead of ignoring it; injection-shaped
  filter/search/sort values are covered as values (151).
- Webhooks bridge `comment_post` and `form_submitted` (form fields stay on
  the site: receivers get `{ form, submissionId }` only), the payload body
  carries `id` = the delivery id (stable across retries; a redelivery gets
  its own), finished deliveries purge after 30 days via the daily
  `webhook:purge-deliveries` job, and the REST docs list the event registry
  with a signature-verification snippet (145/146).
- Tests first (each new case failed before its change): cli-v2, route-table,
  respond-links (new), model-api-hardening, webhooks. Verified: build,
  lint 0 errors (84 pre-existing warnings), typecheck clean, OpenAPI regen
  no diff, targeted+neighbour 96/96 in 11 files. Full suite and
  PostgreSQL/MySQL not run locally.
- Still open: 140 cursor pagination + shared list contract on the remaining
  lists; 141 Idempotency-Key table (migration); 145 admin delivery-log
  paging; 146 dual-signature window on secret rotation (needs a
  previous-secret column, migration) — auto-disable threshold/notice landed
  with the owner-settings batch (#557); 147/148 theme paths still allowed for
  developer/no-code routes; 150 option labels/repeater/per-field access;
  151 per-relation `onDelete`. All seven tasks stay partly.

## 2026-12-30: one-time auth links consumed atomically

- `confirmPasswordReset` and `verifyEmailToken` (including the email-change
  branch) mark the link used with one conditional `UPDATE ... WHERE used_at IS
  NULL` inside the transaction that applies the change, so of two parallel
  requests with the same link only one succeeds. Before, the email-change
  branch read the token and changed the address without consuming it first.
- Verified: new parallel email-change test failed first (both opens
  succeeded), then passes; password-reset 10/10, email-change 4/4,
  forms-and-invites 4/4, register-enumeration 2/2 on SQLite; typecheck and
  lint clean. Not run here: PostgreSQL/MySQL, build, e2e.
### 2026-12-30: scheduled posts need a date, imports keep every post

- Create refuses `scheduled` without a date (400); the WXR and generic
  importers turn such a post into a draft. Before, it was published at once.
- The generic importer numbers a second post whose address ends up the same
  (repeat runs still skip both); before, it was dropped as a duplicate.
- Checked: the new cases fail on the old code and pass now, SQLite only.

### 2026-12-30: the OpenAPI description matches the server

- `http/openapi.ts` now sees guards set with `router.use` and guard lists kept
  under a name, optional sign-in, `201`, uploads and bodies. Request and answer
  schemas are still named or generic, not written out field by field.
- New `openapi-contract.test.ts` calls every described operation without a
  sign-in and compares: 28 mismatches before, 0 now. SQLite only.

### 2026-12-30: the two-factor rule also covers application passwords

- `middleware/auth.ts`: one helper decides whether two-factor is still to be
  set up; the cookie and the application-password branches of `requireAuth`
  and `optionalAuth` all use it. `POST /auth/app-passwords` refuses until then.
- Checked: 3 new cases in `mfa-required-roles.test.ts` fail on the old code and
  pass now (8/8). PostgreSQL/MySQL not run.

## 2026-12-30 — Application password expiry + session idle timeout (SEC-006/SEC-015, partly)

- Application passwords may expire: `POST /api/v1/auth/app-passwords` accepts
  `expiresInDays` (1-3650); omitted means never expires, exactly as before, so
  existing passwords and the WordPress compatibility route are unchanged. The
  creation answer and the list carry `expiresAt`; an expired password is
  refused like a wrong one and does not update `lastUsedAt`. New nullable
  `application_passwords.expires_at` (migrations sqlite 0028 / postgres 0018 /
  mysql 0014, locked; renumber if another migration lands first).
- Sessions record `last_seen_at` (same migrations; refreshed on use at most
  every 5 minutes, shown as `lastSeenAt` in the session list).
  `SESSION_IDLE_TIMEOUT_HOURS` (default 0, off) signs a session out after that
  many hours without use, even inside `SESSION_TTL_DAYS`: resolving an idle
  session deletes its row, and the periodic cleanup sweeps idle rows too.
  Sessions from before the column count idle time from their creation.
- Not done here: the `__Host-` session cookie name (SEC-015 second half; it
  moves a cookie name, so it needs an upgrade plan), scoped API tokens
  (tasks 142/143 beyond expiry), and an admin field for the expiry/idle
  setting (API and environment only for now).
- Verified locally (Node 24): new `tests/integration/auth-expiry.test.ts`
  failed 5/5 before, passes after; neighbours session-cleanup,
  password-reset, credential-reauth, password-change-sessions,
  server-settings (28), migrations-lock/migration-state/env-auth-config,
  openapi-drift + access-matrix pass; build ok, lint 0 errors (84 baseline
  warnings), typecheck clean, OpenAPI regen no diff. PostgreSQL/MySQL suites
  not run locally; the new test uses rawQuery so it runs on all three engines.
- Solo rebase onto the Phase 8 tip found two more things, both fixed
  fail-first: a malformed `expires_at` read as "never expires" and a malformed
  last-seen/creation time was refreshed as fresh — both now fail closed when
  they apply (new test in `auth-expiry.test.ts`, 6/6); and
  `SESSION_IDLE_TIMEOUT_HOURS` was missing from `.env.example`
  (`env-example.test.ts` caught it).

## 2026-12-30 — Jobs exactly-once: uniqueKey de-duplication and lease token (task 160, partly)

- `enqueueJob` accepts `uniqueKey` (1-200 chars, letters/digits/`:`/`.`/`_`/`/`/`-`):
  at most one job with a key waits in the queue. Enqueueing the same key
  while it is pending returns the waiting job unchanged; the unique index
  (`uq_background_jobs_unique_key`, nulls distinct on all three engines)
  decides a concurrent race and the loser reads the winner back. Claiming
  frees the key, so a recurring handler can queue its next run while it
  runs; a failed job keeps no key but still retries by status.
- The built-in singleton schedulers now pass their type as the key
  (`post:publish-due`, `content:trash-purge`, `links:check` weekly,
  `webhook:purge-deliveries`, `ai:expire-proposals`,
  `marketplace:revocations`), closing the check-then-enqueue race between
  servers. The immediate link check stays keyless so it can run ahead of
  the weekly job, as before.
- Each claim writes a fresh `lease_token`; the outcome fence matches on
  the token instead of `locked_at`, so a re-claim in the same millisecond
  still fences the previous worker out. The token is cleared on outcome,
  stale recovery and manual retry, and is never in the job DTO/API.
  Rows claimed before this change (no token) keep the `locked_at` fence.
- Migrations sqlite 0029 / postgres 0019 / mysql 0015 (next after the
  auth-expiry 0028/0018/0014; renumber if another migration lands first),
  journals and hash locks updated. No new environment variable.
- Task 160 stays partly: named queues and priority ordering are not in
  this slice.

## 2026-12-30 — Idempotency-Key stored answers for API writes (task 141, partly)

- `idempotency_keys` table (migrations sqlite 0030 / postgres 0020 /
  mysql 0016, next after the jobs 0029/0019/0015; renumber if another
  migration lands first), journals and hash locks updated, table added
  to the dialect maps so database switch/backup copy it like other core
  tables. No new environment variable; the 24-hour lifetime is a
  constant, expired rows are purged in the job worker's hourly chores
  and lazily on reuse.
- Middleware on the `/api/v1` router, active only with an
  `Idempotency-Key` header on a mutating method. It resolves the actor
  first and stores nothing for anonymous requests, so one actor can
  never replay another's answer; scope is user plus application
  password when present. The key is stored only as a sha256 in the row
  id; the request fingerprint hashes method, path (with query) and the
  body with object keys sorted, so field order alone is not a mismatch.
- Same key + same request replays the stored status/body/content type
  with `Idempotency-Replayed: true` (envelope request id refreshed);
  same key + different request is 422 `IDEMPOTENCY_KEY_REUSED`; a copy
  while the first runs is 409 `IDEMPOTENCY_IN_PROGRESS` with
  `Retry-After: 1`; a malformed key is 400 `IDEMPOTENCY_KEY_INVALID`.
  The answer is recorded before it is sent, so an immediate retry
  already finds it. Never stored: sign-in/setup, payment
  webhooks/gateways, multipart uploads, cookie-setting answers, and
  401/403/408/429/5xx (the key is freed so a fixed retry runs).
  Answers over 256 KB are not stored. An in-progress record older
  than 5 minutes is treated as abandoned and frees the key.
- Task 141 stays partly: ETags remain settings/single-post/models
  only, and anonymous/public writes (comments, forms) have no
  idempotency store by design.

## 2026-12-30 — Idempotency-Key: no-store answers are never stored (review fix)

- Review found the stored-answer middleware ignored
  `Cache-Control: no-store`, so a webhook create/rotate-secret answer
  (the signing secret, shown once) or a privacy export sent with an
  `Idempotency-Key` would have been kept in `idempotency_keys` for
  24 hours and copied into backups. The middleware now checks the
  answer's `Cache-Control` for the `no-store` directive (any case or
  position) and abandons/deletes the key instead of storing the body,
  so a retry runs again rather than replaying.
- Webhook create and rotate-secret answers now send
  `Cache-Control: private, no-store`; the preview-link answer, which
  carries a preview token, does too. The privacy export already sent
  it and is now honoured by the store.
- Fail-first integration test in
  `tests/integration/idempotency-key.test.ts`: webhook create, secret
  rotation and privacy export with a key each answer `no-store`, a
  retry is not replayed (fresh secret/id), and no stored row exists
  for those paths or contains a shown-once secret. It failed before
  the fix (no `Cache-Control` on webhook create) and passes after.
  Targeted test file only; no full suite/build run for this fix.

## 2026-12-30 — Idempotency-Key: invite answer is no-store (review fix)

- Review found `POST /api/v1/users/invite` returned `inviteLink` (the
  plain set-your-password token, valid 7 days) when email is not
  configured, without `Cache-Control: private, no-store`, so an
  `Idempotency-Key` request would have kept the token in
  `idempotency_keys` for 24 hours. The invite handler now sends
  `private, no-store` on every answer, so the key is freed and a
  retry runs again instead of replaying the link.
- Audited the other signed-in writes in `src/server/routes/` for the
  same pattern: webhook create/rotate-secret, preview-link, post
  unlock and privacy export already send `no-store`; sign-in/setup
  answers (recovery codes, application passwords, passkey options)
  are excluded from the store by path; no other route returns a
  token, secret or shown-once credential. No further fix needed.
- Fail-first integration test extended in
  `tests/integration/idempotency-key.test.ts`: invite with a key
  answers `private, no-store` with the link, a retry is not replayed
  (409, the account now exists) and also `no-store`, and no stored
  row exists for the invite path or contains the invite token. It
  failed before the fix (no `Cache-Control` on the invite answer).
  Targeted test file only; no full suite/build run for this fix.


## 2026-12-30: plugin pages: file answers, download link, form messages

- `res.file(name, text)` in plugin routes (csv, txt, json, xml, ics, up to
  10 MB). The type comes from a fixed list; it is always a download with a
  `sandbox` CSP, so plugin XML cannot run scripts on the site's address.
- Admin component `download`, and a form shows the `message` of its route.
- `mayo plugin:check` warns when the entry file calls a Node global that
  plugin code does not have (`Buffer`, `URL`, timers, `fetch`). It is a text
  search of the entry file only.
- Learned: a plugin test that uses `require()` on the entry file has all Node
  globals, so it passes for code that fails on a site. Test with
  `createPluginHarness`.
- Verified by: `plugin-file-answer.test.ts` (4 tests through a real server and
  the plugin process), lint, typecheck, build.
- Also fixed, seen in a browser: a theme printed the `seo.image` of a plugin
  page as a cover above the page (it is now for shared links only, through
  `Astro.locals.mayoImage`); the cart and checkout stand side by side only when
  the column of the theme has room, so the quantity buttons are not cut; long
  text in an admin `stats` card wraps.
- An installed theme has `MayoHead` built in, so it shows the shared picture of
  plugin pages again after the theme is built again.
- The layout change has no automated test; it was measured in a browser at
  column widths from 640 to 1200 px and at screens of 390, 1024 and 1366 px.

## 2026-12-30: two newer unit tests run on Windows

- `admin-phone` built its folder from `URL.pathname` (`C:\\C:\\...` on
  Windows); it uses `fileURLToPath` now. `cli-v2` deleted a folder whose
  database was still open; it closes the database first.
- Verified by: both files pass on Windows. The full suite on Windows with
  SQLite had 2,800 passed and these 6 failed before the repair.

## 2026-12-30 — Media trash: restore and retention purge (task 63, partly)

- `media_assets.deleted_at` (migrations sqlite 0031 / postgres 0021 /
  mysql 0017, next after the idempotency 0030/0020/0016; renumber if
  another migration lands first — journals, hash locks, file names and
  the migration-state fixture move together), index
  `idx_media_deleted_at`, column in all three dialect schemas. No new
  environment variable.
- Deleting now trashes: `DELETE /api/v1/media/:id` and bulk-delete set
  `deleted_at` and keep the bytes, so restore is exact and an embed
  that still names the file keeps working until purge. Trashed files
  are hidden from the library list, stats totals, folder counts,
  admin search, WP-compat media, AI/MCP media lists and the dashboard
  count; `GET /api/v1/media?trashed=1` lists the trash, answers carry
  `deletedAt`, stats report `trashed`, and trashed bytes still count
  toward the media quota. Editing/replacing/cropping a trashed file
  answers 409 `MEDIA_TRASHED`; bulk alt and folder moves skip it.
- Restore: `POST /api/v1/media/:id/restore` and `bulk-restore`
  (`media:delete`), Admin → Media gains a Trash view with restore and
  delete-forever (single and bulk). Permanent delete only from the
  trash (`?permanent=1` / `{ permanent: true }`, else 409
  `MEDIA_NOT_TRASHED`); `?force=1` still skips the in-use refusal, and
  `delete_attachment` now fires on purge only, not on trashing.
- The daily `content:trash-purge` job also purges media trash past the
  same `trash_retention_days` setting (30 default, 0 = never), one
  batch of 100, skipping any file content still references so the
  purge never breaks a page on its own. Re-trashing keeps the original
  `deleted_at`; the purge delete is guarded on still-trashed, so a
  racing restore wins.
- Listing the trash needs `media:delete` (403 otherwise): the library list
  is open to every role that reads posts, taken-down files are not.
- Fail-first: new `media-trash` integration suite 5/5 failed before,
  5/5 after. Task 63 stays partly (direct S3 upload flow is 74/75).

## 2026-12-30: daily-use editor UI + setup test email (tasks 57/70/71, partly)

- Editor UI for the lifecycle APIs that had none: `EditorialPanel` in the
  post editor sidebar takes the advisory edit lock on open, renews it every
  45s (server TTL 90s), releases it on close, and warns by name on a 409
  `POST_LOCKED` without blocking typing (the save conflict check still
  protects the post). Assignment panel (person picker, note, due date in
  the site time zone, clear) and scheduled-change panel (plan from the
  current editor text at a future site-zone time, replace, cancel).
  Revision compare in the history card: older vs newer or the current
  version, readable change lines (title, changed/added/removed blocks by
  their text, field changes), unchanged blocks left out.
- New `GET /content/:postType/:id/assignment/candidates`: active people,
  id + display name only (never email), same `posts:update` + edit-access
  rule as the assignment, so the picker works without `users:manage`.
  Access matrix and OpenAPI regenerated.
- Content list calendar view (task 70): List/Calendar toggle; the calendar
  shows scheduled items (first 100, soonest first) on a Sunday-start month
  grid grouped by site-time-zone day, click to open in the editor.
- Setup wizard test email: "Send a test email" on the admin step calls
  `POST /setup/test-mail` (setup code, rate limited to 5/minute, locked
  after install). It sends only through the mail server already configured
  on the server (`SMTP_*`/config); a host or password in the request body
  is ignored, so it cannot be used as an open relay. No mail server:
  400 `EMAIL_NOT_CONFIGURED` pointing to Settings -> Email after install.
- Tests first: `tests/unit/admin-editorial-ui.test.tsx` (10, failed before
  the components existed); candidates and test-mail cases added to
  `content-lifecycle` (12) and `setup-api` (6). Verified: those suites
  plus content-list-pages, setup-site-url, openapi-drift, access-matrix
  pass; admin + server `tsc` clean, astro check 0, eslint 0 errors on
  changed files (1 pre-existing warning). Full suite, build, PostgreSQL/
  MySQL and a real-browser check not run here.
- Still open: autosave offer UI (57), review-comments UI (70), calendar
  beyond scheduled items (assignment due dates have no list endpoint).

## 2026-12-30 — posts.parent_id foreign key (task 61, partly)

- Migrations sqlite 0032 / pg 0022 / mysql 0018: `posts.parent_id` FK
  `ON DELETE SET NULL` + `idx_posts_parent`, orphan/self parents cleared
  first. SET NULL is only the backstop; app re-parenting on single/bulk
  delete is unchanged. SQLite rebuilds the table, so `runMigrations` now
  switches `foreign_keys` OFF around the migrator (pragma is a no-op inside
  Drizzle's transaction; with keys ON the rename rewrites child-table
  references and the drop cascade-deletes `post_terms` etc.), back ON after,
  and checks the parent key. Schemas, journals and locks updated.
- Revision restore: a snapshot featured image or parent that no longer
  exists, is another post type, or would make a cycle restores as null
  (checked inside the restore transaction), like deleted terms already did.
- JSON import writes parent links in a second pass (child-before-parent
  exports, self/cycle links import as no parent); WXR XML import never sets
  a parent. Other post writers already validate or write null.
- Tests: `tests/unit/posts-parent-fk.test.ts` (orphan/self cleanup, terms
  kept through the rebuild, dangling insert refused, raw delete SET NULL)
  and `tests/integration/posts-parent-fk.test.ts` (delete re-parents,
  restore with deleted parent/featured image, restore cycle parent);
  migration-state fixture moved to 0032. PG/MySQL proof is the database CI
  jobs (no local servers).
- Still open in task 61: drag reorder / taxonomy UI. Other parent columns
  without FKs (`terms.parent_id`, `comments.parent_id`,
  `media_folders.parent_id`, `media_assets.folder_id`) were not touched:
  each delete path needs verifying first, so they stay a named leftover.
- CI fix: suite/postgres/mariadb failed only the raw-sqlite ratchets (the
  parent-key check added two `.prepare().all()` calls in `db/migrate.ts`);
  it now reads the rows from `pragma()` instead, so no count grows. The
  WordPress API parent now runs the same reference check as the content API
  (unknown, cross-type, self or cycle parent is a 400, not stored).
## 2026-12-30 — QA P1 leftovers: revisions, Gujarati import, MFA surfaces, backup GFS/pending
- Revision restore drops a featured image/parent that no longer holds
  (deleted, trashed, wrong type, cycle) instead of a 500; featured-image
  writes refuse trashed media. Future-dated `published` becomes
  `scheduled` on create/PATCH/bulk. Duplicate drops password hash/sticky,
  bounds title/slug, fires save/transition hooks. Bulk delete + trash
  purge clear lifecycle/expiry/schedule state; bulk status fires
  `transition_post_status` and clears stale plans on trash/unpublish.
- Scheduler: scheduled changes clear only after the guarded write lands
  (failure keeps the plan, per-item isolation); expiry validates its
  action and fires save_post + FTS removal; scheduled publish holds when
  the author account is inactive, with a visible schedule failure.
  Edit-lock/review-comment read-then-write is serialised per post in
  process (multi-server lock remains advisory).
- Imports: `slugifyImportedSlug` decodes percent-encoded Gujarati
  `wp:post_name`/term nicenames/permalinks to Latin slugs (WXR + generic);
  slugify gains Om and joiner handling. Auto-slug collisions use random
  suffixes, not the clock.
- MFA enrolment pending now also counts as visitor on the public site
  (route resolver), maintenance bypass and customiser preview.
- Backup: GFS retention (`selectGfsKeep`/`pruneBackupsGfs`, scheduler
  wired), offsite pending sidecar + hourly retry + destination health on
  `GET /tools/backups`, `docs/disaster-recovery.md` runbook. Clone/URL
  rewrite and the DR smoke test remain open.

- 2026-12-31 QA fix (PR #570, local only): revision-restore featured-image/
  parent checks moved inside the restore transaction; per-post serialise
  map entry dropped on settle (no unbounded growth); GFS backup pruning
  now honours the owner retention cap (newest/protected/young pre-* kept)
  with a cap test; revision-restore test writes variantsJson (NOT NULL on
  PostgreSQL). Build pass; backup-offsite + content-lifecycle 22/22 on
  SQLite; typecheck 0, lint 0 errors. PostgreSQL/MySQL proof is CI.

## 2026-12-31 — PR570 fix: pending offsite copies are capped
- The pending-offsite list was uncapped and every entry protected its file
  from pruning, so a long bucket outage kept every daily backup forever
  and defeated GFS retention and the owner cap. Now at most
  `MAX_OFFSITE_PENDING` (10) newest entries are kept, on record and on
  read; `pruneBackupsGfs` drops oldest pending files once plain GFS keeps
  are gone rather than exceeding the owner cap, `pruneOldBackups` prefers
  pending files inside the cap but never past it, and pending entries for
  pruned files are removed so destination health stays honest. Snapshot
  backups still always kept (scan A8).
- Tests: backup-offsite unit test gains pending-cap, GFS-cap-with-pending
  and plain-prune-cap cases. Failed before, pass after;
  backup-offsite + updater 40/40.

## 2026-12-31 — PR570 fix: pruning never deletes the newest/new backup
- `pruneOldBackups` filled the retention cap with pending-offsite files
  first, so with at least `maxRetained` pending copies a just-created
  manual backup was pruned by its own creation and then failed ENOENT.
  It now always keeps the newest backup and an optional `keepFileName`
  (passed by both backup creators, covering clock moves and same-second
  ties) before pending files fill the remaining cap; snapshot backups
  still sit outside the cap.
- Tests: backup-offsite gains newest-survives and just-created-survives
  cases. Both failed before, pass after.
## 2026-12-30: shared admin list contract (task 54, partly)
- New shared `AdminList` component: page sizes 20/50/100, sortable headers
  with `aria-sort`, bulk bar with select-all-matching (honestly capped at
  the bulk endpoint's 200 ids, labelled in the UI), and a bulk result
  summary naming every failure reason with its count.
- Content list: page size in the address (`?perPage=`), sortable
  Title/Updated headers, select-all-matching. Users list: server `?roleId=`
  filter (unknown role is a 400, never silent-all) plus role filter and
  page size in the UI. Comments: new `POST /api/v1/comments/bulk`
  (per-item results, same hooks/cache invalidation as single-item routes)
  with checkboxes, bulk bar and page size in the UI. Media keeps its grid
  with load-more and existing bulk actions; the table contract does not
  fit a media grid.
- Verified: new unit 5/5 + integration 2/2; neighbours content-list-pages,
  users-paging, content-bulk pass; lint 0 errors, typecheck and build
  clean. Browser click-through and PostgreSQL/MySQL not run locally.
- Still open on 54: content author-filter UI (server ready), users bulk
  actions (needs its own safety design), saved views / bulk job over 200
  (task 56). Task 54 stays partly.
## 2026-12-30: notification centre (tasks 79/80, partly)
- Migration `0033_notifications` (PostgreSQL `0022`, MySQL `0018`, journals
  and lock hashes updated, schema parity kept): `notifications` bell rows
  plus `notification_preferences` per person and category (system, jobs,
  comments, updates; in-app on/off, email instant/daily-digest/off,
  defaults in-app on and email instant).
- `notify()` honours preferences (off in-app and by email creates no row),
  records mail failure instead of throwing, drops off-site links, and every
  email carries a signed one-click unsubscribe that works without login
  and can only turn that category's email off. Daily digest job
  `notifications:digest` sends one mail per person and never re-sends.
- Producers wired: automated backup failure to `settings:manage` holders,
  dead job to super-admins (bell even when mail is not configured; hourly
  throttle kept), new comment to the post author (replaces direct mail).
  Admin bell in the top bar with unread badge, mark read/all and
  preference toggles. OpenAPI regenerated.
- Verified: new integration 5/5 (bell+email, isolation, digest, off,
  unsubscribe signature, anonymous refused); background-jobs 11/11;
  schema-parity and migrations-lock pass; lint 0 errors, typecheck and
  build clean. PostgreSQL/MySQL suites and browser click-through not run
  locally — CI database matrix must prove the migration.
- Still open: updates/orders producers, HTML email templates, pruning old
  read rows, plugin notify API (permission design). Tasks 79/80 stay partly.

- 2026-12-31 QA/CI fix (PR #571, local only): preference save is an upsert
  (no select-then-insert race); digest stays waiting when no mail server
  is configured instead of being marked failed/lost, and a category
  switched to email-off after queueing is not emailed; 'notifications'
  reserved as a core API segment (plugin slugs + core prefixes, REST
  reference row, admin-phone test updated for the sortable header); MySQL
  notifications migration statements separated with the statement
  breakpoint and re-hashed in the lock file; changelog entries added.
  Build pass; notifications/admin-list/background-jobs + admin-phone,
  admin-list-contract, plugin-reserved-slugs, migrations-lock,
  migration-state, schema-parity, openapi-drift 50/50 on SQLite.
  MySQL/MariaDB/PostgreSQL proof is CI. Still to land with later PRs:
  digest on the scheduler registry (572) and scoped-credential bell
  guard (573).
## 2026-12-30 — Scheduler registry with site-timezone cron (task 162)
- New `services/jobs/scheduler-registry.ts`: the five wall-clock recurring
  tasks (trash purge daily 02:30, webhook delivery purge 03:00, AI
  proposal expiry 03:30, marketplace revocations 04:00, external link
  check Mondays 03:30) are registered with 5-field cron expressions read
  in the site time zone (Settings → Reading `timezone`, unknown = UTC).
  The old "every N hours from server start" re-queue helpers
  (`scheduleNextTrashPurge`, `scheduleNextWebhookPurge`,
  `scheduleNextRevocationJob`, `scheduleNextLinkCheck`,
  `scheduleProposalExpiry`) are deleted; handlers finish through
  `completeScheduledTask`, startup through `ensureScheduledTasks`.
- DST rules: a nonexistent spring-forward time (02:30 Europe/Berlin)
  runs once that day shifted forward by the gap (03:30); a repeated
  fall-back time runs once at its first occurrence. After downtime a
  missed task runs once (latest missed occurrence), never once per
  missed day. One waiting scheduled job per task (`uniqueKey` = task
  id); state (enabled, last scheduled occurrence, last run) in
  site_settings `scheduler_task:<id>`, no migration, no new env var.
- API/UI: `GET /api/v1/tools/jobs/scheduled`,
  `POST …/scheduled/:id/run` (manual job, schedule unchanged) and
  `POST …/scheduled/:id/enable` (`settings:manage`, audited; disabling
  cancels the waiting job, re-enabling queues the next future run with
  no catch-up for the disabled period). Tools → Background jobs lists
  each task with cron, time zone, next/last run, Run now and
  Enable/Disable. OpenAPI regenerated; access-matrix fixture updated
  (all three routes deny anonymous/subscriber/custom-role probes).
- Changing the site time zone re-queues a future waiting job at the new
  wall-clock time on the next ensure (startup). A waiting job queued by
  the old interval code is left to run once, then the registry takes
  over. The every-minute `post:publish-due` chain and the interval
  backup scheduler are not wall-clock tasks and are unchanged.
- Tests fail-first (unit suite red: registry module missing), then
  green: unit scheduler-cron 6/6 (Berlin spring/fall DST, Kolkata,
  steps/ranges/lists, bad expressions, unknown zone) and integration
  scheduler-registry 5/5 (queue once at site-zone time, catch-up once,
  completion vs manual, API run-now/disable/enable/404/400/anon,
  time-zone change re-queue). Neighbours jobs-v2, scheduler-job-chain,
  jobs-exactly-once, background-jobs, schedule-reliability 33/33.
  Build ok, lint 0 errors (86 pre-existing warnings, none in touched
  files), typecheck clean. Admin UI not browser click-tested; full
  suite and PostgreSQL/MySQL suites not run locally.

## 2026-12-31 — PR572 fix: notification digest on the scheduler registry
- QA over PRs 569-576 merged together found the notification digest (571)
  never ran once the registry (572) replaced the old schedule-next chain:
  it was not a registry task. `notifications:digest` is now registered
  (daily 08:00 site time), its handler completes through
  `completeScheduledTask`, and the old `scheduleNextNotificationDigest`
  chain is removed. Ensuring the schedule also cancels a stray waiting
  job for a disabled task, so a disabled task cannot still run.
- Test: scheduler-registry integration test gains the digest registration,
  its 08:00 site-zone queueing, and the disabled-task cancellation.
## 2026-12-30 — Scoped API keys / Bearer tokens (tasks 142/143)
- `POST /api/v1/auth/api-tokens` creates `mayo_pat_…` Bearer tokens: shown
  once, SHA-256 hash at rest, scopes required (subset of the owner's
  permissions; super-admin may grant any known permission or `model:…`
  scope), 90-day default expiry, max 365, last-used time/IP (truncated),
  revoke, and rotate (`POST /api/v1/auth/{app-passwords,api-tokens}/:id/rotate`;
  the old secret dies at once, an expired Bearer token gets a fresh 90 days).
  Application passwords accept the same optional `scopes` and rotation;
  omitted scopes keep the legacy full-owner access exactly as before.
- Enforcement: effective permissions are owner ∩ scopes, recomputed per
  request, so demoting the owner shrinks the credential immediately. A scoped
  credential presents role `scoped-token`, never the owner's role — many
  routes check `roleId === 'super-admin'` directly and would otherwise bypass
  the scopes. Missing scope answers 403 `TOKEN_SCOPE` from
  requirePermission/requireAnyPermission; expired/malformed expiry or
  malformed stored scopes fail closed with 401. Dangerous scopes
  (`users:manage`, `settings:server`, `plugins:manage`) are granted only when
  listed explicitly, and creation/rotation already require the current
  password again. Credential lists and management are browser-session only
  (also on the WP-compat route); credentials are rate-limited to
  600 requests/minute each. Audit actions added for create/rotate/revoke.
- Storage: `application_passwords` gains `kind`, `scopes_json` (null =
  legacy unscoped), `last_used_ip`, and a `token_hash` index (migrations
  sqlite 0029 / postgres 0019 / mysql 0015, locked; renumber if another
  migration lands first). Admin → My account gains scope checkboxes, expiry,
  Bearer choice, rotate/revoke and last-use display. OpenAPI gains the
  `apiToken` Bearer scheme (regenerated).
- Verified locally (Node 24): new `tests/integration/scoped-api-keys.test.ts`
  7/7 (prefix/hash-at-rest/90d, TOKEN_SCOPE on POST /content/post, super-admin
  surface refused, unknown/empty scopes and >365d refused, expiry 401,
  rotate kills old, scoped Basic, legacy unscoped unchanged, malformed scopes
  fail closed, revoke, owner demotion shrinks, editor cannot grant
  users:manage); neighbours auth-expiry + credential-reauth 9/9,
  migrations-lock/migration-state/schema-parity/schema-for/openapi-drift
  20/20; eslint on changed files 0 errors. Not verified: full build/typecheck
  (OOM in this shared VM during `tsc`; dist copied from the parent branch for
  the integration run), PostgreSQL/MySQL migration run, admin screen in a
  browser. Service accounts as separate non-human users (task 142 wording)
  are not built: a scoped token owned by a dedicated user covers the use.

## 2026-12-31 — PR573 fix: scoped-token build, bell guard, expired rotation
- QA over PRs 569-576 merged together found PR573 did not typecheck
  (`AuthenticatedUser` import dropped in the auth middleware), a scoped
  credential could read/change the notification bell and preferences
  (571 routes need no permission, so no scope was checked), and rotating
  an expired application password returned a secret that was already
  dead. All three fixed: import restored, `scopedCredentialRefused`
  guard on the bell/preference routes (session and legacy unscoped app
  passwords still pass), expired Bearer rotation gets a fresh 90 days
  and an expired app password loses its expiry.
- Tests: scoped-api-keys integration test gains the bell/preference
  refusal (with session and legacy passes) and expired-rotation cases
  for both credential kinds.
- Cherry-picked onto the PR573 head alone (2026-12-31): the notification
  routes are not in this head (they arrive with the notification-centre
  PR), so `scopedCredentialRefused` lands here unused and the bell
  refusal test is held back; whichever PR merges second must attach the
  guard to the bell/preference routes and restore that test.

## 2026-12-31 — PR573 fix: scoped credentials follow the owner role for MFA
- A scoped credential presents roleId `scoped-token` so direct role checks
  cannot bypass its scopes, but that also hid its owner from the
  `mfa_required_roles` gate: a super-admin without two-factor enrolment
  could still use a scoped token everywhere its scopes allowed.
  `CredentialUser` now carries `ownerRoleId`, `mustEnrolMfa` checks it,
  and the auth middleware strips it from the session user so routes never
  see the owner role.
- Tests: mfa-required-roles integration test gains scoped Bearer and
  scoped Basic credentials that work while the owner role is unlisted and
  get `MFA_ENROLMENT_REQUIRED` once it is listed. Failed before (200),
  passes after; mfa-required-roles + scoped-api-keys 18/18.

## 2026-12-31 — PR573 CI: suite shard 4 and e2e fixes
- Suite shard 4 failed in audit-actions-table: the new audit rules
  (`app_password.rotated`, `api_token.created/rotated/revoked`) had no
  plain-words entries in `AUDIT_ACTIONS` (admin/readable.ts). Added all
  four; the test failed before and passes after.
- E2E failed in accessibility (my account): the dense flex-wrap scope
  checkboxes were 13px touch targets too close to their neighbours
  (axe target-size, serious). The scope list is now a 1/2/3-column grid
  with 24px rows and 16px checkboxes; the Bearer checkbox matches.
- Verified locally: scoped-api-keys + mfa-required-roles 17/17, auth
  neighbours (csrf/expiry/rbac/credential-reauth/plugin-route-auth/
  access-control-review) 24/24, shard-4 neighbours incl.
  audit-actions-table, build OK, accessibility + flows e2e with only
  the my-account failure before the fix and my-account passing after,
  eslint on changed files 0 errors.
- Still open: `scopedCredentialRefused` remains unused in this head —
  the notification bell/preference routes arrive with the
  notification-centre PR (571), so whichever merges second must attach
  the guard there and restore the bell refusal test (see above).
## 2026-12-30 — Canonical host and path (task 119, partly)
- `canonicalHostRedirect`/`canonicalPathRedirect` in
  `services/content/canonical-url.ts`, wired in `app.ts`: the `www`/bare
  twin of the configured `SITE_URL` host, and plain http on that host,
  answer one 301 to the canonical address (path/query kept, target built
  from `SITE_URL` alone, never the Host header). Only that twin moves —
  staging/preview/extra domains are untouched — and admin/API/setup/
  uploads are exempt so a wrong `SITE_URL` cannot lock the owner out;
  feeds, sitemap and robots.txt do move. A proxy that already terminated
  the canonical scheme (`X-Forwarded-Proto`) does not loop when
  `TRUST_PROXY` is off; the header can only skip the scheme hop.
- Public paths typed with capitals, a trailing slash or doubled slashes
  301 to the lowercase path, after the owner's redirect rules and
  developer/no-code routes (case-sensitive paths there keep working) and
  before the page cache/theme. Percent-encoded bytes are not folded.
- Deleted-post tombstones: no table and no 410, per the owner's
  2026-12-29 answer (deleted post = 404). The themed 404 already sent
  `X-Robots-Tag: noindex`; the owner-settings test now asserts it, and a
  slug can be reused after a permanent delete. Manual 410 rules in the
  redirect manager are unchanged.
- Task 119 stays partly: a themed 500 page is not in this slice (the
  global error handler still answers JSON), and tracking-parameter
  stripping stays on the canonical link only, not on redirects.
## 2026-12-30 — Regex redirects (task 118, partly)
- `redirects.is_regex` (migrations sqlite 0032 / postgres 0022 / mysql
  0018, renumbered on rebase after media trash took 0031/0021/0017),
  journals and hash locks updated, column in all
  three schemas. API create/update take `isRegex`; the admin form and
  edit dialog have a Regular expression checkbox and list badge; CSV
  export gains a `regex` column after `hits` and import reads it
  (header-aware, old 3-column files still import, exported files import
  back); the AI `list_routes` tool carries `isRegex` so a pattern is not
  mistaken for a path. Creating a regex rule drops the whole page cache.
- Safety limits, because a pattern runs in-process on visitor-chosen
  paths with no way to interrupt it: anchored `^/…$`, at most 200
  characters, 9 capture groups, 24 quantifiers/choices, no
  backreferences or lookarounds, and no quantified group whose insides
  contain a quantifier or a choice (`(a+)+`, `(.*)*`, `(a|aa)+` refused).
  Reserved literal prefixes are refused and reserved request paths never
  reach the matcher. At most 100 regex rules; exact rules always win,
  patterns run oldest first, and only paths within the 300-character
  source cap are tried. A stored pattern that no longer validates never
  matches.
- Targets: `$1`..`$9` only for groups that exist, never where a capture
  could choose the scheme or host (`$1`, `/$1`, `https://$1…` refused);
  captures are encoded segment by segment (`?`, `#`, backslash cannot
  inject) and the substituted target is re-validated per request.
  Loop checks follow exact chains and regex rules with a sample capture,
  so a target matching its own pattern is refused; a loop that only
  closes for some other capture value is left to the browser limit.
- Slug-change auto-redirects consider exact rows only; an exact rule
  still wins over a pattern that also matches the old address.
- Task 118 stays partly: the rest of phase 7 (116, 120-132) is
  untouched, and PostgreSQL/MySQL migration runs and the admin screen
  click-through are not verified locally (no live DB/browser here).

## 2026-12-31 — PR574 fix: sequential unbounded quantifiers in regex redirects
- Review found `^/(.*)-(.*)-(.*)-(.*)-(.*)!$` passes validation and stalls
  on a long failing path: each sequential unbounded quantifier multiplies
  the ways the path can be split between segments. `validateRegexPattern`
  now allows at most 2 unbounded quantifiers (`*`, `+`, `{n,}`, and bounded
  repeats past 32, which behave the same) in sequence on any one
  alternation branch, caps choices at 12 (repeated ambiguous groups stall
  the same way), and regex rules only run on paths up to 200 characters
  (`MAX_REGEX_MATCH_PATH_LENGTH`, was 300; exact rules still match longer).
- Tests: redirect-regex unit test gains refusal cases (3-5 sequential
  unbounded, large bounded, per-branch alternation), allowed cases (2
  unbounded, small bounded, one per branch) and a timing check on the
  worst allowed pattern against a 200-character failing path. The new
  tests failed before the fix and pass after (11/11).

## 2026-12-31 — PR574 fix follow-up: bounded repeats count too
- Review found the entry above left a hole: bounded repeats at or below 32
  were not counted, so `^/(.*)(.{0,32})(.{0,32})(.{0,32})(.{0,32})(.*)!$`
  passed validation and took ~40s on a 200-character failing path. The
  sequential cap now counts every variable-length quantifier (`*`, `+`, `?`,
  `{n,}`, and `{n,m}` with n != m, however small the range — enough small
  repeats in sequence multiply the splits the same way), still at most 2 per
  alternation branch (`MAX_SEQUENTIAL_VARIABLE_QUANTIFIERS`, renamed from
  `MAX_SEQUENTIAL_UNBOUNDED_QUANTIFIERS`). Only exact repeats (`{4}`,
  `{4,4}`) stay free, since they cannot change how a path is split; lazy
  markers (`.*?`, `.{0,32}?`) are not a second quantifier. Deliberate
  trade-off: a pattern with three `?`/`{n,m}` segments is now refused even
  when each range is tiny, and a stored rule that no longer validates never
  matches (existing load behaviour).
- Tests: two new redirect-regex cases (every variable-length form counts,
  incl. the reported pattern, `{0,1}`/`{1,2}`/`{2,3}`, twenty `.{0,2}`,
  three `?`, per-branch bounded repeats, exact repeats still allowed; and a
  timing case proving the reported pattern is refused at validation in
  under 1s without being run, while the worst allowed bounded pattern
  `^/(.*)(.{0,32})!$` answers a 200-character failing path in under 1s).
  Both failed before the fix (2 failed / 11 passed) and pass after (13/13);
  eslint on the two changed files and `tsc --noEmit` (server project) clean.
  Integration redirect patterns in the suite use at most 2 variable-length
  quantifiers, so none needed changing; the integration suite itself was
  not re-run locally (needs a built dist).
## 2026-12-30: CORS profiles and WordPress compatibility matrix (task 144, partly)
- CORS: `CORS_ORIGIN` is now the credentialed admin profile and new
  `CORS_PUBLIC_ORIGIN` a read-only, never-credentialed public profile
  (GET/HEAD/OPTIONS, no write preflight, no CSRF exemption). Both are
  validated exact-origin lists in Settings (422) and the environment
  (startup stops on a wildcard/malformed entry instead of ignoring it);
  development localhost front ends join the admin profile and configured
  origins are honoured in development too.
- WordPress compat: one code matrix (`routes/wp-compat.ts`, 30 supported +
  34 known-unsupported rows) drives the discovery index (now with `:id`
  routes), `docs/reference/wp-compat-matrix.md`, and a 501
  `mayo_not_implemented` envelope for known-but-unsupported routes;
  unknown addresses keep the 404 `rest_no_route` envelope.
- Verified: new unit cors-profiles 6/6, integration cors-profiles 4/4,
  wp-compat-matrix 5/5 (calls every matrix route); neighbours
  cors-origin-csrf 3/3, wp-v2-api 13/13, wp-v2-writes 5/5, env-docs 2/2,
  settings-registry 6/6, server-settings 10/10; eslint on changed files
  0 errors (2 pre-existing warnings); server tsc clean; astro + admin
  build ok (full build's tsc step was OOM-killed once under parallel load,
  then passed standalone). Not run: full suite, PostgreSQL/MySQL (no DB
  change), Node 26, Windows/macOS.
- Still open in 144: shared adapter `test()` contract for
  mail/storage/AV/search, and MCP `mcp:write` scope for destructive tools
  (needs scoped tokens, task 143; the audit row already exists). Task
  stays partly.
## 2026-12-30 — Release notes: changelog gaps for the next version filled
- `CHANGELOG.md` `[Unreleased]` now covers the merged core work that had
  no entry: broken links, jobs endpoints, webhooks v2, media library v2,
  privacy export/erasure, redirects 307/308/410 + 404 log, structured
  data/signed downloads, content lifecycle, generic import, owner
  settings (embeds, webhook auto-disable after 10, AI budget, sanitized
  SVG), editor/phone/S3-presigned/CLI, sample-import and author-archive
  fixes, media replace addresses, setup/Docker re-run safety, and the
  extension-API surface. Final behaviour only where a later change
  replaced an earlier one (SVG, webhook default, feeds).
- Breaking/Changed/Security/Upgrade-notes sections added: list paging
  and 400 filter validation, hierarchy/reference 422s, plugin key
  charset, theme semver on upload; media safety and deep-nesting
  rejection; broken-link checker address guards; migrations 0026-0031,
  trash/embeds/webhook/AI-limit defaults, new env vars.
- Wording checked against the code: the content list keeps sorting and
  filters in the address (no saved views), ETags cover more than
  settings/single-post, and a malformed stored expiry fails closed.
- `docs/release-notes-next.md` expanded to match (same defaults and
  known limits). No version bump, tag or publish: the version is still
  0.1.0 and the first scripted release must be a newer minor.
## 2026-12-31 — Core privacy, backup/DR and public-cache batch (tasks 120/121/122/126/127/128/165/166, 82)
- Privacy: comment IP retention and spam/trash comment retention settings
  (default 0 = keep, daily sweep, Settings -> Privacy), per-crawler AI
  blocking in robots.txt (master switch still blocks all), and plugin
  export/erase failures reported in the API, CLI and admin instead of
  silent success. Left: consent categories, visitor-cookie-after-decline
  decision, free plugins implementing the privacy hooks, llms.txt.
- Backup: GFS retention (daily 7 / weekly 4 / monthly 6) in the scheduler,
  off-site pending-copy retry with destination health sidecar,
  `backup:rewrite-origin` clone address rewrite (dry-run counts, whole
  origin only), and `docs/disaster-recovery.md`. Left: admin clone UI and
  health surface, automated RTO smoke test.
- Public cache: ETag + 304 revalidation on cached pages and public
  s-maxage headers; installer no longer seeds the dead
  `permalink_structure` setting (task 82). Left: speed budgets, CDN tag
  invalidation, ETag on first render.
- Verified locally with targeted suites, build and typecheck; full suite,
  PostgreSQL/MySQL, cross-OS and browser checks are for CI.
## 2026-12-31 — Core ops/data batch: model plan, sitemap exclusion, job inspector/alert, diagnostics API (tasks 149/117/161/163/164, partly)
- `planModelUpdate` + `POST /schema/models/:slug/plan`: same validation/DDL
  plan/impact/refusal checks as `updateModel`, blockers returned instead of
  thrown; applies nothing. Duplicate/too-long checks refactored to shared
  blocker helpers so plan and apply cannot drift.
- `sitemap_excluded_post_types` setting (Settings -> Reading): excluded
  types' posts/archives/hreflang leave sitemap.xml together.
- `GET /tools/jobs/:id` inspector (redacted payload, JobsCard Details),
  `jobs_oldest_pending_alert_minutes` setting (default 60, 0 off) with
  `oldestPendingAlert` in job stats and a JobsCard warning.
- `GET /tools/diagnostics`: scrubbed support bundle + checks + job counts.
- Settings catalogue, OpenAPI and access matrix regenerated. New
  `core-ops-data` integration tests (4) plus sitemap, jobs-v2,
  access-matrix, settings-registry and openapi-drift neighbours pass;
  server + admin tsc and eslint on changed files clean. Full suite,
  PostgreSQL/MySQL, Windows/macOS and real-browser checks not run.
- Still open: 149 safe type conversions, per-table snapshot and
  `models:rollback`; 117 per-model flag is a site setting, not a field on
  each post type; 163 fuller monitoring page; 164 readiness already
  `/readyz`, bundle is API + CLI only.
## 2026-12-31 — Editor/media leftovers batch (tasks 57, 64, 70, U25)
- Task 57: the editor now uses the per-user server autosave API for every
  status (PUT every 30s while dirty), replacing draft PATCH autosave that
  could silently change the slug and made no revision. On open, a differing
  autosave is offered back (stale warning when the post changed since);
  typing does not overwrite the offer until it is answered; discard deletes
  it. Retention setting already existed; missing-alt list already existed.
- Task 70: review-comments UI (add/resolve/reopen, open count) and end-date
  UI (set/change/remove, draft or archived, site time zone) in the editor
  sidebar, over the existing lifecycle APIs.
- Task 64: media upload queue (sequential, XHR progress, cancel, retry, one
  failure does not stop the rest) and the media quota as a real setting
  (`media_quota_mb` / `mediaQuotaMb`, 0 = no limit; schema, registry,
  catalogue and Settings → Writing field agree).
- U25: setup wizard keeps step + safe fields in sessionStorage across a
  reload; password, setup code and database URL are never stored.
- Verified locally: new `core-editor-media-batch` unit tests 13 (written
  first, failed before the helpers existed), neighbours editorial-ui,
  editor-work-kept, settings-registry, media-failures, media-paging (44
  total with the new file), integration `content-lifecycle` 12, typecheck
  clean, eslint clean on changed files, build passes, OpenAPI regen no
  diff, settings catalogue regenerated. Full suite, PostgreSQL/MySQL,
  Windows/macOS and a real-browser check not run here.
- Still open: saved views / select-all-matching / page-size (54/56, list
  contract work elsewhere), media_usage table (63), block registry (59),
  reusable blocks (69), more blocks (67), oEmbed depth (72/73), S3 direct
  upload (74/75), import leftovers (76/77), admin languages (81).
## 2026-12-31 — Jobs priority/queues, SEO fields + guidance, plugin diagnostics, API 405/OpenAPI depth (tasks 160/116/129/134)
- Migration (provisional numbers, renumber after the batches ahead of it):
  sqlite 0036 / mysql 0022 / pg 0026 `jobs_priority_seo_fields` —
  `background_jobs.priority/queue` + queue index, `posts.canonical_url/
  seo_robots`, `terms.seo_title/seo_description/canonical_url/seo_robots`.
  Journals, locks and the migration-state fixture moved with it.
- Jobs (160): enqueue `priority` (-100..100) + `queue` (validated), claim
  order priority → runAt → createdAt, `processNextJob`/`drainJobQueue`/
  `listJobs` queue filter, stats `byQueue`, `GET /tools/jobs?queue=`.
  Per-queue concurrency registry in code (`setQueueConcurrency` 1-8, a queue
  drain uses it unless the caller passes its own); no admin setting and no
  `POST /tools/jobs/process` queue/concurrency body yet.
  Inspector/metrics were already prepared in a parallel batch, not redone.
- SEO (116 remainder; seoTitle/seoDescription/ogImage already existed):
  closed robots set + canonical validation in `shared/seo.ts`, description
  fallback chain, content + terms API round-trip, public DTO, `getRouteSeo`
  sets `mayoCanonical`/`mayoRobots` (re-checked), MayoHead robots meta,
  sitemap excludes noindex posts and term archives. Editor canonical +
  robots fields.
- Guidance (129): pure `shared/seo-guidance.ts` (preview + checks with
  fixes, no score) and an editor panel reading headings/alt/links from the
  block JSON.
- Plugin diagnostics (134): declared vs approved permissions and pending
  plugin jobs in the API and dialog. Health persistence, diagnostics logs,
  RPC quota and max-active guard already existed; dead plugin jobs are
  still dropped by the scheduler, so no dead-letter history is shown.
- API contract (QA5): 405 + `Allow` for known `/api/v1` addresses (OpenAPI
  inventory; dynamic plugin routes and `/wp-json` keep 404), OpenAPI
  documents sent status codes, webhook non-2xx keeps the receiver body.
  Models rollback (149) not done: no per-table snapshot exists to roll
  back to, and the parallel batch already added the plan endpoint.
- Verified locally (SQLite): new unit 5 + integration 5 (failed first),
  neighbours jobs-v2/background-jobs/jobs-exactly-once/webhooks/sitemap/
  sitemap-feeds-v2/seo-step3/seo/openapi-drift/migration-state/
  migrations-lock/admin-plugin-diagnostics (96 tests) pass; build,
  typecheck (astro + server + admin) clean; eslint changed files 0 errors
  (4 pre-existing warnings). OpenAPI regenerated. Full suite, PostgreSQL/
  MySQL, Windows/macOS and real-browser checks not run.
## 2026-12-31: core ops/scorecard batch (tasks 19, 49 partly; local only)
- Route x role matrix now covers visitor, all 6 built-in roles and a custom
  role over 284 routes, including 30 static `/wp-json` routes (was visitor,
  subscriber and custom over 254 `/api/v1` routes). Dynamic model/custom-type
  mounts and auth/setup/webhook routes stay with their own suites; a
  placeholder id can 404 before an ownership check, so the matrix proves the
  guard, not ownership on real ids. Settings reset now needs
  `{ confirm: true }` (400 `CONFIRM_REQUIRED` otherwise).
- Config/picker lists page (`page`/`limit`, `meta.pagination`, `Link`, cap
  500, default 500 so existing screens lose nothing): menus, taxonomies,
  media folders, plugins/blocks/notices, themes, post types, roles, AI
  tools, marketplace catalogue/updates, backups, missing-page log, settings
  history, jobs, own sessions/app-passwords/passkeys. Wrong page/limit,
  users `status`, audit order/format/dates/sequence and search limit answer
  400; deleting a missing menu/app-password/passkey answers 404 (native and
  wp-json). Search limit capped at 100.
- Marketplace (task 19): one bad catalogue entry no longer hides the whole
  catalogue; invalid, duplicated, forged or over-2000 entries are dropped,
  counted in the answer (`dropped`) and named in the admin. Signing compiled
  themes stays with the owner.
- Sample content (task 49): `menus` in `sample-content.json` (header/footer,
  page/post refs by slug, one submenu level); skipped when the owner's menu
  has the slug or location, removal takes back only unedited sample menus.
  Sample pictures and the premium export remain open.
- Axe now runs with dialogs open (command palette, edit-user form, media
  library, danger confirm); it found and this batch fixed invalid listbox
  markup in the command palette. Silent admin failures now say so:
  app-password revoke, passkey remove, Customise discard, jobs load/run.
- Verified locally on Node 24: access-matrix, list-paging-404-400,
  background-jobs, settings-transfer,
  theme-sample-content-routes, openapi-contract, sample-content,
  marketplace drop-bad/offline/signature and admin sample/marketplace unit
  suites pass; the 4 new dialog axe tests pass in Chromium; lint 0 errors,
  typecheck and build pass; OpenAPI regenerated. Full suite, PostgreSQL/
  MySQL, Windows/macOS and CI not run here.
## 2026-12-31 — Core auth, users, roles and setup leftovers (branch `batch/2026-12-31-core-auth-users`, local)
- Identity case: login, password reset and application-password Basic auth
  match username/email with `lower()` on both sides; create/invite/register/
  email-change duplicate checks are case-insensitive too. Login history now
  reads failed attempts recorded under the username as well as the email;
  passkey sign-ins record the device.
- Users & roles: `POST /users/:id/resend-invite` (pending only, target-rank
  rule, no-store, audited) with a resend button and plain status words in
  the admin; `GET`/`PUT /users/mfa-policy` plus checkboxes in Roles &
  Permissions so `mfa_required_roles` can be set without editing the
  database (unknown roles 422, cache dropped, deleting a role removes it
  from the list). Suspending a user deletes their sessions; an admin-set
  password ends application passwords; malformed role ids and empty
  user/role updates answer 400. OpenAPI regenerated.
- Setup admin step: show/hide password and a live password checklist.
- Tests first: `core-auth-identity` (4) and `core-auth-users-admin` (5)
  failed 9/9 before the changes. Verification and anything not run are in
  the batch note handed over with this branch.
## 2026-12-31 — Core content/editor/media/taxonomy leftovers (local batch)
- Content lifecycle: restore drops a deleted featured image or gone/cyclic
  parent; duplicate clears password/sticky, fits title/slug limits, fires
  hooks; bulk publish clamps a future date to now, archives on leaving
  published, fires transition hooks and clears expiry/scheduled-change/
  schedule-failure/lifecycle rows; scheduled change is cleared only after
  it applies or goes stale (status-guarded update, archive failure keeps
  the plan, one bad plan does not block the rest); expiry refuses corrupt
  actions and clears search; trash purge reparents children and clears
  lifecycle rows; published + future date coerces to scheduled on create
  and update; scheduled-change/expiry refuse past dates and empty changes.
  Assignment due dates join the calendar via
  `GET /content/:postType/assignments` (posts:update, editable posts only).
- Taxonomy: term `postCount`, taxonomy `termCount`, `?q=`/`?sort=` with
  400 on junk page/limit/sort; admin tree with edit (name/slug/description/
  parent), merge, search and counts; editor picker indents children,
  searches long lists, loads 500 terms; WordPress term creation validates
  parent/taxonomy/slug and answers counts. Drag reorder still needs a
  stored order column (migration, not in this batch).
- Import: HTML/Medium single-post files (draft, canonical slug, tags,
  date, subtitle; chrome/scripts dropped), up to 50 files in one run with
  per-file errors, Markdown tables/strikethrough/task items. Zip archives
  and WordPress media download still open.
- Media usage: menus, avatars and term descriptions count as use in
  safe-delete/unused; detail panel lists referrers and delete/trash
  questions name them. A media_usage table/backfill is still open.
- OpenAPI regenerated (assignments route, multipart `files`); access
  matrix entry added by hand for the new route (deny,deny,allow — verify
  with the matrix suite before merge).
- Verified locally (SQLite, symlinked node_modules): new unit file 5/5
  with generic-import 11/11; integration content-bulk 6/6 and
  term-management 7/7; typecheck clean (astro + server + admin); eslint
  0 errors on changed files (3 pre-existing warnings); `npm run build`
  passes. Not run: full suite, PostgreSQL/MySQL, access-matrix suite,
  real browser.
## 2026-12-31 — Public site leftovers: llms.txt, conditional GET, consent categories (tasks 120/121/122/128, partly)
- `/llms.txt`: Markdown map (pages, recent posts, topics, sitemap/feed links),
  public published content only; 404 while indexing is off or AI crawlers are
  blocked in Settings. Reserved path, so redirects/pages cannot shadow it.
- Conditional GET: robots.txt, sitemap, feeds, llms.txt and security.txt send
  weak `ETag` + `Cache-Tag` and answer 304 to `If-None-Match`; sitemap/feeds
  carry `X-Robots-Tag: noindex` while indexing is off. security.txt expiry is
  rounded to the day so its ETag is stable. JSON API `GET`/`HEAD` 200 answers
  gain ETag/304 with `Cache-Control: private, no-cache` (routes with their own
  ETag or `no-store` keep theirs); cached public pages send
  `Cache-Tag: mayo-page`. A public HTML request that errors gets a readable
  noindex error page instead of JSON (task 119 partly; deleted posts stay 404).
- Consent categories (task 120): banner `categories: true` adds
  functional/analytics/marketing tick-boxes and a save button
  (`choice=custom`); partial choice stores `mayo_consent_categories` and keeps
  the binary cookie `declined` so older plugins load nothing optional. Slot
  handlers see `consentCategories`; `/mayo-consent.js` defines
  `window.mayoConsent` (`has(category)`, `mayo-consent` event), served
  `private, no-store`. Page cache key now includes the categories.
- Verified: build pass; server `tsc` clean; new unit 4 + integration 5;
  neighbours consent-cookie, feed, sitemap, sitemap-feeds-v2, seo-step3,
  seo unit, error-handler unit pass. Full suite, PostgreSQL/MySQL,
  Windows/macOS and real browser not run.
- Still open: tag-based invalidation on edit (Cache-Tag is emitted, purge is
  the CDN's), data-cache MB cap, visitor stats (131), forms (130),
  newsletter (132), perf budgets/bench (123-125).
## 2026-12-31 — Core API/DB batch: models, cursor/422, webhooks (tasks 140/141/145/146/150/151)
- Models: `repeater` fields (JSON rows, sub-field validation, max 100),
  `optionLabels`, `access: "private"` fields (only `model:<slug>:update`
  holders see/write; hidden from public reads, definitions, search/filter/
  sort probing, and computed dependents), per-relation `onDelete`
  (`set-null`/`cascade`/`restrict` 409, enforced in the delete transaction
  so it holds on existing tables; new tables also get the matching FK).
- API: cursor paging on model lists (keyset, `created_at`/`updated_at`/`id`
  sorts, `nextCursor` + `Link: rel="next"`), record/webhook validation is
  422 with `error.details[].code`, `If-Match` re-checked inside the write
  transaction, `GET /models` ETag/304.
- Webhooks: versioned event registry at `GET /webhooks/events`,
  `GET /webhooks/:id` with ETag, new `wp_logout`/`switch_theme` events,
  24h dual-signature rotation (`X-Mayo-Signature-Previous-256`,
  provisional migration sqlite 0037 / mysql 0023 / pg 0027 — renumber
  after 0032-0036 merge), receiver verify helper with replay window.
- Verified locally (SQLite): new `core-api-db` integration 4/4, webhooks
  15, migration-state 6, migrations-lock 6; model-api-hardening updated
  for 422. Not verified: full suite, PostgreSQL/MySQL, browser.
- Still open: cursor on other sorts, ETags beyond models/settings/posts/
  webhooks, shared list contract on non-model lists, admin UI editors for
  repeater/private/onDelete (types only), webhook admin delivery-log paging.
## 2026-12-31: ops/release leftovers (tasks 161/163/164/166/183/188/197, partly)
- Jobs: every built-in type registers its own retry delays
  (`BUILTIN_JOB_RETRY_DELAYS_MS`); `getJobRetryPolicy` reads them back and
  `setJobRetryPolicy` drops non-finite delays and caps absurd ones.
  Dead-job email and the Prometheus `/metrics` endpoint already existed;
  they were not rebuilt.
- Doctor/diagnostics: pure `getOpsChecks` (dead/failed jobs, oldest pending
  over an hour, backup missing or over 7 days) wired into `mayo doctor`
  from job stats + the newest local backup. Warnings only, exit 3 unchanged.
- Backup: `scripts/backup-rto-smoke.mjs` (`npm run backup:rto-smoke`)
  bundles a throwaway site, deletes it, restores into a fresh folder and
  compares SHA-256 of every file plus the database part, printing one JSON
  evidence line with the restore time. It proves the bundle round-trip on
  that machine only, and says so in its output.
- Release docs: `docs/HOSTING.md` index (tested/not-tested per host, same
  honesty rule as the deploy guide), deploy-guide health/metrics/cron
  section, security advisories reference page (+ sidebar), release
  checklist evidence bundle and local SBOM dry run, `scripts/docs-links.mjs`
  (`npm run docs:links`, 95 relative links, 0 broken at this commit).
- No migration, no new dependency, no workflow file, no route or permission
  change (OpenAPI/access matrix untouched).
- Still open: admin clone UI and off-site destination health in admin
  (backup service side), a real-site database restore/RTO run, in-admin
  end-of-life banner, versioned docs/search, quickstart executed in CI.
## 2026-12-31 — Admin UI leftovers (Phase 0b smalls)
- Comments: approve/spam/back-to-waiting show a notice with Undo to the
  previous status; delete asks first naming the author (delete is
  permanent); plain status labels, per-filter empty states.
- Site health card: problems first, plain summary counts, “Check again”
  refresh and a retry message; server-setting fixes say who sets them.
- Dashboard: welcome first, email warning not repeated by the health
  banner, counts load failure with retry, pending-comments highlight,
  users/media card navigates, quick-draft saved links to Posts, plain
  role label. First-steps card shows progress. Menu item stays lit on
  sub-pages; top bar role is plain words (`plain-labels.ts`).
- Tools: backup delete confirms and reports, backup list load failure
  is shown, empty list explains the first backup. Audit log: clear
  filters, filtered empty state, plain target type. Route error screens
  sit on a solid card with dashboard/back actions.
- Verified: `tests/unit/admin-r3-ui.test.tsx` (8) plus admin-role-screens,
  admin-site-kind-card, admin-nav, site-health suites pass; eslint on
  changed files 0; admin `tsc` clean; `build:admin` passes. Full suite,
  full build, browser/phone look and other databases not run here.
- Still open in Phase 0b: person/PC items, premium U84/U85/U86-U93,
  U24 home-page choice, and the unnamed leftovers of U31/U37-U40/U50
  (verify in code before closing).
## 2026-12-31 — Auth/users round 3 (local batch)
- The access matrix skips `/auth/*`; `core-auth-users2` now proves that
  guard table directly: visitor 401 on all 19 guarded auth routes,
  subscriber reaches own-account reads only, user admin/privacy stay 403,
  and an application password cannot manage credentials or change the
  account password/email (403 on 10 routes).
- Added `GET /users/:id` and `GET /users/roles/:id` (users:manage, no
  password hash, plain 404); access-matrix fixture and OpenAPI updated.
- Caps: 50 live application passwords (expired ones do not count) and
  20 passkeys per account, plain 409, checked before a passkey challenge
  is burned; the wp-json application-password route answers the cap in
  wp shape instead of a 500.
- Bounds: passkey sign-in fields and the email-verification token are
  size/shape limited, verify-email is rate limited like password reset,
  passkey register-verify shares the credential limiter, and admin
  inputs cap email (254), role id (40) and permission lists (200 x 80).
- Delete-user content handover needs an active target account
  (409 `REASSIGN_TARGET_INACTIVE`); privacy-erase answers no-store;
  new recovery codes email the owner; empty profile update is 400 and
  a display-name change fires `profile_update`.
- No migration, no new dependencies. Counts unchanged until merge and
  marking in both lists.
## 2026-12-31 — Content/editor round 3: more blocks, Spotify/oEmbed, patterns, zip + same-title import (tasks 67/69/72/76/77, partly)
- New blocks `toc`, `details`, `beforeAfter`, `video`, `audio` end to end:
  validator rules, shared renderer (heading anchor ids via `headingAnchors`,
  contents list, `language-…` code class), default Astro theme, editor nodes
  + slash/inserter entries. Sanitizer keeps renderer structure only
  (details/summary/nav class, heading ids, fragment links, code language);
  video/audio keep a fallback link where the player tag is stripped.
- Spotify embed normalisation + CSP frame source; `GET /api/v1/embed`
  oEmbed lookup (editors only, fixed provider hosts, id only, no redirects,
  24h cache, provider HTML discarded). Editor fills embed title from it.
- Reusable patterns API (`/api/v1/editor-patterns`) stored in one private
  settings row, validated with the block validator, capped; editor insert
  and save-this-post-as-pattern. Widgets/sidebars still open.
- Import: zip archives (Markdown/CSV/JSON/feed/Ghost entries, in-memory,
  caps, per-file errors) and same-title numbering by content fingerprint —
  distinct same-title (incl. Gujarati) posts import as `slug`, `slug-2`;
  exact repeats still skip. WordPress details/video/audio/embed blocks
  import as Mayo blocks.
- Access-matrix entries for the 4 new routes added by hand
  (deny,deny,allow — verify with the matrix suite before merge); OpenAPI
  regenerated. No migration, no new dependency.
## 2026-12-31 — Launch docs slice (upgrade guide, freeze QA, evidence format)
- Added `guides/upgrading.mdx` (+ sidebar, install-page link): backup first,
  update per install type (one-liner / clone / signed release), post-update
  checks (`update:status`, `doctor`), rollback, troubleshooting. Commands
  verified against `cli.ts` (`backup:create`, `update:check|status|rollback`).
- Added `docs/freeze-qa-checklist.md` (install/update/backup/cross-OS/browser
  proof matrices, freeze rules, go/no-go) and `docs/qa-evidence.md`
  (evidence-bundle fields, skipped-green is not proof, template).
- Guard: `packages/core/tests/unit/docs-launch.test.ts` — sidebar slugs exist,
  upgrade guide names only real CLI commands, required sections present.
- Deliberately not touched (other prepared batches own them): `docs/HOSTING.md`,
  changelog gap-fill / release-notes expansion, version bump/tag/publish
  (maintainer decision; recommendation recorded outside this repo).
- Open: unaided-installer runs, freeze proof runs themselves, docs-site build
  in CI, versioned docs/search.
## 2026-12-31 — Plugin migrations, OpenAPI field schemas, db:check (tasks 135b, 140/141 partly, DB integrity)
- **135b declarative plugin migrations (defaults-safe):** plugin.json
  `migrations: [{ id, description?, destructive? }]` (max 100, unique ids)
  plus a sandboxed `migrate(ctx, { stepId, version, previousVersion })`
  export. Pending steps run in order on activation, before `activate()`,
  with the approved permissions and no raw SQL; each step is recorded in the
  new `plugin_migrations` ledger only after it succeeds, so it runs once and
  a failure resumes on the next activation. A `destructive` step refuses
  activation (409 `PLUGIN_MIGRATION_CONFIRM_REQUIRED`, checked before
  anything changes) until the admin confirms with `confirmMigrations: true`;
  changing an applied step's declaration is drift (409
  `PLUGIN_MIGRATION_DRIFT`), never a silent re-run. Consent declarations list
  the steps; `GET /api/v1/plugins` returns per-step applied state; deleting
  a plugin with its data removes the ledger, keeping the data keeps it.
  Migration is provisional (sqlite 0038 / mysql 0024 / pg 0028) and must be
  renumbered in the morning chain if another batch lands first.
- **OpenAPI field schemas:** request bodies and query parameters now carry
  the field schema extracted from the zod object schema each handler parses
  (types, required, enum, format, nesting, `.partial/.extend/.omit/.pick`),
  plus `req.query.<name>` reads for hand-parsed list routes; responses
  reference shared `Envelope`/`ErrorEnvelope`/`Meta`/`Pagination`
  components. 40 of 292 operations have body properties, 38 have query
  parameters; the rest have no declared schema and stay plain objects.
- **`mayo db:check [--json]`:** read-only integrity report — orphan counts
  for 23 known relations on every engine, plus SQLite `integrity_check` and
  `foreign_key_check`; exit 1 on problems, repairs nothing.
- Verified locally (Node 24, SQLite): build pass; new unit 6 + integration 1
  (sandboxed migrate: once-only, destructive gate, failure resume, ledger in
  plugin list); neighbours openapi-drift/contract, plugin-schema,
  plugin-declarations, plugin-ctx-drift, plugin-upgrade, migration-state,
  migrations-lock, access-matrix, cli-docs pass; server `tsc` clean.
  Not run: full suite, PostgreSQL/MySQL (migration SQL written, unproven),
  Windows/macOS, real browser (admin confirm dialog follows the existing
  data-change confirm pattern, not clicked through by hand).
## 2026-12-31 — Public/SEO/privacy leftovers (tasks 117/118/119/120/126/127)
- News sitemap `/sitemap-news.xml` (48h, public posts, advertised in
  robots.txt); feeds gain language, author link, featured image
  (enclosure/media/JSON image), summary from post text when no excerpt,
  RSS lastBuildDate/generator/ttl/dc:creator, Atom generator/enclosure.
  Future-dated published posts excluded from sitemap + feeds (117
  acceptance); suspended author's feed 404s.
- Redirects preserve the visitor's query when the target has none
  (410 and fixed-query targets unchanged); 410 page suggests similar
  public pages (`not-found-suggestions.ts`, public content only) + search.
- `consent_changed` hook (`{ choice }` only) fired by the consent form;
  schema, plugin-api type, permission text and hook docs updated.
- Personal-data export adds revisions, audit entries (action/target
  only) and per-kind counts. Newsletter (1.0.1) and Booking (1.0.2)
  free plugins implement `privacy_export_data`/`privacy_erase` for
  their rows (link-key hashes never exported). No migration.
- Verified locally: new unit + integration suites, neighbour suites,
  build, typecheck, lint on changed files (see batch doc). Full suite,
  PostgreSQL/MySQL, Windows/macOS and browser not run.
- Still open: per-model sitemap flag shape (117, owner), themed 404
  suggestions in themes (119), category script registry (120),
  inactive-plugin held-data warning (126/127), perf budgets (123-125),
  forms/stats/newsletter sending (130-132).
## 2026-12-31 — Settings/ops round 3 (local batch)
- Config cross-field validation (156/158): `validateEnvConfig` in
  `config/env.ts` (site address origin, CORS origins, trust-proxy shape,
  marketplace/storage addresses, mail host/sender, cookie name, currencies,
  database client vs address, backup bucket != media bucket, key prefixes);
  startup errors never echo a secret-named value. `mayo.config` addresses
  must be http(s) without a password, `siteUrl` an origin, database
  client/url must agree, backup prefix cannot escape the bucket.
- Settings import hardening (159): null parts, null/empty numbers,
  boolean-as-text, oversized values and bad `exportedAt` answer 422 naming
  the field; both halves validated before either is written; favicon
  address checked like the logo; bucket/region/prefix checks and an
  AI daily-below-minute refusal in server settings.
- Hosting/site-health (HO13/163/164): both screens judge the effective
  config (saved admin settings count), new checks for half-set storage,
  backup bucket, mail sender/sign-in, short cron/metrics secrets, site
  address shape, production mode; site health Node line fixed to
  24.11+/26.13+, stuck-job and future-backup warnings. Metrics gain
  due-pending jobs and process start time.
- Ops: maintenance `endsAt`/`durationMinutes` auto-off (max 7 days,
  Retry-After follows the window); `POST /tools/jobs/retry-failed` bulk
  retry of failed+dead (cap 500, audited). OpenAPI and access matrix
  regenerated for the new route. No migration.
- Still open: plugin settings are not in the settings export; no admin UI
  yet for the maintenance end time or bulk retry; staging copy (168) and
  remote-database fields (169) still wait for the owner.
## 2026-12-31: block registry, video uploads, checksum backfill, WXR numbering, admin languages (tasks 59/63/72/76/81, partly)
- Task 59: `src/shared/block-registry.ts` is the one block definition
  (name, version, category, attribute kinds/enums, allowed children,
  required parent, inserter entry, sample). The server validator derives
  allowed types, table structure and generic attribute checks from it
  (hero/button/image addresses and callout/button styles are now checked
  generically); the editor slash menu/inserter is built from
  `INSERTABLE_BLOCKS`; `migrateBlockAttrs`/`migrateBlocks` bring legacy
  hero/callout/button attribute names to the current shape and the HTML
  renderer applies it, so old imports still render. Contract test
  validates every registered block's sample.
- Task 72: MP4/WebM video uploads (`video-validator.ts`: BMFF box tree
  with a `vide` track, or EBML DocType `webm` with a video track and
  `V_` codec; polyglots refused, name/declared type must fit). Stored
  as-is under a random name, cap `MAX_VIDEO_UPLOAD_SIZE_MB` (default 50,
  Settings → Upload limits, catalogue regenerated). An audio-only MP4
  still goes to the audio pipeline. `type=video` list filter, stats
  `byType.video`, admin picker accepts video and the details panel
  plays it. No transcoding/poster.
- Task 63: `backfillMediaChecksums` + `mayo media:checksums
  [--dry-run] [--limit]` fills missing checksums from the stored file
  (marked `checksumSource: 'stored'`; old files match each other, never
  falsely a new upload). `mayo media:usage [--unused]` reports usage
  from the existing referrer scan. Replace-file now backs up every key
  it overwrites and restores them (or removes new variant keys) if a
  write fails part-way.
- Task 76: WXR same-address items are numbered deterministically in
  file order (`slug`, `slug-2`, …), skipping addresses the site already
  serves; the old timestamp suffix is gone.
- Task 81: `src/admin/i18n.ts` (own helper, no new package): English
  source, Gujarati/Hindi drafts, English fallback, interpolation.
  Sign-in screen is translated with a language picker remembered per
  browser; other screens move over one at a time.
- Tests: `core-r4-editor-media2` unit (7, fail-first) plus neighbours
  block-validator, tiptap-html-blocks, table-block, audio-validator,
  admin-media-audio, gutenberg-parser, cli-v2, media-library-paging.
  Not run: full suite, PostgreSQL/MySQL, Windows/macOS, real browser
  (video playback, language picker, inserter) — see the batch report.
  Tasks 59/63/72/76/81 stay partly: registry does not yet generate the
  TipTap nodes or theme renderers, `media_usage` table/backfill CLI
  table form is still open, video has no poster/transcoding, WXR media
  sideload/resumable import remain, and only sign-in is translated.
## 2026-12-31 — Hosting/security round (Phase 1b/2/3 leftovers, local batch)
- HO14 site transfer: `site:export|check|import` one ZIP on the logical-backup
  format (stripped sessions/tokens/licences/secret settings/jobs, address
  rewrite, optional passphrase lock, safety backup on import, packages
  re-kept on db-store hosts) + setup wizard "Start from an existing site"
  (`POST /setup/import-site`, setup code, empty-database only).
- Task 29: PDF scan inflates FlateDecode streams (object streams included,
  bounded); unscannable object streams refuse. S3 put/presign sign the safe
  disposition (PDF inline, SVG attachment); local SVG serving now also
  downloads on direct visit. Blob/nosniff/CSP on storage origin still
  provider/CDN-dependent.
- Task 40: empty signed revocation list clears saved withdrawals; install
  applies the fresh list and refuses withdrawn packages pre-download;
  `mayo doctor` shows revocation freshness plus http-address, PDF-actions,
  leftover setup code and world-writable folder checks.
- Hosting: host-check covers healthz/feed/security.txt/HSTS/CSP + `--json`;
  setup.sh domain/Node validation, more systemd sandboxing, opt-in ufw;
  Docker entrypoint warns on a short key; Amplify requires a 32+ secret key.
- Task 49: sample-content pictures (`media`, `featuredImage`, `sample:`
  addresses) through the media pipeline; removal trashes unused/unedited.
- Task 26: backup memory test size via `MAYO_BACKUP_MEMORY_MB` (500 = the
  acceptance run, CI/PC; not run at 500 here).
- Verified locally (Node 24, SQLite): targeted unit suites pass
  (site-transfer 3, sample-content 14, media-safety 16, s3-presign 5,
  revocations 10, host-check/deploy-files/docker-entrypoint 27,
  diagnostics 4, cli-docs/hosting-checks/object-storage 16),
  openapi-drift + openapi-contract + access-matrix pass, ESLint changed
  files 0, server+admin `tsc` clean, `npm run build` pass. Not run: full
  suite, PostgreSQL/MySQL, Windows/macOS, real browser, live hosts
  (Amplify/Ubuntu/AWS/Docker), CI.
- Still open: live-host runs (14/15/16/22, owner/PC), compiled-theme
  signing (19, owner PC), sample menu (claimed by another local batch),
  premium export for complete starter sites (49/51), PDF sandbox-CSP
  choice and encrypted-PDF scanning, 500 MB backup RSS proof.
## 2026-12-31 — Phase 0b admin UI leftovers (local batch)
- Load failures are no longer shown as empty lists (QA U41 family, with
  U27/U29 wording and dates): shared `LoadErrorState` plus
  `plainErrorMessage`/`plainStatusLabel` in `admin/ui.ts`, wired into
  Forms (+ submissions), Menus, Redirects, Webhooks, Models, Model
  records, Routes, Payments, Theme Builder and Updates (retry). Menus
  save/create and Updates actions now report a dead connection instead
  of failing silently; Models/records loads no longer stick on
  "Loading" when the network fails. Site-format dates on redirects,
  webhook deliveries, records and update snapshots; plain order/record
  statuses; filtered-empty wording for orders and records.
- Verified locally: targeted unit tests, eslint on changed files,
  admin typecheck and admin build (see batch report). Full suite,
  browser/phone look and other databases not run here.
- Still open in Phase 0b: person/PC checks, premium lines, U24
  (blocked), and the leftovers owned by other prepared batches.
## 2026-12-31 — Core round 4 plugin/API/DB (local batch, tasks 140/141/147/149)
- Shared list contract (`http/list-query.ts`): `fields=` sparse fieldsets,
  whitelisted sort/order (422 + details on unknown), `Link` headers and
  `meta.pagination` on users/comments/media/terms/menus lists. New single
  reads for user/menu/media/term with ETag/304; `If-Match` 412 guards on
  user/menu/term writes.
- Model snapshots + rollback (149): snapshot of table + join tables before
  every DDL change (30-day retention, 16 MB cap), `models:snapshots` /
  `models:rollback <changeId> --confirm` CLI and schema API routes, latest
  change only, backup first, rollback itself undoable. Safe type
  conversions with incompatible-row refusal (ids named). Provisional
  migration sqlite 0039 / mysql 0025 / pg 0029 `mayo_model_snapshots`
  (renumber in the morning chain; journals/locks/fixture together).
- Routes (147): `routes:list --conflicts` (exit 1 on conflicts); plugin
  page same-shape claim refused. Developer routes v2 (148) and the route
  table/reserved contract were already in the base.
- Plugin extras stay parked (136-139, 155 untouched). Sandbox/consent/CSP
  unchanged.
## 2026-12-31 — Public/SEO/privacy round 4 (local batch, tasks 117/120-122/124/125/126/127/128/130/131)
- `/llms-full.txt` full-text file (public published only, capped), sitemap
  index per-file `lastmod`, route-cache 32 MB cap + purge tags + owner
  `publicCacheSMaxAge` setting, consent-category script registry in slots,
  form field types (phone/date/number/checkbox/radio/consent) with help
  text, steps and show-if conditions checked server-side, Page Counts
  1.1.0 sources/goals/series table/CSV, privacy export/erase naming
  switched-off plugins with privacy hooks, speed-check median/RSS/JSON.
- Verified locally (SQLite, Node 24): build pass; new unit 4/4 +
  integration 4/4; neighbours sitemap, sitemap-feeds-v2, consent-cookie,
  privacy-personal-data, forms-and-invites, feed 38/38. Settings catalogue
  regenerated; OpenAPI regen no diff. Full suite, PostgreSQL/MySQL,
  Windows/macOS and real-browser checks not run.
- Still open: per-model sitemap flag shape, feed length setting, image
  dimensions, CDN-side tag purge wiring on edit, form file uploads,
  visitor country (host header), newsletter sending.
## 2026-12-31 — Auth/users/content leftovers (local batch)
- CLI identity: `user:reset-password`/`user:reset-2fa`/`user:unlock` and
  `--user` match usernames in any letter case (`lower()` both sides);
  a CLI password reset also ends application passwords, like the emailed
  reset link (output says so). Author archive + author feed resolve the
  username in any letter case too.
- Users list gains `?role=` (shape-checked, 400 on junk, combines with
  search) and an "All roles" picker in the admin. Own picture:
  `avatarUrl` on `PATCH /auth/profile` (https or site-relative only,
  signed-in browser only) with a field in My account.
- WP-v2 terms: single read, update (POST/PATCH/PUT) and delete
  (`force=true`, children move up, post links removed) for categories
  and tags by numeric id, `terms:manage` writes, slug-clash/tag-parent/
  cycle answers are plain 400s. New terms (WP and admin) get a numeric
  `wp_id` via `ensureTermWpId` (retry on race); older terms without one
  still answer `id: 0` in lists until re-created or backfilled.
- Fail-first: new `core-r5-auth-content` suite failed 5/5 on base,
  passes after. OpenAPI regenerated (no diff: WP routes and the new
  query/body fields are not described there yet).
## 2026-12-31 — Editor/media round 5: footnotes, code colours, widgets, due dates, WXR re-run
- Footnotes (task 67): inline `footnote` node (editor inserter + slash),
  validator caps the note at 2,000 chars with no other attributes, renderer
  numbers markers in document order and appends a linked
  `mayo-footnotes` list (default theme shares one numbering across blocks);
  sanitizer keeps only `sup#fnref-N`, `li#fn-N`, `#fn-N`/`#fnref-N` links and
  the footnotes section class.
- Code colours (67): `codeBlock` may name a supported language (inserter →
  Code block); a small original highlighter emits escaped `tok-*` spans, no
  dependency and no script. Unknown languages are refused on save and render
  plain if stored by older code.
- Widgets/sidebars (69): sidebar + footer areas of text/search/recent-posts/
  categories/links widgets in one private settings row (no migration, no
  raw-HTML widget), `GET`/`PUT /api/v1/widgets`, Admin → Widgets screen,
  `getWidgets`/`renderWidgets` in `mayocms/theme`, default theme renders
  sidebar (when no Theme Builder sidebar) and footer widgets. OpenAPI and
  access matrix updated (matrix entries by hand — verify with the suite).
- Assignment due dates (70): `GET /api/v1/content/assignments`
  (`posts:update`, `?mine=1`, `?dueBefore=`), soonest due first; the content
  calendar shows due entries in amber with the assignee.
- WXR import (76): exact-repeat fingerprint (type/address/title/status/body)
  stored per imported post; re-importing the same file skips unchanged items
  as `already-imported` and keeps old links pointing at the first copy.
- Axe/phone (53/58/64/78): axe specs for the widgets screen, media picker
  dialog and footnote dialog; new phone-viewport e2e for editor writing,
  inserter, media and widgets without sideways scroll.
- Still open: before/after slider, pattern rename/edit and save-selection,
  S3 direct upload (74/75), permalink structure (82), drag reorder (61),
  footnote markers inside headings/callouts (plain-text renderers), widget
  areas beyond sidebar/footer, browser walk of the new dialogs/screens.
## 2026-12-31 — Round 5 plugin/API/DB leftovers (local batch)
- wp-json 405 + Allow for known addresses (incl. dynamic custom types/models),
  unknown stays 404 rest_no_route. Content list `fields=` sparse fieldsets
  (id kept, unknown 422 + details) and `-sort`/`+sort` prefixes (task 140).
- Plugin page claim refused when a no-code GET route answers the same shape
  (leaf registry `no-code-shapes.ts`, populated by listNoCodeRoutes and loaded
  in app.ts before plugin activation; task 147 leftover).
- Plugin one-off jobs that exhaust 5 tries move to dead-letter history
  (`plugin_job_dead:` site_settings rows, newest 100/plugin, pruned, deleted
  with the plugin), exposed as `deadJobs` in plugin diagnostics + dialog
  (task 134 leftover). No migration: same storage as the jobs themselves.
- Admin webhook delivery log pages (20/page, Previous/Next, totals; task 145).
- Fail-first integration `core-r5-plugin-api` 4/4. Sandbox/consent/CSP untouched.
## 2026-12-31 — Public/SEO/privacy round 5 (local batch)
- Per-post-type feeds, redirect chain flattening on write (410 end wins),
  future-dated published posts out of listings/archives/menus/search
  (SQLite/MySQL/PostgreSQL search included), OG image size/alt + richer
  Article JSON-LD, sitemap image titles, GPC honoured as declined +
  `/.well-known/gpc.json`, privacy export `browserData` inventory,
  Newsletter confirmed-subscriber CSV export (formula-safe).
- Tests: new unit `core-r5-public-privacy` 5/5 (failed first) and
  integration `core-r5-public-privacy` 4/4; neighbours and build/lint/
  typecheck recorded in the batch doc. No migration, no new dependency.
- Still open: feed length setting, themed 404 suggestions, country
  stats, newsletter sending (owner-sized).
## 2026-12-31 — Settings/ops round 5 (local batch)
- White-label (170): `hiddenAdminMenus` setting hides admin menus for
  clients (dashboard/settings/account never hide, super-admin sees all,
  command palette follows); system email signs with the brand name
  (resets, invites, verification, security notices, test mail, backup
  verification and dead-job alerts).
- Client limits (171): `layoutLockedRoles` setting; the server refuses
  layout changes from those roles with 403 `LAYOUT_LOCKED` on content
  update, scheduled change and design-template save. Words, links and
  pictures in existing blocks still save. Autosave drafts are not checked
  (the publish save is), and creating new content is not layout-locked.
- Settings transfer (159 leftover): export/import carry non-secret plugin
  settings; secret-looking keys are refused both ways; reset leaves plugin
  settings alone, revert restores them exactly.
- Tools (163/164/165): maintenance card with optional end time, support
  bundle card assembled from the names-only checks, jobs card shows by-type
  counts, longest-running job and purge actions.
- Settings catalogue regenerated; OpenAPI regenerated with no diff (no new
  routes). Still open: bulk job retry UI, diagnostics bundle API surface,
  backup destination health beyond the hosting checks, clone UI.
## 2026-12-31 — Auth/users leftovers (local batch)
- Emailed-link tokens are purpose-isolated: asking for a password reset or a
  fresh invitation no longer kills a pending email-verification link, a
  completed reset kills other reset links and emails the owner, a switched-off
  account cannot spend a verification link (it works again after switch-on),
  and expired/spent tokens are swept with the session cleanup. Session cap
  ignores dead sessions, the session list hides idle-expired sessions and
  shows last activity, and a non-IP placeholder no longer prints as an address.
- Reserved usernames, self role/status lockout guard, honest two-factor-off
  (409, no false notice), spaced two-factor codes and application passwords,
  application-password expiry in My account, passkey list without credential
  internals, steady role/permission order, reassign-target validation on user
  delete, and `private, no-store` on all auth/users answers. Audit log gains
  sign-out, sign-up and email-verified entries.
- Tests: `core-r6-auth-users3` integration suite (6, failed before). Still
  open: avatar upload/picker, settings-registry home for auth policy,
  application-password duplicate-name warning, passkey last-used date (needs a
  column), browser walk of the My account expiry picker.
## 2026-12-31 — Content/editor/media round 6 (local batch, tasks 57/63/67/76 partly)
- Markdown export (`markdown-exporter.ts`): blocks to Markdown (marks, nested
  lists, tables, code fences, image/gallery/button/hero/callout/columns/embed;
  safe addresses only, plugin HTML reduced to words), one frontmatter document
  per post streamed a page at a time at `GET /tools/export?format=markdown`,
  Tools download button. The Markdown importer now unescapes double-quoted
  frontmatter, so a title with quotes or a colon round-trips.
- Editor find & replace + counts (`editor-text-tools.ts`): literal search in
  text nodes only, marks/attributes preserved, input not mutated, match count
  shown before replacing; word/character/reading-time line under the editor.
- Media transform: `POST /media/:id/transform` turns (90/180/270) or flips an
  image into a new asset like crop; original kept. Admin turn/flip buttons.
  OpenAPI regenerated, access-matrix entry added and verified by its suite.
- WXR import: with pictures on, attachments no post references are copied into
  the library too (alt text kept, failures named as before).
- Tests first: `core-r6-content-editor3` unit (7, failed before the helpers
  existed), transform case in `media-editing`, orphan-attachment case in
  `wp-import-content`. Verified locally (SQLite, Node 24): unit neighbours
  41 pass, integration media-editing/wp-import-content/wp-import-preview/
  generic-import/access-matrix 20 pass, build pass. Still open: Markdown
  export is one file for the whole site (no per-post download or zip of
  files, terms/authors/media files not included), find & replace has no
  one-by-one step or undo beyond the editor's own, animated images flatten
  on turn/flip like crop, WXR preview does not count attachments it would
  copy. Full suite, PostgreSQL/MySQL, Windows/macOS and a real-browser
  check not run here.
## 2026-12-31 — Core round 6 plugin/API/DB3 (local batch, base d6c6173d)
- Plugin health (134): provisional migration sqlite 0040 / mysql 0026 /
  pg 0030 `plugin_health` (journal idx 40/26/30, `when` after the
  0032-0039 chain), schema definitions for all three engines and the
  dialect maps. The health service reads/writes one row per plugin;
  the legacy `site_settings` JSON record is imported once on first
  read (table rows win) and removed. `POST
  /plugins/:slug/diagnostics/reset` clears the record, crash history
  and in-memory diagnostics (audited, `plugins:manage`); the
  diagnostics dialog gains "Clear failure record"; delete-with-data
  clears the record too.
- API list/single contract remainder (140/141): new
  `http/sparse-fields.ts` (`fields=` + `-sort`, unknown = 422 with
  details). Redirect list fields/sort, `GET /redirects/:id` and
  `GET /routes/:id` with ETag/304, `If-Match` 412 guards on redirect
  PATCH/DELETE and route PUT/DELETE. Audit list `fields=` and strict
  422 validation of order/limit/afterSeq/beforeSeq/from/to (was
  silent clamp/ignore; Breaking entry in CHANGELOG).
- OpenAPI and access matrix regenerated (3 new routes, all deny for
  anonymous/subscriber/custom role). Migration-state fixture now
  undoes 0040.
- Verified locally (Node 24, SQLite): new integration
  `core-r6-plugin-api-db3` 5/5 (failed 5/5 before), access-matrix,
  plugin-health, migration-state, migrations-lock, openapi-drift.
  Not run: full suite, PostgreSQL/MySQL (0040-equivalent SQL written
  for both, unproven), Windows/macOS, CI.
## 2026-12-31 — Public discovery / SEO / privacy (round 6, local batch)
- New `services/content/discovery.ts`: `/opensearch.xml`,
  `/manifest.webmanifest`, `/humans.txt`, `/sitemap.xsl` (sitemap.xml now
  names it via `xml-stylesheet`) and oEmbed at `/oembed` +
  `/wp-json/oembed/1.0/embed` (JSON/XML, `type: link`, title/author/
  thumbnail; draft/members/password/future/foreign-host all 404).
  Addresses reserved in redirect-service + route-table; head components
  (`MayoHead`, default `SEO.astro`) link OpenSearch/manifest/oEmbed and
  print `theme-color` + `article:section/tag/author`.
- Article JSON-LD gains `inLanguage`, `keywords`, `articleSection`,
  `wordCount` (Unicode-aware counter, Gujarati included), author `url`,
  `isAccessibleForFree`; `getRouteSeo()` supplies keywords/section/word
  count from terms + blocks (locked posts give nothing).
- Feeds: `?limit=` 1-100 (junk 400, cache key includes it), channel
  logo/icon in RSS/Atom/JSON. Search sends `X-Robots-Tag: noindex,
  follow`; robots.txt disallows the oEmbed endpoints.
- Privacy: restrictive `Permissions-Policy` + `Origin-Agent-Cluster` on
  every answer; `page_view` hook (visitor stats) stays silent for
  `DNT: 1` / `Sec-GPC: 1`.
- No migration, no new dependency, no new env var. Counts unchanged
  until merge + marking. Still open: oEmbed rich/iframe embeds (needs an
  embed page design), manifest screenshots/shortcuts, IndexNow.
## 2026-12-31 — Settings/jobs/ops/hosting round 6 (local batch)
- CLI: `jobs:stats|list|run|retry|cancel|purge-dead|purge-completed` and
  `maintenance:status|on|off`, all `--json`, cancel/purge destructive
  (`--yes`). `jobs:run` registers built-in handlers only and refuses plugin
  types so their retries are not burned; `BUILTIN_JOB_HANDLER_TYPES` is the
  list. `diagnostics --json` honoured. CLI reference page updated.
- Jobs service: handler registry validates type/function and lists runnable
  types; stats split due vs scheduled (`duePending`, `scheduledPending`,
  `oldestDuePending*`, `nextScheduledAt`); stale recovery returns counts;
  drain options validated instead of clamped; enqueue refuses runAt over a
  year ahead; delete race reported honestly; payload redaction covers
  session/CSRF/credential/OTP keys and credential-shaped strings; dead-job
  mail isolates per-admin failures and throttles only after a send.
- Routes: jobs list honours `?limit=` and validates type; jobs process
  accepts `{maxJobs, types}` (strict); purge-dead type, maintenance message
  length and backup `maxRetained` validated. Audit entries for jobs
  processed/retried/cancelled/deleted/purged, maintenance, backup
  create/download/restore/delete, locales, telemetry and server-settings
  save/test (names only). Public settings fall back safely on corrupt
  stored values; locales capped at 50.
- Cron secret compared by hash, bad-try list bounded; diagnostics scrub
  covers cookies/JWTs/signed URLs/private-key blocks (`scrubText`);
  maintenance flag type-guarded (numeric message crashed visitors) and
  written atomically. OpenAPI regenerated (jobs/process request body).
- Verified locally: new unit 5 + integration 6, neighbours jobs-v2,
  background-jobs, diagnostics, cli-v2, cli-docs, openapi-drift/contract,
  access-matrix (52), settings-transfer, server-settings,
  settings-registry, hosting-checks, site-health (41); eslint changed
  files 0; server tsc clean. Not run: full suite, PostgreSQL/MySQL,
  Windows/macOS, real browser, CI.
- Still open: bulk-retry admin UI, per-queue concurrency setting and
  queue/priority display (depend on other prepared batches), destination
  health/clone UI, support mode and staging (owner decisions), remote
  database settings (owner approval).
## 2026-12-31 — Auth/users leftovers: admin unlock, two-factor application-password flag, safe user export
- `POST /users/:id/unlock` (`users:manage`, target-rank rule, audited
  `user.unlocked`, no-store) plus an unlock button in Users & Roles, so a
  locked-out person no longer needs server access. One shared
  `clearLoginLockout` (password failures under username and email, the
  two-factor pause and ticket budget) now serves the admin route, the CLI
  `user:unlock` (which missed the ticket budget) and successful two-factor
  sign-in; password and passkey sign-in clear failures under both
  identifiers (before, only the typed one, or none for passkeys).
- Two-factor enable flags application passwords instead of silently leaving
  them working around the code: `GET /auth/totp` counts the live ones, the
  setup card warns and offers ending them all (`endApplicationPasswords`),
  and the enable answer, audit details and security notice name what
  remains. Default unchanged: they keep working unless the owner chooses.
- `GET /users/export`: CSV of directory fields only (no hashes, secrets or
  application passwords), formula cells neutralised, paged reads, audited
  `user.exported`, no-store; Export users button in the admin. Defined
  before any `/users/:id` read. `DELETE /auth/sessions` answers
  `revokedCount`; the sessions card reports it. Access matrix and OpenAPI
  regenerated for the two new routes.
- Tests first: new `core-r7-auth-users4` integration suite (5 tests:
  admin unlock + ticket budget, both-identifier clearing, session count,
  safe CSV, two-factor flag/opt-in end) failed 5/5 on the base and passes
  after. Neighbours pass: cli-unlock, sessions-list (one timeout under
  parallel load, green on rerun), totp-enable-sessions, users-paging,
  access-matrix, openapi-contract, two-factor.
- Still open: bulk user import (invites cover adding people one by one),
  avatar upload, passkey last-used date (needs a column), pending
  two-factor setup secret expiry.
## 2026-12-31 — Media usage index table + stored import progress (tasks 63/76/77 partly)
- `media_usage` table (provisional migration sqlite 0041 / mysql 0027 /
  pg 0031, after the 0032-0040 chain; journals idx 41/27/31, locks and
  the migration-state down fixture move together). Schema definitions
  for all three engines + dialect maps, so database copy includes it.
  `rebuildMediaUsageIndex` scans posts (body/featured/SEO), custom
  fields and settings once and replaces the index in a transaction;
  `findMediaReferrers` refreshes the asset's rows from the scan and
  reads them back; `findUsedMediaIds` rebuilds then reads. The scan
  stays authoritative, so the delete/trash guards never act on a stale
  row. Custom-field referrers now carry the post title as their label.
  New CLI `mayo media:usage-rebuild [--json]`.
- Import progress stored in one private `import_progress` settings row
  (never exported, registered as private working state): begin/update
  (throttled to every 5 items)/finish/fail from the tools import route,
  status read from the database, a second import refused only while a
  run is actually alive — silent over 15 minutes reads `interrupted`
  and may be restarted. Admin → Tools shows the interrupted note and
  the proxy-timeout follow loop stops on it.
- Tests first: `core-r7-content-editor4` integration (4, failed before
  the table/service existed). Neighbours pass: media-editing,
  wp-import-content, wp-import-preview, migrations-lock,
  migration-state (6 files / 28 tests with the new file). Build pass,
  eslint changed files 0. Not run: full suite, PostgreSQL/MySQL (SQL
  written for both, unproven), Windows/macOS, real browser (Tools
  interrupted note), CI.
- Still open: footnote markers in headings and the before/after slider
  need the footnote/beforeAfter blocks from earlier unmerged batches;
  resumable import still re-runs the whole file (no per-item checkpoint
  resume), Medium zip and WXR preview attachment counts remain.
## 2026-12-31 — Round 7 plugin/API leftovers (local only, base d6c6173d)
- API (140/141): shared opaque cursor helper `http/cursor.ts` (strict
  decode, malformed = 422) adopted by the comment list (`?cursor=` +
  `nextCursor` + `Link: rel="next"`, keyset on createdAt/id; page mode
  unchanged); `GET /comments/:id` and `GET /webhooks/:id` single reads
  with ETag/304 (webhook secret never in the answer); shared
  `ifMatchOk` guard in `http/etag.ts`, `If-Match` 412 on comment
  PATCH/DELETE and webhook PUT/DELETE (no header = old behaviour,
  read-then-write).
- Plugins (139/155 + dead-letter retry): `plugin.json` `jobs[]` and
  `dashboardWidgets[]` (validated, unique, consent-screen declarations,
  published plugin.schema.json regenerated, `MayoPluginManifest` types).
  Declared job names are the only ones `ctx.schedules.at` may queue
  (undeclared = refused; no declaration = old behaviour, `schedules`
  permission still required). Widgets render as permission-filtered
  cards on the admin dashboard (`GET /plugins/dashboard-widgets`).
  Dead-letter records (`plugin_job_dead:` rows) can be re-queued due
  now with fresh attempts or discarded
  (`POST`/`DELETE /plugins/:slug/diagnostics/dead-jobs/:id[/retry]`,
  `plugins:manage`, audited; record cleared only after re-queue).
  No migration, no new permission or capability; sandbox/consent/CSP
- Tests first: unit + integration `core-r7-plugin-api4` failed 4/4
  before, pass 7/7 after. Neighbours pass: plugin-jobs, webhooks,
  comments-visibility, plugin-ctx-drift, plugin-schema,
  plugin-declarations (44), access-matrix 2 (regenerated; generator
  re-sorts). Build pass; typecheck pass (astro check 0, server + admin
  tsc clean); eslint changed files 0 errors. OpenAPI regenerated
  (+5 routes). Not run: full suite, PostgreSQL/MySQL, Windows/macOS,
  real browser (dashboard widget cards not clicked by hand), CI.
- Still open: dead-letter records are only created once the round-5
  dead-letter history lands (retry/discard read that storage shape);
  cursor still not on users/media/terms/menus lists; If-Match outside
  models is read-then-write; 136 generated ctx .d.ts, 137 certification
  cycle, 138 namespaced public API/OpenAPI fragments untouched.
## 2026-12-31: archive head, preview/revision SEO, sitemap type archives, targeted cache purge (tasks 116/117/121/122, partly)
- Archive head: `getRouteSeo()` returns Home › archive breadcrumbs, a
  self-canonical (only `?page=` kept), `mayoFeed` (term/author archive
  RSS/Atom/JSON addresses) and `mayoRobots: 'noindex, follow'` for empty
  category/tag/author/type archives; MayoHead and the default theme print
  them, and the routers send the matching `X-Robots-Tag`. Pure helpers
  `archiveFeedPaths` / `emptyArchiveRobots` / `postSeoPath` in
  `shared/seo.ts`; `RouteSeo` type exported, extension-api updated.
- Preview/revision: a draft preview's canonical names the post's real
  address (was `/__preview`) with a `noindex, nofollow` robots meta;
  revision list/compare/restore answers send `X-Robots-Tag: noindex,
  nofollow` and `Cache-Control: private, no-store`.
- Sitemap per-type flag: `custom_post_types.has_archive` now also lists
  that type's archive address (newest `lastmod`) once it holds a public
  post; flag-off types (pages) list posts only. No migration.
- Cache: new `services/cache/post-cache.ts`; one-post create/update/
  delete/restore/translation-link drops only the copies it can change
  (post, home, type/term/author archives incl. pre-edit terms,
  translations, feed + sitemap prefixes) instead of `invalidateAll()`;
  draft saves drop nothing; a menu-linked post still clears everything.
  Bulk edits keep the full clear.
- Tests first: unit `core-r7-public-seo4` 5 (failed before the helpers
  existed), integration `core-r7-public-seo4` 6. Verified: neighbours
  53/53 (seo, route-cache-invalidate-paths, seo-step3, sitemap,
  sitemap-feeds-v2, revision-restore-cache, feed), build pass, typecheck
  pass (astro 0/0/0 + server + admin tsc), eslint changed files 0 errors
  (1 pre-existing warning), OpenAPI regen zero diff. Full suite,
  PostgreSQL/MySQL, cross-OS and real-browser checks not run here.
- Still open: per-post canonical/robots columns (SEO/API batch), a
  dedicated per-model sitemap flag beyond `has_archive`, WP-API/AI/
  scheduler/importer edit paths still clearing the whole cache, r4 cache
  tags not in this base.
## 2026-12-31: selected bulk retry, scheduled-change retention, backup drill, health (local batch)
- Jobs: `retryJobsByIds` + `POST /tools/jobs/retry-bulk {ids}` (1-100,
  strict body, `settings:manage`, audited `jobs.retried_selected` counts
  only). Only failed/dead requeue, status re-checked in the update;
  running/waiting/finished reported skipped, missing reported notFound,
  duplicates count once. JobsCard gains per-job checkboxes, select-all
  failed and "Retry selected (n)" with the skipped count in the message.
  Distinct from a retry-all-failed endpoint: this is the selection slice.
- Scheduled changes: `cleanupScheduledChanges` drops corrupt/undated
  plans, plans for deleted or trashed posts, and plans >30 days past
  their time (recent catch-up kept); wired into the daily
  `content:trash-purge` run. `purgeExpiredTrash` now clears post
  lifecycle rows (autosave/lock/plan/assignment/reviews) like a manual
  permanent delete — before, purged posts left orphaned plans behind.
  `dueScheduledChanges` ignores undated rows instead of string-comparing.
- Backup drill: `POST /tools/backups/:fileName/verify` (super-admin like
  restore), `mayo backup:verify [<fileName>] [--json]` (newest non
  pre-restore backup when unnamed), Verify button in Admin → Tools.
  Uses the existing `verifyBackupFile`; changes nothing; audited
  `backup.verified` (format + table count only). CLI reference updated.
- Health/doctor: `scheduledChangeHealth` counts (total/overdue/broken)
  feed a new site-health check and a `mayo doctor` line; both warn only
  when a plan is overdue or cannot apply. OpenAPI + access-matrix
- Tests: fail-first unit `core-r7-settings-ops4` (3, failed before the
  helpers existed) + integration same name (3: auth/validation/audit,
  verify good+corrupt+CLI, site-health warn). Neighbours and build
  results are in the batch doc. Not run: full suite, PostgreSQL/MySQL,
  Windows/macOS, real browser, CI. Still open: retry-all-failed admin
  button (separate slice), per-queue concurrency display, destination
  health/clone UI, CI restore-time proof.
## 2026-12-31 — Bulk user import, two-factor setup expiry, duplicate application-password name
- `POST /api/v1/users/import` (users:manage, no-store, audited `user.imported`):
  invite-only bulk import, at most 100 rows, `dryRun` check-first reporting.
  Per-row results; duplicates (existing or repeated in the file, any letter
  case) skipped, credential/status fields refused, role assignment follows
  `canAssignRole`, reserved usernames refused (derived names gain `-user`).
  Admin dialog pastes one person per line. OpenAPI + access matrix updated.
- Pending two-factor setup expires after 30 minutes (the row's `createdAt`
  stamps setup start, no migration): setup answers `expiresAt`, status
  reports `setupPending`/`setupExpiresAt`, an expired confirm answers
  `TOTP_SETUP_EXPIRED` and deletes the stale secret. A fresh setup also
  clears any stale recovery codes.
- Application-password creation answers `duplicateName`/`warning` when a
  live password already uses the name (any letter case); creation still
  succeeds. My account shows the warning.
- Tests: new `core-r8-auth-users5` integration suite (4) failed 4/4 before,
  passes after. Neighbours, build, lint and typecheck recorded in the batch
  report. Still open: avatar upload/crop, passkey last-used date (needs a
  column), credential-cap count-then-insert race.
## 2026-12-31: manual order (menu_order) for posts and terms (task 61, partly)
- `menu_order` column on `posts` and `terms` (all three engines, index per
  type/taxonomy + parent + order). New items append past the group maximum
  unless an order is given; existing rows keep 0 and the title/name
  tiebreak, so nothing visibly reorders on upgrade.
- `POST /content/:postType/reorder` (`posts:update`, caller must be able to
  change every listed item) and `POST /taxonomies/:taxonomy/terms/reorder`
  (`terms:manage`) renumber one parent group 10, 20, 30, ... in a single
  transaction (`ordering-service.ts`); a foreign or duplicate id refuses
  the whole reorder. `updatedAt` is not bumped, so an open editor does not
  look stale. List `?sort=menuOrder`, term lists and public term lists
  follow the manual order; create/update accept `menuOrder`; duplicates
  append. WordPress API `menu_order` read/write, WXR `wp:menu_order`
  export/import, JSON export/import keep the value.
- Admin: Categories/Tags rows drag or move with arrows inside their parent
  group; content list "Manual order" sort with move arrows (same-parent
  neighbours on the page). OpenAPI and access matrix regenerated.
- Still open: no backfill of existing rows into spaced values, WP list
  `orderby=menu_order` is not honoured, content-list arrows only see the
  current page, and a real-browser drag check.
## 2026-12-31 — Declared plugin API routes in OpenAPI (task 138 slice)
- `plugin.json` `api.routes` (max 100): method/path/summary, access
  public|signed-in, optional permission, status 200/201/204, query params,
  restricted JSON Schema request/response (no `$ref`, depth 8, 200 nodes,
  strict keys, duplicates and public+permission refused at manifest parse).
- Published only while the plugin runs with approved `rest:register`:
  merged into served `/api/v1/openapi.json` + `/api/docs` under
  `/api/v1/<slug>` (tag `plugin:<slug>`, core operations never replaced,
  core-prefix slugs skipped), own description at
  `GET /api/v1/plugins/:slug/openapi.json` (404 inactive/undeclared);
  both ETag/304. Cleared on deactivate. Consent declarations list the
  routes; `plugin:check` errors/warns on declaration vs `rest:register`;
  starter declares `/hello`; `MayoPluginApiRoute` types exported.
- OpenAPI + access matrix regenerated. No migration, no new permission:
  the declaration is documentation, mounting rules unchanged.
## 2026-12-31 — Public/SEO/privacy: missing-page recovery + private-page indexing
- Themed 404/410 suggestions (task 119 leftover): new
  `missing-page-suggestions.ts` ranks public, published, already-live posts/
  pages by slug/title words shared with the missing address (any script,
  locale-preferred, at most five; draft/members/password/future never shown).
  Wired into the default NotFound template (suggestions + site search box +
  410 wording), the generated theme router (`suggestions` prop +
  `Astro.locals.mayoSuggestions`) and `getMissingPageSuggestions()` in
  `mayocms/theme`; extension-api updated.
- Private-page indexing: `getRouteSeo()` returns `mayoRobots: 'noindex,
  follow'` for search and 404/410 routes, printed as meta robots by
  `<MayoHead />` and the default theme; sign-in/register/account set
  `noindex, nofollow` header + meta. robots.txt disallows signed preview
  links (`/__preview`, `/*?mayo_preview=`) and deliberately not the auth
  pages, whose noindex crawlers must be able to read.
- Core public addresses are core-owned: `/login`, `/register`, `/account`,
  `/search`, `/__preview` and `/.well-known/change-password` are reserved
  (redirects/plugin pages/no-code routes cannot shadow them; look-alikes
  like `/login-help` stay free), listed in the route table in serving
  order, and change-password redirects to the account page for password
  managers. Side effect, intended: those paths no longer fire `page_view`.
- Tests first: unit `core-r8-public-seo5` failed before the service existed,
  then 5/5; integration `core-r8-public-seo5` 4/4 (404 suggestions exclude
  draft/members/future, auth/search noindex header+meta, change-password,
  reserved redirects). Neighbours seo 18 + route-table 5 + seo-step3/
  redirects/sitemap-feeds-v2 31 pass. Build pass, typecheck pass (astro
  0/0/0 + server/admin tsc), eslint changed files 0 errors (1 pre-existing
  `pathToFileURL` warning in app.ts), OpenAPI regen zero diff (no API route
  changed). No migration, no new dependency or env var.
- Still open: HTML-template themes get no suggestions (Astro themes only);
  suggestions scan the newest 500 public posts, so a very old page on a
  huge site may not be suggested; locale-prefixed auth/search addresses
  (e.g. `/fr/search`) are not reserved.
## 2026-12-31 — Settings/ops round 8: cache, recurring jobs, backup prune (local batch)
- Page cache is now visible and clearable by hand: `RouteCache.stats()`
  (entries, rough bytes, hits/misses, evictions, expiry, invalidations, hit
  rate; no page addresses), `GET /tools/cache`, `POST /tools/cache/purge`
  (all or up to 100 named paths, strict body, audited `cache.purged`),
  `/metrics` series `mayo_route_cache_*`, and an Admin → Tools Page cache
  card with clear-all / clear-one-page.
- Core recurring maintenance jobs can be brought forward:
  `services/jobs/recurring-jobs.ts` allowlists publish-due, trash-purge,
  webhook-delivery purge and link check only. `GET /tools/jobs/recurring`
  shows next run; `POST /tools/jobs/recurring/:type/run` moves the waiting
  job to now with its status re-checked in the update (claimed in between =
  409, never twice), restarts a missing schedule with the scheduler's unique
  key, and is audited `jobs.recurring_run`. JobsCard gains a Regular
  maintenance section with Run now buttons.
- Backup cleanup with preview: `planBackupPrune`/`pruneBackups` keep the
  newest N, anything younger than the given age, safety `pre-*` backups and
  update-snapshot rollback backups. `POST /tools/backups/prune` is
  super-admin and dry-run unless `dryRun: false` (audited `backup.pruned`
  only on a real delete); `GET /tools/backups` gains a count/total/newest
  summary; Tools shows the summary plus preview/apply; CLI
  `backup:prune [--keep N] [--older-than-days N] [--json] [--yes]` previews
  without `--yes` (CLI reference updated).
- OpenAPI regenerated (5 new routes); access-matrix rows added by hand
  (deny/deny/deny each; full regen only reorders existing rows). Audit
  plain-word labels added for the three new actions.
- Tests first: unit `core-r8-settings-ops5` (3, failed before the services
  existed), integration same name (3: cache purge/audit, recurring
  bring-forward/queue/refusal, backup preview/apply/CLI). Neighbours pass:
  route-cache suites, cli-docs, access-matrix, openapi-contract, jobs-v2,
  db-backup-restore, audit-actions-table. Build, typecheck (astro + server +
  admin tsc) and eslint on changed files (0 errors) pass. Not run: full
  suite, PostgreSQL/MySQL, Windows/macOS, real browser, CI.
- Still open: per-queue concurrency admin setting and queue/priority display
  (needs the queue/priority columns), destination health/clone UI, support
  mode and staging (owner), remote database fields (owner approval).
## 2026-12-31 — Bulk user actions, role copy, credential rename, security summary
- `POST /users/bulk` (suspend/activate/set-role, up to 100 ids, per-row
  updated/skipped/error results, `private, no-store`, audited
  `user.bulk_updated`): own account and the last active super-admin are
  skipped, suspending ends sessions at once, pending invitations are never
  activated here, target-rank and role-assign rules match single edits.
  Users & Roles gains row checkboxes and a bulk bar.
- `POST /users/roles/:id/clone`: copies permissions into a new custom role
  (fresh unique id, audited `role.cloned`); super-admin cannot be copied and
  nobody clones permissions they do not hold. Copy button in Roles.
- `PATCH /auth/app-passwords/:id` and `PATCH /auth/passkeys/:id` rename your
  own credential (signed-in only, 404 for someone else's; duplicate live
  application-password name warns). Rename buttons in My account.
- `GET /auth/security-summary`: two-factor/recovery, passkey, application
  password (live/expired/never used) and session counts, no secrets,
  `private, no-store`; shown as one line in My account.
- OpenAPI regenerated (bulk, clone, summary) and the access-matrix fixture
  gains the two users routes. No migration, no new dependency.
- Tests first: `core-r9-auth-users6` (4) failed 4/4 on the base, passes 4/4;
  neighbours users-paging, roles-and-statuses, roles-editor, access-matrix,
  openapi-contract, auth-rbac, sessions-list pass (8 files / 24 tests with
  the new suite). Build and typecheck pass; ESLint on changed files 0 errors
  (1 pre-existing warning in auth.ts). Full suite, PostgreSQL/MySQL/MariaDB,
  Windows/macOS, real browser and CI not run here.
- Still open: avatar upload/crop/media picker, passkey last-used date
  (column/migration), credential-cap count-then-insert race, `/auth/*`
  access-matrix coverage, bulk delete (deliberately not added: content
  reassignment per account needs its own design).
## 2026-12-31 — Core content/editor round 9 (local batch, not pushed)
- WP-v2 terms/media completed: single read, update (POST/PATCH/PUT) and
  delete for categories/tags (force required, children reparented,
  post_terms cleaned, `created_term`/`delete_term` hooks, cache cleared)
  and for media (list visibility rule on single read, alt/title/caption/
  description update with the core owner rule, DELETE trashes and
  `force=true` only purges from trash). Post/term lists honour
  `orderby`/`order` (terms also `count`); unknown values answer 400
  `rest_invalid_param` instead of being ignored. `menu_order` ordering
  waits for the manual-order column batch to merge.
- WXR preview counts attachments in the file and distinct pictures an
  import would copy (text pictures, old-site file links, featured
  pictures), plus old-site links left behind; nothing is fetched or
  written. Tools shows the numbers.
- Assignment email (70): assignee is emailed on assignment or note/due
  change, never on self-assign/unchanged re-save/inactive assignee;
  answer carries `notification`, editor wording matches. Direct mail
  like the comment notice; route through the notification centre when
  it lands so preferences apply.
- Verified locally (SQLite): new `core-r9-content-editor6` integration
  tests 5/5 (fail-first 4/4, media case fail-first separately);
  neighbours wp-v2-writes, term-management, wp-v2-api pass,
  wp-import-preview needs the built dist for its public-page checks.
  No migration, no new dependency. Still open: assignment reminders,
  Medium zip, S3 direct upload, permalink structure, admin languages
  beyond sign-in.
## 2026-12-31: plugin certification, generated plugin types, rate-limit headers (tasks 136/137/141, partly)
- `mayo plugin:certify <dir> [--json] [--strict]` (137): scored
  marketplace-readiness report on top of `plugin:check` — description,
  author, licence, links, Mayo range, semver, README, CHANGELOG covering
  this version, LICENSE file, high-risk permissions, host-bound secrets,
  documented provided hooks, folder hygiene/size. Grades certified
  (no fail, score >= 90) / ready / not-ready; `--strict` requires
  certified. Manifest gains optional `license`, `homepage`, `repository`
  (http(s) only; schema + `mayocms/plugin` types regenerated/updated).
- `mayo plugin:types <dir> [--out]` (136): generates `mayo-plugin.d.ts`
  from the plugin's own `plugin.json` — settings keys/value types, model
  Record/Input interfaces, declared permission/capability/role/secret/
  hook/service/requires name unions over the drift-checked base types.
- API (141): rate-limited answers carry `RateLimit-Limit`/`-Remaining`/
  `-Reset` (stacked limiters report the tightest budget); OpenAPI
  documents the 429 answer on exactly the 49 operations with a limiter
  (limiter definitions between routes are stripped before matching, so
  neighbours are not flagged). Starter plugin declares license/mayo/
  manifestVersion and points at check/certify/types.
- Tests first: `tests/unit/core-r9-plugin-api6.test.ts` (9, failed before
  the modules existed). Verified: that suite plus package-check,
  plugin-ctx-drift, openapi-drift, reference-docs, api-deprecation (46),
  rate-limit-proxy, starter-kit, starter-download, plugin-schema,
  cli-docs, access-matrix (unchanged — no new routes). Build pass,
  typecheck pass (astro check 0, server + admin tsc clean), eslint
  changed files 0 errors (1 pre-existing warning in openapi.ts).
  Full suite, PostgreSQL/MySQL, Windows/macOS, real browser not run.
- Still open: certification is a local report — no marketplace-side
  review/signing cycle or admin UI; generated types cover the manifest,
  not per-permission ctx narrowing; rate-limit headers are the legacy
  trio, not the combined draft `RateLimit` field.
## 2026-12-31 — Public/SEO: canonical addresses, comments feeds, archive structured data (Phase 7, partly)
- One canonical address per public page: bare `/<slug>` for a post and
  `/page/<slug>` for a page 301 to `/post/<slug>` / `/<slug>`; trailing or
  duplicate slashes, `index.html` tails, `?page=1`/junk page parameters and
  case-only differences 301 to the canonical form (owner redirect rules answer
  first, one hop — the canonical middleware sits after the redirect manager).
  Shortlinks `/?p=<id>` / `/?page_id=<id>` 301 to a public, already-live post
  or page only. Route segments are percent-decoded, so a Gujarati slug finds
  its post. `ThemeRoute.redirectStatus` carries 301 vs 302 through both
  routers. A suspended/pending author archive now 404s.
- Comments feeds: `/comments/feed.xml|atom|json` and
  `/<type>/<slug>/comments/feed.…` (page: `/<slug>/comments/feed.…`) —
  approved comments on public, already-live posts only, no email ever;
  reserved paths + route-table entries; comment moderation drops the feed
  cache copies; head alternate link + `#comment-<id>` anchors.
- Head: CollectionPage+ItemList (home/category/tag/type), ProfilePage+Person
  + `og:type=profile` (author), hreflang alternates + Link header and
  Content-Language for home/archives, meta robots
  `max-image-preview:large` on indexable pages only, body-derived meta
  description, cleaned/truncated descriptions, Twitter card large only with
  a picture, shortlink, apple-touch/mask icons, featured-image preload.
  `getRouteSeo` returns a typed `RouteSeo`; MayoHead and the default theme
  print the same fields.
- Sitemap: `lastmod` normalised to ISO (SQLite timestamp shape was invalid),
  duplicate `<loc>` entries dropped. robots.txt disallows `/__mayo/`;
  security.txt gains Canonical; `/favicon.ico` redirects to the configured
  icon. No migration, no new dependency, no new env var, no API route.
- Tests first: unit `core-r9-public-seo6` 10 (failed before the helpers
  existed), integration `core-r9-public-seo6` 4. Neighbours: seo unit 18,
  route-table 5, seo-step3, sitemap, sitemap-feeds-v2, feed, redirects 15,
  route-resolver. Still open: IndexNow, oEmbed rich embed, manifest
  screenshots, feed-length owner setting (owner/CI-sized, as before).
## 2026-12-31: ops settings, storage, backup destination, stuck-job recovery (tasks 161/163/164/165, partly)
- New owner settings in Admin → Settings → Writing, registered in the
  settings catalogue (regenerated) and carried by export/import/reset/
  revert: `pageCacheMaxEntries` (0 = off, else 10-5000, default 200),
  `pageCacheTtlMinutes` (1-1440, default 10), `backupIntervalHours`
  (0/6/12/24/72/168, default 24), `backupRetentionCount` (3-100,
  default 10). `services/system/ops-settings.ts` parses with safe
  fallbacks; `RouteCache.configure()` applies limits live (shrink drops
  least-recently-used, 0 keeps nothing) on save, transfer and boot; the
  backup scheduler re-reads the settings every check, and manual/CLI
  backups use the retention setting. Signed-out settings reads show
  defaults for these private values.
- `GET /tools/storage` + `mayo storage [--json]` + Tools Storage card:
  bounded, link-safe disk usage by uploads/backups/database/themes/
  plugins with free-disk totals, counts only. Site health: low-disk
  warn, backup overdue at twice the chosen interval (off = no warn),
  stuck-jobs warn.
- `GET /tools/backups/destination` (super-admin) +
  `mayo backup:destination [--json]`: local writable/count/bytes/age,
  off-site configured or same-as-media-bucket (names/keys never shown),
  schedule next-due/overdue.
- Job stats gain `stuckRunning`; `recoverStaleJobs` now returns
  `{recovered, dead}`; `POST /tools/jobs/recover-stale` +
  `mayo jobs:recover-stale [--json]` (audited `jobs.recovered_stale`,
  plain-word label) and a JobsCard Recover button when stuck > 0.
  OpenAPI regenerated (3 routes), access-matrix 3 rows deny/deny/deny,
  CLI reference updated. No migration, no new dependency.
- Fail-first: unit `core-r9-settings-ops6` failed before (module
  missing), now 4/4; integration same name 3/3. Neighbours pass:
  settings-registry, site-health, route-cache x3, cli-docs, cli-v2,
  backup-scheduler, jobs-v2, settings-transfer, audit-actions-table,
  access-matrix, openapi-contract. ESLint changed files 0, build exit 0.
  Not run: full suite, PostgreSQL/MySQL/MariaDB, Windows/macOS, real
  browser, CI.
- Still open: per-queue concurrency admin surface, retry-all-failed
  admin button, destination clone, CI restore proof, support mode and
  staging (owner), remote DB fields (owner YES).
## 2026-12-31: auth/users recovery, bulk invite resend, role move on delete
- Admin security recovery: `POST /users/:id/reset-two-factor` (another
  account only, target-rank rule, sessions end, owner emailed, audited
  `user.two_factor_reset`, 409 when two-factor is not on) and
  `POST /users/:id/revoke-credentials` (chosen sessions/application
  passwords/passkeys ended with counts, audited
  `user.credentials_revoked`; own current session kept). Users & Roles
  gains a per-person sign-in help dialog.
- `POST /users/bulk-resend-invite`: fresh 7-day links for pending
  accounts only, per-account results, links only when email is not set
  up, audited. User list gains `pendingLinkExpiresAt`, case-insensitive
  `?sort=&order=` (junk answers 400) and a sort picker; pending rows show
  link expiry and a resend button, plus resend-all-pending on the page.
- Role delete with users: `?reassignTo=<role>` moves them in the same
  transaction (assign rule checked, `set_user_role` hooks, audit details);
  without it the 409 now names the count. Roles screen asks where people
  move instead of disabling delete.
- Own account: `GET`/`DELETE /auth/email/pending` shows/cancels a waiting
  email change (active accounts only, audited); My account shows it with
  a cancel button. `POST /auth/resend-verification` sends a fresh link to
  a pending self sign-up with the same answer for every address and the
  mail sent after answering. Deleting a missing application password or
  passkey answers 404.
- OpenAPI regenerated; access-matrix fixture gains the three new
  `/users` routes. Fail-first `core-auth-users7` 7/7 failed before,
  7/7 after.
## 2026-12-31: WordPress list filters, taxonomies/search/comments reads, review-comment email (tasks 61/70, partly)
- WP post/page/custom-type lists honour `search` (members/password bodies
  never searched), `slug`, `author`/`author_exclude`,
  `categories`/`categories_exclude`, `tags`/`tags_exclude`, `sticky`,
  `parent`/`parent_exclude`, `include`/`exclude`, `after`/`before`,
  `modified_after`/`modified_before`, multi-value `status` and
  `context=embed`; invalid values answer 400 `rest_invalid_param` instead
  of the old silently-unfiltered list. Term lists gain `hide_empty`
  (published posts only), `include`/`exclude`, `slug`, `parent`, `post`.
  Media lists gain `search`, `media_type`, `mime_type`, `include`/`exclude`,
  `author`, `after`/`before`, `orderby=date|title|slug|id` + `order` and
  real `per_page`/`page` totals (visitor visibility rule unchanged; the
  public scan is capped at 2,000 matching files). User lists gain
  `search`, `include`/`exclude`, `roles` (managers only), `orderby`.
  `_fields` on all of these.
- New reads: `/wp/v2/taxonomies[/<slug>]`, `/types/<slug>` (types also list
  `attachment`), `/statuses/<slug>` (statuses gain `archived`),
  `/users/<id>` (visitor: published author only, no email/role),
  `/search` (published only) and read-only `/comments[/<id>]` (approved on
  published posts for visitors; hold/spam/trash/all + `author_email` for
  `comments:moderate` only; ids are Mayo UUIDs; writing stays on
  `/api/v1/comments` with its honeypot/rate-limit/moderation).
- Review comments email the post author + assignee in the background
  (never the writer, inactive people skipped, mail failure never fails
  the save); the answer carries `notification`. Route through the
  notification centre when it lands so preferences apply.
- Tests: `core-r10-content-editor7` integration (6, fail-first). No
  migration, no new dependency, no new `/api/v1` route.
- Still open: WP comment writing/moderation, term `search`/`count` and
  post/term `orderby` (other local batches), due-date reminders and
  per-user email preference (notification centre), review-comments UI.
## 2026-12-31 — Webhook/job/plugin list contract, stats, reschedule (local batch)
- New `http/list-contract.ts`: `fields=` sparse fieldsets (id/slug always
  kept), whitelisted `sort=`/`-sort=`, strict boolean filters; unknown
  names answer 422 + `error.details`.
- Webhooks: list `?active=&event=&search=` + sort + fields (count follows
  the filters; a `*` subscription matches any event filter), `PATCH`
  alias of the partial `PUT`, deliveries `?event=` + fields, one-delivery
  read and `GET /:id/stats` (by status/event, success rate, last
  success/failure) with ETag/304, and bulk
  `POST /:id/deliveries/redeliver-failed` (1-100, turned-off webhook
  refuses 409). Admin delivery log shows the stats line and a
  "Resend failed" button.
- Jobs: list `?due=overdue|upcoming&search=&sort=&fields=&limit=`;
  `PATCH /tools/jobs/:id {runAt?, maxAttempts?}` reschedules a
  waiting/failed job (audited `job.rescheduled`, attempt count kept,
  maxAttempts must stay above it, runAt at most 366 days ahead;
  running/completed/dead refuse 409).
- Plugins: list `?active=&builtin=&search=&sort=&fields=` with optional
  paging (no page/limit = whole list as before, `meta.pagination` always
  present); `GET /plugins/:slug` single read in list-item shape with
  ETag/304. No new capability or permission; sandbox/consent unchanged.
- OpenAPI regenerated; access-matrix +6 deny rows (hand-added to avoid
  re-sort churn). Extension API §3.6 + CHANGELOG updated.
- Fail-first `core-r10-plugin-api7` (3, failed before); neighbours
  webhooks/background-jobs/jobs-v2/access-matrix pass (40 with new).
  Still open: cursor on these lists, admin UI for job reschedule and
  plugin filters, per-webhook delivery cursor.
## 2026-12-31: date archives, adjacent/related, full-content feeds, search paging (tasks 116/117/119, partly)
- Date archives `/YYYY`, `/YYYY/MM`, `/YYYY/MM/DD` (`kind: 'date'`, template
  `date` then `archive`, paged, Home › year › month breadcrumbs via
  `getRouteSeo`); an empty period falls through to a page of that name or
  the 404. Theme API gains `getDateArchives()`, `getAuthors()` (never an
  email), `getAdjacentPosts()` and `getRelatedPosts()` — public, already-live
  posts only, so a locked or future post is never pointed at; the default
  theme shows previous/next and related posts under a post.
- Search results page like archives (`?page=N`, prev/next keep the query,
  canonical keeps `q`); `?s=` is accepted beside `?q=`, and `/?s=<query>`,
  `/?feed=rss2|atom|json` and `/feed` 301 to the canonical search/feed
  address (after the redirect manager, so an owner's redirect still wins;
  a page named `feed` is shadowed). `/feed` is reserved and listed in the
  route table.
- Feeds carry each post's full rendered body with absolute addresses
  (RSS `content:encoded` + `dc:creator` + `lastBuildDate`, Atom `content`
  + author `uri`, JSON `content_html` + `image` + author `url`); a post
  with no excerpt summarises its opening words. A suspended/pending
  author's feed answers 404 like their archive. Form blocks are left out
  of feed bodies; members/password bodies never appear.
- Tests first: unit `core-r10-public-seo7` 5/5 failed before the shared
  helpers existed, then pass; integration `core-r10-public-seo7` 4/4
  (date archives incl. locked teaser + empty/impossible 404, adjacent/
  related exclusions, feed bodies in all three formats, aliases + search
  paging). Neighbours pass: feed, route-resolver, archive-paging, seo
  unit, sitemap-feeds-v2, redirects, seo-step3, access-matrix,
  astro-router-template, route-table. Build pass, typecheck pass
  (astro check 0/0/0), eslint changed files 0 errors (2 pre-existing
  warnings), OpenAPI regen zero diff. Not run: full suite, PostgreSQL/
  MySQL, Windows/macOS, real browser/feed readers, CI.
- Still open: date archives are not in the sitemap (deliberate, thin
  pages), no author/term index route (theme helpers only), feed body is
  capped at 100k characters, locale-prefixed `?s=`/`?feed=` aliases are
  not redirected.
## 2026-12-31 \u2014 Settings/ops: planned maintenance, jobs pause, audit retention, diagnostics download
- Planned maintenance windows in the existing `data/maintenance.json`
  (`schedule` beside the manual switch; manual on/off never cancels a plan,
  expired windows drop themselves, max 7 days / a year ahead, 422 otherwise).
  Middleware `Retry-After` follows the window end (bounded). Routes
  `PUT/DELETE /tools/maintenance/schedule`, CLI `maintenance:schedule
  [--clear]`, Tools card (`OpsCard`), audited.
- Jobs pause switch (`data/jobs-paused.json`, corrupt file fails open and is
  flagged): automatic worker/cron drains claim nothing while paused
  (`drainJobQueue` `respectPause`, worker cycle passes it); explicit admin
  run-now still runs held work. `POST /tools/jobs/pause`, stats carry
  `paused`, Jobs card toggle + warning, CLI `jobs:pause|resume`, audited.
- Job failure summary by type (scrubbed errors, bounded) and built-in
  recurring-schedule overview (next due / last finished / overdue):
  `GET /tools/jobs/failures|recurring`, CLI `jobs:failures|recurring`,
  Jobs card sections.
- Audit retention as an owner setting (`audit_retention_days`,
  0/30/90/180/365/730, default 365, non-public, export/import/reset carry
  it; `AUDIT_RETENTION_DAYS` environment wins and the source is named).
  Corrupt stored values fall back to 365, never to off. Daily sweep reads
  the setting. Preview + purge-now: `GET/POST /tools/audit-retention[/run]`,
  CLI `audit:retention [--run --yes]`, Tools card, audited.
- Diagnostics bundle download (`GET /tools/diagnostics/bundle`, audited):
  health + security checks, maintenance/jobs/backups/audit state, secrets
  scrubbed, no site path. Settings-history revert preview
  (`GET /settings/history/:id/diff` + panel button; snapshots stay server-side).
- Site health: maintenance (long-running warns, planned is ok) and
  jobs-paused checks when the caller supplies state; metrics gauges
  `mayo_maintenance_active`, `mayo_jobs_paused`.
- OpenAPI, access matrix (9 rows, deny/deny/deny, verified by the matrix
  suite) and settings catalogue regenerated; CLI reference updated.
- Fail-first: unit `core-r10-settings-ops7` (6) failed before (module
  missing), integration same name (3) covers auth/422, pause vs run-now,
  setting visibility, preview/purge, bundle scrubbing, history diff, CLI
  agreement. Neighbours pass: settings-registry, diagnostics, site-health,
  maintenance, audit-log-service, cli-docs, openapi-drift (8 files/43);
  access-matrix, audit-actions-table, openapi-contract, settings-transfer
  (4/17); background-jobs, jobs-v2, cli-v2 (3/39). Build pass, typecheck
  pass (astro 0 + server/admin tsc), eslint changed files 0 errors and no
  new warnings (8 pre-existing in app.ts/audit-log-service).
- Not run: full suite, PostgreSQL/MySQL/MariaDB, Windows/macOS, real
  browser, CI. No migration, no new dependency.
## 2026-12-31 — Auth/users: bulk delete, invite cancel, admin reset link
- `POST /users/bulk-delete` (1-100 ids, de-duplicated, per-row
  deleted/skipped codes; self, unknown, stronger-role, last active
  super-admin and content-without-`reassignTo` rows skip; hooks,
  member-level cleanup and audit per deleted account),
  `POST /users/:id/cancel-invite` (pending only; unused links deleted,
  account stays pending), `POST /users/:id/send-password-reset`
  (active only, target-rank rule, `no-store`, link emailed and never
  returned), `GET /users/roles/:id/users` (paged), user list gains
  `twoFactorEnabled`/`passkeyCount`/`appPasswordCount`/`sessionCount`
  for the page, and `DELETE /auth/app-passwords/expired` clears the
  caller's own expired application passwords. Users & Roles shows the
  counts plus Cancel invitation / Send reset link; My account shows
  expiry and a clear-expired button. OpenAPI and access matrix updated.
- Fail-first `core-r11-auth-users8` 5/5 failed on base. Verification
  details are in the batch report; full suite, PostgreSQL/MySQL,
  Windows/macOS, browser and CI were not run for this local batch.
- Still open: avatar upload/crop, passkey last-used date (needs a
## 2026-12-31 — WordPress custom taxonomies, revisions/autosaves, menus, due reminders
- WP term surface generalised: categories, tags and every custom taxonomy
  (`/wp-json/wp/v2/<slug>`, mounted on first use before custom post types)
  share list (`?search`, paging, published count), single, create, update
  and `DELETE ?force=true`; writes need `terms:manage`, name/slug/
  description caps, slug clash 400 `term_exists`, parent must be in the
  same taxonomy, cycles refused, children reparent up and post links are
  removed in one transaction, `created_term`/`delete_term` hooks fire.
  Posts answer and accept custom-taxonomy term ids under the slug.
- Revisions/autosaves per post type in WP shape for callers who may edit
  the post (own, or `posts:edit-others`): list/single/delete revision
  (force only), list/create own autosave over the core autosave store —
  an autosave never changes the post. Ids are Mayo UUIDs.
- Menus read-only in WP shape (`/menus`, `/menus/:id`, public
  `/menu-locations`, `/menu-items?menus=` with parent/order and resolved
  page/post links; unpublished targets give no URL). Menu ids are UUIDs.
- WP settings gain `timezone_string`, `date_format`,
  `default_comment_status`, `comment_moderation`; known keys validate
  (timezone must be IANA, `posts_per_page` 1–100) with 400
  `rest_invalid_param` instead of silent storage.
- Editorial due reminders (task 70): hourly `editorial:due-reminders`
  job (seeded by the scheduler) plus `mayo editorial:remind [--json]`
  email the assignee once per exact due date when due within 24h or
  overdue; published/trashed posts and inactive assignees are skipped,
  mail failure leaves the stamp unset for retry, a new due date earns a
  new reminder. Editor assignment panel shows overdue/due-soon badges.
- Tests: `core-r11-content-editor8` integration (4, fail-first).
  Neighbours wp-v2-api/wp-v2-writes/term-management/content-lifecycle/
  menu-builder (5 files/39), openapi-contract/access-matrix/cli-startup
  (3 files/5) pass — no new `/api/v1` route, so no OpenAPI/matrix regen.
  Not run: full suite, PostgreSQL/MySQL, Windows/macOS, real browser, CI,
  live SMTP (transport stubbed).
- Still open: WP menu writing, default-category delete protection (no
  such setting), per-user reminder preference (notification centre),
  review-comments admin UI, permalink structure (82), S3 direct upload
  (74/75), admin languages beyond sign-in (81).
## 2026-12-31 — Plugin/API admin contract batch (local branch `batch/2026-12-31-r11-plugin-api8`)
- Plugin settings fields can declare `min`/`max` (number) and `maxLength`
  1–20000 (text/textarea/password) in `plugin.json`: refused at install when
  misplaced or when the default breaks them, enforced on save, shown as admin
  input limits; `mayocms/plugin` types and `docs/plugins/plugin.schema.json`
  updated. Settings read sends an `ETag`/304 (password values never included),
  `PATCH` saves like `PUT`, an empty save is a 400, and `If-Match` guards a
  save (412, nothing written; the answer carries the new `ETag`).
- Diagnostics: `GET /plugins/:slug/diagnostics?level=&search=&limit=` filters
  the newest matching log lines with `logCounts` per level and an `ETag`;
  `DELETE` clears the in-memory lines/host-call counts (audited
  `plugin.diagnostics_cleared`; the saved failure record stays). Admin dialog
  gains a level filter and Clear button.
- Webhooks: create/update bodies are strict (unknown keys / empty update =
  400 with `error.details`), a test send to a turned-off webhook answers 409
  `WEBHOOK_DISABLED` (same as redelivery), and
  `POST /webhooks/:id/deliveries/purge` deletes that webhook's finished
  deliveries older than `{ olderThanDays, status }` (pending never purged),
  with a delivery-log button.
- Jobs: `GET /tools/jobs/:id` single read with `ETag`/304 (payload redacted),
  `POST /tools/jobs/process` accepts strict `{ limit, concurrency, types }`,
  and `purge-dead?type=` refuses a type name the queue would never accept.
  OpenAPI and access matrix regenerated/hand-extended for the new routes.
- Verified: fail-first integration `core-r11-plugin-api8` failed 4/4 before,
  passes 4/4 after; neighbours webhooks, background-jobs, jobs-v2,
  plugin-settings-page, admin-plugin-diagnostics, plugin-ctx-drift (49) and
  access-matrix, openapi-drift, reference-docs, plugin-schema (19) pass;
  build passes. Not verified: full suite, PostgreSQL/MySQL, Windows/macOS,
  real browser, CI.
- Still open: diagnostics are per-process memory (another server's lines are
  not shown); settings `If-Match` is read-then-write, not atomic; webhook
  delivery purge has no per-event selector.
## 2026-12-31 — Public/SEO round 11 (local batch, morning approval)
- WordPress plain-permalink aliases (`/?cat=`, `/?tag=`, `/?author=`,
  `/?post_type=`, `/?name=`, `/?pagename=`) 301 to canonical addresses after
  the redirect manager; slug forms only, draft/members slugs unconfirmed.
- Public paged comments read (`GET /api/v1/comments/public`), comment
  `parentId` in the theme DTO, `getCommentCount`/`threadComments`/
  `shareLinks` theme helpers; default theme share row, threaded comments
  with reply + anchors, comment-count JSON-LD.
- Search API paging with canonical paths/snippets and
  `GET /api/v1/search/suggest`; access matrix and OpenAPI regenerated
  (both new routes).
- Tests: unit + integration `core-r11-public-seo8` (4 + 4); neighbours,
  build, lint and typecheck recorded in the batch report. Full suite,
  PostgreSQL/MySQL, Windows/macOS and a real browser not run.
## 2026-12-31 — Settings/ops: cron heartbeat, job-history + backup-age settings, maintenance allowlist
- Heartbeat (`services/jobs/cron-heartbeat.ts`): cron calls and throttled
  worker cycles record `{at, ok}` in shared state (30-day TTL, never the
  secret). `GET /tools/cron`, `mayo cron:status`, JobsCard line, and a
  Site Health `cron` check only where a scheduler is expected (diskless
  host, configured `CRON_SECRET`, or a past cron call) warn after an hour
  of silence or a failed last run.
- Owner settings `jobHistoryRetentionDays` (0/7/30/90/180, default 7 —
  the old fixed hourly prune) and `backupAgeAlertDays` (0/1/3/7/14/30,
  default 7) in schema/registry/catalogue/Settings → Writing; corrupt
  stored values fall back to 7, signed-out reads see defaults only.
  `previewJobHistory`/`pruneJobHistory`, `GET/POST
  /tools/jobs/history-retention[/run]` (audited `jobs.history_pruned`),
  `mayo jobs:history [--run --yes]`. Worker prune reads the setting.
- Maintenance allowlist: flag file gains `allowedIps` (max 20, exact IP
  or CIDR v4/v6, everyone-ranges refused, corrupt entries dropped,
  IPv4-mapped IPv6 matches). Middleware lets listed addresses through;
  `PUT /tools/maintenance` validates (422), `mayo maintenance:allow`
  shows/sets/clears while manual maintenance is on. Off clears the list.
- Tests first: unit `core-r11-settings-ops8` (5, failed before the
  modules existed) + integration same name (3: settings defaults/anon/
  422, heartbeat + history preview/run + CLI, allowlist 422/bypass/clear).
  Neighbours pass: site-health, maintenance, cron-endpoint,
  settings-registry, owner-settings, cli-docs, openapi-drift,
  settings-transfer, background-jobs, access-matrix (3 rows added),
  audit-actions-table, jobs-v2. Build, typecheck (astro 0 + server/admin
  tsc) and ESLint on changed files clean. OpenAPI + settings catalogue
  regenerated. Full suite, PostgreSQL/MySQL, Windows/macOS, real browser
  and CI not run here.
- Still open: allowlist field beside the maintenance card in admin
  (API/CLI only here), per-type job pause, repeating maintenance windows.
## 2026-12-31: account tools — token replace, own data, permission holders (auth/users, partly)
- Replace an application password token in place
  (`POST /auth/app-passwords/:id/rotate`): current password required,
  signed-in browser only, old token dies at once, id/name/expiry kept,
  last use reset, expired answers 409, shown once with `no-store`,
  audited `app_password.rotated` with a plain-word label and the usual
  security notice. "Replace token" button in My account.
- Download your own personal data (`GET /auth/export`, signed-in browser
  only — an application password gets 403), reusing the privacy export
  (counts and records, never password/token hashes); "Download my data"
  card in My account.
- Sign-in history: `?limit=1-100` (default 20) and
  `?result=all|success|failed` (junk answers 400); failed attempts typed
  with the username now show too (looked up by email and username,
  de-duplicated). Failed-only toggle and Show more in the history card.
- Who holds a permission (`GET /users/permissions/:id/users`, paged,
  unknown permission 404; super-admins always included because that role
  passes every check) and per-user activity
  (`GET /users/:id/activity`: post/revision/media/comment counts and
  last sign-in, target-rank rule, counts only).
- OpenAPI regenerated; access-matrix fixture gains the two new `/users`
  routes. Fail-first: new `core-r12-auth-users9` suite 5/5 failed on
  base, 5/5 after, with access-matrix in the same run. Still open:
  avatar upload/crop, passkey last-used date (migration), bulk-delete
  UI, credential-cap race, `/auth/*` access-matrix skip.
## 2026-12-31: WordPress comment/menu writing and review comments in the editor (tasks 61/70, partly)
- `POST /wp-json/wp/v2/comments` plus moderator update/trash/force-delete,
  through a new shared `comment-service.ts` that `/api/v1/comments` now
  also uses, so the switched-off check, readable-post rule,
  approved-parent rule, moderation, `pre_comment_approved`, hooks, author
  email, cache drops and the `comments` rate-limit bucket are identical on
  both surfaces. Held and spam verdicts read as `status: 'hold'`; the
  commenter's email is answered only to a moderator. Comment ids are Mayo
  UUIDs, `post` is the integer id. One ordering change on the core route:
  a malformed body now answers 400 before the comments-off 403.
- `POST|PUT|PATCH|DELETE /wp-json/wp/v2/menus[/:id]` and
  `/menu-items[/:id]` (`settings:manage`): name/slug (unique), at most one
  of the header/footer locations (assigning takes it from the other menu,
  as the core API does), `auto_add: true` refused; items are entries in
  the menu's stored list (`menu_order` = place in the list), custom links
  pass the same safe-link rule as core menus, `object: page|post` items
  resolve their address (unpublished targets give no URL), parents must
  be top-level, at most 200 items, delete needs `force=true` and children
  move up. Discovery index lists the new routes; `docs/extension-api.md`
  updated.
- Editor sidebar review comments (the UI the lifecycle APIs lacked):
  list with open count, add (draft kept when the save fails),
  resolve/reopen, delete. New
  `DELETE /content/:postType/:id/review-comments/:commentId` (the comment's
  author, or `posts:edit-others`/super-admin; 403 otherwise). OpenAPI and
  access matrix regenerated for the new core route.
- Fail-first: `core-r12-content-editor9` integration tests (3) failed
  before, pass now. Still open: WordPress comment/menu reading is in
  earlier local batches, per-user reminder preferences wait on the
  notification centre.
## 2026-12-31 — Plugin desired-state switching, strict action bodies, audit gaps (local batch)
- `POST /plugins/:slug/activate|deactivate` (`plugins:manage`): desired
  state, safe to retry — already in that state (and running, when on)
  answers `changed: false`, no fresh consent, no second audit entry;
  marked active but not running still activates for real. Toggle shares
  the handler and answers `changed: true`. Body is strict on all three:
  only `grantedPermissions` (unique strings, no coercion) and
  `confirmDataChanges` (boolean); consent matching itself is unchanged,
  sandbox/consent not weakened.
- No-body actions refuse a body with 400 instead of ignoring it: plugin
  rollback, webhook test/redeliver, job retry/cancel/purge-completed/
  purge-dead (`rejectNonEmptyBody` in `http/respond.ts`). Webhook test
  404 now carries the standard `meta`.
- Audit table gains `webhook.test_queued` and `job.retried`/`cancelled`/
  `deleted`/`purged_completed`/`purged_dead` with plain-word labels.
- `GET /plugins/starter.zip?slug=` invalid slug is 400, not a silent
  `my-plugin.zip`; `GET /tools/jobs?type=` validates the type name with
  the queue's own rule (`isValidJobType`).
- OpenAPI regenerated (activate/deactivate added); access-matrix +2
  hand-added deny rows. Fail-first integration `core-r12-plugin-api9`
  (4, failed 4/4 before); neighbours plugin-permissions, webhooks,
  background-jobs, jobs-v2, starter-download, audit-actions-table,
  openapi-contract, plugin-requires (50) and access-matrix (2) pass;
  build, typecheck (astro 0 + server/admin tsc), eslint changed files
  clean. Not run: full suite, PostgreSQL/MySQL, Windows/macOS, browser, CI.
- Still open: no admin UI button for activate/deactivate (toggle stays);
  themes starter.zip still renames an invalid slug silently.
## 2026-12-31: pretty pagination, feed Link header, AI crawlers, reading time (tasks 116/117/119/128, partly)
- WordPress-shaped pretty pagination (`/page/2`, `/category/<slug>/page/3`,
  `/tag/<slug>/page/2`, `/author/<username>/page/2`, `/<type>/page/2` for a
  type with an archive) 301s to the one canonical list address
  (`/?page=2`, …), page 1 to the bare list, other query parameters kept.
  Pure `pagedPathRedirect()` in `shared/seo.ts`; middleware in `app.ts`
  after the redirect manager, so an owner's redirect wins. A published
  page whose slug is the number keeps its address; a type without an
  archive gets no invented alias.
- Public pages send feed autodiscovery as an HTTP `Link` header
  (`feedLinkHeader()`): site RSS/Atom/JSON feeds, archive feed first on
  category/tag/author archives; sign-in/account/search/preview excluded.
- `AI_CRAWLERS` names the current documented tokens (OAI-SearchBot,
  Claude-User/SearchBot, Perplexity-User, Applebot-Extended, Amazonbot,
  meta-externalfetcher, FacebookBot, cohere-ai, Diffbot, ImagesiftBot,
  Omgilibot, Timpibot, YouBot, AI2Bot, DuckAssistBot, MistralAI-User,
  PanguBot, Webzio-Extended, …) for the Settings switch that turns AI
  crawlers away in robots.txt.
- `readingTimeMinutes()` (200 words a minute, markup stripped,
  Gujarati-safe) exported from `mayocms/theme`; the default theme shows
  "N min read" in the post byline, suppressed when locked.
- Tests first: unit `core-r12-public-seo9` 8 (failed before the helpers
  existed), integration `core-r12-public-seo9` 5 (aliases incl. owner
  redirect + numeric page slug + no-archive type, Link header, robots
  tokens, byline). Neighbours seo/sitemap-feeds-v2/redirects 52 pass.
  OpenAPI regenerated: zero diff (no API route). Build, typecheck (astro
  check 0/0/0 + server/admin tsc) pass; eslint changed files 0 errors
  (1 pre-existing warning). Full suite, PostgreSQL/MySQL, Windows/macOS
  and a real browser not run here.
- Still open: locale-prefixed pretty pagination, IndexNow, oEmbed rich
  embed, manifest screenshots, feed-length owner setting.
## 2026-12-31: per-type job pause + worker settings (tasks 161/163, partly)
- One kind of background job can be paused (`data/jobs-paused-types.json`,
  at most 50 kinds, optional reason): the automatic worker cycle and the
  signed scheduler address skip paused kinds, other kinds keep running,
  waiting jobs are kept and running jobs finish. Running waiting jobs by
  hand (`POST /tools/jobs/process`) deliberately still runs them. A corrupt
  pause file fails open and is flagged in the answer, never wedging the
  queue. Surfaces: `GET`/`POST`/`DELETE /tools/jobs/paused-types[/:type]`
  (audited `jobs.type_paused`/`jobs.type_resumed`), CLI
  `jobs:paused-types|pause-type|resume-type`, JobsCard paused list with
  pause/resume.
- Worker numbers that were fixed in code are owner settings now, defaults
  equal to the old behaviour: `jobWorkerConcurrency` (1/2/3/4/6/8, default
  1) and `jobStaleMinutes` (5/15/30/60, default 15), in the settings
  schema/registry/catalogue (non-public; export/import/reset/revert carry
  them), Settings → Writing selects. The worker cycle re-reads them each
  run; a corrupt stored value falls back to 1/15.
- Fail-first: unit `core-r12-settings-ops9` failed before (modules
  missing), now 3/3; integration same name 2/2 (defaults, saved hidden
  from signed-out reads, 422s, pause holds automatic drain only, manual
  run and CLI/API resume release it). Neighbours pass: settings-registry,
  cli-docs, openapi-drift, access-matrix, background-jobs, jobs-v2,
  settings-transfer. Build and lint on changed files clean. OpenAPI,
  access matrix and settings catalogue regenerated. No migration, no new
  dependency, no new environment variable. Full suite, other databases,
  other operating systems, a real browser and CI not run here.
- Still open: per-queue concurrency (needs queue columns), a repeating
  weekly maintenance window, and the rest of tasks 161/163.
## 2026-12-31 — User stats/check/dormant, role permission preview, app-password extend
- `GET /users/stats`: counts by status/role + two-factor coverage of
  active accounts; summary line on Admin → Users.
- `GET /users/check?username=&email=`: case-insensitive availability
  (invalid/taken reasons, never who holds a name), `no-store`.
- `GET /users/dormant?days=7-3650` (default 90, paged): active accounts
  older than the window with no `auth.login` audit entry inside it;
  `lastLoginAt: null` when none is recorded.
- `POST /users/roles/:id/permission-preview`: added/removed/unchanged
  + affected accounts, read-only; super-admin 403, unknown permission
  400, unknown role 404.
- `POST /auth/app-passwords/:id/extend {password, days}`: signed-in
  only, current password, token unchanged; no-expiry/expired 409,
  result capped 3650 days from now. Audited `app_password.extended`
  (plain-word label) + security notice. My account shows each expiry
  and an "Extend 30 days" button. New `extendApplicationPassword`
  service helper. OpenAPI regenerated; access-matrix fixture gains the
  four new `/users` rows (`deny,deny,deny`, hand-added).
- Tests first: `core-r13-auth-users10` 5/5 failed on base, 5/5 pass
  after; with access-matrix, users-paging, roles-and-statuses,
  auth-rbac, openapi-contract: 6 files / 16 tests pass. Build pass,
  typecheck pass (astro check 0 + server + admin tsc), ESLint changed
  files 0 errors (1 pre-existing unused in auth.ts, 5 test `any`).
- Not run: full suite, PostgreSQL/MySQL/MariaDB (queries dialect-
  neutral via `schemaFor(db)`/`lower()`/group-by; dormant max(at) and
  stats join unproven there), Windows/macOS, real browser (stats line,
  Extend button need a walk), CI.
- Still open: check/dormant/preview have no admin UI yet; avatar
  upload/crop/media picker, passkey last-used date (migration),
  credential-cap race, `/auth/*` access-matrix skip.
## 2026-12-31: review replies/editing, menu description/auto-add, WP media list filters
- Review comments (task 70, partly): one-level replies (`parentId`,
  parent must be top-level on the same post) and author-only editing
  (`PATCH` accepts `body` and/or `resolved`, `editedAt` stamped, 403 for
  a non-author body edit) in content-lifecycle + content-dynamic.
- Menus: `description`/`autoAdd` stored beside the menu in
  `site_settings` (`menu-meta.ts`, no migration), surfaced on
  `/api/v1/menus` and Admin → Menus; auto-add menus gain a new top-level
  public page on publish (create, transition, scheduled publish), once,
  capped at 200 items. Omitting the fields on update keeps them.
- WP media list: `search`, `orderby`/`order`, paging, `media_type`,
  `mime_type`, `include`/`exclude`, `author`, `after`/`before` with real
  totals for media managers; public visibility rule unchanged (scan
  capped at 2,000 filtered rows, so public totals are a floor there).
- Tests first: `core-r13-content-editor10` (3, failed before). OpenAPI
  regenerated with no diff (no new route). Still open: review-comment
  notifications/preferences (79/80), WP menu `description`/`auto_add`
  answers (needs the WP menu routes), comment `author_url` storage.
## 2026-12-31: plugin deletion safety, plugin surfaces, strict webhook/job input
- `DELETE /plugins/:slug` now validates before anything is switched off
  or deleted: only `?deleteData=true|false` and no body (else 400 with
  `error.details`, plugin untouched), invalid slug 400
  `INVALID_PLUGIN_SLUG`, unknown slug 404 `PLUGIN_NOT_FOUND`, built-in
  400 `CANNOT_DELETE_PLUGIN`, required-by-others 409. Before, a refused
  delete could still deactivate and, with `?deleteData=true`, destroy
  data a first delete had kept. The answer gains `uninstallPolicy` and
  `dataDeleted` (the manifest policy may decide over `?deleteData`).
- Signed-in surfaces `GET /plugins/admin-pages`, `/blocks`, `/notices`
  accept `?plugin=<slug>` (malformed/repeated/unknown query = 400; an
  unknown slug is an empty answer) and send
  `Cache-Control: private, no-cache` with `ETag`/304, since the answers
  are per user.
- `GET /webhooks` and `GET /webhooks/:id/deliveries` strict
  `page`/`limit` (defaults/caps unchanged, no silent clamping; repeated
  or unknown delivery `status` = 400). `DELETE /webhooks/:id` and
  `DELETE /tools/jobs/:id` refuse a body or any query. Shared helper:
  `server/http/strict-input.ts`. No new capability or permission;
  sandbox/consent/CSP unchanged. No migration, no dependencies, no
  OpenAPI/access-matrix diff (no new operations).
- Fail-first: new `core-r13-plugin-api10` integration suite failed 3/4
  before, passes 4/4 after. Verified locally (Node 24, SQLite): build,
  typecheck (astro check 0, server + admin tsc clean), eslint (0 errors,
  84 pre-existing warnings; changed files clean), and 43 tests in 7 files (the new suite plus
  plugin-uninstall-policy, plugin-shortcodes, webhooks, access-matrix,
  openapi-contract, reference-docs). Full suite, PostgreSQL/MySQL,
- Still open: surface `?plugin=` is a filter, so a typo answers empty
  rather than 404; webhook paging validation runs after the
  webhook-exists check, so bad paging on a missing webhook answers 404.
## 2026-12-31 — Round 13 public/SEO (local only, nothing pushed)
- Feed paging: `?page=N` on every feed (20 a page, cap 1000, junk 400,
  past-the-end empty), prev/next links in RSS/Atom, `next_url` in JSON
  Feed; page 1 stays the bare feed address. Pure helpers
  `parseFeedPage`/`feedPageUrls`/`FEED_PAGE_SIZE` in `shared/seo.ts`;
  one extra row fetched instead of a count query. Cache key gains the page.
- `/.well-known/tdmrep.json` (TDM Reservation Protocol): reservation 1
  while indexing is off or AI crawlers are turned away in Settings, else
  0 — the same switches robots.txt follows. Reserved path + route table.
- Gzipped sitemaps: `/sitemap.xml.gz` and `/sitemap-N.xml.gz` serve the
  same document gzipped (404 exactly where the plain file 404s);
  reserved + route table (snapshot updated).
- Tests: unit `core-r13-public-seo10` 8/8 (fail-first 8/8),
  integration `core-r13-public-seo10` 4/4 (25 seeded posts + sample =
  26, paging in all formats, junk 400s, TDM switch flip, gzip identity).
  Neighbours feed/sitemap/sitemap-feeds-v2/seo-step3 24 pass, seo unit +
  route-table 23 pass. Build pass. No migration, no new dependency/env,
  no API route (OpenAPI unchanged). Counts unchanged.
- Still open: feed page size is fixed at 20 (an owner setting is r6's
  `?limit=` merge-time neighbour); no `tdm-policy` page (nothing to link
  yet); robots.txt does not advertise the `.gz` sitemap.
## 2026-12-31 — Job retry settings + backup-age metrics (tasks 161/163/164, partly)
- Owner settings (Settings → Writing, non-public, registry/catalogue
  regenerated): `jobDefaultMaxAttempts` 1/3/5/10 (default 3, the old fixed
  number; only for jobs whose caller does not set its own tries, so webhook
  delivery keeps its number), `jobRetryBackoffCapSeconds` 30/60/300/900
  (default 60, the old fixed cap; a per-type retry policy registered in code
  still wins), `jobDeadNoticeHours` 0/1/6/24 (default 1, the old hourly
  throttle; 0 turns the gave-up mail off). Corrupt stored values fall back
  to the defaults (`services/jobs/retry-settings.ts`).
- Effective policy is visible: Tools → Background jobs line,
  `GET /tools/jobs/stats` gains `retryPolicy` (settings + code-registered
  per-type policies), `mayo jobs:retry-policy [--json]`.
- Prometheus `/metrics` gains `mayo_backup_age_seconds` (newest backup
  file's age; -1 when there is none; file names never exposed).
- Tests first: unit `core-r13-settings-ops10` (3, failed before the service
  existed) + integration same name (5: defaults/hidden/422, enqueue default
  vs explicit tries, backoff capped at the saved 30s, stats/CLI policy,
  metrics series). Neighbours pass: settings-registry, cli-docs,
  openapi-drift, background-jobs, jobs-v2, settings-transfer, access-matrix,
  owner-settings (after `npm run build`; without dist its public-page cases
  answer 503). Build, typecheck (astro check 0) and ESLint on changed files
  pass. Full suite, PostgreSQL/MySQL/MariaDB, Windows/macOS, real browser
- Still open: per-queue concurrency admin setting + JobsCard queue/priority
  display, repeating weekly maintenance window, maintenance allowlist field
  in admin, destination clone UI (165), CI restore proof (166), support mode
  (167, owner), staging (168, owner), remote DB fields (169, owner YES).
## 2026-12-31 — Auth/users: admin sessions, permission catalogue, sign out everywhere
- `GET`/`DELETE /users/:id/sessions[/:sessionId]` (`users:manage`,
  target-rank rule, `private, no-store`): live sessions with safe fields
  only; revoking one is audited (`user.session_revoked`); the caller's
  own current session answers 409 `SESSION_CURRENT` there.
- `GET /users/permissions?search=`: permissions grouped by area with
  role/account counts. Keep it ahead of any `GET /users/:id` single
  read when merging (a `:id` route would shadow it).
- `GET /auth/app-passwords?state=live|expired|never-used|expiring&
  withinDays=1-365` (junk 400) and a derived `state` on each item;
  `GET /auth/app-passwords/:id` and `GET /auth/passkeys/:id` read one
  of your own credentials with safe fields only (no token, credential
  id or counter), 404 for anyone else's.
- `POST /auth/logout-all` (signed-in browser only, current password,
  rate limited): ends every session including this one, clears the
  cookie, audited (`auth.logout_all` with the live count). Sessions
  card gains a "Sign out everywhere" button behind the password prompt.
  `/users` routes (`deny,deny,deny`, hand-added rows only). No
  migration, no new dependencies.
- Still open: admin sessions/permission catalogue have no admin UI
  yet; avatar upload/crop, passkey last-used date (needs a column),
  credential-cap race and the `/auth/*` access-matrix skip unchanged.
## 2026-12-31 — Default category, term search/count, comment author URL (local batch)
- Default post category (task 61 partly): `defaultCategoryId` site setting
  (Admin → Settings → Reading select; empty = seeded Uncategorized),
  validated to an existing category (422 otherwise), registered in the
  settings catalogue (regenerated). New posts with no category term get the
  default; pages and explicit categories are untouched. The default
  category cannot be deleted or merged away (409 `DEFAULT_CATEGORY`) —
  pick another default first; a stale stored id falls back to Uncategorized.
- Term list: `?search=` (name/slug/description, `%`/`_` literal via
  `ESCAPE '!'`) and `?includeCount=true` (`postCount` per term).
- Comments: optional `authorUrl` (plain http/https, no credentials, else
  400), stored beside the comment in `site_settings`
  (`comment_author_url:<id>`, no new table), shown to moderators in
  `GET /api/v1/comments`, removed with the comment. Not shown publicly yet.
- Tests first: `core-r14-content-editor11` (3, failed before); neighbours
  term-management, comments-visibility, pre-comment-approved,
  branding-and-setup (24) pass. Build/lint/typecheck/OpenAPI results are in
  the batch report. Not run: full suite, PostgreSQL/MySQL, browser, CI.
- Still open: WP-API default category / `author_url` wiring (needs the WP
  comment/menu batches merged), public comment author link rendering,
  importer/WP-API post creation does not apply the default category yet.
## 2026-12-31 — Public/SEO round 14: speculation rules, OPML, Markdown versions (local only)
- **Speculation Rules (121/122):** `GET /speculation-rules.json` +
  `Speculation-Rules` header on public HTML. Prefetch only (never
  prerender), moderate eagerness, same-site document links; admin/API/
  setup/uploads/search/sign-in/account, feeds/sitemap/robots/OPML/`.md`,
  query-string, download, new-tab and `nofollow` links excluded. Pure
  `speculationRules()` in `shared/seo.ts`; page-view counting already
  ignores prefetch requests.
- **OPML feed directory (117):** `GET /opml.xml` (`services/content/
  opml.ts`) — site feed plus category/tag/author feeds holding a public,
  published, already-live post (suspended authors and locked/future-only
  archives left out), capped at 500 outlines, route-cached. `MayoHead`
  links it as `text/x-opml`.
- **Markdown versions (117/128):** `/post/<slug>.md`, `/<page>.md`,
  `/<type>/<slug>.md` (`services/content/markdown-export.ts`) — front
  matter (title, canonical, dates, author, categories/tags), excerpt and
  the body rendered from editor blocks (headings, marks, safe absolute
  links, lists, code, tables, images/gallery, callout/hero/button/
  columns; forms/design/plugin blocks left out, embeds become links).
  Public published live content only — draft/members/password/future
  answer 404 like a missing address. `text/markdown`, `X-Robots-Tag:
  noindex`, canonical `Link` header, route-cached; `MayoHead` links the
  `.md` alternate on articles.
- `/opml.xml`, `/speculation-rules.json` and `*.md` shapes are reserved
  core addresses (redirects/pages/plugin routes cannot claim them) and
  listed in `route-table.ts` in serving order (snapshot updated).
  No migration, no new dependency, no new env var, no API route
  (OpenAPI regenerated, zero diff).
- Tests first: unit `core-r14-public-seo11` failed before the modules
  existed, then 5/5; integration `core-r14-public-seo11` 3/3 (rules
  document + header on HTML not feeds, OPML readable-only, Markdown
  post/page + locked/future/draft 404s). Neighbours feed +
  sitemap-feeds-v2 + seo unit + route-table pass (41 passed, 3 skipped
  in the combined run; one test slug renamed — the sample site already
  has an `about` page). Build pass, typecheck pass (astro check 0/0/0,
  29 files + server + admin tsc), eslint changed files 0 errors
  (1 pre-existing `pathToFileURL` warning).
- Not run: full suite, PostgreSQL/MySQL, Windows/macOS, real browser
  (prefetch behaviour, feed-reader OPML import), CI. Local only —
  nothing pushed; morning approval.
## 2026-12-31 — Settings history limit, CLI history list, process metrics
- `settingsHistoryKeep` owner setting (5/20 default/50/100, non-public,
  Writing group; schema + registry + catalogue regenerated, export/import/
  reset/revert carry it). Default 20 is the old fixed history limit, so
  nothing changes until the owner picks another choice; a corrupt stored
  value falls back to 20. Import/reset/revert record history under the
  limit in effect after the change, and saving a lower limit in Settings
  prunes the oldest entries at once (`pruneSettingsHistory`, never throws).
- CLI `settings:history [--json]`: import/reset/revert entries with changed
  keys only, never values or snapshots. Help text and CLI reference updated.
- Metrics: `mayo_process_cpu_seconds_total` (counter),
  `mayo_process_heap_total_bytes`, `mayo_event_loop_delay_mean_seconds` and
  `mayo_event_loop_delay_max_seconds` (perf_hooks histogram, started lazily
  on first scrape). No labels, no paths. No new route, so no OpenAPI or
  access-matrix change; no migration, dependency or environment variable.
- Tests first: unit `core-r14-settings-ops11` failed before (module
  missing), now 2/2; integration same name 4/4 (default/saved hidden from
  signed-out reads/422, cap + prune-on-lower + import-raises-limit, CLI
  keys-only, metrics series). Neighbour, build, typecheck and lint results
  are in the batch report. Full suite, PostgreSQL/MySQL, Windows/macOS, a
  real browser and CI not run here.
- Still open: per-queue concurrency admin setting and queue/priority
  in the admin card, backup destination clone UI, CI restore-time proof.
## 2026-12-31 — Sign-in help: without-two-factor, per-person history/credentials, permission check, security events
- `GET /users/without-two-factor` (active, no enabled TOTP, role filter,
  paged; keep ahead of any single-user read), `GET /users/:id/login-history`
  (limit/result, failed attempts matched by email and username),
  `GET /users/:id/credentials` (safe names/dates/state only) and
  `POST /users/:id/permission-check` (role / super-admin / none), all
  `users:manage` with the target-rank rule and `private, no-store`.
- `GET /auth/security-events` lists the caller's own recent security audit
  events (including admin actions on their account, marked `byAdmin`),
  safe detail fields only; shown in the Recent sign-ins card.
- OpenAPI regenerated; access-matrix fixture gains the four `/users` routes.
- Tests: new `core-r15-auth-users12` suite, fail-first then passing (see the
  batch note for counts). Still open: admin UI for the four `/users` routes.
## 2026-12-31 — Bulk comment moderation, moderator search, content visibility filter
- `POST /api/v1/comments/bulk` (`comments:moderate`, ids 1-200 deduped,
  action approved/pending/spam/trash/delete): per-item results, same
  `transition_comment_status` / `delete_comment` hooks and per-post cache
  drops as the single routes, one `comment.bulk.<action>` audit entry.
  Moderator list gains literal `?search=` (author name/email, content, post
  title; >200 chars is 400), `?postId=`, and `parentId` on each row.
  Admin → Comments: search box, row checkboxes, bulk bar, reply label.
- Content list gains validated `?visibility=public|members|password` and
  `?search=` also matches the excerpt.
- OpenAPI regenerated (bulk route); access matrix gains
  `POST /comments/bulk` deny,deny,allow. No migration, no new dependency.
- Tests first: `core-r15-content-editor12` (3, failed before). Still open:
  bulk bar acts on the current page only; no comment edit in admin.
## 2026-12-31: marketplace strictness and plugin install lifecycle
- The mounted plugin REST routers moved from `routes/plugins.ts` into
  `services/plugins/plugin-api-routers.ts`, and `deactivatePluginRuntime`
  always unmounts them. Before, a marketplace update or a revocation switched
  a plugin off without a route handler to unmount through, so its routes kept
  answering a stale router's 503 instead of 404. Upload, rollback, delete,
  marketplace install and revocation now also drop cached public pages, as
  toggling a plugin off already did.
- Marketplace API: catalogue/updates accept `?kind=plugin|theme`, refuse
  unknown or repeated query parameters, and answer private/no-cache with an
  ETag/304; install refuses unknown fields (a `licenseKey` spelling was
  silently ignored) and query parameters; licence removal refuses a body or
  query. All refusals are 400 `VALIDATION_ERROR` with `error.details`, before
  anything changes. No new route, permission or capability; sandbox and
  consent unchanged. OpenAPI regenerated with no diff (the generator does not
  capture the `kind` query parameter); access matrix unchanged.
- Fail-first: new `core-r15-plugin-api11` integration suite 5/5 failed
  before, 5/5 after. Neighbours pass: marketplace, marketplace-licence,
  marketplace-revocations (unit), plugin-route-auth, plugin-update-rollback,
  openapi-contract, access-matrix. Build pass. Not run: full suite,
  PostgreSQL/MySQL (no schema change), Windows/macOS, real browser, CI.
## 2026-12-31: API catalog, RTL direction, microformats (public/SEO)
- `GET /.well-known/api-catalog` (RFC 9727): one linkset naming the REST
  API (`anchor`), its OpenAPI description (`service-desc`), human docs
  (`service-doc`) and status (`status`); `application/linkset+json`,
  cached an hour, built by the pure `apiCatalogDocument()` in
  `shared/seo.ts` (a non-http(s) site address gives same-site paths,
  never a made-up origin). The OpenAPI and `/api/docs` answers link back
  with `Link: </.well-known/api-catalog>; rel="api-catalog"`. The address
  is core-owned (reserved exact path + route table, in serving order).
- Default theme: `<html dir>` follows the page language
  (`textDirection()`: Arabic/Hebrew/Persian/Urdu and friends print
  `rtl`, everything else — including a bad language tag — `ltr`), and
  posts plus home/archive cards carry microformats2 `h-entry` markup
  (`p-name`, `u-url` bookmark, `dt-published`, `p-author h-card`,
  `e-content` only when the body is shown, `p-summary`, `u-photo`), so
  feed readers and IndieWeb tools read them without scraping. Locked
  bodies stay out of `e-content` exactly as before.
- Fail-first: unit `core-r15-public-seo12` 3/3 failed before, 3/3 after
  (linkset shape, direction table, reserved exact path); integration
  `core-r15-public-seo12` 3/3 (catalog + back-links, h-entry post page
  with `dir`, home cards). Neighbours feed + sitemap-feeds-v2 +
  seo-step3 + seo unit + route-table pass. Build pass, typecheck pass
  (astro 0/0/0 + server + admin tsc), eslint changed files 0 errors
  (1 pre-existing warning), OpenAPI regenerated with zero diff (no API
  route added). Not run: full suite, PostgreSQL/MySQL, Windows/macOS,
  a real browser or microformats parser, CI.
- Still open: other themes print no `dir`/microformats (their layouts
  own the `<html>` tag; extension-api now says so), no Webmention
  endpoint (needs storage and moderation), no `service-meta` link.
## 2026-12-31: settings/ops12 — idle timeout + HSTS settings, truthful Node health (tasks 156/159/161/163/164, partly)
- `SESSION_IDLE_TIMEOUT_HOURS` (default 0 = off), `HSTS_MAX_AGE` (default
  15552000) and `HSTS_INCLUDE_SUBDOMAINS` (default on) join the Security
  server-settings group: they were environment-only, consumers already read
  `getEnvConfig()`, so saved values apply at once, environment values still
  lock the fields, and the registry/catalogue/export/import carry them
  (`docs/configuration.md` + `docs/settings.schema.json` regenerated).
  Defaults are unchanged.
- Site health Node check uses the shared `isSupportedNode` (24.11+ / 26.13+)
  instead of "20 or newer", which wrongly called Node 20/22/25 supported;
  the site-health test fixture that used Node 22 as the good case now uses
  24.11. The health report counts `running` jobs and site health says when
  jobs are running now (failures still warn). `/metrics` gains
  `mayo_process_external_memory_bytes` and
  `mayo_process_array_buffers_bytes`. No new route, so OpenAPI/access-matrix
  are unchanged (regenerated, no diff).
- Fail-first: new unit `core-r15-settings-ops12` 4/4 failed before, 4/4
  after; integration same name 4/4 (defaults, save/apply/export, 422s,
  signed-out 401, running job in health + site health, metrics series).
  Neighbours site-health, settings-registry, server-settings, owner-settings,
  settings-transfer, startup-and-health, diagnostics, openapi-drift and
  access-matrix pass. Build and typecheck pass; ESLint on changed files 0 errors
  (1 pre-existing warning in system-info.ts). Full suite, PostgreSQL/MySQL,
  Windows/macOS and a real browser not run here.
- Still open: the other environment-only knobs (for example
  `THEME_BUILD_MEMORY_MB`, `MEDIA_BASE_URL`, `LOG_LEVEL`) stay
  environment/config-only; tasks above stay partly.
## 2026-12-31 — Auth/users: role name uniqueness, role compare, strict writes
- Role names are unique ignoring case and repeated spaces on create and
  rename (409 `ROLE_NAME_EXISTS`; renaming to its own name stays allowed),
  so pickers never show two roles with one name.
- `GET /users/roles/compare?from=&to=` (`users:manage`) answers the
  permission difference (`onlyFrom`/`onlyTo`/`common`, sorted, with user
  counts); missing ids 400, unknown role 404. Keep it ahead of any
  `GET /roles/:id` single read. The role list gains `?search=` over id,
  name and description (over 100 characters answers 400);
  `availablePermissions` is unchanged.
- User/role writes refuse unknown fields (400): create/invite/edit user
  and create/edit role schemas are strict, so a mistyped field no longer
  looks like success. Admin payloads already send known fields only.
- `GET /auth/totp` also reports `pendingSetup` and `recoveryCodesLow`
  (two or fewer left). Access matrix and OpenAPI regenerated for the new
  route.
- Tests first: new `core-r16-auth-users13` suite (5 tests) failed 5/5 on
  the base and passes after. Neighbours, build, lint and typecheck are
  recorded with the batch notes. Full suite, PostgreSQL/MySQL, Windows/
  macOS and a real browser were not run here.
- Still open: role compare/search have no admin UI yet, avatar
  upload/crop, passkey last-used date (needs a column).
## 2026-12-31 — Comment edit/reply, content-list featured/SEO fields
- `PATCH /comments/:id` accepts `authorName`/`authorEmail`/`content` alone
  or with `status` (empty patch 400, same limits as a new comment); an
  approved comment's edited words drop the post cache and fire the new
  `edit_comment` hook (schema + plugin-api type + hook inventory +
  extension-api). `POST /comments/:id/reply` (`comments:moderate`) posts an
  approved reply as the signed-in account (body author fields ignored),
  approves a pending parent first, refuses spam/trash parents, mails the
  post author unless they replied. Admin → Comments: inline Edit and Reply.
- Content list items now return `featuredImageId`/`seoTitle`/
  `seoDescription`/`ogImage` (SEO was already selected, then dropped);
  locked posts answer `null` for all four, like blocks/custom fields.
- Tests first: `core-r16-content-editor13` (3, failed before). OpenAPI
  regenerated (reply route); access matrix gains the reply line.
## 2026-12-31: themes, no-code routes, MCP strict input and private cache
- The extension surfaces earlier batches had not touched refuse input they
  used to silently ignore, with 400 `VALIDATION_ERROR` + `error.details`
  before anything changes (`refuseUnexpectedInput` in `http/respond.ts`):
  theme starter slug/kind (was silently replaced), theme
  activate/rollback `confirmRisk` spelling/type, duplicate/file-editor/
  upload extra fields, bodies/queries on no-input theme and no-code-route
  routes, unknown/repeated query parameters. No-code
  `default-template` needs a known action (was 200, empty template) and a
  known model (404, was the generic template).
- Signed-in answers are private-cache only: theme list and no-code
  list/table `private, no-cache` + `ETag`/304; theme source, starter and
  download ZIPs and route plugin ZIPs `private, no-store`.
- MCP: malformed JSON-RPC envelopes answer `-32600`/`-32602` instead of
  unsupported-method "undefined"; `GET /mcp` gets the same cross-site
  Origin refusal as POST; MCP answers are `private, no-store`. No new
  capability or permission; sandbox/consent/CSP untouched.
- Fail-first `core-r16-plugin-api12` 5/5 failed before, passes after;
  neighbours mcp-standard-clients/errors/permissions, no-code-routes,
  starter-download, theme-sample-content-routes, theme-file-editor,
  access-matrix, openapi-contract pass. OpenAPI regenerated: no diff.
  Build, typecheck pass; eslint 0 errors / 84 pre-existing warnings.
  Full suite, PostgreSQL/MySQL, Windows/macOS, real browser, CI not run.
## 2026-12-31 — Public discovery: passkey endpoints, NodeInfo, WebFinger (Phase 7, partly)
- `GET /.well-known/passkey-endpoints`: `enroll`/`manage` both point at
  `/admin/account`; description only, answers before install like
  security.txt. Pure builder in `shared/seo.ts`.
- `GET /.well-known/nodeinfo` + `/nodeinfo/2.1`: software name/version,
  `openRegistrations` from the registration setting, usage counts (active
  accounts, signed-in within 30/180 days, public live posts, approved
  comments) from new `services/content/identity-discovery.ts`.
  `protocols`/`services` stay empty: no federation is claimed.
- `GET /.well-known/webfinger?resource=acct:<user>@<site>` (or the author
  address): profile-page, author-feed and avatar links, `rel` filtering,
  CORS `*`. Only an active author with a public, published, live post
  answers; suspended/pending/post-less/unknown all 404 alike, and no email
  is ever included.
- The four addresses are reserved exact paths and listed in the route
  table in serving order (snapshot updated). No migration, no new
  dependency, no API route (OpenAPI unchanged).
- Tests fail-first: unit `core-r16-public-seo13` 5/5 failed before the
  helpers existed. Integration `core-r16-public-seo13` covers the three
  documents, honest counts, rel filtering and the hidden-author cases.
## 2026-12-31: Server operation settings + heap-limit metrics (tasks 156/159/161/163/164, partly)
- New Settings → Server operation tab/group: `LOG_LEVEL` (select, empty =
  automatic debug/info as today), `THEME_BUILD_MEMORY_MB` (512) and
  `MEDIA_BASE_URL` (empty), all environment-only before; defaults unchanged,
  an environment value still locks the field, export/import/reset/revert
  carry them via the server-settings groups, catalogue regenerated.
- A saved log level applies at once: `logger.ts` resolves environment >
  saved > automatic, ignores a corrupt saved value, and registers every
  logger (children included, they copy the level at creation) so
  `refreshServerSettings` can move loggers made at import time.
  `planGroupSave`/`replaceSavedServerSettings` accept an empty value whose
  default is empty (the optional `LOG_LEVEL` shape has no empty member).
- Metrics: `mayo_process_heap_limit_bytes`,
  `mayo_process_heap_available_bytes` (node:v8), no labels.
- Tests first: unit `core-r16-settings-ops13` 3/3 failed before, now pass;
  integration same name 3/3 (401, defaults unlocked, save applies to
  `getEnvConfig()` and to a logger + child made before the save, export
  carries the values, back-to-automatic saves, bad values 422 and change
  nothing, heap series). Neighbours server-settings, settings-transfer,
  owner-settings, settings-registry pass (6 files, 37 tests with the new
  ones). Build and typecheck pass; ESLint on changed files 0 errors.
  Full suite, PostgreSQL/MySQL, Windows/macOS, real browser and CI not run.
- Still open: `S3_KEY_PREFIX` stays environment-only (it belongs to the
  storage account group; adding it there would lock the whole group for
  sites that set only the prefix in the environment), `SESSION_COOKIE_NAME`
  and `MAYO_SHARED_STATE` stay environment-only on purpose.
## 2026-12-31 — Username rename, role permission add/remove, user date filter, strict own-account writes, password policy
- `PATCH /users/:id` accepts `username` (same shape as creation): a name
  another account holds in any letter case answers 409
  `USER_ALREADY_EXISTS`, a reserved name (`admin`, `api`, `login`, …)
  answers 400 `RESERVED_USERNAME` unless the account already holds it,
  re-casing your own name stays allowed. Audited
  `user.username_changed` (plain-word label added), public route cache
  cleared because author addresses carry the username.
- `POST /users/roles/:id/permissions {add?, remove?}` changes single
  permissions instead of replacing the set: strict body, at least one
  entry, the same permission in both lists answers 400, unknown
  permissions 400, super-admin 403, the usual role-edit and
  added-permission rules apply. Adding a held permission or removing an
  absent one is a no-op; the answer carries `added`/`removed` actually
  changed plus the full sorted set. Audited as `role.updated`.
- `GET /users?createdAfter=&createdBefore=` filters by creation date
  (after inclusive, before exclusive, a bare date is the start of that
  day in UTC); junk dates or an empty range answer 400. Combines with
  search and paging; the total is the filtered total.
- Strict own-account writes (Breaking): unknown fields on
  `PATCH /auth/profile`, `POST /auth/email` (the current-password field
  the admin sends stays accepted) and `POST /auth/app-passwords` answer
  400 instead of being ignored.
- `GET /auth/password-policy` (public) returns the new-password rules:
  8-100 characters, lowercase, uppercase and a number required.
- OpenAPI regenerated (the two new routes); access-matrix fixture gains
  `POST /users/roles/:id/permissions` (`deny,deny,deny`). No migration,
  no new dependency, no settings change.
- Tests first: `core-r17-auth-users14` (5, failed 5/5 on the base).
  Neighbours, build, typecheck and lint results are recorded with the
  change; full suite, PostgreSQL/MySQL, Windows/macOS and a real browser
  were not run here.
- Still open: no admin UI for username rename, permission add/remove or
  the date filter yet; the reserved-name list here is the rename guard
  only and should be shared with sign-up/creation when those guards land.
## 2026-12-31 — Content/editor: per-post comments, bulk stick, comment counts, single media
- Per-post `commentsOpen` (stored beside the post, no migration; only a
  closed post stores a row), enforced on comment creation with 403
  `COMMENTS_CLOSED`; editor checkbox, duplicate keeps the setting.
- Bulk `stick`/`unstick`, `GET /comments/counts` with tab badges in
  Admin → Comments, and `GET /media/:id` (trashed gated on
  `media:delete`). OpenAPI regenerated, access matrix updated.
- Tests: new `core-r17-content-editor14` integration suite (4,
  fail-first). Still open: public themes still show the comment form on
  a closed post (the API refuses the submission); WP-API comment status
  per post is not mapped yet.
## 2026-12-31 — Customiser/design/download input strictness and private caching
- New `http/unexpected-input.ts`: undeclared or repeated query values,
  unknown body fields and a body on a no-input route answer 400
  `VALIDATION_ERROR` with `error.details` (`{path, message}`), before the
  route acts. Applied to `routes/customizer.ts` (all answers
  `private, no-store`; empty draft refused; validation details name every
  bad field), `routes/design.ts` (template list/single `private, no-cache`
  + `ETag`/304, strict template body with `updatedAt` round-trip kept,
  preview strict `id` + `private, no-store`), `routes/page-parts.ts`
  (cart strict query, `nosniff`, `Vary: Cookie`; parts assets `nosniff`).
- `routes/downloads.ts`: refusal/range answers now carry the same
  `private, no-store` + `nosniff` + `no-referrer` headers as the file
  itself; the signed address is the credential and must not be cached.
- No new route, permission or capability; sandbox/consent/CSP untouched.
  OpenAPI regenerated (no diff); access matrix unchanged.
- Tests: new integration `core-r17-plugin-api13` (5, failed 5/5 before);
  neighbours customizer-preview, design-layout, plugin-files,
  plugin-file-answer, access-matrix, openapi-contract (26) pass.
- Still open: other route files still ignore stray input; fold
  `unexpected-input.ts` together with any parallel strict-input helper
  when batches merge so only one implementation remains.
## 2026-12-31 — Public article meta, image alt, sitemap caption, host-meta (local batch)
- Article head fields: `getRouteSeo()` adds `mayoArticleSection` (first
  category), `mayoArticleTags` (cleaned, de-duplicated, max 10) and
  `mayoImageAlt` (featured-image alt, only when no custom shared picture)
  for public single/page posts; locked and members/password posts get
  none. `<MayoHead />` (props override locals) and the default theme print
  `article:section`, `article:tag`, `og:image:alt`, `twitter:image:alt`.
- Sitemap image entries carry the featured image's alt text as
  `<image:caption>` (cleaned + escaped; omitted when empty).
- `GET /.well-known/host-meta` (XRD) and `/.well-known/host-meta.json`
  (JRD) answer the RFC 6415 `lrdd` template of this site's WebFinger
  endpoint, cache 1h, CORS `*`, before install too; a non-http(s)
  `SITE_URL` gives a same-site template and no subject. Both addresses are
  reserved exact paths + route-table entries in serving order.
- Pure helpers in `shared/seo.ts`: `cleanMetaText`, `articleMeta`,
  `hostMetaDocument`, `hostMetaXrd`. No migration, no dependency, no new
  env var, no API route (OpenAPI unchanged).
## 2026-12-31 — Settings/ops: cloud-storage folder, doctor folders, bundle names, peak metrics
- `S3_KEY_PREFIX` is now a server setting under Settings → Upload limits.
  It is deliberately outside the storage account group, so a folder set
  in the environment locks only itself instead of the whole account.
  Values with `.`/`..` parts or backslashes answer 422; help text warns
  existing files are not moved. `normalizePrefix` also resolves dot
  parts, so an environment folder like `../other` can no longer climb
  out of the bucket in a public media address while uploads sign the
  unresolved key. Catalogue regenerated; export/import/reset/revert
  carry the field through the server-settings groups.
- `mayo doctor` permission checks cover the `data` folder (warn when
  writable by everyone) and `data/backups` (warn when readable by
  everyone; backups hold account data). A plain 755 data folder does
  not warn.
- The diagnostics bundle names present email, storage, session, HSTS,
  log, CORS, proxy, upload and rate-limit settings (names only, empty
  means not set, secrets marked), not just `MAYO_*`/`SITE_*`/
  `DATABASE_*`.
- `/metrics` gains `mayo_process_max_resident_memory_bytes` (peak RSS,
  macOS bytes vs kilobytes elsewhere) and
  `mayo_process_cpu_user_seconds_total` /
  `mayo_process_cpu_system_seconds_total` counters. No labels.
- Tests first: unit `core-r17-settings-ops14` 5/5 failed before, now
  5/5; integration same name 3/3 (signed-out 401, default shown
  unlocked, save applies to media addresses at once, export carries
  it, climbing folder values 422 and change nothing, metrics series).
  Neighbours diagnostics, settings-registry, site-health,
  server-settings, settings-transfer, owner-settings, access-matrix
  and openapi-contract pass. No new route, so no OpenAPI/access-matrix
  change. Still open: `SESSION_COOKIE_NAME` and `MAYO_SHARED_STATE`
  stay environment-only on purpose (changing either live breaks
  sign-ins / shared-state leases).
## 2026-12-31 — Auth/users round 18: strict sign-in writes, passkey rename, availability, roles export (partly)
- Strict unknown-field refusal (400, Breaking in changelog) on the sign-in
  writes that still ignored extra fields: login, login/totp, totp
  enable/recovery-codes/disable, password-reset request/confirm, passkey
  register/verify + login/verify (also generous length caps there), public
  registration (honeypot `_hp` stays known; body is now checked before the
  registration-closed answer, so an invalid body is 400 even when closed)
  and verify-email. Admin and public-account payloads checked known-fields
  only.
- `PATCH /auth/passkeys/:id` renames the caller's own passkey (signed-in
  browser only, strict body, duplicate name in any case 409
  `PASSKEY_NAME_EXISTS`, another person's key 404), audited
  `passkey.renamed` with a plain-word label; Rename button in My account
  via `promptDialog`.
- `POST /auth/password-check` (public, rate limited, `private, no-store`):
  `{valid, issues[], policy}` for a candidate password; the password is
  never stored, logged or echoed.
- `GET /users/availability?username=&email=&excludeUserId=`
  (`users:manage`, `no-store`): free/taken in any letter case for the
  create/edit forms; junk 400, unknown exclude id 404. Sign-up answers
  stay enumeration-safe. Keep ahead of any `GET /users/:id` single read.
- `GET /users/roles/export` (`users:manage`, `no-store`, attachment
  `mayo-roles.json`): every role, built-in flag, sorted permissions, no
  people. Keep ahead of any `GET /roles/:id` single read. OpenAPI
  regenerated; access-matrix gains the two `/users` rows (hand-added).
- Tests first: `core-r18-auth-users15` 5/5 failed on base, 5/5 pass
  after; neighbours access-matrix, openapi-contract, auth-rbac,
  roles-editor, users-paging, password-reset, register-enumeration —
  8 files / 32 tests pass. Build pass; server + admin `tsc` clean;
  ESLint changed files 0 errors (1 pre-existing warning in auth.ts).
  Full suite, PostgreSQL/MySQL, Windows/macOS, real browser and CI not
  run here.
- Still open: availability/roles-export admin UI, roles import (export is
  one-way), passkey last-used date (migration), `/auth/*` access-matrix
  skip, settings-registry home for auth policy.
## 2026-12-31 — Content counts, empty trash, comment bucket empty (local batch R18 content/editor15)
- `GET /content/:postType/counts`: per-status counts, same gate/scoping as
  a non-published list (contributors count everyone's published, only their
  own elsewhere); admin status filter shows the numbers. Registered before
  `/:id`, so a post slugged `counts` is reached by id.
- `POST /content/:postType/empty-trash` (`posts:delete`, own only without
  `posts:edit-others`, audited `content.empty-trash`): permanent delete of
  the type's trash with the bulk-delete hooks/FTS/reparenting; Admin →
  Content → Trash gains an Empty trash button with a confirm.
- `POST /comments/empty` (`comments:moderate`, spam/trash only, 400
  otherwise): deletes the bucket, `delete_comment` per comment; Admin →
  Comments gains Empty spam/trash with a confirm.
- Tests: `core-r18-content-editor15` (3, fail-first). Access matrix gains
  the three routes; OpenAPI regenerated. Still open: WP-API equivalents,
  select-all-matching across pages for bulk.
## 2026-12-31 — Form Builder API hardening (round 18 plugin/API14)
- `GET /api/v1/forms` no longer gives `notifyEmail` to authors (only
  `forms:manage`, as on the public read); signed-in form/submission/CSV
  answers are `private, no-store` (CSV also `nosniff`); the public form
  read revalidates with `ETag`/304.
- Stray input is refused 400 `VALIDATION_ERROR` + `error.details` instead
  of ignored/coerced: unknown/repeated query values, unknown
  create/update/field keys, duplicate field keys, dropdown with
  no/repeated options or options on another type, hyphen-only or
  UUID-shaped slug, bad submission `page`/`limit`, delete with body/query,
  non-object or object-valued submission. Update `slug` stays
  accepted-and-ignored (slug never changes).
- Submissions for a missing form 404 (was empty 200); the list resolves a
  slug like the CSV. A non-string honeypot is spam, and `form_submitted`
  carries only stored field values (no stray keys/honeypot, never spam).
- Tests first: new integration `core-r18-plugin-api14` 6/6 (failed 6/6
  before); neighbours forms-and-invites, access-control-review,
  form-select, core-hooks-wave1, access-matrix, openapi-contract pass
  (19/19 targeted in 7 files). Build + typecheck pass, eslint changed
  files clean, OpenAPI regenerated (list summary only). Full suite,
  PostgreSQL/MySQL, Windows/macOS, real browser and CI not run here.
## 2026-12-31: saved-site head, browserconfig tile, feed comment pointers (117/119 family, partly)
- `GET /browserconfig.xml` answers the Windows pinned-site tile config
  (favicon/logo at the four tile sizes, `TileColor` from the checked site
  colour, cache 1h); the address is reserved exact + in the route table.
  A junk icon/site address falls back to `/favicon.svg` and never invents
  an origin; a junk colour prints no `TileColor`.
- `<MayoHead />` and the default theme print `application-name`,
  mobile/Apple web-app capable + title + status-bar style, and
  `msapplication-TileColor` / `-config` / `-starturl`, plus
  `og:image:type`, `og:image:secure_url` (https images only, never a
  rewritten http address) and `og:updated_time`. Pure helpers
  `checkedHexColor` / `appHeadMeta` / `browserConfigXml` / `ogImageType` /
  `ogImageSecureUrl` in `shared/seo.ts`.
- Feed items point at each post's comments feed with the approved count:
  RSS `wfw:commentRss` + `slash:comments`, Atom `rel="replies"` +
  `thr:count` (one grouped count query; pending/spam/trash never counted).
- Tests first: unit `core-r18-public-seo15` 6/6 failed before, then 6/6;
  integration 3/3 (browserconfig, head meta, feed pointers). Neighbours
  feed + sitemap-feeds-v2 + seo-step3 + redirects + seo/route-table unit
  pass in the same runs (65 tests; one neighbour exact-string expectation
  updated for the new Atom `thr` namespace). Build pass, typecheck pass
  (astro 0/0/0), eslint changed files 0 errors (1 pre-existing warning),
  OpenAPI regenerated with zero diff. Full suite, PostgreSQL/MySQL,
  Windows/macOS, real browser and CI not run.
- Still open: tile logos reuse the one favicon/logo (no per-size PNG set),
  HTML-template themes get none of the new head fields, JSON Feed carries
  no comment pointer (no standard field), comments-feed addresses assume
  the comments-feed routes.
## 2026-12-31: Blob store ID setting, doctor file/rotation checks, host bundle line, process metrics
- `BLOB_STORE_ID` is a server setting in the Upload limits group (outside
  the storage account group on purpose, so the value Vercel sets in the
  environment locks only itself). The storage group's check now reads the
  effective value, so a saved store ID lets an admin choose Vercel Blob
  storage; before, only an environment value counted. The field refuses
  address-shaped values, and the public media host keeps only store-name
  characters, so a mistyped ID cannot move media to another host.
- `mayo doctor`: `.env` or `data/mayo.db` writable by every user on the
  server is now a fail (readable stays a warning); a
  `MAYO_SECRET_KEY_PREVIOUS` shorter than 32 characters (silently ignored
  before) or equal to the current key warns. The diagnostics bundle gains
  a host line (CPU count, total/free memory, OS release; no hostname).
- Metrics gain `mayo_process_active_resources` and
  `mayo_process_available_memory_bytes` gauges, no labels.
- Settings catalogue regenerated. No new route, so OpenAPI/access-matrix
  unchanged. Fail-first unit `core-r18-settings-ops15` 6/6 failed before,
  6/6 after; integration same name 3/3; neighbours diagnostics,
  settings-registry, site-health, vercel-blob-storage, server-settings,
  settings-transfer, owner-settings, access-matrix, openapi-contract
  (11 files, 60/60 with the new suites). Build exit 0, ESLint changed
  files 0. Not run: full suite, PostgreSQL/MySQL/MariaDB, Windows/macOS,
## 2026-12-31: roles import and admin account helpers (partly)
- `POST /users/roles/import` imports roles in the export shape: whole
  file checked first (a bad file writes nothing), `dryRun` previews,
  built-in roles always skipped, existing custom roles skipped unless
  `overwrite`, unknown permissions/name clashes/duplicate ids refused,
  privilege rules (`canEditRole`, `checkAddedPermissions`) applied,
  audited `role.imported`. Import button with overwrite choice and a
  confirm step in Roles & Permissions (accepts the export envelope, a
  `{roles}` file, or a bare list).
- Admin helpers: `GET /users/username-suggestions` (free names near a
  taken one), `POST /users/availability/bulk` (many usernames/emails,
  case-insensitive, duplicates collapse), `GET /users/:id/permissions`
  (effective permissions grouped by area, target-rank rule, no email),
  `GET /users/:id/role-history` (audit role changes, newest first).
  All `users:manage`, `private, no-store`, strict/bounded inputs.
  OpenAPI regenerated; access-matrix fixture gains the five routes.
- Tests first: `core-r19-auth-users16` 6/6 failed on base, 6/6 pass
  roles-editor, users-paging, roles-and-statuses, admin-role-screens,
  admin-roles-warning pass with it (9 files / 29 tests). ESLint changed
  files 0 errors. Full suite, PostgreSQL/MySQL/MariaDB, Windows/macOS
  and a real-browser walk of the import button not run here.
- Still open: suggestions/availability/permissions/role-history have
  no admin UI yet; username suggestions do not know reserved names;
  the starting role is not in role history (only changes are logged).
## 2026-12-31 — Content/editor round 19 (local batch)
- Find & replace in Tools (preview/apply, case/whole-word, block prose only,
  never URLs/ids/trash, search text not audited); bulk visibility
  public/members (clears post password, trash refused per item); menu
  duplicate (no location); comment move with thread (reply alone detaches),
  comment list `?postId=` + `parentId`; revision prune to newest N.
- Tests: `core-r19-content-editor16` integration (5, fail-first 5/5);
  neighbours content-bulk + comments-visibility + menu-builder +
  access-matrix + content-list-pages + openapi-drift (6 files / 37) pass
  after build. Build, typecheck (astro 0/0/0) pass; ESLint changed files
  0 errors (1 pre-existing warning in content-dynamic). OpenAPI regenerated
  (4 routes), access matrix hand-added 4 lines. Full suite, other databases,
  real browser and CI not run.
## 2026-12-31 — Plugin/API strictness: ownership, approvals, members, files (round 19)
- Damaged approved-permissions record keeps a plugin off until re-approved
  (only a missing record is adopted once). Ownership records for
  capabilities/roles/content are trusted only for the plugin's own names, so
  uninstall/"delete data" cannot remove core permissions, built-in roles or
  core post types; each created item is recorded at once so a part-way
  activation failure does not brick the retry.
- Members: ISO-only `expiresAt`, no unknown grant options, damaged stored
  levels ignored, damaged restriction locks the post (fail closed).
  Services need exactly `<plugin>/<name>`; notices refuse unknown fields/
  control characters; shortcode `__proto__` attributes are plain data;
  duplicate menu/field/column/style/option declarations refused.
- Assets link only real in-folder styles; private files refuse Windows
  device names, non-strict base64 and symlinks; weak download signing key
  replaced, damaged use counter grants nothing. `ctx.http.fetch` refuses
  URL credentials, unknown init options and duplicate headers;
  `ctx.storage.set`/`ctx.options.set` refuse non-JSON/object values instead
  of storing `null`/`[object Object]`; theme-data query/part caps fail to
  the fallback instead of answering an empty query.
- Verified (Node 24, SQLite): new `core-r19-plugin-api15` 7/7 (failed 7/7
  before), targeted neighbours 112/112 in 28 files, build pass, typecheck
  pass (astro 0/0/0), eslint plugins dir 0 errors (1 pre-existing warning
  in plugin-views). Plugin JSON schema regenerated; OpenAPI/access matrix
  unchanged. Full suite, PostgreSQL/MySQL, Windows/macOS, CI not run here.
## 2026-12-31: public/SEO16 — AI-use signals, offline worker, discovery headers, aliases, feed rights
- `Content-Signal` (search/ai-input/ai-train) in robots.txt and on every public
  page, plus `GET /ai.txt`, all mirroring the indexing + AI-crawler settings so
  the three can never disagree. Public pages also send `No-Vary-Search`
  (campaign/click parameters and their order only; `page`/`q`/`ref` never
  listed) and a discovery `Link` header (`api.w.org` for `/wp-json/`,
  `service-desc` for the OpenAPI description), appended so other Link values
  survive.
- Narrow service worker (`/mayo-service-worker.js`, no-cache,
  `Service-Worker-Allowed: /`): navigations network-first with `/offline`
  fallback, stale-while-revalidate for `/_astro/` + `/theme-assets/` +
  `/favicon.svg` only. No HTML page, API answer, upload or admin screen is
  stored, so members/password/personalised pages cannot leak from a device
  cache. `<MayoHead />` registers it (opt out `serviceWorker={false}`); the
  default theme keeps its zero-JS contract and does not register it.
- Core-owned aliases: sitemap names other tools guess (`/wp-sitemap.xml`,
  `/sitemap_index.xml`, `/sitemap-index.xml`, served before the paged-sitemap
  pattern that would read "index" as a page) 301 to `/sitemap.xml`;
  `/wp-login.php` (same-site `redirect_to` kept as `next`, posted credentials
  dropped) and `/wp-admin/*` 302 to sign-in/admin; `/xmlrpc.php` 405 plain
  text (OPTIONS 204); `/apple-touch-icon*.png` 302 to the configured
  favicon/logo/default icon (safe addresses only). Reserved paths + route
  table in serving order, snapshot updated.
- Heads (MayoHead + default theme): Dublin Core meta (cleaned/capped, junk
  dropped) and `preconnect`/`dns-prefetch` to an off-site picture host.
  Feeds: RSS copyright/docs/`sy:updatePeriod` + item `<comments>`, Atom
  `<rights>`, alternate link type and category `scheme`, JSON Feed top-level
  `authors` on author feeds.
- Tests: unit `core-r19-public-seo16` 12 (fail-first 12/12), integration 6,
  neighbours feed/sitemap-feeds-v2/seo-step3/redirects/theme-zero-js-og.
  OpenAPI regenerated (no API route added). Still open: default theme does
  not register the worker (zero-JS), no per-page/per-theme signal or
  tracking-parameter opt-out (owner shape call), IETF `Content-Usage` draft
  not sent beside Content-Signal, real-browser offline check owed.
## 2026-12-31 — Settings/ops: currencies, passkey verification, doctor and metrics
- `PAYMENTS_CURRENCIES` is a new non-account Payments server-settings group
  (only the currency list; payment keys/provider stay environment-only, and
  the server-settings test now asserts exactly that). Three-letter codes,
  no duplicates; saved values reach `enabledCurrencies()` at once.
- `PASSKEY_USER_VERIFICATION` joins `EnvSchema` (default `required`,
  case-insensitive) and the Security group; `getPasskeyUserVerification()`
  reads `getEnvConfig()` instead of `process.env`, so the admin setting
  applies without a restart and an environment value locks it. Passkey
  origins/RP id stay environment-only.
- Doctor warns on `TRUST_PROXY=true` (visitors can fake their address) and
  a plain-HTTP public `SITE_URL` in production; localhost stays ok. The
  diagnostics bundle now names every Mayo setting present (SMTP/S3/
  passkey/session/proxy/payments and more; names only, secrets marked).
- Metrics: `mayo_database_query_seconds` (time the metrics queries took)
  and `mayo_process_constrained_memory_bytes` (container limit, 0 if none).
- Settings catalogue regenerated. No new route, migration, dependency or
  environment variable.
## 2026-12-31: account lookup, role validate/usage, own permissions, expired sessions
- `GET /users/lookup?username=|email=` (users:manage, exact, any letter
  case, safe fields, no-store); `POST /users/roles/validate` checks a
  new role as creation would (id/name clash, known permissions,
  privilege rule) and writes nothing; `GET /users/roles/usage` counts
  accounts per role by status with a deletable flag.
- `GET /auth/me/permissions` groups my permissions with descriptions;
  `DELETE /auth/sessions/expired` removes only my expired session rows
  and reports the count. OpenAPI regenerated; access-matrix rows added.
- Tests: new `core-r20-auth-users17` suite (fail-first on base, then
  pass with neighbours); build/typecheck/lint on changed files. Full
  suite, PostgreSQL/MySQL, Windows/macOS and browser not run here.
- Still open: admin UI for lookup/validate/usage and own-permissions.
## 2026-12-31 — Content housekeeping: bulk archive, slug check, term prune, media empty trash
- Bulk content actions gain `archive`/`unarchive` (to `archived` / back to
  draft; trash refused for archive, non-archived refused for unarchive,
  per-item results and the existing bulk audit/hook). Content-list bulk bar
  gains Archive / Unarchive (to draft).
- `GET /content/:postType/slug-check?slug=&excludeId=`: slug availability in
  the same post-type scope as create/update conflicts, `posts:create` or
  `posts:update` only, registered before `/:id` (a post slugged `slug-check`
  is reached by id).
- `POST /taxonomies/:taxonomy/terms/prune-unused` (`terms:manage`): preview
  by default, `{ apply: true }` deletes zero-use terms, children reparent
  like single delete, `delete_term` per term. Categories/Tags gain a
  Delete-unused button (preview names in the confirm).
- `POST /media/empty-trash` (`media:delete`): purges trashed files via the
  existing permanent bulk delete (in-use kept and reported unless
  `{ force: true }`, `delete_attachment` per purged file, 100 per call with
  `truncated`).
- Tests: `core-r20-content-editor17` integration (4, fail-first). OpenAPI
  regenerated; access matrix gains the three new routes. No migration, no
  new dependency.
## 2026-12-31 — Plugin/API strictness: damaged records fail closed
- Core API segments `health`/`jobs`/`openapi` added to the plugin-route
  registry (a plugin form/page could otherwise target `/api/v1/jobs/run`);
  route actions cannot be overwritten or registered under a forged plugin
  id (first handler wins, 100 per plugin); `res.file` answers are
  `private, no-store` with a checked status and name.
- Plugin models sync the parsed definition (trimmed labels, core-assigned
  field ids) and refuse stray declaration parts (options/target on the
  wrong field type, duplicate options/models).
- Marketplace: damaged licence records are ignored, never crash or get
  trusted; licence file set-aside never overwrites, writes are owner-only
  under a unique temporary name. Signatures and publisher keys must be
  canonical base64; catalogue entry bytes refuse non-plain-JSON values
  (NaN/Date/bigint collisions) and deep nesting, and verification of a
  damaged entry answers false instead of throwing. An official-marketplace
  address carrying credentials is not official.
- `mayo` ranges follow semver partial/caret/tilde rules (`1.2` = 1.2.x,
  `>1.2` starts at 1.3.0, `^0.0.3` is that patch only, `~1` is 1.x);
  leading zeros, absurd numbers and unreadable ranges do not fit, and a
  prerelease sorts before its release.
- Custom fields fail closed: unknown keys, duplicate definitions/options,
  damaged select options, unknown field types and coerced values
  (`[5]`/`0x10` numbers, numeric select, non-ISO or impossible dates,
  duplicate list values) are refused; field creation/editing refuses
  duplicate or empty options. Developer route patterns are copied in/out
  and trailing-slash/optional-parameter routes still overlap. Deprecation
  headers need real ISO dates in order and a safe successor.
- Test first: `tests/unit/core-r20-plugin-api16.test.ts` (10, all failed
  before). Verified with neighbours (plugin form/reserved, field
  validator, mayo range, deprecation, marketplace entry/official/
  revocations, route table, plugin models, file answer, licence,
  licence-db, schema content, ACF, no-code routes, access matrix, OpenAPI
  contract), build, typecheck (astro 0/0/0) and eslint on changed files.
  No migration, no new dependency, no new route or permission. Full
  suite, PostgreSQL/MySQL, Windows/macOS, real browser and CI not run.
## 2026-12-31 — Public/SEO: date and search feeds, legacy WordPress addresses, author cards
- Feeds for every public list: date periods (`/2026/feed.xml`,
  `/2026/12/feed.atom`, `/2026/12/31/feed.json`; impossible periods 404, an
  empty valid period is an empty feed) and search (`/search/feed.xml?q=…`,
  `?s=` too, blank/over-long query 400, search rate limit, published public
  blog posts only, full-text rank with the plain-match fallback). Pure
  `dateFeedPeriod()` / `feedSearchQuery()` / `archiveFeedLinks()` in
  `shared/seo.ts`; category/tag/author/date/search archive pages advertise
  their own feed in `<MayoHead />` and the default theme (the search word
  rides the request query, not the canonical). RSS items name their category
  address (`<category domain=…>`) and the channel carries a `<textInput>`
  search box. Feed, sitemap and robots documents send
  `X-Robots-Tag: noindex, follow`.
- Legacy WordPress addresses (`legacyWordPressTarget()`): old feed, blogroll,
  signup and activation addresses redirect to Mayo's own, `/index.php` keeps
  its query, migrated `/wp-content/uploads/…` moves to `/uploads/…`
  (traversal refused), and `/wp-cron.php` / `/wp-trackback.php` /
  `/wp-mail.php` answer 410, `/wp-comments-post.php` 405; a posted body is
  never read. Author contact cards at `/author/<username>.vcf` (vCard 4.0,
  folded/escaped, public picture only when safe, never an email) for an
  active author with a published public post. All new addresses reserved +
  route table in serving order (snapshot updated; date patterns probe as a
  real period). CHANGELOG Breaking entry for the core-owned addresses.
- Tests first: unit `core-r20-public-seo17` 11/11 failed before the helpers
  existed, then 11/11; integration `core-r20-public-seo17` 5/5 (date/search
  feeds and exclusions, legacy redirects/statuses, vCard rules, noindex
  headers, head autodiscovery — one fix: the default theme passes the
  request path/query to its SEO component). Neighbours: seo + route-table
  unit, feed, sitemap-feeds-v2, seo-step3, redirects, theme-zero-js-og,
  sitemap, openapi-drift, access-matrix pass; OpenAPI regen zero diff.
  Build pass (astro + admin + server tsc + assets), typecheck pass (astro
  check 0/0/0, server + admin tsc), eslint changed files 0 errors (1
  pre-existing warning). Full suite, PostgreSQL/MySQL, Windows/macOS, real
  browser and CI not run.
## 2026-12-31: plugin limits + slow-query log as server settings (tasks 156/159/161/163/164, partly)
- New Settings → Plugins group (`MAYO_MAX_ACTIVE_PLUGINS` 20,
  `MAYO_PLUGIN_STORAGE_MAX_MB` 10, `MAYO_PLUGIN_FILES_MAX_MB` 100) and
  Settings → Database group (`DATABASE_LOG_SLOW_MS` 0 = off). All four
  were environment-only and read from `process.env` directly; they are
  now in `EnvSchema` (a wrong environment value fails validation at
  startup instead of silently meaning the default), consumers read
  `getEnvConfig()` so saved values apply at once, and an environment
  value locks its field. Registry, catalogue, export/import/reset/
  revert carry them via the server-settings groups; the admin panel
  renders them generically (no admin code change). The database
  connection itself stays environment-only — the existing
  server-settings test ban was narrowed from `DATABASE` to
  `DATABASE_(URL|CLIENT|PATH)`.
- Slow-query wrapping takes a threshold getter read per query
  (`instrumentSlowQueries(pool, () => …, log)`; a plain number still
  works), so the log can be turned on, raised or turned off without a
  restart; the pool clients keep the startup validation throw and an
  explicit environment still wins over saved settings. Database
  diagnostics shows the effective threshold. Plugin-limit refusal
  messages now point at Settings → Plugins.
- `mayo doctor` gains `slow query log` and `plugin limit` checks:
  warn on an invalid value (Mayo will not start), a threshold under
  50 ms (logs nearly every query) and a plugin limit over 100.
  `/metrics` gains `mayo_plugin_active_limit` and
  `mayo_database_slow_query_ms` gauges (no labels). Owner defaults
  preserved: trash 30, webhook auto-disable 10, AI budget off (0)
  untouched; new fields default to today's behaviour.
- Tests first: unit `core-r20-settings-ops17` 3/4 failed before, now
  4/4; integration same name 3/3 (signed-out 401, defaults unlocked,
  save applies to the limit readers and export, bad values 422 and
  change nothing, metrics gauges). Neighbours and build/lint/
  typecheck results are in the batch report. Full suite, PostgreSQL/
  MySQL, Windows/macOS, real browser and CI not run here.
- Still open: database pool settings (`DATABASE_POOL_*`) need
  startup wiring before they can be honest admin fields; `UPLOADS_DIR`,
  `SESSION_COOKIE_NAME`, `MAYO_SHARED_STATE`, passkey origins/RP id,
  marketplace/telemetry addresses and payment keys/provider stay
  environment-only on purpose.
## 2026-12-31: account helpers — validate, domains, unused permissions, delete preview, content transfer
- New `users:manage` routes, all `private, no-store`: `POST /users/validate`
  (new-account form checked without writing; username/email clash in any
  letter case answers 409 with the field, role must exist and be assignable,
  no password accepted), `GET /users/email-domains` (accounts per email
  domain split by status, busiest first), `GET /users/permissions/unused`
  (permissions no role grants), `GET /users/:id/delete-preview` (owned
  posts/revisions/media, session/app-password/passkey counts, blockers:
  self, last super-admin, has content), and
  `POST /users/:id/transfer-content` (posts/revisions/media to another
  active account in one transaction, audited `user.content_transferred`
  with a plain-word label; neither account is deleted or changed).
- OpenAPI regenerated (five routes) and the access-matrix fixture gains
  the five rows (`deny,deny,deny`). No migration, no new dependencies, no
  settings changed.
- Tests first: `tests/integration/core-r21-auth-users18.test.ts` (5,
  failed 5/5 on base, passes after). Neighbours access-matrix,
  users-paging, roles-editor, auth-rbac and openapi-contract pass
  (18 + 7 with the new suite). Build and full typecheck pass; eslint
  clean on changed files (full-repo lint was killed for memory here).
  Full suite, PostgreSQL/MySQL, Windows/macOS and a real-browser check
  not run here. No admin UI yet for the new routes.
## 2026-12-31 — Content housekeeping: bulk set-terms/duplicate, media bulk metadata, term duplicate (partly)
- Bulk content actions gain `set-terms` (replace a selection's terms
  exactly; empty `termIds` clears them; unknown term refused before any
  write) and `duplicate` (draft copies with terms/custom fields, password
  hash not copied, per-item `newId`; `posts:create` + own-content rule).
  Admin content list bulk bar gains "Duplicate as drafts".
- `POST /media/bulk-metadata` (`media:upload`, owner scope like bulk-alt)
  sets title/caption/description/altText/decorative on up to 100 files
  with per-item results; no field at all is 400.
- `POST /taxonomies/terms/:termId/duplicate` (`terms:manage`) copies a
  term with same parent/description and a fresh `-copy`/`-copy-2` slug;
  post assignments are not copied; `created_term` fires.
- Tests first: `core-r21-content-editor18` (4, failed before). Verified
  with content-bulk, term-management, access-matrix (19 total) and
  openapi-drift (4); build pass, typecheck pass (astro 0/0/0 + server/
  admin tsc), eslint changed files 0 errors (1 pre-existing warning).
  OpenAPI regenerated (2 routes); access matrix gains the 2 routes.
- Still open: set-terms/bulk-metadata/term-duplicate have no admin UI
  yet; full suite, PostgreSQL/MySQL, Windows/macOS, browser and CI not
## 2026-12-31: plugin/API fail-closed records (round 21, local only)
- Reserved plugin slugs are compared normalised (capitals, padding and
  full-width letters no longer disguise a core segment); a damaged slug is
  refused. `site:session` visitor ids need a real plugin slug and exactly
  one `mayo_visitor` cookie — duplicates are ambiguous and give null, and
  the shared registry is rebuilt if another bundle left a damaged value.
- AI/MCP tools are validated at registration (name, kind, permission,
  schemas, write risk/backup, undo hooks), the registry keeps a frozen copy
  with a copied schema, listings hand out schema copies, and the MCP
  catalogue (tools, resources, templates, prompts, `editorOnly` flags) is
  frozen deep. Tool arguments must be an object; unknown-argument and
  unknown-tool messages carry no control characters; a damaged permissions
  value grants nothing.
- Analysis tools: unused-media counts resized-copy and URL-encoded
  references as used, duplicate titles ignore untitled posts and fold
  case/spacing, and internal-link collection caps nodes/links and survives
  cyclic stored blocks.
- JSON size checks refuse Map/Set/RegExp/typed-array/boxed values and
  unreadable limits. Model field patterns refuse a repeated group holding
  an optional atom (`(a?)+`) and more than eight optional atoms in a row.
  Plain validation messages name wrong-kind values and list/number bounds
  and never echo control characters.
- Fail-first: new `core-r21-plugin-api17` unit suite 10/10 failed before,
  10/10 after; neighbours (reserved slugs, validation message, AI tool
  risk/permissions, model DDL, block validator, link checker, OpenAPI
  drift, access matrix) pass, 97/97 in 10 files. Build, typecheck (astro
  check 0/0/0, server + admin tsc) and eslint on changed files pass;
  OpenAPI regeneration produced no diff (no route/permission change).
  Not run: full suite, PostgreSQL/MySQL, Windows/macOS, real browser, CI.
## 2026-12-31 — Public/SEO: text sitemap, editor-discovery 410s, feed authors (117/119, partly)
- `/sitemap.txt` + `/sitemap-<page>.txt`: the XML sitemap's addresses one
  per line, same paging/public-only rules (bare address = first file; a
  text sitemap has no index form), `noindex, follow`. Pure
  `textSitemapFromXml()` drops image addresses and non-http(s) junk.
- Legacy desktop-editor discovery (`/rsd.xml`, `/wlwmanifest.xml`,
  `/wp-includes/wlwmanifest.xml`) answers 410 plain text pointing at
  `/wp-json/` + `/api/v1/` — no editor endpoint exists for it to describe,
  and a posted body is never read. All five new addresses are reserved
  core paths + route table in serving order (release-note Breaking entry).
- Feeds: JSON Feed gains feed-level `authors` (distinct authors of the
  listed posts, archive addresses, never emails; pure
  `uniqueFeedAuthors()`), an author Atom feed names its feed-level
  `<author>` with archive `<uri>`. Entry authors unchanged.
- Head: `<MayoHead />` + default theme print `<meta name="author">`
  (cleaned/capped, pure `cleanAuthorMeta()`) and `<link rel="sitemap">`.
- Tests first: unit `core-r21-public-seo18` 5/5 failed before the helpers
  existed, then pass; integration 4/4 (text sitemap public-only + paging
  404s, 410s incl. POST, feed authors/no email, head meta/link).
  Neighbours feed/sitemap/sitemap-feeds-v2/seo-step3/redirects pass.
  Build pass; eslint changed files 0 errors (1 pre-existing warning).
- Still open: Phase 7 leftovers (116/117/119/121 family) deepen only;
  `ads.txt`/IndexNow/Webmention/`rel=me` still wait on owner data.
## 2026-12-31: require-antivirus upload setting, doctor switch checks, gauges (settings/ops)
- `MEDIA_REQUIRE_AV` is now a server setting (Settings → Upload limits,
  select, off by default): it was read from `process.env` directly, outside
  `EnvSchema`. The documented environment value `1` still means on (the
  schema maps `1`/`true` to `true`, `0`/empty to `false`) and locks the
  field; an unrecognised value such as `yes` now fails startup validation
  instead of silently meaning off. The upload path reads the saved value
  through `getEnvConfig()` (so it applies at once) and still honours a
  live `MEDIA_REQUIRE_AV=1` in the environment; the refusal message points
  at Settings → Upload limits. Registry, catalogue, export/import/reset/
  revert carry it via the uploads group; the admin renders it generically.
- `mayo doctor` gains four checks for switches that stay in the
  environment on purpose (naming a program to run, accepting active PDF
  content, letting the AI call private addresses, and the theme file
  editor off switch are host decisions): `antivirus scanner` (a named
  `AV_SCANNER_PATH` that cannot run warns instead of silently skipping
  scans, and required-but-no-scanner warns that uploads are refused; the
  path itself is never printed, so the diagnostics bundle stays clean),
  `pdf active content`, `ai private addresses` (both warn when on and
  when set to a value Mayo ignores, since only `1` turns them on) and
  `theme file editor` (warns on an ignored value). Metrics gain
  `mayo_media_require_av`, `mayo_antivirus_scanner_available`,
  `mayo_pdf_active_content_allowed` and `mayo_ai_private_urls_allowed`
  gauges, no labels.
- Tests first: `tests/unit/core-r21-settings-ops18.test.ts` (3, all
  failed before) and `tests/integration/core-r21-settings-ops18.test.ts`
  (3: signed-out 401, default off/unlocked, save applies and exports, bad
  value 422 and changes nothing, saved requirement refuses an upload when
  the scanner fails and turning it off lets it in, gauges). Neighbours
  pass: diagnostics, av-scan, settings-registry (unit) and
  server-settings, owner-settings, settings-transfer, media-audio
  (including the old `MEDIA_REQUIRE_AV=1` refusal), access-matrix,
  openapi-contract (integration; no new route, both unchanged).
  Catalogue regenerated. Build and typecheck pass; ESLint on changed
  files 0 errors. Full suite, PostgreSQL/MySQL/MariaDB, Windows/macOS, a
- Still open: `AV_SCANNER_PATH`, `MAYO_ALLOW_PDF_ACTIONS`,
  `MAYO_AI_ALLOW_PRIVATE_URLS` and `MAYO_DISABLE_FILE_EDIT` stay
  environment-only on purpose (above); database pool knobs, `UPLOADS_DIR`,
  marketplace/telemetry and payment keys likewise.
## 2026-12-31 — Account hygiene previews (auth/users round 22, local only)
- New admin reads/checks in `routes/users.ts` (`users:manage`,
  `private, no-store`, junk query on reads answers 400, no admin UI yet):
  `GET /users/duplicates` (username/email clashes ignoring letter case,
  safe fields only), `GET /users/roles/:id/delete-preview` (members by
  status, granted permissions, `SYSTEM_ROLE`/`ROLE_IN_USE`/privilege
  blockers), `GET /users/permissions/:id/roles` (granting roles with
  account counts, unknown permission 404),
  `POST /users/:id/role-preview` (gained/lost/kept permissions plus
  target/assign/last-super-admin blockers, applies nothing), and
  `POST /users/validate/bulk` (1–50 new accounts checked at once: shape,
  role exists and may be assigned, clashes with existing accounts in any
  letter case or within the list; per-item errors, writes nothing).
- OpenAPI regenerated; access-matrix fixture gains the five rows
  (`deny,deny,deny`). No migration, no new dependencies, no settings.
- Tests first: `core-r22-auth-users19` 5/5 failed on the base, 5/5 pass
  after. Neighbour, build, typecheck and lint results are in the batch
  report; full suite, PostgreSQL/MySQL, Windows/macOS, real browser and
  CI not verified here. Nothing pushed.
- Merge notes: keep `GET /users/duplicates` ahead of any single-account
  `GET /users/:id` read or it is shadowed; the other four are two-segment
  paths. Shared files with prepared batches: `routes/users.ts`,
  `openapi.json`, access-matrix fixture, CHANGELOG, this log — regen
  OpenAPI/access-matrix after the last route batch.
## 2026-12-31 — Content housekeeping: bulk pending/private/parent/featured, term bulk-delete, revision delete (local batch)
- Bulk `pending`/`private` join publish/unpublish (same transition and
  publish-rights checks per item; a contributor can submit for review but
  cannot make content private). Bulk `set-parent` (key required, null =
  top level, parent must exist in the same post type before any write,
  self/ancestor cycles refused per item, trashed items refused) and
  `set-featured-image` (key required, null clears, unknown or trashed
  media refused before any write). Content-list bulk bar gains Submit
  for review / Make private; parent/featured pickers are API-only for now.
- `POST /taxonomies/terms/bulk-delete` (`terms:manage`, up to 100 ids,
  children move up one level like the single delete, optional
  `reassignTo` moves posts first and cannot be a deleted term itself,
  `delete_term` per term, per-item results). Registered before
  `POST /:taxonomy/terms` so it is not read as a taxonomy named "terms".
- `DELETE /content/:postType/:id/revisions/:revisionId` (`posts:update`
  + own content + status rule, audited `content.revision_deleted`).
- Tests: `core-r22-content-editor19` integration (5, fail-first),
  bulk-bar unit expectation updated, OpenAPI regenerated (2 routes),
  access matrix gains the two routes. No migration, no new dependency.
## 2026-12-31: plugin/API fail-closed batch (round 22, local only)
- Plugin editor blocks insert nothing for a damaged shortcode name and skip
  damaged/duplicate field keys, over-limit attributes, select values outside
  their options and non-numeric number values; marketplace status text is
  one-line and bounded, and an invisible-only licence key does not unblock
  install.
- Audit chain refuses details JSON would silently reshape (Map/Set/Date/
  BigInt/NaN, cycles, deep nesting) and reports damaged entries broken
  instead of crashing. AI/MCP untrusted-data walks survive cycles/depth,
  tool results survive circular/BigInt payloads, and the monthly AI budget
  fails closed on damaged stored usage with sanitised provider counts.
- Computed-field expressions refuse non-finite literals and raw control
  characters, short-circuit `&&`/`||`, and give null for damaged runtime
  values; duplicate model field names are refused.
- Theme manifest strict gate: slug/support tokens start/end alphanumeric,
  exact semver, theme-relative entry/assetsDir/screenshots, bounded
  description/author, no duplicate tags/supports/recommends/requires/select
  options; installed themes still read leniently with traversal paths
  falling back to defaults. `docs/themes/theme.schema.json` regenerated.
- Release manifest: exact version-part comparison, strict date/signature,
  install check re-validates, credential update URLs refused.
- Verified (Node 24, SQLite): new unit `core-r22-plugin-api18` 16/16
  (failed 16/16 before), neighbours 106/106 in 9 files, build pass,
  typecheck pass (astro 0/0/0), eslint changed files clean. No migration,
  no deps, no new routes/permissions. Not run: full suite, PostgreSQL/
  MySQL, Windows/macOS, real browser, CI.
## 2026-12-31: public/SEO entity graph + auth discovery (tasks 116/117/119, partly)
- JSON-LD entity graph: stable `#article`/`#website`/`#organization` ids
  from the canonical (`siteEntityIds()` in `shared/seo.ts`), article
  `isPartOf` + `primaryImageOfPage`/`thumbnailUrl`, publisher home address;
  the string `image` list is unchanged. `<MayoHead />` and the default theme
  also print `twitter:url`/`twitter:domain` and a `rel="search"` link.
- Category/tag feeds name their archive once at feed level (RSS channel
  `<category domain>`, Atom feed `<category term label scheme>`); site and
  author feeds claim no category.
- Mayo runs no OAuth/OpenID Connect authorization server, so
  `/.well-known/openid-configuration`, `/.well-known/oauth-authorization-server`
  and `/.well-known/oauth-protected-resource` (optionally with the resource
  path) answer a JSON 404 (405 to writes, body never read), reserved +
  route table in serving order. Other `/.well-known/` addresses stay free.
- Fail-first: unit `core-r22-public-seo19` 7/8 failed before, 8/8 after;
  integration 3/3. Neighbours seo + route-table unit, sitemap-feeds-v2,
  seo-step3, feed, redirects, sitemap, theme-zero-js-og, access-matrix and
  openapi-drift pass; OpenAPI regenerated, zero diff. Build and typecheck
  pass (astro check 0/0/0, 29 files + server + admin tsc), eslint
  changed files 0 errors (1 pre-existing `pathToFileURL` warning in app.ts).
- Still open: author entity id/url in JSON-LD (needs the author address in
  the head), `rel=me`/Webmention/IndexNow/ads.txt (owner data), HTML-template
  themes get none of the new head fields.
## 2026-12-31 — Account integrity, role matrix, stale pending, status previews
- New read-only `users:manage` helpers in `routes/users.ts` (all
  `private, no-store`, strict bodies, junk query 400, no admin UI yet):
  `GET /users/integrity` (accounts/links pointing at a missing role or
  permission, with counts and a healthy flag), `GET /users/roles/matrix`
  (every permission with its granting roles; every role with user and
  permission counts), `GET /users/stale-pending?days=0-365` (old pending
  accounts, oldest first, invite-link state live/expired/none from the
  latest unused set-password token; hashes never returned), and
  `POST /users/:id/status-preview` + `POST /users/status-preview/bulk`
  (same-status, target-rank and last-super-admin blockers, self-lockout
  warning, live session count; bulk flags unknown and duplicate ids;
  nothing is applied).
- Fail-first: `core-r23-auth-users20` 5/5 failed on the base (404s),
  5/5 pass after. OpenAPI regenerated; access-matrix fixture gains the
  five rows. No migration, no new dependencies.
- Still open: admin UI for these helpers; bulk preview judges each
  account on its own, so applying a bulk suspend of several
  super-admins still needs the apply-time guard.
## 2026-12-31 — Content housekeeping: bulk schedule/locale/embeds, term bulk-set-parent, folder bulk-delete (local batch)
- Bulk `schedule`/`set-locale`/`embeds` on `POST /content/:postType/bulk`
  (future date, locale code and embeds key validated before any write;
  trashed items and missing publish rights refused per item; existing
  bulk audit/hook/FTS path). Content list/single reads now carry `locale`
  (was stored and filterable but never returned). Admin bulk bar gains
  Embeds click-to-load / load-at-once / site-setting.
- `POST /taxonomies/terms/bulk-set-parent` (`terms:manage`, parent must
  exist before any write, same-taxonomy/hierarchical/cycle per item) and
  `POST /media/folders/bulk-delete` (`media:delete`, files/subfolders move
  up, unknown ids per item). OpenAPI regenerated; access matrix hand-added
  two deny,deny,deny lines.
- Tests first: `core-r23-content-editor20` integration (5, failed before).
## 2026-12-31: AI/MCP fail-closed damaged records (round-23 plugin/API19, local only)
- Damaged stored AI policy reads as `off` (was guessed as the `proposals`
  default); policy/settings writes are strict (unknown fields, role cap,
  plain numbers, no credentials/query/fragment in the provider base URL);
  a damaged assistant-settings row reads as not configured and extra stored
  fields are never echoed; a short API key's last four are not shown.
- Audit summary hides secret values of any shape and survives circular/
  BigInt input; proposal state fingerprints name every value's kind (no
  NaN/Date/Map collisions), a damaged proposal row reads as expired with an
  empty diff instead of breaking the inbox, expiry is checked in code (a
  damaged creation time expires), proposal input/diff are size-capped, only
  the claim holder finishes/releases a proposal, and an unstorable tool
  result no longer fails the finish (no double apply).
- Provider answers are shape-checked before any tool runs (choices/content
  blocks, text, tool-call ids present and unique, error object on 200);
  provider address refuses credentials/fragments and non-address DNS
  answers; error text strips control/invisible characters before hiding
  the key. Sealed secrets must be the exact canonical `v1:` shape (12-byte
  IV, full 16-byte GCM tag, bounded purpose); `secrets:rotate` reports a
  damaged settings row and rotates the rest, never half-rotating a row.
- Fail-first: new unit `core-r23-plugin-api19` 17/17 failed before, 17/17
  after; neighbours ai-http, ai-audit-summary, secret-rotation,
  ai-tool-risk, ai-tool-permissions, ai-injection-corpus (91) and
  integration ai-assistant + ai-tables-backup (12) pass; build pass,
  typecheck pass (astro 0/0/0, server+admin tsc), eslint changed files
  clean. No migration, no deps, no new routes/permissions, so no
  OpenAPI/access-matrix change. Not run: full suite, PostgreSQL/MySQL,
## 2026-12-31: public/SEO dates, head and discovery answers (tasks 116/117/119, partly)
- Feed and article JSON-LD dates stored without a time zone (the
  database-default `CURRENT_TIMESTAMP` shape, which is UTC) were read as
  server-local time, moving a post by the time-zone offset in RSS/Atom/JSON
  feeds and structured data. New pure `seoDateTime()` in `shared/seo.ts`
  reads them as UTC, keeps zoned values as written, and drops junk
  (including impossible days such as 2026-02-30); feeds fall back to the
  next known date, then the epoch, never "now". Article JSON-LD also drops
  non-http(s) image/logo addresses and blank author/description fields
  (`seoHttpUrl()`), and the WebSite search action is now an `EntryPoint`
  with a `urlTemplate`.
- `<MayoHead />` and the default theme print
  `format-detection: telephone=no`, so dates and numbers in text do not
  turn into phone links on iOS (a real `tel:` link still works).
- `/.well-known/caldav`, `/.well-known/carddav` and `/.well-known/jmap`
  are core-owned (reserved + route table): Mayo runs no calendar, contacts
  or mail service, so every method (PROPFIND included) answers a
  machine-readable JSON 404 with `X-Robots-Tag: noindex`; the body is
  never read and other `/.well-known/` addresses stay the site's own.
- Fail-first: unit `core-r23-public-seo20` 6/6 failed before, 6/6 after;
  integration 3/3 (discovery 404s incl. PROPFIND, feed dates in all three
  formats under `TZ=Asia/Kolkata`, head meta + EntryPoint + article date).
  Neighbours feed/sitemap/sitemap-feeds-v2/seo-step3/redirects/
  theme-zero-js-og/access-matrix 42/42, openapi-drift 4/4 (regen zero
  diff), build pass, eslint changed files 0 errors (1 pre-existing
  `pathToFileURL` warning in app.ts). Full suite, PostgreSQL/MySQL,
## 2026-12-31: doctor names ignored environment switches, switch gauges (settings/ops, partly)
- `getSecurityChecks` (so `mayo doctor` and the diagnostics bundle) gains
  checks for environment-only switches whose wrong value was silently
  ignored: `METRICS_TOKEN`/`CRON_SECRET` set but under 16 characters (the
  endpoint stays off), `MAYO_PACKAGES_STORE` not `db`,
  `MAYO_PACKAGES_READONLY`/`MAYO_EXPERIMENTAL_POSTGRES`/
  `MAYO_EXPERIMENTAL_MYSQL` not `1`, `MAYO_SUPERVISOR` not `off`, and a
  `MAYO_UPDATE_URL` mirror that is not a full https address (a local http
  mirror stays fine outside production) or has no `MAYO_MARKETPLACE_KEYS`
  to trust. Each warning names the exact value that works; no secret or
  mistyped value is printed. These stay environment-only on purpose:
  endpoint secrets, package storage and update trust are host decisions,
  not admin settings.
- `/metrics` gains `mayo_cron_endpoint_enabled`,
  `mayo_packages_in_database`, `mayo_packages_readonly`, `mayo_supervised`
  and `mayo_shared_state_database` 0/1 gauges (no labels, no values);
  `renderMetrics` takes an explicit environment for tests, and the metrics
  token minimum is one shared constant (`MIN_METRICS_TOKEN_LENGTH`).
  Configuration docs and `.env.example` now state the 16-character
  minimum for `METRICS_TOKEN`, as they already did for `CRON_SECRET`.
- Fail-first: unit `core-r23-settings-ops20` 5/5 failed before, 5/5
  after; integration same name 2/2 (gauges live without secrets, short
  secrets answer 404 and doctor warns). Neighbours diagnostics,
  hosting-checks, cli-v2, packages-readonly, settings-registry,
  startup-and-health, server-settings, access-matrix and
  openapi-contract pass with them (11 files, 75 tests). No migration, no
  new dependency, no new route or environment variable, so no OpenAPI or
  access-matrix change. Full suite, PostgreSQL/MySQL, Windows/macOS, a
- Still open: database pool knobs, `UPLOADS_DIR`, `SESSION_COOKIE_NAME`,
  `MAYO_SHARED_STATE`, passkey origins/RP id, marketplace/telemetry
  addresses and payment keys stay environment-only for the reasons in
  earlier settings batches; destination clone UI, CI restore proof,
  support mode, staging and remote database fields remain owner items.

## 2026-12-31 — combined core batch CI/review fixes
- Fixed the combined batch's CI failures and review blockers: search fixtures, reserved `/account`, starter theme head/templates, single audit writer for backup actions, backup GFS/offsite unification (both sidecar names read, pending capped, owner cap honoured), WordPress import orphan attachments, CLI registry/docs, reference docs, content bulk visibility body, comment delete confirmation, canonical redirect no longer lowercases reserved asset paths, e2e sign-in label, support bundle keyboard focus, updater manifest fixture, parent-FK migration test journal cut, and redirect pattern validation edge cases.
- Verified locally: build passes; typecheck 0 errors; lint 0 errors (188 warnings); targeted unit/integration sets pass (74 + 118, starter-download 4/4 after restore). Full suite, PostgreSQL/MySQL/MariaDB, Windows/macOS and full e2e are CI proof.
- Still open: GFS helpers are not wired into the backup scheduler yet (scheduler retention is newest-N within the owner cap via createSiteBackup); decide before claiming GFS retention live. Duplicate `tag === 'code'` sanitizer branch and bulk `duplicate` permission gating noted as follow-ups.
- Admin bootstrap now drains unread error response bodies; an unread 401 body pinned a browser connection and hung network-idle waits. Setup-wizard e2e passes (11.8s) and accessibility e2e 45 passed after the fix.
- Second fix wave: redirect substituted target + regex flatten guard, GFS wired into scheduled backups within owner cap, payment currencies environment-only, plugin migrations wired on activation, schema parity updated_at, hook inventory, plus full-suite failure groups fixed (wp-compat accuracy, pagination, scoped-token app-password guard, robots/search visibility, jobs bell, CLI lazy DB load, OpenAPI extra responses). Beta direction: secure/minimal/accurate, hide buggy features.

- CI retrigger: postgres/mysql jobs cancelled at the 12-minute job timeout with no test failure reported; rerunning the same tree to get complete DB proof.

- Second CI retrigger for MySQL timeout-cancelled job; all other 20 checks green, 2 skipped.

## 2026-12-31 — admin UI quality round
- Shared fixes: `BusyButton` (one request per action, busy state) on about 80 action buttons; `ModalKeys` (start focus, Tab stays inside, Escape, focus back to the opener, asks before typed text is lost) in 11 dialogs; JSON parser messages never reach the user; each screen has its own tab title; the menu scrolls to the current item.
- Lists: search on Redirects, Plugins, Themes and Marketplace; code filter and sort on Redirects; type filter and sort in Media; "Try again" state instead of an empty list on Audit, Users, Terms, Media, Comments, Proposals, Plugins, Themes, Marketplace, Customise and content types.
- Layout: post editor actions, posts list and Users toolbar on phones; public search and 404 forms no longer overflow at 320 px; one button colour in Tools.
- Checked: 30 admin screens at 1440 (with axe), 390 and 720x450 px, 5 public pages at 4 widths, 22 browser behaviour checks, all screens with failing API; 73 admin test files (359 tests), typecheck, lint 0 errors.
- Still open: axe `landmark-unique` (moderate) on Customise; no page size on Media, Audit and model records; no sort on Comments, Categories and Tags; date format and page width differ between some screens. Not checked: dark theme, screen readers, Firefox and Safari.
- Verified by: local browser suites flows, accessibility, editor-phone, editor-text-styles and setup-wizard (55 passed), admin unit tests, typecheck and lint.

## 2027-01-01 — admin UI quality, second round
- Lists: sorting is in the column titles on Posts, Pages, Users, Categories, Tags, Redirects and Comments (`SortButton`, `SortableHeader`; a third press returns to the list's own order). The separate sort menus are gone; Media keeps its menu because a grid has no titles.
- Repaired controls that were on screen but not connected: role filter and page size on Users, search on Comments and Categories/Tags, Edit on Categories/Tags, webhook log pages, scheduled tasks list, "Select all matching" on content lists. `noUnusedLocals` is now on for the admin, so an unconnected value fails the typecheck.
- `GET /api/v1/comments` takes `sort=oldest` (page walk only).
- One date format and the site time zone in the whole admin (`admin-dates.ts`); page size on Media, Audit and model records; same width for list screens.
- Dialogs: a refused request is explained inside the dialog (`ModalKeys` `error`), and the backdrop covers the whole window.
- Fields: `PasswordInput` with a show button; a star at every required field (one CSS rule).
- Checked: 30 admin screens at 1440, 1366, 768 and 390 px and in the 3 admin views, axe, 73 browser behaviour checks, editor/author/subscriber on 11 screens, loading speed on 7 pages.
- Verified by: admin unit tests (57 files, 294 tests), 165 related unit and integration files, browser suites flows, accessibility, editor-phone, editor-text-styles and setup-wizard, typecheck, lint 0 errors. Two plugin test files need the right to create symlinks and fail on a Windows account without it.
- Still open: server errors are shown at the top of a form, not beside the field; Tools asks for some data twice (support bundle card). Not checked: Firefox, Safari, a real screen reader, memory over a long session.

## 2027-01-01 — version hard-codes fixed ahead of the 0.2.0 bump
- Plugin `init` hook now carries `getMayoVersion()` (from `package.json`) instead of the literal `0.1.0`; the canonical error answer now carries `API_VERSION` like the other error answers instead of `0.1.0`. No version bump, tag or publish in this change.
- Verified: new/updated tests failed before the fix (2 failures), then targeted error-handler + version-hardcodes tests pass (3 files, 8 tests); server typecheck clean; lint on changed files 0 errors (2 pre-existing warnings in app.ts). Full suite is CI proof.
- Still open: the 0.2.0 bump itself (both package.json files, lockfile, changelog dating) and any tag/npm/Docker publish each need the owner's explicit YES; the live demo still runs an old build (`/author/demo` 404) and needs a rebuild/redeploy decision.

## 2027-01-01 — core flows, end to end
- Walked the main jobs in a real browser as owner, editor, author and member (writing, scheduling, media, comments, forms, menus, themes, designs, people, sign-up, backups and restore, redirects, webhooks, maintenance) and repaired what was wrong.
- Forms: all ten field types can be saved, are drawn by the default and free themes, and forms print in HTML template themes. Answers show the question, not the field key.
- Design editor: unsaved work survives the "Use for" box, a cancelled or failed save and a closed tab; the editor library's own usage reporting is off; sample pictures are inline. `fillWidgets()` prints the style for post cards and sub-menus, so saved designs get it too. The `site-menu` widget prints sub-pages as `<details>`.
- Default theme: sub-menus open by touch. Public sign-in links to the password reset and takes recovery codes; member forms report a lost connection.
- Lists: bulk actions start at "Choose an action…" and offer only what changes a selected row. `NumberInput` never turns an emptied box into 0.
- Dates in model records and planned maintenance are typed in the site's time zone, as the lists show them. The record form warns about unsaved text and says when the connection is lost.
- People: the list says whose sign-in is paused. Media library reads need `media:read` or `posts:create`.
- `ConnectionNotice` (one place, in `main.tsx`) tells about a lost connection for every admin action that has no message of its own. `stripTags` keeps words apart and punctuation attached in automatic excerpts and descriptions.
- Models, Routes and Forms: the form opens in view with the cursor in it, a failed save is told beside the Save button, and `useDraftGuard` asks before typed work is lost.
- Verified by: full local suite (710 files, 3840 tests; 7 failed: 2 need the right to create symlinks on Windows, 5 were tests that described older rules and now pass), browser suites flows, accessibility, editor-phone, editor-text-styles and setup-wizard (59 passed), typecheck, build, lint 0 errors.
- Still open: the design editor library logs one error in the console when a design is swapped (no effect seen); server errors are shown at the top of a form, not beside the field. Not checked: Firefox, Safari, a real screen reader.

## 2027-01-01 — core flows, second round: moving data in and out
- Importers run in rounds of `GENERIC_IMPORT_POSTS_PER_RUN` (1000) and report `remaining`; the admin card loops until done. Tried with 5,000 posts.
- `validateSite` turns the exported `aiCrawlersBlocked` text back into a list: before, no exported settings file could be imported.
- `importSiteTransfer` runs the migrations first. Backup dates come from the stamp in the file name (`backupTimeMs`), because copying a folder changes file times; the copy is switched to `journal_mode = DELETE`.
- `requireSetUpSite()` in the CLI uses the server's own rule (`restoreInstalledMarker`).
- `addShowPasswordButtons()` (public pages) attaches the submit listener after the box is back in its form; the first version did not, and only the browser showed it.
- An `EmptyState` or `LoadErrorState` inside a `.glass` panel is drawn flat by one style rule.
- Verified by: see the pull request. Each fix has a test, except the two style changes (looked at in the browser).
- Still open: with a very large import file the server answers up to about 3 seconds late at the start of a round, while the file is read; command line start takes about 4 seconds on Windows. Not checked: Firefox, Safari, a real screen reader.

## 2027-01-01 — core flows, third round: the post editor
- `editor/block-edit.ts` holds one form per block (`blockForm`), used for inserting and for editing. A new block needs an entry there, or nobody can change it after inserting.
- `keepOnCopy()` in `custom-blocks.ts` wraps every custom block: copying goes through HTML, where an array or object attribute is only text. The copy carries the values as JSON in `data-block-attrs`.
- Chromium drops the selection around a selected block that stands next to another one at the next key press, and then sends copy, cut and paste to the page. `handOnClipboard()` hands them to the editor.
- `shared/typed-link.ts` is the one place that turns a typed link into an address (editor, menus).
- The public site has no Tailwind. Classes for the default theme's blocks belong in `themes/default/style.css`; an integration test checks that the style sheet has them.
- `BlockId` in `TipTapEditor.tsx` makes a block without a menu entry a compile error. Six finished blocks had none.
- An editor node that holds text needs one element around its content hole (`0` must be the only child); the details block broke that rule and stopped the editor.
- Free themes draw what they do not style themselves through `renderBlockHtml()`. The look of those blocks is in `free-themes/_shared/public/plugins.css`; MAC keeps its own in `theme.css`.
- Dialog fields have the id `mayo-dialog-field-<name>`; without the prefix a field called "title" took the id of the dialog's title.
- Verified by: see the pull request.

## 2027-01-01 — core flows, fourth round: search, mail, import
- `importer/html-entities.ts` `decodeHtml()` is the one place that turns written entities into characters. `parseInlineHtml()` leaves out every tag it does not know and keeps the text.
- `classicText()` (`wxr-content.ts`) gives text from the old WordPress editor its line breaks and captions before it is parsed. It must run before shortcode marks are removed.
- Import code stays linear: do not read the end of a text that is still growing (`endsWith` on it made 40,000 broken tags take 6 s instead of 0.2 s). `import-old-content.test.ts` has a time check.
- Search words: punctuation becomes a space (`queryWords()`), for the search index and for the snippet.
- Open: links around imported pictures are dropped (picture blocks have no link); imported columns arrive one under another; centred text arrives left-aligned.
- Verified by: unit and integration tests per part, and a real export imported through the admin and read on the site.

## 2027-01-01 — core flows, fifth round: models and no-code routes
- `RichTextInput` (admin) edits HTML fields. `editorKeeps()` decides whether the small editor would lose something; such text opens as HTML. Add a tag to its list only when the editor has it.
- `rawTokens()` in `no-code-routes.ts` is the only list of tokens that may print raw HTML in a view. A `_html` token is left out when the model has a field with that name.
- The required star: a `label` with a child of class `text-red-400` keeps the style sheet from adding a second one.
- Open: repeating rows made in the admin have text columns only; other column types come from a model file or the API. SQLite drops zeros at the end of a decimal.

## 2027-01-01 — core flows, sixth round: custom fields on the site
- `services/content/shown-fields.ts` turns custom field values into labels and safe HTML, for the default theme and for themes (`getShownFields`). `services/content/value-html.ts` holds the parts shared with no-code routes.
- A date field is a day without a time zone: format it in UTC, or visitors west of it see the day before.
- Free themes print the list with `Fields.astro`; `skip` leaves out fields the theme shows itself (Cadence: `audio`).
- Every function exported by `theme-api.ts` needs a line in the theme pages of the docs site; `reference-docs.test.ts` checks it.
- Verified by: `shown-fields.test.ts`, and a post with every field type written in the admin and read in the default theme, Press, MAC and Cadence (desktop and 390 px).

## 2027-01-01 — core flows, seventh round: pickers, preview, webhooks
- `admin/fetch-all.ts` `fetchAllItems()` reads every page of a list. A picker must use it (or search on the server): one request stops at 100 or 500 items.
- `components/CheckList.tsx` is the one tick-box list for links between posts and records, with a search box from 13 choices on.
- The Customise preview only works with `?mayo_preview`; `app.ts` sends requests that come from a preview page back into the preview. Other pages stay unframeable.
- Open: signing in, registering or opening the account page inside the preview still shows an empty frame.
- Verified by: `customizer-preview.test.ts`, `admin-fetch-all.test.ts`, and the three screens walked in the browser.

## 2027-01-01 — review follow-ups from the combined batch and admin rounds
- `mayo db:switch` to PostgreSQL (and logical-backup restore there) copies an empty `variants_json`/`config_json` as `{}` instead of failing on PostgreSQL's NOT NULL columns.
- Public sign-up answers before the account/audit/token writes, like the taken-name branch, so response time cannot show which addresses are registered; the writes still run in order and the mailed link is sent after its token row is stored.
- Admin content lists gain Date and Published columns, so oldest-first and recently-published sorts are reachable from column titles (pressing Date flips newest/oldest); renaming an application password or passkey now explains a non-JSON or network failure instead of doing nothing.
- Verified: each fix has a test that failed before it; targeted unit/integration files pass (db-switch JSON 4, register timing + enumeration 3, content list 21, rename 6), server and admin typecheck clean, lint on changed files 0 errors (2 pre-existing warnings). The db:switch integration file skips locally without a server database; full proof is CI.
## 2027-01-01 — backup/restore and fresh-install acceptance (local)
- Ran the whole flow on this machine: fresh install, second user, 2 posts, 1 page, media upload and settings change; `backup:create`/`list`/`verify`, whole-site `backup:bundle` + `bundle-check`; restored the bundle into a second clean install (`backup:bundle-restore` then `backup:restore`) and verified users, posts, pages, media and settings matched the source exactly, the source admin could sign in and the clean install's admin could not. Packaged install smoke (`scripts/e2e-install.mjs`: pack, scaffold, install from tarball, setup, login, `/admin`, `/`, health) and `scripts/backup-rto-smoke.mjs` also passed.
- Fix: `backup:bundle` without a passphrase said "Keep the passphrase safe" even though the bundle was not locked; it now warns the bundle is readable by anyone who gets it, and the passphrase line only appears for locked bundles. New CLI test failed before the fix and passes after.
- Not checked: PostgreSQL/MySQL restore, Windows/macOS, encrypted-bundle restore into a clean install (locked bundle creation is covered by the new test; bundle crypto round-trip by existing unit tests), supervisor/updater start path, Docker/hosting deploys.

## 2027-01-01 — beta release gate reconciled with the code
- Added `docs/BETA-RELEASE-GATE.md`: controlled beta scope, trusted extensions only, known limitations (Astro themes run unsandboxed in the main process, plugin sandbox not hardened or externally audited, payments test-keys-only), an evidence table of implemented areas, genuinely unfinished/unproven items, and go/no-go rules.
- `docs/TASKS.md`: R2 (all seven plugin-platform items) and R10 (plugin rest-and-retry) moved to "Done recently" with file evidence in the gate doc; W11 corrected (Razorpay one-time payments are built, not proven on a real account). Still open from R2: refund events from gateway webhooks.
- `AGENTS.md`: corrected the external-audit line to match `SECURITY.md` (no external audit yet).
- Verified: every evidence row checked against the named source and test files in this tree; docs-only change, no code touched. Not verified: live demo state, CI state, real payment accounts.
- Still open: version bump/tag, green CI on the release commit, freeze QA proof, name/logo use policy (maintainer decision).

## 2027-01-01 — keyboard accessibility: modal focus, mobile sidebar, setup wizard
- Media library window and both full-screen visual editors now use `ModalKeys`: focus starts inside (visual editors on Close), Tab stays inside, Escape closes, focus returns to the opener. `ModalKeys` gained `askBeforeClose={false}` for dialogs where typing loses nothing (media search) or close already asks about unsaved work (visual editors), so Escape never asks twice.
- Mobile sidebar: closed drawer is `max-lg:invisible` (visibility delay keeps the slide-out), so keyboard and screen reader users no longer tab through the off-canvas nav; opening focuses "Close sidebar", closing returns focus to "Open sidebar" when focus was inside.
- Setup wizard: `<main>` landmark, `aria-current="step"` on the active step, `role="alert"` on the submit error, and focus moves to the new step heading on Continue/Back (not first load).
- Verified: 4 new source tests in `admin-a11y-landmarks` failed before the fix; targeted unit tests pass (9 files, 59 tests, incl. dialog/media/nav/phone/visual-editor/setup); admin typecheck clean; eslint on changed files 0 errors; `build:admin` passes and the generated CSS contains the `max-lg:invisible` and visibility-delay rules. Full suite and axe e2e are CI proof.
- Still open / not checked: real screen readers, Firefox/Safari, dark-theme axe, keyboard-only setup and media upload end to end in a browser.

## 2027-01-01 — docs/release/CLI partly-close lane (tasks 179, 183, 185, 186, 191, 197, 199, 200)

- Cookbook (191): new `cookbook.test.ts` checks all 30 answers against the code — every `npx mayo` command and flag exists in the CLI registry, every environment variable named is read by the server, every API address is a real route, every `/docs/` link lands on a page — and runs the safe answers for real in a throwaway folder (doctor, backup:list, make:migration, scaffold theme/plugin, diagnostics). Answers that need a live site or a payment provider are verified, not executed.
- Generated references (186): CLI reference now guarded for every registered command (including non-colon names) and every flag; new generated `docs/reference/settings.md` (48 settings) with drift test, same pattern as permissions.md. REST/OpenAPI, permissions, hooks, env drift tests already existed and pass.
- Legal starter texts (199): Settings → Privacy button and `POST /api/v1/tools/legal-templates` insert privacy/terms/returns as draft pages only; existing slugs skipped, never overwritten; drafts carry the not-legal-advice warning; a test keeps the inserted texts identical to the docs page. Lawyer review still the owner's.
- Support/EOL (197): `support-status.ts` release-line table (empty until first release) drives a non-dismissible red dashboard banner on EOL versions, computed locally so it works offline; release checklist now includes updating the table. Bug-form doctor/version requirement and advisories page guarded by test. Issue-form rendering on GitHub itself not proven locally.
- CLI (185) verified complete: registry + parseArgs, per-command help for every command, --version, exit codes 2/3/4, --json, doctor checks; cli-v2 + cli-docs tests pass (24).
- Release (179/183) verified, not cut: release script refuses no-version (exit 2), non-newer version and non-main branch without writing anything; draft release notes exist. SBOM dry run found a real blocker: on a clean tarball install `npm sbom` fails (`ESBOMPROBLEMS`) because `@tiptap/extension-table` is pinned to 3.35.0 (pulling `@tiptap/core`/`pm` 3.35.0) while the other `@tiptap/*` packages resolve to 3.35.4. Fixing that is a dependency change and needs the owner's YES; the release workflow's SBOM step will hit the same failure until then. Workflow files were not touched.
- Good first issues (200): candidates re-checked against the code; 6 already done (diagnostics docs, non-colon CLI docs test, unknown-command suggestion, backup:list --json, deploy health section, maintenance admin switch) replaced with 6 verified small gaps. Still candidates only — opening them needs the owner's YES.

## 2027-01-01 — jobs/ops/backup partly-close leftovers (tasks 160/161/163/164/165/166)
- Verified first: priority/named queues/per-queue concurrency (migration 0036),
  per-type retry policies, cancel/purge, redacted inspector, dead-job notice,
  JobsCard + stats, Prometheus `/metrics` with `mayo_jobs{status}`, `/readyz`,
  diagnostics bundle, GFS retention, offsite pending retry + destination
  health, site export/import + origin rewrite, DR runbook and the RTO smoke
  script were already in the tree; the SERVER-TASKS partly notes predate the
  combined batch. Fixed the small leftovers found instead of rebuilding.
- `editorial:due-reminders` and `notifications:digest` were registered
  handlers missing from `BUILTIN_JOB_HANDLER_TYPES`, so the CLI drain refused
  them and a cron-only site never ran them; both now listed with retry
  policies, and the duplicate `notifications:digest` registration (the
  scheduler-registry one wins) is removed.
- Inspector redaction now covers `auth`/`dsn`/`accessKey`/`databaseUrl` keys,
  secret-bearing URL query strings under innocent keys, and `lastError`
  (also scrubbed in the dead-job notice and `job_failed` hook). Diagnostics
  scrub covers `auth=`/`dsn=` without eating `Authorization: Bearer ...`.
- Oldest-pending alert and the metrics due/oldest gauges now count the due
  backlog (pending or failed past its run time), so a failed job stuck
  waiting to retry alerts; doctor and diagnostics report the due age.
  JobsCard shows jobs by queue (when more than one queue exists) and the
  inspector shows queue + priority. A digit-leading `?queue=` filter is a
  400 via the shared `isValidJobQueue`, not a 500.
- Origin rewrite also covers post/term canonical URLs, term description/SEO
  description and user avatars, so no old origin remains there after a clone.
- `docs/disaster-recovery.md` was two runbook versions joined mid-file;
  merged into one document keeping the bundle, rewrite-origin, retention
  and practise steps.
- Fail-first: new unit `lane-f-ops` 7/7 failed before, 7/7 after;
  neighbours backup-gfs-clone, backup-offsite, site-health, diagnostics pass.
  No migration, no new dependency, no new route.
- Still open: per-queue concurrency is an in-code registry only (no admin
  setting); admin clone UI; the RTO smoke script is not wired into CI
  (workflow change, owner/CI lane); origin rewrite does not cover custom
  field values, model records or design/widget JSON.

## 2027-01-01 — core flows on a fresh install: import, post types, backup, moving a site
- Walked a new installation in the browser: setup, post type with fields, import of every file kind, updates page. New `services/importer/markdown.ts` replaces the small Markdown reader; CSV dates, Ghost addresses, feed titles and the import report repaired in `generic-import.ts`; `SchemaBuilderView` resets its form only when another type is opened.
- Learned: reading the end of a growing string (`buf.endsWith`) inside a character loop costs its whole length each time; 500 KB of short lines took 83 seconds before the test with long input showed it. Ask the source text instead.
- Verified by: `import-markdown.test.ts`, `generic-import.test.ts` (unit and integration), the same files imported on a running site and read on its pages; `backup`, `backup:verify`, `backup:restore`, `site:export` (locked) and `site:import` to a new folder and address, then its pages opened with no old address left.
- Still open: a Ghost export holds no picture files, so they must be uploaded by hand; changing to another post type without saving still drops typed settings.

## 2027-01-01 — two timing faults found by the checks of the core flows branch
- Editor: after an insert dialog the editor's own `focus()` waits for the next frame, so letters typed before it went to the old cursor and were lost. `insertChain` and the block edit now call `editor.view.focus()` first. The browser test delays frames by 250 ms; it fails without the fix.
- Jobs: `recoverStaleJobs` ran two updates before every job even with nothing to recover; three workers deadlocked on MySQL. It now writes only when there is something to recover, inside `execTransaction`, which tries again after a deadlock.
- Learned: an intermittent browser failure was a real fault, not a slow machine. Delay the frame in the test to make it happen every time.

## 2027-01-01 — CI: one deciding check, database suites in shards, full run every night
- `pr-gate` waits for every job and fails on a failed or cancelled one; before, the 4 test shards (`suite`) were not a required check of `main`. Older required names stay, `postgres`, `mysql` and `mariadb` now report the result of the sharded `database` job.
- The whole suite still runs on each database server (3, 4 and 2 shards). A smaller database-only selection was considered and not taken: both timing faults found today came from tests about sign-up and jobs, which it would have left out.
- A push to `main` runs lint, build, typecheck and the 4 shards; everything else runs nightly instead of weekly and after every merge. Free theme changes now start the browser tests.
- Not done on purpose: sharing one build between shards (a build is 20 to 26 seconds) and a browser cache (the install is usually 15 to 25 seconds).
- Verified by: the scope script run locally for 12 kinds of change; times before: a pull request with database changes 13 to 18 minutes, without 4 to 5, a push to `main` 14 to 17.

## 2027-01-01 — open pull requests finished, and four known faults of the core
- The six open pull requests of the day went in after repairs: the AI crawler switch hides `/llms.txt` from everyone again, and a toolbar button keeps its visible words as its name.
- Search inside words (`findInText` in `search-service.ts`) reads in steps of 200 until the page is full, at most 2000 stored matches; before, it read only the 200 newest.
- `@tiptap/extension-table` was pinned to 3.35.0 while the other editor packages could move: a clean install got two versions and `npm sbom` refused (`ESBOMPROBLEMS`). Same range for all now; reproduced and checked with two clean installations.
- Learned: an `aria-label` replaces the visible text of a button. A longer explanation belongs in `title`.
- Verified by: `search-text-paging`, `a11y-audit`, `editor-package-range` (all failed before), the browser flow "settings of a post type are not lost by opening another one".
- Still open: a very large import slows the site for about 3 seconds; the Customise preview shows login and account pages blank.

## 2027-01-01 — wrong input on a fresh install: start, setup, sign-in, every API address, files, rights, browser
- Method: `npm pack`, a clean site made from the package, then only wrong input: 21 wrong start settings and databases, 30 setup and sign-in cases, 3721 refused requests over 433 API addresses, about 190 cases for content, people, files, themes, plugins, imports and backups, a locked and a broken database, and the browser with a failing server on the admin pages.
- Fixed at the shared places: `toClientError` and `serverTrouble` in `error-handler.ts`, `knownDatabaseError` in `database-url.ts` (looks into `cause` and `errors`), `assertDatabaseFileKept` and the database words in `startup-errors.ts`, `plainIssueMessage` for every refused form, `500.astro` instead of a blank page, `bootFailed` in `AdminApp.tsx`.
- Learned: a fallback to default values after a failed load is a way to lose data as soon as the screen has a Save button. Show a retry instead.
- Learned: drivers put the real reason of a connection error in `cause` or `AggregateError.errors`; reading only `err.code` gives the general sentence.
- Verified by: `database-url`, `error-handler-client-errors`, `validation-message`, `startup-and-health`, `setup-failed-server-db`, `login-ip-limit`, `create-mayo`, the browser flow "when the site settings do not load".
- Still open: the start of the server takes 12 to 19 seconds on a slow Windows computer; not looked into.
## 2027-01-01 — wave-2 media/storage/embed/notifications leftovers (tasks 63, 72, 74, 79/80, partly)
- Media usage now scans menus, term descriptions and user avatars as well as posts/custom fields/settings, in both the per-asset scan and the full index rebuild, so those uses block a silent delete and count in the unused filter.
- Storage keys with `.`/`..`/empty segments, backslashes or control characters are refused on local, S3 and Vercel Blob alike, and `#`/`?`/spaces in a key are encoded in request and public addresses so both name the same object.
- Unlisted Vimeo links keep their hash (`vimeo.com/<id>/<hash>` → player `?h=<hash>`, and in the oEmbed lookup); a malformed hash is refused.
- Notification titles have line breaks/control characters collapsed before they become email subjects, and notification links with control characters or an encoded slash/backslash after the first slash are refused.
- Verified by: `tests/integration/wave2-media.test.ts` (4 tests, all failed before) plus targeted neighbours (object-storage, s3-presign, vercel-blob-storage, s3-media-urls, notifications, owner-settings, core-r3-content-editor). Full suite/CI and live S3/Blob/Vimeo not run.
## 2027-01-01 — plugin/API/models/webhooks partly leftovers (tasks 140/141/146/147/155)
- Route table (147): `gpc.json`, `llms.txt`, `llms-full.txt`, `sitemap-news.xml` and `mayo-consent.js` were served by `app.ts` but missing from `CORE_ROUTES`, and the OAuth/OpenID discovery paths answer every method, not only GET. A drift guard now reads the literal `app.ts` mounts and refuses any the table does not cover.
- List contract (140): content and model record lists now carry `meta.pagination` as well as `data.pagination`, like media/webhooks/plugins; content filter refusals carry a `code` in `error.details` (`unknown_sort`, …). Status codes unchanged (content list refusals stay 400, as its tests pin).
- Roles (141): `GET /users/roles/:id` answers a stable strong ETag (permissions sorted) instead of the per-answer weak validator; role `PATCH` and the permissions delta endpoint refuse a stale `If-Match` with 412 and write nothing. OpenAPI regenerated (412 on the role update).
- Webhooks (146): the documented receiver snippet only checked the current signature and would break during the 24h dual-signature rotation; it now takes `previousSecret` and checks `X-Mayo-Signature-Previous-256`. A unit test reads the snippet out of the docs and runs it against the real signer.
- Widgets (155): `plugin:certify` warns when a dashboard widget names a permission that is not a core permission, the plugin's own capability or a model permission — a typo there hides the card from everyone but super-admins. Warning only: another plugin may provide it.
- Verified: each slice fail-first, then targeted files pass (route-table 6, content-list-v2 + model-api-hardening 22, core-auth-users-admin 6, webhook-verify-snippet 3, core-r9-plugin-api6 10; neighbours reference-docs/plugin-reserved-slugs/permissions-reference/openapi-drift pass), server `tsc` clean, eslint on changed files 0 errors. Not verified: full suite, cross-DB/OS, `astro check` (needs a build; fails on unbuilt theme types in this worktree), CI. Task 139 quota (100 vs 1000) untouched, owner question.
## 2027-01-01 — wave2 ops leftovers: job redaction, digest brand, ops check, support status
- Job inspector payloads now redact one-time-code keys in camelCase (`otpCode`, `verificationCode`, …) and provider key shapes (`sk-…`, `ghp_…`, `AKIA…`) hiding under innocent keys (task 161).
- The notification digest subject uses the white-label brand instead of always saying Mayo (task 170).
- The doctor/diagnostics jobs check names dead, retrying and stuck-pending problems together; dead jobs no longer hide a stuck queue (task 163).
- Support status reads `v`-prefixed versions and a damaged end date in the release table never switches the EOL banner on (task 197).
- Verified by: `wave2-jobs-redact`, `wave2-digest-brand`, `wave2-ops-checks`, `wave2-support-status` (each failed before its fix), plus `core-release-ops` and `support-status` still green; eslint clean on changed files. Full suite/CI not run locally.
## 2027-01-01 — wave2 security leftovers (local branch, not pushed)
- `scopedCredentialRefused` existed but was never wired: a scoped token (e.g. `posts:read`) could read the owner's notification bell, sessions, login history, security summary, passkey list and pending email change, change notification preferences and rename the owner. Those no-permission personal routes now refuse scoped tokens with `403 TOKEN_SCOPE`; `/auth/me` identity and browser/unscoped access unchanged.
- Login budget was keyed by the typed identifier, so alternating username/email doubled `LOGIN_RATE_LIMIT_MAX`. A matched account now counts against both keys. Failed Basic/Bearer credential guesses (previously unlimited) pause per address after 30 in 15 minutes; wrong current-password entries pause credential changes per account after 10 in 15 minutes; `POST /auth/verify-email` got the same per-address limit as password reset.
- Verified by: new `wave2-security.test.ts` (5 tests, each failed before its fix), plus `scoped-api-keys`, `notifications`, `totp-recovery-codes`, `two-factor` (23 tests) and eslint on the changed files (0 errors; one pre-existing unused-import warning in `routes/auth.ts`).
- Still open: full suite/CI owed; profile password change still relies on its per-address limiter only.
## 2027-01-01 — public cache: private copies stay private, purge by tag (tasks 121/122)
- A signed-in or post-unlock visitor's public page carried no `Cache-Control` at all, so a shared cache could keep that visitor's copy by heuristic; it now says `private, no-store` (downstream preview/members headers still win).
- `POST /api/v1/tools/cache/purge` accepts `{ tags: [...] }` beside `{ paths: [...] }`, dropping only copies carrying one of those Cache-Tags; neither still clears all.
- Verified by: `public-cache-etag.test.ts` (3/3, new signed-in/post-unlock case failed before with no header), the cache purge case in `core-r8-settings-ops5.test.ts` (tag purge answered 400 before), neighbour route-cache unit tests 25/25, server typecheck clean, eslint 0 errors on the changed files.
- Still open: Cache-Tag on the first render and on 304 (lane 29, not on main yet); the 32 MB page-cache byte cap is fixed in code, not an owner setting; image/gallery blocks carry no width/height yet.

## 2027-01-01 — forms: a hidden field cannot reveal another field (task 130, server side)
- Conditional visibility in `form-service.ts` is now transitive (`visibleFormFields`): a field depending on a hidden field is neither required nor stored, a condition naming a missing field or forming a cycle hides the field, and the controlling value compares as stored (a ticked checkbox/consent is "yes" whether sent as HTML "yes", JSON `true` or "on"; numbers compare by value). Before, a stray value for a hidden field could reveal and require the next field, and a JSON-`true` consent never matched `equals: "yes"`.
- A phone field now needs 7 to 15 digits as well as phone-shaped punctuation: `1-----` and a 16-digit string were accepted before.
- Verified by: new unit `wave2-public-c-forms` 4/4 (all 4 failed before), neighbour `core-r4-public-privacy` unit 4/4. No admin UI, no new dependency, no route or schema change.
- Still open (task 130): private file-upload field and a signed form webhook do not exist yet; the advanced field settings (`helpText`/`step`/`showIf`/`min`/`max`) are still refused by the strict API schema on this base (separate lane-30 commit, not duplicated here); builder UI and axe proof wait for the admin pause to lift.

## 2027-01-01 — visitor stats: a site is not its own referrer (task 131, server side)
- `page_view` now reports `referrerHost: null` for a link from this site itself (`externalReferrerHost` in `page-view.ts`; the `www.` and bare addresses are the same site, a subdomain is another site). Before, moving between a site's own pages listed the site as its top linking site and counted the view under an "other site" source unless the owner had added their own host to Page Counts' ignore list by hand. The payload is unchanged in shape: only `{ path, referrerHost }`, still no IP address, cookie, user agent or query string, and DNT/GPC, bot and prefetch skipping are untouched.
- Docs updated with the new meaning: `docs/extension-api.md`, the hooks page, and the Page Counts README (its ignore list is now for other addresses of yours, e.g. a subdomain).
- Verified by: new unit `wave2-public-c-stats` 2/2 (the self-referrer case failed before), neighbours after a build `page-view-hook` 3/3, `free-plugin-page-counts` 3/3, `forms-and-invites` 4/4, `core-r4-public-privacy` integration passed; eslint 0 errors on the changed code and tests. No admin UI, no new dependency, no route, schema or payload change.
- Still open (task 131): country counting (separate nextwave-public commit, not duplicated here), charts/table UI waits for the admin pause to lift, and a search/social host lookalike such as `google.com.example.org` is still grouped as search by Page Counts' prefix matching.

## 2027-01-01 — wave2 public lane combined (tasks 118/119/129/123-125)
- Redirect CSV dry run now counts regex rules already stored against the 100-rule cap, so a dry run no longer promises creations the real import would refuse with `REGEX_LIMIT` (task 118).
- Canonical host redirect now also moves trailing-dot and explicit default-port spellings (`example.com.`, `example.com:443` on https) to the plain canonical address; non-default ports and the TLS-proxy case are still left alone (task 119).
- SEO guidance cuts the preview title, flags a second h1 and spares decorative pictures (task 129, server/shared only, no admin UI).
- Speed check judges every run, caps peak RSS at 1 GB and refuses a runaway seeder; no budget limit was lowered (tasks 123-125, code side only, no workflow change).
- Verified on the combined branch after a build: unit redirect-regex, canonical-url, seo-guidance-openapi, speed-check, wave2-public-c-forms and wave2-public-c-stats 45/45, integration public-cache-etag 3/3. Full suite and CI still owed before merge.
- Still open: plain-text feed/sitemap/vCard 404 responses in `app.ts` lack `X-Robots-Tag` unlike the themed 404; perf numbers in CI (123-125), forms private upload/webhook (130) and stats charts UI (131) remain.
- Second sweep after the fixes: 433 addresses, 3721 requests, no fault of the server left; `router.param('slug')` now checks theme names for every route (plugins already did), and refusals are warnings in the log.
- Start of the server on a slow Windows computer, 8 seconds alone: a profile shows it is the opening and checking of about 1270 small files by Node and the system, not work of Mayo. The Node compile cache did not help. Only one bundled server file would, which is not done.

## 2027-01-01 — accounts, lost database, update and admin forms with refused input
- Method: a local mail catcher and the real links (invitation, reset, confirm; old, cut, expired, used twice), password change, the whole two-factor flow, redirect loops; a separate MariaDB stopped and started under a running site, and one that accepts connections but stays silent; a site made with the version of 25 December (23 migrations older) opened with this one; every button of the admin pages pressed while the server refuses with a known sentence, which must then be on the screen.
- Fixed: `requirePermission` and `requireAnyPermission` called the sign-in check with a callback that dropped its error, so a request got no answer at all when the database was down. The admin screens now use `failureMessage`.
- Checked and good: after the database is back the site works again without a restart. The update kept posts, pages, users, media, menus, redirects, terms, settings, passwords and sessions.
- Learned: in Express, a middleware called by hand with its own callback must pass the error on: `(err) => { if (err) return next(err); ... }`.
- Learned: a fixed sentence such as "check every item has a label" hides the real reason. Use `failureMessage(res, fallback)`.
- Verified by: `permission-check-error`, `core-r19-content-editor16`, `password-reset`, `two-factor`, the browser flow "when the server refuses a change, the admin shows the reason it gave".
- Still open: a PostgreSQL or MySQL server that keeps the connection but never answers holds public pages until the connection breaks (no time limit on a query by default). Losing a PostgreSQL server was not tried on a real one, only MariaDB. The update was tried with a small site made by a script.
## 2027-01-01 — full-CI red on main: PostgreSQL media drift and a flaky theme test
- Found while running full CI (Windows/macOS/Linux + PostgreSQL/MySQL/MariaDB) for #599. Both failures were pre-existing on `main`, not from #599.
- `media_assets.variants_json` was `NOT NULL` only in the PostgreSQL schema/baseline; SQLite (migration 0001) and MySQL (baseline) ship it nullable. #598's new `wave2-media` test inserts a media row without variants, so it passed on the 4 SQLite PR shards but broke PostgreSQL shard 1/3 — which fail-fast-cancelled the MySQL/MariaDB shards (they were not really failing).
- Fix: new PG migration `0033_media_variants_nullable.sql` (`ALTER TABLE media_assets ALTER COLUMN variants_json DROP NOT NULL`), `pg-schema.ts` drops `.notNull()`, journal + lock updated. No change on SQLite/MySQL.
- `astro-theme-build.test.ts` "too much memory" case expected exactly `THEME_BUILD_MEMORY`; a 24 MB budget can die another way first on a macOS runner. It now accepts `THEME_BUILD_MEMORY|FAILED|TIMEOUT` (the real guarantee: the constrained build is refused and cleaned up); the separate timeout case and the cleanup/running-state checks stay exact.
- Verified: `wave2-media` on local MariaDB (4 pass), `migrations-lock` + `pg-search-index` (9 pass), the theme test on Windows, server typecheck. PostgreSQL itself not run locally (no PostgreSQL/Docker here) — relying on CI.

## 2027-01-01 — wave3 security leftovers (tasks 142/143 partly, local branch, not pushed)
- API-token audit events (`api_token.created/rotated/revoked`) were written but filtered out of `GET /auth/security-events`; the prefix list now includes them (task 143 audit acceptance).
- A Bearer token could be extended through `POST /auth/app-passwords/:id/extend` years past its 365-day cap; the extend service now answers `NOT_FOUND` for the bearer kind (task 143). Kind-crossing on get/rotate/delete is the separate nextwave-security branch, not duplicated here.
- Profile password change checked the current password directly, outside the per-account budget wave2 added (its log entry named this as still open); it now uses `verifyCurrentPassword`, so guesses there and on credential routes share the 10-in-15-minutes budget and answer 429 when spent.
- `mfa_required_roles`: creating an API token, rotating either credential kind and extending an application password now refuse with 403 `MFA_ENROLMENT_REQUIRED` until enrolment, like creating an application password already did (task 143).
- `PUT /users/mfa-policy` had no rank rule: any `users:manage` caller could remove `super-admin` from the required roles. Changing the rule for a role stronger than the caller now answers 403 `PRIVILEGE_ESCALATION` (the `canEditRole` rule); strengthening it for weaker roles still works.
- Five wrong codes against a pending two-factor setup now cancel that setup, counted per account in shared state (was per-address only); a fresh setup needs the current password and resets the count.
- Verified by: new `wave3-security.test.ts` (6 tests, all failed before their fixes, 6/6 after), neighbours wave2-security + scoped-api-keys + mfa-required-roles + two-factor + totp-enable-sessions + core-auth-users-admin + password-change-sessions 40/40, server `tsc` clean, eslint on changed files 0 errors (10 pre-existing warnings). Full suite/CI, cross-DB/OS and browser not run.
- Still open: tasks 142/143 stay partly (service accounts/revoke UI in admin, per-token policy); a scoped `users:manage` token can still perform user-administration writes its scope names, and legacy unscoped application passwords keep full owner permissions by design — both are owner-policy questions, not changed here.

## 2027-01-01 — wave3 content/editor/import lane (tasks 77, 61, 69, 56 + comments)
- Task 77: a Medium export zip now imports its `posts/` HTML stories (profile/bookmarks/claps account pages stay out); a plain folder of HTML pages imports every page. Zip import skipped `.html` before, so a Medium export imported nothing.
- Comments: per-post comments-closed is now refused in `createComment` before anything is stored, so the WP API can no longer bypass it and the core API no longer saves, fires hooks and mails, then deletes. Core comment delete no longer repeats the service's delete/`delete_comment` hook/cache drop (plugins saw the hook twice); the service now also drops the comment-feed cache copies.
- Task 61: the default post category survives prune-unused (preview no longer offers it), bulk delete (per-item refusal) and WP-API term delete, matching single delete/merge.
- Task 69: `PATCH /api/v1/editor-patterns/:id` renames a pattern and/or replaces its blocks, same validation and duplicate-name rule as create. OpenAPI regenerated; its generator now sees tuple error tables (`[403, 'CODE', ...]`), so comments/app-password codes are documented.
- Task 56: saved content-list views, server side only — `GET/POST/PATCH/DELETE /api/v1/content-views`, per user and post type, only filter keys/values the list accepts, invisible to other users. Route reserved against plugin slugs; OpenAPI, access matrix (also gains pattern PATCH) and REST docs updated. Admin UI for views/patterns still to come.
- Verified by: new `wave3-content-import` unit 2/2 and `wave3-content` integration 5/5 (each case failed before its fix), neighbours `core-r3-content-editor`, `core-content2-batch`, `core-r14-content-editor11`, `pre-comment-approved`, `openapi-drift`, `plugin-reserved-slugs` and regenerated `access-matrix` 2/2; server typecheck clean; eslint 0 errors on changed files (17 pre-existing warnings elsewhere in those files). No new dependency, no migration, no workflow change, no admin UI.
- Still open: full suite/CI owed before merge; `comments-visibility` page-cache case fails the same way on clean main `4717d7d6` locally (needs a built `dist` to judge); task 56 bulk-job-over-50 is in the unmerged nextwave-content branch, not duplicated here; task 76 WP media import/resumable and task 58 server-side `require_alt_text` (owner decision) remain.

## 2027-01-01 — wave-3 media/storage/embed/notifications leftovers (tasks 63, 65, 72/73, 74, 79/80, partly)
- Local storage: a symlink/junction inside uploads (folder or file, broken links included) can no longer carry a clean key outside the uploads root on put/get/delete; the uploads root itself may still be a link to another disk (task 74).
- Embeds: YouTube links keep a bounded start time (`t=90`, `t=1m30s`, `start=45` → `?start=`), and `m.youtube.com`/`music.youtube.com` watch links embed like the main host; the oEmbed lookup still names the plain watch address (tasks 72/73).
- Notifications: one digest email carries at most the oldest 50 waiting updates; the rest stay in `digest` for the next run instead of one enormous email (tasks 79/80).
- Media folders: moving a folder counts the height of everything inside it against the 8-level depth limit (task 65).
- Media trash: `POST /media/empty-trash` pages through the whole trash in batches of 100 instead of stopping at the first 100; in-use files are tried once and stepped over, `truncated` only at the 100-batch safety bound (task 63).
- Verified by: `tests/integration/wave3-media.test.ts` (5 tests, each failed before its fix) plus neighbours wave2-media, object-storage, owner-settings, notifications, media-folders, core-r20-content-editor17 — 48/48 in the combined targeted run; server `tsc` clean, eslint 0 errors on changed files. Not verified: full suite/CI, cross-DB/OS (Windows junction path untested), live S3/Blob. `media-trash.test.ts` has one pre-existing failure in this unbuilt worktree (purged file URL answers 503, not 404), reproduced identically on clean main 4717d7d6.
- Still open in this lane: private media visibility/serving, direct-to-S3 upload routes + byte verification (task 75), upload queue/quota settings UI (admin paused), oEmbed depth beyond start times, digest retry after a failed send.
## 2027-01-01 — wave-3 plugin/API/models/webhooks leftovers (tasks 137/140/141/145/150/151)
- Models (150/151): `GET /models/:model/:id?include=related` named every model pointing at the record, leaking private-model and draft record ids to anonymous callers of a public record. `hasMany` now applies the same limits as reading those records: unreadable models are not named, private belongsTo fields stay hidden, publishable models contribute only published records to readers without update permission. Site-internal calls unchanged.
- Webhooks (140/145): the delivery log silently answered an empty list for an unknown `?event=` filter; it now refuses with 422 details like the webhook list, so a typo cannot look like "no deliveries yet".
- Models (141): `GET /schema/models/:slug` answers a strong ETag with 304 revalidation; definition PUT/DELETE refuse a stale `If-Match` with 412 and write nothing. Batch update/delete operations accept a per-operation `ifMatch` with the same 412-per-operation answer. OpenAPI regenerated (412 on the definition writes); no permission or route change.
- Plugins (137): `plugin:certify` warns when a declared api-route permission or admin menu/page capability is not a core permission or the plugin's own capability (the widget check from task 155, extended). Warning only: another plugin may provide it.
- Verified: each slice fail-first, then `wave3-api` integration 4/4 and `wave3-api-certify` unit 2/2 pass; neighbours model-api-hardening, model-owner-only, webhooks (15), openapi-drift, reference-docs, core-r9-plugin-api6 pass; eslint on changed files 0 errors, server `tsc` clean. Not verified: full suite, cross-DB/OS, CI, and `model-computed-publish`'s public-page case in this unbuilt worktree (needs `dist`, unrelated to these changes). Still open in this lane: task 139 quota number (owner question), 135 plugin migrations/secrets design, 142/143 scoped tokens, 144 adapter/CORS/WP-matrix leftovers, 148/149/150 bigger items (middleware-order snapshot, repeater/per-field access beyond private fields).

## 2027-01-01 — wave3 ops leftovers: backup dates, job retry, cron heartbeat, hosting checks (tasks 14-16/161/163-165, partly)
- Doctor and Site Health warn when the last backup date cannot be read or is dated more than a day in the future, instead of "Infinity days old" or a false "recent backup exists" (164).
- An impossible backup filename stamp (month 13, Feb 29 in a plain year) no longer rolls into a later real date; the file time is used, so a damaged name cannot sort as the newest backup (165).
- `setJobRetryPolicy` refuses a job type the queue itself would refuse, and `jobBackoffMs` gives a real wait for a damaged attempt count instead of NaN/0 (161).
- A cron/worker heartbeat stamped more than five minutes in the future reads stale with no age, and `mayo cron:status` says to check the server clock, instead of reading fresh until that date (163).
- Hosting checks judge the trimmed backup-bucket and sender values the server actually uses, so stray spaces no longer hide the public media bucket or the example sender address (14-16).
- Verified by: five new `wave3-ops-*` unit files (11 tests, each slice failed before its fix) plus neighbours site-health, wave2-ops-checks, diagnostics, backup-gfs-clone, backup-verify, core-r13-settings-ops10, core-release-ops, core-r11-settings-ops8, cron-endpoint and hosting-checks; server `tsc` clean, eslint 0 errors on changed files (2 pre-existing warnings in backup-service). Full suite, CI, cross-DB/OS and live hosting not run.
- Still open: tasks 14-16 live hosting runs and 161/163-165 remainders stay partly; SBOM tiptap pin mismatch is gone on main (all tiptap packages 3.35.0, extension-table back to `^3.35.0`), no dependency change made.

## 2027-01-01 — wave3 public lane (tasks 118/119/121/122/130/131)
- Plain-text feed, comments-feed, author vCard, sitemap XML/gzip/TXT, markdown, WebFinger and legacy-editor 404 answers now carry the same `X-Robots-Tag` as their 200 answers (118/119).
- First-render (MISS) and 304 public-page answers now carry `Cache-Tag` purge tags like HITs; signed-in/post-unlock answers remain `private, no-store` with no tag (121/122).
- Forms gained a private file-upload field (130, server side): bounded multipart, extension allowlist plus content-signature check, stored in the private file store outside `/uploads`, downloadable only with `forms:manage` as an attachment with `nosniff` and `private, no-store`; no public URL.
- Page Counts search grouping no longer counts lookalike hosts such as `google.com.example.org` or `bing.evil.com` as search; real country search addresses and true subdomains still count, payload unchanged with no IP/cookie (131).
- Verified on the combined branch after a build: 7 targeted test files, 22/22 pass; each slice also reported fail-first tests. Full suite, CI and cross-database/OS proof still owed before merge.
- Still open: JSON/plain-text 400 header cases, cache byte cap as an owner setting, image width/height, forms theme/admin file-field UI and per-form signed webhook, stats social-host lookalikes, country counting and charts UI (admin paused).

## 2027-01-01 — wave3 review blockers: form uploads and privacy, database suite
- Privacy erasure and the form-submission retention purge deleted only the submission rows; a stored private upload (task 130) survived both. Both now collect each submission's own generated file names before deleting and remove the files after the delete commits; a typed value naming another submission's file is never treated as a file name. Erasure also deletes the person's saved content-list views.
- Content-views POST/PATCH answered every fault with its raw message; saved-view validation now throws a typed error the route may show, and any other fault goes to the error handler. The editor-patterns routes still use the older pattern (pre-existing, not changed here).
- Database suite: `media_assets.variants_json` is NOT NULL on PostgreSQL only, and the wave2/wave3 media tests inserted rows without it. They passed on SQLite/MySQL and failed both PostgreSQL shards once the backup-service change switched the database suite on for this branch; the rows now carry `variantsJson`.
- Verified locally with real servers: PostgreSQL 16 and MySQL 8.0 — wave2+wave3 integration files (13 files, 66 tests) pass on MySQL; wave3 integration plus privacy/comments/media-trash/notifications/webhooks/forms neighbours pass on PostgreSQL; the media test fails on PostgreSQL without the `variantsJson` fix and passes with it. New privacy tests failed before the fix. Lint 0 errors, typecheck 0 errors. Not verified: the full database shards or CI; the one MySQL shard failure in CI was not reproduced locally (wave2+wave3 files pass on MySQL 8.0), so it may have been a timeout or the cancelled run.

## 2027-01-01 — open PR #601 review blocker: theme-build memory classification test
- The loose macOS integration assertion in #601 left `THEME_BUILD_MEMORY` with no deterministic test. The build-exit classification is now a pure exported function (`classifyThemeBuildExit`) used by `runBuild`, and it also recognises V8 zone-OOM aborts (`SIGABRT`/`SIGTRAP`, "Fatal process out of memory") that the old heap-only pattern missed.
- Verified: new `theme-build-exit` unit test failed before the fix (8/8, function missing) and passes after, with `theme-build-env` neighbour (10/10 total). Full suite/CI still owed on the PR.
- CI note: the first full-ci run on this head passed 28 checks; `install (macos-latest)` was cancelled while queued and `pr-gate` failed on that alone, so CI is re-triggered with this line.
- CI note: that re-triggered run was itself cancelled wholesale (28 cancelled, no test failure), so CI is triggered once more; merge waits for a clean green run on the final head.

## 2027-01-01 — wave1 AG1-AG8 combined onto main (#599) for push
- Cherry-picked the eight wave1 lanes (uploads scan, plugin/AI isolation, editor draft/picture insert, admin shell routing, public canonical/404, CI docs + quarantine checker, schema parity, release script/checklist) onto `45ad2e2d2`. The two workflow-only commits (weekly Docker smoke + CI quarantine step; release attestation/pre-release handling) are not in this branch and land separately as a workflow-file change; `docs/ci.md`, the release checklist and `ci-workflow.test.ts` say so instead of claiming them.
- Schema-parity PostgreSQL migration renumbered `0033_schema_parity` to `0034_schema_parity` (0033 is the media variants migration on main); journal idx 34 and lock key updated, file content and hash unchanged. SQLite 0043 and MySQL 0029 did not collide. With the media variants fix on main, the schema-parity known-drift exception and the db:switch/logical-backup `'{}'` fill for NULL `variants_json`/`config_json` are removed; NULL now copies as NULL on every engine.
- Verified: build passes; server and admin `tsc --noEmit` clean; eslint on changed source files 0 errors (8 pre-existing warnings); 15 changed unit files 197/197 pass; canonical-host + wave1 public integration 8/8 pass after build; logical-backup integration 1/1 pass; `npm run ci:quarantine` ok (0 quarantined). Not verified: full suite, CI, PostgreSQL/MySQL migration runs on real servers (db-switch integration skipped without database servers), browser/device checks.

## 2027-01-01 — plugin-dev leftovers (tasks 136/137/139/155, partly)
- Plugins (139/137): `plugin:check` passed a manifest declaring `jobs` without the `schedules` permission, so the consent screen listed jobs that could never queue (`schedules.at`/`cancel` need the permission) or handle; it now errors like models/content/api-routes declarations, and `plugin:certify` is therefore not-ready for such a package. No shipped free plugin declares jobs. The pending-job quota number was not touched (owner decision: spec 100 vs code value).
- Plugins (137): `plugin:check` warns when an admin menu child opens a model/taxonomy the manifest does not declare in `models`/`content.taxonomies` (the link would open a screen that does not exist). Menu page references were already schema-refused, verified not redone.
- Plugins (136/139/155): `plugin:types` now also generates `<Plugin>Job` and `<Plugin>DashboardWidget` union types from the declared names; `ctx.schedules.at` typing notes the declared-names rule. Dashboard-widget permission gating and the certify unknown-widget-permission warning were verified in existing tests, not redone.
- Verified: new `plugin-dev-136-137-139-155` unit 4/4 (3 failed before the fix, 1 already passed), neighbours package-check, core-r9-plugin-api6, core-r7-plugin-api4, plugin-ctx-drift, wave3-api-certify — 37/37 in the combined targeted run; server `tsc` clean, eslint 0 errors on changed files. Not verified: full suite, CI, cross-DB/OS, install/activate/deactivate/uninstall cycle and a11y/release-workflow gates (137 remainders), generated ctx `.d.ts` build step (136 remainder).

## 2027-01-01 — AG17 media core leftovers (tasks 63/64, partly, local branch)
- Usage/safe-delete (63): a file address copied in upper case now counts as use (per-asset scan lowered both sides like the index rebuild already did), and post excerpts, earlier versions and approved/waiting comments are scanned in both the per-asset lookup and the full index rebuild, so trash/purge answer 409 instead of breaking them. Comment/revision uses are reported under the post (kind `post`, label suffix), since a new usage kind needs a schema change.
- Duplicate detection (63): the duplicate filter counts copies across the whole library/trash, not only inside the current folder/search filter; trashed copies now point `duplicateOf` at the trashed original. Bulk trash/restore count a repeated id once, crop/transform are owner-scoped like edit/replace, and usage of a trashed file is hidden from readers who cannot see the trash.
- Quota (64): stats add `trashedBytes` and `remainingBytes` is net of trashed bytes, matching the upload check; the 413 quota refusal carries `remainingBytes` and `incomingBytes` for upload-queue retry/cancel decisions; a damaged `media_quota_mb` value no longer parses as a cap, and damaged `variants_json` no longer crashes stats/duplicate lists.
- Verified by: new `tests/integration/ag17-media.test.ts` (7 tests, all failed before), neighbours wave2-media + wave3-media + media-library-v2 + media-editing pass (32/33 with media-trash; its one failure — purged file address answers 503 not 404 in an unbuilt worktree — is the pre-existing failure recorded in the wave3 entry above), server `tsc` clean, eslint 0 errors on changed files. Not verified: full suite/CI, cross-DB/OS (lower() LIKE on PostgreSQL/MySQL), admin upload-queue progress/retry/cancel UI (admin paused, out of this lane).

## 2027-01-01 — S3 storage leftovers (tasks 74/75, storage lane only)
- Header-signed S3 requests, presigned links and public links now spell an object key the same way (decode-once, then SigV4 encoding): a presigned link to an imported percent-encoded key, or a key with `!'()*`, previously named a different object than the upload wrote (74).
- A bucket spelled with slashes/spaces, an empty region, or an endpoint/public address carrying a password, query or fragment is refused plainly instead of signing addresses that climb out of the bucket/prefix; `MEDIA_BASE_URL` with a query/fragment still appends the key to its path (74).
- S3 retry honours `Retry-After` (capped at 5s) and cancels the failed response body so its connection is freed (74).
- `media:migrate` copies variant files whose frozen addresses are percent-encoded and variants of top-level files; a variant address decoding to a climb out of the asset folder is refused and counted failed, never copied (74).
- Direct-upload checking foundation (75): every storage answers `headObject`, and `getObjectRange` returns a bounded byte range (signed on S3) so a direct upload's real type can be sniffed from its first bytes; `presignPut` refuses a content type that cannot travel in a signed header. No mint/complete route, admin UI, CSP or visibility change in this lane.
- Verified: new `s3-storage-hardening` unit tests fail-first (9/9), then 9/9 pass; neighbours object-storage, s3-presign, vercel-blob-storage, media-lane-c and s3-media-urls 21/21 pass; server `tsc` clean, eslint on changed files 0 errors. Not verified: live S3/R2/MinIO/Blob (owner-gated, no credentials used), browser direct PUT + bucket CORS, full suite/CI.
- Still open: private visibility + authorised serving route, direct-upload mint/complete routes + admin flow + CSP `connect-src`, bucket-private/CORS owner setup, and the live-bucket check.

## 2027-01-01 — scheduling/workflow reliability (tasks 60/70/71)
- Catch-up no longer starves: a tick pages past due posts waiting out a retry backoff (or needing attention) while filling its 100-post batch, scanning at most 5000 due posts. Before, 100 blocked oldest posts filled every batch and newer due posts never published.
- A due post whose author account is inactive is now checked before any status flip, so it is never published even briefly; the failure state and retry backoff are recorded as before.
- Review comments, assignment writes (including the due-reminder stamp) and scheduled-change writes now go through the existing per-post queue in content-lifecycle: 12 simultaneous review comments previously kept only 1. The scheduler clears a scheduled change only if it is still the plan it applied, so a replacement planned mid-apply is not wiped.
- Preview revoke/issue are serialised per post: two simultaneous revokes previously both wrote epoch+1.
- Verified fail-first, then targeted: schedule-reliability 8/8, content-lifecycle 17/17, draft-preview 2/2, scheduled-publish-side-effects 1/1, scheduler-job-chain 4/4, scheduler-registry 6/6, scheduler-cron 6/6, admin-editorial-ui 10/10, site-date 10/10; typecheck 0 errors; eslint on changed files 0 errors (1 pre-existing unused-import warning in scheduler.ts). Not verified: full suite, CI, cross-DB/OS, browser walk of the editorial/schedule/expiry UI (tasks 60/70/71 stay partly for that).

## 2027-01-01 — webhooks leftovers (tasks 145/146, partly)
- More events (145): 11 core hooks that already fired now reach webhooks — `created_term`, `delete_term`, `transition_comment_status`, `delete_comment`, `edit_comment`, `profile_update`, `set_user_role`, `delete_user`, `password_reset`, `delete_attachment`, `updated_option` (keys only). Deliberately not bridged: `privacy_erase` (email), `page_view` (volume), `wp_login_failed`, `job_failed` (self re-trigger), `before_delete_post` (awaited pre-delete). The bridge list is now derived from `SUPPORTED_WEBHOOK_EVENTS` so a subscribable event can never silently not fire; admin labels added for the new events (delivery-log UI itself stays admin-paused).
- Registry (146): an entry with data fields for each new event; a unit test pins registry = supported events exactly once. Registry version stays 1 (additive only, no existing shape changed).
- Replay (145): a redelivered copy now carries a fresh payload `timestamp` as well as a fresh delivery `id`, so it does not look like a captured old delivery.
- Secret rotation/creation (145/146): creation now refuses a provided secret under 8 characters in the service, like rotation already did (route already required it; direct service callers did not). Dual-signature 24h window unchanged; a second rotation inside the window replaces the previous secret (one previous slot in the schema).
- Auto-disable verified against the owner decision, no change: `webhook_auto_disable_after` default 10, options 5/10/20/0=never, admin notice plus audit entry on disable.
- Removed a dead duplicate `GET /api/v1/webhooks/:id` route registration; fixed the REST docs line that said a test delivery works while turned off (it answers 409 `WEBHOOK_DISABLED`, as tested).
- Verified: new `webhook-events-registry` unit file 5 tests (4 failed before the fix; registry-coverage passed), integration `webhooks` 15/15, unit neighbours webhook-retry-policy/webhook-verify-snippet/admin-maintenance-webhook-labels pass, eslint 0 on changed files. Not verified: full suite, CI, cross-DB/OS, live receiver.
- Still open: delivery-log/admin UI leftovers (admin paused), tasks 145/146 stay partly.

## 2027-01-01 — AG13 import leftovers (tasks 76/77, local only)
- Visibility never widens outside Ghost either: a CSV/JSON `visibility` column and Markdown frontmatter `visibility` now map like Ghost (only explicit `public` stays public; members/paid/unknown arrive members-only). JSON rows read WordPress REST `{rendered}` title/content/excerpt, numeric tag ids are dropped instead of becoming terms named "3", term objects name their term, and a non-object row is reported instead of silently dropped. Spreadsheet CSV: `sep=` line, tab-delimited `.tsv`, and UTF-16 uploads/zip entries are read.
- Several files at once: a zip among loose files is opened wherever it stands (before, only a first-file zip was read and the rest were dropped in silence, or a later zip was read as text). The admin card can pick `.html`/`.htm`/`.tsv` and names Medium. A Medium export zip (known by its story markup) imports only `posts/` — account JSON/CSV stay out too, not just account HTML.
- Markdown folder zip: entries keep their path, so `my-trip/index.md` is named by its folder and `_drafts/` stays draft whatever the frontmatter says; TOML (`+++`) frontmatter, the Jekyll/Hugo `published:` flag and quoted list items are read; a post pointing at picture files beside the text is named in the report instead of losing the picture in silence.
- Ghost internal tags (`#...`) no longer become public terms; an Atom entry's address comes from its alternate link, not a leading `rel="self"` feed link.
- WordPress media resume: a copied picture is remembered (`wxr_picture:<hash of address>` -> media id, like the post fingerprints), so re-running the same WXR neither fetches nor duplicates pictures already in the library (orphan attachments included); a trashed/purged copy is copied again, and a failed picture is not remembered, so the next run retries it.
- Verified: new `ag13-import` unit 9/9 (all 9 failed before), neighbours generic-import/wave3-content-import/admin-generic-import-card/import-markdown unit, `generic-import` integration 5/5, `wp-import-content` orphan-attachment case with the re-run assertions; server + admin `tsc` clean, eslint 0 on changed files. Not verified: full suite/CI, PostgreSQL/MySQL, Windows/macOS, a real Medium/Ghost export file, browser walk of the card.
- Still open in this lane: CSV into a model has no resume/dedupe (a re-run duplicates records; over 1000 rows is truncated with a message), pictures that failed inside a post that already imported are not retried into that post's text on a re-run (the attachment copy itself is retried), relative links between Markdown files in a folder are not rewritten, and picture files in a Markdown zip are reported, not imported into the media library.

## 2027-01-01 — white-label and client limits leftovers (tasks 170/171)
- GET /api/v1/settings now returns `hiddenAdminMenus` (every reader, the admin menu needs it) and `layoutLockedRoles` (settings managers only); before, hidden menus never hid, the settings form showed blank, and a full save wiped both lists.
- `widgets` is a hideable menu, so every system menu except Settings and My account can be hidden; the super-admin still sees everything.
- Invite, password-reset and imported-user mail now signs with the white-label brand (then site title), and an empty site name in mail falls back instead of a blank brand.
- Layout lock: marks and any other node field count as layout, so a locked role cannot restyle through them; layout-locked roles also cannot save Theme Builder templates.
- Verified: new unit file failed 3/4 before, passes 4/4 after; targeted unit files 22/22; branding integration 6/7 (public HTML 503, no dist build in this worktree); lint 0 errors on changed files, server typecheck pass. Full suite/CI not run.
- Still open: layout lock on the wp-json content update path and revision restore; two sign-up/verification mails in the auth routes still use the site title only.

## 2027-01-01 — redirects v2 leftovers (task 118)
- Loop checks follow the whole stored chain, however long, so a loop that only closes after many hops is refused instead of waved through at the old 25-hop cap; a chain still going at the bound is refused plainly. Target flattening likewise walks the full exact chain in one hop.
- A slug change no longer auto-creates a redirect into a regex loop, and inbound redirects pointing at the old slug (trailing slash and query included) move with it, query kept.
- CSV export is oldest first so regex priority survives a round trip, and a newly created (or newly regex) rule joins the back of the regex queue even within one millisecond, after an import, or under clock skew. CSV import accepts API field names as the header, refuses an unterminated quoted cell, and keeps a quote inside an unquoted cell as a literal.
- 404 log lines a regex rule now covers come off the missing list, and regex group syntax the scanner cannot count safely (lookarounds, named groups, inline flags) is refused with a plain message; `(?:…)` stays allowed.
- Verified on the combined branch: new `redirect-v2-leftovers` unit 11/11, typecheck 0 errors, build passes. Not verified: full suite, CI, cross-DB/OS.

## 2027-01-01 — perf/cache leftovers (tasks 121/122)
- A full purge frees the route cache's byte budget as well as its entries, tag purges count as invalidated in the stats, and a page that grows past the byte cap drops its stale stored copy instead of serving it until expiry.
- Locale copies (`/gu/post/hello`) carry the canonical purge tags as well as their own path tag, so a purge by post tag also clears every translated copy from a shared cache.
- Public text documents state `s-maxage` alongside `max-age` and clamp a junk lifetime instead of emitting it; the API ETag middleware honours `no-store` whatever its letter case.
- `If-Match` comparison is strong: a weak validator never passes a write guard. `etagOf` survives a value JSON cannot represent.
- Verified on the combined branch: new `ag22-perf-cache` unit 8/8, typecheck 0 errors, build passes. Not verified: full suite, CI, cross-DB/OS, a real shared cache/CDN.
## 2027-01-01 — jobs lane leftovers (tasks 160/161/163/164)
- 160: a registered per-queue concurrency cap is now checked at claim time in every drain (a mixed drain skips a queue already at its cap instead of running past it); equal priority/run-time claims order by enqueue time, then id.
- 161: the failed-job inspector also redacts code/key-style names (signingKey, mfaCode, totp, recoveryCode, verification_code, magicLink, sentryDsn), provider key shapes (Stripe/webhook/GitLab/npm/SendGrid/Shopify/DigitalOcean/PyPI) and code/otp/pin URL query values, while statusCode/countryCode stay visible; two dead jobs of one type in the same moment send one notice, and a failed notice hands its throttle reservation back.
- 163: `/metrics` gains bounded `mayo_jobs_by_queue{queue,status}` (busiest 20 queues, rest folded into `other`), `mayo_jobs_stuck_running` and `mayo_jobs_oldest_running_seconds`; no app.ts/api.ts change was needed.
- 164: diagnostics scrubbing covers pin/mfa/totp names and phrases ("pin is 1234", "verification code 998877"), provider key shapes, any Authorization scheme, code/otp/pin query values and a cut-off private-key block with no END line; bundle setting names with AUTH/OTP/PIN/SEED are marked secret.
- Verified: new fail-first unit file 6/6 (5 failed before the fix, FIFO was a passing guard), 8 targeted unit files 34/34, jobs-v2 integration 10/10, background-jobs + jobs-exactly-once 16/16, eslint on changed files 0, server typecheck 0. Not verified: full suite, CI, PostgreSQL/MySQL (claim-cap count is exact in one process, best-effort across servers), admin monitoring UI.
## 2027-01-01 — routing leftovers: conflict report coverage, developer routes v2 (tasks 147/148, partly, local branch)
- Route table (147): `shadowedBy` was same-shape only, so a broader earlier pattern (`/pages/:slug` over `/pages/about`, `/docs/*splat`, `/items{/:id}`, a core `/:slug.md` or archive feed) never flagged the routes it makes unreachable, and `routes:list --conflicts` exited 0 over them. New `patternCovers`/`patternsOverlap` in `developer-patterns.ts` model literals, params, mixed segments (`:slug.md`), inline constraints, optional groups and wildcards; constrained/suffixed params no longer overlap addresses they cannot match. No-code and plugin routes are listed in serving order (literal-before-param / fewer-params-first), not saved/claimed order, so the report matches the routers.
- Developer `where` patterns now travel with the loaded route patterns: a numeric-only developer route no longer shadows or blocks a slug no-code route or plugin page it falls through on, and still blocks the numeric addresses. Plugin claim, no-code save and developer load all refuse a pattern covering a plugin page (broader included), not only the same shape.
- Developer routes v2 (148): one-letter `group` (`/x`) loads; `role:` with no role and a duplicate `:param` are startup errors; a `validate` spec is checked at load (unknown type/field refuses startup instead of a 422 per request), a throwing or malformed `safeParse` answers 422, and `number`/`number[]` no longer coerce `null`/`""`/`true`/`"0x10"`; an absent optional param is not a `where` mismatch; a `cache` route that falls through or throws no longer leaves its public `Cache-Control` on the theme/404/error answer.
- Verified fail-first, then targeted: `route-table` unit 14/14, `site-routes-v2` 19/19, neighbours `cli-v2` (routes:list) 20/20, `route-resolver` 4/4, `no-code-routes-plugins` + `site-routes` + `core-r20-plugin-api16` pass; server `tsc` clean, eslint 0 errors on changed files. Not verified: full suite/CI, cross-DB/OS; `no-code-routes` (6) and `plugin-pages` (2) theme-render cases fail the same way on the unmodified base in this worktree (no built `dist`), so they are not judged here.
- Still open in 147/148: theme archive paths (`/category/:slug`, `/tag/:slug`, `/author/:slug`) can still be overridden by developer/no-code routes (the exact core pages `/login`, `/register`, `/account`, `/search`, `/__preview` are reserved); plugin pages are still absent from the CLI table (running-server API only, as documented); tasks stay partly.
## 2027-01-01 — forms: field settings in the API + per-form signed webhook (task 130, server side, local branch)
- The advanced field settings the submission service already honoured (`helpText`/`step`/`showIf`/`min`/`max`) are now accepted by the strict form API schema, with the meaningless shapes refused by name: min/max off a number field or min above max, a condition on a missing/own/cyclic field, or a value the controlling field can never hold.
- A form can have its own webhook (`GET`/`PUT`/`DELETE /api/v1/forms/:id/webhook`, `forms:manage` only; address/secret never on public or author form reads). Config is private `site_settings` state (no schema change), the secret is write-only (generated one shown once, sealed when `MAYO_SECRET_KEY` is set, re-sealed by `secrets:rotate`), the address passes the site-wide webhook SSRF checks, and each real submission queues a `form:webhook-deliver` job (ids only in the job; answers and secret re-read at delivery, so removing the webhook or erasing the submission stops a retry). Delivery is signed like other Mayo webhooks and retried on the same schedule; unlike the site-wide `form_submitted` event (ids only), this owner-chosen endpoint receives the answers, with uploaded files named only. Spam queues nothing; deleting the form deletes the config.
- Private file uploads from wave3 re-verified, not redone (7/7 with a workspace TMPDIR; the sandbox /tmp makes the private store refuse, on unmodified main too).
- Verified locally: new `ag23-forms-webhook` unit 7/7 (failed before: no module/schema keys), neighbours wave2-public-c-forms 4/4, core-r4-public-privacy unit 4/4, wave3 form-file 7/7. OpenAPI regenerated. Full suite, CI, cross-database/OS and a real receiver not run.
- Still open (task 130): builder/admin UI for field settings, file fields and the webhook, plus axe proof, wait for the admin pause to lift; no delivery log/redeliver UI for form webhooks (the job queue is the record).

## 2027-01-01 — SEO guidance preview leftovers (task 129, shared/server side, local branch)
- The guidance preview now shows the canonical address when one is set (same-site path joined to the site address; a junk canonical is dropped exactly as the server drops it, so the preview never promises an address the head will not carry).
- Passing the per-page robots setting adds an indexing check in plain words: noindex says the page will not appear in search results, nofollow-only is flagged as rarely needed, Normal is ok. Callers that do not pass it keep the old check list.
- A nested page address (`guides/growing-tomatoes`) is no longer flagged as unusual; spaces, underscores, empty segments and a leading hyphen still are. The description is measured as search results show it (one line, spaces collapsed), like the title already was.
- Verified locally: `seo-guidance-openapi` unit 13/13 (the 4 new cases failed before). No score added, by design.
- Still open (task 129): wiring the editor panel to pass canonical/robots (admin UI, paused) — the shared guidance is ready for it.

## 2027-01-01 — visitor stats: social lookalikes and country from the host header (task 131, server side, local branch)
- Page Counts social grouping no longer uses prefix matching: a social site must be the registered domain or a true subdomain (port/trailing dot handled), Pinterest country addresses match by brand like search engines, and `youtu.be` counts as social. Lookalikes such as `facebook.com.evil.com`, `pinterest.evil.com` and `x.com.evil.com` are another site.
- Country counting: `page_view` now carries `country`, a two-letter code only when the host/CDN in front of Mayo sends one (`CF-IPCountry`, `X-Vercel-IP-Country`, `CloudFront-Viewer-Country`; unknown `XX`/Tor `T1`/junk give null). Mayo never works it out from the visitor's address; still no IP, cookie, user agent or query string, and DNT/GPC/bot/prefetch skipping is untouched. Page Counts (1.2.0) counts `kind: country` (capped, model options updated), serves `GET /countries` to settings managers and includes countries in the CSV export. Note: the same country design existed unmerged on the old nextwave-public branch; this is it re-done on current main, so that commit should be dropped when combining.
- Verified locally after a build: new `ag23-stats` unit 4/4 (failed before), wave2/wave3 stats units 4/4, integration page-view-hook + free-plugin-page-counts 6/6 (country header asserted end to end).
- Still open (task 131): charts/table UI for countries and sources waits for the admin pause to lift (the report routes and CSV are ready); a site with no CDN header counts no country, by design.

## 2027-01-01 — jobs claim order: same-millisecond enqueues keep FIFO order (task 160, partly)
- Combining the next-work lanes onto current main and re-running the targeted jobs tests showed the equal-priority/run-time FIFO case claiming out of order: jobs enqueued in the same millisecond share `createdAt`, and the final tie-break was the random job id. `enqueueJob` now stamps `createdAt`/`updatedAt` with a strictly increasing per-process timestamp (taken after the retry-settings read, next to the insert); `runAt` keeps the real clock time, so no job is delayed. Cross-server order stays best-effort, like the per-queue claim cap.
- Verified: `jobs-160-164-leftovers` unit 6/6 after the fix (5/6, FIFO case out of order, before it on the combined branch). Full suite/CI still owed on the combined PR.

## 2027-01-01 — content lists leftovers (tasks 54/56, partly)
- Admin content list now uses the saved-views API that already existed: save the current list as a named view, apply it, delete it (writers only, per post type). Visibility, sticky and created-date filters joined status/search/sort in the list, its address and saved views; bad or backwards values are dropped before they reach the API. Rows gained a Duplicate button (create permission, never in the trash), and empty-trash now names how many items were kept.
- List contract (54): the content list accepts the `perPage` alias and case-insensitive `order`, and caps `search` at 200 characters, like the shared list-query lists. `POST /content/:postType/empty-trash` answers per-item `results` beside `deleted`/`skipped` and clears lifecycle/expiry/schedule-failure state like bulk and single delete (it previously left that working state behind).
- Bulk/duplicate consistency (56): bulk author and term actions refuse trashed items per item like the other bulk actions; a bulk duplicate keeps comments closed like the single duplicate; the single duplicate refuses a trashed item with 409 `POST_IN_TRASH` like bulk duplicate; a saved view with a backwards date range is refused instead of saving a query the list route rejects.
- Verified fail-first (11 new tests failed before, pass after): `content-list-pages` unit 20, `admin-list-contract` unit 5, `content-list-v2` integration 15; neighbours `content-bulk`, `admin-list-contract` integration and `wave3-content` 13/13. Admin and server `tsc --noEmit` clean; eslint on changed files 0 errors (2 pre-existing warnings in content-dynamic). Not verified: browser walk of the new filter/saved-view controls, full suite, CI, cross-DB/OS.
- Still open in this lane: bulk actions stay synchronous (200-id cap, no background job), author/term/locale filter controls in the admin list, saved-view rename in the UI (API supports it), and the remaining task 54/56 acceptance beyond these leftovers.

## 2027-01-01 — blocks lane: one registry, editor a11y, free-theme block styles (tasks 59/58/67, partly)
- The block registry now defines every block the editor and validator already knew — contents list, details, before/after, video, audio and footnote were missing from it — with their attribute kinds and length caps, and inserter entries for the numbered list, divider and code block. The validator's allowed types and the editor slash menu/inserter are derived from the registry instead of separate hand-kept lists, so a block can no longer exist in one list and not the others (59).
- List View names the newer blocks in plain words (contents list, show more, before/after, video/audio file, embed) instead of a bare "Block"; heading-order notices also cover a first heading deeper than Heading 2 and headings nested inside details/quote blocks; inserter search matches every typed word in any order ("after before" finds before/after) (58). The `require_alt_text` server-side policy was not touched: that owner decision is still open.
- Video/audio blocks render a `mayo-media` figure that no free theme styled, and the mac theme had no footnote styles; both are now styled in the shared free-theme kit (copies synced) and in mac, with focus-visible outlines on the players (67).
- Verified: new `block-registry-contract` unit test failed first (6 of 8), then passes with editor-a11y (21/21); neighbours block-validator, core-r4-editor-media2, free-themes (244) and table-block pass (267/267). Not verified: full suite, CI, browser/axe walk of the editor, visual check of every free theme.
- Still open: tasks 59/58/67 stay partly — axe per block, 500-block latency measurement, require_alt_text server-side owner decision, and a visual pass over all free themes with every block.
## 2027-01-01 — blocked lane AG11: reusable patterns/widgets (69), missing-alt list (66)
- Patterns: rename/delete had an API but no screen, so at the 50-pattern cap the editor's "delete one first" was a dead end; the Widgets screen now lists saved patterns with rename/delete (hidden when the user may not read patterns). The stored patterns row is re-validated on read (block validator, duplicate id/name, cap), and pattern refusals are a typed `PatternValidationError` so the routes no longer show raw server-fault messages (the leftover noted in the wave3 review entry above).
- Widgets: a links widget with no links is refused on save; reading the stored row now salvages per widget instead of emptying both areas when one stored widget is broken (the next admin save would have deleted the good ones). The links editor can remove a link and stops at the server's 50-link cap.
- Missing-alt list: image/gallery/before-after pictures with no usable address render nothing, but were listed and could block publishing under "require alt text"; the list now mirrors the renderer's safe-URL rule and only names pictures that render. The `require_alt_text` server-side policy (owner Q5) is unchanged, and no AI alt suggestion was built (AI parked).
- Verified: new `reusable-patterns-widgets-alt` unit tests failed before the fixes (4, then the typed-error test) and pass after, with `editor-a11y`, `core-r3-content-editor` and `core-r5-editor-media` neighbours (39/39). Typecheck/lint on changed files clean. Not verified: browser walk of the new patterns section, full suite/CI.
## 2027-01-01 — notifications lane AG19 (tasks 79/80)
- Digest subject: the stored brand/site title is flattened and capped before it becomes a mail header, so line breaks in it can neither inject headers nor make every digest send fail; digest body lines are all indented and titles flattened, so stored text cannot forge a digest entry or an unsubscribe line.
- Instant email with no mail server configured now waits as a digest row and is delivered by the digest job once mail is configured, instead of being silently dropped; a category switched off meanwhile still stops it.
- An unsubscribe link for a deleted account is refused with 400 instead of a 500 foreign-key failure; digest runs read at most 1000 waiting rows (oldest first) and rows for missing/inactive/no-email people stop waiting instead of blocking later runs; the bell list page is capped so an absurd `?page=` cannot overflow the offset.
- Admin bell: unread badge refreshes every minute while the tab is visible and the panel closed; mark-read/mark-all-read only show read after the server agrees; older notifications load with "Show more"; Escape returns focus to the bell; only real `/admin/...` paths navigate inside the admin.
- Verified: new `notifications-ag19` unit tests (5) and two new `notifications` integration tests each failed before their fix and pass after (7/7 integration, with `wave2-digest-brand` neighbour); eslint 0 errors on changed files. Not verified: real SMTP delivery, real browser bell behaviour, full suite/CI, cross-DB/OS. Still open in 79/80: no List-Unsubscribe header / POST one-click (needs mailer + route changes outside this lane), failed sends are terminal (no attempt count in schema), unsubscribe tokens do not expire.
## 2027-01-01 — docs lane: quickstart/tutorial check (187), legal starter cookie drift (199)
- 187: new dependency-free `scripts/quickstart-check.mjs` (`npm run docs:quickstart`) verifies the README/getting-started/install/cookbook pages and five tutorials (first plugin, build a theme, edit your site, WordPress import, backups) against the code: every documented `npm run <script>` exists, every `npm run cli --`/`npx mayo` command is in `CLI_COMMANDS`, the quoted Node engines range and `localhost:4444` match `package.json`/`env.ts`, both one-line installers exist, and tutorial JS/JSON/HTML samples parse. `tests/unit/quickstart-docs.test.ts` runs it in the normal suite (so CI executes it; no workflow change) and proves it fails on a drifted fixture. Result on this tree: 54 documented commands, 6 samples, 9 pages, 0 problems. The first-plugin and build-a-theme tutorials were already executed end to end by their integration tests.
- 199: starter texts and insert-as-drafts already existed; the privacy page and starter text omitted the `mayo_consent_categories` cookie that `consent.ts` sets (180 days). Added it to the docs cookie table and to the starter privacy text in both copies (`legal-templates.mdx` + `legal-templates.ts`, kept word-identical by the existing test), with a new assertion naming every core cookie. Lawyer review remains the owner's/external step; texts stay clearly labelled template/not legal advice.
- Verified: new cookie assertion failed before the fix, passes after; targeted run 5 files / 13 tests pass (quickstart-docs, legal-templates-docs, help-links, docs-first-plugin, docs-build-theme) plus legal-templates integration 3/3; eslint 0 errors on changed TS; `npm install`, `npm run cli -- --help` and `scripts/docs-links.mjs` (113 links, 0 broken) run locally. `npm run build` was OOM-killed (exit 137) in this shared VM after producing a partial `dist` that the integration tests above ran against; a clean full build, full suite and CI are still owed on the PR.
## 2027-01-01 — backup/DR lane: bundle integrity, failed-backup cleanup, DR smoke (tasks 26/165/166)
- Bundle check now refuses a manifest with no database part (it would "restore" files and silently keep the old database), a part or stored file listed twice, malformed part entries, and part names that are not plain relative paths (absolute, `..`, backslash). Restore settles every destination and proves every locked part opens with the passphrase (`verifyBackupPassphrase`, check chunk only) before writing anything, so a mixed-passphrase or unsafe bundle leaves no half-restored site. The manifest is renamed into place last; a PostgreSQL/MySQL database part keeps its `database.json.gz` name.
- Decrypt refuses bytes appended after the last AES-GCM chunk and a check chunk carrying the last-chunk flag (task 26).
- A database backup that fails verification or dies part-way is removed instead of staying listed as the newest backup, where it would make the scheduler skip its next run and could push a good older backup out of retention (task 165). Retention defaults and the owner's cap policy are unchanged (owner question Q10 still open).
- Task 166: `backup-dr-smoke.test.ts` runs the runbook's automated half — a real site is backed up into a passphrase-locked bundle, the site folder is deleted, and the bundle alone restores the database row and upload, timed inside the RTO target, with a post-backup row absent (RPO gap). `docs/disaster-recovery.md` names it.
- Verified by: 7 new tests failed before their fixes; targeted backup unit files 48/48 after (bundle, crypto, manifest, GFS/clone, verify, offsite, copied-site, DR smoke); server `tsc` clean; eslint 0 errors on changed files (2 pre-existing warnings in backup-service). Task 26's 500 MB acceptance: the memory test's own 170s child timeout is too short for this shared box, so the same phases/budgets were run directly against the compiled bundle code — 500 MiB plain+encrypted create/check/restore, sampled peak RSS +15.8 MiB (budget 96), maxRSS +0.0 MiB (budget 64). Full suite/CI, cross-DB/OS and live offsite not run.
- Still open: GFS default cap (owner Q10); offsite upload still reads the whole backup file into memory (`copyBackupOffsite`, needs a streaming storage-provider API); the CLI names a restored bundle database `bundle-restored-<ts>.gz` for `.json.gz` parts, which `backup:restore` then refuses (cli.ts, outside this lane).
## 2027-01-01 — blocked API lane: list contract, Idempotency-Key/If-Match, WP-compat/MCP (tasks 140/141/144, partly)
- 140: a repeated or nested list parameter (`?sort=a&sort=b`, `?page[x]=1`) is now a 422 with `error.details` on both shared parsers (`list-query`, `list-contract`) instead of being silently merged, stringified, clamped or ignored; cursors must be the exact canonical base64url this server issues (junk characters/padding no longer decode to a position).
- 141: `If-Match` uses strong comparison everywhere (shared guard, model records in-transaction, plugin settings, redirects, no-code routes) — a weak tag no longer satisfies a write guard, while `If-None-Match` revalidation keeps weak comparison. The `If-Match` precondition is part of the idempotency request identity (same key under a different precondition is 422, never a replay past the guard), replays carry `Cache-Control: private, no-store`, and the answer capture stops buffering past the 256 KB store cap instead of holding an oversized answer whole in memory. No-store answers remain unstored.
- 144: a method Mayo does not offer on a supported WP-compat path (e.g. `DELETE /wp-json/wp/v2/posts`) answers the documented 501 `mayo_not_implemented` envelope instead of looking like a typo; unknown addresses keep the WordPress 404. The MCP Origin guard only accepts a bare http(s) origin for this host — credentials, paths, queries or other schemes fail closed. CORS profiles were inspected and already fail closed; no change. `docs/reference/api-conventions.md` now documents the list contract, cursor, ETag/If-Match and the idempotency precondition rule.
- Verified: new `api-contract-lane` unit tests failed first (6/7) and pass after (7/7, with `cors-profiles` 6/6); `idempotency-key` integration 5/5 including new replay-no-store and If-Match-reuse assertions; neighbours `wp-compat-matrix` 5/5, `lane-e-api-etag-list` 3/3, `wave3-api` 4/4; eslint 0 errors on changed files (1 pre-existing warning in plugins.ts). Not verified: full suite, CI, cross-DB/OS; `astro check` reports 19 pre-existing errors in this unbuilt worktree and server `tsc` was OOM-killed under parallel load, so typecheck is owed on CI.
- Still open: 140 shared contract on the remaining hand-rolled lists and cursor on more endpoints; 141 atomic If-Match beyond model records and wider ETags; 144 adapter contract/connection tests. No route, permission or response-shape change, so no OpenAPI/access-matrix regeneration.

## 2027-01-01 — push-all combine: wave1 + nextwork + blocked lanes onto main (#599)
- Merged the three verified subset branches in order (wave1 AG1-AG8, nextwork lanes, blocked lanes) onto `45ad2e2d2`. Conflicts were only `docs/AGENT_LOG.md` (both merges, entries kept from both sides, no duplicates), the editor imports (`insertKindForMedia` and the registry-derived inserter both kept) and `etag.ts` (the exported strong-comparison helper both lanes added under two names is kept once as `etagStrongMatches`, weak `If-None-Match` revalidation unchanged). The only other files touched by more than one subset (`CHANGELOG.md`, `package.json`, `editor-a11y.ts`) auto-merged with both sides kept.
- No `.github/workflows/*` or package-lock change against main. OpenAPI regenerated for the combined routes (content-list `perPage` alias, new 409/429/404 answers, and the summary of the dead duplicate webhook route removed in the nextwork lanes); settings catalogue regeneration produced no drift.
- Verification for this combine is recorded in the pull request. Full suite and CI are still owed on the combined branch before merge.

## 2027-01-01 — PR #603 review and CI fixes
- PDF upload validation: stream dictionaries are now read by their top-level entries, so a `/Filter` that is not a plain name list (indirect reference, empty list, duplicate key) and indirect/predictor decode parameters make an object stream unscannable instead of passing as plain; `/Length` likewise must be a direct number.
- WP-compat: a known address with a method Mayo does not offer falls through to the documented 405 `rest_no_route` answer with `Allow` (superseding the 501 note in the blocked API lane entry above); only known unsupported routes keep the 501 envelope. `QUARANTINE_TODAY` is documented in the configuration reference.
- Generic import: a single non-zip upload honours the `format` field again (`posts.txt` + `format=csv` imports as CSV). Release rollback restores staged files from HEAD, index included. Admin content lists use one shared writing-permission gate (create or update) in the sidebar, command palette and route table; "New" commands still need create.
- The scheduled-change replacement test now asserts the invariant for either ordering (replacement supersedes before the scheduler reads, or the due plan applies and the replacement is kept), which was racing on PostgreSQL.
- Verified: targeted run 10 files / 112 tests pass (media safety, API contract, WP matrix, env docs, release script, command palette, route access, generic import, content lifecycle, core-r5 plugin API); server and admin `tsc` clean; eslint 0 errors on changed files. Full suite/CI and re-review still owed on the PR.
