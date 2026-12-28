# Good first issue candidates

Fifteen small, self-contained tasks for new contributors. They are **candidates**: none has been opened as a GitHub issue yet. The owner picks which ones to open, copying the title, "Why", "Files" and "Done when" into the issue and adding the `good first issue` label.

Each one was checked against the code on 2026-12-28 (branch from `main` at `26cfc1d`). Paths are relative to the repository root; `core` means `packages/core`. Before you start, read [CONTRIBUTING.md](../CONTRIBUTING.md). Run `npm test` in `packages/core` before you open a pull request.

| # | Title | Area | Size |
|---|---|---|---|
| 1 | CLI reference: add `diagnostics`, `--dry-run` and the real `db:status` behaviour | Docs | XS |
| 2 | CLI docs test: also check commands without a colon | Tests | S |
| 3 | `user:create`: clear error for an unknown role | CLI | S |
| 4 | `user:create`: check the email address and duplicate logins | CLI | S |
| 5 | Unknown CLI command: suggest the closest one | CLI | S |
| 6 | `cli.ts`: replace the out-of-date command list in the file header | Code comments | XS |
| 7 | `backup:list --json` | CLI | S |
| 8 | `mayo doctor`: show the Mayo version | CLI | XS |
| 9 | `backup:restore` with no file name: list the backups | CLI | XS |
| 10 | Use one rule for the `Secure` cookie flag | Server | S |
| 11 | `mayo doctor`: warn when `AUDIT_RETENTION_DAYS` is not a number | Server | S |
| 12 | Deploy docs: a section on health checks, metrics and cron | Docs | S |
| 13 | Test that every `/docs/...` link points to a page that exists | Tests | S |
| 14 | Test that every docs page is in the sidebar, and every sidebar entry has a page | Tests | S |
| 15 | Admin: a switch for maintenance mode | Admin UI | M |

---

## 1. CLI reference: add `diagnostics`, `--dry-run` and the real `db:status` behaviour

**Why.** The CLI reference page does not list `mayo diagnostics` (which the bug report form asks for), leaves `--dry-run` out of both `db:switch` lines, and says `db:status` "shows applied and pending migrations". In the code, `db:status` prints one line when the database is up to date, and otherwise lists the pending ones and exits with an error.

**Files.** `docs/site/src/content/docs/reference/cli.mdx`. Compare with `HELP_LINES` and the `db:status` branch in `core/src/server/cli.ts`.

**Done when.**
- The page has a row for `diagnostics` that matches its `--help` text.
- Both `db:switch` rows show `[--dry-run]`, with one sentence on what it does.
- The `db:status` row says it exits with an error and lists the pending migrations when there are any.
- `npx vitest run tests/unit/cli-docs.test.ts` in `packages/core` passes.

## 2. CLI docs test: also check commands without a colon

**Why.** `core/tests/unit/cli-docs.test.ts` only checks commands with a colon in their name (`db:migrate`, `user:create`). Commands such as `start`, `dev`, `doctor`, `diagnostics`, `backup` and `migrate` can be missing from the reference page without any test failing. Item 1 is an example.

**Files.** `core/tests/unit/cli-docs.test.ts` (and `cli.mdx` for anything the new test finds missing).

**Done when.**
- The test also collects the first word of each `--help` line (`start`, `doctor`, `diagnostics`, `backup`, …) and expects each in the page as `` `name ``.
- Removing the `doctor` row from `cli.mdx` makes the test fail; putting it back makes it pass.

## 3. `user:create`: clear error for an unknown role

**Why.** `mayo user:create jane jane@example.com --role=edtor` (a typo) goes straight to the database insert. The person gets a raw database error, or an account with a role that does not exist, instead of a helpful message.

**Files.** The `user:create` branch in `core/src/server/cli.ts`; tests in `core/tests/unit/cli-v2.test.ts` (or a new test file next to it). Role ids are seeded in `core/src/server/services/installer/seeder.ts`.

**Done when.**
- Before inserting, the command reads the `roles` table. For an unknown role it fails with `Unknown role 'edtor'. Use one of: super-admin, admin, editor, author, contributor, subscriber.` (the list comes from the database, not hard-coded).
- No user row is created in that case.
- A test covers a valid role, an unknown role, and the default (`subscriber`).

## 4. `user:create`: check the email address and duplicate logins

**Why.** `user:create` accepts any text as the email address. A login or email that already exists ends in a raw unique-constraint error from the database.

**Files.** The `user:create` branch in `core/src/server/cli.ts`; its tests.

**Done when.**
- `mayo user:create jane not-an-email` fails with a clear message and creates nothing.
- Creating a second user with the same login or the same email (any letter case) fails with `A user with that login already exists.` / `A user with that email already exists.`
- Tests cover all three cases on SQLite.

## 5. Unknown CLI command: suggest the closest one

**Why.** `mayo db:migarte` says `Unknown command 'db:migarte'. Run --help for usage.` It could say `Did you mean 'db:migrate'?`.

**Files.** The last line of `runCli` in `core/src/server/cli.ts` (the `Unknown command` error); command names can be taken from `HELP_LINES`. Tests in `core/tests/unit/`.

**Done when.**
- For an unknown command within two typing mistakes (edit distance ≤ 2) of a real one, the message ends with `Did you mean 'db:migrate'?`.
- For something unrelated (`mayo banana`), the message stays as it is.
- No new dependency; a small function in the file is enough. A test covers both cases.

## 6. `cli.ts`: replace the out-of-date command list in the file header

**Why.** The comment at the top of `core/src/server/cli.ts` lists seven commands. The CLI has more than forty, and `HELP_LINES` in the same file is the real list.

**Files.** `core/src/server/cli.ts` (comment only).

**Done when.**
- The header describes the file in one or two sentences and points to `HELP_LINES` and `mayo --help` instead of keeping its own list.
- No code changes; `npm run typecheck` and `npm run lint` pass.

## 7. `backup:list --json`

**Why.** `mayo backup:list` prints tab-separated text. Scripts that keep the newest N backups, or monitor them, need machine-readable output. `mayo doctor --json` already shows the pattern.

**Files.** The `backup:list` branch and its `HELP_LINES` entry in `core/src/server/cli.ts`; `docs/site/src/content/docs/reference/cli.mdx`; a test.

**Done when.**
- `mayo backup:list --json` prints a JSON array of `{ fileName, sizeBytes, createdAt }`, and `[]` when there are none.
- Without `--json`, the output is unchanged.
- The help line and the CLI reference page mention `--json`.

## 8. `mayo doctor`: show the Mayo version

**Why.** The bug report form asks for the `mayo doctor` output and the Mayo version separately. `doctor` already prints the Node version, but not Mayo's. One line saves a round trip on many bug reports.

**Files.** `runDoctor` in `core/src/server/cli.ts` (`getMayoVersion` is in `core/src/server/config/version.js`); its test.

**Done when.**
- The first line of `mayo doctor` is `OK   mayo: <version>`, and `--json` includes the same check.
- Existing doctor tests still pass; a test checks the new line.

## 9. `backup:restore` with no file name: list the backups

**Why.** `mayo backup:restore` without a file name only prints the usage line. The person then has to run `backup:list` and come back. Showing the list right away is friendlier, and safe, because nothing is restored.

**Files.** The `backup:restore` branch in `core/src/server/cli.ts`; a test.

**Done when.**
- With no file name, the command still fails (non-zero exit), and the message shows the usage line followed by the available backups (or `No backups found.`).
- With a file name, nothing changes.

## 10. Use one rule for the `Secure` cookie flag

**Why.** The sign-in cookie uses `secureCookie(req)` from `core/src/server/config/secure-cookie.ts` (Secure in production, over HTTPS, or when `SITE_URL` is https). Three other cookies use their own rule: `mayo_consent` (`core/src/server/services/plugins/consent.ts`) and `mayo_visitor` (`core/src/server/app.ts`) only look at `SITE_URL`, and cookies set by site controllers through `ctx.cookie` (`core/src/server/site-app.ts`) only look at `req.secure`. One rule is easier to reason about.

**Files.** The three places above; their tests.

**Done when.**
- All four use `secureCookie(req)`.
- A test shows that with `NODE_ENV=production` and an `http://` `SITE_URL`, each of these cookies carries `Secure`.
- Existing consent, visitor and site-route tests pass.

## 11. `mayo doctor`: warn when `AUDIT_RETENTION_DAYS` is not a number

**Why.** `auditRetentionDays()` in `core/src/server/services/audit/audit-log-service.ts` silently falls back to 365 days when the value is not a number (`AUDIT_RETENTION_DAYS=30d`, a typo). The owner thinks entries are kept for 30 days when they are kept for a year.

**Files.** `core/src/server/services/audit/audit-log-service.ts`; the checks in `core/src/server/services/system/hosting.ts` (shown by `mayo doctor` and Site Health); a test.

**Done when.**
- With `AUDIT_RETENTION_DAYS=30d`, `mayo doctor` shows a `warn` line naming the setting and saying the default of 365 days is used.
- With a valid number, or the variable unset, no new line appears.
- Behaviour of the purge itself is unchanged.

## 12. Deploy docs: a section on health checks, metrics and cron

**Why.** `/healthz`, `/readyz`, `/metrics` (with `METRICS_TOKEN`) and `POST /api/v1/jobs/run` (with `CRON_SECRET`) are only mentioned in passing (the reserved-paths list and the cookbook). People setting up a load balancer or a serverless cron look for them in the deploy guide.

**Files.** `docs/site/src/content/docs/deploy/index.mdx`. Behaviour is in `core/src/server/app.ts` (search for `/healthz`).

**Done when.**
- A "Health checks, metrics and cron" section says what each address returns (`200`/`503` for `readyz`, `404` when the token or secret is not set, Bearer authentication, at least 16 characters), with a `curl` example for each.
- The section links to the Configuration page (`/docs/develop/configuration/`) for the settings.

## 13. Test that every `/docs/...` link points to a page that exists

**Why.** Docs pages link to each other as `/docs/<path>/`. A renamed page leaves broken links that nothing catches until a reader clicks them. (All links resolve today; this test keeps it that way.)

**Files.** New `core/tests/unit/docs-links.test.ts`. Pages are in `docs/site/src/content/docs/`; `core/tests/unit/help-links.test.ts` shows how to find a page file for a path.

**Done when.**
- The test reads every `.mdx` file, finds links of the form `](/docs/<path>/)` (ignoring `#anchors`), and expects `<path>.mdx` or `<path>/index.mdx` to exist.
- Changing one link to `/docs/nope/` makes the test fail with the file name and the link.

## 14. Test that every docs page is in the sidebar, and every sidebar entry has a page

**Why.** The sidebar in `docs/site/astro.config.mjs` is written by hand. A new page that is not added there is hard to find, and an entry with a typo in its `slug` breaks the docs build only when someone builds it.

**Files.** New test in `core/tests/unit/` that reads `docs/site/astro.config.mjs` as text (no need to run Astro) and lists `docs/site/src/content/docs/`.

**Done when.**
- Every `slug: '...'` in the config has a matching page file.
- Every page file (except `index.mdx` at the top, the homepage) appears as a slug, or is in a short, commented allow-list in the test.
- Removing one sidebar entry makes the test fail with the page name.

## 15. Admin: a switch for maintenance mode

**Why.** Maintenance mode works (`GET` and `PUT /api/v1/tools/maintenance`, with an optional message) and is recorded in the audit log, but the admin has no button for it. Today, an owner has to call the API.

**Files.** The route is in `core/src/server/routes/tools.ts`. Add the switch to an existing admin screen, such as Settings (`core/src/admin/views/SettingsView.tsx`); follow how that view loads and saves. Admin help links are in `core/src/admin/help-links.ts`.

**Done when.**
- Users with `settings:manage` see an on/off switch and a message field; others do not.
- Turning it on makes the public site answer `503` with the message; admins can still use the admin.
- While an update is running (maintenance on because of the update), the switch shows that and cannot be turned off.
- A component or end-to-end test covers turning it on and off.
