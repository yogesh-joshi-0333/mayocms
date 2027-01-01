# Release notes: next version (draft)

A short summary for people who run or build on Mayo. The full list is in [CHANGELOG.md](../CHANGELOG.md) under `[Unreleased]`. This page is a draft until the version is cut; see the [release checklist](release-checklist.md).

## Before you update

1. Make a backup (**Admin → Tools → Backups** or `npx mayo backup:create`).
2. Read "What may need a change from you" below.
3. Update, then open the site and the admin once. Database changes run by themselves at the start.
4. Build an installed Astro theme once more, so that it uses the new version's shared parts.

## What may need a change from you

| If you... | What changed | What to do |
|---|---|---|
| keep things in the trash | Trashed content is deleted for good after 30 days | Restore what you need **before** you update; after that, choose 7, 30, 90 days or "never" in **Settings → Writing** |
| delete media with a script | Deleting a file now moves it to the trash; it is deleted for good after the same number of days | To remove it at once, delete it again with `?permanent=1` |
| delete posts that others link to | The address of a deleted post answers 404 | Add a redirect to another page, or one with code 410 ("gone") |
| run `mayo` commands in scripts | Destructive commands need `--yes` without a terminal (exit code 4), and unknown flags stop the command (exit code 2) | Add `--yes`; remove flags that do not exist |
| require two-factor for a role | Application passwords of people in that role stop working until they set up two-factor | Ask them to set it up first |
| create scheduled posts through the API | `scheduled` without `publishedAt` answers 400 | Send the date |
| save settings through the API | Invalid values answer 422, not 400 | Check for 422 |
| read models through the API | More than 10 filters answers 400; an unknown `include` answers 422 | Send fewer filters; use `include=related` |
| build plugins | A plugin cannot use the name of a core API path (`auth`, `users`, `media`, ...); storage and option keys cannot contain spaces | Rename it; use keys without spaces (an old key with a space can still be read) |
| upload a new theme | A new theme must declare a semver `version` | Add `version` to `theme.json` (installed themes keep loading) |
| call list APIs | Unknown status/outcome filters answer 400; some lists now page or stop at the newest 500 | Send a known filter; follow `?page`/`?limit` (CSV exports still carry every row) |
| embed videos or posts | Embeds are click-to-load by default after updating | Nothing, or turn it off in Settings (a per post/page override exists) |
| receive webhooks | A webhook switches itself off after 10 failures in a row, with an admin notice | Fix the receiver, or set the limit to "never" in Settings |
| call Mayo from an AI client | Rate limits are on by default (30/minute, 1000/day, 50 pending proposals) | Expect 429 answers; raise `AI_RATE_LIMIT_MAX` / `AI_RATE_LIMIT_DAILY_MAX` if needed |

## New in this version

- **Writing and content:** sorting and filters kept in the address in the content list, bulk changes, a block inserter and list view in the editor, scheduled changes.
- **Moving in:** import from CSV, JSON, Markdown, RSS and Ghost with a trial run first; the WordPress import shows what it will do before it does it.
- **Sign-in:** application passwords can expire, and sessions can end after a time without use.
- **API:** safe retries with `Idempotency-Key`, paging links, `ETag`s, and a description of the API that is checked against the server.
- **Running a site:** settings can be exported and imported, scheduled work can run on hosts without an always-running process, and `/metrics` is available for monitoring.
- **Plugins and themes:** package checks before packing, a test site for plugin authors, file downloads from plugin pages.
- **Media:** a library with usage lookup, duplicates, quota and trash; replacing a file keeps its addresses; sanitized SVG uploads.
- **Finding and fixing:** a broken-links report in Tools, redirects with 307/308/410, a 404 log, author archives, and Atom/JSON feeds beside RSS.
- **Privacy and webhooks:** personal-data export and erasure, sealed webhook secrets with rotation and redelivery, and a command palette (Ctrl/Cmd+K).
- **On a phone:** the admin fits a phone screen, with finger-sized targets and no field zoom.

## Upgrade notes

- Back up first. Database changes 0026-0043 (SQLite numbers; the equivalent PostgreSQL and MySQL changes too) run by themselves at the start.
- New settings you may want: `SESSION_IDLE_TIMEOUT_HOURS` (off by default) ends a session after a time without use; the AI monthly budget cap is off until you set one.
- Existing sites need the `settings:server` permission row added before a custom role can change server settings.

## Known limits

- Mayo is 0.x: a minor version may contain breaking changes.
- Third-party themes with server code are trusted like Mayo itself. Install only themes you trust.
- PostgreSQL and MySQL pass the test suite in CI but are not yet proven on many real sites; upgrades between releases are not yet proven on real sites either.
- There has been no outside security audit yet.
- S3 direct upload from the admin is not in this version (presigned links are the foundation only).
