# Changelog

All notable changes to Mayo are documented here. Versions follow [semver](https://semver.org); while Mayo is 0.x, minor versions may contain breaking changes (listed under **Breaking**). Add your change under `## [Unreleased]` in the same PR; `npm run release -- <version>` dates it.

## [Unreleased]

### Added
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
