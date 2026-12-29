# Mayo: Framework Master Plan (Everything a Complete Framework Needs)

**Created:** 2026-11-30 · **Source:** [full review](../../reviews/2026-11-30-framework-review.md) + [AI-native plan](./ai-native-framework-plan.md) + [v1 roadmap](./v1-roadmap.md)
**Purpose:** the single checklist of every feature, function and fix Mayo needs to be a complete CMS **and** framework. Agents update the **Status** column in the same PR as the work.
**Audited:** 2026-12-01 against the code and tests (all planning, requirement, module and workflow docs). Statuses below are verified; gaps the older docs promised are listed in section G. When an older doc disagrees with this file, this file wins.

Status legend: ✅ done · ⏭️ skipped · ⏸️ on hold · 🟡 partial · ❌ missing · 🧭 needs an owner decision
Priority: **P0** = before public v0.1 · **P1** = v0.x · **P2** = v1.0 · **P3** = later

---

## A. Bugs and security (from review §3)

| ID | Item | Priority | Status |
|---|---|---|---|
| B1 | Passkey login: verify `origin`, `rpIdHash`, UP/UV flags, authenticator sign counter | P0 | ✅ (`passkey-service.ts` checks origin, rpIdHash, UP `0x01`, UV `0x04` when required, and counter; test in `security-and-emdash.test.ts`) |
| B2 | Passkey challenge store: size cap, expiry sweep, rate limit on options/verify | P0 | ✅ |
| B3 | `npm audit` production high/critical: astro, @astrojs/node, sharp (via astro), zod. Upgrade Astro 5→7, @astrojs/node 9→11, Zod 3→4 | P0 | ✅ (Astro 7.4, @astrojs/node 11.1, Zod 4.6, sharp 0.35.6, Vitest 5.1; prod audit 0; CI audit now blocking) |
| B4 | `execTransaction` safe under concurrency on SQLite (serialise transactions) | P0 | ✅ |
| B5 | `TRUST_PROXY` env setting → `app.set('trust proxy')` for correct client IP and HTTPS behind nginx/Caddy | P0 | ✅ |
| B6 | Shared rate limiter on every public mutating endpoint (comments, forms, passkeys, setup install, search) | P0 | ✅ |
| B7 | Page cache key: path + allowlisted query params only (stop cache-busting evictions) | P1 | ✅ |
| B8 | Docs honesty: PostgreSQL = foundation only; single instance only | P0 | ✅ |
| B9 | Finish Phase 2 async data layer (167 sync DB calls in 22 files) | P1 | ✅ (167 → ~8 intentional raw `better-sqlite3` calls, all FTS5 search or backup) |
| B10 | Multi-instance safety: shared rate limits, cache, challenges, job/backup leader election | P2 | ✅ opt-in `MAYO_SHARED_STATE=db`: `shared_state` table (SQLite 0016, PG 0002) holds fixed-window rate-limit/login counters, passkey challenges and 2FA tickets (atomic one-time take), a 30 s singleton lease (scheduler seeding, job pruning, backups, cleanup) and a page-cache version (other servers clear pages + redirect map within 2 s). Default `memory` unchanged. Plugins still per process (restart others after activating) |
| B11 | Document that `astro-ssr` themes run unsandboxed; warn on upload | P1 | ✅ (SECURITY.md + admin: 'Runs server code (not sandboxed)' badge and confirm before activating) |
| B12 | Marketplace package signing (ed25519 publisher + registry keys) | P2 | ✅ (Ed25519 over the ZIP bytes; trusted keys via `MAYO_MARKETPLACE_KEYS`, required when set; `marketplace:keygen` / `marketplace:sign`; extension-api.md §4) |
| B13 | Clear setup error when native modules were built for another Node version (`ERR_DLOPEN_FAILED` → "run `npm rebuild`") | P1 | ✅ |
| B15 | `wp_logout` hook leaked the session token to plugins (now `{ userId }`) | P0 | ✅ |
| B14 | Tests must not depend on the developer's local `.env` | P1 | ✅ (checked: tests already isolate env; the failures were a native-module ABI mismatch) |
| B16 | MCP `create_post`/`update_post` let a Contributor publish and edit anyone's post, and skipped revisions, search index and hooks | P0 | ✅ (shared `services/content/content-rules.ts`; test `mcp-permissions.test.ts`) |
| B17 | Expired sessions never deleted (lazy delete used the raw token, rows store its hash; cleanup never scheduled) | P1 | ✅ (fixed lookup + sweep every 6 h; test `session-cleanup.test.ts`) |
| B18 | Public form `select` fields rendered as text boxes; options not validated; labels not linked | P1 | ✅ (dropdown, linked labels, server rejects unlisted options; test `form-select.test.ts`) |
| B19 | `PATCH /content/:type/:id` with some fields reset the rest (status → draft, content emptied, sticky off, locale → en) because the update schema kept the create defaults | P0 | ✅ (update schema has no defaults; test `patch-keeps-fields.test.ts`) |
| B20 | Review of the overnight merges (2026-12-02): members-only content leaked through non-default themes (Astro source + HTML template), custom fields, search (MCP edits, query-time), translations list; MCP analysis tools and `mayo://context` exposed draft titles to subscribers; redirects open redirect via `/\evil.com`; WXR round-trip made members posts public; authors could edit anyone's media; editor saves failed on images without alt; scheduled-publish job could die and skipped the search index | P0 | ✅ (25 fixes, each with a test that failed first; see AGENT_LOG 2026-12-02) |
| B21 | Passkey **registration** verifies nothing (no attestation/clientData check) | P1 | ✅ (clientData type/challenge/origin, CBOR attestationObject, rpIdHash, UP/UV/AT; key and credential id taken from authData; ES256/RS256/EdDSA; no attestation trust) |

## B. Core CMS features

| ID | Feature | Priority | Status |
|---|---|---|---|
| C1 | Setup wizard (`/setup`, 5 steps, lockfile) | — | ✅ |
| C2 | White-label admin (React, Tailwind) | — | ✅ |
| C3 | Block editor (TipTap) with custom blocks | — | ✅ |
| C4 | Custom post types + fields (text … repeater, relation, media, json) | — | ✅ |
| C5 | Statuses draft / pending / scheduled / published / private / trash, sticky | — | ✅ |
| C6 | Revisions + restore | — | ✅ |
| C7 | Taxonomies (categories, tags) | — | ✅ |
| C8 | Menus | — | ✅ |
| C9 | Comments with honeypot + moderation | — | ✅ |
| C10 | Media library (sharp → WebP variants), S3-compatible storage | — | ✅ (see G9, G10) |
| C11 | Full-text search (SQLite FTS5) | — | ✅ |
| C12 | Multilingual content, `/:locale/` routes, hreflang | — | ✅ (see G7; translations need their own slug because slugs are unique per post type) |
| C13 | Sitemap, robots, SEO meta | — | ✅ |
| C14 | **Email sending (SMTP)**: password reset, user invite, comment/form notifications | P0 | ✅ (password reset, invites, form notifications, new-comment email to the post's author) |
| C15 | **Password reset flow** (request → emailed one-time token → set new password) | P0 | ✅ |
| C16 | **Draft preview** on the real theme (signed, short-lived preview links) | P1 | ✅ |
| C17 | Live theme customiser preview (colours, logo, menus) | P2 | ✅ (Admin → Customise `/admin/customise`: title, tagline, site colour, logo, header menu; per-session server-side draft shown only with `?mayo_preview=1` to the owning settings manager, `private, no-store`, never page-cached; Publish/Discard; default, HTML-template and Astro themes via `getSite`/`getMenu`) |
| C18 | Media editing (crop, focal point), bulk actions | P2 | ✅ (focal point x/y 0–1 + `object-position` in `GalleryBlock.astro`, `POST /media/:id/crop` creating a new asset, `POST /media/bulk-alt` & `bulk-delete`, UI in `MediaLibraryModal.tsx`; test `media-editing.test.ts`) |
| C19 | Two-factor auth (TOTP) in addition to passkeys | P1 | ✅ |
| C20 | User self-registration toggle, profile page | P2 | ✅ (`registration_open` setting, `/register`, `/login`, `/account`, email verification, `PATCH /auth/profile`; test `members.test.ts`) |
| C21 | Redirects manager (301/302/307/308/410) | P2 | ✅ (`redirects` table + migration `0013`, `/api/v1/redirects` CRUD with loop/protocol checks, CSV import/export, slug-change auto-301, 410 Gone with no target, public 404 log (`not_found_log`, top 100, create-redirect action in Admin), Express middleware before page cache, hit counter, Admin Redirects screen; test `redirects.test.ts`) |
| C22 | Scheduled publishing | — | ✅ |
| C23 | Import from WordPress (WXR + Gutenberg blocks) | — | ✅ |
| C24 | Export (site → WXR/JSON) | P2 | ✅ (JSON export `mayo-export-v1` + WXR 1.2 XML export `GET /api/v1/tools/export?format=wxr` with Tools UI button and round-trip test `wxr-export.test.ts`) |
| C26 | Owner feedback round 1: starter theme/plugin ZIP download; menus with submenus, drag order and page/post links; post types and fields editable/reorderable with every field type in the editor; monochrome liquid-glass admin with collapsible sidebar; separate site and admin colours (admin supports gradients) | P1 | ✅ |
| C25 | Accessibility audit of admin + default theme (WCAG 2.2 AA) | P1 | ✅ (automated axe WCAG 2.2 AA check of 7 public pages and 14 admin screens incl. the editor with a table, `npm run test:e2e` + CI `e2e` job; serious/critical fail, moderate/minor warn; 2026-12-03 run: 0 violations after fixing the sidebar brand button's Label in Name) |
| C27 | Astro source themes compiled on activation (`mayocms/theme`, safe fallback, build versioning) | P1 | ✅ (`route-resolver.ts`, `theme-api.ts`, `MayoHead.astro`/`MayoFooter.astro`, `astro-theme-builder.ts`, `ThemesView.tsx` build status/errors/rebuild) |

## C. Framework and developer features

| ID | Feature | Priority | Status |
|---|---|---|---|
| F1 | Hooks and filters engine (actions, filters, priorities) | — | ✅ |
| F2 | Sandboxed third-party plugins (child process, `--permission`, consent, re-consent) | — | ✅ |
| F3 | Themes: Astro (built-in), HTML template packs, `astro-ssr` packs, template hierarchy | — | ✅ |
| F4 | REST `/api/v1`, WordPress-compatible `/wp-json/wp/v2`, MCP endpoint | — | ✅ |
| F5 | CLI: migrate, users, backups, scaffold theme/plugin, generate types | — | ✅ |
| F6 | **Versioned, documented extension API** (`ctx`, hook names and payloads, theme contract, REST contract) + exported types | P0 | ✅ (docs/extension-api.md + `mayocms/plugin` types) |
| F7 | **Site-folder model** (`mayo new`, `mayo.config.ts`, framework as a dependency) | P0 | ✅ (site data separated from the framework; `mayo.config.ts`/`.js`/`.mjs` with `defineConfig()` from `mayocms` (port, host, siteUrl, database, uploadsDir, logLevel; env and `.env` win; invalid file = clear startup error); `create-mayo` writes a starter. No separate `mayo new`: `create-mayo` is the scaffolder. Theme/plugins stay admin-chosen (DB), not config) |
| F8 | `create-mayo` scaffolder tested via `npm pack` (no publish) | P0 | ✅ (CI `install` job: npm pack → create-mayo → install → setup → admin on 3 OSes) |
| F9 | `make:model`, `make:controller`, `make:middleware`, `make:view`, `make:migration` generators | P1 | ✅ (`make:controller/middleware/view/migration` write into the site folder, refuse to overwrite without `--force`, reject path-traversal names; `db:migrate` runs the site's `migrations/*.sql` once each (`mayo_site_migrations`). `make:model` still creates a post type + fields (no `models/` file, no relations)) |
| F10 | MVC conventions: `models/`, `controllers/`, `middleware/`, `views/`, `routes.ts` | P1 | ✅ (`routes.ts` → `controllers/` with typed `ControllerContext` (params/query/body, user, viewer, theme data API, json/html/redirect/render), built-in `auth`/`member`/`role:<role>`/`rateLimit` + site `middleware/`, `views/*.html` with escaped `{{tokens}}`; mounted after security middleware, before the theme; Mayo paths rejected at load; `models/*.ts` with `defineModel` synced into the Model Builder at startup (code-owned, destructive changes wait for `models:sync --confirm`); dev hot reload of routes/controllers/middleware/views/models with atomic router swap. Later: views have no loops/partials) |
| F11 | Multi-database: PostgreSQL end-to-end (dialect migrations, `DATABASE_URL`, wizard choice, `db:switch`), then MySQL | P1 / P2 | ✅ (SQLite default; PostgreSQL runtime via `DATABASE_CLIENT=postgres` + `DATABASE_URL`, `pg-migrations`, `tsvector` search, `/setup` wizard DB choice + Test Connection ✅; `mayo db:switch` SQLite ↔ PostgreSQL (table-by-table copy, row-count check, `.env` update) ✅; MySQL 8.0+ / MariaDB 10.6+ via `DATABASE_CLIENT=mysql` (`mysql2`), `mysql-migrations` (hash-locked), FULLTEXT search, wizard choice behind `MAYO_EXPERIMENTAL_MYSQL=1`, `db:switch` SQLite ↔ MySQL, CI `mysql` job ✅; full test suite on PostgreSQL, MySQL and MariaDB (`npm run test:postgres` / `test:mysql`, a fresh database per test file, CI jobs `postgres`, `mysql`, `mariadb` 11.4) ✅; `wp_id` assigned on PostgreSQL/MySQL ✅) |
| F12 | Model Builder: real per-model tables, relations, validation, auto CRUD/API/types/permissions | P1 | ✅ (Admin → Models; `m_<slug>` tables via generated DDL recorded with SHA-256 in `mayo_model_changes`; 17 field types incl. date, multiselect, belongsTo/manyToMany (+ hasMany read side); required/min/max/pattern/unique/default/help/plain index; filter operators in/nin/null/between/contains (≤10), sparse `fields=`, ETag/If-Match, batch writes (≤100); `/api/v1/models/:model` with filters/sort/pagination and `model:<slug>:*` permissions in the roles editor; generated admin list/form; theme `getModelRecords`/`getModelRecord`, `ctx.models`; `make:model --table`; `generate:types`; confirm + backup for renames/removals; SQLite, PostgreSQL and MySQL (MySQL: DDL is not transactional, definition saved only after all DDL succeeded, half-applied changes reported); code-owned models from `models/*.ts` + `make:model --file`; `db:switch` copies model data, `mayo_model_changes` and `mayo_routes`; WP-style `/wp-json/wp/v2/<model>` list/single with `X-WP-Total`, WP names refused as slugs. Computed fields (safe expression language, read-only, all read surfaces, generate:types); `model:<slug>:publish` + publishable models with draft/published status filtered on every public read; full logical backups/restore on PostgreSQL and MySQL (`*.json.gz`, also used before destructive model changes), 2026-12-03) |
| F13 | Declarative routes/views/rules screen (no-code routes, middleware rules, hot reload) | P2 | ✅ (Admin → Routes; `mayo_routes` created on first use; actions list/show/page/redirect/create form/JSON/update (PUT/PATCH)/delete/plugin action (`routes:action`, `ctx.routes.action`, sandboxed); generated or `views/` templates (raw only for richtext); rules signed-in, login redirect, roles, members-only fields, redirect-if (signed in/out, role, query), rate limit, cache TTL, CORS, custom headers; same-origin check on every write; custom-code button downloads a plugin skeleton; hot reload incl. other servers; save-time conflict checks; SQLite, PostgreSQL and MySQL. Limits: views have no loops) |
| F14 | Background jobs, webhooks (HMAC), backups | — | ✅ (backups, scheduled ones optionally copied to a private S3 bucket via `BACKUP_S3_BUCKET` (2026-12-24); job queue runs scheduled publishing as a self-healing recurring job and prunes old jobs; webhooks admin screen) |
| F15 | Plugin local dev loop (watch + auto re-activate in sandbox) | P1 | ✅ (dev-only watcher: code change → restart; permission change → deactivate + re-approve) |
| F16 | Theme/plugin SDK packages (`@mayo/plugin-sdk` types, starter repos) | P1 | ✅ (working starters via `scaffold:theme` / `scaffold:plugin` + typed API `mayocms/plugin`, both tested in CI; separate GitHub starter repos not needed — the scaffold commands are the starters) |
| F17 | Config validation on boot with friendly errors | P1 | ✅ (readable startup errors for invalid settings, busy/forbidden port, native-module mismatch; `--port` flag and interactive port prompt) |
| F18 | Health/metrics endpoint (DB, jobs, queue depth, version) | P1 | ✅ (`/api/v1/health`: version, DB, job counts, 503 when unhealthy) |
| F19 | Upgrade path: "update Mayo" check + migration on start + changelog link | P1 | ✅ (`GET /api/v1/tools/update-check` cached 24 h + `changelogUrl`, migrations run on start, dismissible dashboard update banner; test `startup-and-health.test.ts`) |
| F20 | **Astro theme starter**: a minimal Astro theme project using the theme contract (layouts, template hierarchy, menus, settings, SEO, i18n) that theme authors copy | P1 | ✅ (`starterAstroThemeFiles`, `GET /api/v1/themes/starter.zip?kind=astro`, `starter-download.test.ts`) |
| F21 | `make:theme --astro` generator (today `make:theme` / `scaffold:theme` only create HTML template themes) | P1 | ✅ (`scaffold:theme <slug> --astro` / `make:theme <slug> --astro`, `theme-build-cli.test.ts`) |
| F22 | Astro theme build-and-pack: one command builds the theme and writes an uploadable `astro-ssr` ZIP that passes the scanner and the `entry` containment check | P1 | ✅ (`mayo theme:build <dir> [--out <file.zip>]`, `theme-build-cli.test.ts`) |
| F23 | Astro theme dev loop: run a theme against a local Mayo site with live reload (like F15 for plugins) | P1 | ✅ (`live-reload.ts`: `/__mayo/live` SSE + `/__mayo/live.js` in `NODE_ENV=development`, `astro-theme-live-reload.test.ts`) |
| F24 | Safe Astro themes for the marketplace: `astro-ssr` runs unsandboxed (B11), so sold themes need review/signing (B12) or a restricted mode (data only through a read-only theme API, no arbitrary server code) | P2 | ✅ Decision 2026-12-03: review + sign (option 1). Built-in key `mayo-2026` required for the official catalog; checklist in `docs/marketplace-review.md` |
| F25 | **Plugin Platform v2** (WordPress-parity plan P1): hooks v2 (priorities, plugin-defined hooks), core hooks + filters wave 1, route `auth` + `req.user`, declarative admin menus/pages, plugin models, capabilities, roles, consent v2, shortcodes + editor blocks, public pages in the theme, schedules/mail/notices/lifecycle/CLI/i18n, static assets (no JS), post types/fields/taxonomies | P0 | ✅ core done on `feat/hooks-v2` (2026-12-05); details and open items per task in `wordpress-parity-plan.md` and `docs/AGENT_LOG.md`; needs one CI run |
| F26 | Plugin developer docs: `plugin.json` JSON Schema, hook inventory, WordPress → Mayo cheat sheet | P1 | ✅ (`docs/plugins/`; to publish on mayo.devyogesh.com) |

## D. AI-native layer (from the AI-native plan)

| ID | Feature | Priority | Status |
|---|---|---|---|
| AI1 | Typed tool services shared by admin/CLI/REST/MCP | P2 | ✅ (`services/ai/tool-registry.ts` + `builtin-tools.ts`; MCP, `GET/POST /api/v1/ai/tools`, `mayo ai:tool`, Admin → AI Policy & Log tool list; `ai-tools.test.ts`) |
| AI2 | MCP tools: read/analyse (site summary, SEO audit, accessibility, unused media) | P1 | ✅ (`site_summary`, `seo_audit`, `unused_media`, `broken_internal_links` (`mcp-analysis.test.ts`); `accessibility_audit` tool + `GET /api/v1/tools/accessibility-audit` in `services/ai/a11y-audit.ts`, no browser, visibility per role (`a11y-audit.test.ts`, `ai-context.test.ts`); `mayo://context` resource and prompts) |
| AI3 | Proposals inbox (diff, approve/reject, transaction + backup) | P2 | ✅ (`services/ai/proposals.ts`, Admin → AI Proposals, `/api/v1/ai/proposals`; stale check, approver re-check, full backup for schema tools, record snapshot otherwise; `ai-proposals.test.ts` on SQLite, PostgreSQL, MySQL) |
| AI4 | AI policies per site/role + audit log + undo | P2 | ✅ (`services/ai/ai-gateway.ts`, Admin → AI Policy & Log, `/api/v1/ai/policy`, `/api/v1/ai/audit`, `POST /api/v1/ai/proposals/:id/undo`; `ai-proposals.test.ts`) |
| AI5 | Prompt-injection defences (content is data), with tests | P2 | ✅ (`services/ai/untrusted.ts`; `ai-injection.test.ts`) |
| AI6 | Generated site context (`AGENTS.md`, `/api/v1/ai/context`, `mayo://context`) + system prompt | P2 | ✅ (one builder `services/ai/site-context.ts` behind `mayo://context`, `GET /api/v1/ai/context` (JSON/Markdown) and the `mayo_system_prompt` MCP prompt, editor-level; `mayo ai:context` writes the site `AGENTS.md` with a marker line, refreshed after model/post type/route/plugin/theme changes, hand-written files never overwritten (`ai-context.test.ts`). Not yet: tool JSON schemas/examples in the Markdown, a repo-versioned `system-prompt.md`, evals) |
| AI7 | Admin AI assistant + `mayo ai` CLI (bring your own key, encrypted server-side) | P3 | ✅ (`services/ai/assistant.ts`, `assistant-config.ts`, `secret-box.ts`; Admin → AI Assistant, `/api/v1/ai/assistant/*`, `mayo ai`; `ai-assistant.test.ts`) |
| AI8 | AI limits + MCP resources/prompts/CLI parity (phase 10 #172/#173) | P1 | 🟡 partly (`AI_RATE_LIMIT_MAX`/`AI_RATE_LIMIT_DAILY_MAX` per application password or user on MCP + AI-flagged `/api/v1/ai/*` + assistant chat, 429 + `Retry-After`; 50 pending-proposal cap `AI_QUEUE_FULL`; 14-day proposal expiry, daily `ai:expire-proposals` job + lazy expiry, approver email; MCP `mayo://models`, `mayo://schema`, template `mayo://posts/{id}`, prompts `review_draft`/`seo_audit`/`alt_text_batch`, editor-only list hiding, real `serverInfo` version, Origin guard; CLI `ai:tools`/`ai:call`/`ai:proposals`/`ai:policy`/`ai:audit`; `ai-phase10.test.ts`). Left: per-token policy mode (a token's own off/read/proposals/direct), token scope `mcp`, MCP=REST=CLI parity test for every tool, CI conformance run |

## E. Marketplace and business

| ID | Item | Priority | Status |
|---|---|---|---|
| M1 | Marketplace client: catalog, update check, SHA-256 verified install, re-consent | — | ✅ |
| M2 | Package signing + verified publishers (B12) | P2 | ✅ (signing and trusted publisher keys done; publisher verification on the website is part of M3) |
| M3 | Marketplace website on mayo.devyogesh.com (listings, checkout, licences) | P2 | ❌ |
| M4 | First-party premium themes (fastest revenue) | P1 | ✅ (`premium-themes/` Studio, Journal, Launch; `npm run themes:pack`; `premium-themes.e2e.ts`; listing on the marketplace website is part of M3) |
| M5 | Docker image + 1-click deploy (Railway/Render/Fly/DigitalOcean) | P0 | 🟡 skipped 2026-11-30, reopened by the owner 2026-12-20: Vercel (`vercel.json`, `api/`) and Render (`render.yaml`) are done with a hosted Postgres/MySQL database (docs `deploy/vercel`, `deploy/render`); 2026-12-22: `Dockerfile` (Node 26, non-root, `/data` volume), `.dockerignore`, `docker-compose.yml` (Mayo + Postgres), `fly.toml`, `railway.json`, `.do/app.yaml`, docs `deploy/docker|fly|railway|digitalocean`, `tests/unit/deploy-files.test.ts`; written, not tested live |
| M6 | Demo site + screenshots + comparison table (vs WordPress, EmDash, Payload, Strapi, Ghost) | P0 | 🟡 (2026-12-12: screenshots and a comparison with a classic PHP CMS on the new website; no demo site, no comparison with EmDash/Payload/Strapi/Ghost) |
| M7 | Docs site at mayo.devyogesh.com/docs (install, admin, themes, plugins, API, deploy) | P0 | 🟡 (2026-12-12: docs complete in `docs/site`; new pages go live after the next upload) |
| M8 | Opt-in anonymous install telemetry | P2 | ✅ (off by default; setup wizard checkbox + Settings → Privacy with exact JSON preview; settings keys `telemetry_*` (private); weekly from the lease holder in the job worker's hourly chores; `MAYO_TELEMETRY=off`, `MAYO_TELEMETRY_URL`; test `telemetry.test.ts`. Receiving endpoint not built yet) |
| M9 | Managed hosting ("Mayo Cloud") | P3 | 🧭 |
| M10 | Trademark check for "Mayo" + employer IP confirmation | P0 | 🧭 |
| M11 | Header branding decision: `siteTitle` vs `brandName` on the public site | P1 | 🧭 |

## F. Engineering workflow (from review §5)

| ID | Item | Priority | Status |
|---|---|---|---|
| W1 | PR-only merges to `main`, CI required, one review; branch protection | P0 | ❌ (branch protection needs GitHub Pro for private repos, or a public repo) |
| W2 | CI: add `lint` and `npm audit --omit=dev --audit-level=critical` | P0 | ✅ |
| W10 | CI lint blocks missing `await`s (type-aware `no-floating-promises`, `no-misused-promises`, `await-thenable` on server code) | P1 | ✅ |
| W3 | CI: coverage gate; PostgreSQL service job (with F11) | P1 | ✅ (coverage job with thresholds 70/57/70/72 ✅; PostgreSQL 16, MySQL 8.0 and MariaDB 11.4 service jobs running the full test suite on Linux ✅) |
| W4 | `AGENT_LOG.md`: remove duplicated sections; add "Verified by" line | P0 | ✅ |
| W5 | No AI `Co-Authored-By` trailers (agent config) + decide on rewriting history | P0 | ✅ (history rewritten; AGENTS.md rule) |
| W6 | Delete merged remote branches; enable auto-delete | P1 | ✅ (merged branches deleted; auto-delete on) |
| W7 | Mark `docs/planning/` historical; live specs move to the docs site | P1 | ✅ (2026-12-01: every planning, requirement, module and workflow doc now opens with a notice pointing here) |
| W8 | Release process: semver, CHANGELOG per PR, tags | P1 | 🟡 (`CHANGELOG.md` + `npm run release` script with a test; no version tagged yet) |
| W9 | PR template + review checklist (security, tests, docs, cross-platform) | P0 | ✅ |

---

## G. Gaps found in the 2026-12-01 audit (promised by older docs, not built)

| ID | Gap | Priority | Status |
|---|---|---|---|
| G1 | Form notification email: send `notifyEmail` on submit through the existing mailer | P1 | ✅ (sent in the background; a mail failure never fails the submit) |
| G2 | User invitations (token + email; reuse the password-reset token code) | P1 | ✅ (`POST /users/invite`: pending account + 7-day link; admin gets the link when email isn't set up) |
| G3 | Forms: edit an existing form (PUT route + UI), reorder fields, export submissions (CSV); deactivating the plugin should disable its API | P1 | ✅ (edit, drag/arrow reorder, Dropdown fields with choices, formula-safe CSV, 404 when the plugin is off) |
| G4 | Editor: slash (`/`) menu, inline formatting bar, Table / Columns / Button blocks, OG image field, block-tree validation | P1 | ✅ (slash `/` menu, `BubbleMenu`, `Columns`, `Button` and `Table` blocks (`@tiptap/extension-table`: insert 3x3 with header, add/delete row/column, toggle header, delete, Escape to table tools) + Astro renderers, strict server validation of table structure/attributes, semantic table HTML in theme/WP API/export, Gutenberg `core/table` import, post `ogImage` picker + migration `0015`) |
| G5 | Admin screens for built backends: webhooks (CRUD + delivery log), marketplace (browse/install/update) | P1 | ✅ (Webhooks: create with event picker, one-time secret, on/off, test, delivery log; Marketplace: browse, install, update) |
| G6 | Post-type builder: icon and menu-position pickers (API already accepts them) | P2 | ✅ (15 icons, shown in the sidebar; menu order) |
| G7 | Multilingual admin: language settings, translation switcher in the editor, `<link rel="alternate" hreflang>` tags | P1 | ✅ (Settings → Languages; editor language + translations + "add translation"; hreflang `<link>` tags and `<html lang>`; link route now needs `posts:update` + ownership instead of the non-existent `posts:write`) |
| G8 | Jobs: run the post scheduler and image variants through the queue; jobs panel in Tools | P2 | ✅ (Tools → Background jobs panel + recurring `post:publish-due` job in queue ✅; revisited with B10: image sizes stay in-process on purpose. The server that receives the upload already has the file, so it is multi-server safe; queuing would make uploads return without thumbnails and the old `media:generate-variants` handler bypasses the S3 storage provider) |
| G9 | S3 storage end to end: delete objects in S3, write variants through the storage provider | P1 | ✅ (uploads already used the provider; delete now does too, so S3 objects are removed) |
| G10 | Responsive images on public pages (`srcset` from the generated variants); keep the original upload | P1 | ✅ (image + gallery blocks get `srcset`/`sizes`; original kept as `<id>-original.<ext>`) |
| G11 | Relation fields: return the linked posts (not raw IDs) with a circular-reference guard | P2 | ✅ (public side: published linked posts `{id,title,slug,url}`, one level deep so cycles can't loop; admin API keeps IDs) |
| G12 | Members: public sign-up/login, member-only content (paywall) | P2 | ✅ (`visibility: public | members` migration `0014`, excerpt + "Sign in to read" paywall, no leak in search/sitemap/REST/WP-JSON; test `members.test.ts`) |
| G13 | Roles: create and edit roles and their permissions | P2 | ✅ (API: POST/PATCH/DELETE `/users/roles` with built-in protection, in-use 409, privilege-escalation guard; Admin: Roles & Permissions section on Users page; test `roles-editor.test.ts`) |
| G14 | Plugins: admin pages (`admin:page` permission exists, unimplemented), public-site components, failure counter | P2 | ✅ (declarative `plugin.json` `settings` form with `admin:page`, `ctx.options` storage + validation, per-plugin failure counter; public-site slots via `site:render` + `ctx.site.render` (`head`, `body:start`, `body:end`, `post:after-content`), sanitised per plugin, rendered by default/HTML themes and `getSlot()` for Astro themes; documented in `extension-api.md` §1.7) |
| G15 | Installer/branding: logo upload, favicon, footer text, font choice; database choice in the wizard (with F11); `GET /setup` should redirect after install | P2 | ✅ (logo upload in setup + Settings media picker, `favicon_url`, `footer_text`, `font_family`, `GET /setup` 302 → `/admin`, and PostgreSQL choice + Test Connection in `/setup` wizard ✅) |
| G16 | Quality gates: Playwright end-to-end tests (`tests/e2e` is empty), automated axe check, Lighthouse CI, "migration keeps data" test, session-expiry test | P1 | 🟡 (Playwright `tests/e2e` (axe on 21 screens + login, publish post with table, media upload, Customise colour flows; CI `e2e` job, `CI_E2E=1 ci:local`), `migration-keeps-data.test.ts` (every SQLite migration step), HTTP session-expiry test ✅; Lighthouse CI not done; PostgreSQL/MySQL migration data test not done) |
| G17 | Theme: load the comment-form script only when comments are open (zero JS otherwise); `og:image` | P2 | ✅ (comment form + script rendered only when `comments_enabled` is true; `og:image` + `twitter:image` from featured image or site logo as absolute URLs; test `theme-zero-js-og.test.ts`) |
| G18 | Docs that describe an older design: hook names (`filterPostContent` → `the_content`), DOMPurify (→ own sanitiser), port 3000 (→ 4444), image sizes, URL patterns, plugin tutorial, release-plan versions | P1 | ✅ (updated hook names to `the_content`, sanitiser to Mayo allowlist sanitiser, port to 4444, image sizes 300/800/1400/1920+original, URL patterns, `plugin-developer.md` tutorial, and `release-plan.md` 0.1.0 versioning) |
| G19 | Payments and bookings (Stripe, booking, multi-step forms) from the original PRD | P3 | 🧭 (keep or drop?) |

## Execution order

1. **Batch 1, security (now):** B1, B2, B4, B5, B6, B7, B13, B14, B8, B11.
2. **Batch 2, workflow (now):** W2, W4, W9, W7.
3. **Batch 3, functionality (now, no owner input needed):** C14, C15 (SMTP email with zero new deps, password reset), C16 (draft preview), F6 (extension API doc + types), M5 (Dockerfile), F18 (health endpoint).
4. **Needs owner approval:** B3 (major dependency upgrades), W1/W6 (GitHub settings and branch deletion), W5 (history rewrite), M10, M11.
5. **Then:** B9 → F7/F8 → F11 → F12 → AI layer → marketplace.

Every item: test first (fails without the fix), full suite + typecheck + lint green, CI green on Windows/macOS/Linux, `AGENT_LOG.md` entry.
