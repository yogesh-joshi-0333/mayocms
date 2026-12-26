# Mayo

**The CMS you know, rebuilt in modern JavaScript.**
Posts, pages, themes and plugins, in one Node.js process with no PHP and no database server to set up.

[![CI](https://github.com/yogesh-joshi-0333/mayocms/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yogesh-joshi-0333/mayocms/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js 24 or 26](https://img.shields.io/badge/node-24%20%7C%2026-339933.svg)
![Status: beta](https://img.shields.io/badge/status-beta-f5b700.svg)

[Website](https://mayo.devyogesh.com) · [Documentation](https://mayo.devyogesh.com/docs/) · [Developer guide](docs/developer-guide.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

> [!WARNING]
> **Beta: Mayo is under active development and not ready for production sites.** Features, APIs, the theme and plugin format and the database schema can still change. Try it and [report issues](https://github.com/yogesh-joshi-0333/mayocms/issues), but keep backups.

![The Mayo admin dashboard](docs/site/homepage/img/admin-dashboard.webp)

## Contents

- [Quick start](#quick-start)
- [Features](#features)
- [For developers](#for-developers)
- [Architecture](#architecture)
- [Security](#security)
- [Documentation](#documentation)
- [Limitations](#limitations)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

## Quick start

One line installs, builds and starts Mayo in a `mayo` folder in your home folder.

**macOS and Linux**

```bash
curl -fsSL https://mayo.devyogesh.com/install.sh | sh
```

**Windows** (PowerShell)

```powershell
irm https://mayo.devyogesh.com/install.ps1 | iex
```

Then open `http://localhost:4444/setup` and enter the **setup code** printed in the terminal (also saved as `data/setup-token` in the site folder). Start it again later with `~/mayo/start.sh` (Windows: `mayo\start.cmd`).

The installer needs no administrator rights and changes nothing outside that folder. If neither Node.js 24 nor 26 is installed, it downloads the official build into the folder and verifies its checksum. Set `MAYO_DIR` to install somewhere else, or `PORT` for another port. You can read the scripts first: [install.sh](docs/site/homepage/install.sh), [install.ps1](docs/site/homepage/install.ps1).

### Try it online (free)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fyogesh-joshi-0333%2Fmayocms&project-name=my-mayo-site&repository-name=my-mayo-site&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22public%22%7D%5D)

One click puts your own Mayo on Vercel with a free Neon Postgres database and Vercel Blob for images. You need free Vercel and GitHub accounts, but no server. Vercel asks for no secrets: copy the setup code from the build log, open `/setup` on your new site and enter it. Follow the [step-by-step guide](https://mayo.devyogesh.com/docs/deploy/vercel/). Vercel's free plan is for personal, non-commercial sites.

### Manual install

You need **Node.js 24 or 26** (`^24.11.0 || ^26.13.0`; check with `node -v`) and Git. CI tests Windows, macOS and Linux.

```bash
git clone https://github.com/yogesh-joshi-0333/mayocms.git
cd mayocms
npm install
npm run build
npm start
```

`npm install` may print a few "known weaknesses" (npm audit) and old-package notices. They come from build tools and do not stop the install; Mayo's CI runs `npm audit` when dependencies change and on every full run, and fails on high-severity issues in what ships to production. Do not run `npm audit fix --force` on a live site: it can upgrade packages across major versions.

Open `http://localhost:4444/setup` and follow the setup wizard. It asks for the **setup code** printed in the terminal when Mayo started (also saved as `data/setup-token` in the site folder), so nobody else who can reach the server can install it first.

- **Another port:** `npm start -- --port 5000`, or set `PORT` in `.env`.
- **Your data** (database, uploads, themes and plugins) is stored in `site/`, which git ignores. Set `MAYO_SITE_DIR` to use another folder. Older versions used `packages/core/data` and `packages/core/uploads`; Mayo warns if it finds data there.
- Mayo is not on npm yet. After the first release, new sites will be created with `npm create mayo@latest my-site`.

## Features

| | |
|---|---|
| **Writing** | Block editor, revisions, previews, scheduled publishing, media library with WebP images, SEO fields |
| **Design** | One-click themes, customiser with draft preview, drag-and-drop visual editor, Theme Builder (header, footer and archive designs need theme support), theme file editor |
| **Content modelling** | Custom post types and fields, Model Builder with real database tables, no-code routes |
| **People** | Six built-in roles and custom roles, passkeys, two-factor login, application passwords |
| **Extending** | Sandboxed plugins with hooks, filters, REST routes and admin pages; Astro or HTML themes |
| **Integrations** | `/api/v1`, a compatibility API at `/wp-json/wp/v2`, content import from standard export (WXR) files, webhooks, MCP |
| **Commerce** | Stripe Checkout for one-time and subscription payments, refunds, signed webhooks ([guide](docs/payments.md)) |
| **Operations** | Database backups, background jobs, page cache, redirects, sitemap, white-label admin |
| **AI (optional)** | Assistant with your own API key; by default, AI changes wait for a person to approve them |

| Block editor | Theme Builder |
|---|---|
| ![Editing a post](docs/site/homepage/img/admin-editor.webp) | ![Theme Builder](docs/site/homepage/img/admin-theme-builder.webp) |

### Themes and plugins

- **Free themes:** nineteen are in the `free-themes/` folder of this repository, for example MAC, Cadence, Folio, Hearth and Press (install one from its folder or a ZIP). A smaller set is also listed in Admin → Marketplace; the list there is the one that counts.
- **Free plugins:** Mayo SEO, Social Share and Related Posts are in Admin → Marketplace; more (for example FAQ, Gallery, Newsletter and Cookie consent) are in the `free-plugins/` folder of this repository.
- **Premium themes** are sold on the website: https://mayo.devyogesh.com/themes/

Packages in the official catalogue are signed and verified before install.

## For developers

```bash
npm run cli -- make:model product --fields "price:number!,size:select(s|m|l)"   # content type and fields
npm run cli -- make:theme my-theme                 # working HTML template theme
npm run cli -- make:plugin my-plugin               # sandboxed plugin starter
npm run cli -- make:controller ShopController      # controllers, middleware, views, routes.ts
npm run cli -- db:switch --to postgres --url postgres://…   # move a site to PostgreSQL (experimental)
npm run cli -- --help                              # all commands
```

A plugin declares what it needs, and an administrator approves it:

```js
// permissions: "hooks:save_post", "rest:register"
module.exports = {
  register(ctx) {
    ctx.hooks.on('save_post', async (post) => {
      // react to a saved post
    });

    const router = ctx.createRouter();
    router.get('/hello', (req, res) => res.json({ ok: true }));
    ctx.mountApiRouter('/', router);
  },
};
```

`GET` plugin routes are public unless you protect them with `{ auth }`; write routes (`post`, `put`, `patch`, `delete`) must always pass `{ auth }` (`'public'`, `'user'` or a permission). The full contract is in [docs/extension-api.md](docs/extension-api.md).

### Working on Mayo

| Command | What it does |
|---|---|
| `npm run build` | Build the admin, the server and the default theme (do this before testing) |
| `npm test` | Unit and integration tests |
| `npm run test:e2e` | Browser and accessibility tests |
| `npm run test:postgres` / `npm run test:mysql` | The test suite against a database server |
| `npm run typecheck` / `npm run lint` | Static checks |

## Architecture

One Node.js process serves everything:

| Part | Built with |
|---|---|
| HTTP server and REST APIs | Express 5, zod validation |
| Public site (server-rendered) | Astro 7 |
| Admin | React, Tailwind, TipTap |
| Database | SQLite by default (Drizzle ORM); PostgreSQL and MySQL/MariaDB experimental |
| Plugins | A separate Node.js process with the permission model and a JavaScript sandbox |

```
packages/core           the CMS (package "mayocms")
packages/create-mayo    site scaffolder, for after the npm release
free-themes, free-plugins
docs                    guides; docs/site is the website and documentation site
```

## Security

- Argon2id password hashing, two-factor login, passkeys and rate limits.
- A Content Security Policy that blocks inline scripts, and a same-origin check against cross-site requests.
- Third-party plugins cannot write files, and reach only the network hosts an administrator approves.
- Uploaded themes and plugins are scanned; official marketplace packages are signed.

Limits to know: the plugin sandbox is defence in depth, not a hard boundary against deliberately malicious code, so install only plugins you trust. Mayo has not completed an external security audit, Astro themes run inside the server process (install only themes you trust), and a plugin you allow to change content can change it.

**Report vulnerabilities privately**, as described in [SECURITY.md](SECURITY.md).

## Documentation

| Topic | Link |
|---|---|
| Install and first steps | [Getting started](https://mayo.devyogesh.com/docs/getting-started/) |
| Themes | [Theme guide](https://mayo.devyogesh.com/docs/themes/) |
| Plugins | [Plugin guide](https://mayo.devyogesh.com/docs/plugins/) · [Extension API](docs/extension-api.md) |
| Building apps | [Developer guide](docs/developer-guide.md) |
| Payments | [Stripe payments](docs/payments.md) |
| Coming from another CMS | [Migration cheat sheet](docs/plugins/migration-cheat-sheet.md) |

## Limitations

- **Beta software:** expect bugs and breaking changes until v1.0. Back up your site folder before every update (the built-in backups cover the database only).
- **Themes and plugins:** Themes and plugins made for PHP-based systems do not run. Themes must be built for Mayo.
- **Marketplace:** free items install; paid items need a licence key from the website.
- **Databases:** SQLite is recommended. PostgreSQL and MySQL 8.0+ / MariaDB 10.6+ are **experimental**: tested in CI, not yet on real sites. Enable them with `MAYO_EXPERIMENTAL_POSTGRES=1` or `MAYO_EXPERIMENTAL_MYSQL=1`. Some raw database tools need SQLite ([details](docs/developer-guide.md#databases)).
- **Payments:** Stripe only, and new. Test with Stripe test keys before taking real money.
- **Several servers:** one process per site by default. To run several against one database, set `MAYO_SHARED_STATE=db` ([details](SECURITY.md)).
- **Email:** password-reset email needs `SMTP_*` settings. Without them, use `npm run cli -- user:reset-password`.
- **Reverse proxy:** set `TRUST_PROXY` (see `packages/core/.env.example`).
- **Telemetry:** off by default. If you opt in, a small anonymous report is sent weekly; `MAYO_TELEMETRY=off` forces it off.

## Troubleshooting

| You see | Fix |
|---|---|
| `npm error engine Unsupported engine … Required: {"node":"^24.11.0 || ^26.13.0"}` | Install Node 24 or 26 (with nvm: `nvm install 26 && nvm use 26`), then `npm install` again. |
| `A native module was built for a different Node.js version` | Run `npm rebuild` with the Node version you start Mayo with, then `npm start`. |
| `port 4444 is already in use` | `npm start -- --port 5000`, or set `PORT` in `.env`. |

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: every change needs a test, and must work on Windows, macOS and Linux.

## License

[MIT](LICENSE).

The paid themes (Studio, Journal, Launch, Practice, Bistro) are sold separately under their own licence and are not part of this repository.

Mayo is an independent project and is not affiliated with any other CMS or company.
