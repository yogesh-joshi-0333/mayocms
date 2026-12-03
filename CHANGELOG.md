# Changelog

All notable changes to Mayo are documented here. Versions follow [semver](https://semver.org); while Mayo is 0.x, minor versions may contain breaking changes (listed under **Breaking**). Add your change under `## [Unreleased]` in the same PR; `npm run release -- <version>` dates it.

## [Unreleased]

### Security
- Plugin output from the `wp_head` / `wp_footer` filters is now sanitised before themes print it (it was documented as sanitised but was not)

### Fixed
- PostgreSQL: saving a post with custom fields failed with a 500 (`post_custom_fields.id` had no value)
- PostgreSQL and MySQL / MariaDB: new users, posts, terms and media got no WordPress id (`wp_id`), so `/wp-json/wp/v2` could not find them; new migrations backfill existing rows and assign ids on insert (PostgreSQL trigger, MySQL `AUTO_INCREMENT`)

### Added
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
- No-code routes (Admin → Routes): list, show, page, redirect, form (create) and JSON routes for models and pages, generated or site `views/` templates, rules (signed-in only, login redirect, roles, members-only fields, rate limit, cache TTL, CORS, custom headers), stored in `mayo_routes`, live on save (also across servers with `MAYO_SHARED_STATE=db`), conflicts checked at save time
- Extension API: `site:render` permission and `ctx.site.render(slot, fn)` public-site slots (`head`, `body:start`, `body:end`, `post:after-content`); `getSlot()` in `mayocms/theme`
