# Events Calendar (free Mayo plugin, MIT)

Keep your events in the admin and show them on your Mayo site: classes, meetups, concerts, open days.

## What it does

- **Admin → Events → All events**: title, start, optional end, "all day", location, description, a link for tickets or more information, and an optional address name. Edited on Mayo's own list and edit screens (search, paging, edit, delete).
- **`/events`**: every running and coming event, soonest first, under a heading per month. An event that started earlier and is still running is listed under the current month.
- **`/events/past`**: the latest 100 finished events, newest first (turn it off in the plugin settings; it then answers "not found").
- **`/event/<address name>`** (or `/event/<id>` without one): one event with its time, location, description and link.
- **In posts and pages**: add **Plugin block → Events**, or write `[events]` (next five) or `[events limit="3"]` as its own paragraph. Nothing is shown when no event is coming.
- **For theme authors** (`mayocms/theme`):
  - `getPluginPart('mayo-events', 'upcoming', { limit })` returns ready, sanitised HTML (`''` when the plugin is off or nothing is coming).
  - `getPluginData('mayo-events', 'upcoming', { limit })` returns `[{ title, starts, ends, allDay, when, location, path }]` (`starts`/`ends` are ISO dates in UTC, `when` is the formatted time, `path` the event page). Print the strings escaped.

Dates and times are shown in the site's time zone from **Settings → General** and the site language. The HTML is plain: `<div class="mayo-events">` with an `<h3>` link per event and a line with its time and place. Style that class in your theme. No scripts, no cookies, no outside service.

## Set up

1. Admin → Plugins → upload `mayo-events.zip` and approve its permissions.
2. Add events under **Events**.
3. Add `/events` to a menu, or put the Events block on your home page.

## Permissions

| Permission | Why |
|---|---|
| `models:own` | its own events table |
| `shortcodes` | the `[events]` shortcode and editor block |
| `site:pages` | `/events`, `/events/past` and `/event/<name>` |
| `site:data` | the `upcoming` part and data for themes |
| `options:own` | its settings |
| `options:read:timezone` | show times in the site's time zone |
| `admin:page` | the Events menu and its help page |

## Not included

No calendar download (`.ics`) yet: plugin routes answer JSON only. No sign-up or tickets: link to your ticket page with the **Link** field, or use the Booking plugin for appointments.

## Licence

MIT, see `LICENSE`.
