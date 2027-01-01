# Page Counts (free Mayo plugin, MIT)

Privacy-friendly visitor counts for your Mayo site: how many times each public page was opened per day, and which other sites linked to you. Everything stays on your own server: **no cookies, no IP addresses, no scripts, no outside service**, so there is nothing to put in a cookie banner.

## What it counts

Mayo tells the plugin when a person opens a public page (the `page_view` action). Mayo has already left out search engines and other bots, link previews, prefetches, the admin, the API and pages that were not found. The plugin only ever gets:

- the page address, without the query string (`/blog/hello`, not `/blog/hello?utm_source=…`),
- the host of the site that linked to it, if any (`news.example.com`). A link from your own site does not count as a linking site, so moving between your own pages is never listed as one,
- the visitor's country as a two-letter code (`IN`, `DE`), **only when the host or CDN in front of Mayo sends one** (for example Cloudflare's `CF-IPCountry` header). Mayo never works the country out from the visitor's address, so on a plain server with no such header no country is counted.

It keeps one count per day (UTC) for: all views, each page, each linking site (`www.` removed), where visits came from grouped as search / social / other site / direct, your goal pages, and each country the host reported. Up to 500 pages and 200 sites per day are listed; past that, views are added to "(other pages)" or "(other sites)", so made-up addresses cannot fill your database.

## The report (Admin → Page Counts)

- Views today, in the last 7 days and in the last 30 days.
- A chart of views per day.
- The 50 most viewed pages and the 50 sites that sent the most visitors, over the last 30 days.

Only users who may manage settings can see it.

## Settings (Admin → Plugins → Page Counts → Settings)

| Setting | Default |
|---|---|
| Keep the counts for this many days (7 to 730) | 90 |
| Do not count links from these sites (one host per line, e.g. another address of yours) | empty |

Older days are removed once an hour.

## Set up

1. Admin → Plugins → upload `mayo-page-counts.zip` and approve its permissions.
2. Optional: add another address of yours (for example a subdomain) under **Do not count links from these sites** if links from it should not be listed as a linking site either.

## Permissions

| Permission | Why |
|---|---|
| `hooks:page_view` | hear which public page was opened and which site linked to it |
| `models:own` | keep the daily counts in its own table |
| `rest:register` | the report routes for the admin page (they need `settings:manage`) |
| `options:own` | read its own settings |
| `schedules` | remove old days every hour |
| `admin:page` | the report page in the admin |

## Notes

- Counts are approximate by design: one person opening a page twice counts twice, and there is no way to tell visitors apart (that is the point).
- Pages served from Mayo's page cache are counted too.
