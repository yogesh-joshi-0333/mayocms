# Good first issue candidates

Fifteen small, self-contained tasks for new contributors. They are **candidates**: none has been opened as a GitHub issue yet. The owner picks which ones to open, copying the title, "Why", "Files" and "Done when" into the issue and adding the `good first issue` label.

Each one was checked against the code on 2027-01-01. Paths are relative to the repository root; `core` means `packages/core`. Before you start, read [CONTRIBUTING.md](../CONTRIBUTING.md). Run the targeted test named in the issue before you open a pull request.

| # | Title | Area | Size |
|---|---|---|---|
| 1 | `user:create`: clear error for an unknown role | CLI | S |
| 2 | `user:create`: check the email address and duplicate logins | CLI | S |
| 3 | `cli.ts`: replace the out-of-date command list in the file header | Code comments | XS |
| 4 | `mayo doctor`: show the Mayo version | CLI | XS |
| 5 | `backup:restore` with no file name: list the backups | CLI | XS |
| 6 | Use one rule for the `Secure` cookie flag | Server | S |
| 7 | `mayo doctor`: warn when `AUDIT_RETENTION_DAYS` is not a number | Server | S |
| 8 | Test that every `/docs/...` link points to a page that exists | Tests | S |
| 9 | Test that every docs page is in the sidebar, and every sidebar entry has a page | Tests | S |
| 10 | Settings reference: fill the empty rows | Docs | XS |
| 11 | `mayo help <unknown>` should exit 2 | CLI | XS |
| 12 | Link the settings reference from the Configuration page | Docs | XS |
| 13 | SUPPORT.md: mention the end-of-life dashboard banner | Docs | XS |
| 14 | Link the legal starter texts from the security basics page | Docs | XS |
| 15 | CONTRIBUTING.md: point newcomers at the good first issues | Docs | XS |

---

## 1. `user:create`: clear error for an unknown role


**Why.** `mayo user:create jane jane@example.com --role=edtor` (a typo) goes straight to the database insert. The person gets a raw database error, or an account with a role that does not exist, instead of a helpful message.

**Files.** The `user:create` branch in `core/src/server/cli.ts`; tests in `core/tests/unit/cli-v2.test.ts` (or a new test file next to it). Role ids are seeded in `core/src/server/services/installer/seeder.ts`.

**Done when.**
- Before inserting, the command reads the `roles` table. For an unknown role it fails with `Unknown role 'edtor'. Use one of: super-admin, admin, editor, author, contributor, subscriber.` (the list comes from the database, not hard-coded).
- No user row is created in that case.
- A test covers a valid role, an unknown role, and the default (`subscriber`).

## 2. `user:create`: check the email address and duplicate logins


**Why.** `user:create` accepts any text as the email address. A login or email that already exists ends in a raw unique-constraint error from the database.

**Files.** The `user:create` branch in `core/src/server/cli.ts`; its tests.

**Done when.**
- `mayo user:create jane not-an-email` fails with a clear message and creates nothing.
- Creating a second user with the same login or the same email (any letter case) fails with `A user with that login already exists.` / `A user with that email already exists.`
- Tests cover all three cases on SQLite.

## 3. `cli.ts`: replace the out-of-date command list in the file header


**Why.** The comment at the top of `core/src/server/cli.ts` lists seven commands. The CLI has more than forty, and `HELP_LINES` in the same file is the real list.

**Files.** `core/src/server/cli.ts` (comment only).

**Done when.**
- The header describes the file in one or two sentences and points to `HELP_LINES` and `mayo --help` instead of keeping its own list.
- No code changes; `npm run typecheck` and `npm run lint` pass.

## 4. `mayo doctor`: show the Mayo version


**Why.** The bug report form asks for the `mayo doctor` output and the Mayo version separately. `doctor` already prints the Node version, but not Mayo's. One line saves a round trip on many bug reports.

**Files.** `runDoctor` in `core/src/server/cli.ts` (`getMayoVersion` is in `core/src/server/config/version.js`); its test.

**Done when.**
- The first line of `mayo doctor` is `OK   mayo: <version>`, and `--json` includes the same check.
- Existing doctor tests still pass; a test checks the new line.

## 5. `backup:restore` with no file name: list the backups


**Why.** `mayo backup:restore` without a file name only prints the usage line. The person then has to run `backup:list` and come back. Showing the list right away is friendlier, and safe, because nothing is restored.

**Files.** The `backup:restore` branch in `core/src/server/cli.ts`; a test.

**Done when.**
- With no file name, the command still fails (non-zero exit), and the message shows the usage line followed by the available backups (or `No backups found.`).
- With a file name, nothing changes.

## 6. Use one rule for the `Secure` cookie flag


**Why.** The sign-in cookie uses `secureCookie(req)` from `core/src/server/config/secure-cookie.ts` (Secure in production, over HTTPS, or when `SITE_URL` is https). Three other cookies use their own rule: `mayo_consent` (`core/src/server/services/plugins/consent.ts`) and `mayo_visitor` (`core/src/server/app.ts`) only look at `SITE_URL`, and cookies set by site controllers through `ctx.cookie` (`core/src/server/site-app.ts`) only look at `req.secure`. One rule is easier to reason about.

**Files.** The three places above; their tests.

**Done when.**
- All four use `secureCookie(req)`.
- A test shows that with `NODE_ENV=production` and an `http://` `SITE_URL`, each of these cookies carries `Secure`.
- Existing consent, visitor and site-route tests pass.

## 7. `mayo doctor`: warn when `AUDIT_RETENTION_DAYS` is not a number


**Why.** `auditRetentionDays()` in `core/src/server/services/audit/audit-log-service.ts` silently falls back to 365 days when the value is not a number (`AUDIT_RETENTION_DAYS=30d`, a typo). The owner thinks entries are kept for 30 days when they are kept for a year.

**Files.** `core/src/server/services/audit/audit-log-service.ts`; the checks in `core/src/server/services/system/hosting.ts` (shown by `mayo doctor` and Site Health); a test.

**Done when.**
- With `AUDIT_RETENTION_DAYS=30d`, `mayo doctor` shows a `warn` line naming the setting and saying the default of 365 days is used.
- With a valid number, or the variable unset, no new line appears.
- Behaviour of the purge itself is unchanged.

## 8. Test that every `/docs/...` link points to a page that exists


**Why.** Docs pages link to each other as `/docs/<path>/`. A renamed page leaves broken links that nothing catches until a reader clicks them. (All links resolve today; this test keeps it that way.)

**Files.** New `core/tests/unit/docs-links.test.ts`. Pages are in `docs/site/src/content/docs/`; `core/tests/unit/help-links.test.ts` shows how to find a page file for a path.

**Done when.**
- The test reads every `.mdx` file, finds links of the form `](/docs/<path>/)` (ignoring `#anchors`), and expects `<path>.mdx` or `<path>/index.mdx` to exist.
- Changing one link to `/docs/nope/` makes the test fail with the file name and the link.

## 9. Test that every docs page is in the sidebar, and every sidebar entry has a page


**Why.** The sidebar in `docs/site/astro.config.mjs` is written by hand. A new page that is not added there is hard to find, and an entry with a typo in its `slug` breaks the docs build only when someone builds it.

**Files.** New test in `core/tests/unit/` that reads `docs/site/astro.config.mjs` as text (no need to run Astro) and lists `docs/site/src/content/docs/`.

**Done when.**
- Every `slug: '...'` in the config has a matching page file.
- Every page file (except `index.mdx` at the top, the homepage) appears as a slug, or is in a short, commented allow-list in the test.
- Removing one sidebar entry makes the test fail with the page name.

## 10. Settings reference: fill the empty rows

**Why.** `docs/reference/settings.md` is generated from the settings schema; the "What it does" text is the comment above each key in `core/src/server/services/system/site-settings-schema.ts`. Sixteen settings (`siteTitle`, `postsPerPage`, `timezone`, …) have no comment, so their rows are empty.

**Files.** `core/src/server/services/system/site-settings-schema.ts` (comments only), then regenerate: `MAYO_WRITE_DOCS=1 npx vitest run tests/unit/settings-reference.test.ts` in `packages/core`.

**Done when.**
- Every row of `docs/reference/settings.md` has a one-line description.
- No code changes; the settings-reference test passes without the env var.

## 11. `mayo help <unknown>` should exit 2

**Why.** `mayo nope` exits 2 with a suggestion, but `mayo help nope` prints "No help for 'nope'" and exits 0, so scripts cannot tell it failed.

**Files.** The help branch of `runCli` in `core/src/server/cli.ts`; tests in `core/tests/unit/cli-v2.test.ts`.

**Done when.**
- `mayo help nope` and `mayo nope --help` fail with exit code 2 and the same message.
- `mayo help backup:restore` still prints its usage and exits 0. A test covers both.

## 12. Link the settings reference from the Configuration page

**Why.** `docs/reference/settings.md` lists every site setting the API accepts, but no docs page links to it, so nobody finds it.

**Files.** `docs/site/src/content/docs/develop/configuration.mdx`.

**Done when.**
- The Configuration page links to the settings reference where it first mentions site settings, in one sentence saying what the list covers.
- `npm run docs:links` passes.

## 13. SUPPORT.md: mention the end-of-life dashboard banner

**Why.** An end-of-life Mayo version now shows a red banner on the admin dashboard, but the "End of life" section of `SUPPORT.md` does not say so. People reporting bugs on old versions should know where they will see it.

**Files.** `SUPPORT.md`.

**Done when.**
- The End of life section says the dashboard shows a banner that cannot be dismissed and updating removes it, matching the Versions and support docs page.

## 14. Link the legal starter texts from the security basics page

**Why.** The privacy/terms/returns starter texts (`guides/legal-templates`) are only reachable from the sidebar. A site owner reading about security and privacy basics is exactly who needs them.

**Files.** `docs/site/src/content/docs/basics/security.mdx`.

**Done when.**
- The page links to `/docs/guides/legal-templates/` with one sentence, including that the admin can add them as draft pages from Settings → Privacy.
- `npm run docs:links` passes.

## 15. CONTRIBUTING.md: point newcomers at the good first issues

**Why.** `CONTRIBUTING.md` never mentions the `good first issue` label or `docs/good-first-issues.md`, so a new contributor has no signpost to a first task.

**Files.** `CONTRIBUTING.md`.

**Done when.**
- A short "First contribution" note links to the good-first-issue list and says to comment on the issue before starting.
