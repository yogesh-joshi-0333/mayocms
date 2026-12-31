# Newsletter (free Mayo plugin, MIT)

A newsletter sign-up for your Mayo site with **double opt-in**: an address is only added after its owner confirms by email.

## What it does

- **`/newsletter`**: a sign-up page inside your theme (title and text from the settings).
- A confirmation email with a link to **`/newsletter/confirm`**. That page has a **Confirm** button, so email scanners that open links cannot subscribe anyone.
- After confirming, a welcome email with the unsubscribe link **`/newsletter/unsubscribe`** (also a button).
- Optional "get new posts by email" link under every post.
- **Admin → Newsletter**: counts (confirmed, waiting, unsubscribed) and a searchable subscriber list with delete.

No scripts, no cookies, no third-party service. Only a SHA-256 hash of each link key is stored, and the sign-up answer never tells a visitor whether an address is already on the list.

## Set up

1. Admin → Plugins → upload `mayo-newsletter.zip` and approve its permissions.
2. Plugins → Newsletter → Settings: set **Site address** (for example `https://example.com`). Sign-up stays closed ("Sign-up opens soon") until it is set, because the emails need full links.
3. Set up email in Settings → Email (SMTP), otherwise no confirmation mail goes out.
4. Add `/newsletter` to a menu.

## Permissions

| Permission | Why |
|---|---|
| `rest:register` | the form routes and the admin list |
| `models:own` | its own subscriber table |
| `site:pages` | the `/newsletter` pages |
| `site:render` | the link under posts |
| `mail:send` | confirmation and welcome emails (Mayo allows 50 per hour per plugin) |
| `options:own` | its settings |
| `admin:page` | the settings form under Plugins → Newsletter |

## Limits

- Sending newsletters is not included (plugin email is limited to 50 per hour). Export the confirmed list as CSV from `GET /api/v1/mayo-newsletter/subscribers.csv` (or as JSON from `GET /api/v1/mayo-newsletter/subscribers?status=confirmed&limit=100&page=N`, signed in with `settings:manage`) and send with your mail service.
- Deactivating keeps the list; deleting the plugin asks whether to keep the data.
