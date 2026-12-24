# Booking (free Mayo plugin, MIT)

Appointment requests for your Mayo site: a hair salon, a tutor, a consultant, a repair shop. Visitors pick a service and a day, then one of the free times. You confirm or decline each request in the admin, and Mayo emails the visitor.

## What it does

- **`/book`** step 1: a **Service** list and a **Day** list (your open days, from tomorrow up to *days ahead*).
- Step 2: only the **free times** of that day, plus name, email and an optional message. A time that is requested or confirmed is not offered again, and two visitors can never hold the same time: each booking stores a unique slot key in the database.
- The visitor gets an email with a cancel link to **`/book/cancel`**. That page has a **Cancel** button, so email scanners that open links cancel nothing.
- New requests and cancellations go to your **notify** address, if you set one.
- **Admin → Bookings**: counts and a searchable list with **Confirm**, **Decline** and **Delete**. Confirm and Decline email the visitor; a declined or cancelled time is free again.

No scripts, no cookies, no third-party service. Only a SHA-256 hash of each cancel link key is stored, and it is never sent to the browser.

## Set up

1. Admin → Plugins → upload `mayo-booking.zip` and approve its permissions.
2. Plugins → Booking → Settings:
   - **Site address** (for example `https://example.com`). Booking stays closed ("Booking opens soon") until it is set, because the emails need full links.
   - **Services** (comma-separated), **open days** (`Mon, Tue, ...`), **first start** and **last end** (`09:00`, `17:00`), **appointment length** in minutes and **days ahead**.
   - Optional: the address that gets new requests.
3. Set up email in Settings → Email (SMTP), otherwise no email goes out.
4. Add `/book` to a menu.

## Times and time zones

Times are in **UTC**, and the page says so. Days are counted in UTC too, and the first bookable day is tomorrow, so nobody can book a time that has already passed. If your business is not on UTC, enter your opening hours in UTC (for example, 09:00 to 17:00 in India is `03:30` to `11:30`).

## Permissions

| Permission | Why |
|---|---|
| `rest:register` | the form routes and the admin list |
| `models:own` | its own bookings table |
| `site:pages` | the `/book` pages |
| `mail:send` | request, cancel, confirm and decline emails (Mayo allows 50 per hour per plugin) |
| `options:own` | its settings |
| `admin:page` | the Bookings screen and the settings form |

## Limits

- One booking per time: there are no parallel staff calendars or rooms yet.
- No payments or deposits.
- Deactivating keeps the bookings; deleting the plugin asks whether to keep the data.
