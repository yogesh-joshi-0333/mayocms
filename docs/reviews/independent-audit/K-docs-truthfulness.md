# Area K: Docs & Website Truthfulness (Including Cross-Check with Internal Plans)

## 1. Claims in Public Docs Not Fully Supported by Code

1. **`README.md:53` ("CI tests Windows, macOS and Linux") & `framework-master-plan.md` `C25` ("0 violations"):**
   - On `ca9a2fd` (Windows, Node 26.13.1), `npm test` failed 4 files / 5 tests (3 load-induced flakes, 1 deterministic cold-boot timeout in `site-dir.test.ts`), and `npm run test:e2e` failed a WCAG 2.2 AA `target-size` check on `premium-themes/journal`.
2. **`README.md:4` ("no database server to set up") vs `README.md:102` / `developer-guide.md:158` (PostgreSQL/MySQL):**
   - SQLite works out of the box, but PostgreSQL and MySQL are experimental, type-erased (`as unknown as MayoDB`), and not runnable in `test:postgres` / `test:mysql` without external DB servers.
3. **`README.md:75, 77` ("Model Builder with real database tables", "Sandboxed plugins"):**
   - True for plugins and Model Builder, but **omits** that `astro` / `astro-ssr` themes run **unsandboxed** in the main Node process (`theme-service.ts`), and site `controllers/` only get **read-only** `ctx.models` (`site-app.ts:158-160`).
4. **`README.md:78` ("WordPress-style `/wp-json/wp/v2` API"):**
   - Partial compatibility: `wp-v2.ts:80-84` strips all HTML tags on post write into a single plain-text paragraph, and lacks `/wp/v2/comments`, `/revisions`, `/search`, `/themes`, `/plugins`.
5. **`README.md:80` ("page cache") & `developer-guide.md` (`MAYO_SHARED_STATE=db`):**
   - Multi-server `MAYO_SHARED_STATE=db` only syncs counters, challenges, leases, and global cache invalidation; plugin processes, theme builds, and local uploads are **not** multi-server safe.

---

## 2. Cross-Check Against Internal Reviews & Master Plan (Rule 4)

After forming our independent view from the code and benchmarks, we reviewed `docs/reviews/2026-11-30-framework-review.md`, `docs/AGENT_LOG.md`, and `docs/planning/implementation/framework-master-plan.md`.

### Findings already known in internal docs
- **Unsandboxed `astro-ssr` themes (`B11`, `F24`):** Known; gated behind `plugins:manage` + admin warning + planned marketplace signing. However, the underlying regex-only `scanPackageSecurity` bypass risk remains.
- **No Docker / 1-click deploy (`M5`):** Marked `⏭️ skipped by owner` in `framework-master-plan.md:121`.
- **View templates lack loops/partials (`F10`, `F13`):** Explicitly noted in `framework-master-plan.md:83, 86`.
- **Plaintext TOTP secrets:** Noted as a shortcut comment inside `totp-service.ts:10-11`.
- **Windows load-related test flakes (`AGENT_LOG.md:89-96, 110`):** Known history of 5000ms plugin init timeout and `site-dir.test.ts` cold-boot timeouts under CPU load.

### Items marked `✅ done` in `framework-master-plan.md` that are NOT truly done
1. **`B9` ("Finish Phase 2 async data layer", marked `✅`):** `db/client.ts:108-111` still casts `mysql.db` and `postgres.db` `as unknown as MayoDB` (`BetterSQLite3Database`), erasing type safety; `searchPublishedFts` still runs raw synchronous `better-sqlite3` queries that block the event loop for 18–31s at 1M posts.
2. **`B10` ("Multi-instance safety", marked `✅`):** Only rate limits, challenges, leases, and global cache version are shared; plugin activation/deactivation, theme builds (`buildRunning`), and local uploads still break across 2+ instances, and global cache invalidation wipes the entire 200-entry LRU every 2s.
3. **`C25` ("Accessibility audit WCAG 2.2 AA", marked `✅ 0 violations`):** `npm run test:e2e` failed on `premium-themes/journal` (`target-size` serious violation).
4. **`F10` / `F12` ("MVC conventions" & "Model Builder", marked `✅`):** Site controllers only get read-only `ctx.models` (`site-app.ts:158-160`), preventing real MVC write apps without importing internal core services.
5. **`F16` ("Theme/plugin SDK", marked `✅`):** Types and scaffolds exist, but there is no plugin test harness and `plugin-runner.cjs` lacks `setTimeout`, `Buffer`, `res.setHeader`, and `res.redirect`.
