# Mayo: Full Review (Code, Functionality, Workflow, User and CEO View)

**Date:** 2026-11-30 · **Commit reviewed:** `c65d32e` (main) · **Scope:** `packages/core`, `packages/create-mayo`, CI, docs, plans

---

## 1. Verdict in one paragraph

Mayo already has an impressive set of features for its age: setup wizard, white-label admin, block editor, custom post types and fields, a WordPress-compatible API, sandboxed plugins with permission consent, webhooks, jobs, backups, S3, i18n and a WXR importer. CI is green on Windows, macOS and Linux. **But it isn't yet a framework that others can build on safely.** Four things are missing:

1. A few real bugs and security gaps remain (passkeys, transactions, rate limiting, vulnerable dependencies).
2. The headline ideas exist only on paper: the AI-native framework, multi-database support and the marketplace.
3. Features are being added faster than they are hardened, documented or used by real users.
4. The engineering workflow (AI agents merging straight to `main`) doesn't scale.

**Recommendation:** freeze new features for 2–3 weeks, fix sections 3 and 4 below, ship a public **v0.1 "WordPress-style CMS"** with docs and a demo, and only then start the AI-native phases.

### Scorecard

| Area | Score | Comment |
|---|---|---|
| Feature breadth | 8/10 | More than most v0.1 CMSs |
| Code correctness | 6/10 | Tests pass, but there are concurrency and protocol bugs (section 3) |
| Security | 6.5/10 | Plugin sandbox and CSRF are strong; passkeys, rate limits and dependencies are weak |
| Framework readiness (MVC, multi-DB, extension API) | 3/10 | Mostly planned, not built |
| Developer experience | 5/10 | Scaffolds and CLI exist; no docs site, no stable plugin/theme API spec |
| Site-owner experience | 6/10 | Good wizard and admin; no password reset email, no demo, needs Node 26 |
| Release readiness | 4/10 | No docs, no npm release, no upgrade path tested |
| Business readiness | 2/10 | Marketplace (the revenue source) not started; no users yet |

---

## 2. What is good (keep it)

- **Single-process architecture** (Express + Astro SSR + SQLite) means a genuinely simple install.
- **Plugin sandbox:** a child process with `--permission`, no network, host-side `ctx.http.fetch` with SSRF guards, consented permissions, and re-consent on re-upload. This is a real differentiator over WordPress.
- **CSRF guard** (Origin, Referer and Sec-Fetch-Site checks), the CSP `script-src 'self'`, and a hardened ZIP extractor (staging, ratio limits, path containment).
- **Immutable, hash-locked migrations** with integer `wp_id` counters that are never reused.
- **Backup and restore:** online backup, integrity check, safety copy and rollback.
- **CI on 3 operating systems** and a habit of writing tests per feature (37 files, 105 tests).
- **`AGENTS.md` and `docs/AGENT_LOG.md`:** a good basis for AI-assisted development.

---

## 3. Bugs and security issues (fix first)

| # | Severity | Issue | Where | Fix |
|---|---|---|---|---|
| B1 | **High** | **Passkey login skips required WebAuthn checks.** It verifies the challenge and signature but not `clientData.origin`, the RP ID hash in `authenticatorData`, or the user-present/user-verified flags. It also ignores the authenticator's sign counter (it just increments its own). | `services/auth/passkey-service.ts` (~L103–151) | Verify origin = `SITE_URL`, `rpIdHash = sha256(rpId)`, the UP flag (and UV if required), and that the authenticator counter is greater than the stored one. Add tests for each rejection. |
| B2 | **High** | **Memory exhaustion through passkey challenges.** `challenges` is an unbounded in-memory `Map`. `POST /auth/passkeys/login/options` is public and not rate-limited, and expired entries are only removed when they are used. | `passkey-service.ts:18–29`, `routes/auth.ts:399` | Cap the map (e.g. 10,000), sweep expired entries on a timer, and rate-limit per IP. |
| B3 | **High** | **`npm audit`: 1 critical, 4 high in production dependencies:** `astro` (critical), `@astrojs/node`, `sharp`/libvips (image-decoding CVEs; Mayo processes user uploads), and `zod`. | `package.json` | Plan the Astro 5→7, `@astrojs/node` 9→11 and Zod 3→4 upgrades as one task with full CI. Bump `sharp` separately and soon. |
| B4 | Medium–High | **`execTransaction` on SQLite is unsafe under concurrency.** It runs manual `BEGIN … COMMIT` on the single shared connection with `await`s in between. Other requests' queries can run inside someone else's open transaction (and be rolled back with it), or hit "cannot start a transaction within a transaction". | `db/async-adapter.ts`; used at `routes/content-dynamic.ts:366, 697, 861` | For SQLite, run the callback with no `await` inside a real `better-sqlite3` transaction, or serialise transactions with an async mutex. Add a concurrency test that runs two saves in parallel. |
| B5 | Medium | **No `trust proxy`.** Behind nginx or Caddy, every client appears as `127.0.0.1`, so the login limiter treats all users as one IP: one attacker locks everyone out. `req.secure` and `req.protocol` are also wrong. | `app.ts` (no `app.set('trust proxy', …)`) | Add a `TRUST_PROXY` env setting (default off; documented for reverse proxies) and test it. |
| B6 | Medium | **Rate limiting exists only on password login.** It's missing on public comment submit, form submit, passkey options and verify, search, and `/setup/install`. Honeypots aren't rate limits. | `routes/auth.ts` only | Add one shared limiter middleware and apply it to all public POST routes and search. |
| B7 | Medium | **Cache-busting the page cache:** the cache key is `originalUrl` including the query string, so `/?x=1`, `/?x=2` and so on evict real pages from the 200-entry LRU. | `app.ts:310` | Key on the path plus an allowlist of query params (`page`, `s`, `lang`), and skip caching responses to unknown queries. |
| B8 | Medium | **"PostgreSQL support" isn't wired:** `getDatabase()` always opens SQLite, `createPostgresDatabase`/`detectDatabaseDialect` aren't used at runtime, and there are no PostgreSQL migrations or CI job. The v1-roadmap log calls Feature 9 "implemented". | `db/client.ts`, `db/postgres-client.ts` | Relabel it as a "foundation" in docs and README now. Finish the work in Phase 3. |
| B9 | Medium | **Phase 2 async migration is half done:** 167 synchronous `.get()`/`.all()`/`.run()` calls remain in 22 files (plugin-loader, tools, webhooks, users, importer, seeder, job-queue, media, passkey, taxonomies, cli, mcp, search, menus, comments, form-builder…). | see `grep` | Finish it before any PostgreSQL work; otherwise the multi-DB promise can't be met. |
| B10 | Low–Medium | **Multi-instance assumptions:** the rate limits, route cache, passkey challenges and plugin process registry live in memory, and the backup scheduler and job worker run in *every* process. Fine for one process, wrong for "larger multi-instance deployments" (as the PostgreSQL docs claim). | various | State "single instance only" in the docs until shared state exists. |
| B11 | Low | **Themes of type `astro-ssr` run unsandboxed** in the main process (gated by `plugins:manage`). That's acceptable by design, but it's not stated in SECURITY.md. | `services/themes/theme-service.ts` | Document it, and show a warning when such a theme is uploaded. |
| B12 | Low | **Marketplace integrity ≠ authenticity:** the SHA-256 checksum comes from the same catalog that serves the download. If the catalog is compromised, a malicious package passes. | `services/marketplace/marketplace-service.ts` | Sign packages (ed25519 publisher and registry keys) before the marketplace goes live. |

---

## 4. Functionality gaps (vs. what a CMS and framework needs)

### 4.1 Missing for a usable v0.1 CMS
| Gap | Why it matters |
|---|---|
| **No email sending at all.** The SMTP settings exist in `env.ts`, but nothing sends mail. That means no password reset by email, no new-user invite, and no comment or form notifications. | Site owners will get locked out; the only recovery is the CLI. This is a top support issue for any CMS. |
| **No menus or widgets editor on the public theme** beyond the basics, and no customiser preview. | WordPress users expect live preview. |
| **No content preview** of drafts on the real theme. | Editors expect "Preview" before "Publish". |
| **No media editing** (crop, focal point) and no bulk actions. | Daily editor friction. |
| **No users self-service** (registration toggle, profile, 2FA via TOTP). Passkeys exist, but TOTP is the expected baseline. | Security expectations. |
| **No update or upgrade path for Mayo itself** (migrations run, but no "update Mayo" flow or changelog check). | Every production install will need it. |
| **No accessibility audit** of the admin and default theme. | Legal requirement in many markets; a strong selling point. |

### 4.2 Missing for a *framework* (the stated goal)
| Gap | Notes |
|---|---|
| **No stable, documented extension API.** The plugin `ctx`, hook names and payloads, theme template contract and REST contract have no versioned spec. | Developers can't build or sell themes and plugins against a moving target. Publish `@mayo/plugin-api` types with semver. |
| **No site-folder model** (`mayo new`, `mayo.config.ts`, site code outside the framework). Sites live inside `packages/core`. | Every framework update will conflict with user customisations. This is Phase 1 of the AI-native plan, and it should come *before* new features. |
| **No MVC conventions or `make:*` generators**, no user-defined routes, no Model Builder with real tables. | Planned, Phases 1, 4 and 5. |
| **AI layer is minimal:** MCP has about 6 tools, with no proposals, approvals, audit log, prompt-injection defences or generated `AGENTS.md` context. | The core differentiator in the plan isn't started. |
| **`create-mayo` isn't usable yet** (not published), and the Quick Start is a git clone. | Fine for pre-release; needed before announcing. |

---

## 5. Engineering workflow issues

| # | Issue | Fix |
|---|---|---|
| W1 | **AI agents merge feature branches straight into `main` with no PR or review.** 9 features landed in one day. | Require PRs to `main`, CI must pass, and one review (human, or a second agent following a checklist). Turn on branch protection on GitHub. |
| W2 | **Lint isn't in CI** (only build, typecheck and test). Lint failed locally after `git pull` until `npm install`. | Add `npm run lint` and `npm audit --omit=dev --audit-level=high` to CI. |
| W3 | **No coverage gate, and no PostgreSQL job in CI.** | Add `test:coverage` with a minimum (e.g. 70% lines). Add a Postgres service job once B8 starts. |
| W4 | **`docs/AGENT_LOG.md` has duplicated sections** ("chore/eslint9-config" and "feat/security-review-and-async-db" appear twice), and log entries claim things the code doesn't fully do (Feature 9). | Agents append only; a reviewer checks claims against code; add a "verified by" line. |
| W5 | **5 commits contain `Co-Authored-By: Claude …`** although the owner wants no AI contributors. | Configure the agents not to add trailers. Decide whether to rewrite history (needs a force-push). |
| W6 | **15 merged remote branches were never deleted.** | Delete merged branches; enable "auto-delete head branches" on GitHub. |
| W7 | **Planning docs (`docs/planning/`) disagree with the code** (Node 20.18, port 3000 vs 4444, `DATABASE_PATH` vs `DATABASE_URL`, phases marked both done and not started). | Mark the folder "historical" (done) and move the live specs into the docs site. |
| W8 | **No release process:** no versioning policy, changelog discipline or tagged releases. | Adopt semver plus Changesets (or a manual `CHANGELOG.md` per PR), and tag `v0.1.0`. |
| W9 | **No error tracking or telemetry** (even opt-in), and no `/health` metrics beyond basics. | Add structured logs plus an opt-in, anonymous install ping later, so you know how many sites exist. |

---

## 6. User perspective

### Site owner / agency
- 👍 The 5-step setup wizard and white-label branding are strong.
- 👎 **It requires Node 26 plus native modules** (better-sqlite3, argon2, sharp). Many cheap hosts and cPanel servers can't run it. **Offer a Docker image and a 1-click deploy** (Railway, Render, Fly, a DigitalOcean droplet).
- 👎 **Forgot-password doesn't work** (there's no email).
- 👎 **No docs site, no demo site, no screenshots** in the README. People decide in about 30 seconds.
- 👎 Header branding confusion: the public site shows the *admin* `brandName` instead of `siteTitle` (open decision).

### Content editor
- 👍 Block editor, custom fields, revisions, scheduling, i18n.
- 👎 No live preview, no media crop, no bulk edit, no autosave indicator in the UI (verify), and no keyboard-shortcut help.

### Theme / plugin developer
- 👍 Scaffolds, hooks and filters, the WP-compatible API.
- 👎 **No API reference, no starter-theme guide, no type package, no local dev loop docs** (how to hot-reload a plugin in the sandbox), and no compatibility promise. Without these, nobody will build for the marketplace.

### Visitor
- 👍 Fast SSR pages, sitemap and robots, hreflang.
- 👎 No published Lighthouse or accessibility score for the default theme; test and advertise it.

---

## 7. CEO perspective

| Topic | Observation | Recommendation |
|---|---|---|
| **Positioning** | Three stories compete: "WordPress in JS", a "headless/WP-compatible API", and an "AI-native framework". Splitting focus confuses users and investors. | **Lead with one:** *"The secure, modern WordPress alternative in JavaScript: plugins can't hack your site."* Keep the AI-native story as the roadmap and a "coming soon" section. |
| **Competition** | EmDash (Cloudflare, Astro, sandboxed plugins), Payload, Strapi, Ghost, Directus. | Differentiate on **self-hosted anywhere, WordPress import with Gutenberg, WP-compatible API, sandboxed plugins with consent**. Publish a comparison table. |
| **Scope vs. quality** | 9 roadmap features in a day, by AI agents, with no users. That creates maintenance debt and security surface, not value. | **Feature freeze → harden → launch → learn from users.** Track usage before building Phases 3–9. |
| **Revenue** | The marketplace is the only revenue plan and it isn't started; it also needs package signing (B12), a stable API (4.2) and developers. | Phase it: (1) your own premium themes on the website (fastest revenue), (2) paid setup or hosting for agencies, (3) an open marketplace with a revenue share. |
| **Hosting gap** | The Node 26 and native-module requirement blocks the "WordPress audience". | "Mayo Cloud" managed hosting could become the main revenue later (like WordPress.com and Ghost Pro). Start with a Docker image now. |
| **Trust and brand** | Private repo, no docs, no demo, no security policy contact tested, AI co-author trailers. | Public launch checklist: docs site, demo, `SECURITY.md` contact, clean history, logo, `mayo.devyogesh.com` live. |
| **Legal** | Trademark check for "Mayo" (Mayo Clinic holds marks) and employer IP confirmation were open earlier. | Resolve both before going public. |
| **Metrics** | None defined. | Define v0.1 success: X installs, Y GitHub stars, Z developers building plugins in 90 days. |

---

## 8. Action plan

### Now (next 1–2 weeks): "make it safe and honest"
1. B1, B2: fix passkey verification and the challenge store, with tests.
2. B3: patch `sharp`; plan the Astro 7 / Zod 4 upgrade branch.
3. B4: fix `execTransaction`, plus a concurrency test.
4. B5, B6: add `TRUST_PROXY` and a shared rate limiter on all public POST routes.
5. B8: correct the docs and README: PostgreSQL = foundation only; single instance only.
6. W1, W2: branch protection, PR-only merges, lint and `npm audit` in CI.

### Next (weeks 3–6): "make it launchable"
7. Email sending (SMTP) → password reset, invites, notifications.
8. Finish the Phase 2 async migration (B9).
9. Site-folder model + `create-mayo` tested via `npm pack` (AI-plan Phase 1).
10. Docs site at `mayo.devyogesh.com/docs`: install, admin guide, theme guide, plugin guide plus API reference, deployment (Docker, nginx, Caddy).
11. Docker image + a 1-click deploy button; demo site.
12. Public launch v0.1.0 (Show HN, Reddit, dev.to).

### Later (after real users)
13. PostgreSQL end-to-end (Phase 3), Model Builder (Phase 4), declarative routes (Phase 5).
14. AI tools + proposals + audit (Phases 6–8), starting with read-only analysis tools (SEO and accessibility audits) because they're safe and demo well.
15. Premium themes → marketplace with signed packages (B12).

---

## 9. How this review was done (and its limits)

- I ran `npm audit --omit=dev`, `npm run lint`, CI config inspection, a full knowledge graph of the repo (graphify: 1,739 nodes), and targeted reads of the security-critical modules: auth/passkeys, transactions, the database clients, routes and their guards, the page cache, backups, marketplace, themes and plugins.
- I counted sync database calls, unguarded routes and rate-limit coverage with `grep`.
- **I didn't run the full test suite or build in this pass.** Earlier runs: CI green on 3 operating systems; 37 files and 105 tests passing according to the agent log. I didn't click through the admin UI, and I didn't review every React view line by line.
- Severities are my judgement. Confirm B1, B2 and B4 with the suggested tests before relying on them.
