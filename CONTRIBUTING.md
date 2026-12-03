# Contributing to Mayo

Thank you for contributing to Mayo!

## Local Setup

Requirements: **Node.js 26 LTS** (`>=26.13.0 <27`, see `.nvmrc`).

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
