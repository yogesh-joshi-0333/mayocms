# Area I: Quality of Tests

## 1. Observed Test Runs (Commit `ca9a2fd`)

- **`npm run typecheck`:** Passed (`0 errors, 0 warnings, 0 hints`).
- **`npm run lint`:** Passed (`0 errors, 50 warnings` — mostly unused destructured imports in `plugin-capabilities.ts`, `plugin-content.ts`, `plugin-roles.ts`, and unused `SAFE_SANDBOX_MODULES` in `security-scanner.ts:143`).
- **`npm test` (Vitest 5.1.2):** **FAILED** in **1,974.22s (~33 minutes)**:
  - Test Files: **4 failed | 157 passed | 3 skipped (164 total)**
  - Tests: **5 failed | 656 passed | 18 skipped (679 total)**
  - Failed tests:
    1. `tests/integration/no-code-routes-plugins.test.ts:154` — `expected 500 to be 200` (flaky under parallel load; passed in isolation).
    2. `tests/integration/security-hardening.test.ts:267` — `expected 500 to be 200` on plugin activation (flaky under parallel load; passed in isolation).
    3. `tests/integration/security-hardening.test.ts:374` — `expected 500 to be 200` on plugin activation (flaky under parallel load; passed in isolation).
    4. `tests/unit/root-scripts.test.ts:11` — `Test timed out in 60000ms` running `npm run cli -- --help` (took 87.3s under load; passed in **51.4s** in isolation).
    5. `tests/integration/site-dir.test.ts:129` — `CLI mayo start runs pending migrations automatically and starts the server` -> `expected false to be true` (**deterministic failure** even in isolation: cold boot did not answer `/api/v1/setup/health` within the ~20s poll loop).
- **`npm run test:e2e` (Playwright):** **FAILED** (after installing Chromium):
  - **1 failed | 37 passed | 31 did not run (69 total)** in 6.5m.
  - Failed: `tests/e2e/premium-themes.e2e.ts:253:7 › premium theme journal › home renders accessibly` (`[serious] target-size` WCAG 2.2 AA violation).
- **`npm run test:postgres` / `npm run test:mysql`:** Not run (no PostgreSQL or Docker installed; XAMPP MySQL present but unconfigured for test DB).

---

## 2. Structural Test Quality Issues

1. **Extreme module re-evaluation overhead (`CONFIRMED`):**
   - Vitest reported: `570 modules were evaluated 17659 times · 1873.30s total, 34% of tracked time`. Full test isolation across 164 files causes massive Astro/Drizzle/Express re-import overhead on Windows (33 min runtime), directly causing CPU-starvation flakes in child-process tests (`--permission` plugin fork 5000ms init timeout and `mayo start` 20s boot timeout).
2. **Flaky time-dependent tests (`CONFIRMED`):**
   - `no-code-routes-plugins.test.ts:153` (`setTimeout(r, 2500)` waiting for child restart) and `security-hardening.test.ts` (5000ms plugin init timeout) fail under parallel worker load.
3. **Untested / under-tested areas (`LIKELY`):**
   - **Scale & performance:** Zero tests for >100 posts/users, missing-index regressions, or N+1 query counts.
   - **PostgreSQL / MySQL in local dev:** Requires external DB servers; `test:postgres` / `test:mysql` cannot run out of the box without Docker.
   - **Upgrade from older release:** No test restoring an older schema version backup and running migrations forward.
   - **Plugin sandbox prototype pollution:** `security-hardening.test.ts` tests `Buffer.constructor` and `net.connect`, but does not test runner-realm `Object.prototype` / `Array.prototype` pollution or `astro-ssr` theme dynamic `import()` bypasses.
