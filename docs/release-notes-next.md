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
| build plugins | A plugin cannot use the name of a core API path (`auth`, `users`, `media`, ...) | Rename it |

## New in this version

- **Writing and content:** sorting, filters and saved views in the content list, bulk changes, a block inserter and list view in the editor, scheduled changes.
- **Moving in:** import from CSV, JSON, Markdown, RSS and Ghost with a trial run first; the WordPress import shows what it will do before it does it.
- **Sign-in:** application passwords can expire, and sessions can end after a time without use.
- **API:** safe retries with `Idempotency-Key`, paging links, `ETag`s, and a description of the API that is checked against the server.
- **Running a site:** settings can be exported and imported, scheduled work can run on hosts without an always-running process, and `/metrics` is available for monitoring.
- **Plugins and themes:** package checks before packing, a test site for plugin authors, file downloads from plugin pages.

## Known limits

- Mayo is 0.x: a minor version may contain breaking changes.
- Third-party themes with server code are trusted like Mayo itself. Install only themes you trust.
