# Notice Bar (free Mayo plugin)

A short notice across the top of every public page: a sale, an event, new opening hours. MIT licence.

- **Text** and an optional **link**: a page of this site (`/sale`) or a full `https://` address. Other links (`javascript:`, `//other-host`) are dropped.
- **Colour:** `info` (blue), `success` (green) or `warning` (yellow), all with readable contrast.
- **Dates:** "Show from" and "Show until" as `YYYY-MM-DD` (UTC). The end day is included. A date Mayo cannot read hides the bar, so a typo never shows a notice early or keeps it up for ever. Public pages are cached for up to 10 minutes, so the bar appears or goes away within 10 minutes of the time you set.
- **Only on the home page** if you want.
- Empty text hides the bar.

No scripts, no cookies, no outside requests. The bar is plain HTML in the `body:start` slot, styled by the plugin's own stylesheet (`assets/notice-bar.css`), so it works with every theme.

## Permissions

| Permission | Why |
|---|---|
| `site:render` | Print the bar at the top of public pages. |
| `options:own` | Keep its settings. |
| `admin:page` | Its settings screen. |

## Settings

Admin → Plugins → Notice Bar → Settings.
