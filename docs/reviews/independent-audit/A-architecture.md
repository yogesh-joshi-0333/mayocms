# Area A: Architecture as a Framework

## 1. Layering, Coupling & Module Boundaries

Mayo is structured as a single-process Express 5 + Astro SSR + Drizzle ORM monolith inside `packages/core/src/server/`, paired with a React/Vite Admin SPA (`packages/core/src/admin/`) and a lightweight scaffolder (`packages/create-mayo/`).

### What works well
- **Clear site-folder isolation (`config/paths.ts`):** Keeping user data, uploads, custom themes/plugins, and developer MVC files in `MAYO_SITE_DIR` (`<repo>/site/` in dev) cleanly separates framework upgrades from site state.
- **Explicit public API entrypoints (`packages/core/package.json:26-41`):** `mayocms`, `mayocms/plugin`, and `mayocms/theme` define a clear intended contract.
- **Sandboxed plugin IPC (`plugin-runner.cjs` + `security-scanner.ts`):** Separating untrusted third-party plugins into `--permission` child processes is architecturally sound.

### Architectural flaws

1. **God-modules mixing HTTP, RBAC, validation, and SQL (`CONFIRMED`)**
   - `packages/core/src/server/routes/wp-v2.ts` (1,149 lines), `routes/content-dynamic.ts` (1,122 lines), `services/schema/model-service.ts` (979 lines), `services/payments/payment-service.ts` (936 lines), `routes/auth.ts` (899 lines), `services/themes/theme-service.ts` (887 lines), `services/routes/no-code-routes.ts` (826 lines), `routes/users.ts` (821 lines), and `services/plugins/plugin-loader.ts` (795 lines).
   - Route files like `content-dynamic.ts` and `wp-v2.ts` directly import `db/schema.ts`, construct Drizzle queries, run transactions, call `syncPostToFts`, invalidate `publicRouteCache`, and format DTOs. There is no clean domain/repository boundary for core content.

2. **Type-erased multi-database layer (`CONFIRMED`)**
   - `packages/core/src/server/db/client.ts:105-112`: `createServerDatabase` casts `mysql.db as unknown as MayoDB` and `postgres.db as unknown as MayoDB`, where `MayoDB` is `BetterSQLite3Database<typeof schema>` (`client.ts:21`).
   - `db/async-adapter.ts:37-67` then inspects `.get`, `.all`, `.run`, and `.returning` at runtime to decide whether a query is synchronous SQLite or asynchronous Postgres/MySQL.
   - **Impact:** TypeScript cannot catch dialect mismatches (e.g., SQLite-only `.returning()` on MySQL, or raw `better-sqlite3` calls bypassing `execTransaction`).

3. **Dependency direction & global state (`CONFIRMED`)**
   - `db/client.ts:38-39` stores the DB connection singleton on `globalThis[Symbol.for('mayo.db.singleton')]` so the Astro SSR bundle and Express share one connection. While pragmatic, this means `getDatabase()` is called implicitly from dozens of routes and services, making unit isolation harder and tying tests to `DATABASE_PATH` / `MAYO_SITE_DIR` env vars.
   - `services/themes/astro-theme-builder.ts:42` uses a module-level `let buildRunning = false` lock.
   - `services/cache/route-cache.ts:103` exports a global singleton `publicRouteCache`.
   - `services/plugins/plugin-engine.ts` exports a global singleton `pluginEngine`.

4. **Built-in vs third-party plugin asymmetry (`CONFIRMED`)**
   - Built-in `form-builder` (`packages/core/src/plugins/form-builder/index.ts`) runs in-process and mounts directly onto `apiRouter()` (`routes/api.ts:86`), whereas third-party plugins run in `--permission` child processes.
   - Meanwhile, `themes/default` imports internal server modules (`src/server/services/content/public-content-service`) rather than the public `mayocms/theme` API, meaning the default theme itself cannot serve as a clean template for external theme authors.

---

## 2. What a Developer Cannot Do Without Editing Core

Even with `routes.ts`, `controllers/`, `middleware/`, `models/*.ts`, `migrations/*.sql`, and sandboxed plugins, a developer **cannot** do the following without editing `packages/core`:

1. **Write/mutate Model Builder records or run transactions from `ControllerContext` (`CONFIRMED`)**
   - `site-app.ts:47-50, 158-160`: `ctx.models` only exposes `list` and `get` (read-only). Creating, updating, or deleting records, or executing multi-step atomic transactions (e.g. decrementing stock + creating an order) from a site controller requires importing internal `packages/core/src/server/services/schema/model-service.ts` (which is not exported in `package.json` `exports`).
2. **Write core CMS content (posts, users, media, taxonomies) from site controllers (`CONFIRMED`)**
   - `ctx.theme` (`theme-api.ts`) is read-only. There is no `ctx.content` or `ctx.users` write service on `ControllerContext`.
3. **Add custom Admin SPA views/routes in React (`CONFIRMED`)**
   - The Admin SPA (`src/admin/AdminApp.tsx`) is pre-built with Vite. Plugins can only render declarative `settings` forms or server-returned HTML inside `PluginPageView.tsx` (without arbitrary client-side JS due to `script-src 'self'`).
4. **Use standard Node/Express features in sandboxed plugin routes (`CONFIRMED`)**
   - `plugin-runner.cjs:371-396`: `res` only has `status()`, `json()`, and `send()`. Plugins cannot set response headers (`res.setHeader`), set cookies, stream responses, or return redirects from `mountApiRouter`.
   - `plugin-runner.cjs:274-283`: `vm` sandbox globals omit `setTimeout`, `setInterval`, `Buffer`, `TextEncoder`, and `URL` (unless `require('node:url')` is used).
5. **Use full template logic in MVC `views/*.html` (`CONFIRMED`)**
   - `site-app.ts:88-94`: `renderView` only supports `{{key}}` and `{{{raw}}}` interpolation—no loops, conditionals, or partials.
6. **Swap the session store, rate-limit store, or cache backend to Redis (`CONFIRMED`)**
   - `shared-state.ts` hardcodes `MemorySharedState` or `DbSharedState`; `route-cache.ts` hardcodes an in-memory `Map` of 200 entries. There is no pluggable `CacheStore` or `SessionStore` interface.
