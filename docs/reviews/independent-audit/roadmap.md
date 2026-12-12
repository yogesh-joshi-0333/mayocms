# Prioritized Roadmap & What to Keep

## What Is Good and Should Be Kept

- **Plugin Sandbox (`plugin-runner.cjs` + `security-scanner.ts`):** Node `--permission`, `--disallow-code-generation-from-strings`, empty `env`, no `--allow-net`, and host-side permission consent + re-consent on re-upload. This is Mayo's strongest technical differentiator.
- **SSRF Protection (`plugin-http.ts`, `webhook-service.ts`):** DNS pinning (`pinnedRequest`), IPv4/IPv6/CGNAT/Teredo/6to4 blocking, and redirect rejection.
- **Security Primitives:** Argon2id, SHA-256 hashed session tokens, WebAuthn verification (`passkey-service.ts`), CSRF Origin/Referer/Sec-Fetch-Site guard, CSP `script-src 'self'`, and hardened ZIP extraction (`zip-utils.ts`).
- **Payments Core (`payment-service.ts`, `stripe.ts`):** Server-side pricing, raw-body HMAC verification, idempotency keys, transactional event deduplication, and outbox delivery.
- **Site-Folder Separation (`MAYO_SITE_DIR`, `mayo.config.ts`) & Immutable Migrations:** Clean separation of user site data/code from framework updates.
- **AI Gateway (`ai-gateway.ts`, `proposals.ts`):** Policy modes (`off`/`read`/`proposals`/`direct`), audit log, and human-in-the-loop proposals.

---

## Ordered Remediation Plan

### Phase 1: NOW (Stabilize Beta, Fix Critical Scale/Security/CI Issues)

1. **Lazy-load `cli.ts` imports (`F-01`, `I-01`):** Move `server.ts`, `astro-theme-builder.ts`, `sharp`, and `ai/` imports inside command handlers so CLI commands drop from **15–18s** to **<200ms** (immediately fixing `site-dir.test.ts` and `root-scripts.test.ts`).
2. **Fix `journal` theme WCAG 2.2 AA touch target (`I-01`):** Increase `.story-lead > .story-text > .kicker > a` target size/spacing to `>=24x24px` so `npm run test:e2e` passes cleanly.
3. **Fix unbounded endpoints & N+1 queries (`B-02`, `B-03`, `B-04`, `B-05`):**
   - Paginate `GET /api/v1/users` and use `GROUP BY` in `GET /api/v1/users/roles`.
   - Clamp `limit` in `GET /api/v1/search` and paginate `getPublishedPostsByTerm`.
   - Batch `hydrateCustomFieldsForPosts` / `hydratePostCustomFields` with `inArray`, and give `/sitemap.xml` a lightweight query.
   - Move `ensureFtsIndex` out of per-request search.
4. **Add missing DB composite indexes & drop duplicates (`B-01`, `D-01`):** Add `(status, is_sticky, published_at, created_at)` and `(post_type_slug, status, is_sticky, published_at)` on `posts` across SQLite/PG/MySQL migrations.
5. **Encrypt `user_totp.secret` (`C-03`)** using `secret-box.ts` (`MAYO_SECRET_KEY`).
6. **Close DB & terminate plugin workers in `shutdown()` (`H-01`).**
7. **Remove `lowRisk: true` from `update_post` (`C-05`)** so AI `direct` mode cannot publish/modify posts via prompt injection.

### Phase 2: BEFORE 1.0 (Framework Foundations & Production Readiness)

1. **Fix `MayoDB` type safety (`A-01`):** Replace `as unknown as MayoDB` casts with a proper dialect-neutral async DB interface; ensure `test:postgres` and `test:mysql` pass cleanly.
2. **Expand `ControllerContext` & domain services (`A-02`, `A-03`):** Expose permission-checked `ctx.models` write/transaction APIs; split `wp-v2.ts`, `content-dynamic.ts`, and `model-service.ts` into clean domain services.
3. **Replace regex HTML sanitizer (`C-02`):** Use `parse5` or `isomorphic-dompurify` in `html-sanitizer.ts`.
4. **Harden Astro theme execution (`C-01`):** Require signed themes (`MAYO_MARKETPLACE_KEYS`) by default or isolate custom `astro-ssr` themes in a child process without host secrets.
5. **Complete plugin runtime & DX (`A-04`, `F-02`):** Add `res.setHeader`, `res.redirect`, `Buffer`, and `setTimeout` to `plugin-runner.cjs`; export a plugin test harness (`mayocms/plugin/test`).
6. **Stream logical backups (`D-02`)** so PG/MySQL backups don't OOM at 100k+ rows.
7. **Official deployment story (`H-02`):** Ship a `Dockerfile`, `docker-compose.yml` (Mayo + Postgres), and Nginx/Caddy reverse-proxy guide; publish `mayocms` and `create-mayo` to npm.
8. **Fix `wp/v2` HTML/Gutenberg write fidelity (`E-01`)** and reduce Vitest Windows re-import overhead (`I-01`).

### Phase 3: LATER (Post-1.0 Ecosystem & Verticals)

1. **Official Marketplace (`M3`):** Hosted catalog, licensing/checkout, automated package review pipeline.
2. **First-party Vertical Plugins:** E-commerce (catalogue, cart, inventory, tax), Memberships (tier-to-role sync), and ERP/CRM extensions (row-level ownership, audit log, CSV import/export).
3. **Horizontal Clustering:** Redis-backed `SharedState` & per-URL `RouteCache` invalidation + cluster-wide plugin/theme sync.
4. **Admin SPA Code-Splitting:** Lazy-load GrapesJS (`1.1 MB` chunk) and TipTap (`542 KB` chunk) only on routes that use them.
