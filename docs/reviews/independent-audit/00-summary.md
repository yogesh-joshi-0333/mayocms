# Independent Architecture, Security, and DX Audit — Executive Summary

**Repository:** `https://github.com/yogesh-joshi-0333/mayocms`
**Branch audited:** `main` at commit `ca9a2fdd2757770f4caeaba2cf6e6f18528bddd0` (`Merge pull request #61 from yogesh-joshi-0333/feat/installer`)
**Audit environment:** Windows (Node `v26.13.1`, npm `11.20.0`, no Docker/PostgreSQL locally; XAMPP MySQL binaries present but not configured)

---

## 1. Verdict in Plain Words

Mayo is an ambitious, feature-rich beta CMS that already outperforms many early-stage CMS projects in **security primitives** (child-process `--permission` plugin sandbox, SSRF-pinned HTTP client, CSRF origin guard, Argon2id, WebAuthn verification, signed Stripe checkout/webhooks, and AI proposal/audit gating).

However, **Mayo is not yet a scalable, production-ready framework**, and the owner's core worries are largely **CONFIRMED**:

1. **It does not scale past ~50k–100k posts on its default SQLite stack** without architectural fixes: missing composite indexes, N+1 custom-field hydration, unbounded `GET /api/v1/users` and `GET /api/v1/search?limit=...`, and synchronous `better-sqlite3` calls freeze the Node.js event loop for **6–31 seconds** at 1M posts.
2. **As a framework, the boundary between "core" and "app" is leaky and lopsided:** developer controllers (`site-app.ts`) only get read-only `ctx.models`, while `db/client.ts` erases database dialect types by casting PostgreSQL and MySQL Drizzle clients to `MayoDB` (`BetterSQLite3Database`). God-files (`wp-v2.ts` 1,149 lines, `content-dynamic.ts` 1,122 lines, `model-service.ts` 979 lines) mix HTTP, auth, SQL, and HTML rendering.
3. **Developer experience has high friction for a "fast JS framework":** every CLI command (`make:view`, `make:controller`, `make:theme`) takes **15–18 seconds** even on built `dist/` because `cli.ts` eagerly imports Astro, Express, Sharp, and Drizzle.
4. **The test suite is not green out of the box on Windows:** `npm test` took **33 minutes** and failed 4 files / 5 tests (3 load-induced timeout flakes, 1 deterministic cold-boot timeout in `site-dir.test.ts`), and `npm run test:e2e` failed a WCAG 2.2 AA touch-target check on the `journal` premium theme.
5. **The commercial thesis (marketplace + SaaS/ERP/e-commerce) has foundational gaps:** no e-commerce/ERP primitives (cart, tax, inventory, row-level multi-tenancy), `astro-ssr` themes execute unsandboxed in the main process while `scanPackageSecurity` is regex-only, and there is no official Docker/deployment artifact.

---

## 2. Scorecard (1–10)

| Dimension | Score | Reason |
|---|---|---|
| **Framework Quality** | **4 / 10** | Good MVC/Model Builder intent (`routes.ts`, `models/*.ts`, `no-code-routes`), but developer controllers only get read-only `ctx.models`, `MayoDB` casts away Postgres/MySQL types (`db/client.ts:108-111`), and core routes are 1,000+ line monoliths mixing HTTP, RBAC, and SQL. |
| **Scalability** | **3 / 10** | Benchmarked at 1k / 100k / 1M posts + 10k users on SQLite: at 1M posts, `/api/v1/search` hits **18.4s p50 / 31.6s p95** (blocking the event loop), `/api/v1/content/post` hits **6.0s p50** (page 1) and **16.0s p50** (deep page), `/sitemap.xml` hits **4.4s p50**, and `/api/v1/users` dumps all 10k users (2.24 MB) with no pagination. |
| **Security** | **6.5 / 10** | Strong sandbox (`--permission`, `--disallow-code-generation-from-strings`), SSRF-pinned `plugin-http.ts`, CSRF origin guard, Argon2id, WebAuthn checks, and Stripe webhook verification. Dragged down by regex-based HTML sanitizer (`html-sanitizer.ts`) and regex-based package scanner (`security-scanner.ts`) protecting unsandboxed `astro`/`astro-ssr` themes, plaintext TOTP secrets in DB, and 10 npm audit vulnerabilities (1 low, 9 moderate). |
| **Developer Experience** | **5 / 10** | Clear `developer-guide.md` and `extension-api.md` plus helpful `make:*` generators, but every CLI command takes **15–18s** due to eager imports, `plugin-runner.cjs` omits `res.setHeader`/`res.redirect`/`Buffer`/`setTimeout`, and there is no plugin test harness. |
| **Production Readiness** | **3.5 / 10** | 5 Vitest failures on Windows (33 min runtime), 1 WCAG 2.2 AA E2E failure on `journal` theme, no Docker image or production deployment guide, `MAYO_SHARED_STATE=db` still leaves plugin state and `astro-theme-builder` build locks per-process, and PostgreSQL/MySQL remain experimental. |

---

## 3. The 10 Worst Problems

1. **Event-loop-blocking SQLite + missing indexes collapse at 100k–1M posts (`CONFIRMED`)** — Synchronous `better-sqlite3` queries + missing composite index `(status, is_sticky, published_at, created_at)` + FTS5 full-match BM25 sort cause `/api/v1/search` to block the entire server for **18.4s p50 / 31.6s p95** at 1M posts.
2. **Unbounded endpoints & N+1 queries (`CONFIRMED`)** — `GET /api/v1/users` returns the entire `users` table with no pagination (`routes/users.ts:421-442`); `GET /api/v1/users/roles` loads all user rows into JS to count roles (`routes/users.ts:123-137`); `GET /api/v1/search` accepts unbounded `limit` (`routes/search.ts:24`); `hydrateCustomFieldsForPosts` (`content-dynamic.ts:119-135`) and `hydratePostCustomFields` (`public-content-service.ts:435-471`) run N+1 queries per post.
3. **Type-erased multi-database abstraction (`CONFIRMED`)** — `createServerDatabase` (`db/client.ts:105-112`) casts PostgreSQL and MySQL Drizzle instances `as unknown as MayoDB` (`BetterSQLite3Database`), hiding dialect bugs until runtime and forcing every service through `async-adapter.ts` runtime duck-typing.
4. **Unsandboxed `astro`/`astro-ssr` themes guarded only by regex (`CONFIRMED`)** — Unlike plugins, Astro themes compile and execute in the main Node.js process with full `fs`, `env`, and DB access (`astro-theme-builder.ts`, `theme-service.ts`), while `scanPackageSecurity` (`security-scanner.ts:40-79`) relies on trivially bypassable regexes.
5. **Regex-based HTML sanitizer for plugin/route output (`CONFIRMED`)** — `sanitizePluginHtml` (`html-sanitizer.ts:62-111`) uses regex tag matching instead of a real HTML parser (`parse5`/DOMPurify), risking attribute/comment parsing discrepancies and mXSS.
6. **Test suite fails on Windows & takes 33 minutes (`CONFIRMED`)** — `npm test` failed 4 files / 5 tests (including deterministic cold-boot timeout in `site-dir.test.ts:129` and 3 load-sensitive plugin/CLI timeouts), and `npm run test:e2e` failed axe-core WCAG 2.2 AA `target-size` on `premium-themes/journal`.
7. **15–18 second CLI startup penalty (`CONFIRMED`)** — `cli.ts` statically imports `server.ts`, `astro-theme-builder.ts` (Astro compiler), `sharp`, and `adm-zip`, making even `mayo make:view` take 15.2s on built JS.
8. **Plaintext TOTP secrets in database (`CONFIRMED`)** — `totp-service.ts:10-11, 101-106` stores `user_totp.secret` unencrypted even though `secret-box.ts` (`MAYO_SECRET_KEY`) already exists in the codebase.
9. **Read-only `ctx.models` & limited plugin `res` API (`CONFIRMED`)** — Site developers cannot mutate Model Builder records or run transactions through `ctx.models` (`site-app.ts:158-160`), and sandboxed plugin routes lack `res.setHeader`, `res.redirect`, `res.cookie`, `Buffer`, and `setTimeout` (`plugin-runner.cjs:274-283, 371-396`).
10. **No production deployment / containerization story (`CONFIRMED`)** — No `Dockerfile`, `docker-compose.yml`, or reverse-proxy/process-manager guide exists, and `MAYO_SHARED_STATE=db` still leaves plugin processes, theme builds (`buildRunning`), and uploaded media local to each node unless S3 is configured.
