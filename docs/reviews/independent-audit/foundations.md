# Foundations: Root Design Decisions to Fix Before 1.0

These are the architectural decisions that are wrong or incomplete at the root. Once external developers build plugins, themes, and apps on Mayo 1.0, changing these will require breaking migrations.

---

## 1. Type-Erased Multi-Database Layer (`MayoDB` Cast)

- **The Problem:** `createServerDatabase` (`packages/core/src/server/db/client.ts:105-112`) casts PostgreSQL and MySQL Drizzle clients `as unknown as MayoDB` (`BetterSQLite3Database<typeof schema>`), while `async-adapter.ts` inspects `.get`/`.all`/`.run`/`.returning` at runtime. Core schemas and migrations are also manually duplicated 3 times (`schema.ts`, `pg-schema.ts`, `mysql-schema.ts`).
- **Why it gets expensive later:** Every new core service, plugin model, or community contribution inherits this untyped cast, making PostgreSQL/MySQL regressions silent at compile time and locking the codebase into lowest-common-denominator SQLite semantics.
- **The Alternative:** Define an explicit, async-only repository/query interface (or Drizzle dialect-agnostic query layer where SQLite runs via async worker/adapter rather than pretending PG/MySQL are `BetterSQLite3Database`), and generate dialect migrations from a single schema source or drop MySQL until PG is first-class.
- **Migration Cost:** **XL** (touches `db/client.ts`, `async-adapter.ts`, and services).
- **Must happen before 1.0?** **YES.**

---

## 2. Synchronous SQLite on the HTTP Event Loop

- **The Problem:** `better-sqlite3` runs synchronously on the Node.js main thread. As proven by our 1M-post benchmark (`B-01`), a single unindexed query or FTS5 BM25 search freezes the entire server for **6–31 seconds**, blocking all other visitors, health checks, and SSE streams.
- **Why it gets expensive later:** Once users deploy Mayo with SQLite for larger blogs or directories, no amount of HTTP caching prevents admin queries, search, or cache misses from stalling the whole process.
- **The Alternative:**
  1. Fix missing composite indexes and N+1 queries immediately (eliminates most full scans).
  2. Cap FTS5 candidate scoring (`ORDER BY` / pre-filtered `LIMIT`) and bound all `limit` params.
  3. For >50k posts or concurrent workloads, either offload heavy SQLite read/search queries to a `worker_threads` pool or steer users to PostgreSQL as the production default.
- **Migration Cost:** **M–L** (indexes are S; worker offload is L).
- **Must happen before 1.0?** **Indexes + bounds: YES. Worker offload / PG default: YES for production positioning.**

---

## 3. Read-Only `ctx.models` & Missing Domain Service Layer

- **The Problem:** Site developers (`site-app.ts:158-160`) only get read-only `ctx.models.list/get` and read-only `ctx.theme`. Meanwhile, core routes (`content-dynamic.ts`, `wp-v2.ts`) embed business logic directly in Express handlers.
- **Why it gets expensive later:** Developers building e-commerce, memberships, or ERP apps on Mayo are forced to import undocumented internal files (`packages/core/src/server/services/...`), creating tight coupling to core internals that breaks on every Mayo upgrade.
- **The Alternative:** Establish a clean, versioned `mayocms/app` (or `ctx.models` + `ctx.content`) domain API supporting `create`, `update`, `delete`, and `transaction` with RBAC enforcement, and refactor `content-dynamic.ts` / `wp-v2.ts` to call the same domain services.
- **Migration Cost:** **L**.
- **Must happen before 1.0?** **YES** — this is the difference between a CMS with custom routes and a real framework.

---

## 4. Unsandboxed `astro` / `astro-ssr` Themes vs Sandboxed Plugins

- **The Problem:** Plugins are strictly sandboxed in `--permission` child processes, yet Astro themes (`astro`, `astro-ssr`) compile and execute directly inside the main Express process (`theme-service.ts`, `astro-theme-builder.ts`) with full access to `process.env`, `MAYO_SECRET_KEY`, `STRIPE_SECRET_KEY`, `DATABASE_URL`, and `fs`. The only static guard (`scanPackageSecurity`) is regex-based and trivially bypassed.
- **Why it gets expensive later:** Once the Mayo Marketplace launches, buyers will assume marketplace themes are as safe as marketplace plugins. One malicious or compromised third-party theme compromises the entire server and all secrets.
- **The Alternative:** Either (a) execute custom Astro SSR themes in an isolated child process (`--permission`, no secrets in `env`, communicating via IPC/HTTP with `mayocms/theme`), OR (b) enforce mandatory Ed25519 signature verification (`MAYO_MARKETPLACE_KEYS`) before allowing `astro`/`astro-ssr` activation by default.
- **Migration Cost:** **L** (process isolation) or **S** (enforced signing + explicit opt-in flag for unsigned server themes).
- **Must happen before 1.0?** **YES** (before marketplace launch).

---

## 5. Multi-Instance Architecture Boundaries (`MAYO_SHARED_STATE=db`)

- **The Problem:** `MAYO_SHARED_STATE=db` creates the impression that Mayo is horizontally scalable, yet plugin child processes, `astro-theme-builder` locks (`buildRunning`), theme build artifacts, and default uploads are local to each Node process, and any post edit invalidates the entire 200-entry LRU cache on all nodes every 2 seconds.
- **Why it gets expensive later:** Agencies deploying 2+ containers behind a load balancer will hit split-brain plugin state, missing theme builds, and cache-invalidation storms.
- **The Alternative:** Either clearly scope v1.0 as **single-instance + CDN** (with a real Redis/DB-backed per-key cache invalidation design later), or add a cluster-wide control/event loop (e.g. `shared_state` version keys for plugins/themes/routes + per-URL cache invalidation).
- **Migration Cost:** **M–L**.
- **Must happen before 1.0?** **Clear scoping/docs: YES. Full cluster sync: Can be v1.1 if documented honestly.**
