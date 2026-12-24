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

## Still open in R5

- Admin accessibility (axe on every admin screen, keyboard walk).
- Empty and error states of every admin list and form.
- Docs vs code (`docs/extension-api.md`, `docs/site/src/content/docs/`).
