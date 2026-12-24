# Framework scan, 2026-12-23: bugs, gaps and ideas

A review of the whole of `packages/core/src` (`main` at `d0276c9`), written so the owner can choose and an AI agent can do the work.

Security findings are kept in the owner's private notes until they are fixed, so they are only counted here.

## Short answer

- The base is good: the plugin sandbox, signing, tests and CI are strong.
- **The main weakness is losing content.** Several normal actions (editing, autosave, import, theme upload) can destroy or change a user's work without a warning. Fix these first.
- Next come features that look finished but do not work: some settings, S3 storage, 2FA on the public login page, member pages with a custom theme.
- New features should come after those two groups.

**Proof column:** *Run* = made to happen on a test site. *Read* = confirmed by reading the code. *Reported* = found by the review, plausible, not checked by a second look; confirm it before fixing.

## Part 1. Bugs

**Status 2026-12-23:** the security items and A1 to A6, A13 and B3 to B7 are done (PR `fix/access-checks`), A7 in PR `fix/restore-migrate`, A8 in PR `fix/updater-backup-check`, A9 in PR `fix/json-import-remap`, A10 in PR `fix/gutenberg-gaps-nesting`, A11 in PR `fix/tiptap-html-blocks`, A12 in PR `fix/wp-trash`, A14 in PR `fix/admin-color-partial-save`, A15 in PR `fix/ai-tables-backup`, B1 in PR `fix/public-login-2fa`, B2 in PR `fix/theme-account-pages`, B8 in PRs `fix/posts-per-page`, `fix/site-date-format`, `fix/hide-permalink-setting`. Next: B9. Rows without "Done" are open.

Paths are under `packages/core/src/`.

### Group A: users lose content or access (do first)

| ID | What happens | Where | Fix | Proof |
|---|---|---|---|---|
| A1 | **Done (PR `fix/access-checks`).** Opening and saving a published post stores plugin output in place of the original. Shortcodes become fixed HTML; with some filters the whole post becomes one plain paragraph. | `server/routes/content-dynamic.ts` GET one post | Return raw content for editing (`?context=edit`) and use it in both editors | Read |
| A2 | **Done (PR `fix/access-checks`).** An old open tab un-publishes a post and overwrites newer edits: autosave runs every 30 s even with no change and always sends `draft`. | `admin/views/PostEditorView.tsx` | Save only when changed, never send the status, refuse a save based on an older version | Read |
| A3 | **Done (PR `fix/access-checks`).** A post with a block the editor does not know (`rawHtml`) opens blank; saving erases it. | `admin/editor/TipTapEditor.tsx` | Read-only node for unknown blocks; block saving if loading failed | Read |
| A4 | **Done (PR `fix/access-checks`).** Editing text in the normal editor drops the `layout` value of a full-page visual design. | `admin/editor/custom-blocks.ts` | Add the `layout` attribute | Read |
| A5 | **Done (PR `fix/access-checks`).** A refused theme upload deletes the working theme it was updating. Plugin uploads are reported to do the same. | `server/services/themes/theme-service.ts`, `plugins/plugin-loader.ts` | Check the new files in a staging folder, swap only if they pass | Read |
| A6 | **Done (PR `fix/access-checks`).** The only super-admin can demote themselves; nobody owns the site any more. | `server/routes/users.ts` | Refuse a change that leaves no active super-admin | Run |
| A7 | Restoring an old `.db` backup does not run migrations, so pages can fail until a restart. | `server/services/db/backup-service.ts` | Migrate after restore, refuse backups from a newer Mayo, clear all caches | Done, PR `fix/restore-migrate` |
| A8 | **Done (PR `fix/updater-backup-check`).** Rolling back an update puts the old files back before checking that the database backup still exists (only 10 are kept). | `server/services/system/updater/updater.ts` | Keep backups that snapshots need; check first | Read |
| A9 | **Done (PR `fix/json-import-remap`).** Importing a Mayo export into another site can stop half-way: old internal numbers collide, and there is no transaction. | `server/services/importer/wxr-importer.ts` | Drop `wpId`, remap parents, use one transaction | Read |
| A10 | **Done (PR `fix/gutenberg-gaps-nesting`).** WordPress import drops text that is outside block comments. Nested lists are reported to be scrambled. | `server/services/importer/gutenberg-parser.ts` | Convert the gaps too; match nested blocks by depth | Read |
| A11 | **Done (PR `fix/tiptap-html-blocks`).** Images, galleries, buttons and columns vanish in HTML themes, the WP API and the WordPress export. | `server/services/content/tiptap-html.ts` | Render every block type | Read |
| A12 | **Done (PR `fix/wp-trash`).** "Trash" from a WordPress app deletes the post for good. | `server/routes/wp-v2.ts` DELETE | Move to trash unless `force=true` | Reported |
| A13 | **Done (PR `fix/access-checks`).** Editing a many-to-many field removes links that are not in the first 100 options. | `admin/views/ModelRecordsView.tsx` | Keep hidden links; add search or paging | Read |
| A14 | **Done (PR `fix/admin-color-partial-save`).** Changing the admin colour after signing in can switch comment moderation back on (stale settings are sent as a whole). | `admin/AdminApp.tsx` | Reload settings after login; send only what changed | Read |
| A15 | **Done (PR `fix/ai-tables-backup`).** AI settings, proposals and the AI audit log are not copied by a database switch or logical backup. | `server/services/db/db-switch.ts` | Add the `mayo_ai_*` tables | Read |

### Group B: features that do not work as shown

| ID | What happens | Where | Proof |
|---|---|---|---|
| B1 | **Done (PR `fix/public-login-2fa`).** People with 2FA cannot sign in on the public `/login` page; it never asks for the code. | `client/pages/login.astro` | Read |
| B2 | **Done (PR `fix/theme-account-pages`).** Custom themes break `/login`, `/register`, `/account` (and `/search` in HTML themes). | `server/services/themes/theme-service.ts` | Read |
| B3 | **Done (PR `fix/access-checks`).** Each save moves a scheduled post by the editor's timezone (India: 5.5 hours). Model date fields have the same bug. | `PostEditorView.tsx`, `ModelRecordsView.tsx` | Read |
| B4 | **Done (PR `fix/access-checks`).** "Scheduled" with a bad or missing date is accepted and never publishes. | `content-dynamic.ts`, `wp-v2.ts`, `ai/builtin-tools.ts` | Run |
| B5 | **Done (PR `fix/access-checks`).** An excerpt, SEO title or SEO description cannot be cleared. | `PostEditorView.tsx` | Read |
| B6 | **Done (PR `fix/access-checks`).** Changing a slug to one in use gives "internal server error". | `content-dynamic.ts` PATCH | Run |
| B7 | **Done (PR `fix/access-checks`).** A user who has written posts cannot be deleted (server error). Offer to move the posts to someone else. | `server/routes/users.ts` | Run |
| B8 | Settings that do nothing: posts per page, permalink structure, timezone, date format. | `server/routes/settings.ts` | Read. Posts per page done, #182; timezone + date format done (PR `fix/site-date-format`); permalinks: field hidden (PR `fix/hide-permalink-setting`, links stay `/<slug>` and `/<type>/<slug>`). Done |
| B9 | **Done (PR `fix/s3-media-urls`).** S3 storage: image links still point to the local `/uploads`, and cropping always fails. | `services/media/*` | Read |
| B10 | **Done (PR `fix/uploads-dir`).** With both `MAYO_SITE_DIR` and `UPLOADS_DIR` set, uploads go to one folder and are served from another. | `server/routes/media.ts` | Read |
| B11 | **Done (PR `fix/theme-update-rebuild`).** Updating the active Astro theme shows no change; it is not rebuilt. | `theme-service.ts` | Read |
| B12 | **Done (PR `fix/wp-api-links`).** Links in the WP API are always `http://localhost:4444`. | `server/routes/wp-v2.ts` | Run |
| B13 | **Done (PR `fix/mcp-standard-clients`).** Standard MCP clients are refused after connecting. | `server/routes/mcp.ts` | Run |
| B14 | **Done (PR `fix/revision-restore-cache`).** Restoring a revision does not clear the page cache or update search. Form changes do not clear the cache either. | `content-dynamic.ts`, `plugins/form-builder/index.ts` | Read |
| B15 | **Done (PR `fix/import-search`).** Imported posts are missing from search. | `importer/wxr-importer.ts` | Reported |
| B16 | **Done (PR `fix/client-errors-4xx`).** Bad JSON shows "internal server error" and fills the error log. Files over the limit are reported to do the same. | `middleware/error-handler.ts` | Run |
| B17 | **Done (PR `fix/cors-origin-csrf`).** Origins allowed in `CORS_ORIGIN` still cannot save when signed in. | `server/app.ts` | Read |
| B18 | **Done (PR `fix/reset-username-case`).** Password reset by username fails if the username has capital letters. | `services/auth/password-reset.ts` | Read |
| B19 | **Done (PR `fix/locale-listings`).** `/fr` shows posts of all languages. | `themes/route-resolver.ts` | Read |
| B20 | **Done (PR `fix/content-list-pages`).** The content list shows only the newest 50 posts, with no next page. | `admin/views/ContentListView.tsx` | Read |
| B21 | **Done (PR `fix/own-account-security`).** Editors and authors have no screen for their own 2FA, passkeys and app passwords. | `admin/components/AdminLayout.tsx` | Reported |
| B22 | **Done (PR `fix/entity-double-decode`).** Articles that show HTML code are changed on import (`&amp;lt;` is decoded twice). | `content/design-sanitizer.ts`, `gutenberg-parser.ts` | Read |
| B23 | **Done (PR `fix/mysql-long-text`).** On MySQL, long text in Model Builder records cannot be saved. | `schema/model-ddl.ts` | Read |

### Group C: reliability on a real server

| ID | What happens | Where | Proof |
|---|---|---|---|
| C1 | **Done (PR `fix/backup-after-restart`).** Daily backups never run if the server restarts every day. | `db/backup-service.ts` | Read |
| C2 | **Done (PR `fix/interrupted-update`).** A power cut during an update blocks every later update. | `updater/updater.ts` | Read |
| C3 | **Done (PR `fix/stale-running-jobs`).** A job running when the server stops stays "running" for ever, so the webhook or publish is lost. | `jobs/job-queue.ts` | Read |
| C4 | **Done (PR `fix/health-bound-host`).** On a server bound to one address (`HOST=10.0.0.5`), good updates are rolled back. | `updater/health.ts` | Read |
| C5 | **Done (PR `fix/rollback-all-packages`).** A rollback restores Mayo but not the other packages the update changed. | `updater/updater.ts` | Read |
| C6 | **Done (PR `fix/gateway-hook-retry`).** Failed payment notices are not retried when only a plugin gateway is used: paid, but not delivered. | `payments/payment-service.ts` | Read |
| C7 | **Done (PR `fix/setup-sqlite-after-failed-db`).** After a failed Postgres or MySQL setup, choosing SQLite still uses the failed server. | `server/routes/setup.ts` | Read |
| C8 | **Done (PR `fix/plugin-jobs-once`).** With two servers, plugin jobs run twice (two emails, possibly two charges). | `plugins/plugin-schedules.ts` | Read |
| C9 | **Done (PR `fix/theme-request-no-rescan`).** With a custom theme, every page view lists all themes; this is reported to rescan their files each time. | `theme-service.ts` | Reported |
| C10 | **Done (PR `fix/plugin-restart-crash`).** A plugin that dies while restarting stays off but shows as active. | `shared/security-scanner.ts` | Read |

## Part 2. What is missing

I searched the code for each of these and found no implementation.

### Should have before version 1.0

| ID | Feature | Why it matters |
|---|---|---|
| F1 | **Edit lock and conflict warning** ("Priya is editing this") | Stops A2-type losses for teams |
| F2 | **My account screen** for every role: password, 2FA, passkeys, app passwords, **signed-in devices** with "sign out" | Staff cannot protect their accounts today |
| F3 | **Activity log**: who changed, published, deleted or signed in | Agencies and companies ask for it; needed after an incident |
| F4 | **Require 2FA** for chosen roles | One switch that protects the whole site |
| F5 | **Bulk actions and paging** in content lists (publish, trash, category) | Large sites cannot be managed without it |
| F6 | **Off-site backups** (S3-compatible) with a weekly test restore | A backup on the same disk is lost with the disk |
| F7 | **OpenAPI file** for the REST API, made from the zod schemas | Developers and AI tools can use the API without guessing |
| F8 | **Privacy tools**: export or erase one person's data | Needed for GDPR and India's DPDP Act |
| F9 | **Site health screen**: email works, `SITE_URL` right, backups recent, HTTPS on, updates waiting | Most support questions answer themselves |

### Makes Mayo better than others

| ID | Feature | Why it matters |
|---|---|---|
| F10 | **Reusable blocks and page patterns** | Faster page building; themes can ship patterns, which helps sales |
| F11 | **Duplicate post or page** | Small to build, used every day |
| F12 | **Staging copy**: change a copy of the site, then push it live | Strong selling point for agencies |
| F13 | **Editorial calendar and approval comments** | Good for news sites and teams |
| F14 | **AI inside the editor**: rewrite, translate, alt text, SEO text, all as proposals a person approves | Mayo already has AI proposals; this makes them visible |
| F15 | **Describe a site, get a draft**: pages, menus and models from one prompt | The clearest "AI-native" demo |
| F16 | **CSV import and export** for models and products | Shops cannot start without it |
| F17 | **Media folders and AVIF** | Large libraries; smaller images |
| F18 | **Error tracking and metrics** (optional) | Hosts and companies expect it |
| F19 | **Google, Microsoft and SAML sign-in** | Often required by companies |
| F20 | **Many sites from one admin** | Large market, large work; decide later |

### Ecosystem (already in `docs/TASKS.md`)

Finish the Shop first (variants, coupons, tax, shipping, reports), then gateways, Members, Courses, Booking and Newsletter. **Do not sell Members or Courses until the private security items are fixed**, because they depend on hiding paid content correctly.

## Part 3. Improving the code itself

1. **One place decides who can read a post.** Today the API, AI tools, WP API and each theme renderer decide on their own, so they disagree. This is the most useful refactor.
2. **One "after a post changes" step** (clear cache, update search, run hooks). A missing step causes B14 and B15.
3. **One helper each for database path, uploads path and public file URL.** Copies of these cause B9, B10 and B12.
4. **One date rule:** store UTC, show local time. Fixes B3 and B4.
5. **Split the largest files:** `wp-v2.ts` (1,195 lines), `content-dynamic.ts` (1,147), `auth.ts` (985).
6. **Tests to add:** edit and save with a plugin active; two people editing; every built-in page with each theme type; import then search; a server stopped in the middle of a job or an update.

## Part 4. Order of work

| Step | What | Result |
|---|---|---|
| 1 | Private security items | Safe to sell memberships |
| 2 | Group A | Nobody loses content |
| 3 | F1, F2 | Safe for teams |
| 4 | Group B | Everything on screen works |
| 5 | Group C, F6 | Safe on real servers |
| 6 | F3, F4, F5, F7, F8, F9 | Ready for version 1.0 |
| 7 | F10 to F19 and the ecosystem | Growth |

## How an AI agent should use this file

1. Take the first open ID in the order above. Group IDs that touch the same file into one PR.
2. For *Read* and *Reported* items, first write a test that shows the bug. If it cannot be shown, write "not a bug" and the reason next to the ID.
3. Fix it, run the full suite locally, open one PR, and add "Done, #PR" next to the ID here.
4. For F items, first write a half-page design in `docs/planning/implementation/` and ask the owner before a new dependency or outside service.

Prompt to paste:

> Read docs/reviews/2026-12-23-framework-scan.md. Fix group A in order (A1 to A15), test first, following "How an AI agent should use this file" and docs/TASKS.md. Start with A1 and A2.

## Limits of this scan

- One review pass plus a second look, on Windows with SQLite. Nothing was run on Postgres, MySQL, macOS or Linux, and there was no load test.
- The admin screens were read, not clicked through.
- One reported bug was removed: a relative `DATABASE_PATH` is already made absolute at startup.
