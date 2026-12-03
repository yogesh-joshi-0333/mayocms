# Mayo

> [!WARNING]
> **Beta: Mayo is under active development and not ready for production sites.** Features, APIs, the theme and plugin format and the database schema can still change, and there may be bugs and missing features. Try it, test it and [report issues](https://github.com/yogesh-joshi-0333/mayocms/issues), but keep backups and do not rely on it for important sites yet.

An open-source, WordPress-style CMS built with Express 5, Astro 7 SSR, React, and SQLite.

**Website:** https://mayo.devyogesh.com · **Docs:** https://mayo.devyogesh.com/docs/

## Quick Start

> Mayo is in beta (pre-release) and not yet published to npm. Run it from a clone with **Node.js 26** (check with `node -v`; with nvm: `nvm use 26`):

```bash
git clone https://github.com/yogesh-joshi-0333/mayocms.git
cd mayocms
npm install
npm run build
npm start
```

Then open `http://localhost:4444/setup` to complete the visual setup wizard.
To use another port: `npm start -- --port 5000` (or set `PORT` in `.env`). If the port is busy, Mayo asks you for another one when started from a terminal.

Site data (SQLite database, uploads, uploaded themes and plugins) is stored in `site/` at the repo root, which git ignores. Set `MAYO_SITE_DIR` to use another folder. (Older versions used `packages/core/data` and `packages/core/uploads`; Mayo prints a warning if it finds data there, and you can move those folders into `site/`.)

Works on Windows, macOS and Linux (CI runs on all three).

After the first release, new sites will be created with `npm create mayo@latest my-site`.

### Command line

```bash
npm run cli -- make:model product --fields "price:number!,size:select(s|m|l)"   # content type + fields
npm run cli -- make:theme my-theme        # working HTML template theme
npm run cli -- make:plugin my-plugin      # sandboxed plugin starter (typed, with permissions)
npm run cli -- make:controller ShopController   # MVC: controllers/, middleware/, views/, routes.ts
npm run cli -- db:switch --to postgres --url postgres://…   # move a site's data to PostgreSQL (experimental)
npm run cli -- db:switch --to mysql --url mysql://…         # or to MySQL / MariaDB (experimental)
npm run cli -- --help                     # all commands
```

Developers can add `mayo.config.ts`, a `routes.ts` route table, controllers, middleware, views and SQL migrations to the site folder: see [docs/developer-guide.md](docs/developer-guide.md).

## Features

- **Visual Setup Wizard** (`/setup`) with Argon2id password hashing and automatic SQLite migrations
- **WordPress-Compatible REST API** (`/wp-json/wp/v2`) alongside a modern `/api/v1` API
- **Dynamic Content & Taxonomies** with custom post types, custom fields, revisions, and FTS5 full-text search
- **Block Editor (TipTap)** with autosave, media library, and WebP/image resizing via Sharp
- **Role-Based Access Control** (super-admin, admin, editor, author, contributor, subscriber) + passkeys, two-factor login (authenticator apps), password reset by email & application passwords
- **Theme & Plugin System** with ZIP upload, runtime hot-swap, and isolated child-process plugin execution
- **WordPress (WXR) Importer** and MCP endpoint support
- **Visual editor like Elementor:** drag-and-drop page designs and a **Theme Builder** (one design for all blog posts, all pages, the header, the footer and the blog archive, with live post title / content / featured image / menu / form widgets); give any single post or page its own design
- **Free plugins** in the marketplace (signed): **Mayo SEO** (verification codes, social tags, no-index for search pages), **Social Share** (plain share links), **Related Posts**
- **Free themes** in the marketplace: MAC, Business, Landing, Magazine, Portfolio (editable source)

## Current Limitations (beta)

- **Beta software:** expect bugs and breaking changes until v1.0. Back up your site folder before every update.
- **Marketplace:** the theme and plugin marketplace is not live yet.
- **Themes:** only themes built for Mayo (HTML templates with Mayo placeholders or Astro themes using `mayocms/theme`) can show your posts and pages. There is no theme file editor or visual theme editor yet.

- **Database:** SQLite is the default and recommended database. PostgreSQL and MySQL 8.0+ / MariaDB 10.6+ are **experimental**: they install and pass smoke tests in CI, but they have not been tested on real sites yet. Enable them in `/setup` with `MAYO_EXPERIMENTAL_POSTGRES=1` or `MAYO_EXPERIMENTAL_MYSQL=1` (or set `DATABASE_CLIENT` + `DATABASE_URL`); backups work on every engine (logical `.json.gz` backups on PostgreSQL/MySQL); some raw database tools still need SQLite. See [docs/developer-guide.md](docs/developer-guide.md#databases) for MySQL notes.
- **Several servers:** one Mayo process per site by default. To run several against one database, set `MAYO_SHARED_STATE=db` (see `SECURITY.md`, "Running more than one server").
- **Email:** configure SMTP (`SMTP_*` in `.env`) for password-reset emails; without it, reset passwords with the CLI (`npm run cli -- user:reset-password`).
- **Not on npm yet:** run from a clone as shown above.
- **Telemetry:** off by default. If you opt in (setup wizard or Settings → Privacy), Mayo sends a small anonymous report once a week; `MAYO_TELEMETRY=off` forces it off. What is sent: `SECURITY.md`, "Telemetry".
- Behind a reverse proxy, set `TRUST_PROXY` (see `packages/core/.env.example` and `SECURITY.md`).

## Troubleshooting

| You see | Fix |
|---|---|
| `npm error engine Unsupported engine … Required: {"node":">=26.13.0 <27"}` | You're on an older Node.js. Install Node 26 (with nvm: `nvm install 26 && nvm use 26`; the repo's `.nvmrc` says 26), then `npm install` again. |
| `A native module was built for a different Node.js version` | You switched Node versions after installing. Run `npm rebuild` with Node 26, then `npm start`. |
| `port 4444 is already in use` | `npm start -- --port 5000`, or set `PORT` in `.env`. |

## Requirements

- **Node.js 26 LTS** (`>=26.13.0 <27`)

## Links

- Website: https://mayo.devyogesh.com
- Documentation: https://mayo.devyogesh.com/docs
- Repository: https://github.com/yogesh-joshi-0333/mayocms

## License

MIT — see [LICENSE](./LICENSE).

Exception: the first-party premium themes in [`premium-themes/`](./premium-themes/) are **not** MIT. They are paid marketplace products under a commercial licence ([premium-themes/LICENSE-COMMERCIAL](./premium-themes/LICENSE-COMMERCIAL)) and are not part of the `mayocms` npm package.
