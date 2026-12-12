# Area C: Security (OWASP ASVS Level 2 Checklist)

## 1. Authentication, Sessions & Access Control

- **Passwords (`services/auth/password.ts`):** Argon2id hashing (`CONFIRMED`). Strong password policy on setup and user creation (min 8 chars, upper, lower, digit).
- **Sessions (`services/auth/auth-service.ts`, `routes/auth.ts:121-127`):** Session tokens are 32-byte random values stored as SHA-256 hashes in `sessions` (`CONFIRMED` by `security-hardening.test.ts`), `httpOnly`, `sameSite: 'lax'`, `secure` when HTTPS/proxy-HTTPS. Periodic cleanup every 6h.
- **Passkeys (`services/auth/passkey-service.ts`):** Verifies `origin`, `rpIdHash`, `UP`/`UV` flags, sign counter, and registration `attestationObject` (`LIKELY`, verified in `security-and-emdash.test.ts`). Challenges are stored in `sharedState` with TTL and cap (`MAX_ENTRIES_PER_SPACE = 10_000`).
- **Two-Factor Auth (`services/auth/totp-service.ts`):** RFC 6238 TOTP with constant-time compare (`timingSafeEqual`), replay protection (`lastUsedStep`), and rate-limited `mfaTicket` (`MAX_TOTP_TICKETS = 10`, 5 attempts each).
  - **Finding C-01 (`CONFIRMED`, Medium):** `user_totp.secret` is stored in **plaintext** in the database (`totp-service.ts:10-11, 104`), even though `services/ai/secret-box.ts` (`MAYO_SECRET_KEY`) already exists in Mayo. A SQL injection or backup leak exposes all users' TOTP seeds.
- **Password Reset (`services/auth/password-reset.ts`):** 32-byte random token stored as SHA-256 hash, 1h TTL, single-use transactional check, revokes all user sessions on reset, non-enumerating response (`CONFIRMED`).
- **RBAC (`middleware/auth.ts`):** Route-level `requireAuth()` / `requirePermission()` / `optionalAuth()` coverage across `routes/*.ts` was audited and found consistent: admin/mutating routes enforce permissions, `super-admin` bypasses checks, and `refuseAiWrite` blocks AI clients from mutating non-AI endpoints directly.

---

## 2. Injection, XSS, CSRF, SSRF & Path Traversal

- **SQL Injection (`LIKELY`):** Core queries use Drizzle parameterized builders; `model-service.ts` validates table/column identifiers against strict regexes (`[a-z][a-z0-9_]*`) and passes values as parameters.
  - **Note (`LIKELY`, Low):** `pgSql` (`model-service.ts:89-92`) replaces all `?` characters with `$1, $2, ...` via regex `text.replace(/\?/g, ...)`. While current callers only pass parameterized queries without literal `?` in SQL text, any future SQL containing `?` in a literal or JSONB operator would break or misbind.
- **XSS in Plugin/Route HTML (`CONFIRMED`, High):**
  - `services/content/html-sanitizer.ts:62-111` (`sanitizePluginHtml`) uses **regexes** rather than an HTML parser (`parse5` or DOMPurify). Regex-based HTML sanitizers are historically fragile against malformed tags, comment edge cases (`<!--<a href="-->`), and mutation XSS (mXSS) when re-parsed by browsers.
- **CSRF (`CONFIRMED`):** `app.ts:128-206` enforces `Sec-Fetch-Site`, `Origin`, and `Referer` checks against `Host` / `CORS_ORIGIN` on cookie-authenticated state-changing requests to `/api/v1`, `/wp-json`, and developer `routes.ts`.
- **SSRF (`CONFIRMED`):** `services/plugins/plugin-http.ts` blocks private/loopback/CGNAT/link-local/ULA/6to4/Teredo/IPv4-mapped IPv6 addresses, resolves DNS once, and connects to the pinned IP (`pinnedRequest`) with `redirect: 'error'` / re-validation, preventing DNS rebinding. `webhook-service.ts` reuses this guard.
- **ZIP Upload & Path Traversal (`CONFIRMED`):** `services/shared/zip-utils.ts` checks `PK\x03\x04` magic bytes, rejects symlinks (`0o120000`), enforces entry count (500), per-file (25 MB), total (50 MB), and compression ratio (100:1) limits, normalizes paths, and verifies `targetDir + sep` containment. `theme-file-editor.ts` verifies `realpathSync.native()` containment.

---

## 3. Plugin Sandbox, Themes, AI/MCP & Payments

1. **Plugin Sandbox (`plugin-runner.cjs` + `security-scanner.ts`):**
   - **Strong isolation (`CONFIRMED`):** Runs third-party plugins in a separate `child_process.fork` with `--permission --allow-fs-read=<pluginDir> --allow-fs-read=<runnerDir> --max-old-space-size=64 --disallow-code-generation-from-strings`, empty `env: {}`, no `--allow-net`, and a `vm.createContext(..., { codeGeneration: { strings: false, wasm: false } })` with a 1s CPU timeout.
   - **Residual risk (`LIKELY`, Medium):** Objects passed into the `vm` from the runner (`req`, `ctx.createRouter()._routes`) come from the runner's V8 realm, so plugin code can reach `Object.prototype` / `Array.prototype` in the runner process (acknowledged in `plugin-runner.cjs:39`). While `api_call` uses `{ __proto__: null }`, other IPC messages (`emit_hook`, `apply_filter`, `rpc_res`) and runner internals (`Array.prototype` methods) remain exposed to prototype pollution within that plugin's child process.

2. **Unsandboxed `astro` / `astro-ssr` Themes (`CONFIRMED`, Critical/High):**
   - `routes/themes.ts:110-112` gates `astro` / `astro-ssr` themes behind `plugins:manage`, and `astro-theme-builder.ts` + `theme-service.ts` compile and `import()` theme `entry.mjs` **directly into the main Express Node.js process** with full `fs`, `process.env` (`DATABASE_URL`, `MAYO_SECRET_KEY`, `STRIPE_SECRET_KEY`), and `child_process` access.
   - `scanPackageSecurity` (`security-scanner.ts:40-79`) only checks static regexes (e.g. `require('node:fs')`, `eval(`), which are trivially bypassed via string concatenation (`const m = 'node:' + 'fs'; await import(m)`), `globalThis['process']`, or `node:os` / `node:http` (not in `CRITICAL_RULES`). `astro-theme-builder.ts:83-90` (`isAllowedImport`) only checks static Rollup import IDs, not dynamic `import()` or `process.env`.

3. **AI / MCP Prompt Injection (`CONFIRMED`, Medium):**
   - `ai-gateway.ts` + `assistant.ts` + `untrusted.ts` wrap site content in untrusted-data notices and default to `proposals` mode (human approval required).
   - However, in `direct` policy mode, `create_post` and `update_post` are marked `lowRisk: true` (`builtin-tools.ts:238, 343`), allowing an indirect prompt injection in comments or drafts to publish or modify content without human confirmation.

4. **Payments (`services/payments/payment-service.ts` & `stripe.ts`):**
   - **Solid (`CONFIRMED` by code reading + `payments.test.ts`):** Totals and currency are computed server-side; Stripe webhook verifies raw body HMAC-SHA256 with 300s timestamp tolerance (`WEBHOOK_TOLERANCE_SECONDS`); idempotency keys and transactional event-ID deduplication prevent replay/double-fulfilment; livemode, currency, and amount mismatches are flagged; refunds validate integer minor units and cap against `amountTotal - refundedAmount`.

5. **Dependencies (`CONFIRMED`):**
   - `npm install` reported **10 vulnerabilities (1 low, 9 moderate)**. (CI runs `npm audit --omit=dev --audit-level=critical`.)
