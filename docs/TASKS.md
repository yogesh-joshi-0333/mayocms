# Mayo task queue

**This is the single list of "what to do next".** `docs/AGENT_LOG.md` is the history (what was done and how it was checked); this file is the future. Keep it current: every PR that finishes or changes a task edits its row here.

Last updated: 2026-12-28 (finished tasks R0, R1, R3, R4, R6, R7 and R8 moved out of "Ready now" into "Done recently"; the details are in `docs/AGENT_LOG.md` and `CHANGELOG.md`).

## How to pick work (read this first)

1. `git pull`, then read `AGENTS.md` and this file. Skim the last 5 entries at the bottom of `docs/AGENT_LOG.md`.
2. Check the state of GitHub first: `gh pr list --state open`. An open PR from an earlier session may already be the task you were about to start. Finish or merge it before starting new work.
3. Take the **first task in "Ready now" that is not claimed** (no open PR or branch for it). Work in the order listed: core before new features (the owner's rule).
4. **If "Ready now" is empty, stop and say so.** Do not invent work. Do not start anything from "Waiting on the owner". Then look at "Private work".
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

### R5. Deeper gap and quality review (core)
The cross-platform scan and the TODO / swallowed-error scan were clean (2026-12-20). Still open:
- **Admin accessibility:** run the axe e2e scan across *every* admin screen (not only the ones in `tests/e2e/`) and fix what it finds; keyboard-only walk through setup, login, post editor, media, themes, plugins, users, settings.
- **Empty and error states:** every admin list and form needs a readable empty state and a readable error (no raw JSON, no blank screen) when the API fails or returns nothing.
- **Routes without tests:** list every route registered in `src/server/routes/*.ts`, find those no test calls, add tests for the ones that change data or check permissions.
- **Docs vs code:** `docs/extension-api.md` and `docs/site/src/content/docs/` against the real routes, permissions, hooks and settings; fix the wrong ones.
Write the findings into `docs/reviews/<date>-gap-review.md` (keep it short), fix the small ones in the same PR, and add a row to this file for each big one.
**Status 2026-12-24:** "Routes without tests" is done (PR `fix/r5-untested-routes`, findings in [reviews/2026-12-24-gap-review.md](reviews/2026-12-24-gap-review.md)): only three `/api/v1` routes had no test; tests added, and `POST /webhooks/:id/test` now answers 404 for an unknown webhook (was 202 with nothing queued). Docs vs code slice 1 (plugin permissions, hooks, `mayocms/plugin` types) is done (PR `fix/r5-docs-vs-code`, section 2 of the review): 12 permissions missing from the `extension-api.md` table, payment hooks unlisted there, `record_*` and `email_html` missing on the site, 26 core actions, `content:types`, `comment_text` and `wp_nav_menu_items` missing from the types; all fixed, and `reference-docs.test.ts` guards them. Docs vs code slice 2 (`ctx` table vs `plugin-runner.cjs`; PR `fix/r5-docs-vs-code-2`) is done: `filters.off`, hooks/filters emit and apply, one-off `schedules.on/at/cancel`, `payments.*` and `members.*` were missing from the table; `reference-docs.test.ts` now reads the members from the runner. REST route groups in `docs/site` reference/rest-api (slice 2b, PR `docs/r5-rest-routes`) done: every group mounted in `routes/api.ts` is listed with its permission, guarded by `reference-docs.test.ts`; per-endpoint detail is not written. Next: empty/error states, then the admin axe scan. Empty/error states slice 1 done: silent failed deletes in Taxonomies, Forms, Redirects and the content list now show an error (section 3 of the review); Comments, Menus and Media done (#255, #256); slice 4 (PR `fix/r5-admin-silent-failures-4`): Plugins toggle/delete/settings network failures and the Webhooks delivery log now show an error; Users and Themes already did. Next: the admin axe scan. Empty/error states slice 2 (Comments, Menus) done (PR `fix/r5-admin-silent-failures-2`). Still open: Media library walk and the admin axe scan.
**Status 2026-12-24 (slice 3, PR `fix/r5-admin-silent-failures-3`, stacked on #255):** Media library: saving alt text or the focal point and deleting a file showed nothing on a refusal; now they show the server message (`patchMediaAsset`, `deleteMediaAsset`). Users, Plugins, Themes and Webhooks views already show errors. Still open: the admin axe scan on every screen.
**Status 2026-12-24 (axe slice, PR `test/r5-admin-axe-all-screens`):** `accessibility.e2e.ts` now scans every admin screen (added categories, tags, comments, payments, theme builder, webhooks, redirects, marketplace, AI proposals/assistant/settings, tools, updates, schema builder). Not run locally (no browser on the agent server): CI `e2e` is the proof; fix any violation it reports. Still open: the keyboard-only walk.
*Done when:* the review file exists, the findings are fixed or listed here, tests added.

### R9. Mayo works on every kind of hosting, also without a lasting disk (owner, 2026-12-25)
The owner: "our framework must be compatible with all hosting, it must be versatile". Vercel and similar hosts keep no files and run several copies. Done: database, media, sessions, page cache, and (2026-12-25) themes and plugins added in the admin, also across copies (`MAYO_PACKAGES_STORE=db`, `services/shared/kept-folders.ts`). Still open:
1. **Source themes from the Marketplace** cannot be built inside a Vercel Function (no Astro toolchain). The Marketplace could offer a compiled build next to the source; it needs a signed artifact per theme.
2. **Licences, backups, one-click updates, theme-edit backups** write to the site folder: move licences to the database (encrypted, not readable through settings); hide what cannot work.
3. **Two-step deploy.** No secrets to type: cron without `CRON_SECRET` (rate limited), setup code made at build time and shown in the build log.

**Status 2026-12-28:** item 1 in code: a catalogue theme may carry a signed `compiled` ZIP for hosts that cannot build, a signed source with an unsigned compiled ZIP is refused, and `mayo theme:build` now carries a validated `sample-content.json` into the compiled ZIP. Still open: signed compiled artifacts for each compiled theme (signing on the owner's PC), a live Amplify/AWS/Docker run, and publishing the Docker image and landing the Docker workflow key check (owner).

*Done when:* the guide for Vercel has no "does not work" left except one-click updates.

### R10. A busy server must not switch plugins off for good (core bug, found 2026-12-25, seen again 2026-12-26)
Three time-outs of 1 second within 60 seconds stop a plugin and leave it off until Mayo restarts (`handleCrash` in `packages/core/src/server/services/shared/security-scanner.ts`); its pages then answer 404. Time-outs need a slower restart instead, and a failing plugin page should answer 503.
*Done when:* a test shows three time-outs, a quiet minute, and the plugin answers again.

## Waiting on the owner (do not start; ask once, then move on)

| # | Decision or approval needed | What to ask, and what changes |
|---|---|---|
| W1 | **Home feed fallback.** Since #140/#141 the home page lists blog posts only. A site whose front page was pages or custom post types now shows an empty home page. | Add a fallback (show recent pages / the site's main post type when there are no posts), or leave it and document it. |
| W2 | **Dependency upgrades** for 5 moderate `npm audit` advisories (`css-what` through the Astro toolchain, `@astrojs/node`). | Ask before changing `package.json`. When approved: upgrade, run the full suite, then raise CI's `npm audit` level from `high` to `moderate`. |
| W3 | **Live Vercel / Render test.** https://mayocms.vercel.app is set up by the owner (2026-12-25); sign-in and an upload are still to be tested there. | Render still needs an account. |
| W4 | The Vercel project `mayocms`: now the live test site. | Nothing to decide. |
| W5 | npm login and publish of `mayocms` / `create-mayo`. | Owner (2026-12-25): not before Mayo is stable and tested with real users. |
| W6 | Branch `feat/theme-builder-archives` (December work, never merged). | Merge it or drop it. |
| W10 | Skipped on purpose, owner may overrule (MAYO-11 foundation done 2026-12-24, rest of the routes move over gradually): G7 (keep a plugin active across an update: touches the consent flow), G8 (parallel plugin start), G9/G10 (`apiMeta` / `getDbPath` refactors), site URL as a database setting. | Do not start unless the owner says so. |
| W11 | Razorpay (F13 replay check, provider). | Skipped by the owner. |
| W13 | **Audio for a podcast theme.** Mayo cannot store audio (media takes images and PDF) and the CSP `media-src` falls back to `'self'`, so an episode player cannot play audio from a podcast host either. | Allow audio uploads (`audio/mpeg`, `audio/mp4`, magic-byte checked, no transcoding) or add `media-src 'self' https:` to the CSP (like `img-src`). Either one unblocks a free podcast theme with a built-in player. **Approved by the owner 2026-12-24 (uploads, strict checks, `media-src 'self'`). Slice 1 done** (PR `feat/w13-audio-uploads`): `services/media/audio-validator.ts` (MP3 = optional ID3v2 + a chain of consistent MPEG frames to the end, only APE/ID3v1 trailers; MP4/M4A = well-formed box tree, audio brand, one `moov`, a `soun` track and no `vide` track; HTML/script/PHP/SVG markers and ZIP end records refused; name must end in `.mp3` / `.m4a` / `.mp4` with no risky inner extension; declared type must fit), stored as is under a random `.mp3` / `.m4a` name, `MAX_AUDIO_UPLOAD_SIZE_MB` (default 10), CSP `media-src 'self'`. Tests `tests/unit/audio-validator.test.ts`, `tests/integration/media-audio.test.ts`. **Slice 2a done:** the admin media library tiles say "Audio" and the details panel plays MP3/M4A with an `<audio controls>` player (`tests/unit/admin-media-audio.test.tsx`). **Slice 2b done:** `services/media/av-scan.ts` runs `clamdscan`/`clamscan` (PATH or `AV_SCANNER_PATH`, no shell, 30 s timeout, skipped when absent or failing, `INFECTED_FILE` when flagged); tests `tests/unit/av-scan.test.ts`, `media-audio.test.ts`. **Next slice:** (3) the free Podcast theme. |
| W14 | **Remote database, easy to connect** (owner, 2026-12-25: add to the list, do not build yet). Use a database from any provider when the host (for example Vercel) gives none. Works today: a PostgreSQL or MySQL address in `DATABASE_URL`, and one connection address with a test button in `/setup`. Missing: (1) in `/setup`, separate fields as well as the address: type, host, port, database name, username, password, secure connection (TLS); special characters in the password must work; (2) an admin screen that shows the current database without its password, tests another one and explains how to move (`mayo` already moves data between databases); (3) on hosts without a writable disk (Vercel), the exact `DATABASE_URL` value to paste into the host's settings, because Mayo cannot save it there; (4) a short guide for common providers; (5) limits on who may test an address, so the form cannot be used to reach private networks. The password is never logged or sent back to the browser. | The owner says when to start. Read `deploy/vercel` first: Vercel can already add a Neon database by itself. |

## Private work

Paid themes and plugins, the store, theme demos and product planning have their own guide and task list in the private repository `mayo-premium` (`AGENTS.md`, `docs/TASKS.md`). An agent with access works from there. Do not copy plans, prices, unfinished-product lists or open security findings into this repository, its pull requests or its issues: anyone can read them.

## Done recently (so nobody redoes it)

Security follow-ups F1–F20 (not F13); compression and long caching; canonical links and `og:url`; catalogue entry signatures; editor featured image, unsaved-changes warning and revision limit; default SEO steps 1–2; Vercel template and Render blueprint; installed marker restored from the database; one-click updates with rollback; admin views; the 22 PRs of the server session (#119–#142, combined in #143). Details are in `docs/AGENT_LOG.md`.

**Finished queue tasks (moved here 2026-12-28; full notes in `docs/AGENT_LOG.md`, shipped changes in `CHANGELOG.md`):** R0 list DTOs carry the featured image (#236); R1 every A, B and C row of the 2026-12-23 scan ([reviews/2026-12-23-framework-scan.md](reviews/2026-12-23-framework-scan.md)); R3 developer kit: scaffold, pack and install test, `mayocms/testing`, the five author guides, reference list, CONTRIBUTING section and request templates; R4 free collection: 12 plugins in `free-plugins/` and 19 themes in `free-themes/` (core support R4a consent cookie, R4b `pre_comment_approved`, R4c `page_view`); the redirects UI and contact forms were already in core; their `catalog.json` entries still need signed ZIPs made on the owner's PC; R6 Docker, Fly, Railway and DigitalOcean files, docs and test (written, not tested live); R7 `PAYMENTS_PROVIDER` in `.env.example`, `SITE_URL` line on the last setup screen, body text search on PostgreSQL and MySQL; R8 SEO step 3 (breadcrumbs, prev/next, `x-default`).
