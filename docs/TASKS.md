# Mayo task queue

**This is the single list of "what to do next".** `docs/AGENT_LOG.md` is the history (what was done and how it was checked); this file is the future. Keep it current: every PR that finishes or changes a task edits its row here.

Last updated: 2026-12-24 (R4: Image Gallery plugin + local images in plugin HTML; Events Calendar plugin, analytics needs core R4c; Booking plugin; FAQ and Testimonials plugin; redirects UI is already in core).

## How to pick work (read this first)

1. `git pull`, then read `AGENTS.md` and this file. Skim the last 5 entries at the bottom of `docs/AGENT_LOG.md`.
2. Check the state of GitHub first: `gh pr list --state open`. An open PR from an earlier session may already be the task you were about to start. Finish or merge it before starting new work.
3. Take the **first task in "Ready now" that is not claimed** (no open PR or branch for it). Work in the order listed: core before new features (the owner's rule).
4. **If "Ready now" is empty, stop and say so.** Do not invent work. Do not start anything from "Waiting on the owner" or "Needs the owner's PC".
5. Do the task the way "Rules for every task" says below, then update this file and add a dated entry to the bottom of `docs/AGENT_LOG.md`.
6. Then take the next Ready task. Keep going until the queue is empty or you are blocked.

## Rules for every task

- Branch from `main` (`git checkout -b <type>/<short-name> origin/main`). Never commit to `main`.
- **Test first.** Every fix or feature gets a test, and the test must fail without the change (prove it: undo the change, run the test, see it fail, restore).
- Check **locally before pushing**: `npm run build`, `npm run typecheck`, `npm run lint` (0 errors), then the tests you touched (`cd packages/core && npm test -- <files>`). The full suite (`npm test` in `packages/core`) takes about 10 minutes; run it once before opening the PR. One test (`tests/unit/sanitizer-linear-time.test.ts`) can fail under that load and passes alone.
- Push once per finished chunk, open **one PR**, and merge it yourself with `gh pr merge <n> --squash --admin` **only when every required check is green** (the owner allows this). Never bypass a check that failed or is still pending.
- **Do not wait for CI. The owner dislikes it.** After you push, start the next task straight away and look at your PRs between tasks (`gh pr list`, `gh pr checks <n>`); merge the ones that have turned green, fix the ones that failed. Waiting is only for when there is truly no other work. A long local run (the full suite takes about 10 minutes) goes in the background while you do read-only work (docs, review, planning) on the same checkout, or work on another branch in a second `git worktree`.
- **CI on a pull request is quick on purpose** (lint, build, typecheck, plus database suites, browser tests and audit when their files change). The Windows, macOS and Linux test runs happen weekly, by hand and with the `full-ci` label. So the full local suite is your test run: do it before you push. Add the `full-ci` label before a release.
- Several PRs that all append to `docs/AGENT_LOG.md` conflict with each other. Keep chunks big enough to be one PR, or merge them one at a time and rebase.
- Commits and PR text: no `Co-Authored-By` lines and no tool names (owner's rule, see `AGENTS.md`).
- **Never** (without the owner's explicit yes in chat): add or upgrade an npm dependency; create an account, database or project on an outside service; spend money; change CI timeouts beyond what is already there; weaken the CSP, plugin sandbox, consent screens or input validation.
- **Never put in this public repo:** keys, tokens, the contents of `mayo-premium`, `mayo-company` or `mayo-store-test`, prices or revenue figures, customer data.
- Cross-platform is priority #1: use `node:path`, never a hard-coded `/` in file paths or a shell command that exists on only one OS.
- Keep CI jobs fast: a job over 5 minutes is a bug to fix (the `install` and database jobs have 8 because a real install and a full database run need about 4).

## Ready now (take the first free one)

### R1. Fix the bugs from the 2026-12-23 scan (before any new feature)
Work through [docs/reviews/2026-12-23-framework-scan.md](reviews/2026-12-23-framework-scan.md): group A (users lose content or access) first, then B, then C, in ID order. Follow "How an AI agent should use this file" there: show each bug with a failing test first, group IDs that touch the same file into one PR, and mark the ID "Done, #PR". The security items of that scan are in the owner's private notes and are fixed on the owner's PC.
**Status 2026-12-23:** the security items, A1 to A6, A13 and B3 to B7 are done (PR `fix/access-checks`). A7 is done (PR `fix/restore-migrate`), A8 is done (PR `fix/updater-backup-check`), A9 is done (PR `fix/json-import-remap`), A10 is done (PR `fix/gutenberg-gaps-nesting`), A11 is done (PR `fix/tiptap-html-blocks`), A12 is done (PR `fix/wp-trash`), A14 is done (PR `fix/admin-color-partial-save`), A15 is done (PR `fix/ai-tables-backup`), B1 is done (PR `fix/public-login-2fa`), B2 is done (PR `fix/theme-account-pages`), B8 posts per page is done (PR `fix/posts-per-page`), B8 timezone + date format is done (PR `fix/site-date-format`), B8 permalinks: the field is hidden (PR `fix/hide-permalink-setting`), B9 is done (PR `fix/s3-media-urls`), B10 is done (PR `fix/uploads-dir`), B11 is done (PR `fix/theme-update-rebuild`), B12 is done (PR `fix/wp-api-links`), B13 is done (PR `fix/mcp-standard-clients`), B14 is done (PR `fix/revision-restore-cache`). B15 is done (PR `fix/import-search`), B16 is done (PR `fix/client-errors-4xx`), B17 is done (PR `fix/cors-origin-csrf`), B18 is done (PR `fix/reset-username-case`), B19 is done (PR `fix/locale-listings`), B20 is done (PR `fix/content-list-pages`), B21 is done (PR `fix/own-account-security`), B22 is done (PR `fix/entity-double-decode`), B23 is done (PR `fix/mysql-long-text`; existing MySQL model columns made before it stay TEXT until changed by hand: `ALTER TABLE m_<model> MODIFY COLUMN <field> LONGTEXT`). C2 is done (PR `fix/interrupted-update`). C1 is done (PR `fix/backup-after-restart`). C3 is done (PR `fix/stale-running-jobs`). C4 is done (PR `fix/health-bound-host`). C5 is done (PR `fix/rollback-all-packages`). C6 is done (PR `fix/gateway-hook-retry`). C7 is done (PR `fix/setup-sqlite-after-failed-db`). C8 is done (PR `fix/plugin-jobs-once`). C9 is done (PR `fix/theme-request-no-rescan`). C10 is done (PR `fix/plugin-restart-crash`). Do not redo them. Every A, B and C row is now done: R1 is finished.
*Done when:* every A, B and C row is marked done or "not a bug" with the reason.

### R2. Plugin platform readiness for commerce, membership and courses (core)
The owner wants a real ecosystem: shop (WooCommerce class), membership, courses (LMS), payment gateways and the plugins that extend them, built as plugins on a platform that can carry them. Mayo plugins can already own tables (`models:own`), add public pages (`site:pages`), keep a visitor session (`site:session`), take Stripe checkout and refund (`payments:*`), send mail, add roles, post types and admin pages. What is missing is below. Check each against the code first (`packages/core/src/server/services/plugins/`, `docs/extension-api.md`); build only what is really missing, one PR per item, each with a test and an `extension-api.md` section:
1. **Payment gateway API.** Today payments are a core Stripe flow (`payments:checkout`). Add a way for a plugin to *be* a gateway: register a provider (id, name, currencies), create a checkout, receive its webhook, refund. The Shop and every other plugin then pick a gateway without knowing which. Webhooks arrive without a session: define how a plugin gets a public, signature-checked inbound route.
2. **HTML email.** `mail:send` is plain text only. Add safe HTML (sanitised, with a plain-text twin) and a template hook so order, welcome and course emails look designed.
3. **Protected downloads.** Digital products and course files: files outside `/uploads`, served only after a permission check (licence, purchase, membership), with signed short-lived links.
4. **Theme integration.** A theme must be able to show plugin data (product grids, course lists) without reaching into plugin internals: a documented way for a plugin to expose read-only data and template parts to themes (and a fallback when the theme does not know the plugin).
5. **Plugin dependencies and extension points.** A gateway plugin depends on the Shop; an add-on depends on a base plugin. `plugin.json` `requires: [{slug, mayo-range}]`, install and activate order, a clear message when missing, and hooks/filters a base plugin can publish for add-ons.
6. **Scheduled and background work for plugins** (subscriptions renewals, drip content, abandoned-cart mail): check what `plugin-schedules` gives and fill the gaps.
7. **Members.** `visibility: members` exists. Add what membership needs: plans/levels a plugin can grant and check (`ctx.members`), content restricted by level, expiry.
Write what you find into `docs/planning/implementation/ecosystem-platform.md` (short) and add a row to this file for anything you cannot finish.
*Done when:* each item is built with tests, or listed here with the reason it was left.

### R3. Developer kit and developer docs
"We need developers": make building on Mayo easy and safe. Public repo, no private material.
- `mayo scaffold:plugin` and `scaffold:theme` already exist: check they produce a plugin/theme that installs, activates and passes the security scanner on the first try, and add a test that scaffolds, packs and installs one.
- `mayo plugin:test` (or a documented Vitest recipe): run a plugin's hooks and routes against a throw-away site, so authors can test without a server.
- Docs: "Build your first plugin in 30 minutes", "Build a theme", "Package and publish" (ZIP, signing with `marketplace:sign`, the marketplace listing rules), "Review guidelines" (what the scanner and a human check), a plugin and theme **reference list** of every hook, permission, model field type and theme API function (generate it from the code where possible so it cannot drift).
- A `CONTRIBUTING` section for plugin and theme authors, and issue templates for "plugin request" and "theme request".
**Status 2026-12-24:** all items done: scaffold -> pack -> install test, `mayocms/testing`, the five docs pages and the reference list (merged), and the CONTRIBUTING section "Plugin and theme authors" with the `plugin_request` / `theme_request` issue templates (PR `docs/plugin-author-contributing`, test `tests/unit/contributing-docs.test.ts`).
*Done when:* the docs pages and tests are merged and a fresh author can follow them without help.

### R4. Free plugin and theme collection in this repo (MIT)
Free, public, own-name equivalents of the popular WordPress kinds, built as Mayo plugins in `free-plugins/` (existing: `mayo-seo`, `mayo-social-share`, `mayo-related-posts`, `mayo-newsletter`, `mayo-faq`, `mayo-booking`, `mayo-events`) and Astro themes in `free-themes/` (new folder, shared kit like the premium themes). **Never copy code, names or branding of WordPress plugins or themes** (write our own; use our own names). Order, one PR per plugin or theme, each with a README, `plugin.json`/`theme.json`, tests, and a ZIP built by the existing packing scripts:
- Plugins: newsletter signup and mailing list, redirects manager UI, cookie consent, contact and booking forms on top of the built-in form builder, comments spam filter, backup to S3, analytics (privacy-friendly page counts), FAQ and testimonial blocks, events calendar, image gallery.
- Themes (aim for 12 to 20, by niche, all accessible, dark mode, no external fonts, using the premium `_shared` approach): blog, magazine, portfolio, agency, restaurant, local service, documentation, landing page, shop, course site, membership site, nonprofit, real estate, photography.
Pick the first free item you can finish in one PR; keep going down the list.
**Status 2026-12-24:** newsletter signup is done: `free-plugins/mayo-newsletter` (double opt-in sign-up page `/newsletter`, confirm and unsubscribe by button, admin list and counts; PR `feat/free-plugin-newsletter`, test in `tests/integration/free-plugins.test.ts`). Not in `catalog.json` yet: the signed ZIP is made on the owner's PC. FAQ and testimonial blocks are done: `free-plugins/mayo-faq` (own question and testimonial models edited on Mayo's model screens, `[faq]` / `[testimonials]` shortcodes and editor blocks, `/faq` grouped by topic, theme parts and data; PR `feat/free-plugin-faq`). Checked and skipped: **redirects manager UI** is already in core (Admin → Tools → Redirects, `RedirectsView.tsx`, `/api/v1/redirects`), so no plugin is needed. **Cookie consent** and **comments spam filter** need core support first (R4a, R4b below). Contact forms: the built-in form builder already covers them (no plugin needed). **Booking** is done: `free-plugins/mayo-booking` (appointment requests at `/book`: service and day, then only the free times; one booking per time through a unique slot key; cancel by button; Admin → Bookings with Confirm / Decline emailing the visitor; PR `feat/free-plugin-booking`, test `tests/integration/free-plugin-booking.test.ts`). **Events calendar** is done: `free-plugins/mayo-events` (own event model on Mayo's model screens; `/events` running and coming events by month, `/events/past`, `/event/<address name or id>`; `[events]` shortcode and block; theme part and data `upcoming`; times in the site time zone; PR `feat/free-plugin-events`, test `tests/integration/free-plugin-events.test.ts`). **Analytics** needs core support first (R4c below). **Image gallery** is done: `free-plugins/mayo-gallery` (photos picked with the media picker and grouped in albums, `[gallery]` block, `/gallery` and `/gallery/<album>`, theme part and data; core now lets plugin shortcodes, theme parts and pages show `<img>` from the site's own `/uploads/` only, opt-in `sanitizeHtml(html, { images: true })`; PR `feat/free-plugin-gallery`, tests `tests/integration/free-plugin-gallery.test.ts` and `tests/unit/html-sanitizer.test.ts`). **Backup to S3** is done in core, not as a plugin (plugins cannot read backup files): `BACKUP_S3_BUCKET` (+ `BACKUP_S3_PREFIX`) uploads every scheduled backup to a private S3-compatible bucket with the `S3_*` endpoint and keys, and refuses the public media bucket (PR `feat/backup-s3-copy`, tests `tests/unit/backup-offsite.test.ts`, `tests/integration/backup-scheduler.test.ts`). **Blog theme** is done: `free-themes/margin` "Margin" (Astro source theme like MAC, self-contained, no `_shared` kit yet: reading-first column, date in the site time zone and format, reading time, categories, tags, search, comments, members lock, newer/older pages, light and dark from the visitor's setting, system fonts only, one small script for forms; PR `feat/free-theme-blog`, tests `tests/unit/free-themes.test.ts` (manifest, licence, imports, no inline script or outside URL, dark mode, scanner) and `tests/e2e/theme-margin.e2e.ts` (build on activation, 6 pages, axe light and dark)). New themes go into `COLLECTION` in that test. **Magazine** is done: free theme "Press" (`free-themes/press`: masthead and section bar (header menu, or the biggest categories without one), newest post as the lead story, "Latest" grid with pictures, front-page sections for the three biggest categories, "More in <section>" under every post, category archives with a lead story, compact search results; PR `feat/free-theme-magazine`, tests `tests/unit/free-themes.test.ts` and `tests/e2e/theme-press.e2e.ts`). Press copies Margin's `Blocks`, `Comments`, `MembersLock`, `Pager` and most of `lib.ts`: **before or with the third theme (portfolio), move these shared parts into `free-themes/_shared` with a pack step** that copies them into each theme's ZIP (an uploaded theme must stay self-contained). **Next: portfolio theme** (then agency, restaurant, ...).
- **R4a (core, for cookie consent):** plugins cannot run scripts and slot handlers never see cookies, so a banner cannot remember "accepted". Needs a small core feature: a consent cookie Mayo sets from a plugin form POST and a `consent` flag in the slot context (or a built-in banner setting).
- **R4c (core, for analytics):** plugins see no page views: `site.render` slots run only when the public route cache misses, and there is no request hook. Needs a core `page_view` action (path, referrer host, no IP or cookie, fired for public HTML GETs before the cache, after bots are filtered, without blocking the response) or built-in privacy-friendly counts.
- **R4b (core, for a spam filter):** plugins only get `comment_post` after the comment is saved and cannot change its status. Needs a `pre_comment_approved`-style filter (value: `pending`/`approved`/`spam`, context without the email) or `ctx.comments.setStatus` behind a new permission.
*Done when:* each plugin/theme is merged and listed in `docs/site/marketplace/catalog.json` (free, signed ZIPs are made on the owner's PC).

### R5. Deeper gap and quality review (core)
The cross-platform scan and the TODO / swallowed-error scan were clean (2026-12-20). Still open:
- **Admin accessibility:** run the axe e2e scan across *every* admin screen (not only the ones in `tests/e2e/`) and fix what it finds; keyboard-only walk through setup, login, post editor, media, themes, plugins, users, settings.
- **Empty and error states:** every admin list and form needs a readable empty state and a readable error (no raw JSON, no blank screen) when the API fails or returns nothing.
- **Routes without tests:** list every route registered in `src/server/routes/*.ts`, find those no test calls, add tests for the ones that change data or check permissions.
- **Docs vs code:** `docs/extension-api.md` and `docs/site/src/content/docs/` against the real routes, permissions, hooks and settings; fix the wrong ones.
Write the findings into `docs/reviews/<date>-gap-review.md` (keep it short), fix the small ones in the same PR, and add a row to this file for each big one.
*Done when:* the review file exists, the findings are fixed or listed here, tests added.

### R6. Docker, and templates for Railway, Fly and DigitalOcean (master plan M5)
**Status 2026-12-22: written on branch `feat/deploy-docker`** (Dockerfile, `.dockerignore`, `docker-compose.yml`, `fly.toml`, `railway.json`, `.do/app.yaml`, docs pages, `tests/unit/deploy-files.test.ts`). Not tested live; no `docker build` was run (the agent server has 1 GB RAM). Done once that PR is merged.
Vercel (`vercel.json`, `api/`) and Render (`render.yaml`) are done. Add:
- `Dockerfile` (Node 26, `npm ci`, `npm run build`, runs as a non-root user, `HOST=0.0.0.0`, site data in a volume at `/data` with `MAYO_SITE_DIR=/data`), `.dockerignore`, and a `docker-compose.yml` with Mayo plus Postgres.
- `fly.toml`, `railway.json` (or `railway.toml`), and a DigitalOcean App Platform `.do/app.yaml`, each with the same rule as Render: a hosted database, set up once on the owner's computer first.
- One docs page per target in `docs/site/src/content/docs/deploy/` plus the sidebar entry in `docs/site/astro.config.mjs`.
- A unit test like `tests/unit/deploy-files.test.ts` (files use real scripts, hold no secret, ports and health path match the app).
You cannot test a live deploy; say so in the docs and the log ("written, not tested live").
*Done when:* files, docs and test merged; master plan row M5 updated.

### R7. Small gaps
- Add `PAYMENTS_PROVIDER` to `packages/core/.env.example` and the configuration docs page (the Razorpay variables stay out: Razorpay is skipped).
- Setup wizard last step: show the address the owner used in the browser and the exact line `SITE_URL=<that address>` to put in `.env` (the wizard does not write `.env`). Test it.
- Search on PostgreSQL and MySQL looks at title and excerpt only (`searchPostsTsvector` in `db/postgres-client.ts`, `searchPostsFulltext` in `db/mysql-client.ts`); SQLite FTS also searches the post body. Make body text searchable there too (a new migration with a plain-text column or index, filled on save, import and revision restore), with a DB-suite test. Found 2026-12-24 when the B14 test failed on those engines.
*Done when:* all merged with tests.

### R8. SEO step 3 (optional polish)
Default SEO step 1 and 2 are done (structured data, robots.txt, noindex, image sitemap, `og:locale`, the "allow search engines" setting). Remaining: a `BreadcrumbList` in the JSON-LD of posts and pages in a category, `rel="prev"` / `rel="next"` links on paged archives and the paged home page, and an `x-default` hreflang. Put the helpers in `packages/core/src/shared/seo.ts` with unit tests like the existing ones.
*Done when:* merged with tests.

## Waiting on the owner (do not start; ask once, then move on)

| # | Decision or approval needed | What to ask, and what changes |
|---|---|---|
| W1 | **Home feed fallback.** Since #140/#141 the home page lists blog posts only. A site whose front page was pages or custom post types now shows an empty home page. | Add a fallback (show recent pages / the site's main post type when there are no posts), or leave it and document it. |
| W2 | **Dependency upgrades** for 5 moderate `npm audit` advisories (`css-what` through the Astro toolchain, `@astrojs/node`). | Ask before changing `package.json`. When approved: upgrade, run the full suite, then raise CI's `npm audit` level from `high` to `moderate`. |
| W3 | **Live Vercel / Render test.** Needs a hosted Postgres (for example Neon) and an account. | Ask for approval to create the database, then deploy and walk through setup. |
| W4 | The throwaway Vercel project `mayocms` (shows a red check on PRs). | Keep it or delete it. |
| W5 | npm login and publish of `mayocms` / `create-mayo`. | Only the owner can log in. |
| W6 | Branch `feat/theme-builder-archives` (December work, never merged). | Merge it or drop it. |
| W7 | Hosting password change, 2FA on the owner's accounts. | Owner's own accounts. |
| W8 | Save the full backlog into the private `mayo-company` repo? | Private repo, owner's PC. |
| W9 | **Licence enforcement after a cancelled plugin subscription.** The store already blocks download and update when a subscription ends; stopping an installed plugin is a product decision (an MIT plugin is easy to bypass). | Decide the policy first. |
| W10 | Skipped on purpose, owner may overrule: G7 (keep a plugin active across an update: touches the consent flow), G8 (parallel plugin start), G9/G10 (`apiMeta` / `getDbPath` refactors), site URL as a database setting. | Do not start unless the owner says so. |
| W11 | Razorpay (F13 replay check, provider). | Skipped by the owner. |
| W12 | **Free versus Pro split** for the ecosystem. Default if the owner says nothing: basics are free and MIT in this repo (R4); the full suites and the premium themes are paid and private. | Confirm or change the split, and say which plugin to build first on the owner's PC (default: Shop to a full store, then gateways, Members, Courses). |

## Needs the owner's PC (private folders; not on the server)

These need folders that are not in this public repo: `C:\xampp\htdocs\mayo-premium` (themes, plugins, store), `mayo-company`, `mayo-store-test`, and the devyogesh site. A session on a server or in the cloud cannot do them.

- Sellable themes: the devyogesh site as a theme (owner decides what to keep: shader, deck, lens, his own content), a shop theme (first check how the Shop plugin exposes products to themes), more themes.
- **The paid ecosystem (private `mayo-premium`):** the full commerce suite (Mayo Shop grown to a WooCommerce-class store: variants, coupons, taxes, shipping, inventory, orders, refunds, reports), gateway plugins (PayPal, Dodo, Razorpay, Stripe extras, UPI), Mayo Members (plans, drip, expiry), Mayo Courses (LMS: lessons, quizzes, progress, certificates), subscriptions, booking, and add-ons that extend them; 20+ premium themes. The public repo only gets the platform they need (R2) and the developer kit (R3).
- The public demo site, the white-label kit, PayPal and other shop features.
- Premium themes: render `rawHtml` blocks with `sanitizeHtml(html, { images: true })` (as the default theme now does) so plugin galleries keep their pictures.
- Store work: Dodo products and webhook, licence emails, the hosting upload (SSH key, upload only, never delete).

## Done recently (so nobody redoes it)

Security follow-ups F1–F20 (not F13); compression and long caching; canonical links and `og:url`; catalogue entry signatures; editor featured image, unsaved-changes warning and revision limit; default SEO steps 1–2; Vercel template and Render blueprint; installed marker restored from the database; one-click updates with rollback; admin views; the 22 PRs of the server session (#119–#142, combined in #143). Details are in `docs/AGENT_LOG.md`.
