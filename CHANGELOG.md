# Changelog

All notable changes to Mayo will be documented in this file.

## [0.1.0] - Unreleased

### Added
- `mayocms` core package and `create-mayo` zero-dependency site scaffolder (`npm create mayo@latest`)
- Express 5 + Astro 5 SSR + React admin dashboard + SQLite (`better-sqlite3` + Drizzle ORM)
- Visual setup wizard (`/setup`) with Argon2id hashing and automatic migrations (`mayo start`)
- WordPress-compatible REST API (`/wp-json/wp/v2`) with monotonic `wp_id` sequences and `/api/v1`
- Dynamic custom post types, taxonomies, TipTap block editor, Sharp media pipeline, and FTS5 search
- Isolated child-process plugin runtime with Node `--permission` model and host-routed `ctx.http.fetch` SSRF/redirect protection
- WXR importer, passkeys, application passwords, and MCP endpoint
