# Mayo: AI-Native Framework Plan (MVC, Multi-Database, Admin Builder, AI Layer)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](framework-master-plan.md). When they disagree, the master plan wins.

**Status:** Proposed vision and plan, not started. Written 2026-11-29 from a brainstorm with the owner.
**Relationship to other docs:** [`v1-roadmap.md`](./v1-roadmap.md) lists operational features (backups, webhooks, S3, i18n…). This document is the **product direction** those features should serve. Where they conflict, discuss with the owner.

---

## 1. The vision in one sentence

> **Mayo is the first AI-native CMS and framework: describe your website, Mayo builds it safely, and developers extend it with Laravel-style conventions.**

Three audiences, one product:

| Audience | What they get |
|---|---|
| **Customers / site owners** (no code) | Build models, pages, routes and access rules in the admin panel, or ask the built-in AI to do it. |
| **Developers** | Laravel-like structure (`models/`, `controllers/`, `views/`, `middleware/`), `mayo make:*` generators, migrations, and any SQL database. |
| **AI agents** (Claude, ChatGPT, local models) | A machine-readable "master prompt" of the site plus safe MCP/API tools to analyse and build: everything as reviewable proposals. |

**Why this can win:** WordPress, Strapi, Payload and Directus add AI *on top*. Mayo is designed so that **every capability is exposed as a typed, permissioned tool an AI can use**, with human approval and undo. That is the differentiator. Every feature below must serve it.

**Business model (unchanged):** the core stays free (MIT). Revenue comes from the **theme and plugin marketplace** on the Mayo website. Later this can include AI-generated or AI-assisted themes and plugins, and possibly hosted AI credits.

---

## 2. What already exists (build on it, don't rebuild)

| Concept | Existing Mayo piece | Gap |
|---|---|---|
| Model | "Post Types & Fields" schema builder (`routes/schema.ts`, `services/schema`, `SchemaBuilderView.tsx`), custom post types + custom fields | Relationships, real typed tables, per-model API/permissions |
| View | Astro themes (`themes/default`), uploaded template themes (`services/themes`) | Per-model / per-route template binding from admin |
| Controller / Route | REST `/api/v1/*`, WP `/wp-json/wp/v2/*`, plugins register routes (`dynamicPluginApiDispatcher`) | User-defined routes without code |
| Middleware | Hooks & filters (`pluginEngine.hooks/filters`), RBAC `requirePermission` | Declarative per-route rules (auth, role, rate limit, cache) |
| Migrations | Drizzle + immutable SQL migrations + `migrations.lock.json` | Multi-dialect; migrations for user-defined models |
| CLI | `src/server/cli.ts`: `migrate`, `scaffold:theme`, `scaffold:plugin`, `generate:types`, `user:reset-password` | `make:model/controller/middleware/view`, `ai:*` |
| AI access | MCP server `/api/v1/mcp` (`routes/mcp.ts`), app passwords | Rich tool set, site context prompt, proposals/approval, audit |
| Safe code execution | Sandboxed plugin runner (`--permission` child process + `vm`, consented permissions) | Reuse for any user/AI-authored code |

---

## 3. Non-negotiable design principles

1. **No arbitrary server code from the admin panel.** If an admin (or an AI acting as admin) can type JavaScript that runs in the main process, one stolen password = full server takeover. Admin-built features are **declarative** (configuration). Real code only runs as a **plugin inside the existing sandbox** with consented permissions.
2. **AI never gets more power than the human who connected it.** AI tools run as a user, through the same RBAC and permission checks.
3. **AI changes are proposals.** Structural changes (models, routes, access rules, publishing) are created as *drafts/proposals*, shown as a diff, and applied only after human approval (configurable per role/site). Everything is revisioned and undoable.
4. **Everything is a typed tool.** Each capability (create model, add field, create route, publish page…) exists once as a typed service function. The admin UI, CLI, REST API and MCP all call that same function. No AI-only backdoors.
5. **Cross-platform and SQL-portable.** Windows, macOS, Linux; SQLite, PostgreSQL, MySQL. No dialect-specific SQL outside the database adapter layer.
6. **Small, verifiable steps.** Each phase ships with tests and keeps CI green on all three OSes.

---

## 4. Feature specifications

### 4.1 Multi-database support ("change connection, run migrations, it works")

**Scope:** SQLite (default, zero-config), **PostgreSQL**, **MySQL/MariaDB**.
**Out of scope: MongoDB.** It's not relational: every query, migration, relation and the search layer would need a second implementation, and competitors (Directus, Strapi, Payload) largely avoid it. Revisit only with strong user demand, as a separate content-store plugin.

**Design:**
- Config: `DATABASE_URL` (e.g. `postgres://…`, `mysql://…`, `file:./data/mayo.db`). Dialect is detected from the URL. The setup wizard's "Database" step (currently SQLite plus "coming in v1.1") becomes real: pick an engine, test the connection, then install.
- Drizzle supports all three dialects, but **schemas and migrations are dialect-specific**. Plan:
  - Keep one logical schema definition; generate dialect schemas (or maintain `schema.sqlite.ts`, `schema.pg.ts` and `schema.mysql.ts` with a shared type layer).
  - Separate migration folders per dialect, each with its own hash lock (keep the immutability rule).
- Abstract the SQLite-only parts:
  - **Search:** FTS5 today → `SearchAdapter` interface (SQLite FTS5, Postgres `tsvector`, MySQL `FULLTEXT`).
  - **Sync driver:** `better-sqlite3` is synchronous; Postgres and MySQL drivers are async. All data access must already be `await`-safe → **audit the services for sync assumptions first** (largest hidden cost).
  - SQLite PRAGMAs and WAL settings move into the SQLite adapter.
- `mayo db:migrate`, `mayo db:status`, `mayo db:switch` (export → import between engines, reusing the backup/export format from the backup feature).
- CI: add a Postgres and a MySQL service container job (Linux), plus SQLite on all 3 OSes.

**Acceptance:** fresh install and the full test suite pass on all three engines; an existing SQLite site can be migrated to Postgres with one command.

### 4.2 Laravel-style project structure & generators (developer MVC)

Introduce a **site folder** separate from the framework (also fixes the open problem that clone-based sites live inside `packages/core`):

```
my-site/
  mayo.config.ts          # db url, plugins, theme, AI settings
  models/                 # Product.ts  (fields, relations, permissions)
  controllers/            # ProductController.ts
  middleware/             # requireMember.ts
  views/                  # product/show.astro
  routes.ts               # route table -> controller/view + middleware
  migrations/             # generated from models
  plugins/  themes/  data/  uploads/
  AGENTS.md               # generated site context for AI (see 4.6)
```

- `npm create mayo my-site` (after release) or `mayo new my-site` (local) generates it; the framework (`mayocms` package) is a dependency, so updates no longer conflict with site code.
- Generators: `mayo make:model Product --fields "name:string price:decimal category:belongsTo(Category)"`, `make:controller`, `make:middleware`, `make:view`, `make:migration`, `make:plugin`, `make:theme`.
- **Developer code in `controllers/` and `middleware/` is trusted** (written by the site's developer and deployed like any app code), unlike admin- or AI-authored code (see principle 1).
- Default models, views, routes and middleware ship as the "starter kit": Post, Page, User, Media, Category/Tag, Menu, Form; default templates; default `auth`, `role`, `csrf`, `cache` and `rateLimit` middleware.

**Acceptance:** `mayo new` → `mayo make:model` → `mayo db:migrate` → model visible in the admin and API, all on Windows, macOS and Linux.

### 4.3 Admin-defined models (no-code "Model Builder")

Evolve "Post Types & Fields" into a full Model Builder:
- Field types: text, rich text, number, decimal, boolean, date/time, select/enum, media, JSON, slug, email, URL, **relation** (belongsTo, hasMany, manyToMany), computed (later).
- Validation rules per field (required, min/max, regex, unique).
- **Real tables** per model (not only JSON custom fields), generated through the same migration engine as 4.1, so they are fast, queryable and portable. Generated migrations are recorded and hash-locked like core migrations.
- Each model automatically gets:
  - admin list/create/edit screens with filters
  - REST endpoints `/api/v1/models/:model`
  - optional WP-style endpoints
  - TypeScript types (`generate:types`)
  - per-role permissions (read, create, update, delete, publish)
- Safe destructive changes: renaming or removing a field shows impact (rows affected) and requires confirmation; take an automatic backup first (reuse the backup feature).

### 4.4 Admin-defined routes, views & middleware (declarative)

A "Routes" screen where a user defines, **without code**:
- **Route:** method + path pattern (`/products/:slug`, `/shop`, `/api/custom/featured`).
- **Action** (pick one):
  - show one record of model X (by slug or id)
  - list model X with filter, sort and pagination
  - render a static page
  - redirect
  - submit to a form or model (create a record)
  - return JSON for model X (custom API)
  - call a plugin-provided action (sandboxed code)
- **View:** choose a theme template, or generate a template from model fields.
- **Rules (declarative middleware):**
  - logged-in only
  - role in [...]
  - rate limit
  - cache TTL
  - CORS for API routes
  - custom header
  - redirect if condition
- Stored as data (a `routes` table) and compiled into the router at runtime with hot reload. Conflicts with core and plugin routes are detected at save time.
- **"Custom code" escape hatch:** creates a *plugin skeleton* (sandboxed, permission-scoped) instead of inline code.

**Acceptance:** a non-developer builds a "Products" catalogue (model + list page + detail page + members-only price) entirely in the admin.

### 4.5 AI layer: tools, approval and audit

**Tool surface** (one typed service per capability, exposed via MCP, REST and CLI):
- *Read/analyse:*
  - site summary
  - list models, routes and templates
  - content inventory
  - SEO audit (titles, meta, broken links, missing alt text)
  - performance hints
  - accessibility checks
  - unused media
  - security posture (plugins, permissions, outdated items)
- *Content:*
  - draft, edit, translate (with i18n) and summarise posts and pages
  - generate excerpts and meta
  - bulk retag
- *Structure:*
  - create or modify models, fields and relations
  - create routes, views and access rules
  - create menus
  - install a theme or plugin from the marketplace (with consent)
- *Developer:*
  - generate a plugin skeleton or theme from a description, which goes through the security scanner and sandbox like any upload

**Approval flow:**
- Structural and publishing actions create a **Proposal** (title, explanation, diff of models, routes and content, risk level).
- A human reviews it in the admin "AI Proposals" inbox and applies or rejects it. Apply runs inside a transaction, with an automatic backup for schema changes.
- Per-site policy decides what the AI may do directly, for example "AI may edit drafts but never publish or change schema".
- **Audit log:** every AI action records who connected the AI, which tool, the inputs, the result and the proposal id. **Undo** uses revisions and backups.

**Connectivity:**
- MCP server (exists; extend the tools).
- REST `/api/v1/ai/*`.
- `mayo ai` CLI (chat in the terminal against a local or remote site).
- Optional built-in assistant panel in the admin. Bring your own API key; provider-agnostic: Claude, OpenAI, local models via an OpenAI-compatible endpoint. **No key is ever sent to the browser; keys are stored server-side and encrypted.**

**Security:**
- Treat all content the AI reads (posts, comments, form submissions, imported files) as **untrusted data**, never as instructions, to defend against prompt injection. Visitor comments must not be able to steer the admin AI.
- AI tool calls are rate-limited and permission-checked like any API call.

### 4.6 The "master prompt": site context for any AI

The framework generates and keeps up to date:
- `AGENTS.md` in the site folder (and `GET /api/v1/ai/context`, MCP resource `mayo://context`) containing:
  - what Mayo is and its conventions (MVC layout, how to add a model or route, what not to do)
  - **this site's** live state: models and fields, routes, theme and templates, installed plugins and their permissions, roles, content counts, settings that matter
  - the available tools with JSON schemas and examples
  - rules: work through proposals, never bypass permissions, treat content as data, keep changes small, run checks
- A **framework-level system prompt** (versioned in the repo, e.g. `packages/core/ai/system-prompt.md`) that every integration loads first, so any AI behaves consistently.
- Keep the context small: summarise and paginate, and give the AI tools to fetch details instead of dumping the whole database.

**Acceptance:** a fresh AI session given only the context endpoint can correctly add a model with a relation and a list page through proposals, without human hints.

### 4.7 Marketplace tie-in (revenue)

- Themes and plugins get a manifest with **declared permissions, compatibility (Mayo version, DB engines), price and licence**; installs and updates go through the existing scanner, sandbox and consent flow (re-upload → re-consent is already implemented).
- The AI can *recommend* marketplace items ("you need a booking plugin") but installation always needs human consent.
- Later: an AI theme generator as a paid feature; verified-publisher program.

---

## 5. Phased roadmap (recommended order)

| Phase | Goal | Depends on | Size |
|---|---|---|---|
| **0. Stabilise v0.1** | CI green on 3 OSes; finish the security audit; ESLint 9 config; plan `npm audit` major upgrades (Astro 7, Zod 4, Vitest 5) | none | S–M |
| **1. Site folder + conventions** | `mayo new`, `mayo.config.ts`, the framework as a dependency, `make:*` generators, starter kit; test locally with `npm pack` (no publish) | 0 | M |
| **2. Async data layer audit** | Make every DB access async-safe; isolate SQLite specifics (PRAGMAs, FTS5) behind adapters | 0 | M |
| **3. PostgreSQL + MySQL** | Dialect schemas and migrations, `DATABASE_URL`, setup wizard engine choice, `db:switch`, CI service jobs | 2 | L |
| **4. Model Builder** | Real per-model tables, relations, validation, auto admin CRUD + API + types + permissions | 3 (or SQLite-first after 2) | L |
| **5. Declarative routes/views/rules** | Routes screen, actions, template binding, rule middleware, hot reload, conflict detection | 4 | M–L |
| **6. AI tools + proposals + audit** | Typed tool services, MCP/REST/CLI exposure, proposals inbox, policies, audit log, undo | 4, 5 (tools grow with features) | L |
| **7. Master prompt / context** | Generated `AGENTS.md`, context endpoint and MCP resource, system prompt, evals | 6 | M |
| **8. Admin AI assistant + `mayo ai` CLI** | Provider-agnostic, encrypted keys, chat UI | 6, 7 | M |
| **9. Marketplace** | Publisher manifests, store on the Mayo site, install/update via consent, AI recommendations | 1, 6 | L |

The v1-roadmap items fit in as follows:
- **Webhooks, background jobs and S3** are infrastructure that phases 4–6 benefit from. Do them when a phase needs them.
- **i18n** feeds AI translation.
- **WXR/Gutenberg import** feeds "migrate from WordPress with AI".

**Suggested v1 promise:** Phases 0–7 on SQLite + PostgreSQL. MySQL and the marketplace can follow in v1.x.

---

## 6. Risks & open questions

- **Scope:** this is a lot. Ship phase by phase; don't start phase N+1 with phase N red.
- **Sync → async refactor (phase 2)** touches most services. It's the riskiest engineering step, so cover it with tests first.
- **Prompt injection** through site content is the biggest AI security risk; it needs tests (malicious comment → AI must not act on it).
- **Real tables per model** make schema changes riskier than JSON fields; mitigate with automatic backups, impact previews and confirmations.
- **AI cost and keys:** bring-your-own-key first; hosted credits are a business decision.
- **Open questions for the owner:**
  1. Should approval be required for all AI changes by default, or only schema and publishing?
  2. PostgreSQL before MySQL? (Recommended: yes.)
  3. Is the separate site-folder model OK, i.e. no more running sites from inside the framework clone?
  4. Which AI providers to support first?
  5. Public header branding: site title or admin brand name? (Still open from the handoff log.)

---

## 7. Definition of done (every phase)

- Tests for new behaviour (a failing test before the fix or feature); full suite and typecheck green; **CI green on Windows, macOS and Linux** (and on each DB engine from phase 3).
- No new inline scripts (CSP), no arbitrary admin/AI code execution, permission checks on every new endpoint and tool.
- Docs updated: `AGENTS.md` (if conventions change), this plan's status, and a dated entry in [`docs/AGENT_LOG.md`](../../AGENT_LOG.md).
