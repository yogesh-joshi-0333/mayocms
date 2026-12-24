# Gap review (R5), started 2026-12-24

Short findings file for `docs/TASKS.md` R5. Sections are added slice by slice.

## 1. Routes without tests (done 2026-12-24, branch `fix/r5-untested-routes`)

Method: every `router.get/post/put/patch/delete('<path>')` in `packages/core/src/server/routes/*.ts`, joined with its mount in `routes/api.ts`, then searched for in `packages/core/tests/**` (full `/api/v1/...` path and the mount-relative path, `:params` as wildcards, template strings counted). Routes reached only through a test helper with a different spelling were checked by hand.

Result: of about 140 routes, only these had no test call:

| Route | What it does | Now |
|---|---|---|
| `POST /api/v1/webhooks/:id/test` | queues a test delivery | **bug fixed**: an unknown id answered `202` with no delivery; now `404 WEBHOOK_NOT_FOUND` like the other webhook routes. Test in `tests/integration/webhooks.test.ts` (401 anonymous, 202 with one `webhook:test` delivery, 404 unknown). |
| `GET /api/v1/payments/status` | gateway, mode, webhook set | test in `tests/integration/payments.test.ts`: 401 anonymous, 403 author, 200 admin, no key in the answer. |
| `GET /api/v1/plugins/blocks` | post editor plugin blocks | test in `tests/integration/plugin-shortcodes.test.ts`: 401 anonymous; a block is listed only while its plugin is active and that plugin owns the shortcode. |

Not counted as gaps: `DELETE /marketplace/licences/:kind/:slug` (tested through `api('DELETE', '/licences/...')` in `marketplace-licence.test.ts`), `GET /downloads/:token` (`plugin-files.test.ts`), `POST /payments/gateways/:plugin/:id/webhook` (`plugin-gateway-webhook.test.ts`). Routes outside `routes/*.ts` (public pages in `app.ts`, plugin routes behind the dispatcher, `/wp-json`) are covered by their own suites and were not part of this scan.

## 2. Docs vs code, slice 1: plugin permissions, hooks and types (done 2026-12-24, branch `fix/r5-docs-vs-code`)

Method: the exact permissions in `plugin-permissions.ts` and every action/filter the code fires (`fireHook`, `hooks.emit`, `enqueueHook`, `announce`, `filters.apply`, `applyThemeFilter`) compared with `docs/extension-api.md`, the site page `plugins/hooks-and-filters.mdx` and the `mayocms/plugin` types (`src/server/plugin-api.ts`).

| Where | Wrong | Now |
|---|---|---|
| `extension-api.md` §1.3 | the permission table missed 12 real permissions (`shortcodes`, `site:pages`, `site:session`, `schedules`, `mail:send`, `admin:notices`, `cli:commands`, `payments:checkout`, `payments:refund`, `payments:gateway`, `files:private`, `content:types`); they were only explained further down | listed with what they grant and a section link |
| `extension-api.md` §1.18 | payment hooks were not listed (only in `payments.md` and the site) | hook table with payloads |
| `extension-api.md` | wrong section links: members (§1.19 → §1.21), `site:data` / theme parts / `getPluginData` (1.19 → 1.20) | fixed |
| site `hooks-and-filters.mdx` | `record_created` / `record_updated` / `record_deleted` and the `email_html` filter missing | added |
| `mayocms/plugin` types | `content:types` missing from `MayoPermission` (a typed `plugin.json` with it failed); `MayoActionPayloads` had 16 of 42 core actions, so `// @ts-check` plugins got a type error on `comment_post`, `payment_succeeded`, `form_submitted` …; `comment_text` and `wp_nav_menu_items` were not accepted by `ctx.filters.on` | all added (`wp_nav_menu_items` typed as `MayoMenuItem[]`) |

Guard: `tests/unit/reference-docs.test.ts` now also fails when a permission is missing from the §1.3 table, a core hook from `extension-api.md`, or either from the types.

Docs vs code still to do: REST routes and admin settings in `docs/site` (guides, `reference/*`), `ctx` members table vs `plugin-runner.cjs`.

## Still open in R5

- Admin accessibility (axe on every admin screen, keyboard walk).
- Empty and error states of every admin list and form.
- Docs vs code, slice 2: REST routes and settings in `docs/site`, the `ctx` members table vs `plugin-runner.cjs`.

## 3. Empty and error states, slice 1: silent failures (done 2026-12-24, branch `fix/r5-admin-silent-failures`)

Method: read every admin list view's load, delete and restore handlers for a failed API call (non-2xx, non-JSON body).

| Where | Wrong | Now |
|---|---|---|
| Taxonomies (delete term), Forms (delete form), Redirects (delete redirect), content list (restore from trash) | a failed call did nothing: no message, the row just stayed | the API's message (or a plain fallback) shows in the page error banner |
| content list (move to trash, delete) | `res.json()` on a non-JSON error body (proxy page) showed a JSON parse error | same shared helper `failureMessage()` in `admin/ui.ts`; never shows a parse error |

Load errors and empty states were already readable in the views checked. Not yet walked: Media, Users, Plugins, Themes, Webhooks, Comments, Menus (next slice).


## 4. Media library silent failures (R5 error states, slice 3)
Saving alt text, saving the focal point and deleting a file ignored a failed response (nothing on screen). Fixed with `patchMediaAsset` / `deleteMediaAsset`. Users, Plugins, Themes and Webhooks already show errors.
