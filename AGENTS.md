# Mayo — Read This First

You are working on **Mayo**, an open-source CMS: **a modern, secure CMS written in JavaScript.**
The familiar workflow (install with a wizard, write posts and pages, switch themes, add plugins), but with zero PHP, one Node.js process, an SQLite database that needs no setup, and a security-first plugin system.

## Start here (every session, in this order)

1. `git pull`, then read this file.
2. Read **[docs/TASKS.md](docs/TASKS.md)**: the one list of what to do next, with the rules for picking, doing and finishing a task.
3. Skim the last entries at the bottom of [docs/AGENT_LOG.md](docs/AGENT_LOG.md) (what was done, how it was checked, what is open). It is the history; `TASKS.md` is the future.
4. `gh pr list --state open`: finish or merge an earlier session's open PR before starting new work.
5. **Take the first free task under "Ready now" in `TASKS.md` and work through the queue without waiting to be asked.** If "Ready now" is empty, say so and stop; never start items under "Waiting on the owner". With access to the private repository `mayo-premium`, continue with its `docs/TASKS.md`.
6. Before you stop: update `TASKS.md` (mark what you finished, add what you found) and append a dated entry to `docs/AGENT_LOG.md`.

The slash command `/next-task` does steps 1–5 for you.

## Who it is for

1. **Site owners and agencies**: install, run the 5-step `/setup` wizard, and manage content in a white-label admin (their own brand name, colour and logo).
2. **Developers**: build themes (Astro or simple HTML templates) and plugins (hooks and filters), use the REST API, and import content from export files.
3. **The business:** Mayo itself is free and MIT-licensed. Themes and plugins are also offered through the marketplace on the Mayo website (mayo.devyogesh.com). Keep theme and plugin packaging clean and installable from a ZIP, because the marketplace depends on it. Business plans, prices and private tasks are in the private repository `mayo-premium`, never here.

## Current stage and the owner's priorities

- **Pre-release (v0.1.0).** Not published to npm on purpose. People run it from a git clone.
- **#1 priority: it must work on Windows, macOS and Linux with no special steps.** CI on a pull request is quick on purpose: Linux lint, build and typecheck, the unit and integration suite on Linux in 4 shards (job `suite`), plus the database suites, browser tests and dependency audit when their files change. The per-system test, install and installer runs (Windows, macOS, Linux) are slow, so they run every night, by hand and on a pull request labelled `full-ci`; a push to `main` runs only lint, build, typecheck and the 4 shards. The check `pr-gate` waits for all others and is the one that decides (`.github/workflows/ci.yml`). **So run the full test suite locally before you push, and add the `full-ci` label before a release.** Never use OS-specific paths, shell commands or hardcoded `/` in filesystem paths; use `node:path` (`join`, `resolve`, `sep`).
- **Security matters a lot** (no external security audit yet; see `SECURITY.md` and `docs/BETA-RELEASE-GATE.md`). Never weaken the CSP, the plugin sandbox, permission consent, input validation or sanitization to make something work.
- Correctness and stability before new features.
- **English only.** The admin, the texts and the docs are in English. Do not start work made for one other language (texts, slugs, fonts, search, tests); what is already in `main` stays.

## How it works (architecture)

One Node.js process (`packages/core/src/server/server.ts`) runs:

| Part | Where | Notes |
|---|---|---|
| Express 5 HTTP server | `src/server/app.ts` | helmet CSP (`script-src 'self'`, so **no inline scripts**), CORS, install guard |
| Setup wizard `/setup` | `src/admin/setup/*`, `routes/setup.ts` | runs once, then writes `data/installed.lock` |
| Admin SPA `/admin` | `src/admin/*` (React, Tailwind, TipTap editor) | built by `vite.config.admin.ts` |
| REST API `/api/v1/*` | `src/server/routes/*` | own API, zod validation |
| Compatibility API `/wp-json/wp/v2/*` | `routes/wp-v2.ts` | lets existing content tools and clients talk to Mayo |
| Public site (SSR) | Astro 7 in `src/client/pages`, default theme `themes/default` | built to `dist/client`; custom uploaded themes go through `theme-service.ts` |
| Database | SQLite (better-sqlite3) + Drizzle ORM, `src/server/db` | migrations are **immutable** (hash-locked in `migrations.lock.json`); add new ones, never edit old ones |
| Plugins | `src/server/services/plugins`, `services/shared/security-scanner.ts`, `plugin-runner.cjs` | third-party plugins run in a **separate Node process with `--permission`** (no fs writes, no network) inside a `vm` sandbox; they can only use granted permissions (`hooks:*`, `rest:register`, `http:fetch:<host>`, …) that an admin approved; built-in plugins (form-builder) run in-process |
| Themes | `src/server/services/themes` | ZIP upload, security-scanned, hot-swapped |
| Other | auth (Argon2id, sessions, passkeys, app passwords, RBAC with 6 roles), media (sharp → WebP), FTS5 search, WXR importer, MCP endpoint, route cache, CLI (`src/server/cli.ts`) | |

Repo layout: npm workspaces.
- `packages/core`: the CMS (package name `mayocms`).
- `packages/create-mayo`: a site scaffolder for after the npm release.
- `docs/planning`: the original design docs.
- Paid themes and the licence store are in the **private** repository `mayo-premium` (never copy them here). `npm run themes:pack` builds their ZIPs with `MAYO_PREMIUM_DIR=../mayo-premium/themes`; the same variable enables `packages/core/tests/e2e/premium-themes.e2e.ts`.

Site data (database, uploads, uploaded themes and plugins, `.env`) lives in the **site folder**: `MAYO_SITE_DIR` if set; otherwise the folder Mayo runs from (an installed site created with `create-mayo`); when running from this repo it is `<repo>/site/` (git-ignored), never `packages/core`. Rule: `resolveSiteDir()` in `config/paths.ts`. CI's `install` job proves a real `create-mayo` + `mayocms` install works on all 3 OSes (`scripts/e2e-install.mjs`).

## Working rules

- Node **24.11+ or 26.13+** (the two LTS lines, `engines`); code must run on both. Commands from the repo root: `npm install`, `npm run build`, `npm test`, `npm run typecheck`.
- **Build before testing.** Integration tests use the built `dist` (Astro SSR). If you see weird SSR errors, run `rm -rf packages/core/dist` and rebuild.
- Every bug fix or feature gets a test, and the test must fail without the fix.
- Keep changes small and follow existing patterns. **Ask the owner before adding npm dependencies.**
- Work on a branch, not `main`. Commit only verified work. **Open a pull request, and merge it yourself** with `gh pr merge <n> --squash --admin` **once every required check is green** (the owner authorised this on 2026-12-20; use `.github/pull_request_template.md`). GitHub refuses a merge while a required check is pending or failed: never try to force it, fix the check or merge later. Do not wait for CI in a loop: start the next task and merge when it turns green.
- **Commits are authored by the owner only. Never add `Co-Authored-By` trailers or AI tool names to commits, PRs or docs.**
- `npm run lint` is part of CI; keep it at 0 errors.
- **Before you stop: append a dated entry to [docs/AGENT_LOG.md](docs/AGENT_LOG.md)** saying what you did, how you verified it, and what is still open. The next agent depends on it.

## Other docs

- [docs/TASKS.md](docs/TASKS.md): **the task queue**: what to do next, what is blocked on the owner, and the rules for every task. Update it in the same PR as your work.
- [docs/AGENT_LOG.md](docs/AGENT_LOG.md): **current** status, open-task list, handoff log.
- [docs/planning/implementation/framework-master-plan.md](docs/planning/implementation/framework-master-plan.md): **the master checklist** of every feature, fix and workflow item, with status. Update its Status column in the same PR as your work.
- [docs/extension-api.md](docs/extension-api.md): the plugin/theme/REST **contract** (manifest fields, permissions, `ctx`, hooks, filters, template hierarchy). Update it in the same PR when you change any of these.
- [docs/site/src/content/docs/develop/theme-plugin-standard.mdx](docs/site/src/content/docs/develop/theme-plugin-standard.mdx): **the theme and plugin standard**. Any theme must work with any plugin. Read it before you build or change either.
- [docs/reviews/2026-11-30-framework-review.md](docs/reviews/2026-11-30-framework-review.md): full code, security, user and business review that the master plan is based on.
- [docs/planning/implementation/ai-native-framework-plan.md](docs/planning/implementation/ai-native-framework-plan.md): **product direction**: AI-native CMS/framework (MVC conventions, multi-DB, admin model/route builder, AI tools + master prompt). Read before starting any new feature.
- [docs/planning/](docs/planning/README.md): original vision, requirements, architecture, rules and the historical build log (`docs/planning/AGENT-LOG.md`). Written before the code, so partly outdated. Example: RULES.md says Node 20.18; the real minimum is 24.11. **Where the docs and the code disagree, the code and this file win.**
- [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
