# Changelog

All notable changes to Mayo are documented here. Versions follow [semver](https://semver.org); while Mayo is 0.x, minor versions may contain breaking changes (listed under **Breaking**). Add your change under `## [Unreleased]` in the same PR; `npm run release -- <version>` dates it.

## [Unreleased]

### Breaking
- Deleting a media file now moves it to the trash instead of removing it: `DELETE /api/v1/media/:id` and `POST /api/v1/media/bulk-delete` set `deletedAt` and keep the bytes (the answer gains `trashed: true`); permanent removal needs `?permanent=1` (or `{ permanent: true }` in bulk) on an already-trashed file, and `delete_attachment` fires only then. Scripts that relied on the bytes being gone must purge from the trash
- Two-factor rule (`mfa_required_roles`): application passwords now follow it like a sign-in. Until a person in a listed role has set up two-factor, their application passwords answer 403 `MFA_ENROLMENT_REQUIRED` and no new one can be created; nothing changes for roles that are not listed
- A third-party plugin whose slug is a core API path (`auth`, `users`, `settings`, `plugins`, `media`, `jobs`, … the full list is in `plugin-reserved.ts`) can no longer be installed or switched on (`RESERVED_PLUGIN_SLUG`, 400); before, its API answered the requests the core did not handle under that path. Rename the plugin's slug
- CLI: destructive commands need `--yes` when run non-interactively (exit 4, nothing changed), and unknown flags now exit 2; scripts must add `--yes`
- Trashed content is now deleted for good after 30 days by default, and its address answers 404 (add a 410 redirect for "gone"). Restore what you need before updating, or choose 7, 90 or never in Admin → Settings → Writing afterwards
- Model single reads with an unknown or deeper-than-one-level `?include=` (only `include=related` exists) now answer 422 with `error.details` instead of ignoring it
- Model list requests with more than 10 filters (or more than 100 values in one `in`/`nin` list) now answer 400 instead of running
- Settings validation now answers 422 (was 400) with `error.details` naming the field: `PUT`/`PATCH /api/v1/settings`, `PUT /api/v1/settings/locales`, `PUT /api/v1/settings/telemetry` and server-settings saves. API clients that check for 400 on these routes must check for 422 instead
- `POST /api/v1/content/:postType` with status `scheduled` and no `publishedAt` answers 400, as updates already did; before, the post went live at once. Imported scheduled posts without a date come in as drafts

### Added
- Setup wizard: "Send a test email" on the admin step (`POST /api/v1/setup/test-mail`, setup code and rate limited, locked after install). It only uses the mail server already configured on the server; no mail host or password is accepted from the browser. Without one it says so and points to Settings -> Email after install
- Editor daily-use UI for the content lifecycle: an edit-lock warning naming who else is editing (heartbeat, released on close), revision compare (older vs newer or current, readable change lines), editorial assignment with a person picker, note and due date, and planning or cancelling a scheduled change to the live page from the editor sidebar. The content list gains a calendar view of scheduled items by site-time-zone day. New `GET /api/v1/content/:postType/:id/assignment/candidates` (active people, name only) for the picker
- Media trash: deleted files leave the library but keep their bytes, can be restored (`POST /api/v1/media/:id/restore`, `POST /api/v1/media/bulk-restore`, Admin → Media → Trash), and are deleted for good by the same daily trash purge and retention setting as content (30 days by default; a file content still references is kept). `GET /api/v1/media?trashed=1` lists the trash, media answers carry `deletedAt`, and stats report the `trashed` count; trashed bytes still count toward the media quota until purged
- API writes can be retried safely: a signed-in `POST`/`PUT`/`PATCH`/`DELETE` with an `Idempotency-Key` header stores its first answer for 24 hours (scoped to that user and application password; the key itself is only kept hashed), and a retry with the same key and request replays it with `Idempotency-Replayed: true` instead of writing twice. The same key with a different request answers 422 `IDEMPOTENCY_KEY_REUSED`, a copy still running answers 409 `IDEMPOTENCY_IN_PROGRESS`, and a malformed key answers 400. Anonymous requests, sign-in/setup, payment webhooks and uploads are never stored, and neither is an answer marked `Cache-Control: no-store` (such as a shown-once webhook secret, an invite link, or a privacy export), so those bodies never reach the database
- Background jobs cannot queue twice or finish twice: a job may carry a `uniqueKey` (the built-in recurring jobs now do), so enqueueing the same key while one is waiting returns the waiting job instead of a copy, even from two servers at once; claiming frees the key so a recurring job can queue its next run. Each claim also gets a lease token, and only the worker holding it can record the outcome — a late worker whose job was re-claimed is dropped even if both claims share a timestamp. The admin job list shows `uniqueKey` (never the lease token)
- Plugin pages: the picture for shared links is no longer printed as a cover by the theme, and cart and checkout fit a narrow theme column
- **Extension API:** `res.file(name, text)` answers a plugin route with a text file (export or feed), the `download` component links to it, a form shows the `message` of its route, and `mayo plugin:check` warns about Node globals that plugin code does not have
- Application passwords can expire: `POST /api/v1/auth/app-passwords` accepts `expiresInDays` (1-3650; omitted = never expires, as before), the list and creation answer carry `expiresAt`, and an expired password is refused like a wrong one. Sessions record last use (`lastSeenAt` in the session list), and `SESSION_IDLE_TIMEOUT_HOURS` (default `0`, off) signs a session out after that many hours without use, even inside `SESSION_TTL_DAYS`
- **Extension API:** `ctx.payments.listCurrencies()` returns the currency codes checkouts may use on this site (needs `payments:checkout`)
- `mayo routes:list [--json]` lists every route in serving order and flags shadowed ones; paged API lists send `Link` headers (`first`/`prev`/`next`/`last`); settings and single-post reads send `ETag`s and answer 304 to `If-None-Match`; webhooks gain `comment_post` and `form_submitted` events (form fields are never sent, only the form and submission ids), a stable delivery `id` in the payload for de-duplication, and a 30-day delivery-log purge
- Admin content list: sorting, status/author/term/date filters, saved views in the address, bulk author and term changes with per-item results, and a trash purge: trashed content is deleted for good after 30 days by default (Admin → Settings → Writing: 7, 30, 90 days or never; trash already older than the setting is deleted on the first daily run after upgrading, so set it to never before upgrading to keep old trash)
- Settings registry and transfer: every setting is catalogued (`docs/configuration.md`, `docs/settings.schema.json`), a banner names `mayo.config` keys changed since boot, and Super Admins can export, import (preview first; a partly invalid file changes nothing), reset and revert settings from Admin → Settings → Export & history or `mayo config:export|import|reset`. Secrets are never exported or imported, and changing the mail or storage account forgets that account's saved password
- **Extension API:** `ctx.storage.delete(key)` removes one storage key (needs `storage`); plugin secret `hosts` in plugin.json tie a `{{secret:name}}` placeholder to exact hosts, and plugin storage/options/private files have per-plugin totals. Storage and option keys must now be 1-128 printable characters without spaces: an existing key with a space can still be read, but no longer written
- `mayo plugin:check` / `mayo theme:check` validate a package folder before packing (also run by `plugin:pack` / `theme:pack`), and `createPluginHarness` in `mayocms/testing` starts a throw-away site with the plugin installed
- Docs: a public "Versions and support" page (semver rules, breaking changes, support windows, end of life, Node.js and databases), a release checklist (`docs/release-checklist.md`), SECURITY.md scope, advisory process and external audit plan, and an end-of-life section in SUPPORT.md. The bug report is now an issue form that asks for the Mayo version and `mayo doctor` output, and the new-issue page links to private security reporting
- Docs: a cookbook page with 30 short how-to answers, privacy policy / terms of use / refund templates matched to what Mayo stores (template, not legal advice), and a list of good first issues (`docs/good-first-issues.md`)
- AI limits: MCP and AI-flagged API calls are rate-limited per application password or user (`AI_RATE_LIMIT_MAX` 30/minute, `AI_RATE_LIMIT_DAILY_MAX` 1000/day, 429 with `Retry-After`); at most 50 AI proposals may be pending (`AI_QUEUE_FULL`), pending proposals expire after 14 days, and approvers are emailed when a proposal arrives
- MCP: resources `mayo://models`, `mayo://schema` and template `mayo://posts/{id}` (same visibility as `get_post`), prompts `review_draft`, `seo_audit` and `alt_text_batch`, editor-only resources/prompts hidden from other callers, real package version in `serverInfo`, cross-site `Origin` refused; CLI `ai:tools`, `ai:call`, `ai:proposals`, `ai:policy` and `ai:audit`
- **Extension API:** theme manifest v2: optional `license`, `tags`, `parent`, `requires`, `supports`, `screenshots`, `settings`, `regions` and `templates` in `theme.json` (kept instead of stripped, unknown fields warn), new uploads must declare a semver `version` (themes installed before v2 keep loading), a published JSON Schema (`docs/themes/theme.schema.json`), and `mayo themes:validate` / `themes:new` / `themes:pack` (pack validates first and prints the sha256)
- **Extension API:** permission `secrets:read` and `ctx.secrets.get(name)` give a plugin its own stored secret (never another plugin's)
- The database address is also read from `POSTGRES_URL` and `MYSQL_URL` (the names hosts set) when `DATABASE_URL` is empty; only the name is logged. Setup says in plain words why a connection failed (wrong password, unknown host, secure connection needed, no right to create tables, database asleep) and no longer offers SQLite on a host whose files are lost on restart (Vercel, AWS Lambda)
- `POST /api/v1/jobs/run` runs scheduled posts and queued jobs once, for hosts with no always-running process. It is off until `CRON_SECRET` (16 or more characters) is set, and needs `Authorization: Bearer <secret>`; two calls at the same moment run a job once. The Vercel cron function uses the same code
- `/metrics` in Prometheus text format (version, uptime, memory, database up, jobs by status, age of the oldest pending job). It is off until `METRICS_TOKEN` (16 or more characters) is set, and then needs `Authorization: Bearer <token>`
- Project governance files: `GOVERNANCE.md`, `SUPPORT.md`, `CODEOWNERS`, an RFC template (`docs/rfcs/`) and a deprecation policy; SECURITY.md now states response targets and the CVE process
- Marketplace catalogue entries can list `yankedVersions`: a yanked release cannot be installed, and an installed yanked version shows a warning with the safe update
- CONTRIBUTING section for plugin and theme authors, and "Plugin request" / "Theme request" issue templates
- RSS feed at `/feed.xml` (newest public posts), advertised by the default and Astro themes
- WordPress import: preview without changing anything, redirects from old addresses, and a count of what was not imported
- **Extension API:** plugins can offer services to each other (`provides.services`, `ctx.services`, permission `services:<plugin>/<name>`), settings can be of type `password`, plugin pages can show content below their forms (`after`), and `text` model fields with `max` above 255 get a large box in the admin
- **Extension API:** themes can call `expandShortcodes(blocks)` before drawing blocks themselves; the free Astro themes do. New guide "The theme and plugin standard"
- OpenAPI 3.1 description of the REST API at `/api/openapi.json`, generated from the routes and checked for drift by a test; new `docs/reference/api-conventions.md`
- Tag-triggered release workflow: SBOM and checksums attached to the GitHub release; npm publishing stays off until the owner approves it
- The release script refuses to run when `[Unreleased]` has no entries
- Permission `settings:server`: lets a custom role see and change server settings (Super Admin always can). New installs only; existing sites need the permission row added first
- Models API: filter operators (`in`, `nin`, `null`, `between`, `contains`), sparse fieldsets (`?fields=`), record `ETag`/`If-Match`, a batch write endpoint, `date` and `multiselect` field types, and field `default`/`help`/`index`. Developer routes gain `name`, `group`, `where`, `validate` and `cache`, plus a unified route table at `GET /api/v1/routes/table`
- Plugin permission `site:session` (a per-plugin visitor id, for carts) and `sections` with pictures on plugin pages
- **Razorpay** as a second payment gateway (hosted Payment Links, signed webhooks, refunds); plugins use the same `ctx.payments` API

### Fixed
- A post asked to be `published` with a future date is now `scheduled` until that date (create, update and bulk publish); before, it was live at once with a future date on it
- Restoring a revision whose featured image or parent has since been deleted (or the image trashed) no longer fails; that reference is dropped, like missing terms already were. A trashed media file also can no longer be set as a featured image
- A scheduled change to a live page is no longer deleted before it is applied: a failure keeps the plan for the next tick, one bad plan does not block the rest, and a post trashed in the meantime is not edited. A scheduled post whose author account is no longer active is held with a visible error instead of going live
- WordPress (WXR) and generic imports decode percent-encoded Gujarati addresses (`wp:post_name`, term nicenames, permalinks) into readable Latin slugs instead of storing an address no route serves
- Duplicating a password-protected post no longer copies its password or sticky flag; the copy is members-only until its visibility is changed
- Bulk delete and the trash purge now clear a post's autosaves, lock, assignment, review comments, scheduled change, expiry and schedule-failure state, and bulk status changes fire `transition_post_status`
- Two-factor rule: until enrolment, a listed role also counts as a visitor on the public site (members-only content, plugin pages), cannot bypass maintenance mode, and cannot see the customiser preview
- Backups: scheduled retention is now grandfather-father-son (last 7 days, 4 weeks, 6 months; at most 17), a failed offsite copy is recorded and retried hourly instead of being lost, and `GET /api/v1/tools/backups` reports destination health and pending copies. New disaster-recovery runbook in `docs/disaster-recovery.md`
- Password reset, invitation, email verification and email-change links are consumed with one conditional update, so two requests sent at the same moment with the same link can no longer both succeed on PostgreSQL or MySQL
- AI tools `list_routes` and `get_audit_events` are now listed (REST, CLI `ai:tools`, Admin → AI) as needing `settings:manage`, the permission they already required; they were shown as open to any signed-in user. Access is unchanged
- Erasing a person also takes their name out of editorial assignments, review comments and edit locks; the personal-data export lists their assignments and review comments
- Public pages no longer read every stored autosave to find the site languages
- The JSON export leaves out autosaves, edit locks, assignments and review comments, and plugins cannot read them as options
- Background jobs: with several workers on MySQL or MariaDB, a worker that loses a job to another one takes the next job instead of stopping early
- Admin: the Sign Out button is no longer cut off on a phone
- Forms of signed-in visitors and the cookie notice were refused with 403 (`Referrer-Policy` is now `same-origin`)
- CSV, JSON, Markdown, feed and Ghost import: two different posts of a file whose addresses end up alike (`Hello!` and `Hello?`) are both imported; before, the second one was skipped
- OpenAPI description: 27 operations that need a sign-in were listed as public and one public webhook as signed in; optional sign-in, `201` answers, file uploads and request bodies are now described too. A test calls every operation and compares

## [0.1.0] - 2026-12-13

First public beta: `npm create mayo@latest`. It contains everything listed below, and also:

- Owner-only models, record events, record writes from controllers, and plugin forms rendered by Mayo
- Publishing and changes to live content by an AI client need approval, also in direct mode
- Two-factor secrets are encrypted at rest; a tighter plugin HTML sanitiser and sandbox
- Fixes for content loss through the WordPress API, and for plugin posts and timeouts
- Faster listings, search and command line; the sitemap lists every published post
- PostgreSQL and MySQL backups are written and restored in batches; clean shutdown; paged user list
- Known limits: PostgreSQL and MySQL are experimental, upgrades between releases are not yet proven on real sites, and the plugin sandbox limits damage but is not full isolation

### Added
- Free theme **MAC** (MIT plus the original template's MIT notice): agency landing page ported from the MAC Astro template by Hummingbird UI, installed from the Marketplace
- Built-in AI assistant, bring your own key: Admin → AI Assistant chat and `mayo ai "<prompt>"`, with any OpenAI-compatible chat-completions endpoint (configurable base URL, works with local servers) or the Anthropic Messages API, via plain `fetch`. The model gets the site's system prompt and the AI tools; the tool loop runs on the server through the AI policy, proposals and audit log. Limits per turn (tool steps, tokens, timeout) and per user per minute. Settings in Admin → AI Policy & Log → Assistant
- `MAYO_SECRET_KEY`: secret in `.env` used to encrypt stored secrets (the assistant's API key, AES-256-GCM); the key is never returned (last 4 characters only), logged or put into the AI context
- AI tool registry: one typed set of tools (zod input/output schemas, read or write, required permission) used by MCP, the new `GET /api/v1/ai/tools` / `POST /api/v1/ai/tools/:name`, the CLI (`mayo ai:tool`) and the admin. New write tools `update_site_settings` and `create_model`
- AI Proposals: write tools called by an AI client (MCP, `X-Mayo-AI: 1`, an application password named "AI …", `mayo ai:tool --ai`) create a proposal with a before/after diff instead of writing. Admin → AI Proposals approves (re-checks the approver's permissions, refuses stale targets, backs up before schema changes, applies in a transaction), rejects with a note or undoes an applied change when the target has not changed since
- AI policy per site and per role (off, read only, proposals, direct writes for low-risk tools; default proposals) and an audit log of every AI tool call and review, in Admin → AI Policy & Log and `/api/v1/ai/policy`, `/api/v1/ai/audit`
- Prompt-injection defences: site content reaches an AI only as data (JSON results with an untrusted-data notice; the context, AGENTS.md and system prompt neutralise injection markers, cap sizes and quote site data after the rules); stored content is unchanged

### Changed
- AI clients (see above) can no longer write through other API endpoints (403 `AI_WRITE_REFUSED`); MCP write tools create proposals unless the AI policy is set to direct

### Fixed
- The AI site context showed an empty tagline (it read the wrong setting)
- Theme API (`mayocms/theme`): `getTerms(taxonomy, { postId? })`, `getAlternates(postId, origin)`, `ThemePost.blocks` and `ThemePost.featuredImageUrl`, and the block rendering, contrast and font helpers themes need to render stored blocks themselves
- Astro themes using the generated router now get `<html lang>` (`Astro.locals.mayoLang`), hreflang alternates in `<MayoHead />` and the `Link` / `Content-Language` headers, like the default theme

### Fixed
- Uploading a damaged image (or one over the pixel limit) now returns 400 `INVALID_IMAGE` instead of a 500 error
- Admin sidebar brand button: its accessible name now contains its visible text (WCAG 2.5.3 Label in Name)

### Security
- Fixed: after a sandboxed plugin process crashed and restarted, its hooks, filters and slots kept timing out (replies went to the old process's call table)
- Plugin output from the `wp_head` / `wp_footer` filters is now sanitised before themes print it (it was documented as sanitised but was not)

### Fixed
- PostgreSQL: saving a post with custom fields failed with a 500 (`post_custom_fields.id` had no value)
- PostgreSQL and MySQL / MariaDB: new users, posts, terms and media got no WordPress id (`wp_id`), so `/wp-json/wp/v2` could not find them; new migrations backfill existing rows and assign ids on insert (PostgreSQL trigger, MySQL `AUTO_INCREMENT`)

### Added
- Opt-in anonymous install telemetry (off by default): checkbox in the setup wizard and Settings → Privacy with the exact JSON preview; weekly from the lease-holding server only; coarse, anonymous data (versions, OS, database, bucketed counts, theme type, feature flags); `MAYO_TELEMETRY=off` forces it off, `MAYO_TELEMETRY_URL` sets the endpoint. See SECURITY.md, "Telemetry"
- Model Builder computed fields (`type: 'computed'`, `expression`): a small safe expression language (field names, arithmetic, comparisons, `&&`/`||`/`!`, `a ? b : c`, `concat`, `upper`, `lower`, `round`, `min`, `max`, `len`, `coalesce`, `if`), checked when the model is saved (unknown fields, cycles, type errors → 400) and evaluated on every read (REST, WP endpoints, theme API, `ctx.models`, no-code routes, admin); read only and not filterable/sortable; typed in `generate:types`
- Model `publish` permission (`model:<slug>:publish`, granted to super-admin, admin and editor; added to existing models on the next start) and **Publishable** models with a built-in `draft`/`published` status: only publishers can publish or unpublish, and readers without update permission see published records only on every read surface
- Full backups on PostgreSQL and MySQL: logical `*.json.gz` backups (every core, Model Builder, no-code route and model table, manifest with dialect, migration count, row counts and sha256) in Tools → Backups, the backup API, the scheduler and `mayo backup` / `backup:restore`; restore works into any engine, checks the counts and runs in one transaction on SQLite and PostgreSQL. The Model Builder's pre-change backup on PostgreSQL/MySQL is now such a full backup (was a JSON copy of the model's own tables)
- Table block in the editor (`/table` or toolbar: 3 x 3 with a header row; add/delete row and column, toggle header row, delete table; Escape moves from the table to its tools). Validated server-side (only table → row → cell structure; `colspan`/`rowspan` 1–20, `colwidth` array, `align`), rendered as a semantic `<table>` with `<thead>`/`scope` in the default theme (scrollable, focusable, labelled region), the WP REST API and WXR export; Gutenberg `core/table` and classic HTML tables are imported
- Browser tests (`npm run test:e2e`, Playwright): automated axe WCAG 2.2 AA check of the public site and admin (serious/critical violations fail) and login / publish / media / Customise flows; CI `e2e` job; `CI_E2E=1 npm run ci:local`
- Tests that every SQLite migration keeps existing data, and that an expired session gets 401 over HTTP
- MCP `accessibility_audit` tool and `GET /api/v1/tools/accessibility-audit`: WCAG 2.2 checks of published content without a browser (alt text, heading order, link/button names, table headers, frame titles, form labels, brand colour contrast, site language), per post with WCAG criterion, severity and fix, paginated; editors see everything, authors and contributors their own posts
- Generated site context for AI tools: `GET /api/v1/ai/context` (JSON or `?format=markdown`), the richer `mayo://context` MCP resource and a new `mayo_system_prompt` MCP prompt from one builder; `mayo ai:context` writes the site's `AGENTS.md` and Mayo keeps a generated one up to date after model, post type, route, plugin or theme changes (never overwriting a hand-written file)
- `npm run test:postgres` / `npm run test:mysql`: the whole test suite on PostgreSQL or MySQL / MariaDB (each test file gets its own database); CI runs it on PostgreSQL 16, MySQL 8.0 and MariaDB 11.4
- `npm run ci:local`: runs the full CI check list (optionally PostgreSQL via `CI_POSTGRES_URL` and MySQL via `CI_MYSQL_URL`) on your own machine
- `mayocms` core package and `create-mayo` zero-dependency site scaffolder (`npm create mayo@latest`)
- Express 5 + Astro 7 SSR + React admin dashboard + SQLite (`better-sqlite3` + Drizzle ORM)
- Visual setup wizard (`/setup`) with Argon2id hashing and automatic migrations (`mayo start`)
- WordPress-compatible REST API (`/wp-json/wp/v2`) with monotonic `wp_id` sequences and `/api/v1`
- Dynamic custom post types, taxonomies, TipTap block editor, Sharp media pipeline, and FTS5 search
- Isolated child-process plugin runtime with Node `--permission` model and host-routed `ctx.http.fetch` SSRF/redirect protection
- WXR importer, passkeys, application passwords, and MCP endpoint
- Two-factor login with authenticator apps (TOTP), password reset by email (zero-dependency SMTP), signed draft preview links
- Background jobs, webhooks (HMAC), database backup/restore, S3-compatible storage, multilingual content, Gutenberg import
- Rate limiting on public endpoints, `TRUST_PROXY`, hardened passkey verification
- Working `scaffold:theme` / `scaffold:plugin` starters and typed plugin API (`mayocms/plugin`)
- Site data kept in its own folder (`site/` when running from the repo); CI tests a real `create-mayo` install on Windows, macOS and Linux
- `mayo.config.ts` (or `.js`/`.mjs`) in the site folder with `defineConfig()` from `mayocms`; `create-mayo` writes a starter
- Developer MVC in the site folder: `routes.ts`, `controllers/`, `middleware/` (built-in `auth`, `member`, `role:<role>`, `rateLimit`), `views/` (see docs/developer-guide.md)
- `make:controller`, `make:middleware`, `make:view`, `make:migration`; `db:migrate` also runs the site's `migrations/*.sql`
- `db:switch` copies a site between SQLite and PostgreSQL (experimental) and updates `.env`
- Experimental MySQL 8.0+ / MariaDB 10.6+ support (`DATABASE_CLIENT=mysql`, `mysql2` driver): own migrations, FULLTEXT search, setup wizard choice behind `MAYO_EXPERIMENTAL_MYSQL=1`, `db:switch --to mysql`, CI job
- Live theme customiser (Admin → Customise): preview site title, tagline, colour, logo and header menu before publishing
- Model Builder (Admin → Models): models with their own tables (text, rich text, number, decimal, boolean, date/time, select, media, JSON, slug, email, URL, belongsTo, manyToMany), validation (required, min/max, pattern, unique), REST `/api/v1/models/:model` with per-model role permissions, generated admin list/edit screens, `getModelRecords`/`getModelRecord` theme API and `ctx.models`, `make:model --table`, model types from `generate:types`; renames/removals show the impact, need confirmation and take a backup first
- No-code routes: update (PUT/PATCH) and delete routes for model records, "redirect if" rules (signed in, not signed in, role, query parameter), plugin route actions (`routes:action` permission, `ctx.routes.action`), and a "custom code" button that downloads a plugin skeleton for a route
- Code-owned models: `models/*.ts` with `defineModel()` from `mayocms`, applied at startup through the Model Builder (read-only in the admin); destructive file changes wait for `mayo models:sync --confirm`; `make:model <Name> --file`
- Hot reload in development (`NODE_ENV` not `production`, or `mayo dev`): `routes.ts`, `controllers/`, `middleware/`, `views/` and `models/` reload on save without a restart; a broken file keeps the previous router
- `db:switch` also copies Model Builder data (`mayo_models`, `mayo_model_changes`, model and join tables) and no-code routes (`mayo_routes`)
- WordPress-style read endpoints for models: `/wp-json/wp/v2/<model>` and `/<model>/<id>` with `X-WP-Total` / `X-WP-TotalPages`
- Model slugs that are WordPress REST names (`posts`, `tags`, `comments`, …) are now refused when a model is created or renamed
- No-code routes (Admin → Routes): list, show, page, redirect, form (create) and JSON routes for models and pages, generated or site `views/` templates, rules (signed-in only, login redirect, roles, members-only fields, rate limit, cache TTL, CORS, custom headers), stored in `mayo_routes`, live on save (also across servers with `MAYO_SHARED_STATE=db`), conflicts checked at save time
- Extension API: `site:render` permission and `ctx.site.render(slot, fn)` public-site slots (`head`, `body:start`, `body:end`, `post:after-content`); `getSlot()` in `mayocms/theme`
