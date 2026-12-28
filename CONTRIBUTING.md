# Contributing to Mayo

Thank you for contributing to Mayo!

## Local Setup

Requirements: **Node.js 24 or 26 LTS** (`^24.11.0 || ^26.13.0`, see `.nvmrc`).

```bash
npm install
npm run build
npm run dev
```

## Running Checks & Tests

```bash
npm run typecheck
npm test
# the same suite on PostgreSQL or MySQL / MariaDB (DATABASE_URL = a server whose user can CREATE DATABASE):
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/mayo_test npm run test:postgres
DATABASE_URL=mysql://user:pass@127.0.0.1:3306/mayo_test npm run test:mysql
```

Before merging a pull request, run the full CI check list locally:

```bash
npm run ci:local
# add the full suite on PostgreSQL and/or MySQL / MariaDB (the users need CREATE DATABASE: every test file
# gets its own database next to the URL's; add DATABASE_SWITCH_MYSQL_URL for the db:switch round trip, it drops and recreates that database):
CI_POSTGRES_URL=postgres://user:pass@127.0.0.1:5432/mayo_test npm run ci:local
CI_MYSQL_URL=mysql://user:pass@127.0.0.1:3306/mayo_test npm run ci:local
# and/or the Playwright browser tests:
CI_E2E=1 npm run ci:local
```

### Browser (end-to-end) tests

`packages/core/tests/e2e/*.e2e.ts` run in Chromium with the Playwright test runner (not vitest). They use the built site, so build first:

```bash
npx playwright install chromium   # once; on Linux CI add --with-deps
npm run build
npm run test:e2e
```

`tests/e2e/global-setup.ts` starts Mayo from `dist` on a temporary site folder and a free port, installs it through the setup API, creates a post (with a table) and a page, and saves an admin session. The suite then:

- runs axe (WCAG 2.2 AA tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) on the public home, post, page, search, 404, member login and sign-up pages and on every main admin screen (login, dashboard, posts, editor with a table, media, settings, users, themes, plugins, menus, forms, models, routes, customise). **Serious and critical violations fail the test**; moderate and minor ones are printed as warnings and added to the test annotations. Fix the product, don't disable rules.
- runs basic flows: log in, create and publish a post (keyboard slash menu + table tools) and see it on the site, upload media, change the site colour in Customise.

On failure, traces are saved in `packages/core/test-results/` (open with `npx playwright show-trace <trace.zip>`). Add a page to the list in `accessibility.e2e.ts` when you add a screen.

It runs the same steps as `.github/workflows/ci.yml` (lint, build, typecheck, tests, coverage, the `create-mayo` install test, `npm audit`, and optionally PostgreSQL and MySQL) on your own OS. Use it when GitHub Actions is unavailable; it cannot cover the other operating systems.

## Plugin and theme authors

You do not need to change Mayo's core to extend it. A plugin or theme lives in its own folder and is installed from a ZIP.

1. **Start from a scaffold:** `npm run cli -- scaffold:plugin <slug>` or `npm run cli -- scaffold:theme <slug> [--astro]` (in an installed site: `npx mayo scaffold:plugin <slug>`). The starter installs, activates and passes the security scanner as it is.
2. **Follow the guides:** first [the theme and plugin standard](docs/site/src/content/docs/develop/theme-plugin-standard.mdx) (every theme must work with every plugin), then [Your first plugin in 30 minutes](docs/site/src/content/docs/plugins/first-plugin.mdx), [Build a theme in 30 minutes](docs/site/src/content/docs/themes/build-a-theme.mdx), and the contract in [docs/extension-api.md](docs/extension-api.md) (manifest fields, permissions, `ctx`, hooks, filters, template hierarchy). Every hook, permission and theme function is listed in the [plugin API reference](docs/site/src/content/docs/reference/plugin-api.mdx).
3. **Test it:** `mayocms/testing` starts a throw-away site in a temp folder and installs your plugin, so you can call its hooks and routes from Vitest ([Test your plugin](docs/site/src/content/docs/plugins/testing.mdx)).
4. **Pack it:** `npm run cli -- plugin:pack <dir>`, `npm run cli -- theme:pack <dir>` (HTML themes) or `npm run cli -- theme:build <dir>` (Astro themes) makes the ZIP a site owner uploads. Signing (`marketplace:sign`) and the listing rules are in [Package and publish](docs/site/src/content/docs/plugins/package-and-publish.mdx).
5. **Pass review:** the automatic scan and the human checklist are in [Review guidelines](docs/site/src/content/docs/plugins/review-guidelines.mdx). Ask only for the permissions you use; never ask a site owner to turn off the sandbox or the CSP (no inline scripts).

**Contributing to the free collection** (`free-plugins/`, `free-themes/`, MIT): one plugin or theme per pull request, with a `README.md`, a `plugin.json` or `theme.json`, a licence file and tests (free plugins are installed from a ZIP and checked in `packages/core/tests/integration/free-plugins.test.ts`). Use your own names and write your own code and designs: never copy code, names or branding from other CMS plugins or themes.

**Ideas and missing APIs:** open a [plugin request](.github/ISSUE_TEMPLATE/plugin_request.md) or a [theme request](.github/ISSUE_TEMPLATE/theme_request.md) issue. If something cannot be built because the plugin or theme API lacks a hook, permission or data function, say so there.

## Commit Style

Use Conventional Commits:
- `feat(scope): ...`
- `fix(scope): ...`
- `chore(scope): ...`
- `docs(scope): ...`
- `test(scope): ...`

## Database Migrations Rule

**Never edit an existing migration file once committed to `main`.**

Always generate a new migration when changing `packages/core/src/server/db/schema.ts`:

```bash
npm --workspace=packages/core exec -- drizzle-kit generate
```

Update `packages/core/src/server/db/migrations/migrations.lock.json` only with newly added migration hashes. The test suite (`migrations-lock.test.ts`) will fail if any locked migration file is modified.

## Releases

1. Every PR adds a line under `## [Unreleased]` in `CHANGELOG.md` (Added / Changed / Fixed / Security / Breaking).
2. On a clean, up-to-date `main`: `npm run release -- 0.2.0`. It sets the same version in `mayocms` and `create-mayo`, dates the changelog section, commits `release: v0.2.0` and tags `v0.2.0`. It does not push or publish.
3. Check the commit, then `git push origin main --follow-tags`.
4. Versions: semver. While Mayo is 0.x, a minor bump may break things; list it under **Breaking**.

The full list of checks before and after a release (CI, changelog, advisories, what the release workflow builds, and what to do if it goes wrong) is in [docs/release-checklist.md](docs/release-checklist.md).

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
